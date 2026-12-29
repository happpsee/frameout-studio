// The whole 帧外账号 loop on one computer: the page talks to the local server, which forwards to a
// cloud server, which uses the real account backend (FastAPI, started here on SQLite) and a fake
// Ark. Skipped where uv is not installed.
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { OFFICIAL_BASE_URLS, RELAY_PATH } from '@frameout/shared';
import { createApp } from './app.ts';
import { createSettings } from './config.ts';
import type { FetchImpl } from './relay.ts';

const API = path.resolve(import.meta.dirname, '../../api');
const hasUv = (() => {
  try {
    execFileSync('uv', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();
const database = `sqlite:///${path.join(mkdtempSync(path.join(tmpdir(), 'frameout-')), 'a.db')}`;
const PORT = 8150 + Math.floor(Math.random() * 40);
let backend: ChildProcess;
const servers: http.Server[] = [];

/** Ark as the test wants it: images work unless the prompt says fail; videos are made or not. */
const ark: FetchImpl = async (url, init) => {
  const body = init.body ? JSON.parse(String(init.body)) : {};
  if (url.endsWith('/images/generations'))
    return body.prompt === 'fail'
      ? Response.json({ error: { message: 'busy' } }, { status: 503 })
      : Response.json({ data: [{ b64_json: 'aA==' }] });
  if (url.endsWith('/contents/generations/tasks')) return Response.json({ id: 'cgt-1' });
  if (url.endsWith('/tasks/cgt-1')) return Response.json({ id: 'cgt-1', status: 'succeeded' });
  throw new Error(`unexpected ${url}`);
};

async function listen(app: http.RequestListener) {
  const server = http.createServer(app);
  servers.push(server);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}

beforeAll(async () => {
  if (!hasUv) return;
  // On a fresh machine uv first installs Python and the backend's packages; wait for that here.
  execFileSync('uv', ['sync', '--quiet'], { cwd: API, stdio: 'ignore' });
  backend = spawn(
    'uv',
    ['run', 'uvicorn', 'frameout_api.main:create_app', '--factory', '--port', String(PORT)],
    {
      cwd: API,
      env: {
        ...process.env,
        FRAMEOUT_SMTP_HOST: '',
        FRAMEOUT_DATABASE_URL: database,
        FRAMEOUT_INTERNAL_TOKEN: 'internal',
      },
      stdio: 'ignore',
    },
  );
  for (let i = 0; i < 300; i++) {
    if (
      await fetch(`http://127.0.0.1:${PORT}/health`).then(
        r => r.ok,
        () => false,
      )
    )
      return;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error('the account backend did not start');
}, 180_000);

afterAll(async () => {
  backend?.kill();
  for (const server of servers) {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});

it.skipIf(!hasUv)(
  'a user without a key signs in, is charged for what is made, and only that',
  async () => {
    const cloud = await listen(
      createApp(
        createSettings({
          accountApi: { url: `http://127.0.0.1:${PORT}`, token: 'internal' },
          platformKeys: { ark: 'platform-ark-key' },
        }),
        {
          fetch: (url, init) =>
            url.startsWith(OFFICIAL_BASE_URLS.ark) ? ark(url, init) : fetch(url, init),
        },
      ),
    );
    const local = await listen(createApp(createSettings({ cloudUrl: cloud })));
    const post = (route: string, body: unknown, token?: string) =>
      fetch(local + route, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(body),
      });
    const balance = async (token: string) =>
      (
        (await (
          await fetch(local + '/api/account/me', { headers: { authorization: `Bearer ${token}` } })
        ).json()) as { balance_fen: number }
      ).balance_fen;

    const { token } = (await (
      await post('/api/account/register', { email: 'new@frameout.test', password: '12345678' })
    ).json()) as { token: string };
    const call = (envelope: object) =>
      post(RELAY_PATH, { account: true, provider: 'ark', ...envelope }, token);
    const image = (prompt: string) =>
      call({
        path: '/images/generations',
        method: 'POST',
        body: { model: 'doubao-seedream-5-0-pro-260628', size: '2K', prompt },
      });

    // No money yet: refused before Ark is asked.
    expect((await image('雨夜码头')).status).toBe(402);
    execFileSync('uv', ['run', 'python', 'scripts/top_up.py', 'new@frameout.test', '30'], {
      cwd: API,
      env: { ...process.env, FRAMEOUT_DATABASE_URL: database },
    });
    expect(await balance(token)).toBe(3000);

    // An image is charged; a failed one is not.
    expect((await image('雨夜码头')).status).toBe(200);
    const afterImage = await balance(token);
    expect(afterImage).toBeLessThan(3000);
    expect((await image('fail')).status).toBe(503);
    expect(await balance(token)).toBe(afterImage);

    // A video holds its price when sent and is charged once it is made.
    const sent = await call({
      path: '/contents/generations/tasks',
      method: 'POST',
      body: { model: 'doubao-seedance-2-5-260628', resolution: '720p', duration: 5, content: [] },
    });
    expect(sent.status).toBe(200);
    const held = await balance(token);
    expect(held).toBeLessThan(afterImage);
    await call({ path: '/contents/generations/tasks/cgt-1', method: 'GET' });
    expect(await balance(token)).toBe(held);
    const kinds = (await (
      await fetch(local + '/api/account/entries', { headers: { authorization: `Bearer ${token}` } })
    ).json()) as { kind: string }[];
    expect(kinds.map(entry => entry.kind)).toEqual(['charge', 'charge', 'topup']);

    // Use the same signed-in relay from a team project without touching the member's balance.
    const { id: team } = (await (
      await post('/api/account/teams', { name: 'team' }, token)
    ).json()) as { id: string };
    const path = '/api/account/teams/' + team;
    const { token: member, account } = (await (
      await post('/api/account/register', { email: 'member@frameout.test', password: '12345678' })
    ).json()) as { token: string; account: { id: number } };
    await post(path + '/invites', { email: 'member@frameout.test' }, token);
    const wallet = path + '/wallet';
    expect(
      (await post(wallet + '/transfers', { request_id: 'transfer1', amount_fen: held }, token))
        .status,
    ).toBe(200);
    const teamBilling = {
      team_id: team,
      user_id: account.id,
      project_id: 'p1',
      project_title: '第一集',
    };
    const teamCall = (envelope: object) =>
      post(
        RELAY_PATH + '/team',
        { account: true, provider: 'ark', teamBilling, ...envelope },
        member,
      );
    const shot = {
      path: '/images/generations',
      method: 'POST',
      body: { model: 'doubao-seedream-5-0-pro-260628', size: '2K', prompt: 'team' },
    };
    expect((await teamCall(shot)).status).toBe(402);
    const headers = { authorization: 'Bearer ' + token, 'content-type': 'application/json' };
    expect(
      (
        await fetch(local + wallet + '/members/' + account.id, {
          method: 'PATCH',
          headers,
          body: JSON.stringify({ limit_fen: held }),
        })
      ).status,
    ).toBe(200);
    expect((await teamCall(shot)).status).toBe(200);
    expect(
      (
        await teamCall({
          path: '/contents/generations/tasks',
          method: 'POST',
          body: {
            model: 'doubao-seedance-2-5-260628',
            resolution: '720p',
            duration: 5,
            content: [],
          },
        })
      ).status,
    ).toBe(200);
    expect(
      (await teamCall({ path: '/contents/generations/tasks/cgt-1', method: 'GET' })).status,
    ).toBe(200);
    const result = (await (await fetch(local + wallet, { headers })).json()) as {
      balance_fen: number;
      projects: unknown[];
    };
    expect(result.projects).toMatchObject([
      {
        project_title: '第一集',
        email: 'member@frameout.test',
        spent_fen: 3000 - held,
        held_fen: 0,
      },
    ]);
    expect(result.balance_fen).toBe(held - (3000 - held));
    expect(await balance(member)).toBe(0);
    expect(await balance(token)).toBe(0);
  },
  60_000,
);
