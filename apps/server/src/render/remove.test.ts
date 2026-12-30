import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { createApp } from '../app.ts';
import { createSettings, readApiTokens } from '../config.ts';
import type { ObjectStore } from '../object-store.ts';
import { OPENAPI } from '../openapi.ts';
import { Renders } from './renders.ts';

const alice = 'a'.repeat(32);
const bob = 'b'.repeat(32);
const id = 'render_' + '1'.repeat(24);
const key = 'renders/' + id + '.mp4';
const saved = JSON.stringify({
  id,
  caller: 'alice',
  status: 'succeeded',
  createdAt: 1,
  finishedAt: 2,
});

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'frameout-remove-render-'));
  const movie = path.join(root, key);
  const record = path.join(root, 'renders', id + '.json');
  const remove = vi.fn<ObjectStore['remove']>().mockResolvedValue(undefined);
  const store = { remove, put: vi.fn(), link: vi.fn().mockResolvedValue(null) };
  const settings = createSettings({
    tasksDirectory: root,
    apiTokens: readApiTokens('alice:' + alice + ',bob:' + bob),
  });
  let server: http.Server | undefined;
  async function close() {
    if (!server) return;
    const active = server;
    active.closeAllConnections();
    await new Promise(resolve => active.close(resolve));
    server = undefined;
  }
  onTestFinished(async () => {
    vi.restoreAllMocks();
    await close();
    await fs.rm(root, { recursive: true, force: true });
  });
  await fs.mkdir(path.dirname(movie));
  await fs.writeFile(movie, 'mock movie');
  await fs.writeFile(record, saved);
  async function open(objectStore: ObjectStore | null = store) {
    await close();
    const app = http.createServer(createApp(settings, { fetch: vi.fn(), objectStore }));
    server = app;
    await new Promise<void>(resolve => app.listen(0, '127.0.0.1', resolve));
    const base = 'http://127.0.0.1:' + (app.address() as { port: number }).port + '/api/v1';
    return (method = 'GET', token = alice, suffix = '') =>
      fetch(base + '/renders/' + id + suffix, {
        method,
        headers: { authorization: 'Bearer ' + token },
      });
  }
  return { root, record, movie, open, store, remove };
}

async function expectRetry(response: Response) {
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({
    error: { code: 'RENDER_DELETE_FAILED', message: expect.stringContaining('重试') },
  });
}

it('keeps the local result and record across a remote deletion failure and a restart', async () => {
  const { record, movie, open, remove } = await fixture();
  const call = await open();
  remove.mockRejectedValueOnce(new Error('private storage details'));
  expect((await call('DELETE', bob)).status).toBe(404);
  expect(remove).not.toHaveBeenCalled();
  const failure = await call('DELETE');
  expect(await failure.clone().text()).not.toContain('private');
  await expectRetry(failure);
  expect(remove).toHaveBeenCalledWith(key);
  expect(await fs.readFile(record, 'utf8')).toBe(saved);
  expect((await call()).status).toBe(200);
  expect(await (await call('GET', alice, '/result')).text()).toBe('mock movie');

  const retry = await open();
  expect((await retry('DELETE')).status).toBe(204);
  expect(remove).toHaveBeenCalledTimes(2);
  for (const file of [record, movie])
    await expect(fs.stat(file)).rejects.toMatchObject({ code: 'ENOENT' });
  expect((await retry()).status).toBe(404);
  expect((await retry('DELETE')).status).toBe(404);
  expect(remove).toHaveBeenCalledTimes(2);
});

it.each(['movie', 'record'] as const)(
  'retains the render when local %s deletion fails',
  async stage => {
    const { record, movie, open, remove } = await fixture();
    const call = await open();
    const original = fs.rm;
    const failed = vi.spyOn(fs, 'rm').mockImplementation(async (file, options) => {
      if (file === (stage === 'movie' ? movie : record)) throw new Error('cannot delete ' + file);
      return original(file, options);
    });
    const failure = await call('DELETE');
    failed.mockRestore();
    expect(await failure.clone().text()).not.toContain(record);
    expect(await failure.clone().text()).not.toContain(movie);
    await expectRetry(failure);
    expect(remove).toHaveBeenCalledTimes(1);
    expect(await fs.readFile(record, 'utf8')).toBe(saved);
    expect((await call()).status).toBe(200);
    if (stage === 'record') await expect(fs.stat(movie)).rejects.toMatchObject({ code: 'ENOENT' });
    else expect(await fs.readFile(movie, 'utf8')).toBe('mock movie');
    expect((await call('DELETE')).status).toBe(204);
    expect((await call()).status).toBe(404);
  },
);

it('shares a pending removal only between requests from the same caller', async () => {
  const { root, store, remove } = await fixture();
  const renders = new Renders(root, store, () => null);
  await renders.start();
  let release!: () => void;
  const gate = new Promise<void>(resolve => (release = resolve));
  remove.mockImplementationOnce(() => gate);
  const first = renders.remove('alice', id);
  const second = renders.remove('alice', id);
  const results = Promise.allSettled([first, second]);
  await expect(renders.remove('bob', id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  release();
  expect((await results).map(r => r.status)).toEqual(['fulfilled', 'fulfilled']);
  expect(remove).toHaveBeenCalledTimes(1);
  expect(renders.list('alice')).toEqual([]);
});

it('removes local records even when a result is already absent and S3 is disabled', async () => {
  const { open, movie, remove } = await fixture();
  await fs.rm(movie);
  const call = await open(null);
  expect((await call('DELETE')).status).toBe(204);
  expect(remove).not.toHaveBeenCalled();
  expect((await call()).status).toBe(404);
});

it('documents deletion errors separately from a missing or unfinished render', () => {
  expect(OPENAPI.paths['/renders/{id}'].delete.responses).toMatchObject({
    204: {},
    404: {},
    409: {},
    503: { description: expect.stringContaining('RENDER_DELETE_FAILED') },
  });
});
