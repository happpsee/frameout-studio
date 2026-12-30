import http from 'node:http';
import express from 'express';
import { expect, it, onTestFinished } from 'vitest';
import { ACCOUNT_PATH, accountRoutes } from './account.ts';
import { createSettings, type Settings } from './config.ts';
import type { FetchImpl } from './relay.ts';

async function site(settings: Settings, backend: FetchImpl) {
  const app = express();
  app.use(ACCOUNT_PATH, accountRoutes(settings, backend));
  const server = http.createServer(app);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  onTestFinished(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });
  return 'http://127.0.0.1:' + (server.address() as { port: number }).port;
}

const account = { id: 1, email: 'demo@example.test', balance_fen: 123 };

it('reports the charging site’s multiplier through a desktop proxy on sign-in and refresh', async () => {
  const cloud = await site(
    createSettings({ accountApi: { url: 'http://accounts', token: 'internal' }, markup: 1.5 }),
    async (url, init) => {
      if (url.endsWith('/me')) return Response.json(account);
      if (init.method === 'DELETE') return Response.json({ ok: true });
      return Response.json({ account, token: 'session' });
    },
  );
  const desktop = await site(createSettings({ cloudUrl: cloud, markup: 9 }), (url, init) => {
    if (new URL(url).origin !== cloud) throw new Error('Only the local mock may be contacted');
    return fetch(url, init);
  });
  for (const origin of [cloud, desktop]) {
    const base = origin + ACCOUNT_PATH;
    const priced = { ...account, model_markup: 1.5 };
    for (const path of ['/register', '/login']) {
      const response = await fetch(base + path, { method: 'POST' });
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(await response.json()).toEqual({ account: priced, token: 'session' });
    }
    expect(await (await fetch(base + '/me')).json()).toEqual(priced);
    expect(await (await fetch(base + '/logout', { method: 'POST' })).json()).toEqual({ ok: true });
  }
});

it('never substitutes the local multiplier for one missing from an older site', async () => {
  const desktop = await site(
    createSettings({ cloudUrl: 'https://old.example.test', markup: 7 }),
    async () => Response.json(account),
  );
  expect(await (await fetch(desktop + ACCOUNT_PATH + '/me')).json()).toEqual(account);
});
