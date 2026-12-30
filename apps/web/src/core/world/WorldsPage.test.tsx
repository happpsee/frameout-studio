import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { downloadFile } from '../../ui/download-file';
import { loadDesktopStorage } from '../project/desktop-storage';
import { createWorld, resetLibraryForTests, WORLDS_KEY } from './world-library';
import WorldsPage from './WorldsPage';

vi.mock('../../ui/download-file', () => ({ downloadFile: vi.fn() }));

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
  resetLibraryForTests();
});

const good = JSON.stringify({ worlds: [{ id: 'a', name: '雨港' }], assets: [] });
const encode = (text: string) => new TextEncoder().encode(text).buffer;
const show = () => render(<WorldsPage onOpenProject={vi.fn()} />);
const retry = () => fireEvent.click(screen.getByRole('button', { name: '重试' }));

async function desktop(bytes: ArrayBuffer | null) {
  let data = bytes;
  const read = vi.fn(async (key: string) =>
    key === WORLDS_KEY
      ? data
      : key === 'frameout-projects-v1'
        ? encode('{"version":1,"projects":[]}')
        : null,
  );
  const write = vi.fn();
  vi.stubGlobal('frameoutDesktop', { storage: { read, write } });
  await loadDesktopStorage();
  read.mockClear();
  return {
    read,
    write,
    restore: () => {
      data = encode(good);
    },
  };
}

it('distinguishes a failed read from a first visit and only retries on request', async () => {
  const { read, write } = await desktop(encode(good));
  read.mockRejectedValueOnce(new Error('temporary failure'));
  show();
  expect((await screen.findByRole('alert')).textContent).toContain('无法读取');
  expect(read).toHaveBeenCalledOnce();
  expect(screen.queryByRole('button', { name: /下载/ })).toBeNull();
  retry();
  expect((await screen.findByLabelText<HTMLInputElement>('世界观名字')).value).toBe('雨港');
  expect(write).not.toHaveBeenCalled();
});

it('offers the original bytes of a damaged file, then reads the restored file in place', async () => {
  const { write, restore } = await desktop(Uint8Array.of(0xff, 0x00, 0xfe).buffer);
  show();
  await screen.findByRole('alert');
  expect(screen.queryByLabelText('新世界观的名字')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '下载原文件' }));
  const [blob, name] = vi.mocked(downloadFile).mock.calls[0];
  expect(name).toBe(WORLDS_KEY + '.json');
  const data = await new Promise<ArrayBuffer>(resolve => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.readAsArrayBuffer(blob);
  });
  expect([...new Uint8Array(data)]).toEqual([255, 0, 254]);
  restore();
  retry();
  expect((await screen.findByLabelText<HTMLInputElement>('世界观名字')).value).toBe('雨港');
  expect(write).not.toHaveBeenCalled();
});

it('can recheck browser storage after a failed download without clearing it', async () => {
  localStorage.setItem(WORLDS_KEY, '{');
  vi.mocked(downloadFile).mockImplementationOnce(() => {
    throw new Error('blocked');
  });
  show();
  fireEvent.click(await screen.findByRole('button', { name: '下载原文件' }));
  expect(screen.getByRole('status').textContent).toContain('下载失败');
  expect(localStorage.getItem(WORLDS_KEY)).toBe('{');
  localStorage.setItem(WORLDS_KEY, good);
  retry();
  expect((await screen.findByLabelText<HTMLInputElement>('世界观名字')).value).toBe('雨港');
});

it.each([
  [null],
  [{ id: 'l', images: [{ mediaId: 'broken', view: '' }] }],
  [{ id: 'l', images: [{ mediaId: ['media-x'], view: '' }] }],
  [{ id: 'l', images: {} }],
])('does not silently erase a damaged look or image during an unrelated save (%j)', async look => {
  const original = JSON.stringify({
    ...JSON.parse(good),
    assets: [{ id: 'asset', worldId: 'a', kind: 'scene', name: '海边', looks: [look] }],
  });
  localStorage.setItem(WORLDS_KEY, original);
  await expect(createWorld('山城')).rejects.toThrow(/损坏/);
  expect(localStorage.getItem(WORLDS_KEY)).toBe(original);
});

it('still shows creation for a genuinely missing file', async () => {
  await desktop(null);
  show();
  await screen.findByLabelText('新世界观的名字');
  expect(screen.queryByRole('alert')).toBeNull();
});
