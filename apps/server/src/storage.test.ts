import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { createApp } from './app.ts';
import { createSettings } from './config.ts';
import type { FetchImpl } from './relay.ts';

// The account backend knows two people by their session tokens.
const accounts: FetchImpl = async (url, init) => {
  const auth = (init?.headers as Record<string, string>).authorization;
  if (String(url).endsWith('/me') && auth === 'Bearer ann') return Response.json({ id: 1 });
  if (String(url).endsWith('/me') && auth === 'Bearer bo') return Response.json({ id: 2 });
  return Response.json({ error: { code: 'SIGN_IN_REQUIRED' } }, { status: 401 });
};

it('keeps each signed-in person’s values to themselves', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'frameout-storage-'));
  const settings = createSettings({
    storageDirectory: dir,
    accountApi: { url: 'http://api.internal', token: 'internal' },
  });
  const server = http.createServer(createApp(settings, { fetch: accounts }));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/storage`;
  const as = (who: string, key: string, body?: string) =>
    fetch(`${base}/${key}`, {
      method: body === undefined ? 'GET' : 'PUT',
      headers: { authorization: `Bearer ${who}` },
      body,
    });
  try {
    expect(await (await fetch(base)).json()).toEqual({ enabled: true });
    expect((await as('nobody', 'frameout-projects-v1')).status).toBe(401);
    expect((await as('ann', 'frameout-project-p1', '{"cards":[]}')).status).toBe(204);
    expect(await (await as('ann', 'frameout-project-p1')).text()).toBe('{"cards":[]}');
    // Bo has no such value, and cannot reach Ann's by the path.
    expect((await as('bo', 'frameout-project-p1')).status).toBe(404);
    expect((await as('bo', '..%2F1%2Fframeout-project-p1')).status).toBe(404);
    // An empty write removes it, as on the desktop.
    await as('ann', 'frameout-project-p1', '');
    expect((await as('ann', 'frameout-project-p1')).status).toBe(404);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});

it('is off without a storage folder', async () => {
  const server = http.createServer(createApp(createSettings()));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/storage`;
  try {
    expect(await (await fetch(base)).json()).toEqual({ enabled: false });
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});
