import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { createApp } from './app.ts';
import { createSettings, readApiTokens } from './config.ts';
import { resultPath } from './engine/execute-image.ts';
import { createFileStore } from './engine/file-store.ts';
import type { ObjectStore } from './object-store.ts';
import { OPENAPI } from './openapi.ts';

const alice = 'a'.repeat(32);
const bob = 'b'.repeat(32);
const image = { provider: 'ark', model: 'seedream', prompt: '雨夜码头', size: '2K' };
const png = 'iVBORw0KGgo=';

function gate() {
  let release!: () => void;
  const wait = new Promise<void>(resolve => (release = resolve));
  return { wait, release };
}

async function fixture() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'frameout-remove-task-'));
  const settings = createSettings({
    tasksDirectory: dir,
    apiTokens: readApiTokens('alice:' + alice + ',bob:' + bob),
    apiLimits: { alice: { daily: 1 } },
    platformKeys: { ark: 'test-only' },
  });
  const provider = vi.fn(async () => Response.json({ data: [{ b64_json: png }] }));
  const put = vi.fn<ObjectStore['put']>().mockResolvedValue(undefined);
  const remove = vi.fn<ObjectStore['remove']>().mockResolvedValue(undefined);
  const objectStore = { put, remove, link: async () => null };
  const deletions = vi.fn();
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
    await fs.rm(dir, { recursive: true, force: true });
  });
  async function open() {
    await close();
    const app = http.createServer(createApp(settings, { fetch: provider, objectStore }));
    app.on('request', req => {
      if (req.method === 'DELETE') deletions();
    });
    server = app;
    await new Promise<void>(resolve => app.listen(0, '127.0.0.1', resolve));
    const base = 'http://127.0.0.1:' + (app.address() as { port: number }).port + '/api/v1';
    return (route: string, method = 'GET', token = alice) =>
      fetch(base + route, {
        method,
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        body: method === 'POST' ? JSON.stringify(image) : undefined,
      });
  }
  async function generate() {
    const call = await open();
    const accepted = await call('/images', 'POST');
    expect(accepted.status).toBe(202);
    const { id } = (await accepted.json()) as { id: string };
    const file = resultPath(dir, id);
    const key = 'tasks/' + id;
    await vi.waitFor(() => expect(put).toHaveBeenCalledWith(key, file, 'image/png'));
    return { call, route: '/' + key, key, file, record: path.join(dir, id + '.json') };
  }
  return { dir, open, generate, provider, put, remove, deletions };
}

async function expectRetry(response: Response) {
  expect(response.status).toBe(503);
  const text = await response.text();
  expect(text).not.toContain('private');
  expect(JSON.parse(text)).toEqual({
    error: { code: 'TASK_DELETE_FAILED', message: expect.stringContaining('重试') },
  });
}

it('waits for the upload before deleting once, without blocking usage or another caller', async () => {
  const { generate, put, remove, deletions, provider } = await fixture();
  const upload = gate();
  const objects = new Set<string>();
  put.mockImplementationOnce(async key => {
    await upload.wait;
    objects.add(key);
  });
  remove.mockImplementationOnce(async key => void objects.delete(key));
  const { call, route, file } = await generate();
  const pending = Promise.all([call(route, 'DELETE'), call(route, 'DELETE')]);
  try {
    await vi.waitFor(() => expect(deletions).toHaveBeenCalledTimes(2));
    expect((await call(route, 'DELETE', bob)).status).toBe(404);
    expect(await (await call('/usage')).json()).toMatchObject({ submitted: 1, active: 0 });
    expect(remove).not.toHaveBeenCalled();
    expect((await call(route)).status).toBe(200);
    expect(await fs.readFile(file)).toEqual(Buffer.from(png, 'base64'));
  } finally {
    upload.release();
  }
  expect((await pending).map(r => r.status)).toEqual([204, 204]);
  expect(remove).toHaveBeenCalledTimes(1);
  expect(objects.size).toBe(0);
  expect(provider).toHaveBeenCalledTimes(1);
});

it('retains the download on remote failure and charges once across a retry and restart', async () => {
  const { generate, open, remove, provider } = await fixture();
  const { call, route, key, file, record } = await generate();
  remove.mockRejectedValueOnce(new Error('private storage details'));
  await expectRetry(await call(route, 'DELETE'));
  expect(remove).toHaveBeenCalledWith(key);
  expect((await call(route)).status).toBe(200);
  const result = await call(route + '/result');
  expect(Buffer.from(await result.arrayBuffer())).toEqual(Buffer.from(png, 'base64'));
  expect(await (await call('/usage')).json()).toMatchObject({ submitted: 1, active: 0 });
  const retry = await open();
  expect((await retry(route, 'DELETE', bob)).status).toBe(404);
  expect((await retry(route, 'DELETE')).status).toBe(204);
  for (const name of [file, record])
    await expect(fs.stat(name)).rejects.toMatchObject({ code: 'ENOENT' });
  const next = await open();
  expect((await next(route, 'DELETE')).status).toBe(404);
  expect(await (await next('/usage')).json()).toMatchObject({ submitted: 1, active: 0 });
  expect((await next('/images', 'POST')).status).toBe(429);
  expect(provider).toHaveBeenCalledTimes(1);
  expect(remove).toHaveBeenCalledTimes(2);
});

it.each(['result', 'record'])('retains the task when removing its local %s fails', async stage => {
  const { generate, remove } = await fixture();
  const { call, route, record, file } = await generate();
  const original = fs.rm;
  const fault = vi.spyOn(fs, 'rm').mockImplementation(async (name, options) => {
    if (name === (stage === 'record' ? record : file)) throw new Error('private ' + name);
    return original(name, options);
  });
  await expectRetry(await call(route, 'DELETE'));
  fault.mockRestore();
  expect((await call(route)).status).toBe(200);
  expect(remove).toHaveBeenCalledTimes(1);
  await fs.access(record);
  if (stage === 'record') await expect(fs.stat(file)).rejects.toMatchObject({ code: 'ENOENT' });
  else await fs.access(file);
  expect((await call(route, 'DELETE')).status).toBe(204);
  expect((await call(route)).status).toBe(404);
  expect(await (await call('/usage')).json()).toMatchObject({ submitted: 1, active: 0 });
});

it('preserves both copies until usage is recorded, even after a failed upload', async () => {
  const { dir, generate, remove, put } = await fixture();
  put.mockRejectedValueOnce(new Error('upload outcome unknown'));
  const { call, file, route } = await generate();
  const usage = path.join(dir, 'usage');
  await fs.writeFile(usage, 'not a directory');
  const denied = await call(route, 'DELETE');
  expect(denied.status).toBe(503);
  expect(await denied.json()).toMatchObject({ error: { code: 'USAGE_UNAVAILABLE' } });
  expect(remove).not.toHaveBeenCalled();
  await fs.access(file);
  await fs.rm(usage);
  expect((await call(route, 'DELETE')).status).toBe(204);
  expect(remove).toHaveBeenCalledTimes(1);
});

it('keeps unfinished tasks and can forget a refused request without an upload', async () => {
  const { open, provider, put, remove } = await fixture();
  const running = gate();
  provider.mockImplementationOnce(async () => {
    await running.wait;
    return Response.json({ error: { message: 'refused' } }, { status: 403 });
  });
  const call = await open();
  const accepted = await call('/images', 'POST');
  const { id } = (await accepted.json()) as { id: string };
  const route = '/tasks/' + id;
  try {
    const denied = await call(route, 'DELETE');
    expect(denied.status).toBe(409);
    expect(await denied.json()).toMatchObject({ error: { code: 'NOT_FINISHED' } });
  } finally {
    running.release();
  }
  await vi.waitFor(async () =>
    expect(await (await call(route)).json()).toMatchObject({ status: 'failed' }),
  );
  expect((await call(route, 'DELETE')).status).toBe(204);
  expect(put).not.toHaveBeenCalled();
  expect(remove).not.toHaveBeenCalled();
});

it('cleans possible uploads after a restart but leaves desktop results alone', async () => {
  const { dir, open, provider, put, remove } = await fixture();
  const saved = createFileStore(dir);
  const task = {
    kind: 'image',
    provider: 'ark',
    baseUrl: 'https://provider.test',
    model: 'm',
    context: { caller: 'alice' },
    createdAt: Date.now(),
  } as const;
  // A crash may leave a completed image marked running or lead to a failed video poll.
  await saved.put({ ...task, id: 'api_image', status: 'running' });
  await saved.put({
    ...task,
    id: 'api_video',
    status: 'failed',
    kind: 'video',
    providerJobId: 'v1',
  });
  await saved.put({ ...task, id: 'desktop', status: 'succeeded', context: { card: 1 } });
  const local = resultPath(dir, 'desktop');
  await fs.writeFile(local, 'untouched');
  const call = await open();
  expect((await call('/tasks/desktop', 'DELETE')).status).toBe(404);
  expect((await call('/tasks/api_image', 'DELETE')).status).toBe(204);
  expect((await call('/tasks/api_video', 'DELETE')).status).toBe(204);
  expect(remove.mock.calls).toEqual([['tasks/api_image'], ['tasks/api_video']]);
  expect(await fs.readFile(local, 'utf8')).toBe('untouched');
  expect((await saved.load()).tasks.map(t => t.id)).toEqual(['desktop']);
  expect(await (await call('/usage')).json()).toMatchObject({ submitted: 2, active: 0 });
  expect(put).not.toHaveBeenCalled();
  expect(provider).not.toHaveBeenCalled();
});

it('documents storage and usage failures under the same DELETE status', () => {
  const description = OPENAPI.paths['/tasks/{id}'].delete.responses[503].description;
  expect(description).toContain('USAGE_UNAVAILABLE');
  expect(description).toContain('TASK_DELETE_FAILED');
});
