import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { JoinInvitation } from '../../core/team/JoinInvitation';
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

it('allows existing members to sign in on a closed site without an identity provider', async () => {
  auth.oidcConfig.mockResolvedValue({
    enabled: false,
    only: true,
    password_disabled: false,
    name: '',
  });
  auth.login.mockResolvedValue(undefined);
  render(<SignIn />);
  const button = await screen.findByRole('button', { name: '登录' });
  expect(screen.getAllByRole('button')).toHaveLength(1);
  await userEvent.type(screen.getByLabelText('邮箱'), 'member@example.test');
  await userEvent.type(screen.getByLabelText(/密码/), 'test-pass');
  await userEvent.click(button);
  expect(auth.login).toHaveBeenCalledWith('member@example.test', 'test-pass', true);
});

it.each([
  { only: false, enabled: false, message: /请先注册/ },
  { only: true, enabled: false, message: /还没有账号且注册入口未开放时，请联系管理员。/ },
  { only: true, enabled: true, message: /企业账号登录/ },
])(
  'shows the applicable invitation instructions using the same policy for $message',
  async ({ only, enabled, message }) => {
    auth.oidcConfig.mockResolvedValue({ enabled, only, name: '' });
    render(<JoinInvitation token={'x'.repeat(43)} />);
    await screen.findByLabelText('邮箱');
    expect(screen.getByText(message, { selector: 'p' })).toBeTruthy();
    expect(auth.oidcConfig).toHaveBeenCalledOnce();
    expect(Boolean(screen.queryByText('注册新账号'))).toBe(!only);
    if (only) expect(screen.queryByText(/请先注册/)).toBeNull();
  },
);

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

it('retains enterprise sign-in without promising new invited users an account when both routes are closed', async () => {
  auth.oidcConfig.mockResolvedValue({
    enabled: true,
    only: true,
    password_disabled: true,
    provisioning_disabled: true,
    name: 'Studio',
  });
  render(<JoinInvitation token={'x'.repeat(43)} />);
  expect(await screen.findByRole('button', { name: /Studio/ })).toBeTruthy();
  expect(screen.getByText(/联系管理员/, { selector: 'p' })).toBeTruthy();
  expect(screen.queryByText(/首次使用帧外/)).toBeNull();
  expect(screen.queryByText('注册新账号')).toBeNull();
});

it('preserves registration and enterprise sign-in when only OIDC provisioning is paused', async () => {
  auth.oidcConfig.mockResolvedValue({
    enabled: true,
    only: false,
    provisioning_disabled: true,
    name: 'Studio',
  });
  render(<JoinInvitation token={'x'.repeat(43)} />);
  expect(await screen.findByRole('button', { name: /Studio/ })).toBeTruthy();
  expect(screen.getByText(/请先注册/, { selector: 'p' })).toBeTruthy();
  expect(screen.getByText('注册新账号')).toBeTruthy();
});
