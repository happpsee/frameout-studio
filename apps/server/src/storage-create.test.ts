import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { STORAGE_REVISION } from '@frameout/shared';
import { createApp } from './app.ts';
import { createSettings } from './config.ts';
import { storedFile } from './storage.ts';

const project = 'frameout-project-p1';
const history = 'frameout-checkpoints-p1';
const index = 'frameout-projects-v1';
const media = 'media-old_A-1';

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'frameout-copy-'));
  const settings = createSettings({
    storageDirectory: root,
    accountApi: { url: 'http://accounts.test', token: 'internal' },
  });
  const server = http.createServer(
    createApp(settings, {
      objectStore: null,
      fetch: async (_, init) => {
        const auth = new Headers(init?.headers).get('authorization');
        return auth === 'Bearer ann' || auth === 'Bearer bo'
          ? Response.json({ id: auth === 'Bearer ann' ? 1 : 2 })
          : new Response(null, { status: 401 });
      },
    }),
  );
  onTestFinished(async () => {
    vi.restoreAllMocks();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await fs.rm(root, { recursive: true, force: true, maxRetries: 4 });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + (server.address() as { port: number }).port + '/api/storage';
  const request = (route: string, method = 'GET', body?: string, who = 'ann', revision?: string) =>
    fetch(base + route, {
      method,
      body,
      headers: {
        authorization: 'Bearer ' + who,
        ...(revision && { [STORAGE_REVISION]: revision }),
      },
    });
  const read = (key: string) => request('/' + key);
  const write = (key: string, body: string, revision?: string) =>
    request('/' + key, 'PUT', body, 'ann', revision);
  const copy = (key: string, bytes: string, who?: string) =>
    request('/' + key + '/create', 'POST', bytes, who);
  const pair = (canvas: string, versions = '') =>
    request(
      '/' + project + '/create?canvas=' + Buffer.byteLength(canvas),
      'POST',
      canvas + versions,
    );
  return { read, write, copy, pair, request, file: (key: string) => storedFile(root, 1, key) };
}

it('advertises create-only storage and confines it to a signed-in user’s media and projects', async () => {
  const { request, copy, pair, read } = await fixture();
  expect((await request('')).headers.get('x-frameout-create')).toBe('1');
  expect((await copy(media, 'mine', 'bad')).status).toBe(401);
  expect((await copy(media, 'mine')).status).toBe(204);
  expect((await copy(media, 'theirs', 'bo')).status).toBe(204);
  expect(await (await read(media)).text()).toBe('mine');
  for (const key of [index, history, 'frameout-theme', 'media-', 'frameout-project-A'])
    expect((await copy(key, 'invalid')).status).toBe(400);
  for (const size of ['0', '1.5', '-1', '4', '1&canvas=2'])
    expect((await request('/' + project + '/create?canvas=' + size, 'POST', 'abc')).status).toBe(
      400,
    );
  expect((await copy(project, 'abc')).status).toBe(400);
  expect((await pair('')).status).toBe(400);
  expect((await copy(media, '')).status).toBe(400);
  expect((await read(project)).status).toBe(404);
  expect(await (await read(media)).text()).toBe('mine');
});

it('permits one concurrent media creator and exact retries without changing ordinary PUT semantics', async () => {
  const { read, copy, write, file } = await fixture();
  const pair = await Promise.all(['first', 'other'].map(data => copy(media, data)));
  expect(pair.map(item => item.status).sort()).toEqual([204, 409]);
  const accepted = pair[0].ok ? 'first' : 'other';
  const before = await fs.stat(file(media));
  expect((await copy(media, accepted)).status).toBe(204);
  expect((await fs.stat(file(media))).ino).toBe(before.ino);
  expect(await (await read(media)).text()).toBe(accepted);
  expect((await write(media, 'new')).status).toBe(204);
  expect((await write(media, '')).status).toBe(204);
  expect((await read(media)).status).toBe(404);
});

it('compares both files on every retry, including no versions, before publishing either one', async () => {
  const { read, pair, write } = await fixture();
  await write(history, 'old');
  expect((await pair('城')).status).toBe(409);
  expect((await pair('城', 'different')).status).toBe(409);
  expect((await read(project)).status).toBe(404);
  expect((await pair('城', 'old')).status).toBe(204);
  const before = (await read(project)).headers.get(STORAGE_REVISION);
  expect((await pair('城', 'old')).status).toBe(204);
  expect((await read(project)).headers.get(STORAGE_REVISION)).toBe(before);
  for (const [canvas, versions] of [
    ['岛', 'old'],
    ['城', 'new'],
    ['城', ''],
  ]) {
    const result = await pair(canvas, versions);
    expect(result.status).toBe(409);
    expect(await result.json()).toMatchObject({ error: { code: 'VERSION_CONFLICT' } });
  }
  expect(await (await read(project)).text()).toBe('城');
  expect(await (await read(history)).text()).toBe('old');
});

it('does not attach a competing history to a finished project or repair listed or trashed entries', async () => {
  const { read, pair, write } = await fixture();
  const attempts = await Promise.all([pair('canvas'), pair('canvas', 'versions')]);
  expect(attempts.map(result => result.status).sort()).toEqual([204, 409]);
  expect((await read(history)).status).toBe(attempts[0].ok ? 404 : 200);
  await write(project, '');
  await write(history, '');
  for (const row of [{ id: 'p1' }, { id: 'p1', deletedAt: 1 }]) {
    await write(index, JSON.stringify({ version: 1, projects: [row] }));
    expect((await pair('canvas', 'v1')).status).toBe(409);
    expect((await read(project)).status).toBe(404);
    expect((await read(history)).status).toBe(404);
  }
});

it('can finish an interrupted copy with matching history and never replaces a failed read', async () => {
  const { read, pair, file, copy } = await fixture();
  const rename = fs.rename;
  vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
    if (to === file(project)) throw new Error('disk full');
    await rename(from, to);
  });
  expect((await pair('canvas', 'saved')).status).toBe(500);
  vi.restoreAllMocks();
  expect((await read(project)).status).toBe(404);
  expect(await (await read(history)).text()).toBe('saved');
  expect((await pair('canvas')).status).toBe(409);
  expect((await pair('canvas', 'saved')).status).toBe(204);
  await fs.mkdir(file(media));
  expect((await copy(media, 'replacement')).status).toBe(503);
  expect((await fs.stat(file(media))).isDirectory()).toBe(true);
});

it.each([
  'create',
  'same canvas',
  'same history',
  'new canvas',
  'new history',
  'no row',
  'recent',
  'legacy',
  'restored',
])('blocks delayed purge after %s even before an importer publishes its list', async scenario => {
  const { write, read, request, pair } = await fixture();
  const list = (...projects: object[]) => write(index, JSON.stringify({ version: 1, projects }));
  await write(project, 'abc');
  await write(history, 'def');
  if (scenario !== 'no row')
    await list({
      id: 'p1',
      deletedAt: scenario === 'recent' ? Date.now() : 1,
      ...(scenario === 'legacy' ? { storage: 'legacy' } : {}),
    });
  let removed = await list();
  if (scenario === 'restored') {
    await list({ id: 'p1' });
    removed = await list();
  }
  if (scenario === 'create') expect((await pair('abc', 'def')).status).toBe(204);
  if (scenario === 'same canvas') expect((await write(project, 'abc', 'missing')).status).toBe(204);
  if (scenario === 'new canvas') expect((await write(project, 'ABC')).status).toBe(204);
  if (scenario === 'same history')
    expect((await write(history, 'def', 'missing')).status).toBe(204);
  if (scenario === 'new history') expect((await write(history, 'DEF')).status).toBe(204);
  const revision = removed.headers.get(STORAGE_REVISION)!;
  const result = await request('/' + project + '/purge', 'POST', undefined, 'ann', revision);
  expect(result.status).toBe(409);
  expect(await (await read(project)).text()).toBe(scenario === 'new canvas' ? 'ABC' : 'abc');
  expect(await (await read(history)).text()).toBe(scenario === 'new history' ? 'DEF' : 'def');
});
