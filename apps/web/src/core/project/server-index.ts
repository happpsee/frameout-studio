import { STORAGE_REVISION } from '@frameout/shared';
import { msg } from '../../i18n';
import { ProjectConflict, UnconfirmedIndexSave } from './desktop-storage';
import { mergeIndex } from './merge-index';

interface Snapshot {
  text: string | null;
  revision: string;
}
const conflict = () => new ProjectConflict('Project list conflict');

/**
 * The lobby edits a cached list. Keep its last acknowledged input separate from what we actually
 * wrote: rows added by other devices are absent from the next local edit, not deletions.
 * The per-key queue in desktop-storage serializes local changes.
 */
export function serverIndex(
  initial: Snapshot,
  read: () => Promise<Snapshot>,
  put: (body: ArrayBuffer, expected: string) => Promise<Response>,
  confirmed?: (revision: string) => void,
) {
  let seen = initial.text;
  let latest = initial;
  return async (bytes: ArrayBuffer) => {
    const local = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    // The lobby omits unknown fields on every write. Remember those from our own snapshot
    // so a later trash operation can distinguish them from a concurrent server update.
    const nextSeen = mergeIndex(seen, local, seen);
    // Retry only a definite stale revision, never a timeout or an ambiguous write failure.
    for (let attempt = 0; attempt < 3; attempt++) {
      let merged;
      try {
        merged = latest.text === seen ? nextSeen : mergeIndex(seen, local, latest.text);
      } catch (error) {
        if (error instanceof Error && error.name === 'ProjectIndexConflictError') throw conflict();
        throw error;
      }
      const answer = await put(new TextEncoder().encode(merged).buffer, latest.revision).catch(
        () => null,
      );
      if (answer?.status === 409) {
        latest = await read();
        continue;
      }
      const revision = answer?.headers.get(STORAGE_REVISION);
      if (answer?.ok && revision) latest = { text: merged, revision };
      else {
        if (answer && !answer.ok && answer.status < 500)
          throw new Error('storage ' + answer.status);
        // If only the acknowledgement was lost, rolling back an import would delete the
        // canvas and media of a live row. Verify once, without sending another PUT.
        const check = await read().catch(() => null);
        if (!check || check.text !== merged)
          throw new UnconfirmedIndexSave(
            msg(
              '尚未确认项目列表是否保存。请先在项目大厅重试保存列表，避免重复导入。',
              'Could not confirm the project list save. Retry saving in Projects before importing again.',
            ),
          );
        latest = check;
      }
      seen = nextSeen;
      confirmed?.(latest.revision);
      return;
    }
    throw conflict();
  };
}
