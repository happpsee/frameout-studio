// Which projects belong to a world, and where each of its assets appears: read from the saved
// projects, so the world page can show a world's episodes and what changing an asset would touch.
import { loadDesktopKeys, readStoredValue } from '../project/desktop-storage';
import { listProjects, projectDataKeys } from '../project/projects';
import { displayProjectTitle } from '../project/project';
import { cleanProjectWorld, type CastEntry } from './cast';

export interface WorldProject {
  id: string;
  title: string;
  updatedAt: number;
  cast: CastEntry[];
  /** Cards made with cast members: which, and with whom. */
  cards: { id: string; name: string; cast: CastEntry[] }[];
}

export async function worldProjects(worldId: string): Promise<WorldProject[]> {
  const projects = listProjects();
  // One unreadable project must not hide the other episodes in this world.
  await Promise.allSettled(
    projects.map(project => loadDesktopKeys([projectDataKeys(project.id).project])),
  );
  return projects.flatMap(project => {
    let saved: { world?: unknown; cards?: unknown } | null;
    try {
      saved = JSON.parse(readStoredValue(projectDataKeys(project.id).project) || 'null');
    } catch {
      return [];
    }
    const world = cleanProjectWorld(saved?.world);
    if (world?.id !== worldId) return [];
    const cards = (Array.isArray(saved?.cards) ? saved.cards : []).flatMap(card => {
      const cast = cleanProjectWorld({ id: worldId, cast: card?.cast })?.cast ?? [];
      return cast.length && typeof card.id === 'string'
        ? [{ id: card.id, name: String(card.name ?? ''), cast }]
        : [];
    });
    return [
      {
        id: project.id,
        title: displayProjectTitle(project.title),
        updatedAt: project.updatedAt,
        cast: world.cast,
        cards,
      },
    ];
  });
}

/** Where an asset appears: per project, the shots made with it (in a given look, if asked). */
export function assetUsage(projects: WorldProject[], assetId: string, lookId?: string) {
  return projects
    .map(project => ({
      project,
      cards: project.cards.filter(card =>
        card.cast.some(entry => entry.assetId === assetId && (!lookId || entry.lookId === lookId)),
      ),
      inCast: project.cast.some(entry => entry.assetId === assetId),
    }))
    .filter(use => use.inCast || use.cards.length);
}
