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
  });
  const server = http.createServer(createApp(settings, { fetch: backend }));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/account/oidc`;
  const go = (path: string, cookie = '', method = 'GET') =>
    fetch(base + path, { method, redirect: 'manual', headers: { cookie } });
  const cookieOf = (answer: Response) => answer.headers.getSetCookie().at(-1)!.split(';')[0];
  try {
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

    const back = await go('/callback?state=s1&code=c', state);
    expect(back.headers.get('location')).toBe('/?signin=oidc');
    const finished = await go('/finish', cookieOf(back), 'POST');
    expect(await finished.json()).toEqual({
      account: { id: 1, email: 'a@corp.test' },
      token: 'tok',
    });
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});
