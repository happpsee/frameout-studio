import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Card } from '../../types';
import { initialState } from '../project/project';
import { trimVideoCard } from './derived-cards';
import TrimDialog from './TrimDialog';

vi.mock('../film/timeline-media', () => ({ useFilmstrip: () => null, useStillSpans: () => [] }));
vi.mock('./clip-media', () => ({
  trimVideo: async () => new File(['clip'], 'clip.mp4', { type: 'video/mp4' }),
}));
const card: Card = {
  id: 'src',
  kind: 'video',
  name: '沿海公路',
  duration: 6,
  x: 0,
  y: 0,
  src: 'blob:local',
};
const frames = new Map<number, FrameRequestCallback>();
let id = 0;
beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '');
  };
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => {
    frames.set(++id, fn);
    return id;
  });
  vi.stubGlobal('cancelAnimationFrame', (n: number) => frames.delete(n));
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  frames.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
function setup(duration: number | undefined = 6) {
  const onCut = vi.fn(async (_range: { start: number; end: number }) => {});
  const onClose = vi.fn();
  const view = render(<TrimDialog card={{ ...card, duration }} onCut={onCut} onClose={onClose} />);
  const video = view.container.querySelector('video')!;
  const press = async (name: string) =>
    act(async () => {
      fireEvent.click(screen.getByRole('button', { name }));
    });
  return { video, onCut, onClose, press, ...view };
}

it('stops the active preview on unmount', async () => {
  const { video, press, unmount } = setup();
  await press('播放这一段');
  expect(frames.size).toBe(1);
  unmount();
  expect(frames.size).toBe(0);
  expect(video.pause).toHaveBeenCalled();
});

it('pauses and continues the selection and stops at its end', async () => {
  const { video, press } = setup();
  await press('播放这一段');
  video.currentTime = 2.5;
  await press('暂停');
  expect(frames.size).toBe(0);
  await press('继续播放');
  expect(video.currentTime).toBe(2.5);
  video.currentTime = 6;
  act(() => {
    for (const [n, cb] of [...frames]) {
      frames.delete(n);
      cb(0);
    }
  });
  expect(frames.size).toBe(0);
  await press('播放这一段');
  expect(video.currentTime).toBe(0);
  fireEvent.ended(video);
  expect(frames.size).toBe(0);
});

it('reports failed play without polling or closing, then allows retry', async () => {
  const { video, press, onClose } = setup();
  vi.mocked(video.play).mockRejectedValueOnce(new Error('not allowed'));
  await press('播放这一段');
  expect(screen.getByRole('alert').textContent).toContain('播放');
  expect(frames.size).toBe(0);
  await press('播放这一段');
  expect(screen.queryByRole('alert')).toBeNull();
  expect(onClose).not.toHaveBeenCalled();
  fireEvent.error(video);
  expect(frames.size).toBe(0);
});

it('ignores a late play completion after closing', async () => {
  const { video, press, unmount } = setup();
  let done!: () => void;
  vi.mocked(video.play).mockImplementationOnce(
    () =>
      new Promise(resolve => {
        done = resolve;
      }),
  );
  await press('播放这一段');
  unmount();
  await act(async () => done());
  expect(frames.size).toBe(0);
});

it('uses metadata when card duration was unknown and does not submit an empty cut', async () => {
  const { video, press, onCut } = setup(0);
  await press('剪出新片段');
  expect(onCut).not.toHaveBeenCalled();
  Object.defineProperty(video, 'duration', { value: 3.5 });
  fireEvent.loadedMetadata(video);
  await press('剪出新片段');
  expect(onCut).toHaveBeenCalledWith({ start: 0, end: 3.5 });
});

it('keeps both keyboard handles in bounds and keeps the selection after a failed cut', async () => {
  const { onCut, onClose, press } = setup();
  const start = screen.getByRole('slider', { name: '起点' });
  const end = screen.getByRole('slider', { name: '终点' });
  fireEvent.keyDown(start, { key: 'ArrowRight' });
  fireEvent.keyDown(end, { key: 'ArrowLeft', shiftKey: true });
  expect(start.getAttribute('aria-valuenow')).toBe('0.1');
  expect(end.getAttribute('aria-valuenow')).toBe('5');
  fireEvent.keyDown(start, { key: 'End' });
  expect(start.getAttribute('aria-valuenow')).toBe('4.9');
  onCut.mockRejectedValueOnce(new Error('conversion'));
  await press('剪出新片段');
  expect(onClose).not.toHaveBeenCalled();
  expect(screen.getByRole('alert').textContent).toContain('重试');
  await press('剪出新片段');
  expect(onCut.mock.calls.map(([range]) => range)).toEqual([
    { start: 4.9, end: 5 },
    { start: 4.9, end: 5 },
  ]);
  expect(onClose).toHaveBeenCalledOnce();
});

it('accepts a tenth of a second at a fractional start and refuses shorter intervals', async () => {
  const deps = {
    project: initialState(),
    importFiles: vi.fn(async () => ['new']),
    update: vi.fn(),
  };
  await expect(trimVideoCard(card, { start: 4.9, end: 5 }, deps)).resolves.toBe('new');
  await expect(trimVideoCard(card, { start: 4.9, end: 4.999 }, deps)).rejects.toThrow('0.1');
  expect(deps.importFiles).toHaveBeenCalledOnce();
});
