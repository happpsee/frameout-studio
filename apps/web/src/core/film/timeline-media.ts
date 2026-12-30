import { useEffect, useMemo, useState } from 'react';
import type { Card, Shot } from '../../types';
import { peaks } from '../canvas/waveform';

/** Peaks per second of sound. */
export const PEAK_RATE = 50;
const RATE = 8000;

type Span = { from: number; to: number };
type Cut = Pick<Shot, 'from' | 'duration'>;
const key = (card: Card, range?: Span) =>
  `${range?.from ?? ''}:${range?.to ?? ''}:${card.id}:${card.src}`;

// Neighbouring edits can reuse a strip. A second of overlap on both sides keeps
// still detection accurate at the cut, even if the shot straddles two blocks.
function sampleWindow(card?: Card, shot?: Cut): Span | undefined {
  if (!shot || (card?.duration && card.duration <= 30)) return;
  const from = shot.from ?? 0;
  const block = 5;
  return {
    from: Math.max(0, Math.floor(from / block) * block - 1),
    to: Math.ceil((from + shot.duration) / block) * block + 1.25,
  };
}

/** A shot, the inspector and the trim dialog can all be looking at the same card. */
function mediaCache<T>(
  read: (card: Card, signal: AbortSignal, range?: Span) => Promise<T>,
  fallback: () => T,
  dispose?: (value: T) => void,
) {
  const entries = new Map<
    string,
    { pending: Promise<T>; users: number; controller: AbortController }
  >();

  function get(card: Card, range?: Span) {
    const id = key(card, range);
    const found = entries.get(id);
    if (found) return found;
    const controller = new AbortController();
    const pending: Promise<T> = read(card, controller.signal, range).catch(() => {
      // A new read may already be in progress after reopening the same card.
      if (entries.get(id)?.pending === pending) entries.delete(id);
      return fallback();
    });
    const entry = { pending, users: 0, controller };
    entries.set(id, entry);
    return entry;
  }

  function acquire(card: Card, range?: Span) {
    const id = key(card, range);
    const entry = get(card, range);
    entry.users++;
    return {
      pending: entry.pending,
      release() {
        if (--entry.users) return;
        // StrictMode and moves between shots can immediately attach another viewer.
        queueMicrotask(() => {
          if (entry.users || entries.get(id) !== entry) return;
          entries.delete(id);
          entry.controller.abort();
          if (dispose) void entry.pending.then(dispose);
        });
      },
    };
  }
  return { read: (card: Card) => get(card).pending, acquire };
}

/** Both video readers seek. Serialize them without retaining the last strip on the queue. */
let seekQueue = Promise.resolve();
function queued<T>(signal: AbortSignal, read: () => Promise<T>) {
  const pending = seekQueue.then(() => {
    signal.throwIfAborted();
    return read();
  });
  seekQueue = pending.then(
    () => undefined,
    () => undefined,
  );
  return pending;
}

async function readPeaks(card: Card, signal: AbortSignal) {
  const encoded = await (await fetch(card.src, { signal })).arrayBuffer();
  signal.throwIfAborted();
  const sound = await new OfflineAudioContext(1, 1, RATE).decodeAudioData(encoded);
  signal.throwIfAborted();
  const context = new OfflineAudioContext(1, Math.max(1, Math.ceil(sound.duration * RATE)), RATE);
  const node = context.createBufferSource();
  node.buffer = sound;
  node.connect(context.destination);
  node.start();
  const samples = (await context.startRendering()).getChannelData(0);
  signal.throwIfAborted();
  return Float32Array.from(peaks(samples, Math.max(1, Math.round(sound.duration * PEAK_RATE))));
}

/** Frames of a video for the picture lane: one every `step` seconds, small. */
export type Filmstrip = { offset: number; step: number; frames: ImageBitmap[] };
const MAX_FRAMES = 320;
const FRAME_STEP = 0.5;
const FRAME_HEIGHT = 72;

async function readFrames(card: Card, signal: AbortSignal, range?: Span): Promise<Filmstrip> {
  const { loadVideo, seek } = await import('../agent/media-view');
  signal.throwIfAborted();
  const video = await loadVideo(card.src);
  const frames: ImageBitmap[] = [];
  try {
    const width = Math.max(1, Math.round((FRAME_HEIGHT * video.videoWidth) / video.videoHeight));
    const offset = Math.min(range?.from ?? 0, Math.max(0, video.duration - 0.05));
    const length = Math.min(range?.to ?? video.duration, video.duration) - offset;
    const step = Math.max(FRAME_STEP, length / MAX_FRAMES);
    const count = Math.min(MAX_FRAMES, Math.ceil(length / step));
    for (let i = 0; i < count; i++) {
      signal.throwIfAborted();
      await seek(video, offset + i * step);
      signal.throwIfAborted();
      frames.push(
        await createImageBitmap(video, { resizeWidth: width, resizeHeight: FRAME_HEIGHT }),
      );
    }
    return { offset, step, frames };
  } catch (error) {
    for (const frame of frames) frame.close();
    throw error;
  } finally {
    video.removeAttribute('src');
    video.load();
  }
}

const peakCache = mediaCache<Float32Array | null>(readPeaks, () => null);
const stillCache = mediaCache<Span[]>(
  (card, signal, range) =>
    queued(signal, async () => {
      const { stillParts } = await import('../agent/video-check');
      signal.throwIfAborted();
      return stillParts(card, signal, range);
    }),
  () => [],
);
const stripCache = mediaCache<Filmstrip | null>(
  (card, signal, range) => queued(signal, () => readFrames(card, signal, range)),
  () => null,
  strip => strip?.frames.forEach(frame => frame.close()),
);

export const soundPeaks = peakCache.read;
export const stillSpans = stillCache.read;
export const filmstrip = stripCache.read;

/** The card's value once worked out; undefined until then, and for cards that have none. */
function useCardValue<T>(
  card: Card | undefined,
  cache: ReturnType<typeof mediaCache<T>>,
  range?: Span,
) {
  const id = card && !card.missingMedia && card.kind !== 'image' ? key(card, range) : null;
  // Returning A → B → A must never show A's closed frames from the first visit.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- 理由：按素材 key 缓存，卡片对象引用变化不需要重算
  const request = useMemo(() => (id && card ? { card, range } : null), [id]);
  const [value, setValue] = useState<{ request: typeof request; result: T } | null>(null);
  useEffect(() => {
    setValue(null);
    if (!request) return;
    const { pending, release } = cache.acquire(request.card, request.range);
    let live = true;
    void pending.then(result => {
      if (live) setValue({ request, result });
    });
    return () => {
      live = false;
      release();
    };
  }, [request, cache]);
  return value?.request === request ? value.result : undefined;
}

export const useSoundPeaks = (card?: Card) => useCardValue(card, peakCache);
export const useStillSpans = (card?: Card, shot?: Cut) =>
  useCardValue(card?.kind === 'video' ? card : undefined, stillCache, sampleWindow(card, shot));
export function useFilmstrip(card?: Card, shot?: Cut) {
  const from = shot?.from ?? 0;
  // A flash shorter than the sample interval may lie between two cached frames.
  const range =
    shot && shot.duration < FRAME_STEP
      ? { from, to: from + shot.duration }
      : sampleWindow(card, shot);
  return useCardValue(card?.kind === 'video' ? card : undefined, stripCache, range);
}
