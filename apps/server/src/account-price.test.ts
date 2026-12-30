import { expect, it, vi } from 'vitest';
import { OFFICIAL_BASE_URLS, WAN_SUBMIT_PATH } from '@frameout/shared';
import { accountRelay, priceFen } from './account.ts';
import { createSettings } from './config.ts';
import { validateTarget } from './relay.ts';

const wan = {
  provider: 'dashscope',
  apiKey: 'fixture',
  baseUrl: OFFICIAL_BASE_URLS.dashscope,
  method: 'POST',
  path: WAN_SUBMIT_PATH,
};
const video = {
  ...wan,
  body: { model: 'wan2.6-i2v-flash', parameters: { resolution: '720P', duration: 5 } },
};

it('charges whole fen for listed videos without floating point carry and keeps polls free', () => {
  expect(priceFen(validateTarget(video), 'dashscope', 1.12)).toBe(168);
  const four = {
    ...wan,
    body: { model: 'wan2.6-i2v', parameters: { resolution: '1080P', duration: 4 } },
  };
  expect(priceFen(validateTarget(four), 'dashscope', 1.1)).toBe(440);
  const query = validateTarget({ ...wan, method: 'GET', path: '/tasks/video-id' });
  expect(priceFen(query, 'dashscope', 1.12)).toBe(0);
});

it('charges images and director calls after marking up each single request', () => {
  const ark = { ...wan, provider: 'ark', baseUrl: OFFICIAL_BASE_URLS.ark };
  const image = validateTarget({
    ...ark,
    path: '/images/generations',
    body: { model: 'doubao-seedream-5-0-pro-260628', size: '2K', image: ['a', 'b'] },
  });
  expect(priceFen(image, 'ark', 1.2)).toBe(75);
  const director = validateTarget({ ...ark, path: '/chat/completions', body: {} });
  expect(priceFen(director, 'ark', 1)).toBe(1);
  expect(priceFen(director, 'ark', 1.01)).toBe(2);
});

it('rejects unsafe prices before a hold, query or generation can start', async () => {
  const fetch = vi.fn();
  const settings = createSettings({
    accountApi: { url: 'http://api.internal', token: 'internal' },
    platformKeys: { dashscope: 'fixture' },
    markup: Number.MAX_VALUE,
  });
  const result = await accountRelay(video, 'Bearer user', settings, fetch);
  expect(result.status).toBe(400);
  expect(JSON.parse(result.body).error.code).toBe('NO_PRICE');
  expect(fetch).not.toHaveBeenCalled();
});

it('requests the corrected video amount only once and stops at a refused hold', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({}, { status: 402 }));
  const settings = createSettings({
    accountApi: { url: 'http://api.internal', token: 'internal' },
    platformKeys: { dashscope: 'fixture' },
    markup: 1.12,
  });
  const result = await accountRelay(video, 'Bearer user', settings, fetch);
  expect(result.status).toBe(402);
  expect(fetch).toHaveBeenCalledOnce();
  expect(fetch.mock.calls[0][0]).toBe('http://api.internal/holds');
  expect(JSON.parse(fetch.mock.calls[0][1].body).amount_fen).toBe(168);
});
