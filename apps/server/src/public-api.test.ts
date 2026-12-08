import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { OFFICIAL_BASE_URLS } from '@frameout/shared';
import { createApp } from './app.ts';
import { createSettings, readApiTokens } from './config.ts';
import type { FetchImpl } from './relay.ts';

const ALICE = 'a'.repeat(32);
const BOB = 'b'.repeat(32);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString('base64');

it('generates with the server’s key for the token’s caller, who alone sees the task', async () => {
  const seen: string[] = [];
  const hooks: unknown[] = [];
  const ark: FetchImpl = async (url, init) => {
    if (url === 'https://corp.test/hook') {
      hooks.push(JSON.parse(String(init.body)));
      return new Response(null, { status: 204 });
    }
    seen.push(`${String(url)} ${(init?.headers as Record<string, string>).Authorization}`);
    return Response.json({ data: [{ b64_json: PNG }] });
  };
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'frameout-v1-'));
  const settings = createSettings({
    tasksDirectory: dir,
    apiTokens: readApiTokens(`alice:${ALICE},bob:${BOB}`),
    platformKeys: { ark: 'server-ark-key' },
    callbackSecret: 'hook-secret',
  });
  const server = http.createServer(createApp(settings, { fetch: ark }));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/v1`;
  type Reply = Omit<Response, 'json'> & { json(): Promise<any> };
  const as = (token: string, route: string, body?: unknown): Promise<Reply> =>
    fetch(base + route, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  try {
    expect((await fetch(`${base}/openapi.json`)).ok).toBe(true);
    expect((await as('wrong', '/tasks')).status).toBe(401);
    const off = await as(ALICE, '/images', {
      provider: 'openai',
      model: 'm',
      prompt: 'p',
      size: '1K',
    });
    expect((await off.json()).error.code).toBe('PROVIDER_OFF');

    const made = await as(ALICE, '/images', {
      provider: 'ark',
      model: 'seedream',
      prompt: '雨夜码头',
      size: '2K',
      metadata: { shot: 3 },
      callback: 'https://corp.test/hook',
    });
    expect(made.status).toBe(202);
    const { id } = (await made.json()) as { id: string };
    let task: { status: string; metadata: unknown } = { status: '', metadata: null };
    for (let i = 0; i < 50 && task.status !== 'succeeded'; i++) {
      task = await (await as(ALICE, `/tasks/${id}`)).json();
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    expect(task).toMatchObject({ status: 'succeeded', metadata: { shot: 3 } });
    await vi.waitFor(() => expect(hooks).toHaveLength(1));
    expect(hooks[0]).toMatchObject({ type: 'task', data: { id, metadata: { shot: 3 } } });
    expect(seen).toEqual([`${OFFICIAL_BASE_URLS.ark}/images/generations Bearer server-ark-key`]);
    const result = await as(ALICE, `/tasks/${id}/result`);
    expect(result.headers.get('content-type')).toBe('image/png');
    // Another caller cannot see, fetch or delete it.
    expect((await as(BOB, `/tasks/${id}`)).status).toBe(404);
    expect((await (await as(BOB, '/tasks')).json()).tasks).toEqual([]);
    expect((await as(BOB, `/tasks/${id}/result`)).status).toBe(404);
    const done = await fetch(`${base}/tasks/${id}`, {
      method: 'DELETE',
      headers: { authorization: `Bearer ${ALICE}` },
    });
    expect(done.status).toBe(204);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});

it('refuses tokens that are too short to be safe', () => {
  expect(() => readApiTokens('alice:short')).toThrow(/至少 24 位/);
});
