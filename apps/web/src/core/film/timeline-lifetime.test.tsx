import { act, cleanup, render, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Card } from '../../types';
import { Frames } from './TimelineLanes';
import { useFilmstrip, useSoundPeaks, useStillSpans } from './timeline-media';

const media = vi.hoisted(() => ({ loadVideo: vi.fn(), seek: vi.fn(), canvasOf: vi.fn() }));
vi.mock('../agent/media-view', () => media);
const video = (duration = 0.5) => ({
  duration,
  videoWidth: 160,
  videoHeight: 90,
  removeAttribute: vi.fn(),
  load: vi.fn(),
});
const card = (id: string): Card => ({ id, name: id, kind: 'video', src: 'blob:' + id, x: 0, y: 0 });
const frame = () => ({ width: 128, height: 72, close: vi.fn() });
const makeFrame = vi.fn(async () => frame());

function deferred<T>() {
  let resolve!: (result: T) => void;
  let reject!: (error: Error) => void;
  const pending = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { pending, resolve, reject };
}

beforeEach(() => {
  media.loadVideo.mockImplementation(async () => video());
  media.seek.mockResolvedValue(undefined);
  media.canvasOf.mockReturnValue({
    getContext: () => ({
      drawImage: vi.fn(),
      getImageData: () => ({ width: 4, height: 4, data: new Uint8ClampedArray(64) }),
    }),
  });
  vi.stubGlobal('createImageBitmap', makeFrame);
});

afterEach(async () => {
  cleanup();
  await act(async () => {});
  vi.unstubAllGlobals();
});

function Viewer({ clip, scale }: { clip: Card; scale: number }) {
  const strip = useFilmstrip(clip);
  return strip ? <Frames strip={strip} from={0} duration={0.5} scale={scale} /> : null;
}

it('keeps a shared strip drawable on zoom and only closes it after the last StrictMode viewer leaves', async () => {
  const clip = card('shared');
  const bitmap = frame();
  makeFrame.mockResolvedValueOnce(bitmap);
  const drawImage = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage,
    scale: vi.fn(),
  } as unknown as CanvasRenderingContext2D);
  const first = render(<Viewer clip={clip} scale={80} />, { reactStrictMode: true });
  const second = render(<Viewer clip={clip} scale={80} />, { reactStrictMode: true });
  await waitFor(() => expect(second.container.querySelector('canvas')).toBeTruthy());
  first.unmount();
  await act(async () => {});
  drawImage.mockClear();
  second.rerender(<Viewer clip={{ ...clip }} scale={160} />);
  expect(drawImage.mock.calls[0][0]).toBe(bitmap);
  expect(bitmap.close).not.toHaveBeenCalled();
  expect(media.loadVideo).toHaveBeenCalledOnce();
  second.unmount();
  await act(async () => {});
  expect(bitmap.close).toHaveBeenCalledOnce();
});

it('never shows the disposed strip when switching A to missing media and back to A', async () => {
  const clip = card('back');
  const viewer = renderHook((source: Card) => useFilmstrip(source), { initialProps: clip });
  await waitFor(() => expect(viewer.result.current).toBeTruthy());
  const previous = viewer.result.current;
  viewer.rerender({ ...clip, missingMedia: true });
  await act(async () => {});
  viewer.rerender(clip);
  expect(viewer.result.current).toBeUndefined();
  await waitFor(() => expect(viewer.result.current).toBeTruthy());
  expect(viewer.result.current).not.toBe(previous);
});

// The second bitmap can finish the strip or leave many more seeks to skip.
it.each([1, 30])(
  'closes late bitmaps and stops sampling a %s-second clip after unmount',
  async duration => {
    const clip = card('long');
    const source = video(duration);
    media.loadVideo.mockResolvedValueOnce(source);
    const pending = deferred<ReturnType<typeof frame>>();
    const late = frame();
    const first = frame();
    makeFrame.mockResolvedValueOnce(first).mockReturnValueOnce(pending.pending);
    const viewer = renderHook(() => useFilmstrip(clip));
    await waitFor(() => expect(makeFrame).toHaveBeenCalledTimes(2));
    viewer.unmount();
    await act(async () => {});
    pending.resolve(late);
    const other = renderHook(() => useFilmstrip(card('after-long')));
    await waitFor(() => expect(other.result.current).toBeTruthy());
    expect(first.close).toHaveBeenCalledOnce();
    expect(late.close).toHaveBeenCalledOnce();
    expect(source.load).toHaveBeenCalledOnce();
    expect(makeFrame).toHaveBeenCalledTimes(3);
  },
);

it('does not let a late failure evict the replacement read for the same card', async () => {
  const clip = card('retry');
  const gate = deferred<void>();
  media.seek.mockReturnValueOnce(gate.pending);
  const old = renderHook(() => useFilmstrip(clip));
  await waitFor(() => expect(media.seek).toHaveBeenCalledOnce());
  old.unmount();
  await act(async () => {});
  const fresh = renderHook(() => useFilmstrip(clip));
  gate.reject(new Error('old seek failed'));
  await waitFor(() => expect(fresh.result.current).toBeTruthy());
  const duplicate = renderHook(() => useFilmstrip(clip));
  await waitFor(() => expect(duplicate.result.current).toBe(fresh.result.current));
  expect(media.loadVideo).toHaveBeenCalledTimes(2);
});

it('stops still detection during a seek and skips stale queued strips and analyses', async () => {
  const source = video(30);
  const gate = deferred<void>();
  media.loadVideo.mockResolvedValueOnce(source);
  media.seek.mockReturnValueOnce(gate.pending);
  const old = renderHook(() => useStillSpans(card('old')));
  await waitFor(() => expect(media.seek).toHaveBeenCalledOnce());
  const queued = renderHook(() => {
    useFilmstrip(card('unused-strip'));
    useStillSpans(card('unused-analysis'));
  });
  old.unmount();
  queued.unmount();
  await act(async () => {});
  const next = renderHook(() => useFilmstrip(card('new')));
  gate.resolve();
  await waitFor(() => expect(next.result.current).toBeTruthy());
  expect(media.loadVideo.mock.calls.map(([src]) => src)).toEqual(['blob:old', 'blob:new']);
  expect(media.seek).toHaveBeenCalledTimes(2);
  expect(source.load).toHaveBeenCalledOnce();
});

it('drops successful peaks and empty still results independently of an active filmstrip', async () => {
  const clip = card('independent');
  const fetch = vi.fn(async () => ({ arrayBuffer: async () => new ArrayBuffer(1) }));
  vi.stubGlobal('fetch', fetch);
  vi.stubGlobal(
    'OfflineAudioContext',
    class {
      async decodeAudioData() {
        return { duration: 0.5 };
      }
      createBufferSource() {
        return { connect() {}, start() {} };
      }
      async startRendering() {
        return { getChannelData: () => new Float32Array(10) };
      }
    },
  );
  const strip = renderHook(() => useFilmstrip(clip));
  const open = () =>
    renderHook(() => [useSoundPeaks(clip), useStillSpans(clip)] as const, {
      reactStrictMode: true,
    });
  const a = open();
  const b = open();
  await waitFor(() => expect(b.result.current[1]).toEqual([]));
  expect(a.result.current[0]).toHaveLength(25);
  expect(b.result.current[0]).toBe(a.result.current[0]);
  expect(b.result.current[1]).toBe(a.result.current[1]);
  expect(fetch).toHaveBeenCalledOnce();
  a.unmount();
  b.unmount();
  await act(async () => {});
  const reopened = open();
  await waitFor(() => expect(reopened.result.current[1]).toEqual([]));
  expect(reopened.result.current[0]).not.toBe(a.result.current[0]);
  expect(reopened.result.current[1]).not.toBe(a.result.current[1]);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(media.loadVideo).toHaveBeenCalledTimes(3);
  expect(strip.result.current?.frames[0].close).not.toHaveBeenCalled();
});
