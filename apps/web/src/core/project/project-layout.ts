import type { Card, ProjectState, WorkspaceSnapshot } from '../../types';
import { DRAFT_LABEL } from '../canvas/card-links';
import { workspaces } from './backup-format';
import { PENDING_MEDIA, serializeProject, uid } from './project';

/** JSON keeps the edit for media that cannot travel with it. Never serialize a session URL
 * or reuse one card's ID for different versions of its picture. */
export function projectLayout(project: ProjectState) {
  // A previous version can share a temporary URL without having its own flag.
  const temporary = new Set<string>();
  for (const workspace of workspaces(project)) {
    for (const card of workspace.cards) {
      if (!card.sessionOnly && !card.remoteTemporary && (card.mediaId || !/^blob:/i.test(card.src)))
        continue;
      if (card.src) temporary.add(card.src);
      if (card.poster) temporary.add(card.poster);
    }
  }
  const transient = (url: string) => /^blob:/i.test(url) || temporary.has(url);
  const missing = new Map<string, string>();
  function layoutCard(original: Card) {
    const card = { ...original };
    if (card.poster && transient(card.poster)) delete card.poster;
    if (!card.sessionOnly && !card.remoteTemporary && !transient(card.src)) return card;
    if (!card.mediaId) delete card.poster;
    delete card.sessionOnly;
    delete card.remoteTemporary;
    if (
      !card.mediaId &&
      card.label !== DRAFT_LABEL &&
      (!card.job || card.job.status === 'succeeded')
    ) {
      const source = card.kind + ':' + (card.src || uid());
      // These references are never valid storage keys. The JSON importer will report each
      // missing source once and keep all of its cuts and audio tracks.
      const reference = missing.get(source) ?? 'unavailable-' + uid();
      missing.set(source, reference);
      card.mediaId = reference;
    }
    card.src = card.mediaId ? '' : PENDING_MEDIA;
    return card;
  }
  const copy = (state: WorkspaceSnapshot) => ({ ...state, cards: state.cards.map(layoutCard) });
  const layout = serializeProject({
    ...project,
    ...copy(project),
    checkpoints: project.checkpoints?.map(version => ({ ...version, state: copy(version.state) })),
  });
  return { layout, placeholders: missing.size };
}
