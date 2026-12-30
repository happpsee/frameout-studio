import { storageBridge } from '../../platform';
import type { ProjectWorld } from '../world/cast';
import { cleanTeam, type Team } from '../team/teams';
import { readProject } from './read-project';
import { InvalidProjectIndexError, parseProjectIndex } from './merge-index';
import { projectIndexProblem } from './index-problem';
import type { Note, ProjectState } from '../../types';
import {
  CHECKPOINTS_STORAGE_KEY,
  PROJECT_STORAGE_KEY,
  PROJECTS_INDEX_KEY,
  ProjectConflict,
  loadDesktopKeys,
  removeAfterIndexSave,
  UnconfirmedIndexSave,
  readStoredValue,
  removeStoredValue,
  writeStoredValue,
} from './desktop-storage';
import {
  DEFAULT_PROJECT_TITLE,
  initialState,
  normalizeProjectTitle,
  restoreProject,
  serializeProject,
} from './project';
import { randomId } from './random-id';
import { summarizeProject } from './project-summary';

export { summarizeProject };

export interface ProjectSummary {
  /** Stable, lowercase letters and digits; used inside storage keys. */
  id: string;
  title: string;
  createdAt: number;
  /** Last content change (cards or sequence), not opening, panning or renaming. */
  updatedAt: number;
  cardCount: number;
  /** Shots in the sequence (成片). */
  shotCount: number;
  durationSeconds: number;
  /** Media-store id of the cover: first sequence shot, else the latest finished card. */
  coverMediaId?: string;
  /** Cover URL when there is no media id (bundled asset or a lasting link). */
  coverSrc?: string;
  coverKind?: 'image' | 'video';
  /** Set while the project is in 已删除项目. */
  deletedAt?: number;
  /** The team whose assets it uses; none for a personal project. Its canvas is still the owner's alone. */
  team?: Team;
  /** Team wallet chosen by this account. Not exported with the canvas. */
  teamWalletUser?: number;
}
/** `storage: 'legacy'` keeps a migrated project in the pre-project keys (browser storage was full). */
type StoredProject = ProjectSummary & { storage?: 'legacy' };
interface ProjectIndex {
  version: 1;
  lastOpenedId?: string;
  projects: StoredProject[];
}

/** Deleted projects are kept this long before purgeDeletedProjects drops them. */
export const DELETED_PROJECT_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const SUMMARY_FIELDS = [
  'title',
  'cardCount',
  'shotCount',
  'durationSeconds',
  'coverMediaId',
  'coverSrc',
  'coverKind',
] as const;

const listeners = new Set<() => void>();
// Used when the index could not be stored at all, so this session still works.
let memoryIndex: string | null = null;
let cache:
  | { raw: string; index: ProjectIndex; active: ProjectSummary[]; deleted: ProjectSummary[] }
  | undefined;

export function projectDataKeys(id: string): { project: string; checkpoints: string } {
  if (findStored(id)?.storage === 'legacy')
    return { project: PROJECT_STORAGE_KEY, checkpoints: CHECKPOINTS_STORAGE_KEY };
  return projectKeys(id);
}

function projectKeys(id: string) {
  return { project: `frameout-project-${id}`, checkpoints: `frameout-checkpoints-${id}` };
}

function parseIndex(raw: string): ProjectIndex {
  const index = parseProjectIndex(raw);
  // Sparse v1 rows predate some summary fields. Keep all other fields in place for the next save.
  const projects = index.projects.map(row => {
    const team = cleanTeam(row.team);
    return {
      ...row,
      title: row.title || DEFAULT_PROJECT_TITLE,
      createdAt: row.createdAt ?? 0,
      updatedAt: row.updatedAt ?? 0,
      cardCount: row.cardCount ?? 0,
      shotCount: row.shotCount ?? 0,
      durationSeconds: row.durationSeconds ?? 0,
      ...(team && { team: { ...row.team, ...team } }),
    } as StoredProject;
  });
  return { ...index, projects };
}

function readIndex() {
  const raw = readStoredValue(PROJECTS_INDEX_KEY) ?? memoryIndex ?? migrateLegacyWorkspace();
  if (cache?.raw !== raw) {
    const index = parseIndex(raw);
    cache = {
      raw,
      index,
      active: index.projects
        .filter(entry => entry.deletedAt === undefined)
        .sort((a, b) => b.updatedAt - a.updatedAt),
      deleted: index.projects
        .filter(entry => entry.deletedAt !== undefined)
        .sort((a, b) => b.deletedAt! - a.deletedAt!),
    };
  }
  return cache;
}

const findStored = (id: string) => readIndex().index.projects.find(entry => entry.id === id);

function storeIndex(raw: string, after?: Promise<unknown>) {
  // A browser write must succeed before a lobby action can close or remove files.
  void writeStoredValue(PROJECTS_INDEX_KEY, raw, after)?.catch(() => {});
  memoryIndex = null;
}

function storeWithFallback(raw: string, after?: Promise<unknown>) {
  try {
    storeIndex(raw, after);
  } catch (error) {
    if (error instanceof InvalidProjectIndexError || projectIndexProblem()) throw error;
    memoryIndex = raw;
  }
}

/** Applies a change to a fresh copy of the stored index; `change` returns false to skip writing. */
function changeIndex(change: (index: ProjectIndex) => boolean | void, save = storeIndex) {
  const index: ProjectIndex = JSON.parse(JSON.stringify(readIndex().index));
  if (change(index) === false) return;
  save(JSON.stringify(index));
  notifyProjectsChanged();
}

function newId(): string {
  return randomId().slice(0, 16);
}

/**
 * Before projects there was one workspace. On the first start without an index it becomes a
 * project (a copy; the old keys stay as a backup). Returns the index that was stored.
 */
function migrateLegacyWorkspace(): string {
  const index: ProjectIndex = { version: 1, projects: [] };
  let after: Promise<unknown> | undefined;
  const legacy = readStoredValue(PROJECT_STORAGE_KEY);
  const entry = legacy ? legacyEntry(legacy) : null;
  if (entry) {
    const keys = projectKeys(entry.id);
    const checkpoints = readStoredValue(CHECKPOINTS_STORAGE_KEY);
    try {
      const writes = [writeStoredValue(keys.project, legacy!)];
      if (checkpoints) writes.push(writeStoredValue(keys.checkpoints, checkpoints));
      // Desktop: list the project only once its copy is on disk.
      after = Promise.all(writes);
    } catch {
      // Browser storage is full: keep using the old keys instead of copying them.
      removeStoredValue(keys.project);
      entry.storage = 'legacy';
    }
    index.projects.push(entry);
    index.lastOpenedId = entry.id;
  }
  const raw = JSON.stringify(index);
  storeWithFallback(raw, after);
  return raw;
}

function legacyEntry(raw: string): StoredProject | null {
  let saved: Partial<ProjectState> | null;
  try {
    saved = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!saved || saved.version !== 1 || !Array.isArray(saved.cards)) return null;
  const project = restoreProject(saved);
  let checkpoints = Array.isArray(saved.checkpoints) && saved.checkpoints.length > 0;
  try {
    const separate = JSON.parse(readStoredValue(CHECKPOINTS_STORAGE_KEY) || 'null');
    checkpoints ||= Array.isArray(separate) && separate.length > 0;
  } catch {
    /* Damaged versions alone do not make a project. */
  }
  const used =
    project.cards.length > 0 ||
    project.sequence.length > 0 ||
    project.title !== DEFAULT_PROJECT_TITLE ||
    checkpoints;
  if (!used) return null;
  const now = Date.now();
  return { id: newId(), createdAt: now, updatedAt: now, ...summarizeProject(project) };
}

export function listProjects(): ProjectSummary[] {
  return readIndex().active;
}

export function listDeletedProjects(): ProjectSummary[] {
  return readIndex().deleted;
}

/** The project with this id, including deleted ones. */
export function findProject(id: string): ProjectSummary | undefined {
  // The editor can remain mounted while a second tab's unreadable list is being repaired.
  if (projectIndexProblem()) return undefined;
  return findStored(id);
}

/**
 * A new project; with `world`, the first episode of a world's next part starts in it; with `team`,
 * it belongs to that team and can use its assets; with `notes`, it starts with them (an episode's
 * script, say).
 */
export function createProject(
  title?: string,
  world?: ProjectWorld,
  team?: Team,
  notes?: Note[],
): ProjectSummary {
  const now = Date.now();
  const entry: ProjectSummary = {
    id: newId(),
    title: normalizeProjectTitle(title ?? ''),
    createdAt: now,
    updatedAt: now,
    cardCount: 0,
    shotCount: 0,
    durationSeconds: 0,
    ...(team && { team: { id: team.id, name: team.name } }),
  };
  const project = serializeProject({
    ...initialState(),
    title: entry.title,
    ...(world && { world }),
    ...(notes && { notes }),
  });
  const keys = projectDataKeys(entry.id);
  const browser = !storageBridge();
  if (
    findStored(entry.id) ||
    (browser &&
      (readStoredValue(keys.project) !== null || readStoredValue(keys.checkpoints) !== null))
  )
    throw new ProjectConflict();
  const body = JSON.stringify(project);
  void writeStoredValue(keys.project, body)?.catch(() => {});
  try {
    // The in-memory fallback keeps an older workspace readable. It cannot confirm a new project.
    void appendProject(entry)?.catch(() => {});
    memoryIndex = null;
  } catch (error) {
    if (browser && readStoredValue(keys.project) === body) removeStoredValue(keys.project);
    throw error;
  }
  notifyProjectsChanged();
  return entry;
}

function appendProject(entry: ProjectSummary) {
  const index = readIndex().index;
  return writeStoredValue(
    PROJECTS_INDEX_KEY,
    JSON.stringify({ ...index, projects: [...index.projects, entry] }),
  );
}

/** Commit an imported project under fresh keys. The library is updated after its data is durable. */
export async function saveImportedProject(state: ProjectState): Promise<ProjectSummary> {
  return commitImport(state, newId());
}

/** A retry of the same draft also settles earlier failed desktop writes to this key. */
export function prepareImport(state: ProjectState) {
  const id = newId();
  return () => commitImport(state, id);
}

async function commitImport(state: ProjectState, id: string): Promise<ProjectSummary> {
  if (findStored(id)) throw new ProjectConflict();
  const now = Date.now();
  const entry: ProjectSummary = {
    ...summarizeProject(state),
    id,
    createdAt: now,
    updatedAt: now,
  };
  const key = projectDataKeys(entry.id).project;
  try {
    // The normal loader accepts versions inline; the next autosave separates them.
    await writeStoredValue(key, JSON.stringify(serializeProject(state)));
    try {
      await appendProject(entry);
    } catch (error) {
      if (error instanceof UnconfirmedIndexSave) throw error;
      // Desktop writes update the in-memory value before disk I/O. Remove just our entry
      // from the latest list so another concurrently saved project is kept.
      const latest = readIndex().index;
      if (latest.projects.some(item => item.id === entry.id)) {
        const previous = {
          ...latest,
          projects: latest.projects.filter(item => item.id !== entry.id),
        };
        await Promise.resolve(writeStoredValue(PROJECTS_INDEX_KEY, JSON.stringify(previous))).catch(
          () => {},
        );
      }
      throw error;
    }
    memoryIndex = null;
  } catch (error) {
    if (error instanceof UnconfirmedIndexSave) notifyProjectsChanged();
    else await Promise.resolve(removeStoredValue(key)).catch(() => {});
    throw error;
  }
  notifyProjectsChanged();
  return entry;
}

/** Renames in the list; an open studio picks the new name up through subscribeProjects. */
export function renameProject(id: string, title: string): void {
  const value = normalizeProjectTitle(title);
  changeIndex(index => {
    const entry = index.projects.find(item => item.id === id);
    if (!entry || entry.title === value) return false;
    entry.title = value;
  });
}

export function setProjectPayer(id: string, userId: number | undefined) {
  changeIndex(index => {
    const entry = index.projects.find(item => item.id === id);
    if (!entry?.team) return false;
    if (userId) entry.teamWalletUser = userId;
    else delete entry.teamWalletUser;
  }, storeWithFallback);
}

export function deleteProject(id: string): void {
  changeIndex(index => {
    const entry = index.projects.find(item => item.id === id);
    if (!entry || entry.deletedAt !== undefined) return false;
    entry.deletedAt = Date.now();
    if (index.lastOpenedId === id) delete index.lastOpenedId;
  });
}

export function restoreDeletedProject(id: string): void {
  changeIndex(index => {
    const entry = index.projects.find(item => item.id === id);
    if (!entry || entry.deletedAt === undefined) return false;
    delete entry.deletedAt;
  });
}

/** Permanently drops projects deleted more than 30 days ago. Media files are shared and stay. */
export function purgeDeletedProjects(now = Date.now()): void {
  const { index } = readIndex();
  const expired = index.projects.filter(
    entry => entry.deletedAt !== undefined && now - entry.deletedAt > DELETED_PROJECT_RETENTION_MS,
  );
  if (!expired.length) return;
  const keys = expired.flatMap(entry =>
    entry.storage === 'legacy' ? [] : Object.values(projectKeys(entry.id)),
  );
  const ids = new Set(expired.map(entry => entry.id));
  const projects = index.projects.filter(entry => !ids.has(entry.id));
  storeIndex(JSON.stringify({ ...index, projects }));
  notifyProjectsChanged();
  removeAfterIndexSave(keys);
}

/** Refresh open subscribers after another workflow commits an index change. */
export function notifyProjectsChanged() {
  listeners.forEach(listener => listener());
}

export function subscribeProjects(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if ((event.key === PROJECTS_INDEX_KEY || event.key === null) && !projectIndexProblem())
      listener();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

/** Read and validate the complete project before mounting an editor with autosave. */
export async function prepareProject(id: string, signal?: AbortSignal): Promise<ProjectState> {
  const keys = projectDataKeys(id);
  return loadDesktopKeys([keys.project, keys.checkpoints], read => readProject(keys, read), signal);
}

export function lastOpenedProjectId(): string | null {
  const { index } = readIndex();
  const entry = index.projects.find(item => item.id === index.lastOpenedId);
  return entry && entry.deletedAt === undefined ? entry.id : null;
}

export function markProjectOpened(id: string): void {
  changeIndex(index => {
    if (index.lastOpenedId === id || !index.projects.some(entry => entry.id === id)) return false;
    index.lastOpenedId = id;
  }, storeWithFallback);
}

/**
 * Called after the studio saves: refreshes the list entry from the contents. `contentChanged`
 * moves the project to the top of the list; opening or panning does not.
 */
export function recordProjectSave(
  id: string,
  project: Pick<ProjectState, 'title' | 'cards' | 'sequence'>,
  contentChanged: boolean,
): void {
  const summary = summarizeProject(project);
  try {
    changeIndex(index => {
      const entry = index.projects.find(item => item.id === id);
      if (!entry) return false;
      let changed = contentChanged;
      for (const field of SUMMARY_FIELDS) {
        if (entry[field] === summary[field]) continue;
        changed = true;
        if (summary[field] === undefined) delete entry[field];
        else Object.assign(entry, { [field]: summary[field] });
      }
      if (contentChanged) entry.updatedAt = Math.max(Date.now(), entry.updatedAt + 1);
      return changed;
    }, storeWithFallback);
  } catch {
    /* The list entry is a summary; the project itself was saved. */
  }
}
