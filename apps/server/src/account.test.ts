import { expect, it, vi } from 'vitest';
import { OFFICIAL_BASE_URLS, RELAY_PATH } from '@frameout/shared';
import { accountRelay } from './account.ts';
import { createSettings } from './config.ts';

const ark = OFFICIAL_BASE_URLS.ark;
const image = {
  account: true,
  provider: 'ark',
  baseUrl: 'https://evil.example',
  path: '/images/generations',
  method: 'POST',
  body: {
    model: 'doubao-seedream-5-0-pro-260628',
    size: '2K',
    prompt: '雨夜码头',
    image: ['a', 'b'],
  },
};
const cloud = createSettings({
  accountApi: { url: 'http://api.internal', token: 'internal' },
  platformKeys: { ark: 'platform-ark-key' },
  markup: 1.2,
});

/** The account backend and Ark, answering as the test says. */
function world(arkStatus: number, holdStatus = 201) {
  return vi.fn(async (url: string, init: RequestInit) => {
    if (url === 'http://api.internal/holds')
      return Response.json(
        holdStatus === 201
          ? { hold_id: 7, balance_fen: 9 }
          : { error: { code: 'LOW_BALANCE', message: '余额不足' } },
        { status: holdStatus },
      );
    if (url.startsWith('http://api.internal/holds/7/')) return Response.json({ balance_fen: 1 });
    if (url === ark + '/images/generations')
      return Response.json(
        arkStatus < 400 ? { data: [{ b64_json: 'aA==' }] } : { error: { message: 'busy' } },
        { status: arkStatus },
      );
    throw new Error(`unexpected ${url} ${String(init.method)}`);
  });
}

it('holds a call’s price with the markup, calls Ark with FRAMEOUT’s key, and settles it', async () => {
  const fetch = world(200);
  const result = await accountRelay(image, 'Bearer user-token', cloud, fetch);
  expect(result.status).toBe(200);
  const calls = fetch.mock.calls.map(([url]) => url);
  // 0.6 for a 2K image + 0.02 for the second reference, × 1.2 → 75 fen (rounded up).
  expect(JSON.parse(String(fetch.mock.calls[0][1].body))).toEqual({
    amount_fen: 75,
    detail: '生成图片',
  });
  expect((fetch.mock.calls[0][1].headers as Record<string, string>).authorization).toBe(
    'Bearer user-token',
  );
  // The page's base URL is ignored: the call goes to Ark's official address with FRAMEOUT's key.
  expect(calls).toEqual([
    'http://api.internal/holds',
    ark + '/images/generations',
    'http://api.internal/holds/7/settle',
  ]);
  expect((fetch.mock.calls[1][1].headers as Record<string, string>).authorization).toBe(
    'Bearer platform-ark-key',
  );
});

it('gives the hold back when the call fails, and never calls Ark without money', async () => {
  const failed = world(503);
  expect((await accountRelay(image, 'Bearer t', cloud, failed)).status).toBe(503);
  expect(failed.mock.calls.at(-1)?.[0]).toBe('http://api.internal/holds/7/void');
  // Ark refusing FRAMEOUT's own key is not the user's key problem.
  const refusedKey = await accountRelay(image, 'Bearer t', cloud, world(401));
  expect(JSON.parse(refusedKey.body).error.code).toBe('PLATFORM_KEY_REFUSED');

  const poor = world(200, 402);
  const refused = await accountRelay(image, 'Bearer t', cloud, poor);
  expect(refused.status).toBe(402);
  expect(poor.mock.calls.map(([url]) => url)).toEqual(['http://api.internal/holds']);
  expect((await accountRelay(image, undefined, cloud, poor)).status).toBe(401);
});

it('on the user’s computer, forwards the call to the FRAMEOUT cloud with the sign-in', async () => {
  const fetch = vi.fn(async () => Response.json({ data: [] }));
  const local = createSettings({ cloudUrl: 'https://cloud.frameout.example' });
  await accountRelay(image, 'Bearer t', local, fetch);
  const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
  expect(url).toBe('https://cloud.frameout.example' + RELAY_PATH);
  expect((init.headers as Record<string, string>).authorization).toBe('Bearer t');
  expect((await accountRelay(image, 'Bearer t', createSettings(), fetch)).status).toBe(503);
});

it('stops a stale or malformed account rate before reserving personal or team funds', async () => {
  const team = { team_id: 't', project_id: 'p', project_title: 'Episode', user_id: 7 };
  for (const teamBilling of [undefined, team]) {
    for (const quotedMarkup of [1, 1.3, '1.2', null]) {
      const backend = world(200);
      const result = await accountRelay(
        { ...image, quotedMarkup, teamBilling },
        'Bearer t',
        cloud,
        backend,
      );
      expect(result.status).toBe(409);
      expect(JSON.parse(result.body).error.code).toBe('MODEL_PRICE_CHANGED');
      expect(backend).not.toHaveBeenCalled();
    }
  }
  const current = await accountRelay(
    { ...image, quotedMarkup: 1.2 },
    'Bearer t',
    cloud,
    world(200),
  );
  expect(current.status).toBe(200);
});
