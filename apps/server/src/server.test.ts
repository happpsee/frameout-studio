import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'vitest';
import { FLUX_IMAGE, OFFICIAL_BASE_URLS } from '@frameout/shared';
import { createApp } from './app.ts';
import { createSettings, type Settings } from './config.ts';
import { catalogFromEnv, loadManifests } from './manifests.ts';
import { RelayError, validateTarget, type FetchImpl } from './relay.ts';

type Envelope = Record<string, unknown>;

const KEY = 'test-only-key/+?=';
const BASE: Envelope = {
  provider: 'openai',
  baseUrl: 'https://api.openai.com/v1',
  apiKey: KEY,
  path: '/images/generations',
  method: 'POST',
  body: { model: 'test-image', prompt: 'fixture' },
};
const noUpstream: FetchImpl = () => {
  throw new Error('Rejected requests must not contact a provider');
};
const json = (status: number, value: unknown) =>
  new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });

const FLUX_CALL = {
  ...BASE,
  provider: 'fal',
  baseUrl: OFFICIAL_BASE_URLS.fal,
  path: FLUX_IMAGE.path,
};

test('FLUX forwards a user key only to the built-in endpoint', async () => {
  const catalog = catalogFromEnv({ FRAMEOUT_FAL_BASE_URL: 'https://gateway.example.test/fal' });
  let forwards = 0;
  const upstream: FetchImpl = async (url, init) => {
    assert.equal(url, OFFICIAL_BASE_URLS.fal + FLUX_IMAGE.path);
    assert.equal(new Headers(init.headers).get('authorization'), `Key ${KEY}`);
    assert.equal(init.redirect, 'error');
    forwards += 1;
    return json(200, { images: [{ url: 'data:image/png;base64,aW1hZ2U=' }] });
  };
  const accountApi = { url: 'http://api.internal', token: 'internal' };
  await withServer(
    { catalog, accountApi, platformKeys: { fal: 'platform-key' } },
    upstream,
    async base => {
      assert.equal((await post(base, FLUX_CALL)).status, 200);
      assert.equal(
        (await post(base, { ...FLUX_CALL, baseUrl: 'https://gateway.example.test/fal' })).status,
        400,
      );
      assert.equal((await post(base, { ...FLUX_CALL, path: '/different-model' })).status, 400);
      const account = await fetch(base + '/api/ai', {
        method: 'POST',
        headers: { authorization: 'Bearer account-token', 'content-type': 'application/json' },
        body: JSON.stringify({ ...FLUX_CALL, account: true }),
      });
      assert.equal(account.status, 400);
      assert.match(await account.text(), /"code":"UNSUPPORTED_PROVIDER"/);
      assert.equal(forwards, 1);
    },
  );
});

test('desktop imports replace the matching file and survive a restart', async ({
  onTestFinished,
}) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'frameout-import-'));
  onTestFinished(() => fs.rmSync(directory, { recursive: true, force: true }));
  const manifest = {
    id: 'test-video',
    label: 'Test video',
    baseUrl: 'https://old.example.test/v1',
    authScheme: 'Bearer',
    defaultModel: 'fixture',
    routes: { create: '^/jobs$', poll: '^/jobs/(.+)$' },
    create: { path: '/jobs', body: {} },
    poll: { path: '/jobs/{{taskId}}' },
    response: { taskId: '', status: '', video: '' },
    statuses: { pending: 'queued' },
  };
  fs.writeFileSync(path.join(directory, 'operator-filename.json'), JSON.stringify(manifest));
  const catalog = catalogFromEnv({ FRAMEOUT_MANIFESTS_DIR: directory });
  const updated = { ...manifest, baseUrl: 'https://new.example.test/v1' };
  const save = (base: string) =>
    fetch(base + '/api/providers/manifests', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(updated),
    });
  const settings = { catalog, manifestsDirectory: directory };
  await withServer(settings, noUpstream, async base =>
    assert.equal((await save(base)).status, 404),
  );
  await withServer({ ...settings, importManifests: true }, noUpstream, async base => {
    assert.equal((await save(base)).status, 200);
    const response = await fetch(base + '/api/providers');
    assert.deepEqual(await response.json(), { ...catalog, videos: [updated] });
  });
  assert.deepEqual(fs.readdirSync(directory), ['operator-filename.json']);
  assert.deepEqual(loadManifests(directory), [updated]);
});

async function withServer(
  overrides: Partial<Settings>,
  fetchImpl: FetchImpl,
  run: (base: string) => Promise<void>,
): Promise<void> {
  const server = http.createServer(createApp(createSettings(overrides), { fetch: fetchImpl }));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    await run(`http://127.0.0.1:${(server.address() as { port: number }).port}`);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}

// Raw node:http, so a test can set Host and Origin (fetch would not allow it).
function request(
  base: string,
  target: string,
  options: { headers?: http.OutgoingHttpHeaders; body?: string } = {},
): Promise<{ status: number; type: string; text: string; json: () => any }> {
  const { headers = {}, body } = options;
  return new Promise((resolve, reject) => {
    const method = body === undefined ? 'GET' : 'POST';
    const req = http.request(base, { path: target, method, headers, agent: false }, res => {
      let text = '';
      res.setEncoding('utf8').on('data', chunk => (text += chunk));
      res.on('end', () =>
        resolve({
          status: res.statusCode ?? 0,
          type: res.headers['content-type'] ?? '',
          text,
          json: () => JSON.parse(text),
        }),
      );
    });
    req.on('error', reject);
    req.end(body);
  });
}
const post = (base: string, envelope: Envelope, headers: http.OutgoingHttpHeaders = {}) =>
  request(base, '/api/ai', {
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(envelope),
  });

test('serves the built UI, pages of the app, and JSON 404s for anything else', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'frameout-server-'));
  const dist = path.join(root, 'dist');
  fs.mkdirSync(dist);
  fs.writeFileSync(path.join(root, 'secret.txt'), 'outside the build');
  fs.writeFileSync(path.join(dist, 'index.html'), '<html>FRAMEOUT</html>');
  fs.writeFileSync(path.join(dist, 'app.js'), 'export const ok = true;');
  await withServer({ frontendDist: dist }, noUpstream, async base => {
    assert.equal((await request(base, '/api/health')).json().status, 'ok');
    assert.equal((await request(base, '/')).text, '<html>FRAMEOUT</html>');
    assert.equal((await request(base, '/studio/project')).text, '<html>FRAMEOUT</html>');
    assert.match((await request(base, '/app.js')).type, /javascript/);
    for (const target of ['/api/unknown', '/missing.js', '/..%2fsecret.txt']) {
      const response = await request(base, target);
      assert.equal(response.status, 404, target);
      assert.match(response.type, /^application\/json/, target);
    }
  });
});

test('only official providers, base URLs and known paths can be reached', () => {
  const rejects = (change: Envelope, code: string) =>
    assert.throws(
      () => validateTarget({ ...BASE, ...change }),
      (error: unknown) => error instanceof RelayError && error.code === code,
    );
  assert.equal(validateTarget(BASE).url, 'https://api.openai.com/v1/images/generations');
  const chat = { provider: 'ark', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3' };
  assert.equal(
    validateTarget({ ...BASE, ...chat, path: '/chat/completions' }).url,
    'https://ark.cn-beijing.volces.com/api/v3/chat/completions',
  );
  rejects({ provider: 'compatible' }, 'UNSUPPORTED_PROVIDER');
  rejects({ baseUrl: 'https://example.com/v1' }, 'INVALID_BASE_URL');
  rejects({ baseUrl: 'https://api.openai.com.evil.test/v1' }, 'INVALID_BASE_URL');
  rejects({ path: '/files' }, 'INVALID_OPERATION');
  rejects({ path: '/images/generations/../files' }, 'INVALID_OPERATION');
  rejects({ method: 'DELETE' }, 'INVALID_OPERATION');
  rejects({ apiKey: '' }, 'MISSING_API_KEY');
  rejects({ apiKey: 'a b' }, 'INVALID_API_KEY');
});

test('阿里云百炼 is reached only for 万相 video tasks, asked to run them asynchronously', () => {
  const wan: Envelope = {
    ...BASE,
    provider: 'dashscope',
    baseUrl: 'https://dashscope.aliyuncs.com/api/v1',
  };
  const submit = validateTarget({
    ...wan,
    path: '/services/aigc/video-generation/video-synthesis',
  });
  assert.equal(submit.headers['X-DashScope-Async'], 'enable');
  const query: Envelope = { ...wan, path: '/tasks/abc-1', method: 'GET' };
  delete query.body;
  assert.equal(validateTarget(query).url, 'https://dashscope.aliyuncs.com/api/v1/tasks/abc-1');
  for (const path of ['/images/generations', '/chat/completions', '/apps/x/completion'])
    assert.throws(() => validateTarget({ ...wan, path }), RelayError, path);
});

test('可灵 is reached only to make a video and ask about it', () => {
  const kling: Envelope = {
    ...BASE,
    provider: 'kling',
    baseUrl: 'https://api-beijing.klingai.com',
  };
  assert.equal(
    validateTarget({ ...kling, path: '/image-to-video/kling-2.6' }).url,
    'https://api-beijing.klingai.com/image-to-video/kling-2.6',
  );
  const query: Envelope = { ...kling, path: '/tasks?task_ids=8936', method: 'GET' };
  delete query.body;
  assert.equal(validateTarget(query).url, 'https://api-beijing.klingai.com/tasks?task_ids=8936');
  for (const path of ['/tasks', '/image-to-video/other', '/chat/completions', '/v1/videos'])
    assert.throws(() => validateTarget({ ...kling, path }), RelayError, path);
});

test('海螺 is reached only to make a video and ask about it', () => {
  const minimax: Envelope = { ...BASE, provider: 'minimax', baseUrl: 'https://api.minimax.cn' };
  assert.equal(
    validateTarget({ ...minimax, path: '/v2/video_generation' }).url,
    'https://api.minimax.cn/v2/video_generation',
  );
  const query: Envelope = { ...minimax, path: '/v2/query/video_generation/4240', method: 'GET' };
  delete query.body;
  assert.equal(validateTarget(query).url, 'https://api.minimax.cn/v2/query/video_generation/4240');
  for (const path of ['/v1/chat/completions', '/v1/video_generation', '/v2/files'])
    assert.throws(() => validateTarget({ ...minimax, path }), RelayError, path);
});

test('Vidu is reached only to make a video and ask about it, with its Token key', async () => {
  const vidu: Envelope = {
    ...BASE,
    provider: 'vidu',
    baseUrl: 'https://api.vidu.cn/ent/v2',
    path: '/img2video',
  };
  assert.equal(validateTarget(vidu).url, 'https://api.vidu.cn/ent/v2/img2video');
  const query: Envelope = { ...vidu, path: '/tasks/8936/creations', method: 'GET' };
  delete query.body;
  assert.equal(validateTarget(query).url, 'https://api.vidu.cn/ent/v2/tasks/8936/creations');
  for (const path of ['/tasks', '/tasks/8936', '/reference2video', '/chat/completions'])
    assert.throws(() => validateTarget({ ...vidu, path }), RelayError, path);
  const calls: RequestInit[] = [];
  const upstream: FetchImpl = async (_url, init) => {
    calls.push(init);
    return json(200, { task_id: '8936', state: 'created' });
  };
  await withServer({}, upstream, async base => assert.equal((await post(base, vidu)).status, 200));
  assert.equal((calls[0].headers as Record<string, string>).authorization, `Token ${KEY}`);
});

test('DeepSeek is reached only for the director’s chat', () => {
  const deepseek: Envelope = {
    ...BASE,
    provider: 'deepseek',
    baseUrl: 'https://api.deepseek.com/v1',
  };
  assert.equal(
    validateTarget({ ...deepseek, path: '/chat/completions' }).url,
    'https://api.deepseek.com/v1/chat/completions',
  );
  assert.throws(() => validateTarget(deepseek), RelayError);
});

test('forwards once, with the key and nothing from the browser', async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const upstream: FetchImpl = async (url, init) => {
    calls.push({ url, init });
    return json(200, { data: [{ b64_json: 'aW1hZ2U=' }] });
  };
  await withServer({}, upstream, async base => {
    const response = await post(base, BASE, { cookie: 'session=1', authorization: 'Bearer site' });
    assert.equal(response.status, 200);
    assert.deepEqual(response.json(), { data: [{ b64_json: 'aW1hZ2U=' }] });
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.openai.com/v1/images/generations');
  assert.deepEqual(calls[0].init.headers, {
    authorization: `Bearer ${KEY}`,
    'content-type': 'application/json',
  });
  assert.equal(calls[0].init.redirect, 'error');
});

test('a provider error keeps its status and code, and never shows the key', async () => {
  const message = `bad key ${KEY} and ${encodeURIComponent(KEY)}`;
  const upstream: FetchImpl = async () =>
    json(400, { error: { code: 'moderation_blocked', message } });
  await withServer({}, upstream, async base => {
    const response = await post(base, BASE);
    assert.equal(response.status, 400);
    assert.equal(response.json().error.upstreamCode, 'moderation_blocked');
    assert.equal(response.text.includes(KEY), false);
    assert.equal(response.text.includes(encodeURIComponent(KEY)), false);
  });
});

test('a timeout is reported without sending the paid request again', async () => {
  let calls = 0;
  const upstream: FetchImpl = (_url, init) =>
    new Promise((_resolve, reject) => {
      calls++;
      init.signal?.addEventListener('abort', () => reject(init.signal?.reason));
    });
  await withServer({ imageTimeout: 30 }, upstream, async base => {
    const response = await post(base, BASE);
    assert.equal(response.status, 504);
    assert.equal(response.json().error.code, 'UPSTREAM_TIMEOUT');
  });
  assert.equal(calls, 1);
});

test('a page on another site cannot call the API', async () => {
  await withServer(
    {},
    async () => json(200, {}),
    async base => {
      assert.equal((await post(base, BASE, { origin: 'https://evil.test' })).status, 403);
      assert.equal((await post(base, BASE, { origin: base })).status, 200);
    },
  );
});

test('desktop mode rejects a Host that is not the loopback address', async () => {
  await withServer({ allowedHosts: ['127.0.0.1'] }, noUpstream, async base => {
    assert.equal(
      (await request(base, '/api/health', { headers: { host: 'evil.test' } })).status,
      400,
    );
    assert.equal((await request(base, '/api/health')).status, 200);
  });
});

test('a request over the size limit is refused before reaching a provider', async () => {
  await withServer({ requestLimit: 1000 }, noUpstream, async base => {
    const response = await post(base, { ...BASE, body: { prompt: 'x'.repeat(2000) } });
    assert.equal(response.status, 413);
    assert.equal(response.json().error.code, 'BODY_TOO_LARGE');
  });
});

test('account routes forward team calls with their method, and refuse odd paths', async () => {
  const seen: string[] = [];
  const backend: FetchImpl = async (url, init) => {
    seen.push(`${init?.method} ${String(url)} ${String(init?.body ?? '')}`);
    return json(200, { ok: true });
  };
  const accountApi = { url: 'http://api.internal', token: 'internal' };
  await withServer({ accountApi }, backend, async base => {
    const call = (method: string, path: string, body?: unknown) =>
      fetch(`${base}/api/account${path}`, {
        method,
        headers: { authorization: 'Bearer t', 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    assert.equal((await call('PATCH', '/teams/ab12/members/3', { can_publish: true })).status, 200);
    const membership = 'a'.repeat(32);
    assert.equal((await call('DELETE', '/teams/ab12/members/3/' + membership)).status, 200);
    assert.equal((await call('DELETE', '/teams/ab12/invites/9')).status, 200);
    assert.equal((await call('GET', '/teams/ab12/assets/cd34/versions')).status, 200);
    assert.equal((await call('GET', '/teams/..%2f..%2fholds')).status, 404);
    assert.equal((await call('PUT', '/teams/ab12')).status, 404);
  });
  assert.deepEqual(seen, [
    'PATCH http://api.internal/teams/ab12/members/3 {"can_publish":true}',
    'DELETE http://api.internal/teams/ab12/members/3/' + 'a'.repeat(32) + ' ',
    'DELETE http://api.internal/teams/ab12/invites/9 ',
    'GET http://api.internal/teams/ab12/assets/cd34/versions ',
  ]);
});

test('team pictures pass through as bytes, both ways', async () => {
  const hash = 'a'.repeat(64);
  const seen: { method?: string; type?: string; size: number }[] = [];
  const backend: FetchImpl = async (_url, init) => {
    const headers = init?.headers as Record<string, string>;
    seen.push({
      method: init?.method,
      type: headers['content-type'],
      size: init?.body ? (init.body as Uint8Array).byteLength : 0,
    });
    return init?.method === 'GET'
      ? new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'image/png' } })
      : new Response(null, { status: 204 });
  };
  const accountApi = { url: 'http://api.internal', token: 'internal' };
  await withServer({ accountApi }, backend, async base => {
    const url = `${base}/api/account/teams/ab12/media/${hash}`;
    const put = await fetch(url, {
      method: 'PUT',
      headers: { authorization: 'Bearer t', 'content-type': 'image/png' },
      body: new Uint8Array(40_000),
    });
    assert.equal(put.status, 204);
    const got = await fetch(url, { headers: { authorization: 'Bearer t' } });
    assert.deepEqual([...new Uint8Array(await got.arrayBuffer())], [1, 2, 3]);
    assert.equal(got.headers.get('content-type'), 'image/png');
  });
  assert.deepEqual(seen, [
    { method: 'PUT', type: 'image/png', size: 40_000 },
    { method: 'GET', type: undefined, size: 0 },
  ]);
});

test('payment notices reach the backend as they came, and its answer goes back as it is', async () => {
  const seen: { url: string; headers: Record<string, string>; body: string }[] = [];
  const backend: FetchImpl = async (url, init) => {
    seen.push({
      url: String(url),
      headers: init?.headers as Record<string, string>,
      body: new TextDecoder().decode(init?.body as Uint8Array),
    });
    return new Response('success', { headers: { 'content-type': 'text/plain' } });
  };
  const accountApi = { url: 'http://api.internal', token: 'internal' };
  await withServer({ accountApi }, backend, async base => {
    const wechat = await fetch(`${base}/api/pay/notify/wechat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'wechatpay-signature': 'c2ln', cookie: 'x' },
      body: '{"id":"n1"}',
    });
    assert.equal(await wechat.text(), 'success');
    const form = 'out_trade_no=FO1&sign=abc';
    await fetch(`${base}/api/pay/notify/alipay`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: form,
    });
    assert.equal((await fetch(`${base}/api/pay/notify/paypal`, { method: 'POST' })).status, 404);
    // The page's order routes map onto the user's orders.
    await fetch(`${base}/api/account/orders/FO20261207abc`, {
      headers: { authorization: 'Bearer t' },
    });
    assert.equal((await fetch(`${base}/api/account/orders/../holds`)).status, 404);
  });
  assert.deepEqual(
    seen.map(s => [s.url, s.body]),
    [
      ['http://api.internal/payments/wechat/notify', '{"id":"n1"}'],
      ['http://api.internal/payments/alipay/notify', 'out_trade_no=FO1&sign=abc'],
      ['http://api.internal/me/orders/FO20261207abc', ''],
    ],
  );
  // Only the signature headers go along, with the internal token.
  assert.deepEqual(seen[0].headers, {
    'x-internal-token': 'internal',
    'content-type': 'application/json',
    'wechatpay-signature': 'c2ln',
  });
});
