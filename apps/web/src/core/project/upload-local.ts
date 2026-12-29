// Projects made in this browser before signing in, copied to the server in one go: each project,
// its saved versions and its media. They stay in this browser too. A project already on the
// server (by id) is skipped, so running it again only copies what is new.
import { storageBridge } from '../../platform';
import { msg } from '../../i18n';
import { parseProjectIndex } from './merge-index';
import { browserMedia, encodeMedia } from './media-store';
import {
  CHECKPOINTS_STORAGE_KEY,
  PROJECT_STORAGE_KEY,
  PROJECTS_INDEX_KEY,
  readStoredValue,
  writeStoredValue,
} from './desktop-storage';

function parse(raw: string | ArrayBuffer | null) {
  try {
    return parseProjectIndex(
      raw === null || typeof raw === 'string'
        ? raw
        : new TextDecoder('utf-8', { fatal: true }).decode(raw),
    );
  } catch {
    throw new Error(
      msg(
        '项目列表无法读取，已停止上传。请检查浏览器和服务器上的项目列表。',
        'Upload stopped. Check the project lists in this browser and on the server.',
      ),
    );
  }
}
const bytes = (text: string) => new TextEncoder().encode(text).buffer as ArrayBuffer;

/** The projects in this browser's own storage (not deleted). */
const browserProjects = () =>
  parse(localStorage.getItem(PROJECTS_INDEX_KEY)).projects.filter(
    entry => entry.deletedAt === undefined,
  );

/** How many of them are not on the server yet (its project list, as the page last read it). */
export function browserProjectsToUpload() {
  try {
    const server = new Set(parse(readStoredValue(PROJECTS_INDEX_KEY)).projects.map(p => p.id));
    return browserProjects().filter(entry => !server.has(entry.id)).length;
  } catch {
    return null;
  }
}

/** Copies them to the server storage; returns how many were copied. */
export async function uploadBrowserProjects(progress?: (done: number, total: number) => void) {
  const storage = storageBridge();
  if (!storage) throw new Error('No server storage');
  const stored = await storage.read(PROJECTS_INDEX_KEY);
  const server = parse(stored);
  const have = new Set(server.projects.map(entry => entry.id));
  const todo = browserProjects().filter(entry => !have.has(entry.id));
  for (const [done, { storage: where, ...entry }] of todo.entries()) {
    progress?.(done, todo.length);
    const legacy = where === 'legacy';
    const project = localStorage.getItem(
      legacy ? PROJECT_STORAGE_KEY : `frameout-project-${entry.id}`,
    );
    if (!project) continue;
    const checkpoints = localStorage.getItem(
      legacy ? CHECKPOINTS_STORAGE_KEY : `frameout-checkpoints-${entry.id}`,
    );
    // Every media file the project, its versions or its cover names.
    const text = project + (checkpoints ?? '') + JSON.stringify(entry);
    for (const id of new Set(text.match(/media-[0-9a-f]{32}/g))) {
      const blob = await browserMedia(id).catch(() => null);
      if (blob) await storage.write(id, await encodeMedia(blob));
    }
    await storage.write(`frameout-project-${entry.id}`, bytes(project));
    if (checkpoints) await storage.write(`frameout-checkpoints-${entry.id}`, bytes(checkpoints));
    // After each project, so stopping halfway keeps the ones already copied.
    if (!storage.versionedIndex) {
      // Older hosts cannot reconcile writes. Preserve the fresh list loaded for this upload.
      server.projects.push(entry);
      await storage.write(PROJECTS_INDEX_KEY, bytes(JSON.stringify(server)));
      continue;
    }
    // Append to the same local base the lobby edits. The server writer reconciles any
    // other projects from the fresh read above without treating them as local creations.
    const index = parse(readStoredValue(PROJECTS_INDEX_KEY));
    if (!index.projects.some(project => project.id === entry.id)) index.projects.push(entry);
    await writeStoredValue(PROJECTS_INDEX_KEY, JSON.stringify(index));
  }
  progress?.(todo.length, todo.length);
  return todo.length;
}
