import { afterEach, expect, it, vi } from 'vitest';
import { ACCOUNT_KEY_PREFIX } from '@frameout/shared';
import { defaults } from './preferences';
import { accountSnapshot, login, resetAccountForTests, setSource, sourced } from './account';

afterEach(() => {
  resetAccountForTests();
  vi.unstubAllGlobals();
});

it('pays each capability as chosen: the user’s key, or the 帧外账号 on Ark', async () => {
  const own = { ...defaults('openai'), key: 'sk-own' };
  setSource('director', 'account');
  // Images stay on the user's own settings, untouched.
  expect(sourced(own, 'image')).toBe(own);
  // Signed out, the account counts as "not connected", like a missing key.
  expect(sourced(own, 'director').key).toBe('');

  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      Response.json({ account: { email: 'a@b.co', balance_fen: 500 }, token: 'tok' }),
    ),
  );
  await login('a@b.co', '12345678', false);
  expect(accountSnapshot().view).toEqual({ email: 'a@b.co', balanceFen: 500 });
  const paid = sourced(own, 'director');
  expect(paid).toMatchObject({
    provider: 'ark',
    transport: 'proxy',
    key: ACCOUNT_KEY_PREFIX + 'tok',
  });
  expect(paid.imageModel).not.toBe(own.imageModel);
});
