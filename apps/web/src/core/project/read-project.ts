import { editorText as t } from '../editor-text';
import type { ProjectState, WorkspaceSnapshot } from '../../types';
import { restoreProject } from './project';

export class ProjectReadError extends Error {
  readonly reason: 'missing' | 'damaged' | 'versions';

  constructor(reason: ProjectReadError['reason']) {
    super(t('项目文件格式无法读取'));
    this.reason = reason;
  }
}

const validCanvas = (state: WorkspaceSnapshot) =>
  state?.version === 1 && Array.isArray(state.cards) && Array.isArray(state.sequence);

/** A listed project must have a real canvas. Only a missing version list means no snapshots. */
export function readProject(
  keys: { project: string; checkpoints: string },
  read: (key: string) => string | null,
): ProjectState {
  const raw = read(keys.project);
  if (!raw) throw new ProjectReadError('missing');
  let saved: ProjectState;
  try {
    saved = JSON.parse(raw);
  } catch {
    throw new ProjectReadError('damaged');
  }
  if (!validCanvas(saved)) throw new ProjectReadError('damaged');

  // Older saves and the fallback after a failed snapshot write carry their own versions.
  if (saved.checkpoints === undefined) {
    const versions = read(keys.checkpoints);
    if (versions !== null) {
      try {
        saved.checkpoints = JSON.parse(versions);
      } catch {
        throw new ProjectReadError('versions');
      }
    }
  }
  if (
    saved.checkpoints !== undefined &&
    (!Array.isArray(saved.checkpoints) ||
      saved.checkpoints.some(
        item =>
          typeof item?.id !== 'string' || typeof item.name !== 'string' || !validCanvas(item.state),
      ))
  )
    throw new ProjectReadError('versions');

  try {
    return restoreProject(saved);
  } catch {
    throw new ProjectReadError('damaged');
  }
}
