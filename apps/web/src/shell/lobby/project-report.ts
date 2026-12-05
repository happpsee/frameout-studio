import type { ProjectState } from '../../types';
import { loadDesktopKeys, readStoredValue } from '../../core/project/desktop-storage';
import {
  listDeletedProjects,
  listProjects,
  projectDataKeys,
  type ProjectSummary,
} from '../../core/project/projects';
import { restoreProject } from '../../core/project/project';

/** Read only the summary needed by the open report, without retaining decoded project trees. */
export async function projectReport<T>(select: (state: ProjectState) => T, includeDeleted = false) {
  const projects = listProjects().concat(includeDeleted ? listDeletedProjects() : []);
  const rows: { project: ProjectSummary; entries: T }[] = [];
  const errors: string[] = [];
  for (const project of projects) {
    try {
      const key = projectDataKeys(project.id).project;
      await loadDesktopKeys([key]);
      const stored = JSON.parse(readStoredValue(key) ?? 'null');
      if (stored?.version !== 1 || !Array.isArray(stored.cards)) throw Error();
      rows.push({ project, entries: select(restoreProject(stored)) });
    } catch {
      errors.push(project.title);
    }
  }
  return { rows, errors };
}
