import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { useLocaleWithoutPage } from '../../i18n';
import { login, resetAccountForTests } from '../../shell/settings/account';
import { invitation, JoinInvitation } from './JoinInvitation';

const token = 'z'.repeat(43);
const recipient = 'crew@example.test';
const team = { name: '森林工作室', expires_at: '2099-07-10T00:00:00Z' };
const preview = '/api/account/teams/invitations/preview';
const accept = '/api/account/teams/invitations/accept';
const confirm = () => screen.queryByRole('button', { name: /确认加入团队|Confirm and join/ });
const failure = (status: number, code?: string) =>
  Response.json({ error: { code, message: token } }, { status });
const signed = (id: number, email: string) =>
  Response.json({ account: { id, email, balance_fen: 0 }, token: 'session-' + id });

async function signIn() {
  const request = vi.fn<typeof fetch>().mockResolvedValueOnce(signed(1, recipient));
  vi.stubGlobal('fetch', request);
  await login(recipient, 'password', false);
  return request.mockClear();
}

function follow() {
  history.replaceState(null, '', '#/join/' + token);
  return invitation();
}

afterEach(() => {
  cleanup();
  resetAccountForTests();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  sessionStorage.clear();
  history.replaceState(null, '', '/');
  useLocaleWithoutPage('zh-CN');
});

it('scrubs the fragment, resumes after a sign-in redirect and never previews while signed out', async () => {
  const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ enabled: false }));
  vi.stubGlobal('fetch', request);
  expect(follow()).toBe(token);
  expect(location.href).not.toContain(token);
  history.replaceState(null, '', '?signin=oidc');
  expect(invitation()).toBe(token);
  history.replaceState(null, '', '/#/projects');
  expect(invitation()).toBe(token);
  render(<JoinInvitation token={token} />);
  await screen.findByLabelText('邮箱');
  expect(request.mock.calls.some(([url]) => url === preview)).toBe(false);
  expect(confirm()).toBeNull();
  expect(document.body.innerHTML).not.toContain(token);
});

it('previews with the signed-in session before explicit confirmation and clears the invite on success', async () => {
  const request = await signIn();
  request.mockResolvedValueOnce(Response.json(team)).mockResolvedValueOnce(Response.json(team));
  expect(follow()).toBe(token);
  render(<JoinInvitation token={token} />);
  expect(confirm()).toBeNull();
  await screen.findByText(team.name);
  expect(request).toHaveBeenCalledTimes(1);
  const time = document.querySelector('time');
  expect(time?.dateTime).toBe(team.expires_at);
  expect(time?.textContent).toMatch(/2099.+\d+:\d+/);
  const zone = new Intl.DateTimeFormat('zh-CN', { timeZoneName: 'short' })
    .formatToParts(new Date(team.expires_at))
    .find(part => part.type === 'timeZoneName')!.value;
  expect(time?.textContent).toContain(zone);
  expect(screen.getByText(recipient)).toBeTruthy();
  await userEvent.click(confirm()!);
  await screen.findByText('已加入「森林工作室」');
  expect(invitation()).toBeNull();
  expect(request.mock.calls.map(([url]) => url)).toEqual([preview, accept]);
  for (const [, init] of request.mock.calls) {
    expect(init).toMatchObject({
      method: 'POST',
      body: JSON.stringify({ token }),
      redirect: 'error',
      headers: { Authorization: 'Bearer session-1' },
    });
  }
});

it('keeps an in-memory invitation across strict renders when sessionStorage is blocked', async () => {
  const request = await signIn();
  request.mockResolvedValueOnce(Response.json(team)).mockResolvedValueOnce(Response.json(team));
  const blocked = vi.spyOn(window, 'sessionStorage', 'get').mockImplementation(() => {
    throw new DOMException('blocked', 'SecurityError');
  });
  expect(follow()).toBe(token);
  expect(location.href).not.toContain(token);
  expect(invitation()).toBe(token);
  expect(JSON.stringify(localStorage)).not.toContain(token);
  render(<JoinInvitation token={token} />);
  await screen.findByText(team.name);
  await userEvent.click(confirm()!);
  await screen.findByText('已加入「森林工作室」');
  expect(invitation()).toBeNull();
  blocked.mockRestore();
});

it.each([
  [403, 'NEEDS_SIGN_IN', /重新登录/],
  [403, 'SESSION_REQUIRED', /重新登录/],
  [403, 'INVITE_EMAIL', /收到邀请的邮箱/],
  [403, 'INVITE_DOMAIN_BLOCKED', /邮箱域名.*管理员/],
  [404, 'INVALID_INVITE', /重新邀请/],
  [404, 'UNKNOWN', /重试/],
] as const)(
  'blocks confirmation on %s %s without echoing the server message',
  async (status, code, hint) => {
    const request = await signIn();
    request.mockResolvedValueOnce(failure(status, code));
    render(<JoinInvitation token={token} />);
    expect((await screen.findByRole('alert')).textContent).toMatch(hint);
    expect(document.body.innerHTML).not.toContain(token);
    expect(screen.getByRole('button', { name: '切换账号' })).toBeTruthy();
    expect(confirm()).toBeNull();
  },
);

it.each([404, 405])(
  'only falls back to explicit confirmation on an unrecognized route (%s)',
  async status => {
    const request = await signIn();
    request
      .mockResolvedValueOnce(new Response(null, { status }))
      .mockResolvedValueOnce(failure(404, 'INVALID_INVITE'));
    render(<JoinInvitation token={token} />);
    await screen.findByText(/旧版服务器/);
    expect(request).toHaveBeenCalledTimes(1);
    await userEvent.click(confirm()!);
    expect((await screen.findByRole('alert')).textContent).toMatch(/重新邀请/);
    expect(confirm()).toBeNull();
    expect(document.body.innerHTML).not.toContain(token);
  },
);

it('allows safe retries after network failures and malformed data, without resubmitting acceptance', async () => {
  useLocaleWithoutPage('en');
  const request = await signIn();
  request
    .mockRejectedValueOnce(new TypeError(token))
    .mockResolvedValueOnce(Response.json({ ...team, expires_at: 'invalid' }))
    .mockResolvedValueOnce(Response.json(team))
    .mockRejectedValueOnce(new TypeError(token))
    .mockResolvedValueOnce(Response.json(team));
  render(<JoinInvitation token={token} />);
  for (let i = 0; i < 2; i++) {
    await screen.findByRole('alert');
    expect(confirm()).toBeNull();
    expect(document.body.innerHTML).not.toContain(token);
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
  }
  await screen.findByText(team.name);
  await userEvent.click(confirm()!);
  await screen.findByRole('alert');
  expect(confirm()).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
  await screen.findByText(team.name);
  expect(request.mock.calls.map(([url]) => url)).toEqual([
    preview,
    preview,
    preview,
    accept,
    preview,
  ]);
});

it('does not show a late preview after switching accounts', async () => {
  const request = await signIn();
  let finish!: (value: Response) => void;
  request
    .mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finish = resolve;
        }),
    )
    .mockResolvedValueOnce(signed(2, 'second@example.test'))
    .mockResolvedValueOnce(failure(403, 'INVITE_EMAIL'));
  render(<JoinInvitation token={token} />);
  await act(async () => login('second@example.test', 'password', false));
  await screen.findByRole('alert');
  expect(request.mock.calls[0][1]?.signal?.aborted).toBe(true);
  await act(async () => finish(Response.json(team)));
  expect(screen.queryByText(team.name)).toBeNull();
  expect(screen.getByText('second@example.test')).toBeTruthy();
  expect(confirm()).toBeNull();
});

it('removes confirmation when a tab remains open past expiry', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.parse(team.expires_at) - 1000);
  const request = await signIn();
  request.mockResolvedValueOnce(Response.json(team));
  await act(async () => {
    render(<JoinInvitation token={token} />);
  });
  expect(confirm()).toBeTruthy();
  await act(async () => vi.advanceTimersByTimeAsync(1001));
  expect(confirm()).toBeNull();
  expect(screen.getByRole('alert').textContent).toMatch(/重新邀请/);
});

it('checks expiry again on click before a suspended timer runs', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.parse(team.expires_at) - 1000);
  const request = await signIn();
  request.mockResolvedValueOnce(Response.json(team));
  await act(async () => {
    render(<JoinInvitation token={token} />);
  });
  vi.setSystemTime(Date.parse(team.expires_at));
  fireEvent.click(confirm()!);
  expect(request).toHaveBeenCalledTimes(1);
  expect(confirm()).toBeNull();
});

it('closes confirmation while a sign-out request is outstanding', async () => {
  const request = await signIn();
  let finish!: (value: Response) => void;
  request.mockResolvedValueOnce(Response.json(team)).mockImplementationOnce(
    () =>
      new Promise(resolve => {
        finish = resolve;
      }),
  );
  render(<JoinInvitation token={token} />);
  await screen.findByText(team.name);
  await userEvent.click(screen.getByRole('button', { name: '切换账号' }));
  expect(confirm()).toBeNull();
  expect(screen.queryByText(team.name)).toBeNull();
  await act(async () => finish(new Response(null, { status: 204 })));
  expect(request.mock.calls.some(([url]) => url === accept)).toBe(false);
});

it('cancels a stalled preview and offers retry in browsers without AbortSignal.any', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('AbortSignal', { timeout: AbortSignal.timeout.bind(AbortSignal) });
  const request = await signIn();
  request.mockImplementationOnce(() => new Promise(() => {}));
  render(<JoinInvitation token={token} />);
  await act(async () => vi.advanceTimersByTimeAsync(15_000));
  expect(request.mock.calls[0][1]?.signal?.aborted).toBe(true);
  expect(confirm()).toBeNull();
  expect(screen.getByRole('button', { name: '重试' })).toBeTruthy();
});

it('explains a domain rule changed after preview without retrying the join', async () => {
  useLocaleWithoutPage('en');
  const request = await signIn();
  request
    .mockResolvedValueOnce(Response.json(team))
    .mockResolvedValueOnce(failure(403, 'INVITE_DOMAIN_BLOCKED'));
  render(<JoinInvitation token={token} />);
  await screen.findByText(team.name);
  await userEvent.click(confirm()!);
  expect((await screen.findByRole('alert')).textContent).toMatch(/email domain.*administrator/);
  expect(confirm()).toBeNull();
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  expect(request.mock.calls.map(([url]) => url)).toEqual([preview, accept]);
});

it('rechecks capacity without resubmitting when the team filled up before acceptance', async () => {
  const request = await signIn();
  request
    .mockResolvedValueOnce(Response.json(team))
    .mockResolvedValueOnce(failure(409, 'TEAM_FULL'))
    .mockResolvedValueOnce(Response.json(team));
  render(<JoinInvitation token={token} />);
  await screen.findByText(team.name);
  await userEvent.click(confirm()!);
  expect((await screen.findByRole('alert')).textContent).toMatch(/团队已满.*创建者.*名额/);
  expect(confirm()).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: '重试' }));
  await screen.findByText(team.name);
  expect(confirm()).toBeTruthy();
  expect(request.mock.calls.map(([url]) => url)).toEqual([preview, accept, preview]);
});
