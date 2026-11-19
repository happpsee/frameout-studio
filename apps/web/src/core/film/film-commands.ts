// Edits to the film's shots, ported from BeefTV's timeline command layer
// (reference/BeefTV/web/src/lib/timeline/editor-commands.ts): each check refuses the whole edit
// instead of applying part of it, and the same functions serve the bottom film strip, the agent's
// edit_project and undo (one update is one undo step).
import type { ProjectState, Shot } from '../../types';
import { randomId } from '../project/random-id';
import { releaseSounds } from './sound-clips';

/** No shot is shorter than this, and a split must leave this much on each side. */
export const MIN_SHOT = 0.1;
const MAX_SHOT = 15;

function fail(op: string, message: string): never {
  throw new Error(`${op}：${message}`);
}

function shotOrThrow(op: string, draft: ProjectState, id: string) {
  const shot = draft.sequence.find(item => item.id === id);
  if (!shot) fail(op, `成片里没有镜头 ${id}`);
  return shot;
}

/** How long the shot's card is, when known: a trim may not reach past its end. */
function sourceLength(draft: ProjectState, shot: Shot) {
  const card = draft.cards.find(item => item.id === shot.cardId);
  return card?.kind === 'video' && card.duration && card.duration > 0 ? card.duration : undefined;
}

/** Times are kept to the millisecond, so a split does not leave 0.8359999 behind. */
const millis = (seconds: number) => Math.round(seconds * 1000) / 1000;

const finite = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

/**
 * Trims a shot: `from` is where in its card it starts, `duration` how long it plays.
 * An image card has no length, so only its duration applies.
 */
export function trimShot(
  draft: ProjectState,
  {
    id,
    from,
    duration,
    hold = false,
  }: {
    id: string;
    from?: number;
    duration?: number;
    /** Lets the shot run past the end of its video, holding the last frame. */
    hold?: boolean;
  },
) {
  const shot = shotOrThrow('裁剪镜头', draft, id);
  const nextFrom = from ?? shot.from ?? 0;
  const nextDuration = duration ?? shot.duration;
  if (!finite(nextFrom) || nextFrom < 0) fail('裁剪镜头', '起点需为不小于 0 的数字');
  if (!finite(nextDuration) || nextDuration < MIN_SHOT || nextDuration > MAX_SHOT)
    fail('裁剪镜头', `时长需在 ${MIN_SHOT}–${MAX_SHOT} 秒之间`);
  const length = sourceLength(draft, shot);
  if (length !== undefined && nextFrom > length - MIN_SHOT)
    fail('裁剪镜头', `起点超出了素材长度（${Math.round(length * 100) / 100} 秒）`);
  if (!hold && length !== undefined && nextFrom + nextDuration > length + 0.01)
    fail('裁剪镜头', `起点加时长超出了素材长度（${Math.round(length * 100) / 100} 秒）`);
  shot.duration = nextDuration;
  if (nextFrom > 0) shot.from = nextFrom;
  else delete shot.from;
}

/**
 * Splits a shot `at` seconds into it: the first part keeps the shot, the second becomes a new
 * shot right after it that starts where the first ends. Returns the new shot's id.
 */
export function splitShot(draft: ProjectState, { id, at }: { id: string; at: number }) {
  const shot = shotOrThrow('拆分镜头', draft, id);
  if (!finite(at) || at < MIN_SHOT || at > shot.duration - MIN_SHOT)
    fail('拆分镜头', `拆分点需在镜头内部，离两头至少 ${MIN_SHOT} 秒`);
  const right: Shot = {
    ...shot,
    id: `f-${randomId()}`,
    duration: millis(shot.duration - at),
    from: millis((shot.from ?? 0) + at),
  };
  shot.duration = at;
  draft.sequence.splice(draft.sequence.indexOf(shot) + 1, 0, right);
  // A sound tied to a moment in the second part now follows that part.
  for (const clip of [...(draft.sounds ?? []), ...(draft.subtitles ?? [])])
    if (clip.follow?.shotId === id && clip.follow.time >= right.from! - 0.001)
      clip.follow = { ...clip.follow, shotId: right.id };
  // Fades belong to the shot's start and end: the first part keeps the fade-in, the second the fade-out.
  delete shot.fadeOut;
  delete right.fadeIn;
  return right.id;
}

/** Sets how loud a shot's own sound plays, 0 (muted) to 1. */
export function setShotVolume(draft: ProjectState, { id, volume }: { id: string; volume: number }) {
  const shot = shotOrThrow('镜头音量', draft, id);
  if (!finite(volume) || volume < 0 || volume > 1) fail('镜头音量', '音量需在 0–1 之间');
  if (volume < 1) shot.volume = volume;
  else delete shot.volume;
}

/** How long a shot fades up from black and down to black; 0 for none. */
export function setShotFades(
  draft: ProjectState,
  { id, fadeIn, fadeOut }: { id: string; fadeIn?: number; fadeOut?: number },
) {
  const shot = shotOrThrow('镜头淡入淡出', draft, id);
  for (const [key, value] of [
    ['fadeIn', fadeIn],
    ['fadeOut', fadeOut],
  ] as const) {
    if (value === undefined) continue;
    if (!finite(value) || value < 0 || value > shot.duration)
      fail('镜头淡入淡出', '淡入淡出时长需在 0 到镜头时长之间');
    if (value > 0) shot[key] = millis(value);
    else delete shot[key];
  }
}

/**
 * Cuts a stretch out of the middle of a shot, from `start` to `end` seconds into it: the shot
 * becomes two, with what was between taken out of the film. Sounds stay with their picture.
 */
export function cutFromShot(
  draft: ProjectState,
  { id, start, end }: { id: string; start: number; end: number },
) {
  const middle = splitShot(draft, { id, at: start });
  splitShot(draft, { id: middle, at: end - start });
  removeShots(draft, [middle]);
}

/** Takes shots out of the film; sounds tied to them stay where they were. */
export function removeShots(draft: ProjectState, ids: string[]) {
  for (const id of ids) shotOrThrow('移出镜头', draft, id);
  releaseSounds(draft, ids);
  draft.sequence = draft.sequence.filter(shot => !ids.includes(shot.id));
}

/** Moves a shot to place `index` in the film; sounds tied to it move with it. */
export function moveShot(draft: ProjectState, { id, index }: { id: string; index: number }) {
  const shot = shotOrThrow('移动镜头', draft, id);
  if (!Number.isInteger(index) || index < 0 || index >= draft.sequence.length)
    fail('移动镜头', '位置超出成片');
  draft.sequence.splice(draft.sequence.indexOf(shot), 1);
  draft.sequence.splice(index, 0, shot);
}
