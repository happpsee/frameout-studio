import { UnconfirmedLibrarySave } from '../project/desktop-storage';
import { discardImportedMedia, putMedia } from '../project/media-store';
import type { WorldAsset } from './world-library';

async function discard(id: string) {
  try {
    await discardImportedMedia(id);
  } catch {
    // Cleanup cannot undo a confirmed save or hide the original write failure.
  }
}

/** A new file is private to this edit until the library can reference it. */
export async function savePicture(image: Blob, save: (mediaId: string) => Promise<unknown>) {
  let id: string | undefined;
  try {
    id = await putMedia(image, pending => (id = pending));
    await save(id);
  } catch (error) {
    if (id && !(error instanceof UnconfirmedLibrarySave)) await discard(id);
    throw error;
  }
}

/** Only release files explicitly replaced or removed, after the edited library is saved. */
export async function discardUnusedPictures(ids: Set<string>, assets: WorldAsset[]) {
  // Preserved rows from missing worlds have not been through cleanLibrary.
  for (const asset of assets) {
    if (!Array.isArray(asset.looks)) continue;
    for (const look of asset.looks) {
      if (!Array.isArray(look?.images)) continue;
      for (const image of look.images) ids.delete(image?.mediaId);
    }
  }
  for (const id of ids) await discard(id);
}
