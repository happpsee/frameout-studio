import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { loadVideo, seek } from './media-view';

function videoFixture(duration = 3, width = 1280) {
  const video = document.createElement('video');
  Object.defineProperties(video, {
    duration: { value: duration },
    videoWidth: { value: width },
    videoHeight: { value: 720 },
    readyState: { value: 2 },
  });
  const load = vi.spyOn(video, 'load').mockImplementation(() => {});
  vi.spyOn(document, 'createElement').mockReturnValue(video);
  return { video, load };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

// Observe unresolved reads without making the test depend on a wall-clock timeout.
async function outcome(task: Promise<unknown>, ms = 0) {
  const settled = task.then(
    () => 'ok',
    (error: Error) => error.message,
  );
  await vi.advanceTimersByTimeAsync(ms);
  return Promise.race([settled, Promise.resolve('still waiting')]);
}

it('abandons a stalled video, releases the element and ignores a late frame', async () => {
  const { video, load } = videoFixture();
  const task = loadVideo('blob:unfinished');
  expect(await outcome(task, 30000)).toContain('超时');
  video.dispatchEvent(new Event('loadeddata'));
  expect(video.hasAttribute('src')).toBe(false);
  expect(load).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it.each(['error', 'abort'])('stops waiting for a frame after a media %s', async type => {
  const { video } = videoFixture();
  const task = seek(video, 1);
  video.dispatchEvent(new Event(type));
  expect(await outcome(task)).toContain('视频');
  expect(vi.getTimerCount()).toBe(0);
});

it('can move past a seek that never finishes', async () => {
  const { video } = videoFixture();
  expect(await outcome(seek(video, 1), 30000)).toContain('超时');
  expect(vi.getTimerCount()).toBe(0);
});

it.each([
  [Infinity, 1280],
  [Number.NaN, 1280],
  [0, 1280],
  [1, 0],
])('rejects an unusable picture (%s s, width %s) before sampling', async (duration, width) => {
  const { video, load } = videoFixture(duration, width);
  const task = loadVideo('blob:invalid');
  video.dispatchEvent(new Event('loadeddata'));
  expect(await outcome(task)).toContain('视频');
  expect(load).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it('uses a decoded current frame and keeps later seek and error handlers independent', async () => {
  const { video, load } = videoFixture();
  const task = loadVideo('blob:ok');
  video.dispatchEvent(new Event('loadeddata'));
  expect(await task).toBe(video);
  expect(await outcome(seek(video, 0))).toBe('ok');
  const last = seek(video, 8);
  expect(video.currentTime).toBeCloseTo(2.95);
  video.dispatchEvent(new Event('seeked'));
  await last;
  expect(vi.getTimerCount()).toBe(0);
  expect(load).not.toHaveBeenCalled();
});

it('releases the element when the first frame fails to decode', async () => {
  const { video, load } = videoFixture();
  const task = loadVideo('blob:bad');
  video.dispatchEvent(new Event('error'));
  expect(await outcome(task)).toContain('视频');
  expect(load).toHaveBeenCalledOnce();
  expect(video.hasAttribute('src')).toBe(false);
});
