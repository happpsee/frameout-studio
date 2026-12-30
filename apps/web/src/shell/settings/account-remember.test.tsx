import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import AccountSection from './AccountSection';
import { accountSnapshot, login, logout, refreshAccount, resetAccountForTests } from './account';
import { loadRememberedKeys, rememberedKey } from './secrets';

const user = { email: 'artist@example.test', balance_fen: 200 };
const failure = new Error('private storage error');

async function desktop(write: () => Promise<void>) {
  vi.stubGlobal('frameoutDesktop', {
    platform: 'darwin',
    secrets: { available: async () => true, read: async () => ({}), write },
  });
  vi.stubGlobal('fetch', async (url: string) => {
    switch (url) {
      case '/api/account/oidc/config':
        return Response.json({ enabled: false, only: false });
      case '/api/account/login':
      case '/api/account/register':
        return Response.json({ account: user, token: 'fixture-session' });
      case '/api/account/logout':
        return new Response(null, { status: 204 });
      case '/api/account/me':
        return Response.json(user);
      case '/api/account/payment-channels':
        return Response.json({ channels: [] });
      case '/api/account/shares':
        return Response.json({ enabled: false, shares: [] });
      default:
        throw new Error('Unexpected request');
    }
  });
  await loadRememberedKeys();
}

afterEach(async () => {
  cleanup();
  resetAccountForTests();
  vi.unstubAllGlobals();
  await loadRememberedKeys();
});

it.each(['登录', '注册新账号'])(
  'keeps the session if remembering it fails after %s',
  async action => {
    const write = vi.fn<() => Promise<void>>().mockRejectedValue(failure);
    await desktop(write);
    render(<AccountSection />);
    fireEvent.change(await screen.findByLabelText('邮箱'), { target: { value: user.email } });
    fireEvent.change(screen.getByLabelText(/密码/), { target: { value: 'test-only' } });
    fireEvent.click(screen.getByRole('button', { name: action }));
    const warning = await screen.findByRole('alert');
    expect(warning.textContent).toContain('未能在本机保存登录状态');
    expect(document.body.textContent).not.toContain(failure.message);
    expect(screen.getByText(user.email)).toBeTruthy();
    expect(accountSnapshot().signedIn).toBe(true);
    expect(write).toHaveBeenCalledOnce();
    expect(rememberedKey('frameout-account')).toBe('');
    await act(refreshAccount);
    expect(screen.getByRole('alert')).toBe(warning);
    await act(logout);
    await screen.findByLabelText('邮箱');
    expect(screen.queryByRole('alert')).toBeNull();
    await act(() => login(user.email, 'test-only', false));
    expect(screen.queryByRole('alert')).toBeNull();
  },
);

it('ignores a late storage failure even if a new session has the same user and token', async () => {
  let fail!: () => void;
  const pending = new Promise<void>((_, reject) => (fail = () => reject(failure)));
  const write = vi.fn(() => pending);
  await desktop(write);
  const first = login(user.email, 'test-only', true);
  await waitFor(() => expect(write).toHaveBeenCalledOnce());
  await login(user.email, 'test-only', false);
  fail();
  await first;
  expect(accountSnapshot().view?.email).toBe(user.email);
  expect(accountSnapshot().rememberFailed).toBe(false);
});
