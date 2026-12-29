import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterEach, expect, it, vi } from 'vitest';
import { createApp } from './app.ts';
import { createSettings, type Settings } from './config.ts';
import type { FetchImpl } from './relay.ts';

const ANN = 'fo_pat_ann_token';
const BO = 'fo_pat_bo_token';
const OPERATOR = 'fo_pat_operator_token_not_a_person';
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString('base64');
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanup.length) await cleanup.pop()!();
});

// Only FastAPI and the paid provider are simulated. Both MCP and the underlying engine routes
// are the real app, over HTTP, with isolated on-disk project and task directories.
async function start(overrides: Partial<Settings> = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'frameout-mcp-'));
  const users = new Map([
    [ANN, 1],
    [BO, 2],
  ]);
  const provider = vi.fn(() => Response.json({ data: [{ b64_json: PNG }] }));
  const upstream: FetchImpl = async (url, init) => {
    if (url === 'http://accounts/me') {
      const token = new Headers(init.headers).get('authorization')?.slice(7) ?? '';
      if (token === 'fo_pat_service_down') throw new Error('Account service unavailable');
      const id = users.get(token);
      return id ? Response.json({ id }) : new Response(null, { status: 401 });
    }
    if (url.endsWith('/images/generations')) return provider();
    throw new Error('Unexpected request');
  };
  const settings = createSettings({
    tasksDirectory: path.join(dir, 'tasks'),
    storageDirectory: path.join(dir, 'storage'),
    accountApi: { url: 'http://accounts', token: 'internal' },
    apiTokens: { [OPERATOR]: 'operator' },
    platformKeys: { ark: 'mock-provider-key' },
    ...overrides,
  });
  const server = http.createServer(createApp(settings, { fetch: upstream, objectStore: null }));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = new URL(`http://127.0.0.1:${(server.address() as { port: number }).port}/api/mcp`);
  cleanup.push(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await fs.rm(dir, { recursive: true, force: true });
  });
  const connect = async (token: string) => {
    const client = new Client({ name: 'frameout-test', version: '1' });
    await client.connect(
      new StreamableHTTPClientTransport(url, {
        requestInit: { headers: { authorization: `Bearer ${token}` } },
      }),
    );
    cleanup.push(() => client.close());
    return client;
  };
  return { dir, url, connect, users, provider };
}

async function call(
  client: Client,
  name: string,
  args: Record<string, unknown> = {},
  error?: string,
) {
  const reply = await client.callTool({ name, arguments: args });
  const content = reply.content as { text: string }[];
  if (error) expect(reply.isError).toBe(true);
  else expect(reply.isError, content[0].text).toBeFalsy();
  const data = JSON.parse(content[0].text);
  if (error) expect(data.error.code).toBe(error);
  return data;
}

it('checks authorization on initialization and every subsequent request, including revocation', async () => {
  const { url, users, connect } = await start();
  const headers = { authorization: `Bearer ${ANN}` };
  const post = (headers: Record<string, string>) =>
    fetch(url, { method: 'POST', headers, body: '{}' });
  const missing = await post({});
  expect(missing.status).toBe(401);
  expect(missing.headers.get('www-authenticate')).toMatch(/^Bearer/);
  for (const token of [OPERATOR, 'login', 'fo_pat_deleted']) {
    const response = await post({ authorization: `Bearer ${token}` });
    expect(response.status).toBe(401);
    expect(await response.text()).not.toContain(token);
  }
  expect((await post({ authorization: 'Bearer fo_pat_service_down' })).status).toBe(503);
  expect((await post({ ...headers, origin: 'https://other.test' })).status).toBe(403);
  for (const method of ['GET', 'DELETE']) {
    const response = await fetch(url, { method, headers });
    expect(response.status).toBe(405);
    expect(response.headers.get('allow')).toBe('POST');
  }
  const client = await connect(ANN);
  await call(client, 'engine_list_projects');
  users.delete(ANN);
  expect((await post(headers)).status).toBe(401);
  await expect(client.listTools()).rejects.toThrow();
});

it('keeps the endpoint off without the server storage backend', async () => {
  const { url } = await start({ storageDirectory: null });
  expect((await fetch(url, { method: 'POST' })).status).toBe(404);
});

it('offers only engine tools, isolates concurrent users and respects project versions', async () => {
  const { connect } = await start();
  const [ann, bo] = await Promise.all([connect(ANN), connect(BO)]);
  const { tools } = await ann.listTools();
  expect(tools.map(tool => tool.name).sort()).toEqual([
    'engine_create_project',
    'engine_download',
    'engine_edit_project',
    'engine_generate',
    'engine_get_project',
    'engine_import_media',
    'engine_list_projects',
    'engine_render',
    'engine_status',
    'engine_upload',
  ]);
  for (const tool of tools) expect(tool.inputSchema.properties).not.toHaveProperty('path');
  const [a, b] = await Promise.all([
    call(ann, 'engine_create_project', { title: '雨夜' }),
    call(bo, 'engine_create_project', { title: '码头' }),
  ]);
  const [mine, theirs] = await Promise.all([
    call(ann, 'engine_list_projects'),
    call(bo, 'engine_list_projects'),
  ]);
  expect(mine.projects.map((p: any) => p.id)).toEqual([a.id]);
  expect(theirs.projects.map((p: any) => p.id)).toEqual([b.id]);
  await call(bo, 'engine_get_project', { projectId: a.id }, 'NOT_FOUND');
  const edit = {
    projectId: a.id,
    version: a.version,
    operations: [{ op: 'add_note', text: '黄昏' }],
  };
  await call(ann, 'engine_edit_project', edit);
  await call(ann, 'engine_edit_project', edit, 'VERSION_CONFLICT');
  const picture = await call(ann, 'engine_import_media', {
    projectId: a.id,
    mimeType: 'image/png',
    base64: PNG,
    name: '夕阳',
  });
  const project = await call(ann, 'engine_get_project', { projectId: a.id });
  expect(project.notes[0].text).toBe('黄昏');
  expect(project.cards[0]).toMatchObject({ id: picture.cardId, name: '夕阳' });
});

it('transfers bytes without host paths, reuses owned tasks and submits a generation only once', async () => {
  const { dir, connect, provider } = await start();
  const [ann, bo] = await Promise.all([connect(ANN), connect(BO)]);
  const { id } = await call(ann, 'engine_generate', {
    kind: 'image',
    provider: 'ark',
    model: 'seedream',
    prompt: '海边',
    size: '2K',
  });
  await vi.waitFor(async () => {
    expect((await call(ann, 'engine_status', { id })).status).toBe('succeeded');
  });
  expect(await call(ann, 'engine_download', { id })).toEqual({
    mimeType: 'image/png',
    base64: PNG,
  });
  await call(bo, 'engine_download', { id }, 'NOT_FOUND');
  const { id: projectId } = await call(ann, 'engine_create_project');
  await call(ann, 'engine_import_media', { projectId, taskId: id });
  await call(bo, 'engine_import_media', { projectId, taskId: id }, 'NOT_FOUND');
  const file = await call(ann, 'engine_upload', { mimeType: 'image/png', base64: PNG });
  expect(file).toMatchObject({ mime: 'image/png', size: 8 });
  await call(
    bo,
    'engine_render',
    { spec: { clips: [{ source: { file: file.id } }] } },
    'NOT_FOUND',
  );
  const local = path.join(dir, 'secret.png');
  await fs.writeFile(local, 'untouched');
  for (const name of ['engine_upload', 'engine_import_media', 'engine_download']) {
    const reply = await ann.callTool({
      name,
      arguments: { path: local, id, projectId, taskId: id },
    });
    expect(reply.isError).toBe(true);
    expect(JSON.stringify(reply)).not.toContain('untouched');
  }
  expect(await fs.readFile(local, 'utf8')).toBe('untouched');
  await fs.truncate(path.join(dir, 'tasks', id + '.result'), 8 * 1024 * 1024 + 1);
  expect(await call(ann, 'engine_download', { id })).toEqual({
    mimeType: 'image/png',
    downloadPath: `/api/v1/tasks/${id}/result`,
  });
  expect(provider).toHaveBeenCalledTimes(1);
});

it('reports invalid index metadata through project tools without creating new files', async () => {
  const { connect, dir } = await start();
  const ann = await connect(ANN);
  const { id, version } = await call(ann, 'engine_create_project');
  const root = path.join(dir, 'storage/users/1');
  const before = await fs.readdir(root);
  const index = path.join(root, 'frameout-projects-v1');
  const data = JSON.stringify({ version: 1, projects: [{ id, coverKind: 'poster' }] });
  await fs.writeFile(index, data);
  const error = 'PROJECT_DATA_INVALID';
  await call(ann, 'engine_list_projects', {}, error);
  await call(ann, 'engine_get_project', { projectId: id }, error);
  await call(ann, 'engine_create_project', { title: '新项目' }, error);
  await call(
    ann,
    'engine_edit_project',
    {
      projectId: id,
      version,
      operations: [{ op: 'add_note', text: '剧本' }],
    },
    error,
  );
  expect(await fs.readFile(index, 'utf8')).toBe(data);
  expect((await fs.readdir(root)).sort()).toEqual(before.sort());
});
