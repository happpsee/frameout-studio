import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { createApp } from '../app.ts';
import { createSettings, readApiTokens } from '../config.ts';
import { storedFile, writeStored } from '../storage.ts';
import { ffmpeg } from './ffmpeg.ts';
import { renderProject } from './project.ts';
import { Renders, type Render } from './renders.ts';
import { readSpec } from './spec.ts';

vi.mock('./ffmpeg.ts', async importOriginal => ({
  ...(await importOriginal<typeof import('./ffmpeg.ts')>()),
  probe: async (file: string, mime: string) => ({
    path: file,
    still: mime === 'image/png',
    hasAudio: mime === 'audio/wav',
  }),
  ffmpeg: vi.fn(async (args: string[]) => fs.writeFile(args.at(-1)!, 'mock movie')),
}));

const id = (digit: string) => 'render_' + digit.repeat(24);
const saved = {
  id: id('1'),
  status: 'succeeded',
  caller: 'alice',
  metadata: { ticket: 7 },
  createdAt: 1,
  finishedAt: 2,
};
const direct = (file: string) => readSpec({ clips: [{ source: { file }, duration: 1 }] });
const snapshot = (file: string) => ({
  ...readSpec({ clips: [{ source: { file }, duration: 1, end: 1 }] }),
  stagedFiles: [file],
  overlays: [],
});

async function setup() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'frameout-recovery-'));
  const directory = path.join(root, 'renders');
  const files = path.join(root, 'files');
  await fs.mkdir(directory);
  await fs.mkdir(files);
  const record = (key: string) => path.join(directory, key + '.json');
  const seed = <T extends { id: string }>(data: T, key = data.id) =>
    fs.writeFile(record(key), JSON.stringify(data));
  const finished = vi.fn<(render: Render) => void>();
  const instance = () => new Renders(root, null, () => null, finished);
  const renders = instance();
  vi.mocked(ffmpeg).mockClear();
  onTestFinished(async () => {
    await renders.idle();
    vi.restoreAllMocks();
    await fs.rm(root, { recursive: true, force: true });
  });
  return { root, directory, files, record, seed, finished, instance, renders };
}

it('keeps other authenticated API routes and valid renders available after a torn record', async () => {
  const { root, record, seed } = await setup();
  await seed(saved);
  await seed({ ...saved, id: id('2'), caller: 'bob' });
  await fs.writeFile(record(id('3')), '{"id":');
  const token = 'a'.repeat(32);
  const settings = createSettings({
    tasksDirectory: root,
    apiTokens: readApiTokens('alice:' + token),
  });
  const server = http.createServer(createApp(settings, { fetch: vi.fn(), objectStore: null }));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const base = 'http://127.0.0.1:' + (server.address() as { port: number }).port + '/api/v1/';
    const get = (route: string) =>
      fetch(base + route, { headers: { authorization: 'Bearer ' + token } });
    for (const route of ['tasks', 'usage', 'renders']) expect((await get(route)).status).toBe(200);
    expect(await (await get('renders')).json()).toEqual({
      renders: [
        {
          id: saved.id,
          status: 'succeeded',
          metadata: saved.metadata,
          createdAt: 1,
          finishedAt: 2,
        },
      ],
    });
    expect(await fs.readFile(record(id('3')), 'utf8')).toBe('{"id":');
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});

it('leaves inconsistent records untouched and never acts on their callbacks or staged files', async () => {
  const { seed, renders, files, finished, record } = await setup();
  const { id: file } = await renders.saveFile('alice', 'image/png', Buffer.from('keep'));
  const active = {
    id: id('2'),
    caller: 'alice',
    createdAt: 3,
    status: 'running',
    spec: snapshot(file),
  };
  await seed(saved);
  await seed(active, id('3'));
  await seed({ ...active, id: id('a'), spec: direct('invalid-file-id') });
  await seed({ ...saved, id: id('4'), status: 'unknown' });
  await seed({ ...active, id: id('5'), status: 'queued', spec: undefined });
  await seed({ ...active, id: id('6'), callback: 'not a URL' });
  await seed({ ...active, id: id('7'), spec: { ...active.spec, fps: '30' } });
  await seed({ ...active, id: id('8'), spec: { ...active.spec, overlays: [{}] } });
  await seed({ ...active, id: id('9'), spec: { ...active.spec, stagedFiles: [file, '../bad'] } });
  await renders.start();
  await renders.idle();
  expect(renders.list('alice')).toEqual([saved]);
  expect(finished).not.toHaveBeenCalled();
  expect(ffmpeg).not.toHaveBeenCalled();
  expect(await fs.readFile(path.join(files, file), 'utf8')).toBe('keep');
  expect(await fs.readFile(record(id('3')), 'utf8')).toBe(JSON.stringify(active));
});

it('restores project overlays and cleans snapshots once, without rerunning interrupted work', async () => {
  const { seed, renders, files, finished, instance } = await setup();
  const upload = (mime: string) => renders.saveFile('alice', mime, Buffer.from('fixture'));
  const shot = await upload('image/png');
  const sound = await upload('audio/wav');
  const interrupted = await upload('image/png');
  const unrelated = await upload('audio/wav');
  await seed({
    id: id('1'),
    caller: 'alice',
    status: 'running',
    createdAt: 1,
    spec: snapshot(interrupted.id),
  });
  await seed({
    id: id('2'),
    caller: 'alice',
    status: 'queued',
    createdAt: 2,
    callback: 'https://callback.test/done',
    spec: {
      ...snapshot(shot.id),
      // Legacy snapshots can include unused music. An unrelated upload is indistinguishable.
      stagedFiles: [unrelated.id, shot.id, sound.id],
      overlays: [
        {
          source: { file: sound.id },
          from: 1,
          at: 0,
          length: 1,
          replace: true,
          volume: 0.5,
          fadeIn: 0,
          fadeOut: 0,
        },
      ],
    },
  });
  await renders.start();
  await renders.idle();
  expect(ffmpeg).toHaveBeenCalledOnce();
  expect(vi.mocked(ffmpeg).mock.calls[0][0]).toContain(path.join(files, sound.id));
  expect((await fs.readdir(files)).sort()).toEqual([unrelated.id, unrelated.id + '.json']);
  const next = instance();
  await next.start();
  await next.idle();
  expect(next.get('alice', id('1'))).toMatchObject({
    status: 'failed',
    error: { code: 'RESTART_INTERRUPTED' },
  });
  expect(next.get('alice', id('2'))).toMatchObject({
    status: 'succeeded',
    callback: 'https://callback.test/done',
  });
  expect(finished).toHaveBeenCalledTimes(2);
  expect(ffmpeg).toHaveBeenCalledOnce();
});

it('does not expose an uncommitted submission or leave a temporary file', async () => {
  const { renders, directory } = await setup();
  await renders.start();
  const file = await renders.saveFile('alice', 'image/png', Buffer.from('fixture'));
  vi.spyOn(fs, 'rename').mockRejectedValueOnce(new Error('storage error'));
  await expect(renders.add('alice', direct(file.id))).rejects.toThrow();
  await renders.idle();
  expect(renders.list('alice')).toEqual([]);
  expect(ffmpeg).not.toHaveBeenCalled();
  expect(await fs.readdir(directory)).toEqual([]);
});

it.each(['running write', 'temporary directory'])(
  'finishes an early %s failure and continues the queue',
  async stage => {
    const { renders, files, finished, instance } = await setup();
    await renders.start();
    const shot = await renders.saveFile('alice', 'image/png', Buffer.from('fixture'));
    const file = await renders.saveFile('alice', 'image/png', Buffer.from('other'));
    const problem = new Error('private storage path');
    if (stage === 'running write') {
      const rename = fs.rename;
      vi.spyOn(fs, 'rename').mockImplementationOnce(rename).mockRejectedValueOnce(problem);
    } else vi.spyOn(fs, 'mkdtemp').mockRejectedValueOnce(problem);
    const a = await renders.add('alice', snapshot(shot.id));
    await renders.idle();
    const b = await renders.add('alice', direct(file.id));
    await renders.idle();
    expect(renders.get('alice', a.id).status).toBe('failed');
    expect(renders.get('alice', a.id).error?.message).not.toContain('private storage path');
    expect(renders.get('alice', b.id).status).toBe('succeeded');
    expect(finished).toHaveBeenCalledTimes(2);
    expect(ffmpeg).toHaveBeenCalledOnce();
    expect((await fs.readdir(files)).sort()).toEqual([file.id, file.id + '.json']);
    const next = instance();
    await next.start();
    expect(next.get('alice', a.id).status).toBe('failed');
    expect(finished).toHaveBeenCalledTimes(2);
  },
);

it('preserves the last committed bytes if recording an interrupted job fails', async () => {
  const { seed, renders, directory, record, instance, finished } = await setup();
  const file = await renders.saveFile('alice', 'image/png', Buffer.from('fixture'));
  const active = {
    id: id('2'),
    caller: 'alice',
    createdAt: 3,
    status: 'running',
    spec: direct(file.id),
  };
  await seed(active);
  await seed(saved);
  vi.spyOn(fs, 'rename').mockRejectedValueOnce(new Error('storage error'));
  await renders.start();
  expect(renders.get('alice', saved.id)).toEqual(saved);
  expect(renders.get('alice', active.id).status).toBe('failed');
  expect(await fs.readFile(record(active.id), 'utf8')).toBe(JSON.stringify(active));
  expect(await fs.readdir(directory)).toHaveLength(2);
  expect(finished).not.toHaveBeenCalled();
  const next = instance();
  await next.start();
  expect(next.get('alice', active.id)).toMatchObject({
    status: 'failed',
    error: { code: 'RESTART_INTERRUPTED' },
  });
  expect(finished).toHaveBeenCalledOnce();
});

it('releases unused music before enqueueing and keeps both original project files', async () => {
  const { root, renders, files } = await setup();
  await renders.start();
  const card = { id: 'pic', mediaId: 'media-' + '1'.repeat(32) };
  const music = { id: 'sound', mediaId: 'media-' + '2'.repeat(32), duration: 3 };
  const image = storedFile(root, 1, card.mediaId);
  const audio = storedFile(root, 1, music.mediaId);
  await writeStored(image, Buffer.from('\x09image/pngpicture'));
  await writeStored(audio, Buffer.from('\x09audio/wavsound'));
  const job = await renderProject({
    root,
    user: 1,
    caller: 'user:1',
    renders,
    options: {},
    project: {
      title: 'short',
      sequence: [{}],
      cards: [card, music],
      music: { cardId: music.id, at: 2 },
    },
    filmPlan: () => ({
      shots: [{ card, from: 0, duration: 1, volume: 1, fadeIn: 0, fadeOut: 0 }],
      skipped: 0,
      sounds: [],
      subtitles: [],
    }),
  });
  expect(job.spec?.stagedFiles).toHaveLength(1);
  await renders.idle();
  expect(renders.get('user:1', job.id).status).toBe('succeeded');
  expect(await fs.readdir(files)).toEqual([]);
  expect(await fs.readFile(image, 'utf8')).toBe('\x09image/pngpicture');
  expect(await fs.readFile(audio, 'utf8')).toBe('\x09audio/wavsound');
});
