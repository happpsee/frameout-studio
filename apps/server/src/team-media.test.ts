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

it('streams a team delivery and the private clip through desktop and cloud', async () => {
  const team = '/teams/' + 'a'.repeat(16);
  const delivery = team + '/episodes/' + 'b'.repeat(16) + '/deliver';
  const clip = team + '/clips/' + 'c'.repeat(32) + '/video';
  const messages: { url: string; auth: string | null; internal: string | null; data: string }[] =
    [];
  const backend = vi.fn(async (url: string, init: RequestInit) => {
    const headers = new Headers(init.headers);
    const data = init.body ? await new Response(init.body).text() : '';
    messages.push({
      url,
      auth: headers.get('authorization'),
      internal: headers.get('x-internal-token'),
      data,
    });
    if (url.endsWith('/delivery-policy'))
      return Response.json({ enabled: true, max_bytes: 1048576, max_duration_ms: 5000 });
    return url.endsWith('/video')
      ? new Response('video bytes', { headers: { 'content-type': 'video/webm' } })
      : Response.json({ ok: true }, { status: 201 });
  });
  const accountApi = { url: 'http://api.internal', token: 'internal' };
  const cloudUrl = await serve(createApp(createSettings({ accountApi }), { fetch: backend }));
  const desktop = (await serve(createApp(createSettings({ cloudUrl })))) + '/api/account';
  const headers = { authorization: 'Bearer test' };
  const policy = team + '/delivery-policy';
  const settings = await fetch(desktop + policy, { headers });
  expect(settings.status).toBe(200);
  expect(await settings.json()).toEqual({
    enabled: true,
    max_bytes: 1048576,
    max_duration_ms: 5000,
  });
  expect(settings.headers.get('cache-control')).toContain('no-store');
  const form = new FormData();
  form.append('video', new Blob(['video bytes'], { type: 'video/webm' }), 'clip.webm');
  expect((await fetch(desktop + delivery, { method: 'POST', body: form, headers })).status).toBe(
    201,
  );
  expect((await fetch(desktop + clip)).status).toBe(401);
  const video = await fetch(desktop + clip, { headers });
  expect(await video.text()).toBe('video bytes');
  expect(video.headers.get('cache-control')).toContain('no-store');
  expect(messages).toEqual([
    { url: accountApi.url + policy, auth: 'Bearer test', internal: 'internal', data: '' },
    {
      url: accountApi.url + delivery,
      auth: 'Bearer test',
      internal: 'internal',
      data: expect.stringContaining('video bytes'),
    },
    { url: accountApi.url + clip, auth: 'Bearer test', internal: 'internal', data: '' },
  ]);
});
