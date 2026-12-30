import { beforeEach, expect, it, vi } from 'vitest';
import { discardImportedMedia, putMedia } from '../project/media-store';
import { lookVersion } from '../storyboard/input-versions';
import {
  createAsset,
  createWorld,
  editLibrary,
  loadLibrary,
  removeAsset,
  resetLibraryForTests,
  setLookImage,
  UnconfirmedLibrarySave,
  WORLDS_KEY,
  type WorldAsset,
  type WorldLibrary,
} from './world-library';

const pictures = vi.hoisted(() => new Set<string>());
vi.mock('../project/media-store', () => ({
  putMedia: vi.fn(async () => {
    const id = 'media-' + crypto.randomUUID();
    pictures.add(id);
    return id;
  }),
  discardImportedMedia: vi.fn(async (id: string) => void pictures.delete(id)),
}));

const picture = new Blob(['sheet'], { type: 'image/png' });
const saved = (): WorldLibrary => JSON.parse(localStorage.getItem(WORLDS_KEY)!);
const front = (asset: WorldAsset) => asset.looks[0].images[0].mediaId;
const replace = (asset: WorldAsset) => setLookImage(asset.id, asset.looks[0].id, '正面', picture);
let actor: WorldAsset;

beforeEach(async () => {
  localStorage.clear();
  pictures.clear();
  resetLibraryForTests();
  const world = await createWorld('港口');
  actor = await createAsset(world.id, 'character', '小雨', picture);
});

function rejectSave(error: Error) {
  vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => {
    throw error;
  });
}

it('keeps the first look revision across replacements and appends unnamed views', async () => {
  const firstRevision = lookVersion(actor, actor.looks[0]);
  await replace(actor);
  await replace(actor);
  await setLookImage(actor.id, actor.looks[0].id, '', picture);
  await setLookImage(actor.id, actor.looks[0].id, '', picture);
  const look = saved().assets[0].looks[0];
  expect(look.originalVersion).toBe(firstRevision);
  expect(look.images.map(image => image.view)).toEqual(['正面', '', '']);
  expect([...pictures]).toEqual(look.images.map(image => image.mediaId));
});

it('rolls back the fresh image when the asset vanishes during the write', async () => {
  let finish!: () => void;
  vi.mocked(putMedia).mockImplementationOnce(
    () =>
      new Promise(resolve => {
        finish = () => {
          pictures.add('media-late');
          resolve('media-late');
        };
      }),
  );
  const pending = replace(actor);
  await removeAsset(actor.id);
  finish();
  await expect(pending).rejects.toThrow();
  expect(saved().assets).toEqual([]);
  expect(pictures.size).toBe(0);
});

it('rejects a missing look without touching its siblings', async () => {
  await expect(setLookImage(actor.id, 'missing', '正面', picture)).rejects.toThrow();
  expect([...pictures]).toEqual([front(actor)]);
  expect(saved().assets[0]).toEqual(actor);
});

it('removes the new picture only after a definite replacement failure', async () => {
  rejectSave(new Error('full'));
  await expect(replace(actor)).rejects.toThrow('full');
  expect([...pictures]).toEqual([front(actor)]);
  expect(saved().assets[0]).toEqual(actor);
});

it('retains both pictures when the replacement might have been saved', async () => {
  rejectSave(new UnconfirmedLibrarySave('offline'));
  await expect(replace(actor)).rejects.toBeInstanceOf(UnconfirmedLibrarySave);
  expect(discardImportedMedia).not.toHaveBeenCalled();
  expect(pictures.has(front(actor))).toBe(true);
  expect(pictures.size).toBe(2);
});

it.each(['adding', 'replacing'])(
  'discards an unacknowledged media write before %s an image to the library',
  async action => {
    vi.mocked(putMedia).mockImplementationOnce(async (_, unconfirmed) => {
      pictures.add('media-unknown');
      unconfirmed?.('media-unknown');
      throw new Error('no response');
    });
    const pending =
      action === 'adding'
        ? createAsset(actor.worldId, 'character', '小雪', picture)
        : replace(actor);
    await expect(pending).rejects.toThrow('no response');
    expect(saved().assets).toEqual([actor]);
    expect([...pictures]).toEqual([front(actor)]);
  },
);

it('removes pictures from the committed asset instead of a stale in-memory snapshot', async () => {
  const other = await createAsset(actor.worldId, 'character', '小雪');
  const fresh = saved();
  // Another tab saved a new picture, leaving the original with a different character.
  fresh.assets[1].looks[0].images = fresh.assets[0].looks[0].images;
  fresh.assets[0].looks[0].images = [{ view: '正面', mediaId: 'media-current' }];
  pictures.add('media-current');
  localStorage.setItem(WORLDS_KEY, JSON.stringify(fresh));
  await removeAsset(actor.id);
  expect(saved().assets[0].id).toBe(other.id);
  expect([...pictures]).toEqual([front(actor)]);
  expect(discardImportedMedia).toHaveBeenCalledWith('media-current');
});

it('keeps shared images until the last reference is removed and discards each file once', async () => {
  const other = await createAsset(actor.worldId, 'prop', '雨伞');
  await editLibrary(draft => {
    draft.assets[1].looks[0].images.push(
      { mediaId: front(actor), view: '' },
      { mediaId: front(actor), view: '背面' },
    );
  });
  await replace(actor);
  expect(pictures.has(front(actor))).toBe(true);
  await removeAsset(other.id);
  expect(discardImportedMedia).toHaveBeenCalledTimes(1);
  expect([...pictures]).toEqual([front(saved().assets[0])]);
});

it('retains pictures referenced by preserved assets from unavailable worlds', async () => {
  const file = saved();
  const orphan = { ...actor, id: 'remote', worldId: 'other-world' };
  file.assets.push(orphan);
  localStorage.setItem(WORLDS_KEY, JSON.stringify(file));
  await removeAsset(actor.id);
  expect((await loadLibrary()).assets).toEqual([]);
  expect(saved().assets).toEqual([orphan]);
  expect([...pictures]).toEqual([front(actor)]);
});

it.each([new Error('full'), new UnconfirmedLibrarySave('offline')])(
  'never erases an original picture after an unsuccessful removal (%s)',
  async error => {
    rejectSave(error);
    await expect(removeAsset(actor.id)).rejects.toBe(error);
    expect(discardImportedMedia).not.toHaveBeenCalled();
    expect([...pictures]).toEqual([front(actor)]);
  },
);

it('does not roll back a saved replacement when deleting the old file fails', async () => {
  vi.mocked(discardImportedMedia).mockRejectedValueOnce(new Error('offline'));
  await replace(actor);
  const current = front(saved().assets[0]);
  expect(current).not.toBe(front(actor));
  expect(pictures.has(current)).toBe(true);
  expect(discardImportedMedia).toHaveBeenCalledOnce();
});
