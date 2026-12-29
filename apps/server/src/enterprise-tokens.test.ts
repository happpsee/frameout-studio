import http from 'node:http';
import { expect, it } from 'vitest';
import { createApp } from './app.ts';
import { createSettings } from './config.ts';
import { whoIs } from './people.ts';
import type { FetchImpl } from './relay.ts';

const accountApi = { url: 'http://api.internal', token: 'internal' };
const path = '/api/account/enterprise/tokens';

it('limits enterprise provisioning to two cloud routes and checks PATs after revocation', async () => {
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
    const server = http.createServer(createApp(settings, { fetch: backend }));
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
