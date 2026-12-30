import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { createApp } from '../app.ts';
import { createSettings, readApiTokens } from '../config.ts';
import { Engine } from '../engine/engine.ts';
import { createFileStore } from '../engine/file-store.ts';
import { Renders } from './renders.ts';
import { readSpec } from './spec.ts';
import { ffmpeg } from './ffmpeg.ts';

vi.mock('./ffmpeg.ts', async original => ({
  ...(await original<typeof import('./ffmpeg.ts')>()),
  probe: async (file: string) => ({ path: file, still: true, hasAudio: false }),
  ffmpeg: vi.fn(async (args: string[]) => fs.writeFile(args.at(-1)!, 'fixture')),
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

async function fixtures() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'frameout-restore-order-'));
  const dir = path.join(root, 'renders');
  await fs.mkdir(dir);
  const write = async (digit: string, createdAt: number, status = 'queued') => {
    const id = 'render_' + digit.repeat(24);
    const spec = readSpec({ clips: [{ source: { task: 'still' }, duration: 1 }] });
    await fs.writeFile(
      path.join(dir, id + '.json'),
      JSON.stringify({ id, caller: 'alice', createdAt, status, spec }),
    );
    return id;
  };
  return { root, write, remove: () => fs.rm(root, { recursive: true, force: true }) };
}

it('does not start a task-backed render before its engine has loaded the saved task', async () => {
  const { root, write, remove } = await fixtures();
  const id = await write('b', 1);
  await createFileStore(root).put({
    id: 'still',
    kind: 'image',
    provider: 'ark',
    baseUrl: 'https://fixture.invalid',
    model: 'test',
    status: 'succeeded',
    createdAt: 0,
    context: { caller: 'alice' },
    result: { mime: 'image/png' },
  });
  let release!: () => void;
  const loading = new Promise<void>(resolve => {
    release = resolve;
  });
  const start = Engine.prototype.start;
  let loaded = false;
  vi.spyOn(Engine.prototype, 'start').mockImplementation(async function (this: Engine) {
    await loading;
    await start.call(this);
    loaded = true;
  });
  const restore = Renders.prototype.start;
  let done!: (renders: Renders) => void;
  const completed = new Promise<Renders>(resolve => {
    done = resolve;
  });
  let readyAtStart = false;
  vi.spyOn(Renders.prototype, 'start').mockImplementation(async function (this: Renders) {
    readyAtStart = loaded;
    await restore.call(this);
    await this.idle();
    done(this);
  });
  const network = vi.fn();
  try {
    createApp(
      createSettings({ tasksDirectory: root, apiTokens: readApiTokens('alice:' + 'a'.repeat(32)) }),
      { objectStore: null, fetch: network },
    );
    release();
    const renders = await completed;
    expect(readyAtStart).toBe(true);
    expect(renders.get('alice', id).status).toBe('succeeded');
    expect(ffmpeg).toHaveBeenCalledOnce();
    expect(network).not.toHaveBeenCalled();
  } finally {
    await remove();
  }
});

it('restores the waiting queue by creation time and never replays interrupted renders', async () => {
  const { root, write, remove } = await fixtures();
  const later = await write('1', 30);
  const earlier = await write('f', 10);
  const interrupted = await write('5', 20, 'running');
  const completed: string[] = [];
  const renders = new Renders(
    root,
    null,
    () => ({ mime: 'image/png', path: 'image.png' }),
    job => {
      if (job.status === 'succeeded') completed.push(job.id);
    },
  );
  try {
    await renders.start();
    await renders.idle();
    expect(completed).toEqual([earlier, later]);
    expect(renders.get('alice', interrupted).error?.code).toBe('RESTART_INTERRUPTED');
    expect(ffmpeg).toHaveBeenCalledTimes(2);
  } finally {
    await remove();
  }
});
