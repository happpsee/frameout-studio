import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, vi } from 'vitest';
import { createClient, parseVideoManifest } from '@frameout/shared';
import { createSettings } from './config.ts';
import { catalogFromEnv, loadManifests } from './manifests.ts';
import { relay, type FetchImpl } from './relay.ts';

const GATEWAY = 'http://gateway.corp.internal/ark/v3';
const ACME = {
  id: 'acme',
  label: 'Acme 视频',
  baseUrl: 'http://video.corp.internal/v1',
  authScheme: 'Token',
  defaultModel: 'acme-1',
  routes: { create: '^/jobs$', poll: '^/jobs/([\\w-]+)$' },
  create: {
    path: '/jobs',
    body: { model: { $ref: 'request.model' }, text: { $ref: 'request.prompt' } },
  },
  poll: { path: '/jobs/{{taskId}}' },
  response: { taskId: { $ref: 'response.job' }, status: { $ref: 'response.state' }, video: '' },
  statuses: { waiting: 'queued', done: 'succeeded' },
};

function folder(files: Record<string, unknown>) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'frameout-manifests-'));
  for (const [name, value] of Object.entries(files))
    fs.writeFileSync(path.join(directory, name), JSON.stringify(value));
  return directory;
}

const json = (value: unknown) =>
  new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } });

test('a gateway takes a provider’s calls; an address nobody set is still refused', async () => {
  const settings = createSettings({ catalog: catalogFromEnv({ FRAMEOUT_ARK_BASE_URL: GATEWAY }) });
  const urls: string[] = [];
  const upstream: FetchImpl = async url => (urls.push(url), json({ id: 'task-1' }));
  const call = {
    provider: 'ark',
    apiKey: 'test-key',
    method: 'POST',
    path: '/contents/generations/tasks',
    body: { model: 'm' },
  };
  assert.equal((await relay({ ...call, baseUrl: GATEWAY }, settings, upstream)).status, 200);
  assert.deepEqual(urls, [`${GATEWAY}/contents/generations/tasks`]);
  const refused = await relay({ ...call, baseUrl: 'http://other.internal/v3' }, settings, upstream);
  assert.equal(refused.status, 400);
  assert.match(refused.body, /INVALID_BASE_URL/);
  assert.equal(urls.length, 1);
});

test('a manifest from the folder makes a video through the relay', async () => {
  const catalog = catalogFromEnv({ FRAMEOUT_MANIFESTS_DIR: folder({ 'acme.json': ACME }) });
  const settings = createSettings({ catalog });
  const sent: { url: string; init: RequestInit }[] = [];
  const upstream: FetchImpl = async (url, init) => (
    sent.push({ url, init }),
    json({ job: 'job-7', state: 'waiting' })
  );
  // The page's client posts to the relay, which calls the service.
  const page = (async (_url: string, init: RequestInit) => {
    const reply = await relay(JSON.parse(String(init.body)), settings, upstream);
    return new Response(reply.body, { status: reply.status });
  }) as typeof fetch;
  const client = createClient(
    { provider: 'manifest', baseUrl: ACME.baseUrl, key: 'test-key', transport: 'proxy' },
    { fetchImpl: page, catalog },
  );
  const video = await client.submitVideo({ prompt: '海边' });
  assert.equal(video.id, 'job-7');
  assert.equal(video.status, 'queued');
  assert.equal(sent[0].url, 'http://video.corp.internal/v1/jobs');
  assert.equal((sent[0].init.headers as Record<string, string>).authorization, 'Token test-key');
  assert.deepEqual(JSON.parse(String(sent[0].init.body)), { model: 'acme-1', text: '海边' });
});

test('a manifest uses its declared generation options and keeps polling independent of them', async () => {
  const video = parseVideoManifest({
    ...ACME,
    durations: [3, 6],
    resolutions: ['1080p', '4k'],
    create: {
      path: '/jobs',
      body: { seconds: { $ref: 'request.duration' }, resolution: { $ref: 'request.resolution' } },
    },
  });
  const catalog = { ...createSettings().catalog, videos: [video] };
  const fetchImpl = vi.fn<typeof fetch>(async () => json({ job: 'job-7', state: 'waiting' }));
  const config = {
    provider: 'manifest',
    baseUrl: video.baseUrl,
    key: 'test-key',
    transport: 'direct',
  } as const;
  await createClient(config, { catalog, fetchImpl }).submitVideo({ prompt: '海边' });
  assert.deepEqual(JSON.parse(String(fetchImpl.mock.calls[0][1]?.body)), {
    seconds: 3,
    resolution: '1080p',
  });
  const client = createClient({ ...config, duration: 5 }, { catalog, fetchImpl });
  await assert.rejects(client.submitVideo({ prompt: '海边' }), /时长不在视频服务清单中/);
  await client.getVideo({ id: 'job-7' });
  assert.equal(fetchImpl.mock.calls.length, 2);
});

test('a signed manifest sends a valid JWT and masks echoed tokens in failures', async () => {
  const video = parseVideoManifest({
    ...ACME,
    baseUrl: 'https://video.example.test/v1',
    authScheme: 'KlingJWT',
  });
  const settings = createSettings();
  settings.catalog.videos = [video];
  const now = Math.floor(Date.now() / 1000);
  let token = '';
  const upstream: FetchImpl = async (url, init) => {
    assert.equal(url, video.baseUrl + '/jobs');
    assert.equal(init.redirect, 'error');
    const authorization = new Headers(init.headers).get('authorization')!;
    assert.match(authorization, /^Bearer /);
    token = authorization.slice(7);
    const [header, claims, signature] = token.split('.');
    assert.deepEqual(JSON.parse(Buffer.from(header, 'base64url').toString()), {
      alg: 'HS256',
      typ: 'JWT',
    });
    const payload = JSON.parse(Buffer.from(claims, 'base64url').toString());
    assert.equal(payload.iss, 'access-fixture');
    assert.ok(payload.nbf <= now && payload.exp >= now + 1800);
    assert.equal(
      signature,
      createHmac('sha256', 'secret-fixture')
        .update(header + '.' + claims)
        .digest('base64url'),
    );
    return new Response(JSON.stringify({ message: 'Rejected ' + token }), { status: 401 });
  };
  const call = {
    provider: 'manifest',
    baseUrl: video.baseUrl,
    path: '/jobs',
    method: 'POST',
    body: {},
  };
  const refusal = await relay({ ...call, apiKey: 'invalid' }, settings, upstream);
  assert.equal(refusal.status, 400);
  assert.equal(token, '');
  const reply = await relay(
    { ...call, apiKey: 'access-fixture:secret-fixture' },
    settings,
    upstream,
  );
  assert.equal(reply.status, 401);
  assert.ok(token);
  assert.ok(!reply.body.includes(token));
  assert.match(reply.body, /已隐藏/);
});

test('a manifest cannot use call paths outside its confirmed base URL', async () => {
  assert.throws(() => parseVideoManifest({ ...ACME, authScheme: 'KlingJWT' }), /HTTPS/);
  assert.throws(
    () =>
      parseVideoManifest({
        ...ACME,
        routes: { ...ACME.routes, poll: '^@(.+)$' },
        poll: { path: '@{{taskId}}.example/jobs' },
      }),
    /poll.path 必须位于 baseUrl 下/,
  );
  const video = parseVideoManifest({ ...ACME, routes: { ...ACME.routes, create: '^/.*jobs$' } });
  const settings = createSettings();
  settings.catalog.videos = [video];
  const upstream = vi.fn(async () => json({}));
  const result = await relay(
    {
      provider: 'manifest',
      baseUrl: video.baseUrl,
      path: '/../jobs',
      method: 'POST',
      body: {},
      apiKey: 'bound-key',
    },
    settings,
    upstream,
  );
  assert.equal(result.status, 400);
  assert.match(result.body, /INVALID_OPERATION/);
  assert.equal(upstream.mock.calls.length, 0);
});

test('a bad manifest is refused, naming the file and what to fix', () => {
  const directory = folder({ 'broken.json': { ...ACME, poll: { path: '/jobs' } } });
  assert.throws(
    () => loadManifests(directory),
    (error: Error) =>
      error.message.includes('broken.json') &&
      error.message.includes('视频服务清单有误：poll.path 里要有 {{taskId}}'),
  );
  assert.throws(
    () => loadManifests(folder({ 'typo.json': { ...ACME, baseurl: ACME.baseUrl } })),
    /不认识的字段 baseurl/,
  );
});

test('on the desktop a bad file is skipped with a warning, and the good ones still load', () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const directory = folder({ 'acme.json': ACME, 'broken.json': { ...ACME, id: 'x' } });
  const catalog = catalogFromEnv({ FRAMEOUT_MANIFESTS_DIR: directory }, true);
  assert.deepEqual(
    catalog.videos.map(video => video.id),
    ['acme'],
  );
  assert.match(String(warn.mock.calls[0][0]), /broken\.json/);
  warn.mockRestore();
});
