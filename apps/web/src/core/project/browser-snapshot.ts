import { storageBridge } from '../../platform';
import { ProjectConflict, readStoredValue } from './desktop-storage';
import { findProject } from './projects';

/** Browser storage has no server revisions. Compare both raw values before writing either one.
 * Keep this synchronous for pagehide. This detects completed edits, not simultaneous writes.
 */
export function browserSnapshot(id: string, keys: { project: string; checkpoints: string }) {
  if (storageBridge()) return;
  const known = new Map(Object.values(keys).map(key => [key, readStoredValue(key)]));
  const listed = !!findProject(id);
  const matches = () => {
    for (const [key, expected] of known) if (readStoredValue(key) !== expected) return false;
    return true;
  };
  return {
    matches,
    hasInlineVersions() {
      const raw = known.get(keys.project);
      return (
        raw?.includes('"checkpoints"') && matches() && Array.isArray(JSON.parse(raw)?.checkpoints)
      );
    },
    verify() {
      if (listed) {
        const current = findProject(id);
        if (!current || current.deletedAt !== undefined) throw new ProjectConflict();
      }
      if (!matches()) throw new ProjectConflict();
    },
    wrote(key: string, value: string) {
      known.set(key, value);
    },
  };
}
