// The studio's own project rules, for a server with no page open: read a stored project, apply
// the same edits the agent tools make, and store it back. Loaded by the server (engine API).
export { applyOperations, OPERATION_NAMES, projectVersion } from '../core/agent/edit-project';
export { initialState, restoreProject, serializeProject } from '../core/project/project';
export { summarizeProject } from '../core/project/project-summary';
export { projectSummary as describeProject } from '../core/agent/project-summary';
export { filmPlan } from '../core/film/film-plan';
export { useLocaleWithoutPage } from '../i18n';

import type { Card, ProjectState } from '../types';
import { freeSpot } from '../core/canvas/canvas-layout';
import { uid } from '../core/project/project';

/** A stored media file as a new card on the canvas, beside the others; returns its id. */
export function addMediaCard(
  project: ProjectState,
  media: { mediaId: string; mime: string; name: string },
): string {
  const last = project.cards.at(-1);
  const spot = freeSpot(project.cards, last ? { x: last.x + 260, y: last.y } : { x: 0, y: 0 });
  const card: Card = {
    id: uid(),
    ...spot,
    name: media.name,
    kind: media.mime.startsWith('video/')
      ? 'video'
      : media.mime.startsWith('audio/')
        ? 'audio'
        : 'image',
    src: '',
    tone: 'normal',
    label: '本地素材',
    mimeType: media.mime,
    mediaId: media.mediaId,
  };
  project.cards.push(card);
  return card.id;
}
