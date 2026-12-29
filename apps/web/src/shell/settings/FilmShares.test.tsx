import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { useLocaleWithoutPage } from '../../i18n';
import FilmShares, { ShareActions } from './FilmShares';

const film = {
  id: 'first',
  title: '潮汐',
  url: 'https://watch.example/s/first',
  created_at: '2026-01-01T00:00:00Z',
};

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  useLocaleWithoutPage('zh-CN');
});

function expectPrivate() {
  expect(screen.queryByRole('link')).toBeNull();
  expect(screen.queryByRole('button', { name: /复制链接|Copy link/ })).toBeNull();
  expect(document.body.textContent).not.toContain(film.url);
}

it('keeps removal available but suppresses disabled public links even for a configured public URL', async () => {
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ enabled: false, shares: [film] }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  vi.stubGlobal('fetch', request);
  render(<FilmShares />);
  await userEvent.click(screen.getByText('我的成片分享'));
  await screen.findByText(film.title);
  expectPrivate();
  expect(screen.getByText(/成片分享暂不可用/)).toBeTruthy();
  await userEvent.click(screen.getByRole('button', { name: '撤回分享' }));
  expect(request).toHaveBeenCalledTimes(1);
  await userEvent.click(screen.getByRole('button', { name: '确认撤回' }));
  expect(request.mock.calls[1][0]).toBe('/api/account/shares/first');
  expect(request.mock.calls[1][1]?.method).toBe('DELETE');
  expect(screen.queryByText(film.title)).toBeNull();
});

it('retries loading without exposing the server error and preserves legacy links', async () => {
  useLocaleWithoutPage('en');
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ error: { message: film.url } }, { status: 503 }))
    .mockResolvedValueOnce(
      Response.json({
        enabled: true,
        shares: [film, { ...film, id: 'second', url: '', expires_at: null }],
      }),
    );
  vi.stubGlobal('fetch', request);
  render(<FilmShares />);
  await userEvent.click(screen.getByText('My film links'));
  await screen.findByRole('alert');
  expectPrivate();
  await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect((await screen.findByRole('link')).getAttribute('href')).toBe(film.url);
  expect(screen.getAllByText(/No expiry/)).toHaveLength(2);
  expect(screen.getAllByRole('button', { name: 'Copy link' })).toHaveLength(1);
  expect(screen.getAllByRole('button', { name: 'Revoke link' })).toHaveLength(2);
  expect(request).toHaveBeenCalledTimes(2);
});

it('ignores a late response after the account settings switch owners', async () => {
  let finish!: (reply: Response) => void;
  const request = vi
    .fn<typeof fetch>()
    .mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finish = resolve;
        }),
    )
    .mockResolvedValueOnce(Response.json({ enabled: true, shares: [] }));
  vi.stubGlobal('fetch', request);
  const { rerender } = render(<FilmShares key="old" />);
  await userEvent.click(screen.getByText('我的成片分享'));
  await screen.findByRole('status');
  rerender(<FilmShares key="new" />);
  expect(request.mock.calls[0][1]?.signal?.aborted).toBe(true);
  await userEvent.click(screen.getByText('我的成片分享'));
  await screen.findByText('暂无有效的分享链接');
  await act(async () => finish(Response.json({ enabled: true, shares: [film] })));
  expectPrivate();
  expect(screen.queryByText(film.title)).toBeNull();
});

it('shows the local expiry date and time and retires a previously copied link in-place', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-02-01T11:59:59Z'));
  const expires_at = '2026-02-01T12:00:00Z';
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  const link = { ...film, expires_at, expired: false };
  render(<ShareActions link={link} removed={() => {}} />);
  expect(screen.getByText(/到期时间/)).toBeTruthy();
  expect(document.querySelector('time[datetime="' + expires_at + '"]')?.textContent).toMatch(
    /\d+:\d+/,
  );
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '复制链接' }));
  });
  expect(writeText).toHaveBeenCalledWith(film.url);
  expect(screen.getByText('链接已复制')).toBeTruthy();
  act(() => vi.advanceTimersByTime(1000));
  expectPrivate();
  expect(screen.queryByText('链接已复制')).toBeNull();
  expect(screen.getByText(/已过期/)).toBeTruthy();
  expect(screen.getByText(/清理/)).toBeTruthy();
  expect(screen.getByRole('button', { name: '撤回分享' })).toBeTruthy();
});

it.each([
  { expired: true, expires_at: '2099-01-01T00:00:00Z' },
  { expires_at: '2001-01-01T00:00:00Z' },
])('honors both server expiry and elapsed dates and permits cleanup', async expiry => {
  useLocaleWithoutPage('en');
  const removed = vi.fn();
  const request = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(null, { status: 204 }));
  vi.stubGlobal('fetch', request);
  const link = { ...film, ...expiry };
  render(<ShareActions link={link} removed={removed} />);
  expectPrivate();
  expect(screen.getByText(/Expired/)).toBeTruthy();
  await userEvent.click(screen.getByRole('button', { name: 'Revoke link' }));
  await userEvent.click(screen.getByRole('button', { name: 'Confirm revocation' }));
  expect(removed).toHaveBeenCalledOnce();
});

it('updates long deadlines after tab suspension and fails closed on malformed dates', () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-02-01T11:59:59Z'));
  const future = { ...film, expires_at: '2027-02-01T12:00:00Z' };
  const { rerender } = render(<ShareActions link={future} removed={() => {}} />);
  act(() => vi.advanceTimersByTime(2_147_483_647));
  expect(screen.getByRole('link')).toBeTruthy();
  vi.setSystemTime(new Date('2027-02-01T12:00:00Z'));
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
  expectPrivate();
  const broken = { ...film, expires_at: 'unknown' };
  rerender(<ShareActions link={broken} removed={() => {}} />);
  expectPrivate();
  expect(screen.getByText('到期时间未知')).toBeTruthy();
});

it('keeps the entry after a failed revocation and lets the owner try again', async () => {
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ error: { message: film.url } }, { status: 503 }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  vi.stubGlobal('fetch', request);
  const removed = vi.fn();
  const expired = { ...film, expired: true };
  render(<ShareActions link={expired} removed={removed} />);
  await userEvent.click(screen.getByRole('button', { name: '撤回分享' }));
  await userEvent.click(screen.getByRole('button', { name: '确认撤回' }));
  expectPrivate();
  expect(screen.getByRole('alert')).toBeTruthy();
  expect(removed).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole('button', { name: '确认撤回' }));
  expect(removed).toHaveBeenCalledOnce();
});
