import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, vi } from 'vitest';
import { createClient } from '@frameout/shared';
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
