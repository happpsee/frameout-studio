import { useEffect, useMemo, useState } from 'react';
import type { Card } from '../../types';
import { peaks } from '../canvas/waveform';

/** Peaks per second of sound. */
export const PEAK_RATE = 50;
const RATE = 8000;

type Span = { from: number; to: number };
const key = (card: Card) => `${card.id}:${card.src}`;

/** A shot, the inspector and the trim dialog can all be looking at the same card. */
function mediaCache<T>(
  read: (card: Card, signal: AbortSignal) => Promise<T>,
  fallback: () => T,
  dispose?: (value: T) => void,
) {
  const entries = new Map<
    string,
    { pending: Promise<T>; users: number; controller: AbortController }
  >();

  function get(card: Card) {
    const id = key(card);
    const found = entries.get(id);
    if (found) return found;
    const controller = new AbortController();
    const pending: Promise<T> = read(card, controller.signal).catch(() => {
      // A new read may already be in progress after reopening the same card.
      if (entries.get(id)?.pending === pending) entries.delete(id);
      return fallback();
    });
    const entry = { pending, users: 0, controller };
    entries.set(id, entry);
    return entry;
  }

  function acquire(card: Card) {
    const id = key(card);
    const entry = get(card);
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
export type Filmstrip = { step: number; frames: ImageBitmap[] };
const FRAME_STEP = 0.5;
const FRAME_HEIGHT = 72;

async function readFrames(card: Card, signal: AbortSignal): Promise<Filmstrip> {
  const { loadVideo, seek } = await import('../agent/media-view');
  signal.throwIfAborted();
  const video = await loadVideo(card.src);
  const frames: ImageBitmap[] = [];
  try {
    const width = Math.round((FRAME_HEIGHT * video.videoWidth) / Math.max(1, video.videoHeight));
    for (let time = 0; time < video.duration; time += FRAME_STEP) {
      signal.throwIfAborted();
      await seek(video, Math.min(time, video.duration - 0.05));
      signal.throwIfAborted();
      frames.push(
        await createImageBitmap(video, { resizeWidth: width, resizeHeight: FRAME_HEIGHT }),
      );
    }
    return { step: FRAME_STEP, frames };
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
  (card, signal) =>
    queued(signal, async () => {
      const { stillParts } = await import('../agent/video-check');
      signal.throwIfAborted();
      return stillParts(card, signal);
    }),
  () => [],
);
const stripCache = mediaCache<Filmstrip | null>(
  (card, signal) => queued(signal, () => readFrames(card, signal)),
  () => null,
  strip => strip?.frames.forEach(frame => frame.close()),
);

export const soundPeaks = peakCache.read;
export const stillSpans = stillCache.read;
export const filmstrip = stripCache.read;

/** The card's value once worked out; undefined until then, and for cards that have none. */
function useCardValue<T>(card: Card | undefined, cache: ReturnType<typeof mediaCache<T>>) {
  const id = card && !card.missingMedia && card.kind !== 'image' ? key(card) : null;
  // Returning A → B → A must never show A's closed frames from the first visit.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- 理由：按素材 key 缓存，卡片对象引用变化不需要重算
  const request = useMemo(() => (id && card ? { card } : null), [id]);
  const [value, setValue] = useState<{ request: typeof request; result: T } | null>(null);
  useEffect(() => {
    setValue(null);
    if (!request) return;
    const { pending, release } = cache.acquire(request.card);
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
export const useStillSpans = (card?: Card) =>
  useCardValue(card?.kind === 'video' ? card : undefined, stillCache);
export const useFilmstrip = (card?: Card) =>
  useCardValue(card?.kind === 'video' ? card : undefined, stripCache);
