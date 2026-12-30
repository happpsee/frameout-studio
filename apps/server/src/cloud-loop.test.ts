// The whole 帧外账号 loop on one computer: the page talks to the local server, which forwards to a
// cloud server, which uses the real account backend (FastAPI, started here on SQLite) and a fake
// Ark. Skipped where uv is not installed.
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { OFFICIAL_BASE_URLS, RELAY_PATH } from '@frameout/shared';
import { createApp } from './app.ts';
import { createSettings } from './config.ts';
import type { FetchImpl } from './relay.ts';

const API = path.resolve(import.meta.dirname, '../../api');
const PYTHON = path.join(
  API,
  '.venv',
  process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python',
);

// Pass runtime paths, never the caller's accounts, payment providers, proxies or Python overrides.
// uv alone needs its normal package cache and managed Python directories.
function environment(source: NodeJS.ProcessEnv, uv = false) {
  const paths = ['PATH', 'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'PATHEXT', 'TEMP', 'TMP', 'TMPDIR'];
  if (uv)
    paths.push(
      'HOME',
      'USERPROFILE',
      'APPDATA',
      'LOCALAPPDATA',
      'XDG_CACHE_HOME',
      'XDG_DATA_HOME',
      'UV_CACHE_DIR',
      'UV_PYTHON_INSTALL_DIR',
      'UV_OFFLINE',
    );
  return Object.fromEntries(
    Object.entries(source).filter(([key]) => paths.includes(key.toUpperCase())),
  );
}

const uvEnv = environment(process.env, true);
const hasUv = (() => {
  try {
    execFileSync('uv', ['--version'], { env: uvEnv, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();
// Python keeps the very same socket from bind through serving. No port handoff, no uv wrapper.
// Closing stdin also signals shutdown if the Vitest worker unexpectedly goes away.
const serve = `
import os, socket, threading, uvicorn
from frameout_api.main import create_app

app = create_app()
os.environ["FRAMEOUT_DISABLE_REGISTRATION"] = "1"
app.mount("/closed", create_app("sqlite://"))
del os.environ["FRAMEOUT_DISABLE_REGISTRATION"]
server = uvicorn.Server(uvicorn.Config(app, log_level="error"))

def stop_on_eof():
    os.read(0, 1)
    server.should_exit = True

threading.Thread(target=stop_on_eof, daemon=True).start()
with socket.socket() as listener:
    listener.bind(("127.0.0.1", 0))
    listener.listen()
    print(listener.getsockname()[1], flush=True)
    server.run(sockets=[listener])
`;

const internal = randomUUID();
let directory: string;
// Resolve SQLite relative to the private cwd, including on Windows drives. Hide user config too.
function backendOptions() {
  return {
    cwd: directory,
    env: {
      ...environment(process.env),
      HOME: directory,
      USERPROFILE: directory,
      FRAMEOUT_DATABASE_URL: 'sqlite:///./account.db',
      FRAMEOUT_INTERNAL_TOKEN: internal,
    },
  };
}
let api: string;
let stopBackend: (() => Promise<void>) | undefined;
const servers: http.Server[] = [];

function only(origin: string): FetchImpl {
  return async (url, init) => {
    if (new URL(url).origin !== origin)
      throw new Error('Unexpected destination in cloud-loop test');
    return fetch(url, { ...init, redirect: 'error' });
  };
}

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
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  servers.push(server);
  return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}

beforeAll(async () => {
  if (!hasUv) return;
  // Sync once, then start both Python commands directly, isolated from the project and user site.
  // --no-config also ignores .python-version, so supply the repo pin explicitly.
  const version = (await readFile(path.join(API, '.python-version'), 'utf8')).trim();
  execFileSync('uv', ['sync', '--frozen', '--no-config', '--python', version, '--quiet'], {
    cwd: API,
    env: uvEnv,
    timeout: 120_000,
  });
  directory = await mkdtemp(path.join(tmpdir(), 'frameout-cloud-'));
  const backend = spawn(PYTHON, ['-I', '-X', 'utf8', '-c', serve], {
    ...backendOptions(),
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const closed = new Promise<void>(resolve => backend.once('close', () => resolve()));
  stopBackend = async () => {
    backend.stdin.end();
    const timer = setTimeout(() => backend.kill('SIGKILL'), 4000);
    try {
      await closed;
    } finally {
      clearTimeout(timer);
    }
  };

  await once(backend, 'spawn');
  const lines = createInterface({ input: backend.stdout });
  const signal = AbortSignal.timeout(30_000);
  try {
    const line = await Promise.race([once(lines, 'line', { signal }), closed]);
    const port = Number(line?.[0]);
    if (!Number.isInteger(port) || port < 1 || port > 65535)
      throw new Error('Account backend did not report its port');
    api = `http://127.0.0.1:${port}`;
    // /ready checks both this run's private token and its SQLite database.
    const result = await only(api)(api + '/ready', {
      headers: { 'x-internal-token': internal },
      signal,
    });
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({ status: 'ok' });
  } finally {
    lines.close();
  }
}, 180_000);

afterAll(async () => {
  try {
    await Promise.all([
      stopBackend?.(),
      ...servers.map(
        server =>
          new Promise<void>(resolve => {
            server.close(() => resolve());
            server.closeAllConnections();
          }),
      ),
    ]);
  } finally {
    if (directory) await rm(directory, { recursive: true, force: true, maxRetries: 5 });
  }
}, 15_000);

it('keeps runtime paths but drops host credentials and service configuration', () => {
  const paths = { Path: 'bin', SystemRoot: 'Windows' };
  const host = {
    ...paths,
    FRAMEOUT_OIDC_ONLY: '1',
    FRAMEOUT_SMTP_HOST: 'invalid',
    FRAMEOUT_DATABASE_URL: 'other',
    FRAMEOUT_S3_BUCKET: 'other',
    AWS_PROFILE: 'other',
    HTTPS_PROXY: 'other',
    UV_PROJECT_ENVIRONMENT: 'other',
    PYTHONPATH: 'other',
    HOME: 'home',
  };
  expect(environment(host)).toEqual(paths);
  expect(environment(host, true)).toEqual({ ...paths, HOME: 'home' });
});

it('rejects unexpected outbound destinations before sending a request', async () => {
  await expect(only('http://127.0.0.1:1')('http://127.0.0.1:10/path', {})).rejects.toThrow(
    'Unexpected destination',
  );
});

it.skipIf(!hasUv)('keeps sign-up closed on web and desktop', async () => {
  const accountApi = { url: api + '/closed', token: internal };
  const cloud = await listen(
    createApp(createSettings({ accountApi }), { fetch: only(api), objectStore: null }),
  );
  const local = await listen(
    createApp(createSettings({ cloudUrl: cloud }), { fetch: only(cloud), objectStore: null }),
  );
  const closed = { enabled: false, name: '', only: true, password_disabled: false };
  for (const origin of [cloud, local]) {
    const route = origin + '/api/account/';
    const config = await only(origin)(route + 'oidc/config', {});
    expect(await config.json()).toEqual(closed);
    const denied = await only(origin)(route + 'register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'artist@example.test', password: 'test-only' }),
    });
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({ error: { code: 'REGISTRATION_DISABLED' } });
  }
});

it.skipIf(!hasUv)(
  'a user without a key signs in, is charged for what is made, and only that',
  async () => {
    const toApi = only(api);
    const cloud = await listen(
      createApp(
        createSettings({
          accountApi: { url: api, token: internal },
          platformKeys: { ark: 'platform-ark-key' },
        }),
        {
          objectStore: null,
          fetch: (url, init) =>
            url.startsWith(OFFICIAL_BASE_URLS.ark) ? ark(url, init) : toApi(url, init),
        },
      ),
    );
    const local = await listen(
      createApp(createSettings({ cloudUrl: cloud }), { objectStore: null, fetch: only(cloud) }),
    );
    const page = only(local);
    const post = (route: string, body: unknown, token?: string) =>
      page(local + route, {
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
          await page(local + '/api/account/me', { headers: { authorization: `Bearer ${token}` } })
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
    execFileSync(
      PYTHON,
      ['-I', '-X', 'utf8', path.join(API, 'scripts/top_up.py'), 'new@frameout.test', '30'],
      {
        ...backendOptions(),
        timeout: 15_000,
      },
    );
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
      await page(local + '/api/account/entries', { headers: { authorization: `Bearer ${token}` } })
    ).json()) as { kind: string }[];
    expect(kinds.map(entry => entry.kind)).toEqual(['charge', 'charge', 'topup']);

    // Use the same signed-in relay from a team project without touching the member's balance.
    const { id: team } = (await (
      await post('/api/account/teams', { name: 'team' }, token)
    ).json()) as { id: string };
    const teamPath = '/api/account/teams/' + team;
    const { token: member, account } = (await (
      await post('/api/account/register', { email: 'member@frameout.test', password: '12345678' })
    ).json()) as { token: string; account: { id: number } };
    await post(teamPath + '/invites', { email: 'member@frameout.test' }, token);
    const wallet = teamPath + '/wallet';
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
        await page(local + wallet + '/members/' + account.id, {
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
    const result = (await (await page(local + wallet, { headers })).json()) as {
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
