// Which projects belong to a world, and where each of its assets appears: read from the saved
// projects, so the world page can show a world's episodes and what changing an asset would touch.
import { loadDesktopKeys } from '../project/desktop-storage';
import { listProjects, projectDataKeys, type ProjectSummary } from '../project/projects';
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
  // Validate before caching. Retrying after a repair must read the corrected bytes.
  const reads = await Promise.allSettled(
    listProjects().map(project => {
      const key = projectDataKeys(project.id).project;
      return loadDesktopKeys([key], read => episode(project, read(key), worldId));
    }),
  );
  // A blank canvas may have no file. Keep readable episodes if only some reads failed.
  if (reads.length && reads.every(read => read.status === 'rejected'))
    throw new Error('Could not read any projects');
  return reads.flatMap(read => (read.status === 'fulfilled' ? read.value : []));
}

function episode(project: ProjectSummary, raw: string | null, worldId: string): WorldProject[] {
  const saved: { world?: unknown; cards?: unknown } | null = JSON.parse(raw || 'null');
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
