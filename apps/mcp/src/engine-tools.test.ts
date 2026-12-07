import { afterEach, expect, it, vi } from 'vitest';
import { engineApiFromEnv, engineCall } from './engine-tools.ts';

afterEach(() => vi.unstubAllGlobals());

it('calls the engine API with the token, and turns its errors into messages', async () => {
  expect(engineApiFromEnv({})).toBeNull();
  const api = engineApiFromEnv({
    FRAMEOUT_API_URL: 'https://frameout.corp/',
    FRAMEOUT_API_TOKEN: 't',
  })!;
  const fetch = vi.fn(async () =>
    Response.json(
      { error: { code: 'PROVIDER_OFF', message: '没有配置 kling 的 Key' } },
      { status: 400 },
    ),
  );
  vi.stubGlobal('fetch', fetch);
  await expect(engineCall(api, '/videos', { method: 'POST' })).rejects.toThrow(
    '没有配置 kling 的 Key',
  );
  expect(fetch).toHaveBeenCalledWith(
    'https://frameout.corp/api/v1/videos',
    expect.objectContaining({ headers: { authorization: 'Bearer t' } }),
  );
});
