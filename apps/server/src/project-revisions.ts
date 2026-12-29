import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { queue } from '@frameout/shared';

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
