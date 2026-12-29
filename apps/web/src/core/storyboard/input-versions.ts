// Small change indicators, not copies of the world library in every card. Compare content,
// not edit times: putting a line or description back also clears the warning.
import type { Card } from '../../types';
import type { BoardShot } from '../production/book';
import { updateCrc } from '../project/checksum';
import type { AssetLook, WorldAsset, WorldLibrary } from '../world/world-library';

const encoder = new TextEncoder();
export const version = (value: unknown) =>
  ~updateCrc(-1, encoder.encode(JSON.stringify(value))) >>> 0;
export const isVersion = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 0xffffffff;

export function lookVersion(asset: WorldAsset, look: AssetLook) {
  return version([
    asset.description.trim(),
    look.description.trim(),
    look.images.map(image => [image.view, image.mediaId]),
  ]);
}

/** Older cards have the look id but no version. Keep the look's value before its first edit,
 * even when those projects are closed. Never rewrite other projects to mark their shots. */
export function editWithLookHistory(library: WorldLibrary, change: (draft: WorldLibrary) => void) {
  const before = new Map<string, number>();
  for (const asset of library.assets)
    for (const look of asset.looks)
      before.set(
        JSON.stringify([asset.id, look.id]),
        look.originalVersion ?? lookVersion(asset, look),
      );
  change(library);
  for (const asset of library.assets)
    for (const look of asset.looks) {
      const previous = before.get(JSON.stringify([asset.id, look.id]));
      if (previous !== undefined && previous !== lookVersion(asset, look))
        look.originalVersion = previous;
    }
}

// AI storyboard frames hold their own line. Production board shots live in their episode,
// independently of a plan or the order in which the cards were made.
export type ShotLine =
  { frameId: string; revision: number } | { episodeId: string; shotId: string; revision: number };

export function readShotLine(raw: unknown): ShotLine | undefined {
  if (!raw || typeof raw !== 'object' || !('revision' in raw) || !isVersion(raw.revision)) return;
  const { revision } = raw;
  if ('frameId' in raw && typeof raw.frameId === 'string' && raw.frameId)
    return { frameId: raw.frameId, revision };
  if (
    'episodeId' in raw &&
    typeof raw.episodeId === 'string' &&
    raw.episodeId &&
    'shotId' in raw &&
    typeof raw.shotId === 'string' &&
    raw.shotId
  )
    return { episodeId: raw.episodeId, shotId: raw.shotId, revision };
}

export function boardLine(episodeId: string, shot: BoardShot): ShotLine {
  return {
    episodeId,
    shotId: shot.id,
    revision: version([shot.speaker.trim(), shot.dialogue.trim()]),
  };
}

export function frameLine(card?: Card): ShotLine | undefined {
  return card?.storyboard
    ? { frameId: card.id, revision: version(card.storyboard.dialogue.trim()) }
    : card?.lineAtGeneration;
}
