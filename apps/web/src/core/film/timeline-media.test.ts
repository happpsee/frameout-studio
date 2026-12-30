import { afterEach, expect, it, vi } from 'vitest';
import type { Card } from '../../types';
import { filmstrip, stillSpans } from './timeline-media';

const media = vi.hoisted(() => ({ loadVideo: vi.fn(), seek: vi.fn(), stillParts: vi.fn() }));
vi.mock('../agent/media-view', () => media);
vi.mock('../agent/video-check', () => ({ stillParts: media.stillParts }));
const card = (id: string): Card => ({ id, name: id, kind: 'video', src: 'blob:' + id, x: 0, y: 0 });
afterEach(() => vi.unstubAllGlobals());

it('closes partial frames, lets the next video through and retries failed reads on reopen', async () => {
  const close = vi.fn();
  const load = vi.fn();
  const video = { duration: 1, videoWidth: 100, videoHeight: 70, removeAttribute: vi.fn(), load };
  media.loadVideo.mockResolvedValue(video);
  media.seek.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('decode'));
  vi.stubGlobal(
    'createImageBitmap',
    vi.fn(async () => ({ close })),
  );
  const broken = card('broken');
  const pending = filmstrip(broken);
  const next = filmstrip(card('second'));
  expect(await pending).toBeNull();
  const complete = await next;
  expect(complete?.frames).toHaveLength(2);
  expect(close).toHaveBeenCalledOnce();
  expect(load).toHaveBeenCalledTimes(2);
  expect((await filmstrip(broken))?.frames).toHaveLength(2);
  expect(await filmstrip(card('second'))).toBe(complete);
});

it('distinguishes a failed still analysis from a valid cached empty result', async () => {
  media.stillParts.mockRejectedValueOnce(new Error('unavailable')).mockResolvedValue([]);
  const clip = card('waiting');
  expect(await stillSpans(clip)).toEqual([]);
  expect(await stillSpans(clip)).toEqual([]);
  expect(await stillSpans(clip)).toEqual([]);
  expect(media.stillParts).toHaveBeenCalledTimes(2);
});

it('keeps the frame queue usable after the analysis module fails to load', async () => {
  vi.resetModules();
  vi.doMock('../agent/video-check', () => {
    throw new Error('module unavailable');
  });
  try {
    const timeline = await import('./timeline-media');
    media.loadVideo.mockResolvedValue({
      duration: 0.5,
      videoWidth: 100,
      videoHeight: 70,
      removeAttribute: vi.fn(),
      load: vi.fn(),
    });
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async () => ({ close: vi.fn() })),
    );
    const parts = timeline.stillSpans(card('first'));
    const strip = timeline.filmstrip(card('next'));
    expect(await parts).toEqual([]);
    expect((await strip)?.frames).toHaveLength(1);
  } finally {
    vi.doUnmock('../agent/video-check');
    vi.resetModules();
  }
});
