import type { Card, ProjectState, Shot, SoundClip } from '../../types';
import { MIN_SHOT } from './film-commands';
import { clampSound, dragSound, placeSound, shotStarts, soundAt } from './sound-clips';
import { snapTime } from './timeline-snap';

// What dragging on the film timeline does, worked out from where the drag started (as BeefTV
// does: always from the snapshot, never "current value + this move", so nothing drifts).

export type ShotEdge = 'start' | 'end';
type Snap = { pixelsPerSecond: number; enabled: boolean; targets: number[] };

const millis = (seconds: number) => Math.round(seconds * 1000) / 1000;

/** Every cut in the film and the playhead: where dragged edges snap to. */
export function snapTargets(
  project: Pick<ProjectState, 'sequence' | 'sounds' | 'subtitles'>,
  playhead: number,
) {
  const targets = [0, playhead];
  for (const [id, start] of shotStarts(project.sequence)) {
    targets.push(start, start + project.sequence.find(shot => shot.id === id)!.duration);
  }
  for (const clip of [...(project.sounds ?? []), ...(project.subtitles ?? [])]) {
    const at = soundAt(clip, project.sequence);
    targets.push(at, at + clip.length);
  }
  return targets;
}

/**
 * A shot after pulling one of its edges by `delta` seconds. Pulling the start trims the
 * beginning of its card (the shot starts later in the card); pulling the end changes how long
 * it plays. Neither reaches past the card, nor below the shortest shot.
 */
export function trimShotEdge(
  start: Shot,
  shotStart: number,
  card: Card | undefined,
  edge: ShotEdge,
  delta: number,
  snap: Snap,
): { from: number; duration: number } {
  const from = start.from ?? 0;
  const length = card?.kind === 'video' && card.duration ? card.duration : Infinity;
  if (edge === 'end') {
    const end = snapTime(shotStart + start.duration + delta, snap.targets, snap) - shotStart;
    return { from, duration: millis(Math.min(Math.max(MIN_SHOT, end), length - from, 15)) };
  }
  // The start edge stays where it is in the film: only what the shot shows changes.
  const shift = Math.min(Math.max(delta, -from), start.duration - MIN_SHOT);
  return { from: millis(from + shift), duration: millis(start.duration - shift) };
}

/** Where a shot dragged to `center` seconds should go: the place whose middle is nearest. */
export function dropIndex(sequence: Shot[], id: string, center: number) {
  const others = sequence.filter(shot => shot.id !== id);
  let at = 0;
  for (let index = 0; index < others.length; index++) {
    if (center < at + others[index].duration / 2) return index;
    at += others[index].duration;
  }
  return others.length;
}

/** A sound clip after a drag of `delta` seconds, snapped, kept on its shot when it follows one. */
export function dragSoundClip(
  start: SoundClip,
  kind: 'move' | 'start' | 'end',
  delta: number,
  project: Pick<ProjectState, 'sequence' | 'cards'>,
  snap: Snap,
): SoundClip {
  const at = soundAt(start, project.sequence);
  const free = dragSound({ ...start, at }, kind, delta);
  let next = free;
  if (kind === 'move') {
    // Either edge may snap; the one that comes closer wins.
    const head = snapTime(free.at, snap.targets, snap);
    const tail = snapTime(free.at + free.length, snap.targets, snap) - free.length;
    next = { ...free, at: Math.abs(head - free.at) <= Math.abs(tail - free.at) ? head : tail };
  } else if (kind === 'end') {
    next = { ...free, length: snapTime(free.at + free.length, snap.targets, snap) - free.at };
  }
  const card = project.cards.find(item => item.id === start.cardId);
  return clampSound(placeSound(next, next.at, project.sequence), card);
}
