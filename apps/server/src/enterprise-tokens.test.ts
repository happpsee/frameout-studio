import http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createApp } from './app.ts';
import { createSettings } from './config.ts';
import { whoIs } from './people.ts';
import type { FetchImpl } from './relay.ts';

const accountApi = { url: 'http://api.internal', token: 'internal' };
const path = '/api/account/enterprise/tokens';

it('limits enterprise provisioning to cloud routes and checks PATs after revocation', async () => {
  const seen: string[] = [];
  let active = false;
  const backend: FetchImpl = async (url, init) => {
    const headers = new Headers(init.headers);
    seen.push(url);
    if (headers.get('x-internal-token') !== 'internal') return new Response(null, { status: 403 });
    if (url.endsWith('/me'))
      return active ? Response.json({ id: 7 }) : new Response(null, { status: 401 });
    if (
      headers.get('authorization') !== 'Bearer operator' ||
      JSON.parse(String(init.body)).subject !== 'alice'
    )
      return new Response(null, { status: 403 });
    active = !url.endsWith('/revoke');
    return active
      ? Response.json({ token: 'fo_pat_test', id: 1 }, { status: 201 })
      : new Response(null, { status: 204 });
  };
  for (const settings of [
    createSettings({ cloudUrl: 'https://cloud.example' }),
    createSettings({ accountApi }),
  ]) {
    const server = http.createServer(createApp(settings, { fetch: backend, objectStore: null }));
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
    const base = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
    const call = (suffix: string, body: unknown) =>
      fetch(base + path + suffix, {
        method: 'POST',
        headers: { authorization: 'Bearer operator', 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    try {
      const made = await call('', { subject: 'alice', name: 'test' });
      if (!settings.accountApi) {
        expect(made.status).toBe(404);
        expect((await call('/revoke-all', confirm)).status).toBe(404);
        for (const suffix of ['/issue-once', '/status', '/revoke-request'])
          expect((await call(suffix, { subject: 'alice' })).status).toBe(404);
        expect((await call('/revoke', { subject: 'alice', token_id: 1 })).status).toBe(404);
        const unknown = await fetch(base + '/api/account/unsupported', {
          method: 'POST',
          headers: { authorization: 'Bearer operator' },
        });
        expect(unknown.status).toBe(404);
        expect(seen).toEqual([]);
        continue;
      }
      expect(made.status).toBe(201);
      expect(made.headers.get('cache-control')).toBe('no-store');
      expect((await call('/list', {})).status).toBe(404);
      const identify = whoIs(settings, backend);
      expect(await identify('Bearer fo_pat_test')).toBe(7);
      expect((await call('/revoke', { subject: 'alice', token_id: 1 })).status).toBe(204);
      expect(await identify('Bearer fo_pat_test')).toBeNull();
      expect(seen).toEqual(
        ['/enterprise/tokens', '/me', '/enterprise/tokens/revoke', '/me'].map(
          r => accountApi.url + r,
        ),
      );
    } finally {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
  }
});

const confirm = { subject: 'alice', scope: 'sessions_and_tokens' };
const revokeAll = path + '/revoke-all';

async function withAccounts(backend: FetchImpl, test: (base: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), 'frameout-identity-'));
  const settings = createSettings({
    accountApi,
    storageDirectory: join(dir, 'data'),
    tasksDirectory: join(dir, 'engine'),
  });
  const server = http.createServer(createApp(settings, { fetch: backend, objectStore: null }));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    await test('http://127.0.0.1:' + (server.address() as { port: number }).port);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}

it('revokes sessions and PATs on the next account, storage, engine and MCP request', async () => {
  let active = true;
  const payload = JSON.stringify(confirm);
  const duplicate = '{"subject":"bob","subject":"alice","scope":"sessions_and_tokens"}';
  const seen: string[] = [];
  const backend: FetchImpl = async (url, init) => {
    const headers = new Headers(init.headers);
    if (headers.get('x-internal-token') !== accountApi.token)
      return new Response(null, { status: 403 });
    if (url === accountApi.url + '/me')
      return active ? Response.json({ id: 1 }) : new Response(null, { status: 401 });
    seen.push(url);
    if (String(init.body) === duplicate) return new Response(null, { status: 422 });
    if (
      url !== accountApi.url + '/enterprise/tokens/revoke-all' ||
      init.method !== 'POST' ||
      headers.get('authorization') !== 'Bearer operator' ||
      String(init.body) !== payload
    )
      return new Response(null, { status: 403 });
    active = false;
    return new Response(null, { status: 204 });
  };
  await withAccounts(backend, async base => {
    const post = (body: unknown, suffix = '') =>
      fetch(base + revokeAll + suffix, {
        method: 'POST',
        headers: { authorization: 'Bearer operator', 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    const storage = (body?: string) =>
      fetch(base + '/api/storage/project', {
        method: body ? 'PUT' : 'GET',
        headers: { authorization: 'Bearer session' },
        body,
      });
    const pat = (route: string) =>
      fetch(base + route, { headers: { authorization: 'Bearer fo_pat_test' } });
    expect((await storage('untouched')).status).toBe(204);
    expect((await storage()).status).toBe(200);
    expect((await pat('/api/v1/tasks')).status).toBe(200);
    expect((await pat('/api/mcp')).status).toBe(405);
    expect((await fetch(base + revokeAll)).status).toBe(404);
    for (const invalid of [
      { subject: 'alice', token_id: 1 },
      { ...confirm, token_id: 1 },
      { ...confirm, subject: ' alice' },
      { subject: 'alice' },
      { ...confirm, scope: 'tokens' },
    ]) {
      expect((await post(invalid)).status).toBe(422);
    }
    expect((await post(confirm, '?token_id=1')).status).toBe(422);
    expect(seen).toEqual([]);
    const ambiguous = await fetch(base + revokeAll, {
      method: 'POST',
      headers: { authorization: 'Bearer operator', 'content-type': 'application/json' },
      body: duplicate,
    });
    expect(ambiguous.status).toBe(422);
    expect((await storage()).status).toBe(200);
    const response = await post(confirm);
    expect(response.status).toBe(204);
    expect(await response.text()).toBe('');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect((await storage()).status).toBe(401);
    for (const route of ['/api/account/me', '/api/v1/tasks', '/api/mcp'])
      expect((await pat(route)).status).toBe(401);
    expect(seen).toHaveLength(2);
  });
});

it('checks each request and fails closed without signing out during account outages', async () => {
  let answer: () => Response = () => Response.json({ id: 7 });
  await withAccounts(
    async () => answer(),
    async base => {
      const storage = (body?: string) =>
        fetch(base + '/api/storage/project', {
          method: body ? 'PUT' : 'GET',
          headers: { authorization: 'Bearer session' },
          body,
        });
      const pat = (route = '/api/v1/tasks') =>
        fetch(base + route, { headers: { authorization: 'Bearer fo_pat_test' } });
      expect((await storage('keep')).status).toBe(204);
      for (const bad of [
        () => new Response(null, { status: 500 }),
        () => new Response(null, { status: 403 }),
        () => {
          throw new Error('offline');
        },
        () => new Response('invalid'),
        () => Response.json({ id: -1 }),
        () => Response.json({ id: '7' }),
      ]) {
        answer = bad;
        expect((await storage('do not write')).status).toBe(503);
        expect((await pat()).status).toBe(503);
        expect((await pat('/api/mcp')).status).toBe(503);
      }
      answer = () => Response.json({ id: 7 });
      expect(await (await storage()).text()).toBe('keep');
      answer = () => new Response(null, { status: 401 });
      expect((await storage()).status).toBe(401);
      expect((await pat()).status).toBe(401);
    },
  );
});

it('relays only exact receipt operations to the account backend with the original UTF-8', async () => {
  const payload = { subject: 'alice', request_id: 'ed1b09ff-3e4f-43f7-a898-491002753f06' };
  const seen: string[][] = [];
  await withAccounts(
    async (url, init) => {
      const headers = new Headers(init.headers);
      seen.push([
        url,
        String(init.body),
        headers.get('authorization') ?? '',
        headers.get('x-internal-token') ?? '',
      ]);
      return Response.json({ state: 'active', expires_at: null });
    },
    async base => {
      for (const suffix of ['/issue-once', '/status', '/revoke-request']) {
        const url = base + path + suffix;
        const body = JSON.stringify(
          suffix === '/issue-once' ? { ...payload, name: '新项目' } : payload,
          null,
          2,
        );
        const send = (target: string, raw: string) =>
          fetch(target, {
            method: 'POST',
            headers: { 'content-type': 'application/json', authorization: 'Bearer operator' },
            body: raw,
          });
        expect((await fetch(url)).status).toBe(404);
        expect((await send(url + '?subject=other', body)).status).toBe(422);
        const reply = await send(url, body);
        expect(reply.status).toBe(200);
        expect(reply.headers.get('cache-control')).toBe('no-store');
        expect(seen.pop()).toEqual([
          accountApi.url + '/enterprise/tokens' + suffix,
          body,
          'Bearer operator',
          'internal',
        ]);
      }
      expect(seen).toHaveLength(0);
    },
  );
});
