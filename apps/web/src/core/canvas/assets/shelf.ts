import type { Card, ReferenceRole } from '../../../types';
import { loadDesktopKeys, readStoredValue, writeStoredValue } from '../../project/desktop-storage';
import { discardImportedMedia, getMedia, putMedia } from '../../project/media-store';
import { readCardMedia } from '../../project/project-backup';
import { DRAFT_LABEL } from '../card-links';

export const SHELF_KEY = 'frameout-asset-shelf-v1';
export const categories = ['角色', '场景', '道具', '商品', '风格', '其他'] as const;
export type Category = (typeof categories)[number];
const categoryRoles: Partial<Record<Category, ReferenceRole>> = {
  角色: 'character',
  场景: 'scene',
  道具: 'prop',
  商品: 'prop',
  风格: 'style',
};
export const shelfRole = (category: Category) => categoryRoles[category];
export const categoryFor = (card: Card): Category =>
  categories.find(type => !!card.role && shelfRole(type) === card.role) ?? '其他';
export interface ShelfAsset {
  mediaId: string;
  name: string;
  category: Category;
  kind: Card['kind'];
}
export const usable = (card?: Card) =>
  !!card?.src &&
  !card.missingMedia &&
  card.label !== DRAFT_LABEL &&
  (!card.job || card.job.status === 'succeeded');

export async function cardBlob(card: Card) {
  if (!usable(card)) throw new Error('请先恢复素材，或等待生成完成。');
  return readCardMedia(card);
}

export async function readShelf(): Promise<ShelfAsset[]> {
  await loadDesktopKeys([SHELF_KEY]);
  const items: unknown = JSON.parse(readStoredValue(SHELF_KEY) || '[]');
  if (
    !Array.isArray(items) ||
    !items.every(
      item =>
        item &&
        typeof item.mediaId === 'string' &&
        /^media-[\w-]+$/.test(item.mediaId) &&
        typeof item.name === 'string' &&
        categories.includes(item.category) &&
        ['image', 'video', 'audio'].includes(item.kind),
    )
  )
    throw new Error('本机素材库索引无法读取。');
  return items;
}

// Serialize the index update, including across browser tabs. The media itself is immutable.
let lastWrite = Promise.resolve();
function editShelf(change: (items: ShelfAsset[]) => ShelfAsset[]) {
  async function commit() {
    const original = await readShelf();
    const updated = change(original);
    try {
      await writeStoredValue(SHELF_KEY, JSON.stringify(updated));
    } catch (error) {
      await Promise.resolve()
        .then(() => writeStoredValue(SHELF_KEY, JSON.stringify(original)))
        .catch(() => {});
      throw error;
    }
    return updated;
  }
  const write = lastWrite.then(async () =>
    navigator.locks ? await navigator.locks.request(SHELF_KEY, commit) : await commit(),
  );
  lastWrite = write.then(
    () => {},
    () => {},
  );
  return write;
}
export async function saveAsset(card: Card, name: string, category: Category) {
  const label = name.trim();
  if (!label) throw new Error('请填写素材名称。');
  const mediaId = await putMedia(await cardBlob(card));
  try {
    return await editShelf(items => [
      { mediaId, name: label, category, kind: card.kind },
      ...items,
    ]);
  } catch (error) {
    await discardImportedMedia(mediaId).catch(() => {});
    throw error;
  }
}
export async function forgetAsset(asset: ShelfAsset) {
  const updated = await editShelf(items => items.filter(item => item.mediaId !== asset.mediaId));
  await discardImportedMedia(asset.mediaId).catch(() => {});
  return updated;
}
export async function shelfFile(asset: ShelfAsset) {
  const blob = await getMedia(asset.mediaId);
  if (!blob?.size) throw new Error('找不到收藏的原文件。');
  return new File([blob], asset.name + '.' + (blob.type.split('/')[1]?.split(';')[0] || 'bin'), {
    type: blob.type,
  });
}
