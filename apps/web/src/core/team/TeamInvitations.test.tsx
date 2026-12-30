import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { login, resetAccountForTests } from '../../shell/settings/account';
import { loadTeams, teamDetail } from './teams';
import TeamsPage from './TeamsPage';

const email = 'guest@example.test';
const iso = (offset: number) => new Date(Date.now() + offset * 1000).toISOString();
const owner = { id: 'rain', name: '雨夜', role: 'owner', can_publish: true };
const team = {
  ...owner,
  members: [{ user_id: 1, email: 'owner@example.test', role: 'owner', can_publish: true }],
  mail_invites: true,
  invite_days: 2,
  member_limit: 3,
  reserved: 1,
};
const pending = () => ({
  id: 7,
  email,
  expires_at: iso(90_000),
  resend_at: iso(-30),
  expired: false,
});
const failed = (code: string) =>
  Response.json({ error: { code, message: 'delivery failed' } }, { status: 502 });
const signIn = (user: string) => login(user + '@example.test', 'testing', false);
const submit = (value: string) => {
  const input = screen.getByLabelText('邀请成员的邮箱') as HTMLInputElement;
  fireEvent.change(input, { target: { value } });
  fireEvent.submit(input.form!);
};
const button = (name: string | RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement;

async function show(detail: () => Response | Promise<Response>, change = vi.fn()) {
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (url.endsWith('/login')) {
      const { email: account } = JSON.parse(String(init.body));
      return Response.json({
        token: 'mock-' + account,
        account: { email: account, balance_fen: 0 },
      });
    }
    if (url.endsWith('/teams')) return Response.json({ teams: [owner] });
    if (url.endsWith('/notices')) return Response.json({ items: [], unread: 0 });
    if (url.endsWith('/wallet'))
      return Response.json({ balance_fen: 0, members: [], projects: [], entries: [] });
    if (url.endsWith('/teams/rain')) return detail();
    return change(url, init);
  });
  await signIn('owner');
  await loadTeams();
  render(<TeamsPage />);
  await screen.findByText('创建者');
}

afterEach(() => {
  cleanup();
  resetAccountForTests();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('hides even legacy pending addresses from non-owners at the data and display layers', async () => {
  await show(() =>
    Response.json({ ...team, role: 'member', reserved: null, invites: [{ id: 7, email }] }),
  );
  expect(screen.queryByText(email)).toBeNull();
  expect(screen.queryByLabelText('邀请成员的邮箱')).toBeNull();
  expect((await teamDetail('rain')).invites).toEqual([]);
});

it('shows the current policy and requires an explicit replacement for a normalized duplicate email', async () => {
  const invite = pending();
  const response = () => Response.json({ ...team, invites: [invite] });
  const write = vi.fn(response);
  await show(response, write);
  expect(screen.getByText(/2 天/)).toBeTruthy();
  expect(screen.getByText(/已用 2.*3/)).toBeTruthy();
  submit(' GUEST@example.test ');
  expect(await screen.findByText(/旧链接.*失效/)).toBeTruthy();
  expect(write).not.toHaveBeenCalled();
  fireEvent.click(button('返回'));
  expect(write).not.toHaveBeenCalled();
  fireEvent.click(button('重发邀请 ' + email));
  fireEvent.click(button('确认重发'));
  await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
  expect(write).toHaveBeenCalledWith(
    '/api/account/teams/rain/invites',
    expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ email }),
    }),
  );
});

it('checks a stale form against the server before submitting a replacement', async () => {
  const invite = pending();
  const write = vi.fn();
  let exists = false;
  await show(() => Response.json({ ...team, invites: exists ? [invite] : [] }), write);
  exists = true;
  submit(email);
  expect(await screen.findByText(/旧链接.*失效/)).toBeTruthy();
  expect(write).not.toHaveBeenCalled();
});

it('keeps a valid reservation usable at capacity while expired invitations need a free slot', async () => {
  const active = pending();
  const old = { ...active, id: 8, email: 'old@example.test', expires_at: iso(-2), expired: true };
  const write = vi.fn(() =>
    Response.json({ ...team, member_limit: 2, reserved: 0, invites: [old] }),
  );
  await show(() => Response.json({ ...team, member_limit: 2, invites: [active, old] }), write);
  expect(screen.getByText(/名额已满.*取消.*移除/)).toBeTruthy();
  expect(screen.getByText(/已过期/)).toBeTruthy();
  expect(button('重发邀请 ' + old.email).disabled).toBe(true);
  expect(button('重发邀请 ' + active.email).disabled).toBe(false);
  submit('new@example.test');
  expect(write).not.toHaveBeenCalled();
  fireEvent.click(button('取消邀请 ' + email));
  expect(await screen.findByText(/已用 1.*2/)).toBeTruthy();
  expect(write).toHaveBeenCalledWith(
    '/api/account/teams/rain/invites/7',
    expect.objectContaining({ method: 'DELETE' }),
  );
  expect(button('重发邀请 ' + old.email).disabled).toBe(false);
});

it('respects the cooldown in both the row and the form, then enables confirmation', async () => {
  const invite = { ...pending(), resend_at: iso(30) };
  const write = vi.fn();
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  await show(() => Response.json({ ...team, invites: [invite] }), write);
  expect(button('重发邀请 ' + email).disabled).toBe(true);
  submit(email);
  expect(screen.queryByRole('button', { name: '确认重发' })).toBeNull();
  act(() => vi.advanceTimersByTime(31_000));
  expect(button('重发邀请 ' + email).disabled).toBe(false);
  expect(write).not.toHaveBeenCalled();
});

it('distinguishes local signup and prior mail links while SMTP is off, and only allows cancellation', async () => {
  const invite = pending();
  const local = {
    id: 8,
    email: 'local@example.test',
    expires_at: null,
    resend_at: null,
    expired: false,
  };
  const write = vi.fn();
  await show(
    () => Response.json({ ...team, mail_invites: false, invites: [invite, local] }),
    write,
  );
  expect(screen.getByText(/等待注册/)).toBeTruthy();
  expect(screen.getByText(/等待确认/)).toBeTruthy();
  expect(screen.getByText(/邮件.*停用/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: /重发/ })).toBeNull();
  expect(button('取消邀请 ' + email).disabled).toBe(false);
  submit(email);
  expect(write).not.toHaveBeenCalled();
});

it('keeps legacy invitations manageable without inventing an expiry timestamp or reservation count', async () => {
  const legacy = {
    ...owner,
    members: team.members,
    mail_invites: true,
    invites: [{ id: 7, email }],
  };
  const write = vi.fn();
  await show(() => Response.json(legacy), write);
  expect(screen.getByText(/7 天/)).toBeTruthy();
  expect(screen.queryByText(/已用|Invalid Date/)).toBeNull();
  fireEvent.click(button('重发邀请 ' + email));
  expect(button('确认重发')).toBeTruthy();
  expect(write).not.toHaveBeenCalled();
});

it('refreshes a committed invitation after SMTP failure, preserving the alert without retrying', async () => {
  const write = vi.fn(() => failed('INVITE_MAIL_FAILED'));
  const invite = { ...pending(), resend_at: iso(60) };
  await show(
    () => Response.json({ ...team, invites: write.mock.calls.length ? [invite] : [] }),
    write,
  );
  submit(email);
  expect(await screen.findByText(email)).toBeTruthy();
  expect(screen.getByRole('alert').textContent).toContain('邮件发送失败');
  expect(button('重发邀请 ' + email).disabled).toBe(true);
  expect(write).toHaveBeenCalledTimes(1);
});

it('does not issue a follow-up read on the next account when delivery fails late', async () => {
  let resolve!: (value: Response) => void;
  const write = vi.fn(() => new Promise<Response>(done => (resolve = done)));
  const read = vi.fn(() => Response.json({ ...team, invites: [] }));
  await show(read, write);
  submit(email);
  await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
  await act(() => signIn('second'));
  await screen.findByText('创建者');
  const count = read.mock.calls.length;
  await act(async () => resolve(failed('INVITE_MAIL_FAILED')));
  expect(read).toHaveBeenCalledTimes(count);
  expect(screen.queryByRole('alert')).toBeNull();
});

it('does not send an invitation after switching accounts during a preflight read', async () => {
  let resolve!: (value: Response) => void;
  const write = vi.fn();
  const reply = () => Response.json({ ...team, invites: [] });
  const read = vi
    .fn()
    .mockImplementationOnce(reply)
    .mockImplementationOnce(() => new Promise<Response>(done => (resolve = done)))
    .mockImplementation(reply);
  await show(read, write);
  submit(email);
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  await act(() => signIn('second'));
  await screen.findByText('创建者');
  await act(async () => resolve(reply()));
  expect(write).not.toHaveBeenCalled();
});

it('can retry a local signup using its reserved seat when there is still room for a member', async () => {
  const local = { id: 9, email, expires_at: null, resend_at: null, expired: false };
  const before = { ...team, member_limit: 2, mail_invites: false, invites: [local] };
  const write = vi.fn(() => Response.json({ ...before, invites: [], reserved: 0 }));
  await show(() => Response.json(before), write);
  submit('GUEST@example.test');
  await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
  expect(screen.queryByText(/旧链接/)).toBeNull();
  expect(write).toHaveBeenCalledWith(
    '/api/account/teams/rain/invites',
    expect.objectContaining({ method: 'POST', body: JSON.stringify({ email }) }),
  );
});

it('blocks even a previously reserved email when existing members alone fill the limit', async () => {
  const invite = pending();
  const write = vi.fn();
  await show(() => Response.json({ ...team, member_limit: 1, invites: [invite] }), write);
  expect(button('重发邀请 ' + email).disabled).toBe(true);
  submit(email);
  expect(button('邀请').disabled).toBe(true);
  expect(write).not.toHaveBeenCalled();
});

it('requires a fresh choice when email invitations are enabled between viewing and submitting', async () => {
  const write = vi.fn();
  let mailed = false;
  await show(() => Response.json({ ...team, mail_invites: mailed, invites: [] }), write);
  mailed = true;
  submit(email);
  expect(await screen.findByText(/邀请已变更/)).toBeTruthy();
  expect(write).not.toHaveBeenCalled();
});

it('does not cancel a different invitation after an id is reused on the server', async () => {
  const invite = pending();
  const write = vi.fn();
  await show(() => Response.json({ ...team, invites: [invite] }), write);
  invite.email = 'different@example.test';
  fireEvent.click(button('取消邀请 ' + email));
  expect(await screen.findByText('different@example.test')).toBeTruthy();
  expect(write).not.toHaveBeenCalled();
});

it('does not schedule overflowing timers or lock the form if the local clock is a month behind', async () => {
  const invite = { ...pending(), expires_at: iso(31 * 86400), resend_at: iso(30 * 86400) };
  const timers = vi.spyOn(window, 'setTimeout');
  await show(() => Response.json({ ...team, invites: [invite] }));
  expect(timers.mock.calls.some(([, ms]) => (ms ?? 0) > 2_147_483_647)).toBe(false);
  expect(button('重发邀请 ' + email).disabled).toBe(false);
});

it('rechecks the reserved count at expiry and allows a new address without reopening the team', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const invite = { ...pending(), expires_at: iso(0.1) };
  let expired = false;
  await show(() =>
    Response.json({
      ...team,
      member_limit: 2,
      reserved: expired ? 0 : 1,
      invites: [{ ...invite, expired }],
    }),
  );
  const input = screen.getByLabelText('邀请成员的邮箱');
  fireEvent.change(input, { target: { value: 'new@example.test' } });
  expect(button('邀请').disabled).toBe(true);
  expired = true;
  vi.setSystemTime(Date.now() + 500);
  await screen.findByText('已过期');
  expect(button('邀请').disabled).toBe(false);
});

it('guards a cancellation with the exact revision even when the record changes after preflight', async () => {
  const invite = { ...pending(), revision: 'a'.repeat(32) };
  const write = vi.fn(() => failed('INVITE_CHANGED'));
  await show(() => Response.json({ ...team, invites: [invite] }), write);
  fireEvent.click(button(/取消邀请/));
  await waitFor(() => expect(write).toHaveBeenCalledOnce());
  expect(write.mock.calls[0]).toEqual([
    '/api/account/teams/rain/invites/7/' + invite.revision,
    expect.objectContaining({ method: 'DELETE' }),
  ]);
  expect((await screen.findByRole('alert')).textContent).toContain('邀请已变更');
});

it('refreshes reservations that expired while the owner was reading notices', async () => {
  const invite = pending();
  let expired = false;
  await show(() =>
    Response.json({
      ...team,
      reserved: expired ? 0 : 1,
      invites: [{ ...invite, expired }],
    }),
  );
  fireEvent.click(button('通知中心'));
  expired = true;
  fireEvent.click(button('成员管理'));
  expect(await screen.findByText('已过期')).toBeTruthy();
});

it.each([true, false])(
  'keeps a restricted invitation cancellable without reserving or resending (mail %s)',
  async mail => {
    const invite = {
      ...pending(),
      domain_blocked: true,
      expires_at: mail ? iso(90000) : null,
      revision: 'a'.repeat(32),
    };
    const now = { ...team, mail_invites: mail, reserved: 0 };
    const write = vi.fn(() => Response.json({ ...now, invites: [] }));
    await show(() => Response.json({ ...now, invites: [invite] }), write);
    expect(screen.getByText(/域名受限.*不占名额/)).toBeTruthy();
    expect(screen.getByText(/已用 1.*3/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: '重发邀请 ' + email })).toBeNull();
    submit(email);
    expect(button('邀请').disabled).toBe(true);
    fireEvent.click(button('取消邀请 ' + email));
    await waitFor(() => expect(write).toHaveBeenCalledOnce());
    expect(write).toHaveBeenCalledWith(
      '/api/account/teams/rain/invites/7/' + invite.revision,
      expect.objectContaining({ method: 'DELETE' }),
    );
  },
);

it('explains a restricted email domain without echoing provider messages', async () => {
  const write = vi.fn(() =>
    Response.json(
      { error: { code: 'INVITE_DOMAIN_BLOCKED', message: 'private fixture' } },
      { status: 403 },
    ),
  );
  await show(() => Response.json({ ...team, reserved: 0, invites: [] }), write);
  submit(email);
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toMatch(/邮箱域名.*管理员/);
  expect(alert.textContent).not.toContain('private');
});
