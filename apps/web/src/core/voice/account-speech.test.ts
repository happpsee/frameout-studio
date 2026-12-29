import { afterEach, expect, it, vi } from 'vitest';
import {
  accountSnapshot,
  login,
  resetAccountForTests,
  setSource,
} from '../../shell/settings/account';
import { saveVoiceKey, speak } from './voices';

afterEach(async () => {
  resetAccountForTests();
  await saveVoiceKey('', false);
  vi.unstubAllGlobals();
});

it('keeps personal and paid speech credentials separate and refreshes the balance', async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({ account: { email: 'test@example.org', balance_fen: 100 }, token: 'session' }),
    )
    .mockResolvedValueOnce(new Response('mp3'))
    .mockResolvedValueOnce(Response.json({ email: 'test@example.org', balance_fen: 98 }))
    .mockResolvedValueOnce(new Response('mp3'));
  vi.stubGlobal('fetch', fetch);
  const voice = 'multi_female_tuanzi_v3_uranus_bigtts';
  await login('test@example.org', 'local-test', false);
  await saveVoiceKey('personal', false);
  setSource('voice', 'account');
  await speak('南'.repeat(28), voice, undefined, 1.2);
  const paid = fetch.mock.calls[1][1];
  expect(paid.headers.Authorization).toBe('Bearer session');
  expect(JSON.stringify(paid)).not.toContain('personal');
  expect(JSON.parse(paid.body)).toMatchObject({ account: true, quoted: 2 });
  await vi.waitFor(() => expect(accountSnapshot().view?.balanceFen).toBe(98));
  setSource('voice', 'own');
  await speak('hello', voice);
  expect(fetch.mock.calls[3][1].headers).toHaveProperty('X-Frameout-Voice-Key', 'personal');
  expect(fetch.mock.calls[3][1].headers).not.toHaveProperty('Authorization');
  expect(fetch).toHaveBeenCalledTimes(4);
});
