import { afterEach, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { OFFICIAL_BASE_URLS } from '@frameout/shared';
import { createImageExecutor, UNKNOWN_MESSAGE } from './engine/execute-image.ts';
import { accountRelay } from './account.ts';
import { catalogFromEnv } from './manifests.ts';
import { createSettings } from './config.ts';
import { relay } from './relay.ts';

const provider = 'imagineart';
const baseUrl = OFFICIAL_BASE_URLS.imagineart;
const key = 'test-only-key';
const task = {
  id: 'image1',
  provider,
  baseUrl,
  kind: 'image',
  status: 'running',
  createdAt: 1,
  model: 'imagineart-2.0',
  request: { prompt: 'cat', size: '1:1' },
} as const;
const execution = { key, update: async () => {} };

afterEach(() => {
  vi.useRealTimers();
});

it('forwards only official create, upload and status paths with the caller’s Bearer key', async () => {
  const gateway = 'https://gateway.example.test/v1';
  const settings = createSettings({
    catalog: catalogFromEnv({ FRAMEOUT_IMAGINEART_BASE_URL: gateway }),
    accountApi: { url: 'http://api.internal', token: 'internal' },
    platformKeys: { imagineart: 'forbidden' },
  });
  expect(settings.catalog.baseUrls.imagineart).toBe(baseUrl);
  const upstream = vi.fn().mockImplementation(async () => Response.json({ data: {} }));
  const call = { provider, baseUrl, apiKey: key };
  for (const [method, path] of [
    ['POST', '/image/generate'],
    ['POST', '/assets/files/uploads'],
    ['GET', '/generations/id-1/status'],
    ['GET', '/assets/files/img_2/status'],
  ]) {
    const result = await relay(
      { ...call, path, method, ...(method === 'POST' && { body: {} }) },
      settings,
      upstream,
    );
    expect(result.status).toBe(200);
    expect(upstream).toHaveBeenLastCalledWith(
      baseUrl + path,
      expect.objectContaining({
        method,
        redirect: 'error',
        headers: expect.objectContaining({ authorization: 'Bearer ' + key }),
      }),
    );
  }
  for (const path of [
    '/models',
    '/generations/../status',
    '/assets/files/a%2fb/status',
    '/generations/job/status?redirect=x',
    '/image/generate',
  ]) {
    expect((await relay({ ...call, path, method: 'GET' }, settings, upstream)).status).toBe(400);
  }
  const create = { ...call, path: '/image/generate', method: 'POST', body: {} };
  expect((await relay({ ...create, baseUrl: gateway }, settings, upstream)).status).toBe(400);
  expect(
    (await accountRelay({ ...create, account: true }, 'Bearer account', settings, upstream)).status,
  ).toBe(400);
  expect(upstream).toHaveBeenCalledTimes(4);
});

it.each([429, 503, 502])(
  'never resubmits a paid POST after HTTP %i, even from the desktop executor',
  async status => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(Response.json({ message: key, code: key }, { status }));
    const execute = createImageExecutor({ directory: os.tmpdir(), timeoutMs: 1000, fetchImpl });
    const outcome = await execute(task, execution);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(outcome)).not.toContain(key);
    if (status === 429) expect(outcome.status).toBe('failed');
    else
      expect(outcome).toMatchObject({ status: 'interrupted', error: { message: UNKNOWN_MESSAGE } });
  },
);

it('saves the finished image once and never sends a key to the result host', async ({
  onTestFinished,
}) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'frameout-imagineart-'));
  onTestFinished(() => fs.rm(directory, { recursive: true, force: true }));
  const url = 'https://asset.imagine.art/processed/photo';
  const fetchImpl = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ data: { id: 'job' } }, { status: 202 }))
    .mockResolvedValueOnce(Response.json({}, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ data: { status: 'completed', images: [{ url }] } }))
    .mockResolvedValueOnce(new Response('bytes', { headers: { 'content-type': 'image/png' } }));
  vi.useFakeTimers();
  const execute = createImageExecutor({ directory, timeoutMs: 1000, fetchImpl });
  const result = execute(task, execution);
  await vi.advanceTimersByTimeAsync(6000);
  expect(await result).toEqual({
    status: 'succeeded',
    result: { file: 'image1.result', mime: 'image/png' },
  });
  expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual([
    baseUrl + '/image/generate',
    baseUrl + '/generations/job/status',
    baseUrl + '/generations/job/status',
    url,
  ]);
  expect(fetchImpl.mock.calls[3][1].headers).toBeUndefined();
  expect(await fs.readFile(path.join(directory, 'image1.result'), 'utf8')).toBe('bytes');
});
