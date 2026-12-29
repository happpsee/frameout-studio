import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { createApp } from './app.ts';
import { createSettings } from './config.ts';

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
  const write = (key: string, body: string, expected?: string, peer?: string) =>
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
  return { read, write, request, close };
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
