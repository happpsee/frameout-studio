import { Blob as NodeBlob } from 'node:buffer';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setLocale } from '../../i18n';
import type { ProjectState } from '../../types';
import { initialState, preferenceOnly } from './project';
import ProjectBackupDialog from './ProjectBackupDialog';

const button = (name: string) => screen.getByRole('button', { name });
const files: Blob[] = [];
const downloaded: string[] = [];
function open(getProject: () => Promise<ProjectState>) {
  const close = vi.fn();
  const view = render(<ProjectBackupDialog title="潮汐" getProject={getProject} onClose={close} />);
  return { ...view, close };
}
function snapshot() {
  let finish!: (value: ProjectState) => void;
  const pending = new Promise<ProjectState>(resolve => {
    finish = resolve;
  });
  return { pending, finish };
}
function project() {
  return {
    ...initialState(),
    title: '潮汐',
    cards: ['晨光', '海岸'].map((name, i) => ({
      id: String(i),
      kind: 'image' as const,
      name,
      x: 0,
      y: 0,
      src: 'https://media.example.test/' + i,
      generationConfig: { ...preferenceOnly({}), key: 'fixture-only-secret' },
    })),
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  setLocale('zh-CN');
  vi.stubGlobal('Blob', NodeBlob);
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '');
  };
  URL.createObjectURL = vi.fn((file: Blob) => {
    files.push(file);
    return 'blob:backup';
  });
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    downloaded.push(this.download);
  });
  files.length = downloaded.length = 0;
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  setLocale('zh-CN');
});

it('shows the current file and verified count on slow exports, cancels and retries', async () => {
  const picture = () => new Response(new Blob(['original'], { type: 'image/png' }));
  let signal!: AbortSignal;
  const fetch = vi
    .fn<(url: string, init: RequestInit) => Promise<Response>>(async () => picture())
    .mockResolvedValueOnce(picture())
    .mockImplementationOnce(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_, reject) => {
          signal = init.signal!;
          signal.addEventListener('abort', () => reject(signal.reason));
        }),
    );
  vi.stubGlobal('fetch', fetch);
  open(async () => project());
  fireEvent.click(button('下载完整备份'));
  await act(() => vi.advanceTimersByTimeAsync(100));
  expect(screen.queryByRole('progressbar')).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(100));
  const progress = screen.getByRole('progressbar');
  expect(progress).toHaveProperty('max', 2);
  expect(progress).toHaveProperty('value', 1);
  expect(screen.getByRole('status').textContent).toContain('海岸');
  fireEvent.click(button('取消备份'));
  expect(signal.aborted).toBe(true);
  expect(downloaded).toEqual([]);
  expect(screen.getByRole('status').textContent).toContain('已取消');
  await act(async () => {
    fireEvent.click(button('重新备份'));
  });
  expect(downloaded).toEqual(['潮汐.frameout']);
  expect(await files[0].text()).not.toContain('fixture-only-secret');
  expect(screen.queryByRole('progressbar')).toBeNull();
  expect(screen.getByRole('status').textContent).toContain('已开始下载');
});

it('isolates a retry from a cancelled project snapshot that resolves late', async () => {
  const first = snapshot();
  const second = snapshot();
  open(vi.fn().mockReturnValueOnce(first.pending).mockReturnValueOnce(second.pending));
  fireEvent.click(button('下载完整备份'));
  await act(() => vi.advanceTimersByTimeAsync(200));
  fireEvent.click(button('取消备份'));
  fireEvent.click(button('重新备份'));
  await act(async () => {
    first.finish({ ...initialState(), title: '旧的快照' });
  });
  await act(() => vi.advanceTimersByTimeAsync(200));
  expect(downloaded).toEqual([]);
  expect(button('取消备份')).toBeTruthy();
  await act(async () => {
    second.finish({ ...initialState(), title: '新的快照' });
  });
  expect(downloaded).toEqual(['新的快照.frameout']);
});

it.each(['关闭', 'unmount'])('stops downloads when the dialog goes away via %s', async mode => {
  const first = snapshot();
  const view = open(() => first.pending);
  fireEvent.click(button('下载完整备份'));
  if (mode === '关闭') {
    fireEvent.click(button('关闭'));
    expect(view.close).toHaveBeenCalledOnce();
  } else view.unmount();
  await act(async () => {
    first.finish(initialState());
  });
  expect(files).toEqual([]);
});

it('shows a localized retry after an error, and still exports only sanitized JSON without fetching media', async () => {
  setLocale('en');
  const fetch = vi.fn().mockRejectedValue(new Error('offline'));
  vi.stubGlobal('fetch', fetch);
  open(async () => project());
  await act(async () => {
    fireEvent.click(button('Download complete backup'));
  });
  expect(screen.getByRole('alert').textContent).toContain('Could not back up “晨光”');
  expect(button('Retry backup')).toBeTruthy();
  await act(async () => {
    fireEvent.click(button('Export project structure as JSON'));
  });
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(downloaded).toEqual(['潮汐-项目.json']);
  const json = await files[0].text();
  expect(JSON.parse(json).cards).toHaveLength(2);
  expect(json).not.toContain('fixture-only-secret');
  expect(screen.getByRole('status').textContent).toContain('Project JSON download started');
});

it('leaves the export idle when a cancelled JSON snapshot eventually arrives', async () => {
  const first = snapshot();
  open(() => first.pending);
  fireEvent.click(button('仅导出结构 JSON'));
  await act(() => vi.advanceTimersByTimeAsync(200));
  fireEvent.click(button('取消导出'));
  await act(async () => {
    first.finish(initialState());
  });
  expect(files).toEqual([]);
  expect(button('重新导出 JSON')).toBeTruthy();
  expect(screen.getByRole('status').textContent).toContain('导出已取消');
});
