import streams from 'node:fs';
import fs from 'node:fs/promises';
import { PassThrough } from 'node:stream';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { createApp } from './app.ts';
import { createSettings } from './config.ts';
import { storedFile, writeStored } from './storage.ts';

const index = 'frameout-projects-v1';
const projects = '/api/v1/projects';
const raw = '/api/storage/';
const post = { method: 'POST', body: '{}' };
const image = { method: 'POST', headers: { 'content-type': 'image/png' }, body: 'fixture' };

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'frameout-storage-test-'));
  const storageDirectory = path.join(root, 'storage');
  const file = (key: string) => storedFile(storageDirectory, 1, key);
  const dir = path.dirname(file(index));
  const settings = createSettings({
    storageDirectory,
    tasksDirectory: path.join(root, 'tasks'),
    accountApi: { url: 'http://accounts.test', token: 'internal' },
  });
  const server = http.createServer(
    createApp(settings, { objectStore: null, fetch: async () => Response.json({ id: 1 }) }),
  );
  onTestFinished(async () => {
    vi.restoreAllMocks();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await fs.rm(root, { recursive: true, force: true, maxRetries: 4 });
  });
  await new Promise<void>(ok => server.listen(0, '127.0.0.1', ok));
  const base = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
  const call = (route: string, init: RequestInit = {}) =>
    fetch(base + route, {
      ...init,
      headers: {
        authorization: 'Bearer fo_pat_fixture',
        'content-type': 'application/json',
        ...init.headers,
      },
    });
  const create = async () => {
    const reply = await call(projects, post);
    expect(reply.status).toBe(201);
    const { id } = (await reply.json()) as { id: string };
    return { project: projects + '/' + id, main: file('frameout-project-' + id) };
  };
  async function storageError(response: Response, status = 503) {
    expect.soft(response.status).toBe(status);
    expect.soft(await response.text()).not.toContain(root);
  }
  return { call, file, dir, storageError, create };
}

it('only treats an absent storage value or project as missing', async () => {
  const { call, file, dir, storageError, create } = await fixture();
  expect((await call(raw + index)).status).toBe(404);
  expect(await (await call(projects)).json()).toEqual({ projects: [] });
  const { project, main } = await create();
  await fs.unlink(main);
  expect((await call(project)).status).toBe(404);
  await fs.mkdir(main);
  await storageError(await call(project));
  await storageError(await call(raw + path.basename(main)));
  await fs.unlink(file(index));
  await fs.mkdir(file(index));
  await storageError(await call(raw + index));
  await storageError(await call(projects));
  await storageError(await call(projects, post));
  expect((await fs.readdir(dir)).sort()).toEqual([path.basename(main), index].sort());
});

it('does not overwrite a real index when its read fails on an otherwise writable disk', async () => {
  const { call, file, dir, storageError, create } = await fixture();
  await create();
  const before = await fs.readFile(file(index));
  const files = await fs.readdir(dir);
  const error = Object.assign(new Error('Read failed at ' + file(index)), { code: 'EIO' });
  const reader = vi.spyOn(fs, 'readFile').mockRejectedValueOnce(error);
  const result = await call(projects, post);
  expect(reader.mock.calls[0][0]).toBe(file(index));
  reader.mockRestore();
  await storageError(result);
  expect.soft(await fs.readFile(file(index))).toEqual(before);
  expect((await fs.readdir(dir)).sort()).toEqual(files.sort());
});

it('rejects unreadable or unsupported indexes without replacing them with an empty library', async () => {
  const { call, file, dir, storageError } = await fixture();
  await fs.mkdir(dir, { recursive: true });
  const damaged = [
    '',
    '{',
    '{"version":2,"projects":[]}',
    '{"version":1,"projects":null}',
    '{"version":1,"projects":[null]}',
    '{"version":1,"projects":[{"id":"p"},{"id":"p"}]}',
    Buffer.concat([
      Buffer.from('{"version":1,"projects":[{"id":"p","title":"'),
      Buffer.of(255),
      Buffer.from('"}]}'),
    ]),
  ];
  for (const bytes of damaged) {
    await fs.writeFile(file(index), bytes);
    await storageError(await call(projects), 500);
    await storageError(await call(projects, post), 500);
    expect.soft(await fs.readFile(file(index))).toEqual(Buffer.from(bytes));
  }
  expect(await fs.readdir(dir)).toEqual([index]);
});

it('never replaces a damaged project with a default canvas when media are added', async () => {
  const { call, file, dir, storageError, create } = await fixture();
  const { project, main } = await create();
  const before = await fs.readFile(file(index));
  for (const data of [
    '',
    '{',
    '{}',
    '{"version":2,"cards":[],"sequence":[]}',
    '{"version":1,"cards":[]}',
    '{"version":1,"sequence":[],"cards":null}',
  ]) {
    await fs.writeFile(main, data);
    await storageError(await call(project), 500);
    await storageError(await call(project + '/media', image), 500);
    expect.soft(await fs.readFile(main, 'utf8')).toBe(data);
  }
  expect.soft(await fs.readFile(file(index))).toEqual(before);
  expect((await fs.readdir(dir)).sort()).toEqual([index, path.basename(main)].sort());
});

it('reports storage faults when checking or reading media, but keeps missing-media behavior', async () => {
  const { call, dir, file, storageError, create } = await fixture();
  const { project } = await create();
  const added = await call(project + '/media', image);
  const { cardId, version } = (await added.json()) as { cardId: string; version: string };
  const edit = await call(project, {
    method: 'PATCH',
    body: JSON.stringify({
      version,
      operations: [{ op: 'set_film', shots: [{ cardId, seconds: 2 }] }],
    }),
  });
  expect(edit.status).toBe(200);
  const media = file((await fs.readdir(dir)).find(name => name.startsWith('media-'))!);
  const original = fs.readFile.bind(fs);
  const read = vi.spyOn(fs, 'readFile').mockImplementation(async (pathname, options) => {
    if (pathname === media)
      throw Object.assign(new Error('private path ' + media), { code: 'EACCES' });
    return original(pathname, options);
  });
  await storageError(await call(project + '/render', post));
  read.mockRestore();
  await fs.unlink(media);
  expect((await call(project + '/render', post)).status).toBe(409);
  await fs.mkdir(media);
  await storageError(await call(project));
});

it('cleans up a failed write or rename and leaves the original and other temporary files alone', async () => {
  const { file, dir, call, storageError } = await fixture();
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(file('original'), 'keep');
  await fs.writeFile(file('original.other.partial'), 'separate');
  const writeFile = fs.writeFile.bind(fs);
  const full = Object.assign(new Error('full'), { code: 'ENOSPC' });
  const spy = vi.spyOn(fs, 'writeFile').mockImplementationOnce(async temp => {
    await writeFile(temp, 'partial');
    throw full;
  });
  await expect(writeStored(file('original'), 'replacement')).rejects.toBe(full);
  spy.mockRestore();
  expect(await fs.readFile(file('original'), 'utf8')).toBe('keep');
  const rename = vi
    .spyOn(fs, 'rename')
    .mockRejectedValueOnce(Object.assign(new Error('rename failed'), { code: 'EEXIST' }));
  await storageError(await call(raw + 'original', { method: 'PUT', body: 'new' }), 500);
  rename.mockRestore();
  expect(await fs.readFile(file('original'), 'utf8')).toBe('keep');
  await fs.mkdir(file('target'));
  await storageError(await call(raw + 'target', { method: 'PUT', body: 'write' }), 500);
  expect((await fs.readdir(dir)).sort()).toEqual(['original', 'original.other.partial', 'target']);
});

it('keeps normal range responses and reports a stream read failure after stat succeeds', async () => {
  const { call, file, dir, storageError } = await fixture();
  await fs.mkdir(dir, { recursive: true });
  const item = file('media');
  await fs.writeFile(item, 'abcdef');
  const range = (range: string) => call(raw + 'media', { headers: { range } });
  const part = await range('bytes=1-3');
  expect(part.status).toBe(206);
  expect(await part.text()).toBe('bcd');
  expect((await range('bytes=40-')).status).toBe(416);
  const spy = vi.spyOn(streams, 'createReadStream').mockImplementationOnce(() => {
    const stream = new PassThrough();
    queueMicrotask(() =>
      stream.destroy(Object.assign(new Error('denied ' + item), { code: 'EACCES' })),
    );
    return stream as unknown as streams.ReadStream;
  });
  const failed = await range('bytes=1-3');
  spy.mockRestore();
  await storageError(failed);
  expect(failed.headers.has('content-range')).toBe(false);
});

const revision = 'x-frameout-revision';
const library = (...projects: unknown[]) => JSON.stringify({ version: 1, projects });
const put = (body: RequestInit['body'], expected?: string): RequestInit => ({
  method: 'PUT',
  body,
  headers: expected ? { [revision]: expected } : undefined,
});

it('protects the whole library when a different row is unreadable by the studio', async () => {
  const { call, file, dir, create } = await fixture();
  const { project, main } = await create();
  const { version } = (await (await call(project)).json()) as { version: string };
  const original = await fs.readFile(main);
  const id = path.basename(main).slice('frameout-project-'.length);
  const bad = library({ id }, { id: 'broken', teamWalletUser: 42 });
  await fs.writeFile(file(index), bad);
  const patch = {
    method: 'PATCH',
    body: JSON.stringify({
      version,
      operations: [{ op: 'add_note', title: '剧本', text: 'edit' }],
    }),
  };
  for (const reply of [
    await call(projects),
    await call(project),
    await call(project, patch),
    await call(project + '/media', image),
    await call(projects, post),
  ]) {
    expect.soft(reply.status).toBe(500);
    expect.soft(await reply.json()).toMatchObject({ error: { code: 'PROJECT_DATA_INVALID' } });
  }
  expect.soft(await fs.readFile(file(index), 'utf8')).toBe(bad);
  expect.soft(await fs.readFile(main)).toEqual(original);
  expect((await fs.readdir(dir)).sort()).toEqual([index, path.basename(main)].sort());
});

it('treats deletedAt zero as trashed in API lists, opens and edits', async () => {
  const { call, file, create } = await fixture();
  const { project, main } = await create();
  const id = path.basename(main).slice('frameout-project-'.length);
  const trashed = library({ id, deletedAt: 0 });
  await fs.writeFile(file(index), trashed);
  expect.soft(await (await call(projects)).json()).toEqual({ projects: [] });
  expect.soft((await call(project)).status).toBe(404);
  expect.soft((await call(project + '/media', image)).status).toBe(404);
  const current = (await call(raw + path.basename(main))).headers.get(revision)!;
  expect((await call(raw + path.basename(main), put('edit', current))).status).toBe(409);
  expect(await fs.readFile(file(index), 'utf8')).toBe(trashed);
});

it('rejects malformed uploads on both new and existing libraries, including without a revision', async () => {
  const { call, file } = await fixture();
  const target = raw + index;
  const healthy = library({ id: 'film' });
  const input = [
    ' ',
    library({ id: 'a', cardCount: -1 }),
    library({ id: 'a' }, { id: 'a' }),
    '{"version":2,"projects":[]}',
    '{"version":1,"projects":[],"future":9007199254740993}',
    Buffer.concat([
      Buffer.from('{"version":1,"projects":[],"x":"'),
      Buffer.of(255),
      Buffer.from('"}'),
    ]),
  ];
  expect.soft((await call(target, put(input[0]!, 'missing'))).status).toBe(400);
  expect.soft((await call(target)).status).toBe(404);
  for (const body of input) {
    await writeStored(file(index), healthy);
    const current = (await call(target)).headers.get(revision)!;
    for (const expected of [undefined, current]) {
      expect.soft((await call(target, put(body, expected))).status).toBe(400);
      expect.soft(await fs.readFile(file(index), 'utf8')).toBe(healthy);
    }
  }
});

it('keeps damaged or newer files downloadable and blocks overwrites and removals', async () => {
  const { call, file } = await fixture();
  const target = raw + index;
  for (const bytes of [
    '',
    '{',
    '{"version":2,"projects":[]}',
    library({ id: 'a', title: 4 }),
    Buffer.of(255),
  ]) {
    for (const body of [library(), '']) {
      for (const conditional of [false, true]) {
        await writeStored(file(index), bytes);
        const read = await call(target);
        expect(read.status).toBe(200);
        expect(Buffer.from(await read.arrayBuffer())).toEqual(Buffer.from(bytes));
        const expected = conditional ? read.headers.get(revision)! : undefined;
        const result = await call(target, put(body, expected));
        expect.soft(result.status).toBe(500);
        expect.soft(await fs.readFile(file(index)).catch(() => null)).toEqual(Buffer.from(bytes));
      }
    }
  }
});

it('blocks conditional saves when the trash state cannot safely be determined', async () => {
  const { call, file } = await fixture();
  const bad = library({ id: 'a' }, { id: 'b', deletedAt: 'bad' });
  await writeStored(file(index), bad);
  for (const key of ['frameout-project-a', 'frameout-checkpoints-a']) {
    const response = await call(raw + key, put('data', 'missing'));
    expect.soft(response.status).toBe(500);
    expect.soft((await call(raw + key)).status).toBe(404);
  }
  expect((await call(raw + 'frameout-theme', put('light'))).status).toBe(204);
});

it('still supports sparse v1 rows, old clients, extensions and explicit removal of a healthy index', async () => {
  const { call, file } = await fixture();
  const target = raw + index;
  const entry = { id: 'a', storage: 'legacy', team: { id: 't', future: 1 }, custom: ['x'] };
  const data = { version: 1, projects: [entry], layout: { sort: 'newest' } };
  expect((await call(target, put(library()))).status).toBe(204);
  expect((await call(target, put(JSON.stringify(data)))).status).toBe(204);
  expect((await call(projects, post)).status).toBe(201);
  const saved = JSON.parse(await fs.readFile(file(index), 'utf8'));
  expect(saved.layout).toEqual(data.layout);
  expect(saved.projects[0]).toEqual(entry);
  expect((await call(target, put(''))).headers.get(revision)).toBe('missing');
  expect((await call(target)).status).toBe(404);
  expect((await call(target, put(''))).status).toBe(204);
});

it('rejects a stale revision before parsing and does not treat a failed read as an empty index', async () => {
  const { call, file, storageError } = await fixture();
  const target = raw + index;
  const original = library({ id: 'p' });
  await writeStored(file(index), original);
  expect((await call(target, put('{', 'missing'))).status).toBe(409);
  const error = Object.assign(new Error('Read failed at ' + file(index)), { code: 'EIO' });
  const reader = vi.spyOn(fs, 'readFile').mockRejectedValueOnce(error);
  const result = await call(target, put(library()));
  reader.mockRestore();
  await storageError(result);
  expect(await fs.readFile(file(index), 'utf8')).toBe(original);
});
