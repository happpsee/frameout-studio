import { useEffect, useState } from 'react';
import type { Card } from '../../types';
import { peaks } from '../canvas/waveform';

// What the timeline draws from a card's media, worked out once per card and kept for the
// session: the loudness of its sound for the waveform, and where its picture stands still.

/** Peaks per second of sound. */
export const PEAK_RATE = 50;
const RATE = 8000;

type Span = { from: number; to: number };
const peakCache = new Map<string, Promise<Float32Array | null>>();
const stillCache = new Map<string, Promise<Span[]>>();
/** Still detection seeks through the video; one card at a time keeps the page responsive. */
let stillQueue: Promise<unknown> = Promise.resolve();

const key = (card: Card) => `${card.id}:${card.src}`;

async function readPeaks(card: Card) {
  const encoded = await (await fetch(card.src)).arrayBuffer();
  const sound = await new OfflineAudioContext(1, 1, RATE).decodeAudioData(encoded);
  const context = new OfflineAudioContext(1, Math.max(1, Math.ceil(sound.duration * RATE)), RATE);
  const node = context.createBufferSource();
  node.buffer = sound;
  node.connect(context.destination);
  node.start();
  const samples = (await context.startRendering()).getChannelData(0);
  return Float32Array.from(peaks(samples, Math.max(1, Math.round(sound.duration * PEAK_RATE))));
}

export function soundPeaks(card: Card) {
  let pending = peakCache.get(key(card));
  if (!pending) {
    pending = readPeaks(card).catch(() => null);
    peakCache.set(key(card), pending);
  }
  return pending;
}

export function stillSpans(card: Card) {
  const id = key(card);
  let pending = stillCache.get(id);
  if (!pending) {
    // Loaded on demand: the measuring code is only needed once the timeline shows a video.
    const run = stillQueue
      .then(async () => (await import('../agent/video-check')).stillParts(card))
      .catch(() => {
        // A failed dynamic import or a read error must not poison the queue or block a retry.
        stillCache.delete(id);
        return [];
      });
    stillQueue = run;
    pending = run;
    stillCache.set(id, pending);
  }
  return pending;
}

/** Frames of a video for the picture lane: one every `step` seconds, small. */
export type Filmstrip = { step: number; frames: ImageBitmap[] };
const FRAME_STEP = 0.5;
const FRAME_HEIGHT = 72;
const stripCache = new Map<string, Promise<Filmstrip | null>>();

async function readFrames(card: Card): Promise<Filmstrip | null> {
  const { loadVideo, seek } = await import('../agent/media-view');
  const video = await loadVideo(card.src);
  const frames: ImageBitmap[] = [];
  try {
    const width = Math.round((FRAME_HEIGHT * video.videoWidth) / Math.max(1, video.videoHeight));
    for (let time = 0; time < video.duration; time += FRAME_STEP) {
      await seek(video, Math.min(time, video.duration - 0.05));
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

export function filmstrip(card: Card) {
  const id = key(card);
  let pending = stripCache.get(id);
  if (!pending) {
    // Shares the one-at-a-time queue with still detection: both seek through the video.
    const run = stillQueue
      .then(() => readFrames(card))
      .catch(() => {
        stripCache.delete(id);
        return null;
      });
    stillQueue = run;
    pending = run;
    stripCache.set(id, pending);
  }
  return pending;
}

/** The card's value once worked out; undefined until then, and for cards that have none. */
function useCardValue<T>(card: Card | undefined, read: (card: Card) => Promise<T>) {
  const [value, setValue] = useState<{ key: string; value: T } | null>(null);
  const id = card && !card.missingMedia && card.kind !== 'image' ? key(card) : null;
  useEffect(() => {
    if (!id || !card) return;
    let live = true;
    void read(card).then(result => {
      if (live) setValue({ key: id, value: result });
    });
    return () => {
      live = false;
    };
    // The key stands for the card's media; the card object changes far more often.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 理由：按素材 key 缓存，卡片对象引用变化不需要重算
  }, [id]);
  return value && value.key === id ? value.value : undefined;
}

export const useSoundPeaks = (card?: Card) => useCardValue(card, soundPeaks);
export const useStillSpans = (card?: Card) =>
  useCardValue(card?.kind === 'video' ? card : undefined, stillSpans);
export const useFilmstrip = (card?: Card) =>
  useCardValue(card?.kind === 'video' ? card : undefined, filmstrip);
