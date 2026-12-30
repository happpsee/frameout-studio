import { act, cleanup, render, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Card } from '../../types';
import { ShotInspector } from './TimelineInspector';
import { initialState } from '../project/project';
import { Inspector } from './TimelinePanels';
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

it('samples near a late shot, keeps source times and shares the cache between adjacent edits', async () => {
  const clip = { ...card('long-take'), duration: 3600 };
  media.loadVideo.mockImplementation(async () => video(clip.duration));
  const useShotMedia = (from: number) => {
    const shot = { from, duration: 3 };
    return { strip: useFilmstrip(clip, shot), stills: useStillSpans(clip, shot) };
  };
  const first = renderHook(useShotMedia, { initialProps: 3586 });
  await waitFor(() => expect(first.result.current.stills).toBeDefined());
  const { strip, stills } = first.result.current;
  expect(strip?.frames.length).toBeLessThan(50);
  expect(strip?.step).toBe(0.5);
  expect(strip!.offset).toBeGreaterThan(3570);
  expect(stills).toHaveLength(1);
  expect(stills![0].from).toBeLessThanOrEqual(3585);
  expect(stills![0].to).toBeGreaterThanOrEqual(3589);
  expect(media.seek.mock.calls.every(([, time]) => time > 3570 && time < 3600)).toBe(true);
  const duplicate = renderHook(useShotMedia, { initialProps: 3586.2 });
  await waitFor(() => expect(duplicate.result.current.strip).toBe(strip));
  expect(duplicate.result.current.stills).toBe(stills);
  expect(media.loadVideo).toHaveBeenCalledTimes(2);
  first.rerender(42);
  expect(first.result.current.strip).toBeUndefined();
  await waitFor(() => expect(first.result.current.stills).toBeDefined());
  expect(first.result.current.stills![0].to).toBeLessThan(60);
  expect(first.result.current.strip).not.toBe(strip);
  expect(strip!.frames[0].close).not.toHaveBeenCalled();
  duplicate.unmount();
  await waitFor(() => expect(strip!.frames[0].close).toHaveBeenCalledOnce());
});

it('bounds a full trim strip while retaining samples near the end of a long source', async () => {
  media.loadVideo.mockResolvedValueOnce(video(3600));
  const viewer = renderHook(() => useFilmstrip(card('overview')));
  await waitFor(() => expect(viewer.result.current).toBeTruthy());
  const strip = viewer.result.current!;
  expect(strip.frames.length).toBeLessThanOrEqual(320);
  expect(strip.frames.length * strip.step).toBeCloseTo(3600);
  expect(media.seek.mock.calls.at(-1)![1]).toBeGreaterThan(3580);
});

it('uses the visible part of a narrow tile instead of a frame several seconds after the cut', () => {
  const drawImage = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage,
    scale: vi.fn(),
  } as unknown as CanvasRenderingContext2D);
  const strip = {
    frames: Array.from({ length: 24 }, frame) as unknown as ImageBitmap[],
    step: 0.5,
    offset: 200,
  };
  const view = render(<Frames strip={strip} from={202} duration={0.5} scale={6} />);
  expect(drawImage.mock.calls[0][0]).toBe(strip.frames[4]);
  view.rerender(<Frames strip={strip} from={202.1} duration={0.5} scale={6} />);
  expect(drawImage.mock.calls[1][0]).toBe(strip.frames[5]);
});

it('limits suggested still removal to the current shot and never lengthens a short shot', async () => {
  const clip = { ...card('held'), duration: 300 };
  media.loadVideo.mockImplementation(async () => video(clip.duration));
  const trim = vi.fn();
  const actions = {
    trim,
    hold: vi.fn(),
    fades: vi.fn(),
    cut: vi.fn(),
    volume: vi.fn(),
    move: vi.fn(),
    remove: vi.fn(),
    preview: vi.fn(),
  };
  const view = (duration: number) => (
    <ShotInspector
      card={clip}
      shot={{ id: 's', cardId: clip.id, from: 200, duration }}
      number={1}
      count={1}
      start={0}
      actions={actions}
    />
  );
  const inspector = render(view(3));
  const head = await inspector.findByText(/剪掉开头定格/);
  const tail = inspector.getByText(/剪掉结尾定格/);
  expect(head.textContent).toContain('2.5');
  expect(tail.textContent).toContain('2.5');
  head.click();
  expect(trim).toHaveBeenCalledWith({ from: 202.5, duration: 0.5, hold: false });
  tail.click();
  expect(trim).toHaveBeenLastCalledWith({ duration: 0.5 });
  inspector.rerender(view(0.2));
  expect(inspector.queryByText(/剪掉/)).toBeNull();
});

it('takes a dedicated frame when a short shot falls between two regular samples', async () => {
  const clip = { ...card('flash'), duration: 5 };
  media.loadVideo.mockResolvedValueOnce(video(5));
  const view = renderHook(() => useFilmstrip(clip, { from: 1.1, duration: 0.1 }));
  await waitFor(() => expect(view.result.current).toBeTruthy());
  expect(view.result.current!.offset).toBeCloseTo(1.1);
  expect(view.result.current!.frames).toHaveLength(1);
});

it('keeps a deliberate end hold when trimming the still head of a shot', async () => {
  const clip = { ...card('freeze'), duration: 300 };
  media.loadVideo.mockImplementation(async () => video(clip.duration));
  const shot = { id: 's', cardId: clip.id, from: 298, duration: 3 };
  const project = { ...initialState(), cards: [clip], sequence: [shot] };
  const errors: unknown[] = [];
  const inspector = render(
    <Inspector
      project={project}
      pick={{ kind: 'shot', id: 's' }}
      commit={recipe => {
        try {
          recipe(project);
        } catch (error) {
          errors.push(error);
        }
      }}
      onPreview={vi.fn()}
      setPick={vi.fn()}
    />,
  );
  (await inspector.findByText(/剪掉开头定格/)).click();
  expect(errors).toEqual([]);
  expect(shot.from).toBe(299.75);
  expect(shot.from + shot.duration).toBe(301);
});
