import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { login, logout } from '../../shell/settings/account';
import ExportDialog from './ExportDialog';
import { exportSequence } from './export-video';

vi.mock('./export-support', () => ({
  exportSupported: () => true,
  exportAudioSupported: () => true,
}));
vi.mock('./export-video', () => ({
  exportSequence: vi.fn(async () => ({
    blob: new Blob(['video'], { type: 'video/mp4' }),
    audio: { kind: 'none' },
  })),
}));

const shots = [
  {
    card: { id: 'a', x: 0, y: 0, name: '镜头', src: 'blob:shot', kind: 'image' as const },
    duration: 3,
    from: 0,
    volume: 1,
    fadeIn: 0,
    fadeOut: 0,
  },
];
let downloads: string[] = [];

beforeEach(() => {
  localStorage.clear();
  downloads = [];
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 10, 13, 21, 7));
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '');
  };
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    downloads.push(this.download);
  });
  URL.createObjectURL = () => 'blob:out';
  URL.revokeObjectURL = () => {};
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('export dialog', () => {
  it('names the download after the project and the time of export', async () => {
    const user = userEvent.setup();
    render(<ExportDialog shots={shots} skipped={0} title="第1集/预告" onClose={() => {}} />);
    expect(screen.getByText('最后一步')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '开始导出' }));
    const status = await screen.findByRole('status');
    expect(status.textContent).toContain('第1集-预告-成片-20261113-2107.mp4');
    expect(status.textContent).toContain('1 KiB');
    expect(downloads).toEqual(['第1集-预告-成片-20261113-2107.mp4']);
  });

  it('uses the same binary units as the film sharing limit', async () => {
    const user = userEvent.setup();
    vi.mocked(exportSequence).mockResolvedValueOnce({
      blob: new Blob([new Uint8Array(1024 * 1024)], { type: 'video/mp4' }),
      audio: { kind: 'none' },
    });
    render(<ExportDialog shots={shots} skipped={0} title="预告" onClose={() => {}} />);
    await user.click(screen.getByRole('button', { name: '开始导出' }));
    expect((await screen.findByRole('status')).textContent).toContain('1.0 MiB');
  });
});

const published = {
  id: 'a'.repeat(32),
  url: 'https://watch.test/s/' + 'a'.repeat(32),
  title: '首版',
  created_at: '2026-01-01T00:00:00Z',
};

async function pendingShare() {
  const user = userEvent.setup();
  const pending: Array<(response: Response) => void> = [];
  const publish = vi.fn(() => new Promise<Response>(resolve => pending.push(resolve)));
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (url.endsWith('/login')) {
      const { email } = JSON.parse(String(init.body));
      return Response.json({ token: 'session-' + email, account: { email, balance_fen: 0 } });
    }
    if (url.endsWith('/logout')) return new Response(null, { status: 204 });
    if (url.endsWith('/policy')) return Response.json({ enabled: true, max_days: 7 });
    if (url.endsWith('/shares') && init.method === 'POST') return publish();
    throw Error('Unexpected request');
  });
  await login('first@studio.test', 'password', false);
  const close = vi.fn();
  render(<ExportDialog shots={shots} skipped={0} title="预告" onClose={close} />);
  await user.click(screen.getByRole('button', { name: '开始导出' }));
  const summary = await screen.findByText('分享成片');
  await user.click(summary);
  const submit = async () =>
    user.click(await screen.findByRole('button', { name: '上传并生成链接' }));
  await submit();
  expect(publish).toHaveBeenCalledOnce();
  const again = () => screen.getByRole('button', { name: '重新导出' }) as HTMLButtonElement;
  const finish = (reply: Response) => act(async () => pending.shift()!(reply));
  return { user, summary, submit, again, finish, publish, close };
}

it('keeps the in-flight link and the download when re-export is clicked during sharing', async () => {
  const { user, summary, again, publish, finish } = await pendingShare();
  await user.click(summary);
  await user.click(again());
  expect(downloads).toHaveLength(1);
  expect(again().disabled).toBe(true);
  expect(screen.getByText(/关闭此对话框不会取消上传/)).toBeTruthy();
  await user.click(screen.getByRole('button', { name: '再次下载' }));
  expect(downloads).toHaveLength(2);
  await finish(Response.json(published, { status: 201 }));
  expect(again().disabled).toBe(false);
  expect(screen.queryByText(/关闭此对话框不会取消上传/)).toBeNull();
  await user.click(summary);
  expect((await screen.findByRole('link')).getAttribute('href')).toBe(published.url);
  expect(publish).toHaveBeenCalledOnce();
});

it('unlocks re-export on a failed share and leaves the retry to the user', async () => {
  const { user, again, publish, finish } = await pendingShare();
  expect(again().disabled).toBe(true);
  await finish(Response.json({ error: { message: '上传中断' } }, { status: 503 }));
  expect(await screen.findByText('上传中断')).toBeTruthy();
  expect(again().disabled).toBe(false);
  await user.click(again());
  await screen.findByText('分享成片');
  expect(downloads).toHaveLength(2);
  expect(publish).toHaveBeenCalledOnce();
});

it('releases the old session on logout and ignores its response during another share', async () => {
  const { user, again, submit, finish, close } = await pendingShare();
  expect(again().disabled).toBe(true);
  await act(async () => logout());
  expect(again().disabled).toBe(false);
  await act(async () => login('second@studio.test', 'password', false));
  await submit();
  await finish(Response.json(published, { status: 201 }));
  expect(screen.queryByRole('link')).toBeNull();
  expect(again().disabled).toBe(true);
  await user.click(screen.getByRole('button', { name: '关闭导出' }));
  expect(close).toHaveBeenCalledOnce();
});
