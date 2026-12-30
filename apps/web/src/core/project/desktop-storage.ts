import { LOCALE_KEY, relatedProjectFile } from '@frameout/shared';
import { isDesktop, storageBridge } from '../../platform';
import { parseProjectIndex, sameProjectList } from './merge-index';

/** The single workspace from before projects; kept as a read-only backup after migration. */
export const PROJECT_STORAGE_KEY = 'frameout-studio-v1';
export const PREFERENCES_KEY = 'frameout-ai-preferences-v1';
export const GENERATION_MODE_KEY = 'frameout-generation-mode';
/** Set to 'seen' once the introduction has been shown (desktop and web). */
export const DESKTOP_INTRO_KEY = 'frameout-desktop-intro-v1';
export const EXPORT_PREFERENCES_KEY = 'frameout-export-preferences-v1';
export const THEME_KEY = 'frameout-theme';
export const WORKFLOW_TEMPLATES_KEY = 'frameout-workflow-templates-v1';
export const PRODUCTION_RULES_KEY = 'frameout-production-rules-v1';
// Version snapshots change rarely, so they are stored apart from the frequently autosaved project.
export const CHECKPOINTS_STORAGE_KEY = 'frameout-studio-checkpoints-v1';
export const WORLDS_KEY = 'frameout-worlds-v1';
/** The project list (项目大厅). Each project's data lives under its own keys, see lib/projects.ts. */
export const PROJECTS_INDEX_KEY = 'frameout-projects-v1';
// Read before the first render. Per-project keys are loaded later, by loadDesktopKeys.
const settings = [
  PROJECTS_INDEX_KEY,
  PROJECT_STORAGE_KEY,
  CHECKPOINTS_STORAGE_KEY,
  PREFERENCES_KEY,
  GENERATION_MODE_KEY,
  DESKTOP_INTRO_KEY,
  EXPORT_PREFERENCES_KEY,
  THEME_KEY,
  LOCALE_KEY,
  WORKFLOW_TEMPLATES_KEY,
  PRODUCTION_RULES_KEY,
];
const desktopValues = new Map<string, string>();
// Keep the bytes for a lossless download, even if the file isn't UTF-8.
let originalIndex: ArrayBuffer | null = null;
export const originalIndexBytes = () => (storageBridge() ? originalIndex : null);
let originalWorld: ArrayBuffer | null = null;
export const originalWorldFile = () =>
  storageBridge() ? originalWorld : readStoredValue(WORLDS_KEY);
const loadedKeys = new Set<string>();
let worldSaveBlocked = false;
let loadedStorage: ReturnType<typeof storageBridge>;
let savedDesktopIndex: string | null = null;
const pendingWrites = new Map<string, Promise<void>>();
// Failed housekeeping is retried on a later list save in this storage session only.
let removals = new Set<string>();
let cleanup = Promise.resolve();
export class ProjectConflict extends Error {}
export class UnconfirmedIndexSave extends Error {}
const failedProjectWrites = new Map<string, 'conflict' | 'failed'>();
const indexListeners = new Set<() => void>();
export function subscribeIndexFailure(listener: () => void) {
  indexListeners.add(listener);
  return () => {
    indexListeners.delete(listener);
  };
}
export const indexFailure = () => failedProjectWrites.get(PROJECTS_INDEX_KEY);
export const hasFailedProjectWrites = () => failedProjectWrites.size > 0;

/** A reopened project can come from the in-memory cache before its write finished or after it failed. */
export function lastStoredWrite(key: string): Promise<void> | 'saved' | 'failed' | 'conflict' {
  return pendingWrites.get(key) ?? failedProjectWrites.get(key) ?? 'saved';
}

async function readDesktopValue(key: string, signal?: AbortSignal) {
  const storage = storageBridge()!;
  const { bytes, accept } = storage.readForCache
    ? await storage.readForCache(key, signal)
    : { bytes: await storage.read(key), accept: undefined };
  if ((key === PROJECTS_INDEX_KEY || key === WORLDS_KEY) && bytes !== null) {
    try {
      return { key, value: new TextDecoder('utf-8', { fatal: true }).decode(bytes), accept, bytes };
    } catch {
      // An unreadable file is present. Never accept its revision or treat it as missing.
      return { key, value: '', accept: undefined, bytes };
    }
  }
  const projectFile =
    key.startsWith('frameout-project-') || key.startsWith('frameout-checkpoints-');
  const value = bytes ? new TextDecoder('utf-8', { fatal: projectFile }).decode(bytes) : null;
  return { key, value, accept };
}
function remember({ key, value, accept, bytes }: Awaited<ReturnType<typeof readDesktopValue>>) {
  accept?.();
  if (key === PROJECTS_INDEX_KEY) originalIndex = bytes ?? null;
  if (key === WORLDS_KEY) originalWorld = bytes ?? null;
  loadedKeys.add(key);
  // Empty files normally encode removal. Neither index is removed this way.
  if (value !== null && (value || key === PROJECTS_INDEX_KEY || key === WORLDS_KEY))
    desktopValues.set(key, value);
}

/** Desktop, or a server keeping this person's work: reads the settings before the first render. */
export async function loadDesktopStorage(): Promise<void> {
  const storage = storageBridge();
  // A late write from a previous device must not delay this device's list or show its retry action.
  if (loadedStorage && loadedStorage !== storage) pendingWrites.clear();
  removals = new Set();
  cleanup = Promise.resolve();
  loadedStorage = storage;
  const problem = indexFailure();
  savedDesktopIndex = null;
  originalIndex = null;
  worldSaveBlocked = false;
  originalWorld = null;
  desktopValues.clear();
  failedProjectWrites.clear();
  loadedKeys.clear();
  if (problem) indexListeners.forEach(notify => notify());
  if (!storage) return;
  const values = await Promise.all(settings.map(key => readDesktopValue(key)));
  if (storageBridge() !== storage) return;
  for (const entry of values) remember(entry);
  if (isDesktop()) savedDesktopIndex = readStoredValue(PROJECTS_INDEX_KEY);
}

/** Validate the whole pair (including earlier reads by a report) before accepting new revisions. */
type Read = (key: string) => string | null;
export function loadDesktopKeys(keys: readonly string[]): Promise<void>;
export function loadDesktopKeys<T>(
  keys: readonly string[],
  check: (read: Read) => T,
  signal?: AbortSignal,
): Promise<T>;
export async function loadDesktopKeys<T>(
  keys: readonly string[],
  check?: (read: Read) => T,
  signal?: AbortSignal,
): Promise<T | undefined> {
  signal?.throwIfAborted();
  if (!storageBridge()) return check?.(readStoredValue);
  const missing = keys.filter(key => !loadedKeys.has(key) && !desktopValues.has(key));
  const values = await Promise.all(
    missing.map(async key => {
      await pendingWrites.get(key)?.catch(() => {});
      signal?.throwIfAborted();
      return readDesktopValue(key, signal);
    }),
  );
  signal?.throwIfAborted();
  // A value written while reading is newer than the file.
  const fresh = values.filter(({ key }) => !loadedKeys.has(key));
  let result: T | undefined;
  try {
    result = check?.(key => {
      const entry = fresh.find(item => item.key === key);
      return entry ? entry.value || null : readStoredValue(key);
    });
  } catch (error) {
    // Retry should reread a bad cached file, without losing pending or failed edits.
    for (const key of keys) {
      if (lastStoredWrite(key) !== 'saved') continue;
      loadedKeys.delete(key);
      desktopValues.delete(key);
    }
    throw error;
  }
  for (const entry of fresh) remember(entry);
  return result;
}

export function readStoredValue(key: string): string | null {
  return storageBridge() ? (desktopValues.get(key) ?? null) : localStorage.getItem(key);
}

/**
 * Stores a value. On desktop it is readable at once and written to disk in order; with `after`,
 * the disk write waits for that promise. On failure, write the optional fallback in this
 * same queue position (never over a newer edit) and still report the error to the caller.
 */
export function writeStoredValue(
  key: string,
  value: string,
  after?: Promise<unknown>,
  fallback?: () => string,
): void | Promise<void> {
  // Recheck at the write boundary, including imports, retries and changes from other tabs.
  let changedVisit = false;
  if (key === PROJECTS_INDEX_KEY) {
    const previous = parseProjectIndex(readStoredValue(key));
    const next = parseProjectIndex(value);
    changedVisit = previous.lastOpenedId !== next.lastOpenedId;
    if (removals.size)
      for (const row of next.projects) removals.delete('frameout-project-' + row.id);
  } else if (value && removals.size) {
    // Reuse of a project ID cancels its old cleanup even before the new list is published.
    removals.delete(key);
    const peer = relatedProjectFile(key);
    if (peer) removals.delete(peer);
  }
  const storage = storageBridge();
  if (!storage) {
    localStorage.setItem(key, value);
    return;
  }
  desktopValues.set(key, value);
  loadedKeys.add(key);
  const previous = pendingWrites.get(key);
  const ready = (previous ?? Promise.resolve()).catch(() => {});
  const desktopIndex = key === PROJECTS_INDEX_KEY && isDesktop();
  const save = async (data: string) => {
    const bytes = new TextEncoder().encode(data).buffer;
    if (!desktopIndex) return storage.write(key, bytes);
    try {
      await storage.write(key, bytes);
    } catch (error) {
      if (changedVisit && storageBridge() === storage && sameProjectList(savedDesktopIndex, data))
        return;
      throw error;
    }
    if (storageBridge() === storage) savedDesktopIndex = data;
  };
  // Observe both promises immediately, even if the dependency fails before the previous write ends.
  const write = (after ? Promise.allSettled([ready, after]) : ready).then(async results => {
    const dependency = results?.[1];
    if (dependency?.status !== 'rejected') return save(value);
    if (fallback && !(dependency.reason instanceof ProjectConflict)) {
      const inline = fallback();
      if (pendingWrites.get(key) === write) desktopValues.set(key, inline);
      await save(inline);
    }
    throw dependency.reason;
  });
  pendingWrites.set(key, write);
  const finish = (failure?: 'failed' | 'conflict') => {
    if (pendingWrites.get(key) !== write) return;
    pendingWrites.delete(key);
    const index = desktopIndex || (key === PROJECTS_INDEX_KEY && Boolean(storage.readForCache));
    if ((!index && !relatedProjectFile(key)) || storageBridge() !== storage) return;
    if (failure) failedProjectWrites.set(key, failure);
    else failedProjectWrites.delete(key);
    if (index && !failure && removals.size) cleanRemovedProjects(storage);
    if (index) indexListeners.forEach(notify => notify());
  };
  void write.then(
    () => finish(),
    error => finish(error instanceof ProjectConflict ? 'conflict' : 'failed'),
  );
  return write;
}

/** Forget just the damaged library so that a repair can be read without reloading the app. */
export function forgetWorldFile() {
  originalWorld = null;
  desktopValues.delete(WORLDS_KEY);
  loadedKeys.delete(WORLDS_KEY);
}

export class UnconfirmedLibrarySave extends Error {
  override name = 'UnconfirmedLibrarySave';
}

/**
 * editLibrary serializes these writes. Unlike project autosave, each edit starts from the
 * last confirmed bytes. A rejected draft must never become the input of the following edit.
 */
export async function saveWorldLibrary(value: string, unconfirmed: string): Promise<void> {
  const storage = storageBridge();
  if (!storage) return localStorage.setItem(WORLDS_KEY, value);
  if (worldSaveBlocked) throw new ProjectConflict(unconfirmed);
  const commit = async () => {
    try {
      await storage.write(WORLDS_KEY, new TextEncoder().encode(value).buffer);
    } catch (error) {
      // A rejected revision was never committed. Keep the visible draft's base until reload.
      if (error instanceof ProjectConflict) throw error;
      // A lost reply can hide a successful save. Never send a second write to find out.
      const previous = readStoredValue(WORLDS_KEY);
      const saved = await readDesktopValue(WORLDS_KEY).catch(() => null);
      if (saved?.value === value) {
        remember(saved);
        return;
      }
      // A disconnected server write could still finish, or its lost reply could be a 409.
      // A queued edit must never adopt a newer remote revision the user hasn't seen.
      if (storage.readForCache) {
        worldSaveBlocked = true;
        throw new UnconfirmedLibrarySave(unconfirmed, { cause: error });
      }
      forgetWorldFile();
      if (!saved || saved.value !== previous)
        throw new UnconfirmedLibrarySave(unconfirmed, { cause: error });
      remember(saved);
      throw error;
    }
    originalWorld = null;
    desktopValues.set(WORLDS_KEY, value);
    loadedKeys.add(WORLDS_KEY);
  };
  const pending = commit();
  pendingWrites.set(WORLDS_KEY, pending);
  try {
    await pending;
  } finally {
    pendingWrites.delete(WORLDS_KEY);
  }
}

/** Removes a value; on desktop the file is emptied, which reads back as no value. */
export function removeStoredValue(key: string): void | Promise<void> {
  if (!storageBridge()) {
    localStorage.removeItem(key);
    return;
  }
  const write = writeStoredValue(key, '');
  desktopValues.delete(key);
  return write;
}

export async function flushDesktopStorage(): Promise<void> {
  await Promise.all(pendingWrites.values());
}

/** Writes not yet stored (desktop disk or server). */
export const hasPendingWrites = () => pendingWrites.size > 0;

// Browser writes finish synchronously. On desktop and the server only the latest
// confirmed list write can release a batch, including after a manual retry.
export function removeAfterIndexSave(keys: readonly string[]) {
  if (!storageBridge()) {
    for (const key of keys) removeStoredValue(key);
    return;
  }
  // A synchronous lobby subscriber can have put the row back before this call.
  if (!pendingWrites.has(PROJECTS_INDEX_KEY)) return;
  const { projects } = parseProjectIndex(readStoredValue(PROJECTS_INDEX_KEY));
  const present = new Set(projects.map(row => 'frameout-project-' + row.id));
  for (const key of keys)
    if (!present.has(key) && key.startsWith('frameout-project-') && relatedProjectFile(key))
      removals.add(key);
}

function cleanRemovedProjects(storage: NonNullable<ReturnType<typeof storageBridge>>) {
  const batch = removals;
  const keys = [...batch];
  const current = () => batch === removals && storage === storageBridge();
  const run = async () => {
    for (const key of keys) {
      if (!current() || pendingWrites.has(PROJECTS_INDEX_KEY) || indexFailure()) return;
      const peer = relatedProjectFile(key)!;
      if (!batch.has(key) || [key, peer].some(k => lastStoredWrite(k) !== 'saved')) continue;
      try {
        if (storage.purgeProject) {
          if (!(await storage.purgeProject(key))) {
            batch.delete(key);
            continue;
          }
        } else if (isDesktop()) {
          await storage.write(key, new ArrayBuffer(0));
          if (!current() || !batch.has(key)) continue;
          await storage.write(peer, new ArrayBuffer(0));
        } else continue;
        if (!current() || !batch.delete(key)) continue;
        for (const file of [key, peer]) {
          desktopValues.delete(file);
          loadedKeys.delete(file);
        }
      } catch {
        // This is no longer a listed project. Keep the cleanup for a later save,
        // without recording an unsaved user edit or blocking a normal exit.
      }
    }
  };
  cleanup = cleanup.then(run);
}
