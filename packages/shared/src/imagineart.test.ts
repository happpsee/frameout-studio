import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createClient } from './ai-client.ts';
import { UNKNOWN_MESSAGE } from './ai-error.ts';
import { isSecretId, OFFICIAL_BASE_URLS } from './providers.ts';

const config = { provider: 'imagineart', key: 'test-only-secret', transport: 'direct' } as const;
const base = OFFICIAL_BASE_URLS.imagineart;
const src = 'https://asset.imagine.art/processed/photo';
const success = (data: object, status = 200) =>
  Response.json({ status: 'success', data }, { status });
const accepted = () => success({ id: 'job-1', status: 'pending' }, 202);
const completed = () => success({ status: 'completed', images: [{ url: src }] });
const prompt = 'A red umbrella';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

it.each(['imagineart-2.0', 'imagineart-1.5', 'imagineart-1.5-pro', 'z-image-turbo'])(
  'submits %s once, retrying only transient GETs and respecting status intervals',
  async model => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(accepted())
      .mockResolvedValueOnce(success({ status: 'pending' }))
      .mockRejectedValueOnce(new Error('network dropped'))
      .mockResolvedValueOnce(Response.json({}, { status: 503 }))
      .mockResolvedValueOnce(success({ status: 'processing' }))
      .mockResolvedValueOnce(completed());
    const client = createClient({ ...config, imageModel: model, imageSize: '3:2' }, { fetchImpl });
    const result = client.generateImage({ prompt });
    await vi.advanceTimersByTimeAsync(2999);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe(base + '/image/generate');
    expect(init.headers.Authorization).toBe('Bearer ' + config.key);
    expect(JSON.parse(init.body)).toEqual({ model, input: { prompt, aspect_ratio: '3:2' } });
    await vi.runAllTimersAsync();
    expect(await result).toEqual({ kind: 'image', provider: 'imagineart', model, src });
    expect(fetchImpl).toHaveBeenCalledTimes(6);
    for (const [url, init] of fetchImpl.mock.calls.slice(1)) {
      expect(url).toBe(base + '/generations/job-1/status');
      expect(init.method).toBe('GET');
      expect(init.headers.Authorization).toBe('Bearer ' + config.key);
    }
  },
);

it('uploads JPEG bytes without credentials and keeps reference order in the relayed edit', async () => {
  const upload = 'https://upload.imagine.art/signed?token=public-fixture';
  const fetchImpl = vi
    .fn()
    .mockResolvedValueOnce(success({ id: 'asset-1', upload_url: upload }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(Response.json({}, { status: 500 }))
    .mockResolvedValueOnce(success({ status: 'finished' }))
    .mockResolvedValueOnce(accepted())
    .mockResolvedValueOnce(completed());
  const client = createClient({ ...config, transport: 'proxy' }, { fetchImpl });
  const refs = [
    'https://example.org/a.jpg',
    'data:image/jpeg;base64,YWJj',
    'https://example.org/b.jpg',
  ];
  const result = client.generateImage({ prompt, references: refs });
  await vi.runAllTimersAsync();
  expect(await result).toMatchObject({ src, model: 'imagineart-2.0' });
  const calls = fetchImpl.mock.calls;
  const [url, put] = calls[1];
  expect(url).toBe(upload);
  expect(put).toMatchObject({ method: 'PUT', credentials: 'omit', redirect: 'error' });
  expect(put.headers).toEqual({ 'Content-Type': 'image/jpeg' });
  expect(put.body).toEqual(new Uint8Array([97, 98, 99]));
  const envelopes = calls
    .filter((_, i) => i !== 1)
    .map(([path, init]) => {
      expect(path).toBe('/api/ai');
      const envelope = JSON.parse(init.body);
      expect(envelope).toMatchObject({ provider: 'imagineart', apiKey: config.key, baseUrl: base });
      return envelope;
    });
  expect(envelopes.map(e => e.path)).toEqual([
    '/assets/files/uploads',
    '/assets/files/asset-1/status',
    '/assets/files/asset-1/status',
    '/image/generate',
    '/generations/job-1/status',
  ]);
  expect(envelopes[0].body).toEqual({ content_type: 'image/jpeg', content_length: 3 });
  expect(envelopes[3].body).toEqual({
    model: 'imagineart-2.0-edit',
    input: {
      prompt,
      aspect_ratio: '16:9',
      image_urls: [refs[0], 'https://asset.imagine.art/processed/asset-1', refs[2]],
    },
  });
});

it('rejects unsupported settings and malformed references before uploading or generating', async () => {
  expect(isSecretId('imagineart')).toBe(true);
  const fetchImpl = vi.fn();
  const client = createClient(config, { fetchImpl });
  for (const options of [
    { prompt: 'a'.repeat(2001) },
    { prompt, references: Array(4).fill(src) },
    { prompt, references: ['data:image/jpeg;base64,YWJj', 'data:image/jpeg;base64,a'] },
    { prompt, references: ['https://127.0.0.1/ref'] },
  ])
    await expect(client.generateImage(options)).rejects.toMatchObject({
      code: expect.stringMatching(/^CONFIG_/),
    });
  for (const extra of [
    { imageModel: 'z-image-turbo' },
    { imageSize: 'bad' },
    { imageModel: 'invalid' },
  ]) {
    const other = createClient({ ...config, ...extra }, { fetchImpl });
    await expect(other.generateImage({ prompt, references: [src] })).rejects.toThrow();
  }
  expect(() => createClient({ ...config, baseUrl: 'https://example.com/v1' })).toThrow();
  expect(() => createClient({ ...config, key: 'frameout-account:account' })).toThrow();
  await expect(client.testConnection()).rejects.toMatchObject({ code: 'TEST_UNAVAILABLE' });
  expect(fetchImpl).not.toHaveBeenCalled();
});

it('blocks uploads to untrusted hosts before sending image bytes or generating', async () => {
  const fetchImpl = vi
    .fn()
    .mockResolvedValueOnce(
      success({ id: 'a', upload_url: 'https://upload.imagine.art.example.org/upload' }),
    );
  const client = createClient(config, { fetchImpl });
  await expect(
    client.generateImage({ prompt, references: ['data:image/jpeg;base64,YWJj'] }),
  ).rejects.toMatchObject({ code: 'UPLOAD_FAILED' });
  expect(fetchImpl).toHaveBeenCalledTimes(1);
});

it('stops waiting immediately when aborted without submitting again', async () => {
  const controller = new AbortController();
  const fetchImpl = vi.fn().mockResolvedValueOnce(accepted());
  const client = createClient(config, { fetchImpl });
  const result = client.generateImage({ prompt, signal: controller.signal });
  await vi.advanceTimersByTimeAsync(1);
  controller.abort();
  await expect(result).rejects.toMatchObject({ name: 'AbortError' });
  expect(vi.getTimerCount()).toBe(0);
  expect(fetchImpl).toHaveBeenCalledTimes(1);
});

it('warns about possible charges for ambiguous submissions and incomplete status checks', async () => {
  for (const replies of [
    [success({ id: '../escape' }, 202)],
    [Response.json({}, { status: 503 })],
    [accepted(), success({ status: 'completed', images: [{ url: 'https://localhost/file' }] })],
    [accepted(), Response.json({}, { status: 404 })],
    [accepted(), ...Array.from({ length: 3 }, () => Response.json({}, { status: 429 }))],
  ]) {
    const fetchImpl = vi.fn();
    for (const reply of replies) fetchImpl.mockResolvedValueOnce(reply);
    const result = createClient(config, { fetchImpl }).generateImage({ prompt });
    const check = expect(result).rejects.toThrow(UNKNOWN_MESSAGE);
    await vi.runAllTimersAsync();
    await check;
    expect(fetchImpl).toHaveBeenCalledTimes(replies.length);
    expect(fetchImpl.mock.calls.filter(([, init]) => init.method === 'POST')).toHaveLength(1);
  }
});

it('treats a terminal failure as definite and does not retain provider details', async () => {
  const fetchImpl = vi
    .fn()
    .mockResolvedValueOnce(accepted())
    .mockResolvedValueOnce(success({ status: 'failed', message: config.key }));
  const failed = createClient(config, { fetchImpl }).generateImage({ prompt });
  const check = expect(failed).rejects.toMatchObject({
    code: 'GENERATION_FAILED',
    message: expect.not.stringContaining(config.key),
  });
  await vi.runAllTimersAsync();
  await check;
  expect(fetchImpl).toHaveBeenCalledTimes(2);
});
