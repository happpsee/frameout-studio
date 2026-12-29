import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { SignIn } from './AccountSection';

const auth = vi.hoisted(() => ({ startOidc: vi.fn(), oidcConfig: vi.fn(), login: vi.fn() }));
vi.mock('./oidc', () => ({ startOidc: auth.startOidc, oidcConfig: auth.oidcConfig }));
vi.mock('./account', async importOriginal => ({
  ...(await importOriginal<typeof import('./account')>()),
  login: auth.login,
}));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it('only offers the company button when required, including keyboard sign-in', async () => {
  auth.oidcConfig.mockResolvedValue({
    enabled: true,
    only: true,
    password_disabled: true,
    name: 'Studio',
  });
  render(<SignIn />);
  const button = await screen.findByRole('button', { name: /Studio/ });
  expect(screen.queryByLabelText('邮箱')).toBeNull();
  expect(screen.queryByLabelText(/密码/)).toBeNull();
  expect(screen.queryByText('注册新账号')).toBeNull();
  button.focus();
  await userEvent.keyboard('{Enter}');
  expect(auth.startOidc).toHaveBeenCalledOnce();
  expect(auth.login).not.toHaveBeenCalled();
});

it('preserves password sign-in on servers that only turn off registration', async () => {
  auth.oidcConfig.mockResolvedValue({ enabled: true, only: true, name: 'Studio' });
  render(<SignIn />);
  const button = await screen.findByRole('button', { name: /Studio/ });
  expect(screen.getByLabelText('邮箱')).toBeTruthy();
  expect(screen.getByLabelText(/密码/)).toBeTruthy();
  expect(screen.queryByText('注册新账号')).toBeNull();
  button.focus();
  await userEvent.keyboard('{Enter}');
  expect(auth.startOidc).toHaveBeenCalledOnce();
});

it('retries unavailable policy discovery without first inviting password entry', async () => {
  auth.oidcConfig.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({
    enabled: true,
    only: true,
    password_disabled: true,
    name: 'Studio',
  });
  render(<SignIn />);
  const retry = await screen.findByRole('button', { name: '重试' });
  expect(screen.queryByLabelText('邮箱')).toBeNull();
  await userEvent.click(retry);
  expect(await screen.findByRole('button', { name: /Studio/ })).toBeTruthy();
  expect(auth.oidcConfig).toHaveBeenCalledTimes(2);
});

it('directs a desktop user to the site when the local app cannot complete company sign-in', async () => {
  auth.oidcConfig.mockResolvedValue({
    enabled: false,
    only: true,
    password_disabled: true,
    web_sign_in_url: 'https://studio.example.test',
  });
  render(<SignIn />);
  expect(await screen.findByText(/studio\.example\.test/)).toBeTruthy();
  expect(screen.queryByLabelText('邮箱')).toBeNull();
  expect(screen.queryByRole('button')).toBeNull();
});
