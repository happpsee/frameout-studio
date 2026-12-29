// What the project list shows for a project, worked out from its contents: its counts, length
// and cover.
import type { Card, ProjectState } from '../../types';
import { DEFAULT_PROJECT_TITLE } from './project';
import type { ProjectSummary } from './projects';

export type Summary = Omit<ProjectSummary, 'id' | 'createdAt' | 'updatedAt' | 'deletedAt' | 'team'>;
const finite = (value: unknown) =>
  typeof value === 'number' && value > 0 && value <= Number.MAX_SAFE_INTEGER ? value : 0;

function coverOf(card: Card): Pick<Summary, 'coverMediaId' | 'coverSrc' | 'coverKind'> | null {
  // Restored legacy cards can contain unsupported field types. Keep them off the shared index.
  if (
    (card.kind !== 'image' && card.kind !== 'video') ||
    (card.job && card.job.status !== 'succeeded')
  )
    return null;
  if (card.mediaId && typeof card.mediaId !== 'string') return null;
  if (card.mediaId) return { coverMediaId: card.mediaId, coverKind: card.kind };
  const src = typeof card.src === 'string' ? card.src : '';
  const lasting =
    src.startsWith('/assets/') ||
    (src.startsWith('https://') && !card.remoteTemporary && src.length <= 2048);
  return lasting ? { coverSrc: src, coverKind: card.kind } : null;
}

export function summarizeProject(project: Pick<ProjectState, 'title' | 'cards' | 'sequence'>) {
  const cards = project.cards.filter(card => !card.sessionOnly);
  const byId = new Map(cards.map(card => [card.id, card]));
  const shots = project.sequence.filter(shot => byId.has(shot.cardId));
  const candidates = [...shots.map(shot => byId.get(shot.cardId)!), ...cards.slice().reverse()];
  let cover: ReturnType<typeof coverOf> = null;
  for (const card of candidates) if ((cover = coverOf(card))) break;
  const summary: Summary = {
    title:
      typeof project.title === 'string' && project.title ? project.title : DEFAULT_PROJECT_TITLE,
    cardCount: cards.length,
    shotCount: shots.length,
    durationSeconds: finite(shots.reduce((total, shot) => total + finite(shot.duration), 0)),
    ...cover,
  };
  return summary;
}
