import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { createApp } from './app.ts';
import { createSettings } from './config.ts';
import { storedFile } from './storage.ts';

const tag = 'x-frameout-revision';
const peerTag = 'x-frameout-related-revision';

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'frameout-revisions-'));
  const app = createApp(
    createSettings({
      storageDirectory: root,
      tasksDirectory: path.join(root, 'tasks'),
      accountApi: { url: 'http://example.test', token: 'internal' },
    }),
    { fetch: async () => Response.json({ id: 1 }) },
  );
  const server = http.createServer(app);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api`;
  const request = (route: string, init?: RequestInit) =>
    fetch(base + route, {
      ...init,
      headers: { authorization: 'Bearer fo_pat_test', ...init?.headers },
    });
  const read = (key: string) => request('/storage/' + key);
  const write = (key: string, body: string | Uint8Array, expected?: string, peer?: string) =>
    request('/storage/' + key, {
      method: 'PUT',
      body,
      headers: { ...(expected && { [tag]: expected }), ...(peer && { [peerTag]: peer }) },
    });
  async function close() {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await fs.rm(root, { recursive: true, force: true });
  }
  return { read, write, request, close, file: (key: string) => storedFile(root, 1, key) };
}

it('admits one writer per revision, including creation and removal', async () => {
  const { read, write, close } = await fixture();
  try {
    const key = 'frameout-project-p1';
    const absent = await read(key);
    expect(absent.status).toBe(404);
    expect(absent.headers.get(tag)).toBe('missing');
    const start = await write(key, 'first', 'missing');
    expect(start.status).toBe(204);
    const initial = start.headers.get(tag)!;
    expect(initial).toBeTruthy();
    expect((await read(key)).headers.get(tag)).toBe(initial);
    // A retry after a lost upload acknowledgement must not replace an identical file.
    expect((await write(key, 'first', 'missing')).headers.get(tag)).toBe(initial);
    expect((await write(key, 'stale', 'missing')).status).toBe(409);
    const pair = await Promise.all(['left', 'right'].map(text => write(key, text, initial)));
    expect(pair.map(r => r.status).sort()).toEqual([204, 409]);
    const current = await read(key);
    expect(await current.text()).toBe(pair[0].ok ? 'left' : 'right');
    const latest = current.headers.get(tag)!;
    expect(latest).not.toBe(initial);
    expect((await write(key, '', initial)).status).toBe(409);
    expect((await write(key, '', latest)).headers.get(tag)).toBe('missing');
    expect((await write(key, 'resurrect', latest)).status).toBe(409);
    expect((await read(key)).status).toBe(404);
    expect((await write('frameout-theme', 'olive')).headers.has(tag)).toBe(false);
  } finally {
    await close();
  }
});

it('checks both files so a stale checkpoint or embedded fallback cannot replace newer work', async () => {
  const { read, write, close } = await fixture();
  try {
    const project = 'frameout-project-a';
    const versions = 'frameout-checkpoints-a';
    const base = (await write(project, 'project')).headers.get(tag)!;
    const old = (await write(versions, 'v1')).headers.get(tag)!;
    const current = (await write(versions, 'v2', old, base)).headers.get(tag)!;
    expect((await write(project, 'stale inline', base, old)).status).toBe(409);
    await expect((await read(project)).text()).resolves.toBe('project');
    expect((await write(project, 'changed', base, current)).status).toBe(204);
    expect((await write(versions, 'stale versions', current, base)).status).toBe(409);
    expect(await (await read(versions)).text()).toBe('v2');
  } finally {
    await close();
  }
});

it('rejects a stale browser draft after a personal-token API edit', async () => {
  const { read, write, request, close } = await fixture();
  try {
    const json = { 'content-type': 'application/json' };
    const made = await request('/v1/projects', { method: 'POST', headers: json, body: '{}' });
    const { id, version } = (await made.json()) as { id: string; version: string };
    const key = 'frameout-project-' + id;
    const original = await read(key);
    const before = original.headers.get(tag)!;
    const edit = await request('/v1/projects/' + id, {
      method: 'PATCH',
      headers: json,
      body: JSON.stringify({
        version,
        operations: [{ op: 'add_note', title: '剧本', text: 'new API note' }],
      }),
    });
    expect(edit.status).toBe(200);
    expect((await write(key, await original.text(), before)).status).toBe(409);
    expect(await (await read(key)).text()).toContain('new API note');
  } finally {
    await close();
  }
});

it('requires a current revision for conditional list writes, including the first empty library', async () => {
  const { read, write, close } = await fixture();
  try {
    const key = 'frameout-projects-v1';
    const original = JSON.stringify({ version: 1, projects: [] });
    expect((await read(key)).headers.get(tag)).toBe('missing');
    const created = await write(key, original, 'missing');
    expect(created.status).toBe(204);
    const before = created.headers.get(tag)!;
    const pair = await Promise.all(
      ['a', 'b'].map(id => write(key, JSON.stringify({ version: 1, projects: [{ id }] }), before)),
    );
    expect(pair.map(r => r.status).sort()).toEqual([204, 409]);
    const current = await read(key);
    const revision = current.headers.get(tag);
    expect(revision).toBeTruthy();
    expect(revision).not.toEqual(before);
    expect((await write(key, original, 'missing')).status).toBe(409);
    expect((await write(key, '', before)).status).toBe(409);
    expect(await (await read(key)).text()).toBe(await current.text());
  } finally {
    await close();
  }
});

it('refuses a stale browser edit when the project was moved to trash in a different window', async () => {
  const { read, write, close } = await fixture();
  try {
    const key = 'frameout-project-old';
    const idx = 'frameout-projects-v1';
    await write(idx, JSON.stringify({ version: 1, projects: [{ id: 'old' }] }));
    const version = (await write(key, 'original')).headers.get(tag)!;
    await write(idx, JSON.stringify({ version: 1, projects: [{ id: 'old', deletedAt: 123 }] }));
    expect((await write(key, 'new draft', version)).status).toBe(409);
    expect((await write('frameout-checkpoints-old', '[]', 'missing', version)).status).toBe(409);
    expect(await (await read(key)).text()).toBe('original');
    await write(idx, JSON.stringify({ version: 1, projects: [{ id: 'old' }] }));
    expect((await write(key, 'restored', version)).status).toBe(204);
  } finally {
    await close();
  }
});

const worlds = 'frameout-worlds-v1';
const library = (name: string) => JSON.stringify({ worlds: [{ id: 'w', name }], assets: [] });

it('admits one world library write per revision, including concurrent creation and deletion', async () => {
  const { read, write, close } = await fixture();
  try {
    const absent = await read(worlds);
    expect(absent.status).toBe(404);
    expect(absent.headers.get(tag)).toBe('missing');
    const race = async (expected: string, left: string, right: string) => {
      const pair = await Promise.all([left, right].map(data => write(worlds, data, expected)));
      expect(pair.map(r => r.status).sort()).toEqual([204, 409]);
      const [winner, stale] = pair[0].ok ? pair : [pair[1], pair[0]];
      expect(await stale.json()).toMatchObject({ error: { code: 'VERSION_CONFLICT' } });
      const fresh = winner.headers.get(tag)!;
      expect(fresh).toBeTruthy();
      expect(fresh).not.toBe(expected);
      const current = await read(worlds);
      expect(current.headers.get(tag)).toBe(fresh);
      expect(await current.text()).toBe(pair[0].ok ? left : right);
      return fresh;
    };
    const created = await race('missing', library('新城'), library('旧城'));
    const updated = await race(created, library('山'), library('海'));
    expect((await write(worlds, '', created)).status).toBe(409);
    const latest = await race(updated, library('岛'), '');
    if (latest !== 'missing')
      expect((await write(worlds, '', latest)).headers.get(tag)).toBe('missing');
    expect((await write(worlds, library('过期'), updated)).status).toBe(409);
    expect((await read(worlds)).status).toBe(404);
  } finally {
    await close();
  }
});

it('keeps sparse world libraries, extensions and old orphan assets writable without a revision', async () => {
  const { read, write, close } = await fixture();
  try {
    const sparse = JSON.stringify(
      {
        worlds: [{ id: 'team:1', name: '新城', teamId: 'owner' }],
        assets: [
          { id: 'a', worldId: 'team:1', kind: 'scene', name: '码头', extra: 1 },
          { id: 'b', worldId: 'team:1', kind: 'style', name: '雨', looks: [] },
          {
            id: 'c',
            worldId: 'team:1',
            kind: 'character',
            name: '船长',
            looks: [
              { id: 'old' },
              { id: 'default', images: [] },
              { id: 'new', images: [{ mediaId: 'media-old_pic-1', view: '' }] },
            ],
          },
          { worldId: 'elsewhere', original: { picture: 'old' }, looks: [null] },
        ],
      },
      null,
      2,
    );
    const created = await write(worlds, sparse);
    expect(created.status).toBe(204);
    expect(created.headers.get(tag)).toBeTruthy();
    expect(await (await read(worlds)).text()).toBe(sparse);
    expect((await write(worlds, '{"worlds":[],"assets":[]}')).status).toBe(204);
    expect((await write(worlds, '')).headers.get(tag)).toBe('missing');
  } finally {
    await close();
  }
});

const withLooks = (looks: unknown) =>
  JSON.stringify({
    worlds: [{ id: 'w', name: '山' }],
    assets: [{ id: 'a', worldId: 'w', kind: 'prop', name: '灯', looks }],
  });

const damagedWorlds = [
  withLooks({}),
  withLooks([null]),
  withLooks([{ id: '' }]),
  withLooks([{ id: 'l', images: {} }]),
  withLooks([{ id: 'l', images: [null] }]),
  withLooks([{ id: 'l', images: [{ mediaId: 'media-a' }] }]),
  withLooks([{ id: 'l', images: [{ mediaId: ['media-a'], view: '' }] }]),
  withLooks([{ id: 'l', images: [{ mediaId: 'broken', view: '' }] }]),
  '{"worlds":[',
  '{}',
  '{"worlds":[],"assets":[null]}',
  '{"worlds":[{"id":"w","name":"  "}],"assets":[]}',
  '{"worlds":[{"id":"w","name":"山"}],"assets":[{"worldId":"w","id":"a","kind":"bad","name":"林"}]}',
  new TextEncoder().encode(library('X')).map(byte => (byte === 88 ? 255 : byte)),
];

it('rejects invalid world uploads before replacing a valid library', async () => {
  const { read, write, close } = await fixture();
  try {
    const valid = library('湖');
    const initial = (await write(worlds, valid)).headers.get(tag);
    for (const body of damagedWorlds) {
      const result = await write(worlds, body);
      expect(result.status, String(body)).toBe(400);
      expect(await result.json()).toMatchObject({ error: { code: 'INVALID_REQUEST' } });
    }
    const after = await read(worlds);
    expect(after.headers.get(tag)).toBe(initial);
    expect(await after.text()).toBe(valid);
  } finally {
    await close();
  }
});

it('serves damaged world files verbatim but prevents replacement and removal even by old clients', async () => {
  const { read, write, file, close } = await fixture();
  try {
    const target = file(worlds);
    await fs.mkdir(path.dirname(target), { recursive: true });
    for (const data of ['', ...damagedWorlds]) {
      const bytes = Buffer.from(data);
      await fs.writeFile(target, bytes);
      const recovery = await read(worlds);
      expect(recovery.status).toBe(200);
      expect(Buffer.from(await recovery.arrayBuffer())).toEqual(bytes);
      const expected = recovery.headers.get(tag)!;
      expect((await write(worlds, '', 'missing')).status).toBe(409);
      for (const revision of [expected, undefined]) {
        for (const body of ['', library('覆盖')]) {
          const result = await write(worlds, body, revision);
          expect(result.status, String(data)).toBe(500);
          expect(await result.json()).toMatchObject({ error: { code: 'WORLD_DATA_INVALID' } });
        }
      }
      expect(await fs.readFile(target)).toEqual(bytes);
    }
  } finally {
    await close();
  }
});

it('does not mistake world read failures for absent data on a writable disk', async () => {
  const { read, write, close } = await fixture();
  try {
    const original = library('湖');
    const before = (await write(worlds, original)).headers.get(tag)!;
    vi.spyOn(fs, 'readFile').mockRejectedValueOnce(
      Object.assign(new Error('private'), { code: 'EIO' }),
    );
    const result = await write(worlds, library('海'), before);
    expect(result.status).toBe(503);
    expect(await result.json()).toMatchObject({ error: { code: 'STORAGE_UNAVAILABLE' } });
    expect(await (await read(worlds)).text()).toBe(original);
  } finally {
    vi.restoreAllMocks();
    await close();
  }
});

it('purges a project pair only under the confirmed revision of a valid list that omits it', async () => {
  const { read, write, request, file, close } = await fixture();
  const index = 'frameout-projects-v1';
  const project = 'frameout-project-old';
  const history = 'frameout-checkpoints-old';
  const clean = (key: string, rev?: string) =>
    request('/storage/' + key + '/purge', { method: 'POST', headers: rev ? { [tag]: rev } : {} });
  const list = async (...projects: object[]) =>
    (await write(index, JSON.stringify({ version: 1, projects }))).headers.get(tag)!;
  try {
    await write(project, 'original');
    await write(history, 'versions');
    await write('media-shared', 'picture');
    expect((await clean(project, 'missing')).status).toBe(409);
    const old = await list();
    expect((await clean(project)).status).toBe(400);
    for (const key of ['media-shared', history, 'frameout-studio-v1', index])
      expect((await clean(key, old)).status).toBe(400);
    for (const row of [{ id: 'old' }, { id: 'old', deletedAt: 1 }]) {
      const current = await list(row);
      expect((await clean(project, current)).status).toBe(409);
    }
    const current = await list({ id: 'other' });
    expect((await clean(project, old)).status).toBe(409);
    await fs.writeFile(file(index), '{broken');
    const bad = (await read(index)).headers.get(tag)!;
    expect((await clean(project, bad)).status).toBe(500);
    expect(await (await read(project)).text()).toBe('original');
    expect(await (await read(history)).text()).toBe('versions');
    await fs.writeFile(file(index), JSON.stringify({ version: 1, projects: [{ id: 'other' }] }));
    expect((await clean(project, current)).status).toBe(409);
    const valid = (await read(index)).headers.get(tag)!;
    expect((await clean(project, valid)).status).toBe(204);
    expect((await clean(project, valid)).status).toBe(409);
    expect((await read(project)).status).toBe(404);
    expect((await read(history)).status).toBe(404);
    expect(await (await read('media-shared')).text()).toBe('picture');
  } finally {
    await close();
  }
});
