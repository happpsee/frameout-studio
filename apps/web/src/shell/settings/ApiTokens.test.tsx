import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { useLocaleWithoutPage } from '../../i18n';
import ApiTokens from './ApiTokens';

afterEach(() => {
  useLocaleWithoutPage('zh-CN');
  vi.unstubAllGlobals();
  cleanup();
  vi.useRealTimers();
});

const active = { id: 1, name: '剪辑脚本', created_at: '2026-01-01T00:00:00Z', used_at: null };
const expires = '2099-02-01T12:30:00Z';

function show(maxDays?: number | null, canCreate?: boolean) {
  const fetch = vi.fn(async (_url: string, init?: RequestInit) =>
    init?.method === 'POST'
      ? Response.json({ ...active, expires_at: maxDays ? expires : null, token: 'test-only' })
      : Response.json({
          max_days: maxDays,
          can_create: canCreate,
          tokens: [
            { ...active, expires_at: expires },
            { ...active, id: 2, name: '去年项目', expires_at: '2001-01-01T00:00:00Z' },
            { ...active, id: 3, name: '老令牌', expires_at: null },
          ],
        }),
  );
  vi.stubGlobal('fetch', fetch);
  render(<ApiTokens />);
  return fetch;
}

it('shows lifetimes and lets a user choose a shorter lifetime within the policy', async () => {
  const fetch = show(14);
  const days = await screen.findByLabelText('有效期（天）');
  expect(screen.getByText(/已过期/)).toBeTruthy();
  expect(screen.getByText(/长期有效/)).toBeTruthy();
  expect(document.querySelector('time[datetime="' + expires + '"]')).toBeTruthy();
  const create = screen.getByRole<HTMLButtonElement>('button', { name: '创建令牌' });
  await userEvent.type(days, '15');
  expect(create.disabled).toBe(true);
  await userEvent.clear(days);
  await userEvent.type(days, '3');
  await userEvent.type(screen.getByLabelText('令牌名称'), '测试');
  await userEvent.click(create);
  expect(JSON.parse(String(fetch.mock.calls[1][1]?.body))).toEqual({
    name: '测试',
    expires_in_days: 3,
  });
  const status = await screen.findByRole('status');
  expect(status.textContent).toContain('test-only');
  expect(status.querySelector('time')?.dateTime).toBe(expires);
});

it.each([null, undefined])('preserves legacy issuance when max_days is %s', async max => {
  const fetch = show(max);
  await screen.findByText('剪辑脚本');
  expect(screen.queryByText(/有效令牌/)).toBeNull();
  expect(screen.queryByRole('button', { name: '刷新令牌' })).toBeNull();
  expect(Boolean(screen.queryByLabelText('有效期（天）'))).toBe(max === null);
  await userEvent.click(screen.getByRole('button', { name: '创建令牌' }));
  expect(JSON.parse(String(fetch.mock.calls[1][1]?.body))).toEqual({ name: '我的令牌' });
});

it('hides self-service while keeping token details and revocation available', async () => {
  const fetch = show(14, false);
  expect(screen.queryByRole('button', { name: '创建令牌' })).toBeNull();
  await screen.findByText(/已关闭自助创建/);
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(screen.queryByRole('button', { name: '创建令牌' })).toBeNull();
  expect(screen.getByText(/已过期/)).toBeTruthy();
  expect(screen.getByText('剪辑脚本')).toBeTruthy();
  await userEvent.click(screen.getAllByRole('button', { name: '删除' })[0]);
  expect(fetch.mock.calls[1][0]).toBe('/api/account/tokens/1');
  expect(fetch.mock.calls[1][1]?.method).toBe('DELETE');
  expect(fetch.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
});

it('updates an open English form when the server has just disabled self-service', async () => {
  useLocaleWithoutPage('en');
  const fetch = show(null, true);
  const button = await screen.findByRole('button', { name: 'Create token' });
  fetch.mockResolvedValueOnce(
    Response.json(
      { error: { code: 'SELF_SERVICE_TOKENS_DISABLED', message: '已关闭' } },
      { status: 403 },
    ),
  );
  await userEvent.click(button);
  await screen.findByText(/Self-service token creation is disabled/);
  expect(screen.queryByRole('button', { name: 'Create token' })).toBeNull();
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(screen.getAllByRole('button', { name: 'Delete' })).toHaveLength(3);
});

const now = '2026-01-01T00:00:00Z';
const rows = [
  { ...active, expires_at: null },
  { ...active, id: 2, name: '到期任务', expires_at: now },
  { ...active, id: 3, name: '本次任务', expires_at: '2026-01-01T00:12:00Z' },
];
function listing(tokens = rows, max = 3, allowed = true) {
  return Response.json({
    tokens,
    max_tokens: max,
    server_time: now,
    can_create: allowed,
    max_days: null,
  });
}

function openList(initial: Response) {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(initial);
  vi.stubGlobal('fetch', fetch);
  render(<ApiTokens />);
  return fetch;
}

it('shows server-time capacity including permanent credentials, even without self-service', async () => {
  openList(listing(rows, 2, false));
  await screen.findByText('有效令牌 2 / 2');
  expect(screen.getByText('已达上限')).toBeTruthy();
  expect(screen.getAllByText(/已过期/)).toHaveLength(1);
  expect(screen.getByText(/已关闭自助创建/)).toBeTruthy();
  expect(screen.queryByText(/需释放/)).toBeNull();
  expect(screen.queryByRole('button', { name: '创建令牌' })).toBeNull();
  expect(screen.getAllByRole('button', { name: '删除' })).toHaveLength(3);
});

it('reports the actual overage and the slots needed, then refreshes after each revocation', async () => {
  const fetch = openList(listing(rows, 1));
  await screen.findByText('有效令牌 2 / 1');
  expect(screen.getByText('超出上限 1 个')).toBeTruthy();
  expect(screen.getByText(/需释放 2 个名额/)).toBeTruthy();
  for (const [index, id] of [1, 2, 3].entries()) {
    fetch
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(listing(rows.slice(index + 1), 1));
    await userEvent.click(screen.getAllByRole('button', { name: '删除' })[0]);
    expect(fetch.mock.calls.at(-2)?.[0]).toBe('/api/account/tokens/' + id);
    if (id !== 3) {
      await screen.findByText('有效令牌 1 / 1');
      expect(screen.getByText(/需释放 1 个名额/)).toBeTruthy();
    }
  }
  await screen.findByText('有效令牌 0 / 1');
  expect(screen.getByText('剩余 1 个名额')).toBeTruthy();
});

it('refreshes a competing issuance without repeating a POST or clearing the draft', async () => {
  useLocaleWithoutPage('en');
  const fetch = openList(listing([rows[0]], 2));
  await screen.findByText('Active tokens 1 / 2');
  const name = screen.getByLabelText<HTMLInputElement>('Token name');
  await userEvent.type(name, 'Agent');
  fetch
    .mockResolvedValueOnce(
      Response.json({ error: { code: 'TOO_MANY_TOKENS', message: '满额' } }, { status: 409 }),
    )
    .mockResolvedValueOnce(listing(rows, 2));
  await userEvent.click(screen.getByRole('button', { name: 'Create token' }));
  await screen.findByText('Active tokens 2 / 2');
  expect(screen.getByRole('alert').textContent).toContain('limit');
  expect(name.value).toBe('Agent');
  expect(fetch.mock.calls.map(([, init]) => init?.method ?? 'GET')).toEqual(['GET', 'POST', 'GET']);
  fetch.mockResolvedValueOnce(listing([], 2));
  await userEvent.click(screen.getByRole('button', { name: 'Refresh tokens' }));
  await screen.findByText('Active tokens 0 / 2');
  expect(screen.queryByRole('alert')).toBeNull();
  expect(name.value).toBe('Agent');
});

it('allows the server to accept a create when a full snapshot is stale', async () => {
  const fetch = openList(listing([rows[0]], 1));
  await screen.findByText('已达上限');
  fetch
    .mockResolvedValueOnce(Response.json({ ...active, id: 4, token: 'test-only' }))
    .mockResolvedValueOnce(listing([{ ...rows[0], id: 4, name: '新任务' }], 1));
  await userEvent.click(screen.getByRole('button', { name: '创建令牌' }));
  await screen.findByText('新任务');
  expect(screen.getByRole('status').textContent).toContain('test-only');
  expect(fetch.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
});

it('releases an expired slot while the dialog stays open without polling the service', async () => {
  vi.useFakeTimers({ toFake: ['performance', 'setInterval', 'clearInterval'] });
  const fetch = openList(listing(rows, 2));
  await screen.findByText('有效令牌 2 / 2');
  act(() => {
    vi.advanceTimersByTime(12 * 60_000);
  });
  expect(screen.getByText('有效令牌 1 / 2')).toBeTruthy();
  expect(screen.getAllByText(/已过期/)).toHaveLength(2);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('keeps the form recoverable when a capacity conflict is followed by a list outage', async () => {
  const fetch = openList(listing([], 1));
  await screen.findByText('有效令牌 0 / 1');
  fetch
    .mockResolvedValueOnce(
      Response.json({ error: { code: 'TOO_MANY_TOKENS', message: '满额' } }, { status: 409 }),
    )
    .mockRejectedValueOnce(new Error('offline'));
  await userEvent.click(screen.getByRole('button', { name: '创建令牌' }));
  await screen.findByText(/请稍后刷新列表/);
  fetch.mockResolvedValueOnce(listing([rows[0]], 1));
  await userEvent.click(screen.getByRole('button', { name: '刷新令牌' }));
  await screen.findByText('有效令牌 1 / 1');
  expect(screen.queryByRole('alert')).toBeNull();
  expect(fetch.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
});
