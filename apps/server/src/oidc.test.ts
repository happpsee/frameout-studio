import http from 'node:http';
import { expect, it, vi } from 'vitest';
import { createApp } from './app.ts';
import { createSettings } from './config.ts';

/** The account backend: a sign-in starts with state "s1" and its callback signs in. */
const backend = vi.fn(async (url: string) => {
  if (url === 'http://api.internal/oidc/start')
    return Response.json({ url: 'https://idp.test/authorize?state=s1', state: 's1' });
  if (url === 'http://api.internal/oidc/callback') return Response.json({ token: 'tok' });
  if (url === 'http://api.internal/me') return Response.json({ id: 1, email: 'a@corp.test' });
  throw new Error(`unexpected ${url}`);
});

it('finishes a sign-in only in the browser that started it, and hands the page its sign-in', async () => {
  const settings = createSettings({
    accountApi: { url: 'http://api.internal', token: 'internal' },
    markup: 1.25,
  });
  const server = http.createServer(createApp(settings, { fetch: backend }));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/account/oidc`;
  const go = (path: string, cookie = '', method = 'GET') =>
    fetch(base + path, { method, redirect: 'manual', headers: { cookie } });
  const cookieOf = (answer: Response) => answer.headers.getSetCookie().at(-1)!.split(';')[0];
  try {
    const policy = { enabled: true, name: 'Studio', only: false, provisioning_disabled: true };
    backend.mockResolvedValueOnce(Response.json(policy));
    expect(await (await go('/config')).json()).toEqual(policy);

    const started = await go('/start');
    expect(started.headers.get('location')).toBe('https://idp.test/authorize?state=s1');
    const state = cookieOf(started);

    // Another browser (no cookie) or another state: refused before the backend is asked.
    for (const cookie of ['', 'fo_oidc_state=s2']) {
      const refused = await go('/callback?state=s1&code=c', cookie);
      expect(refused.headers.get('location')).toBe('/?signin=oidc-failed');
    }
    expect(backend.mock.calls.map(([url]) => url)).not.toContain(
      'http://api.internal/oidc/callback',
    );

    for (const [status, code, expected] of [
      [403, 'OIDC_PROVISIONING_DISABLED', '/?signin=oidc-failed&oidc_reason=provisioning'],
      [403, 'ANOTHER_POLICY', '/?signin=oidc-failed'],
      [502, 'OIDC_PROVISIONING_DISABLED', '/?signin=oidc-failed'],
    ] as const) {
      backend.mockResolvedValueOnce(
        Response.json({ error: { code, message: 'private fixture message' } }, { status }),
      );
      const denied = await go('/callback?state=s1&code=c', state);
      expect(denied.status).toBe(303);
      expect(denied.headers.get('location')).toBe(expected);
      expect(denied.headers.getSetCookie().join('')).not.toContain('fo_oidc_signed');
    }

    const back = await go('/callback?state=s1&code=c', state);
    expect(back.headers.get('location')).toBe('/?signin=oidc');
    const finished = await go('/finish', cookieOf(back), 'POST');
    expect(await finished.json()).toEqual({
      account: { id: 1, email: 'a@corp.test', model_markup: 1.25 },
      token: 'tok',
    });
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});

it('respects the configured site policy on desktop without forwarding credentials or starting a local redirect', async () => {
  const cloudUrl = 'https://studio.example.test';
  let policy: Response;
  const request = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => policy);
  const server = http.createServer(createApp(createSettings({ cloudUrl }), { fetch: request }));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const config = async () => {
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/account/oidc/config`;
    return fetch(url, {
      headers: { authorization: 'Bearer local-fixture', cookie: 'local=fixture' },
    });
  };
  try {
    policy = Response.json({ enabled: true, only: true, password_disabled: true, name: 'Studio' });
    expect(await (await config()).json()).toEqual({
      enabled: false,
      name: '',
      only: true,
      password_disabled: true,
      web_sign_in_url: cloudUrl,
    });
    expect(request.mock.calls[0][0]).toBe(cloudUrl + '/api/account/oidc/config');
    expect(request.mock.calls[0][1].headers).toBeUndefined();
    policy = Response.json({ enabled: true, only: true, name: 'Studio' });
    expect(await (await config()).json()).toMatchObject({
      enabled: false,
      only: true,
      password_disabled: false,
    });
    policy = Response.json({ enabled: true, only: false, provisioning_disabled: true });
    expect(await (await config()).json()).toMatchObject({
      enabled: false,
      only: false,
      password_disabled: false,
      provisioning_disabled: true,
    });
    policy = new Response(null, { status: 404 });
    expect(await (await config()).json()).toMatchObject({ enabled: false, only: false });
    policy = new Response(null, { status: 503 });
    expect((await config()).status).toBe(502);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});
