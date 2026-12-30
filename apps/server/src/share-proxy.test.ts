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

const token = '4a_-'.repeat(8);
const accountApi = { url: 'http://accounts.internal', token: 'internal' };
it('streams only signed-in multipart uploads from desktop through cloud', async () => {
  const upstream = vi.fn(async (url: string, init: RequestInit) => {
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer user');
    expect(new Headers(init.headers).get('x-internal-token')).toBe('internal');
    if (url === accountApi.url + '/shares/policy' && init.method === 'GET')
      return Response.json({ enabled: true, max_days: 7, max_film_bytes: 50 * 1024 * 1024 });
    if (init.method === 'DELETE') {
      expect(url).toBe(accountApi.url + '/shares/' + token);
      return new Response(null, { status: 204 });
    }
    expect(url).toBe(accountApi.url + '/shares');
    if (init.method === 'GET') return Response.json({ shares: [] });
    const form = await new Request(url, init).formData();
    expect(form.get('title')).toBe('电影');
    expect(await (form.get('film') as File).text()).toBe('movie');
    return Response.json({ id: token }, { status: 201 });
  });
  const cloudUrl = await serve(createApp(createSettings({ accountApi }), { fetch: upstream }));
  const desktop = await serve(createApp(createSettings({ cloudUrl })));
  const endpoint = desktop + '/api/account/shares';
  const headers = { authorization: 'Bearer user' };
  const policy = await fetch(endpoint + '/policy', { headers });
  expect(await policy.json()).toEqual({
    enabled: true,
    max_days: 7,
    max_film_bytes: 50 * 1024 * 1024,
  });
  const body = new FormData();
  body.append('title', '电影');
  body.append('film', new Blob(['movie'], { type: 'video/mp4' }), 'film.mp4');
  expect((await fetch(endpoint, { method: 'POST', body })).status).toBe(401);
  expect((await fetch(endpoint, { method: 'POST', headers, body: 'wrong' })).status).toBe(415);
  const result = await fetch(endpoint, { method: 'POST', headers, body });
  expect(result.status).toBe(201);
  expect(await result.json()).toEqual({ id: token });
  expect(await (await fetch(endpoint, { headers })).json()).toEqual({ shares: [] });
  expect((await fetch(endpoint + '/' + token, { method: 'DELETE', headers })).status).toBe(204);
  expect(upstream).toHaveBeenCalledTimes(4);
});

it('proxies public seeks and HEAD without passing credentials or a storage URL to viewers', async () => {
  const endpoint = '/s/' + token + '/0';
  const upstream = vi.fn(async (url: string, init: RequestInit) => {
    expect(url).toBe(accountApi.url + endpoint);
    const headers = new Headers(init.headers);
    expect(headers.get('x-internal-token')).toBe('internal');
    expect(headers.get('authorization')).toBeNull();
    expect(headers.get('cookie')).toBeNull();
    expect(headers.get('range')).toBe('bytes=1-3');
    expect(init.redirect).toBe('error');
    return new Response(init.method === 'HEAD' ? null : 'abc', {
      status: 206,
      headers: {
        'content-type': 'video/mp4',
        'content-range': 'bytes 1-3/7',
        'accept-ranges': 'bytes',
        'content-length': '3',
        location: 'private-bucket',
        'set-cookie': 'private=true',
      },
    });
  });
  const cloud = await serve(createApp(createSettings({ accountApi }), { fetch: upstream }));
  for (const method of ['GET', 'HEAD']) {
    const result = await fetch(cloud + endpoint, {
      method,
      headers: { authorization: 'Bearer viewer', range: 'bytes=1-3', cookie: 'viewer=1' },
    });
    expect(result.status).toBe(206);
    expect(result.headers.get('content-range')).toBe('bytes 1-3/7');
    expect(result.headers.get('content-length')).toBe('3');
    expect(result.headers.get('cache-control')).toContain('no-store');
    expect(result.headers.get('set-cookie')).toBeNull();
    expect(result.headers.get('location')).toBeNull();
    expect(await result.text()).toBe(method === 'GET' ? 'abc' : '');
  }
  expect((await fetch(cloud + '/s/invalid')).status).toBe(404);
  expect(upstream).toHaveBeenCalledTimes(2);
});
