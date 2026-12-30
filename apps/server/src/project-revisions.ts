import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { DELETED_PROJECT_RETENTION_MS, queue, type ProjectIndex } from '@frameout/shared';

// API edits and browser saves must share the same queue from checking through replacing the file.
// Like the engine task directory, one storage volume belongs to a single server process.
export function inProjectTurn<T>(root: string, user: number, work: () => Promise<T>) {
  return queue('projects:' + path.resolve(root, 'users', String(user)), work);
}

// Stored values are replaced by rename, never edited in place. Identify the replacement without
// reading all eight versions into memory on every autosave or exposing filesystem metadata.
export async function revisionOf(file: string) {
  try {
    const stat = await fs.stat(file, { bigint: true });
    if (!stat.isFile()) throw new Error('Storage value is not a file');
    return createHash('sha256')
      .update([stat.dev, stat.ino, stat.ctimeNs, stat.mtimeNs, stat.size].join(':'))
      .digest('base64url');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'missing';
    throw error;
  }
}

// Only file pairs known to have just left the trash can be collected. Losing this
// bounded list on restart or eviction leaves an orphan rather than risking a reimport.
// All updates run in the same per-user turn as the corresponding writes.
const expired = new Set<string>();
export function recordTrashRemoval(index: string, before: ProjectIndex, after: ProjectIndex) {
  const project = (id: string) => path.join(path.dirname(index), 'frameout-project-' + id);
  const present = new Set(after.projects.map(row => row.id));
  for (const id of present) expired.delete(project(id));
  const cutoff = Date.now() - DELETED_PROJECT_RETENTION_MS;
  for (const row of before.projects) {
    if (
      row.deletedAt === undefined ||
      row.deletedAt >= cutoff ||
      row.storage === 'legacy' ||
      present.has(row.id)
    )
      continue;
    expired.add(project(row.id));
    if (expired.size > 4096) expired.delete(expired.values().next().value!);
  }
}

// A successful create can reuse identical files before the new row is published.
export function cancelProjectPurge(file: string, peer?: string) {
  expired.delete(file);
  if (peer) expired.delete(peer);
}

export async function purgeExpiredProject(file: string, history: string) {
  if (!expired.has(file)) return false;
  await fs.rm(file, { force: true });
  await fs.rm(history, { force: true });
  expired.delete(file);
  return true;
}
