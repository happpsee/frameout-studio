import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { createApp } from './app.ts';
import { settingsFromEnv } from './config.ts';
import { createFileStore } from './engine/file-store.ts';
import type { FetchImpl } from './relay.ts';

const A = 'a'.repeat(32);
const B = 'b'.repeat(32);
const OTHER_A = 'x'.repeat(32);
const PAT = 'fo_pat_test';
const image = { provider: 'ark', model: 'seedream', prompt: 'test', size: '2K' };
const video = {
  provider: 'ark',
  model: 'seedance',
  prompt: 'test',
  ratio: '16:9',
  duration: 5,
  resolution: '720p',
};
const refused = () => Response.json({ error: { message: 'refused' } }, { status: 403 });

async function fixture(limits: string, provider: FetchImpl, maxActive = '') {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'frameout-usage-'));
  const settings = settingsFromEnv({
    FRAMEOUT_TASKS_DIR: dir,
    FRAMEOUT_API_TOKENS: `alice:${A},alice:${OTHER_A},bob:${B}`,
    FRAMEOUT_API_LIMITS: limits,
    FRAMEOUT_API_MAX_ACTIVE: maxActive,
    FRAMEOUT_PLATFORM_ARK_KEY: 'test-only',
    FRAMEOUT_ACCOUNT_API_URL: 'https://accounts.test',
    FRAMEOUT_INTERNAL_TOKEN: 'internal',
  });
  settings.sweepHolds = false;
  const mock: FetchImpl = async (url, init) =>
    url.endsWith('/me') ? Response.json({ id: 7 }) : provider(url, init);
  let server: http.Server | undefined;
  async function close() {
    if (!server) return;
    server.closeAllConnections();
    await new Promise(resolve => server!.close(resolve));
    server = undefined;
  }
  onTestFinished(async () => {
    await close();
    await fs.rm(dir, { force: true, recursive: true, maxRetries: 3 });
  });
  async function open() {
    await close();
    const app = http.createServer(createApp(settings, { fetch: mock, objectStore: null }));
    server = app;
    await new Promise<void>(resolve => app.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${(app.address() as { port: number }).port}/api/v1`;
    return async (token: string, route: string, body?: unknown, method = body ? 'POST' : 'GET') => {
      const res = await fetch(base + route, {
        method,
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      return { status: res.status, data: res.status === 204 ? null : JSON.parse(await res.text()) };
    };
  }
  return { open, close, dir };
}

it('serializes concurrent image and video admissions for the same caller across tokens', async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => (release = resolve));
  const provider = vi.fn(async () => {
    await gate;
    return refused();
  });
  const { open } = await fixture('{"*":{"concurrent":1},"alice":{"daily":2}}', provider);
  const call = await open();
  expect((await call('wrong', '/usage')).status).toBe(401);
  expect((await call(A, '/images', { ...image, prompt: 1 })).status).toBe(400);
  try {
    const results = await Promise.all([
      call(A, '/images', image),
      call(OTHER_A, '/videos', video),
      call(A, '/images', image),
    ]);
    expect(results.filter(r => r.status === 202)).toHaveLength(1);
    expect(results.filter(r => r.status === 429).map(r => r.data.error.code)).toEqual([
      'CONCURRENCY_LIMIT_EXCEEDED',
      'CONCURRENCY_LIMIT_EXCEEDED',
    ]);
    expect((await call(OTHER_A, '/usage?caller=bob')).data).toMatchObject({
      caller: 'alice',
      active: 1,
      submitted: 1,
      limits: { concurrent: 1, daily: 2 },
    });
    expect((await call(B, '/usage')).data).toMatchObject({
      caller: 'bob',
      active: 0,
      submitted: 0,
      limits: { concurrent: 1, daily: null },
    });
    expect((await call(B, '/images', image)).status).toBe(202);
    await vi.waitFor(() => expect(provider).toHaveBeenCalledTimes(2));
  } finally {
    release();
  }
  await vi.waitFor(async () => expect((await call(A, '/usage')).data.active).toBe(0));
  expect((await call(A, '/videos', video)).status).toBe(202);
  await vi.waitFor(async () => expect((await call(A, '/usage')).data.active).toBe(0));
  expect(provider).toHaveBeenCalledTimes(3);
  expect((await call(A, '/images', image)).data.error.code).toBe('DAILY_LIMIT_EXCEEDED');
  const { paths } = (await call('', '/openapi.json')).data;
  expect(paths['/usage'].get.responses[200]).toBeDefined();
  for (const route of ['/images', '/videos'])
    expect(paths[route].post.responses[429]).toBeDefined();
});

it('enforces one daily budget across simultaneous requests, deletions and a restart', async () => {
  const provider = vi.fn(async () => Response.json({ data: [{ b64_json: 'iVBORw0KGgo=' }] }));
  const { open } = await fixture('{"alice":{"daily":2}}', provider);
  const call = await open();
  const results = await Promise.all(Array.from({ length: 5 }, () => call(A, '/images', image)));
  expect(results.filter(r => r.status === 429)).toHaveLength(3);
  const accepted = results.filter(r => r.status === 202);
  expect(accepted).toHaveLength(2);
  await vi.waitFor(async () => expect((await call(A, '/usage')).data.active).toBe(0));
  const removals = await Promise.all(
    accepted.map(r => call(OTHER_A, '/tasks/' + r.data.id, undefined, 'DELETE')),
  );
  expect(removals.map(r => r.status)).toEqual([204, 204]);
  const next = await open();
  expect((await next(A, '/tasks')).data.tasks).toEqual([]);
  expect((await next(A, '/usage')).data).toMatchObject({ submitted: 2, active: 0 });
  expect(await next(A, '/videos', video)).toMatchObject({
    status: 429,
    data: { error: { code: 'DAILY_LIMIT_EXCEEDED' } },
  });
  expect(provider).toHaveBeenCalledTimes(2);
});

it('counts restored pending tasks across UTC days and frees a slot on cancellation', async () => {
  const provider = vi.fn(async () => refused());
  const { open, dir } = await fixture('{"user:7":{"concurrent":1,"daily":1}}', provider);
  let now = Date.parse('2026-01-01T23:59:59Z');
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
  onTestFinished(() => {
    clock.mockRestore();
  });
  await createFileStore(dir).put({
    id: 'api_waiting',
    provider: 'ark',
    baseUrl: 'https://old.test',
    model: 'm',
    kind: 'image',
    createdAt: now,
    status: 'queued',
    context: { caller: 'user:7' },
  });
  const call = await open();
  expect((await call(PAT, '/usage')).data).toMatchObject({ submitted: 1, active: 1 });
  now += 1000;
  expect((await call(PAT, '/usage')).data).toMatchObject({
    date: '2026-01-02',
    submitted: 0,
    active: 1,
  });
  expect((await call(PAT, '/images', image)).status).toBe(429);
  expect((await call(PAT, '/tasks/api_waiting/cancel', {})).status).toBe(200);
  expect((await call(PAT, '/images', image)).status).toBe(202);
  await vi.waitFor(async () => expect((await call(PAT, '/usage')).data.active).toBe(0));
  expect(provider).toHaveBeenCalledTimes(1);
});

it('counts one interrupted deletion once and refuses to spend against unreadable usage', async () => {
  const provider = vi.fn(async () => refused());
  const { open, close, dir } = await fixture('{"alice":{"daily":2}}', provider);
  const store = createFileStore(dir);
  const task = {
    id: 'api_done',
    provider: 'ark',
    baseUrl: 'https://old.test',
    model: 'm',
    kind: 'image',
    createdAt: Date.now(),
    status: 'succeeded',
    context: { caller: 'alice', metadata: 'private' },
  } as const;
  await store.put(task);
  const call = await open();
  expect((await call(B, '/tasks/api_done', undefined, 'DELETE')).status).toBe(404);
  expect((await call(A, '/tasks/api_done', undefined, 'DELETE')).status).toBe(204);
  await close();
  // Simulate a crash after writing the usage record but before removing the task.
  await store.put(task);
  const next = await open();
  expect((await next(A, '/usage')).data.submitted).toBe(1);
  const folder = path.join(dir, 'usage');
  const file = path.join(folder, (await fs.readdir(folder))[0]);
  expect(await fs.readFile(file, 'utf8')).not.toContain('private');
  await fs.writeFile(file, '{');
  expect(await next(A, '/images', image)).toMatchObject({
    status: 503,
    data: { error: { code: 'USAGE_UNAVAILABLE' } },
  });
  expect((await next(A, '/tasks/api_done', undefined, 'DELETE')).status).toBe(503);
  expect((await next(A, '/tasks/api_done')).status).toBe(200);
  expect((await next(B, '/usage')).data.submitted).toBe(0);
  expect(provider).not.toHaveBeenCalled();
});

it('keeps old configurations unlimited and allows an explicit zero cap', async () => {
  const provider = vi.fn(async () => refused());
  const { open } = await fixture('{"alice":{"daily":0}}', provider);
  const call = await open();
  expect((await call(A, '/images', image)).status).toBe(429);
  expect((await call(B, '/usage')).data.limits).toEqual({ concurrent: null, daily: null });
  expect(provider).not.toHaveBeenCalled();
});

it('reserves the last engine slot once across callers, tokens and generation kinds', async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => (release = resolve));
  const provider = vi.fn(async () => {
    await gate;
    return refused();
  });
  const { open } = await fixture('{"*":{"daily":2}}', provider, '1');
  const call = await open();
  const tokens = [A, B, PAT];
  try {
    const results = await Promise.all([
      call(A, '/images', image),
      call(B, '/videos', video),
      call(PAT, '/images', image),
    ]);
    expect(results.filter(row => row.status === 202)).toHaveLength(1);
    for (const [index, row] of results.entries()) {
      if (row.status === 202) continue;
      expect(row).toMatchObject({
        status: 429,
        data: { error: { code: 'API_CAPACITY_EXCEEDED' } },
      });
      expect((await call(tokens[index], '/usage')).data).toEqual({
        date: expect.any(String),
        caller: ['alice', 'bob', 'user:7'][index],
        active: 0,
        submitted: 0,
        limits: { concurrent: null, daily: 2 },
      });
      expect((await call(tokens[index], '/tasks')).data.tasks).toEqual([]);
    }
  } finally {
    release();
    await vi.waitFor(async () => {
      for (const token of tokens) expect((await call(token, '/usage')).data.active).toBe(0);
    });
  }
  expect(provider).toHaveBeenCalledOnce();
  expect((await call(B, '/images', image)).status).toBe(202);
  await vi.waitFor(async () => expect((await call(B, '/usage')).data.active).toBe(0));
  expect(provider).toHaveBeenCalledTimes(2);
});

it('shares restored queue capacity without counting local desktop work or completed tasks', async () => {
  const provider = vi.fn(async () => refused());
  const { open, dir } = await fixture('{"bob":{"concurrent":0}}', provider, '1');
  const store = createFileStore(dir);
  const task = {
    id: 'waiting',
    provider: 'ark',
    baseUrl: 'https://old.test',
    model: 'm',
    kind: 'image',
    createdAt: 1,
    status: 'queued',
    context: { caller: 'user:7' },
  } as const;
  await store.put(task);
  await store.put({
    ...task,
    id: 'api_desktop',
    context: {},
    paymentSource: 'own',
    keyTag: 'a'.repeat(64),
  });
  await store.put({ ...task, id: 'done', status: 'succeeded' });
  const call = await open();
  expect((await call(A, '/videos', video)).data.error.code).toBe('API_CAPACITY_EXCEEDED');
  expect((await call(B, '/images', image)).data.error.code).toBe('CONCURRENCY_LIMIT_EXCEEDED');
  expect((await call(PAT, '/tasks/waiting/cancel', {})).status).toBe(200);
  expect((await call(A, '/images', image)).status).toBe(202);
  await vi.waitFor(async () => expect((await call(A, '/usage')).data.active).toBe(0));
  expect(provider).toHaveBeenCalledOnce();
});

it('zero pauses new API submissions while task queries and cancellation keep working', async () => {
  const provider = vi.fn(async () => refused());
  const { open, dir } = await fixture('', provider, '0');
  await createFileStore(dir).put({
    id: 'old',
    provider: 'ark',
    kind: 'video',
    status: 'queued',
    model: 'm',
    createdAt: 1,
    context: { caller: 'alice' },
    baseUrl: 'https://old.test',
  });
  const call = await open();
  expect((await call(A, '/tasks/old')).status).toBe(200);
  expect((await call(A, '/tasks/old/cancel', {})).status).toBe(200);
  for (const route of ['/images', '/videos']) {
    const reply = await call(PAT, route, route === '/images' ? image : video);
    expect(reply).toMatchObject({
      status: 429,
      data: { error: { code: 'API_CAPACITY_EXCEEDED' } },
    });
    expect(
      (await call('', '/openapi.json')).data.paths[route].post.responses[429].description,
    ).toContain('API_CAPACITY_EXCEEDED');
  }
  expect((await call(PAT, '/usage')).data.submitted).toBe(0);
  expect(provider).not.toHaveBeenCalled();
});

it('rejects malformed limits at startup instead of silently lifting caps', () => {
  for (const value of [
    '{',
    'null',
    '[]',
    '{"a":null}',
    '{"a":{"concurrency":1}}',
    '{"a":{"daily":-1}}',
    '{"a":{"daily":"1"}}',
    '{"a":{"concurrent":1.5}}',
  ]) {
    expect(() => settingsFromEnv({ FRAMEOUT_API_LIMITS: value })).toThrow(/FRAMEOUT_API_LIMITS/);
  }
});
