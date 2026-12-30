import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { OFFICIAL_BASE_URLS } from '@frameout/shared';
import { createApp } from '../app.ts';
import { createSettings } from '../config.ts';
import type { FetchImpl } from '../relay.ts';
import { resultPath } from './execute-image.ts';
import { createFileStore } from './file-store.ts';
import type { Task } from './task.ts';

const token = 'a'.repeat(32);
const endpoint = { provider: 'ark', baseUrl: OFFICIAL_BASE_URLS.ark } as const;
const local = {
  ...endpoint,
  id: 'desktop',
  model: 'm',
  request: { prompt: '雨夜', size: '2K' },
  context: { projectId: 'one', cardId: 'a', label: '夜景' },
  apiKey: 'test-desktop',
};
const billing = { user_id: 5, project_id: 'one', project_title: '第一集', team_id: 'studio' };
const image = { provider: 'ark', model: 'm', size: '2K', prompt: '早晨', metadata: 'private' };
const remote = { caller: 'studio', metadata: 'private' };
const finished = (id: string, context: unknown): Task => ({
  ...endpoint,
  id,
  context,
  model: 'm',
  kind: 'image',
  status: 'succeeded',
  result: { mime: 'image/png' },
  createdAt: Date.now(),
});

/** A single desktop engine with its optional token API enabled, using offline provider replies. */
async function fixture(tasks: Task[] = [], platform = true) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'frameout-task-isolation-'));
  const store = createFileStore(directory);
  for (const task of tasks) {
    await store.put(task);
    if (task.status === 'succeeded') await fs.writeFile(resultPath(directory, task.id), task.id);
  }
  const settings = createSettings({
    allowedHosts: ['127.0.0.1'],
    tasksDirectory: directory,
    apiTokens: { [token]: remote.caller },
    platformKeys: platform ? { ark: 'test-platform' } : {},
    cloudUrl: 'https://cloud.test',
    callbackSecret: 'test-only',
  });
  const calls: string[] = [];
  const mock: FetchImpl = async (url, init) => {
    if (url.endsWith('/me')) return Response.json({ id: billing.user_id });
    const auth = new Headers(init.headers).get('authorization');
    const payer = ['desktop', 'platform', 'personal', 'team'].find(
      p => auth === 'Bearer test-' + p,
    );
    const relay: { method: string; path: string } | undefined = url.startsWith(
      'https://cloud.test/',
    )
      ? JSON.parse(String(init.body))
      : undefined;
    const job =
      (relay?.method ?? init.method) === 'GET' ? (relay?.path ?? url).split('/').at(-1) : '';
    const route = url.endsWith('/team') ? 'team' : relay ? 'account' : 'direct';
    calls.push([payer, route, job || 'submit'].join('/'));
    if (job) return Response.json({ id: job, status: 'failed' });
    return Response.json({ data: [{ b64_json: 'iVBORw0KGgo=' }] });
  };
  const server = http.createServer(createApp(settings, { fetch: mock, objectStore: null }));
  onTestFinished(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 3 });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + (server.address() as { port: number }).port + '/api';
  const call = (route: string, body?: unknown, method = body ? 'POST' : 'GET') => {
    const headers = new Headers({ 'content-type': 'application/json' });
    if (route.startsWith('/v1/')) headers.set('authorization', 'Bearer ' + token);
    if (route === '/tasks/team-session') headers.set('authorization', 'Bearer test-team');
    return fetch(base + route, { method, headers, body: JSON.stringify(body) });
  };
  const tasksOf = async (route = '/tasks') =>
    ((await (await call(route)).json()) as { tasks: Task[] }).tasks;
  const submit = async () => {
    const response = await call('/v1/images', image);
    expect(response.status).toBe(202);
    return ((await response.json()) as { id: string }).id;
  };
  return { call, calls, tasksOf, submit };
}

it('separates restored tasks by owner, independent of the spelling of their ids', async () => {
  const { call, tasksOf, calls } = await fixture([
    finished('remote', remote),
    finished('api_old', local.context),
    { ...finished('waiting', remote), status: 'queued', result: undefined, provider: 'openai' },
  ]);
  expect((await tasksOf()).map(t => t.id)).toEqual(['api_old']);
  expect((await call('/tasks/api_old/result')).status).toBe(200);
  expect((await call('/v1/tasks/api_old')).status).toBe(404);
  expect(calls).toEqual([]);
});

it.each(['/tasks/waiting/cancel', '/tasks/remote/result', '/tasks/remote/ack'])(
  'does not allow the desktop to access an API task through %s',
  async route => {
    const { call, calls } = await fixture([
      finished('remote', remote),
      { ...finished('waiting', remote), status: 'queued', result: undefined, provider: 'openai' },
    ]);
    expect((await call(route, route.endsWith('/result') ? undefined : {})).status).toBe(404);
    expect(await (await call('/v1/tasks/waiting')).json()).toMatchObject({ status: 'queued' });
    expect(await (await call('/v1/tasks/remote/result')).text()).toBe('remote');
    expect(await (await call('/v1/usage')).json()).toMatchObject({ submitted: 2, active: 1 });
    expect(calls).toEqual([]);
  },
);

it('never returns an existing API task as a desktop or team submission', async () => {
  const { call, calls } = await fixture([finished('remote', remote)]);
  const body = { ...local, id: 'remote' };
  const team = { ...body, apiKey: 'frameout-account:test-team', teamBilling: billing };
  for (const result of [await call('/tasks', body), await call('/tasks/team', team)]) {
    expect(result.status).toBe(404);
    expect(await result.json()).toMatchObject({ error: { code: 'NOT_FOUND' } });
  }
  expect(await (await call('/v1/tasks/remote/result')).text()).toBe('remote');
  expect(calls).toEqual([]);
});

it('does not accept API ownership or callbacks through desktop task context', async () => {
  const { call, tasksOf, calls } = await fixture();
  const team = { ...local, apiKey: 'frameout-account:test-team', teamBilling: billing };
  for (const context of [remote, { callback: 'https://hook.test/callback' }]) {
    expect((await call('/tasks', { ...local, context })).status).toBe(400);
    expect((await call('/tasks/team', { ...team, context })).status).toBe(400);
  }
  expect(await tasksOf()).toEqual([]);
  expect(await tasksOf('/v1/tasks')).toEqual([]);
  expect(calls).toEqual([]);
});

it('filters snapshots, updates and removal events while retaining desktop retries and acknowledgements', async () => {
  const { call, submit, tasksOf, calls } = await fixture([
    finished('remote', remote),
    finished('previous', local.context),
  ]);
  const stream = await call('/tasks/events');
  const reader = stream.body!.getReader();
  try {
    const id = await submit();
    await vi.waitFor(async () =>
      expect(await (await call('/v1/tasks/' + id)).json()).toMatchObject({ status: 'succeeded' }),
    );
    expect((await call('/v1/tasks/' + id, undefined, 'DELETE')).status).toBe(204);
    expect((await call('/tasks', local)).status).toBe(200);
    await vi.waitFor(async () =>
      expect((await tasksOf()).find(t => t.id === local.id)?.status).toBe('succeeded'),
    );
    expect((await call('/tasks', local)).status).toBe(200);
    expect((await call('/tasks/previous/ack', {})).status).toBe(200);
    expect((await call('/tasks/desktop/ack', {})).status).toBe(200);
    const decoder = new TextDecoder();
    let buffer = '';
    const events: { type: string; id?: string }[] = [];
    while (!events.some(e => e.type === 'removed' && e.id === local.id)) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const parts = buffer.split('\n\n');
      buffer = parts.pop()!;
      for (const part of parts) events.push(JSON.parse(part.replace(/^data: /, '')));
    }
    expect(JSON.stringify(events)).not.toContain('private');
    expect(JSON.stringify(events)).not.toContain('remote');
    expect(JSON.stringify(events)).not.toContain(id);
    expect(events[0]).toMatchObject({ type: 'snapshot', tasks: [{ id: 'previous' }] });
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'task',
        task: expect.objectContaining({ status: 'running' }),
      }),
    );
    expect(events).toContainEqual({ type: 'removed', id: 'previous' });
    expect(events).toContainEqual({ type: 'removed', id: local.id });
    expect(calls).toEqual(['platform/direct/submit', 'desktop/direct/submit']);
  } finally {
    await reader.cancel();
  }
});

it('keeps cancellation and team submissions local to the desktop and off the API allowance', async () => {
  const { call, calls, tasksOf } = await fixture([
    {
      ...finished('pending', local.context),
      status: 'queued',
      result: undefined,
      teamBilling: billing,
      request: local.request,
    },
  ]);
  expect(await (await call('/tasks/pending/cancel', {})).json()).toMatchObject({
    task: { status: 'cancelled', context: local.context },
  });
  expect((await call('/tasks/pending/ack', {})).status).toBe(200);
  const team = { ...local, apiKey: 'frameout-account:test-team', teamBilling: billing };
  expect((await call('/tasks/team', team)).status).toBe(200);
  await vi.waitFor(async () =>
    expect(await tasksOf()).toMatchObject([
      { id: local.id, status: 'succeeded', teamBilling: billing },
    ]),
  );
  expect((await call('/tasks/desktop/ack', {})).status).toBe(200);
  expect(await tasksOf('/v1/tasks')).toEqual([]);
  expect(await (await call('/v1/usage')).json()).toMatchObject({ submitted: 0, active: 0 });
  expect(calls).toEqual(['team/team/submit']);
});

it('never supplies a local key to waiting API jobs without an operator key', async () => {
  const { call, calls } = await fixture(
    [
      {
        ...finished('api_job', remote),
        status: 'queued',
        result: undefined,
        request: local.request,
      },
    ],
    false,
  );
  expect((await call('/tasks/keys', { ...endpoint, apiKey: local.apiKey })).status).toBe(200);
  expect(await (await call('/v1/tasks/api_job')).json()).toMatchObject({ status: 'queued' });
  expect(calls).toEqual([]);
});

it('supplying or clearing a desktop key leaves future API submissions on the platform key', async () => {
  const { call, submit, calls } = await fixture();
  for (const apiKey of [local.apiKey, null]) {
    expect((await call('/tasks/keys', { ...endpoint, apiKey })).status).toBe(200);
    const id = await submit();
    await vi.waitFor(async () =>
      expect(await (await call('/v1/tasks/' + id)).json()).toMatchObject({ status: 'succeeded' }),
    );
  }
  expect(calls).toEqual(['platform/direct/submit', 'platform/direct/submit']);
});

it('resumes each saved video with its own payer and never submits the video again', async () => {
  const video = (id: string, change: Partial<Task> = {}): Task => ({
    ...endpoint,
    id,
    model: 'm',
    providerJobId: id,
    status: 'running',
    createdAt: Date.now(),
    kind: 'video',
    context: local.context,
    ...change,
  });
  const { call, calls, tasksOf } = await fixture([
    video('platform', { context: remote }),
    video('legacy'),
    video('own', { paymentSource: 'own' }),
    video('personal', { paymentSource: 'account' }),
    video('team', { teamBilling: billing }),
  ]);
  await vi.waitFor(async () =>
    expect(await (await call('/v1/tasks/platform')).json()).toMatchObject({ status: 'failed' }),
  );
  expect(calls).toEqual(['platform/direct/platform']);
  await call('/tasks/keys', { ...endpoint, apiKey: 'frameout-account:test-personal' });
  await vi.waitFor(() => expect(calls).toContain('personal/account/personal'));
  expect(calls).toHaveLength(2);
  await call('/tasks/keys', { ...endpoint, apiKey: local.apiKey });
  await vi.waitFor(() => expect(calls).toHaveLength(4));
  expect((await call('/tasks/team-session', billing)).status).toBe(204);
  await vi.waitFor(async () =>
    expect((await tasksOf()).map(t => t.status)).toEqual(Array(4).fill('failed')),
  );
  expect(calls.sort()).toEqual([
    'desktop/direct/legacy',
    'desktop/direct/own',
    'personal/account/personal',
    'platform/direct/platform',
    'team/team/team',
  ]);
});
