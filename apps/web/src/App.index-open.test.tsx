import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import {
  PROJECTS_INDEX_KEY as key,
  loadDesktopStorage,
  flushDesktopStorage,
} from './core/project/desktop-storage';
import { downloadFile } from './ui/download-file';
import { setServerStorage } from './platform';
import App from './App';

vi.mock('./ui/download-file', () => ({ downloadFile: vi.fn() }));
vi.mock('./shell/lobby/Lobby', () => ({ default: () => <h1>项目大厅</h1> }));
const list = '{"version":1,"projects":[]}';

afterEach(async () => {
  cleanup();
  await flushDesktopStorage();
  setServerStorage(undefined);
  vi.unstubAllGlobals();
  localStorage.clear();
  history.replaceState(null, '', '/');
});

it('blocks old studio links until an intact project list is available, without creating a project', async () => {
  history.replaceState(null, '', '/#studio');
  localStorage.setItem(key, '{bad');
  render(<App />, { reactStrictMode: true });
  expect(await screen.findByText('项目列表读取失败')).toBeTruthy();
  expect(localStorage.getItem(key)).toBe('{bad');
  expect(localStorage.length).toBe(1);
  fireEvent.click(screen.getByRole('button', { name: '下载列表原件' }));
  const [download] = vi.mocked(downloadFile).mock.calls[0];
  expect(
    await new Promise(resolve => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.readAsText(download);
    }),
  ).toBe('{bad');
});

it('offers a retry for a newer list without rendering its rows or mutating it', async () => {
  history.replaceState(null, '', '/#/projects');
  const source = '{"version":2,"projects":[],"private":"do not display"}';
  localStorage.setItem(key, source);
  render(<App />);
  expect(await screen.findByText(/请升级/)).toBeTruthy();
  expect(document.body.textContent).not.toContain('do not display');
  expect(screen.queryByText('项目大厅')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '重试' }));
  expect(localStorage.getItem(key)).toBe(source);
  localStorage.setItem(key, list);
  fireEvent.click(screen.getByRole('button', { name: '重试' }));
  expect(await screen.findByText('项目大厅')).toBeTruthy();
});

it('blocks a newly damaged browser list until a later storage event repairs it', async () => {
  history.replaceState(null, '', '/#/projects');
  localStorage.setItem(key, list);
  render(<App />);
  await screen.findByText('项目大厅');
  const change = (raw: string) =>
    act(() => {
      localStorage.setItem(key, raw);
      window.dispatchEvent(new StorageEvent('storage', { key }));
    });
  change('{bad');
  expect(await screen.findByText('项目列表读取失败')).toBeTruthy();
  change(list);
  expect(screen.queryByText('项目列表读取失败')).toBeNull();
});

it.each(['desktop', 'server'])(
  'exports the exact damaged bytes from %s without any writes',
  async mode => {
    const original = Uint8Array.of(0xff, 0xee, 0x12);
    const write = vi.fn(async () => {});
    const storage = { read: async (k: string) => (k === key ? original.buffer : null), write };
    if (mode === 'desktop')
      vi.stubGlobal('frameoutDesktop', { storage, onBeforeClose: () => () => {} });
    else setServerStorage(storage);
    await loadDesktopStorage();
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: '下载列表原件' }));
    const [download] = vi.mocked(downloadFile).mock.calls[0];
    const bytes = await new Promise<ArrayBuffer>(resolve => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as ArrayBuffer);
      reader.readAsArrayBuffer(download);
    });
    expect(new Uint8Array(bytes)).toEqual(original);
    expect(write).not.toHaveBeenCalled();
  },
);

it('does not run the default-project redirect if an old link arrives during recovery', async () => {
  history.replaceState(null, '', '/#/projects');
  localStorage.setItem(key, list);
  render(<App />);
  await screen.findByText('项目大厅');
  act(() => {
    localStorage.setItem(key, '{damaged');
    window.dispatchEvent(new StorageEvent('storage', { key }));
  });
  await screen.findByText('项目列表读取失败');
  await act(async () => {
    history.replaceState(null, '', '/#/studio');
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  expect(screen.getByText('项目列表读取失败')).toBeTruthy();
  expect(localStorage.getItem(key)).toBe('{damaged');
});
