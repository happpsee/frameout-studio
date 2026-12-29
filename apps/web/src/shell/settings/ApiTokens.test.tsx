import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { useLocaleWithoutPage } from '../../i18n';
import ApiTokens from './ApiTokens';

afterEach(() => {
  useLocaleWithoutPage('zh-CN');
  vi.unstubAllGlobals();
  cleanup();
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
