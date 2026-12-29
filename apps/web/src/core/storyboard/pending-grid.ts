import type { Card, ProjectState } from '../../types';
import { DRAFT_LABEL } from '../canvas/card-links';
import { isVersion, version } from './input-versions';
import { cleanStoryboard } from './shot-cards';

/** Stored only on a pending desktop job. No media, provider settings or prompt copies. */
export interface PendingGrid {
  side: number;
  cells: { id: string; revision: number }[];
}

export function readPendingGrid(value: unknown): PendingGrid | undefined {
  const grid = value as PendingGrid | null;
  if (
    !grid ||
    !Number.isInteger(grid.side) ||
    grid.side < 2 ||
    grid.side > 8 ||
    !Array.isArray(grid.cells) ||
    grid.cells.length < 2 ||
    grid.cells.length > grid.side * grid.side
  )
    return;
  const seen = new Set<string>();
  const cells: PendingGrid['cells'] = [];
  for (const cell of grid.cells) {
    if (
      !cell ||
      typeof cell.id !== 'string' ||
      !cell.id ||
      seen.has(cell.id) ||
      !isVersion(cell.revision)
    )
      return;
    seen.add(cell.id);
    cells.push({ id: cell.id, revision: cell.revision });
  }
  return { side: grid.side, cells };
}

// Normalize directions just as restoreProject does. Moving a card leaves its inputs unchanged.
function revision(card: Card, project: ProjectState) {
  return version([
    card.prompt ?? '',
    cleanStoryboard(card.storyboard),
    card.mediaId,
    card.referenceIds ?? [],
    card.linkNames ?? {},
    card.cast ?? [],
    (card.textIds ?? []).map(id => [id, project.notes?.find(note => note.id === id)?.text]),
  ]);
}

export const pendingGrid = (shots: Card[], side: number, project: ProjectState): PendingGrid => ({
  side,
  cells: shots.map(card => ({ id: card.id, revision: revision(card, project) })),
});

/** The submission order is fixed, even if the user later arranges the canvas. */
export function gridTargets(grid: PendingGrid, project: ProjectState) {
  const cards: Card[] = [];
  for (const { id, revision: expected } of grid.cells) {
    const card = project.cards.find(c => c.id === id);
    if (
      !card ||
      card.kind !== 'image' ||
      card.job ||
      card.label !== DRAFT_LABEL ||
      !card.storyboard ||
      revision(card, project) !== expected
    )
      return;
    cards.push(card);
  }
  return cards;
}
