import { afterEach, expect, it, vi } from 'vitest';
import {
  accountSnapshot,
  loadAccount,
  login,
  logout,
  refreshAccount,
  resetAccountForTests,
} from './account';

afterEach(() => {
  resetAccountForTests();
  vi.unstubAllGlobals();
});

function signed(email: string) {
  return Response.json({ account: { email, balance_fen: 500 }, token: 'fixture-' + email });
}

it.each(['refresh', 'logout-ok', 'logout-expired'])(
  'keeps the new account when the previous %s response arrives later',
  async operation => {
    let respond!: (response: Response) => void;
    const late = new Promise<Response>(done => {
      respond = done;
    });
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(signed('first@example.test'))
      .mockReturnValueOnce(late)
      .mockResolvedValueOnce(signed('second@example.test'));
    vi.stubGlobal('fetch', fetch);
    await login('first@example.test', 'test-only', false);
    const old = operation === 'refresh' ? refreshAccount() : logout();
    await login('second@example.test', 'test-only', false);
    respond(new Response(null, { status: operation === 'logout-ok' ? 204 : 401 }));
    await old;
    expect(accountSnapshot().view?.email).toBe('second@example.test');
    expect(accountSnapshot().signedIn).toBe(true);

    fetch.mockResolvedValueOnce(new Response(null, { status: 401 }));
    await refreshAccount();
    expect(fetch.mock.lastCall?.[1].headers.Authorization).toBe(
      'Bearer fixture-second@example.test',
    );
    expect(accountSnapshot().signedIn).toBe(false);
  },
);

it('an unauthenticated request cannot sign out a later login', async () => {
  let respond!: (response: Response) => void;
  const late = new Promise<Response>(done => {
    respond = done;
  });
  vi.stubGlobal(
    'fetch',
    vi.fn().mockReturnValueOnce(late).mockResolvedValueOnce(signed('new@example.test')),
  );
  const first = login('wrong@example.test', 'incorrect', false);
  await login('new@example.test', 'test-only', false);
  respond(new Response(null, { status: 401 }));
  await expect(first).rejects.toThrow();
  expect(accountSnapshot().view?.email).toBe('new@example.test');
});

it.each([
  ['provisioning', /暂停.*自动创建/],
  ['unknown', /登录没有成功/],
])(
  'recognizes only a fixed provisioning reason and removes the callback flags for %s',
  (reason, message) => {
    const request = vi.fn();
    vi.stubGlobal('fetch', request);
    const previous = location.href;
    try {
      history.replaceState(
        null,
        '',
        '?signin=oidc-failed&oidc_reason=' + reason + '&keep=ok#/projects',
      );
      loadAccount();
      expect(accountSnapshot().problem).toMatch(message);
      expect(accountSnapshot().signedIn).toBe(false);
      expect(location.search + location.hash).toBe('?keep=ok#/projects');
      expect(request).not.toHaveBeenCalled();
    } finally {
      history.replaceState(null, '', previous);
    }
  },
);
