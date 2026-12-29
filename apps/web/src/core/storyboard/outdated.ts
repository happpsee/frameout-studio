import { msg } from '../../i18n';
import type { ProjectState } from '../../types';
import { DRAFT_LABEL } from '../canvas/card-links';
import type { WorldLibrary } from '../world/world-library';
import { boardLine, frameLine, lookVersion } from './input-versions';

export type OutdatedReason = 'cast' | 'line' | 'frame';
export const outdatedReason = (reason: OutdatedReason) =>
  ({
    cast: msg('角色设定图或描述已更改', 'The cast sheet or description changed'),
    line: msg('镜头台词已更改', 'The dialogue changed'),
    frame: msg('引用的分镜图已过期', 'A referenced frame is outdated'),
  })[reason];

export const outdatedCount = (count: number) => msg(`${count} 个已过期`, `${count} outdated`);

/** Only finished results can go out of date. The map is derived, never a generation queue. */
export function outdatedCards(
  { cards, production }: Pick<ProjectState, 'cards' | 'production'>,
  library: WorldLibrary | null,
) {
  const result = new Map<string, OutdatedReason>();
  const looks = new Map<string, { current: number; original?: number }>();
  const key = (owner: string, id: string) => JSON.stringify([owner, id]);
  for (const asset of library?.assets ?? [])
    for (const look of asset.looks)
      looks.set(key(asset.id, look.id), {
        current: lookVersion(asset, look),
        original: look.originalVersion,
      });
  const lines = new Map<string, number>();
  for (const episode of production?.script.episodes ?? [])
    for (const shot of episode.shots)
      lines.set(key(episode.id, shot.id), boardLine(episode.id, shot).revision);

  const byId = new Map(cards.map(card => [card.id, card]));
  const finished = cards.filter(
    card =>
      card.kind !== 'audio' &&
      card.label !== DRAFT_LABEL &&
      (!card.job || card.job.status === 'succeeded'),
  );
  for (const card of finished) {
    if (
      card.cast?.some(entry => {
        const look = looks.get(key(entry.assetId, entry.lookId));
        const then = entry.revision ?? look?.original;
        return look && then !== undefined && look.current !== then;
      })
    ) {
      result.set(card.id, 'cast');
      continue;
    }
    // Older videos did not record the line separately. Their first frame keeps the original.
    const line = card.lineAtGeneration ?? byId.get(card.sourceId ?? '')?.lineAtGeneration;
    if (!line) continue;
    const current =
      'frameId' in line
        ? frameLine(byId.get(line.frameId))?.revision
        : lines.get(key(line.episodeId, line.shotId));
    if (current !== undefined && current !== line.revision) result.set(card.id, 'line');
  }

  // A video may name nobody in its prompt yet depend on the character via its first frame.
  // A new take after a line edit has its own current line and need not inherit the old one.
  for (const card of finished) {
    if (card.kind !== 'video' || result.has(card.id)) continue;
    const sources = [card.sourceId, card.lastFrameId, ...(card.referenceIds ?? [])];
    if (
      sources.some(
        id =>
          id &&
          (result.get(id) === 'cast' || (result.get(id) === 'line' && !card.lineAtGeneration)),
      )
    )
      result.set(card.id, 'frame');
  }
  return result;
}
