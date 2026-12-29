import http from 'node:http';
import { expect, it, onTestFinished, vi } from 'vitest';
import { createApp } from './app.ts';
import { createSettings } from './config.ts';

async function serve(app: http.RequestListener) {
  const server = http.createServer(app);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  onTestFinished(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });
  return 'http://127.0.0.1:' + (server.address() as { port: number }).port;
}

it('passes a signed GET through cloud and desktop without following it with internal headers', async () => {
  const signed = 'https://bucket.test/team-media/image?X-Amz-Signature=temporary';
  const path = '/teams/team/media/' + 'a'.repeat(64);
  const accountApi = { url: 'http://api.internal', token: 'internal' };
  const backend = vi.fn(async (url: string, init: RequestInit) => {
    expect(new Headers(init.headers).get('x-internal-token')).toBe('internal');
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer test');
    if (url === accountApi.url + path + '/access')
      return Response.json({ user_id: 3, url: signed });
    if (url !== accountApi.url + path || init.redirect !== 'manual') throw new Error('unexpected');
    return Response.redirect(signed, 302);
  });
  const cloudUrl = await serve(createApp(createSettings({ accountApi }), { fetch: backend }));
  const desktop = await serve(createApp(createSettings({ cloudUrl })));
  const url = desktop + '/api/account' + path;
  const headers = { authorization: 'Bearer test' };
  const ticket = await fetch(url + '/access', { headers });
  expect(ticket.headers.get('cache-control')).toBe('no-store');
  expect(await ticket.json()).toEqual({ user_id: 3, url: signed });
  const redirect = await fetch(url, { headers, redirect: 'manual' });
  expect(redirect.status).toBe(302);
  expect(redirect.headers.get('location')).toBe(signed);
  expect(redirect.headers.get('cache-control')).toBe('no-store');
  expect(backend).toHaveBeenCalledTimes(2);
});
