import { storageBridge } from '../../platform';
import type { ProjectState } from '../../types';
import {
  PROJECTS_INDEX_KEY,
  ProjectConflict,
  UnconfirmedIndexSave,
  indexFailure,
  readStoredValue,
  writeStoredValue,
} from '../project/desktop-storage';
import { parseProjectIndex } from '../project/merge-index';
import { serializeProject } from '../project/project';
import { notifyProjectsChanged, prepareImport, summarizeProject } from '../project/projects';
import { randomId } from '../project/random-id';

/** Keep one attempt per episode. A lost response must never cause a replacement or deletion
 * of a server canvas, or a second list entry for the same episode. */
export function episodeSave(state: ProjectState) {
  const storage = storageBridge();
  const check = () => {
    if (storageBridge() !== storage || indexFailure() === 'conflict') throw new ProjectConflict();
  };
  const create = storage?.create;
  if (!create) {
    const save = prepareImport(state);
    return async () => {
      check();
      return save();
    };
  }

  // The server's create-only operation accepts an exact replay, even after a lost response.
  const id = randomId().slice(0, 16);
  const bytes = new TextEncoder().encode(JSON.stringify(serializeProject(state))).buffer;
  let pending: string | undefined;
  return async () => {
    check();
    if (!pending) {
      await create('frameout-project-' + id, bytes);
      check();
      const index = parseProjectIndex(readStoredValue(PROJECTS_INDEX_KEY));
      if (index.projects.some(item => item.id === id)) throw new ProjectConflict();
      const now = Date.now();
      index.projects.push({ ...summarizeProject(state), id, createdAt: now, updatedAt: now });
      pending = JSON.stringify(index);
    } else if (!storage.versionedIndex || readStoredValue(PROJECTS_INDEX_KEY) !== pending) {
      // Only a revision-checked retry of this very list is safe.
      throw new ProjectConflict();
    }
    try {
      await writeStoredValue(PROJECTS_INDEX_KEY, pending);
    } catch (error) {
      check();
      notifyProjectsChanged();
      if (!storage.versionedIndex || error instanceof ProjectConflict) throw new ProjectConflict();
      throw new UnconfirmedIndexSave();
    }
    check();
    notifyProjectsChanged();
    return { id };
  };
}
