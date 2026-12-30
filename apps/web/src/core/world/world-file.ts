import { msg } from '../../i18n';
import { readStoredValue, saveWorldLibrary, WORLDS_KEY } from '../project/desktop-storage';
import type { WorldAsset, WorldLibrary } from './world-library';

// A world and asset may survive cleaning even when individual looks or images did not.
// Accept sparse older rows, but never let an unrelated edit silently discard a stored entry.
function lostPictures(original: WorldAsset, clean: WorldAsset) {
  if (original.looks === undefined) return false;
  if (!Array.isArray(original.looks)) return true;
  if (!original.looks.length) return false;
  return (
    original.looks.length !== clean.looks.length ||
    original.looks.some((look, i) => {
      const next = clean.looks[i];
      return (
        !look ||
        next.id !== look.id ||
        (look.images !== undefined &&
          (!Array.isArray(look.images) || next.images.length !== look.images.length))
      );
    })
  );
}

/** Show any usable rows, but never replace an unreadable file or silently drop damaged rows. */
export function readWorldFile(cleanLibrary: (raw: unknown) => WorldLibrary, editing: boolean) {
  const raw = readStoredValue(WORLDS_KEY);

  let value: Partial<WorldLibrary> | null;
  try {
    value = raw === null ? { worlds: [], assets: [] } : JSON.parse(raw);
  } catch {
    value = null;
  }
  const clean = cleanLibrary(value);
  // Older imports could leave assets whose original world is on a different device.
  // Keep those rows out of the UI but preserve their full data across unrelated edits.
  const worlds = new Set(clean.worlds.map(world => world.id));
  const orphans = Array.isArray(value?.assets)
    ? value.assets.filter(
        asset => typeof asset?.worldId === 'string' && asset.worldId && !worlds.has(asset.worldId),
      )
    : [];
  const damaged =
    !Array.isArray(value?.worlds) ||
    !Array.isArray(value.assets) ||
    value.worlds.length !== clean.worlds.length ||
    value.assets.length !== clean.assets.length + orphans.length ||
    value.assets
      .filter(asset => worlds.has(asset.worldId))
      .some((asset, i) => lostPictures(asset, clean.assets[i]));
  if (damaged && editing) {
    throw new Error(
      msg(
        '世界观文件损坏，已保留原文件。请恢复备份后重试。',
        'World library damaged. The original file is intact. Restore a backup and retry.',
      ),
    );
  }
  return {
    library: damaged ? { ...clean, damaged: true as const } : clean,
    orphans,
    save: () =>
      saveWorldLibrary(
        JSON.stringify({ worlds: clean.worlds, assets: [...clean.assets, ...orphans] }),
        msg(
          '无法确认世界观是否已保存。请重新打开应用核对后再操作。',
          'Could not confirm the world library save. Reopen the app to check before retrying.',
        ),
      ),
  };
}
