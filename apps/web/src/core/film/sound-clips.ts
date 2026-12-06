import type { Card, ProjectState, Shot, SoundClip } from '../../types';
import { randomId } from '../project/random-id';

/** How long the film plays. */
export const filmLength = (sequence: Shot[]) =>
  sequence.reduce((sum, shot) => sum + shot.duration, 0);

/** Where each shot starts in the film, by shot id. */
export function shotStarts(sequence: Shot[]) {
  const starts = new Map<string, number>();
  let at = 0;
  for (const shot of sequence) {
    starts.set(shot.id, at);
    at += shot.duration;
  }
  return starts;
}

/** Where in the film a sound clip starts: under its shot's picture when it follows one. */
/** Anything placed on the film that can follow a shot's picture: a sound clip or a subtitle. */
type Placed = { at: number; follow?: { shotId: string; time: number } };

export function soundAt(clip: Placed, sequence: Shot[]) {
  const shot = clip.follow && sequence.find(item => item.id === clip.follow!.shotId);
  if (!shot) return clip.at;
  // Kept to the millisecond, so sums of shot lengths do not show as 7.1999….
  return (
    Math.round((shotStarts(sequence).get(shot.id)! + clip.follow!.time - (shot.from ?? 0)) * 1000) /
    1000
  );
}

/** Puts a clip at second `at` of the film; a following clip stays tied to its shot's picture. */
export function placeSound<T extends Placed>(clip: T, at: number, sequence: Shot[]): T {
  const shot = clip.follow && sequence.find(item => item.id === clip.follow!.shotId);
  if (!shot) return { ...clip, at: Math.max(0, at) };
  const time = at - shotStarts(sequence).get(shot.id)! + (shot.from ?? 0);
  return { ...clip, at: Math.max(0, at), follow: { shotId: shot.id, time } };
}

/** Ties a clip to the shot playing where it starts, or unties it, keeping it where it is. */
export function followShot<T extends Placed>(clip: T, follow: boolean, sequence: Shot[]): T {
  const at = soundAt(clip, sequence);
  const { follow: _old, ...free } = clip;
  if (!follow) return { ...free, at } as T;
  const starts = shotStarts(sequence);
  const shot = sequence.find(item => {
    const start = starts.get(item.id)!;
    return at >= start && at < start + item.duration;
  });
  if (!shot) throw new Error('这段声音不在任何镜头上，没法跟随');
  return placeSound({ ...free, follow: { shotId: shot.id, time: 0 } } as T, at, sequence);
}

/** Before shots leave the film, the sounds tied to them stay where they were in the film. */
export function releaseSounds(
  draft: Pick<ProjectState, 'sounds' | 'subtitles' | 'sequence'>,
  shotIds: string[],
) {
  const gone = new Set(shotIds);
  const release = <T extends Placed>(item: T) =>
    item.follow && gone.has(item.follow.shotId) ? followShot(item, false, draft.sequence) : item;
  draft.sounds = draft.sounds?.map(release);
  // Subtitles follow shots the same way.
  if (draft.subtitles) draft.subtitles = draft.subtitles.map(release);
}

const finite = (value: unknown, fallback: number) =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback;

/** Keeps a sound clip's numbers sensible: inside its source and starting inside the film. */
export function clampSound(clip: SoundClip, source?: Card): SoundClip {
  const clipLength = source?.duration && source.duration > 0 ? source.duration : Infinity;
  const from = Math.min(Math.max(0, finite(clip.from, 0)), Math.max(0, clipLength - 0.1));
  return {
    ...clip,
    from,
    length: Math.min(Math.max(0.1, finite(clip.length, 1)), clipLength - from),
    at: Math.max(0, finite(clip.at, 0)),
    mode: clip.mode === 'replace' ? 'replace' : 'mix',
    volume: Math.min(1, Math.max(0, finite(clip.volume, 1))),
    ...(clip.fadeIn ? { fadeIn: Math.max(0, finite(clip.fadeIn, 0)) } : {}),
    ...(clip.fadeOut ? { fadeOut: Math.max(0, finite(clip.fadeOut, 0)) } : {}),
  };
}

/** A card that has sound to take: a video or an audio card. */
export const hasSound = (card?: Card): card is Card =>
  card?.kind === 'video' || card?.kind === 'audio';

/**
 * How loud a clip plays `into` seconds after it starts, as a share of its volume: rising over
 * its fade-in and falling over its fade-out.
 */
export function fadeGain(clip: Pick<SoundClip, 'length' | 'fadeIn' | 'fadeOut'>, into: number) {
  let gain = 1;
  if (clip.fadeIn && into < clip.fadeIn) gain = Math.max(0, into / clip.fadeIn);
  const left = clip.length - into;
  if (clip.fadeOut && left < clip.fadeOut) gain = Math.min(gain, Math.max(0, left / clip.fadeOut));
  return gain;
}

/** Takes a card's sound onto the film: all of it, mixed over the film from its start. */
export function addSound(draft: ProjectState, card: Card) {
  if (!hasSound(card)) return null;
  const clip = clampSound(
    {
      id: `s-${randomId()}`,
      cardId: card.id,
      from: 0,
      length: card.duration ?? 5,
      at: 0,
      mode: 'mix',
      volume: 1,
    },
    card,
  );
  (draft.sounds ??= []).push(clip);
  return clip.id;
}

/** Sound clips that still have their card; the rest are dropped on save and load. */
export function restoreSounds(input: unknown, cards: Card[]): SoundClip[] {
  if (!Array.isArray(input)) return [];
  return input.flatMap(raw => {
    if (!raw || typeof raw.id !== 'string' || typeof raw.cardId !== 'string') return [];
    const source = cards.find(card => card.id === raw.cardId);
    if (!hasSound(source)) return [];
    const { id, cardId, from, length, at, mode, volume, follow, fadeIn, fadeOut } =
      raw as SoundClip;
    const clip = clampSound(
      {
        id,
        cardId,
        from,
        length,
        at,
        mode,
        volume,
        fadeIn,
        fadeOut,
        ...(raw.narration === true && { narration: true }),
        ...(raw.line === true && { line: true }),
      },
      source,
    );
    return [
      follow && typeof follow.shotId === 'string' && Number.isFinite(follow.time)
        ? { ...clip, follow: { shotId: follow.shotId, time: follow.time } }
        : clip,
    ];
  });
}

/**
 * The parts of the sound clips that fall in the film between `start` and `end` seconds:
 * where in that span each lands (`offset`), which second of its video it starts from
 * (`from`), and how long it runs. Used shot by shot when the film is exported.
 */
export function soundsBetween(sounds: SoundClip[], start: number, end: number) {
  return sounds.flatMap(clip => {
    const begin = Math.max(start, clip.at);
    const finish = Math.min(end, clip.at + clip.length);
    if (finish <= begin) return [];
    return [
      {
        clip,
        offset: begin - start,
        from: clip.from + (begin - clip.at),
        length: finish - begin,
        /** How far into the clip this part starts, for its fades. */
        into: begin - clip.at,
      },
    ];
  });
}

/** What a drag on the sound track does: move the clip, or pull its start or end edge. */
export type SoundDrag = 'move' | 'start' | 'end';

/**
 * The clip after dragging by `delta` seconds from where it was (`start`). Pulling the start
 * edge keeps the sound under the same moment of the film: it trims the beginning of the clip.
 */
export function dragSound(start: SoundClip, kind: SoundDrag, delta: number): SoundClip {
  if (kind === 'move') return { ...start, at: Math.max(0, start.at + delta) };
  if (kind === 'end') return { ...start, length: Math.max(0.1, start.length + delta) };
  const shift = Math.min(Math.max(delta, -start.from, -start.at), start.length - 0.1);
  return {
    ...start,
    at: start.at + shift,
    from: start.from + shift,
    length: start.length - shift,
  };
}
