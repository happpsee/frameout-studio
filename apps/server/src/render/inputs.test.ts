import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { createApp } from '../app.ts';
import { createSettings, readApiTokens } from '../config.ts';
import { resultPath } from '../engine/execute-image.ts';
import { createFileStore } from '../engine/file-store.ts';
import { Renders } from './renders.ts';
import { readSpec } from './spec.ts';

const encode = vi.hoisted(() =>
  vi.fn(async (args: string[]) => fs.writeFile(args.at(-1)!, 'mock movie')),
);
vi.mock('./ffmpeg.ts', async original => ({
  ...(await original<typeof import('./ffmpeg.ts')>()),
  probe: async (file: string, mime: string) => ({
    path: file,
    still: mime === 'image/png',
    hasAudio: mime === 'audio/wav',
  }),
  ffmpeg: encode,
}));

function gate() {
  let release!: () => void;
  const wait = new Promise<void>(resolve => {
    release = resolve;
  });
  return { wait, release };
}

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'frameout-inputs-'));
  const renders = new Renders(root, null, () => null);
  await renders.start();
  const file = (mime = 'image/png') =>
    renders.saveFile('alice', mime, Buffer.from('media')).then(f => f.id);
  const pause = gate();
  onTestFinished(async () => {
    pause.release();
    await renders.idle();
    vi.restoreAllMocks();
    await fs.rm(root, { recursive: true, force: true });
  });
  return { root, renders, pause, file };
}

const clip = (file: string) => ({ source: { file }, duration: 1 });
const used = { code: 'RENDER_INPUT_IN_USE' };

it('protects restored task and music inputs until the final render ends, for the owner only', async () => {
  const { root, file, pause } = await fixture();
  const music = await file('audio/wav');
  const other = await file();
  await createFileStore(root).put({
    id: 'still',
    kind: 'image',
    provider: 'ark',
    baseUrl: 'https://fixture.invalid',
    model: 'test',
    status: 'succeeded',
    createdAt: Date.now(),
    context: { caller: 'alice' },
    result: { mime: 'image/png' },
  });
  await fs.writeFile(resultPath(root, 'still'), 'still');
  const spec = readSpec({
    clips: [{ source: { task: 'still' }, duration: 1 }],
    music: { source: { file: music } },
  });
  const id = 'render_' + 'a'.repeat(24);
  await fs.writeFile(
    path.join(root, 'renders', id + '.json'),
    JSON.stringify({ id, caller: 'alice', createdAt: 1, status: 'queued', spec }),
  );
  const entered = gate();
  encode.mockImplementationOnce(async args => {
    entered.release();
    await pause.wait;
    await fs.writeFile(args.at(-1)!, 'movie');
  });
  const settings = createSettings({
    tasksDirectory: root,
    apiTokens: readApiTokens('alice:' + 'a'.repeat(32) + ',bob:' + 'b'.repeat(32)),
  });
  const server = http.createServer(createApp(settings, { objectStore: null, fetch: vi.fn() }));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + (server.address() as { port: number }).port + '/api/v1/';
  const call = (route: string, method = 'DELETE', user = 'a', body?: unknown) =>
    fetch(base + route, {
      method,
      headers: { authorization: 'Bearer ' + user.repeat(32), 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  try {
    await entered.wait;
    const paths = ['tasks/still', 'files/' + music];
    for (const route of paths) {
      expect((await call(route, 'DELETE', 'b')).status).toBe(404);
      const response = await call(route);
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ error: used });
    }
    expect((await call('files/' + other)).status).toBe(204);
    expect((await call('renders', 'POST', 'a', spec)).status).toBe(202);
    pause.release();
    await vi.waitFor(async () => {
      const result = (await (await call('renders', 'GET')).json()) as {
        renders: { status: string }[];
      };
      expect(result.renders.map(r => r.status)).toEqual(['succeeded', 'succeeded']);
    });
    for (const route of paths) expect((await call(route)).status).toBe(204);
  } finally {
    pause.release();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});

it('holds repeated clips and project audio in the queue, releases failures and cleans staged files', async () => {
  const { root, renders, file, pause } = await fixture();
  const image = await file();
  const audio = await file('audio/wav');
  const entered = gate();
  encode.mockImplementationOnce(async () => {
    entered.release();
    await pause.wait;
    throw new Error('no output');
  });
  const first = await renders.add('alice', readSpec({ clips: [clip(image)] }));
  await entered.wait;
  const second = await renders.add('alice', {
    ...readSpec({ clips: [clip(image), clip(image)] }),
    overlays: [
      {
        source: { file: audio },
        from: 0,
        at: 0,
        length: 1,
        volume: 1,
        fadeIn: 0,
        fadeOut: 0,
        replace: false,
      },
    ],
    stagedFiles: [audio],
  });
  for (const id of [image, audio])
    await expect(renders.removeFile('alice', id)).rejects.toMatchObject(used);
  pause.release();
  await renders.idle();
  expect(renders.get('alice', first.id).status).toBe('failed');
  expect(renders.get('alice', second.id).status).toBe('succeeded');
  expect(await fs.readdir(path.join(root, 'files'))).toEqual(
    expect.arrayContaining([image, image + '.json']),
  );
  await renders.removeFile('alice', image);
  expect(await fs.readdir(path.join(root, 'files'))).toEqual([]);
});

it('reserves inputs before publishing a queued render and unreserves a failed save', async () => {
  const { renders, file, pause } = await fixture();
  const image = await file();
  const entered = gate();
  vi.spyOn(fs, 'rename').mockImplementationOnce(async () => {
    entered.release();
    await pause.wait;
    throw new Error('full');
  });
  const saving = renders.add('alice', readSpec({ clips: [clip(image)] })).catch(e => e);
  await entered.wait;
  await expect(renders.removeFile('alice', image)).rejects.toMatchObject(used);
  pause.release();
  expect(await saving).toMatchObject({ message: 'full' });
  await renders.removeFile('alice', image);
});

it('does not accept a render during deletion or when only the file metadata remains', async () => {
  const { renders, file, pause } = await fixture();
  const image = await file();
  const entered = gate();
  const rm = fs.rm;
  vi.spyOn(fs, 'rm')
    .mockImplementationOnce(async name => {
      entered.release();
      await pause.wait;
      await rm(name);
    })
    .mockRejectedValueOnce(new Error('busy'));
  const removing = renders.removeFile('alice', image).catch(e => e);
  await entered.wait;
  const add = () => renders.add('alice', readSpec({ clips: [clip(image)] }));
  await expect(add()).rejects.toMatchObject(used);
  pause.release();
  expect(await removing).toMatchObject({ message: 'busy' });
  await expect(add()).rejects.toMatchObject({ code: 'NOT_FOUND' });
  await renders.removeFile('alice', image);
  expect(renders.list('alice')).toEqual([]);
});

it('keeps inputs reserved until the terminal render status is visible', async () => {
  const { renders, file, pause } = await fixture();
  const image = await file();
  const entered = gate();
  const rename = fs.rename;
  vi.spyOn(fs, 'rename').mockImplementation(async (temp, dest) => {
    if (
      String(dest).includes('render_') &&
      JSON.parse(await fs.readFile(temp, 'utf8')).status === 'succeeded'
    ) {
      entered.release();
      await pause.wait;
    }
    await rename(temp, dest);
  });
  const job = await renders.add('alice', readSpec({ clips: [clip(image)] }));
  await entered.wait;
  expect(renders.get('alice', job.id).status).toBe('running');
  await expect(renders.removeFile('alice', image)).rejects.toMatchObject(used);
  pause.release();
  await renders.idle();
  await renders.removeFile('alice', image);
});
