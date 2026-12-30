// Renders and the files callers upload for them, kept beside the engine's tasks. One render runs
// at a time; each is saved before it starts, and one cut short by a restart is marked failed
// (it costs nothing to run again).
import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { EngineError } from '../engine/task.ts';
import type { ObjectStore } from '../object-store.ts';
import { hasStoredFile, writeStored } from '../storage.ts';
import { RenderInputs } from './inputs.ts';
import { loadRender } from './record.ts';
import { ffmpeg, probe, renderArgs, toSrt, type Media } from './ffmpeg.ts';
import type { RenderSpec, Source } from './spec.ts';

export type RenderStatus = 'queued' | 'running' | 'succeeded' | 'failed';
export interface Render {
  id: string;
  caller: string;
  status: RenderStatus;
  spec?: RenderSpec;
  metadata?: unknown;
  /** Where to post the render once it is done. */
  callback?: string;
  error?: { code: string; message: string };
  createdAt: number;
  finishedAt?: number;
}
interface FileMeta {
  caller: string;
  mime: string;
  size: number;
}
/** A finished engine task the caller owns, as a file and its type; null when there is none. */
export type TaskFile = (caller: string, id: string) => { path: string; mime: string } | null;

const newId = (prefix: string) => `${prefix}_${randomBytes(12).toString('hex')}`;
const notFound = (what: string) => new EngineError('NOT_FOUND', `找不到这个${what}`);

export class Renders {
  readonly #dir: string;
  readonly #files: string;
  readonly #inputs = new RenderInputs();
  readonly #renders = new Map<string, Render>();
  readonly #deleting = new Map<string, Promise<void>>();
  readonly #taskFile: TaskFile;
  readonly #store: ObjectStore | null;
  readonly #finished: (render: Render) => void;
  #queue: Promise<void> = Promise.resolve();

  constructor(
    directory: string,
    store: ObjectStore | null,
    taskFile: TaskFile,
    finished: (render: Render) => void = () => {},
  ) {
    this.#store = store;
    this.#finished = finished;
    this.#dir = path.join(directory, 'renders');
    this.#files = path.join(directory, 'files');
    this.#taskFile = taskFile;
  }

  async start() {
    await fs.mkdir(this.#dir, { recursive: true, mode: 0o700 });
    await fs.mkdir(this.#files, { recursive: true, mode: 0o700 });
    const waiting: Render[] = [];
    const interrupted: Render[] = [];
    for (const entry of await fs.readdir(this.#dir, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const render = await loadRender(this.#dir, entry.name);
      if (!render) continue;
      this.#renders.set(render.id, render);
      if (render.status === 'queued' && render.spec) {
        this.#inputs.reserve(render.id, render.caller, render.spec);
        waiting.push(render);
      } else if (render.status === 'running') interrupted.push(render);
    }
    for (const render of interrupted)
      await this.#finish(render, {
        code: 'RESTART_INTERRUPTED',
        message: '服务重启，渲染中断，请重新提交',
      });
    // Filenames are random. Resume older requests first, including across callers.
    waiting.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
    for (const render of waiting) this.#enqueue(render.id);
  }

  async saveFile(caller: string, mime: string, bytes: Buffer) {
    const id = newId('file');
    await fs.writeFile(path.join(this.#files, id), bytes);
    const meta: FileMeta = { caller, mime, size: bytes.length };
    await fs.writeFile(path.join(this.#files, `${id}.json`), JSON.stringify(meta));
    return { id, mime, size: bytes.length };
  }

  async probeFile(caller: string, id: string) {
    const file = await this.#file(caller, id);
    return probe(file.path, file.mime);
  }

  removeTask(caller: string, id: string, remove: () => Promise<void>) {
    return this.#inputs.remove(caller, { task: id }, remove);
  }

  removeFile(caller: string, id: string) {
    return this.#inputs.remove(caller, { file: id }, async () => {
      await this.#file(caller, id);
      await fs.rm(path.join(this.#files, id), { force: true });
      await fs.rm(path.join(this.#files, `${id}.json`), { force: true });
    });
  }

  async #file(caller: string, id: string) {
    if (!/^file_[0-9a-f]{24}$/.test(id)) throw notFound('文件');
    const meta = JSON.parse(
      await fs.readFile(path.join(this.#files, `${id}.json`), 'utf8').catch(() => '{}'),
    ) as Partial<FileMeta>;
    if (meta.caller !== caller || !meta.mime) throw notFound('文件');
    return { path: path.join(this.#files, id), mime: meta.mime };
  }

  async #source(caller: string, source: Source) {
    if ('file' in source) return this.#file(caller, source.file);
    const found = this.#taskFile(caller, source.task);
    if (!found) throw new EngineError('INVALID_TASK', `任务 ${source.task} 不存在或还没有结果`);
    return found;
  }

  async add(caller: string, spec: RenderSpec, metadata?: unknown, callback?: string) {
    const render: Render = {
      id: newId('render'),
      caller,
      status: 'queued',
      spec,
      metadata,
      ...(callback ? { callback } : {}),
      createdAt: Date.now(),
    };
    const sources = this.#inputs.reserve(render.id, caller, spec);
    try {
      for (const source of sources) {
        const file = await this.#source(caller, source);
        // A partial deletion may leave metadata without the media itself.
        if (!(await hasStoredFile(file.path))) throw notFound('素材');
      }
      await this.#save(render);
    } catch (error) {
      this.#inputs.release(render.id);
      throw error;
    }
    this.#enqueue(render.id);
    return render;
  }

  get(caller: string, id: string) {
    const render = this.#renders.get(id);
    if (!render || render.caller !== caller) throw notFound('渲染');
    return render;
  }

  list(caller: string) {
    return [...this.#renders.values()].filter(render => render.caller === caller);
  }

  get store() {
    return this.#store;
  }

  output(render: Render) {
    return path.join(this.#dir, `${render.id}.mp4`);
  }

  async remove(caller: string, id: string) {
    const render = this.get(caller, id);
    if (render.status === 'queued' || render.status === 'running')
      throw new EngineError('NOT_FINISHED', '渲染还没有结束');
    const pending = this.#deleting.get(id);
    if (pending) return pending;
    const deletion = this.#deleteResult(render).finally(() => this.#deleting.delete(id));
    this.#deleting.set(id, deletion);
    return deletion;
  }

  async #deleteResult(render: Render) {
    const { id } = render;
    try {
      // Keep the download if S3 is unavailable, and the record until both copies are gone.
      await this.#store?.remove(`renders/${id}.mp4`);
      await fs.rm(this.output(render), { force: true });
      await fs.rm(path.join(this.#dir, `${id}.json`), { force: true });
      this.#renders.delete(id);
    } catch {
      throw new EngineError(
        'RENDER_DELETE_FAILED',
        '渲染删除未完成，请检查存储后用同一渲染 ID 重试',
      );
    }
  }

  /** Resolves once everything queued so far has run; for tests. */
  idle() {
    return this.#queue;
  }

  #enqueue(id: string) {
    this.#queue = this.#queue.then(() => this.#run(id)).catch(() => {});
  }

  async #run(id: string) {
    const render = this.#renders.get(id);
    if (!render?.spec || render.status !== 'queued') return;
    const spec = render.spec;
    let work: string | undefined;
    let failure: Render['error'];
    try {
      await this.#save({ ...render, status: 'running' });
      work = await fs.mkdtemp(path.join(os.tmpdir(), 'frameout-render-'));
      const media: Media[] = [];
      for (const clip of spec.clips) {
        const file = await this.#source(render.caller, clip.source);
        media.push(await probe(file.path, file.mime));
      }
      const music = spec.music && (await this.#source(render.caller, spec.music.source));
      const overlays: Media[] = [];
      const sources = new Map<string, Media>();
      for (const sound of spec.overlays ?? []) {
        const file = await this.#source(render.caller, sound.source);
        const track = sources.get(file.path) ?? (await probe(file.path, file.mime));
        if (!track.hasAudio) throw new Error('项目音轨没有可用的声音');
        sources.set(file.path, track);
        overlays.push(track);
      }
      const srt = spec.subtitles.length ? path.join(work, 'subtitles.srt') : undefined;
      if (srt) await fs.writeFile(srt, toSrt(spec.subtitles));
      const partial = path.join(work, 'film.mp4');
      await ffmpeg(
        renderArgs(spec, media, {
          ...(music ? { music: await probe(music.path, music.mime) } : {}),
          ...(srt ? { srt } : {}),
          overlays,
          output: partial,
        }),
      );
      await fs.copyFile(partial, this.output(render));
      await this.#store
        ?.put(`renders/${render.id}.mp4`, this.output(render), 'video/mp4')
        .catch(() => {});
    } catch (error) {
      const message =
        work && error instanceof Error
          ? error.message.split('\n').slice(-3).join(' ').slice(0, 300)
          : '';
      failure =
        error instanceof EngineError
          ? { code: error.code, message: error.message }
          : { code: 'RENDER_FAILED', message: message || '渲染失败' };
    }
    try {
      await this.#finish(render, failure);
    } finally {
      if (work) await fs.rm(work, { recursive: true, force: true });
    }
  }

  async #finish(render: Render, error?: Render['error']) {
    const { spec, ...job } = render;
    // Project snapshots are private to the job. Reclaim them before dropping its durable spec.
    if (spec?.stagedFiles) this.#inputs.release(render.id);
    for (const id of spec?.stagedFiles ?? [])
      await this.removeFile(render.caller, id).catch(() => {});
    const completed: Render = {
      ...job,
      status: error ? 'failed' : 'succeeded',
      finishedAt: Date.now(),
      ...(error && { error }),
    };
    try {
      await this.#save(completed);
    } catch {
      // Keep the last durable record for recovery. Do not publish a callback twice.
      this.#renders.set(render.id, {
        ...completed,
        status: 'failed',
        error: { code: 'RENDER_STORAGE', message: '无法保存渲染结果，请检查任务存储' },
      });
      return;
    } finally {
      this.#inputs.release(render.id);
    }
    this.#finished(completed);
  }

  async #save(render: Render) {
    await writeStored(path.join(this.#dir, `${render.id}.json`), JSON.stringify(render));
    this.#renders.set(render.id, render);
  }
}
