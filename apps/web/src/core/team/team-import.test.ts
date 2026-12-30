// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';
import { discardImportedMedia, putMedia } from '../project/media-store';
import {
  UnconfirmedLibrarySave,
  createWorld,
  editLibrary,
  loadLibrary,
  removeAsset,
  resetLibraryForTests,
} from '../world/world-library';
import { importTeamAsset, keepAsOwn, switchTeamVersion } from './team-import';
import { teamPicture, type TeamVersion } from './team-library';

const blobs = vi.hoisted(() => new Map<string, Blob>());
vi.mock('../project/media-store', () => ({
  getMedia: vi.fn(async (id: string) => blobs.get(id) ?? null),
  putMedia: vi.fn(async (blob: Blob) => {
    const id = 'media-' + crypto.randomUUID();
    blobs.set(id, blob);
    return id;
  }),
  discardImportedMedia: vi.fn(async (id: string) => void blobs.delete(id)),
}));
vi.mock('./team-library', () => ({
  teamPicture: vi.fn(async (_team: string, hash: string) => new Blob([hash])),
}));
vi.mock('../../platform', () => ({
  isDesktop: () => false,
  desktopBridge: () => undefined,
  storageBridge: () => undefined,
}));

const version = (number: number, description: string): TeamVersion => ({
  assetId: 'team-asset',
  number,
  publishedBy: 'owner@example.test',
  publishedAt: '2026-12-06T07:00:00Z',
  content: {
    kind: 'character',
    name: '阿青',
    aliases: [],
    description,
    world: '雨港',
    looks: [
      {
        id: 'look-1',
        name: '默认',
        description: '',
        images: [{ hash: `h${number}`, view: '正面' }],
      },
    ],
  },
});

beforeEach(() => {
  localStorage.clear();
  blobs.clear();
  resetLibraryForTests();
});

function delayPicture() {
  let begin!: () => void;
  let finish!: (picture: Blob) => void;
  const started = new Promise<void>(resolve => (begin = resolve));
  const picture = new Promise<Blob>(resolve => (finish = resolve));
  vi.mocked(teamPicture).mockImplementationOnce(() => {
    begin();
    return picture;
  });
  return { started, release: () => finish(new Blob(['delayed'])) };
}

async function firstCopy() {
  const world = await createWorld('雨夜组');
  return importTeamAsset('team-1', version(1, '短发'), world.id);
}

it('keeps a picture still used by another asset after a version switch', async () => {
  const copy = await firstCopy();
  await editLibrary(draft => {
    draft.assets.push({ ...copy, id: 'personal-copy', fromTeam: undefined });
  });
  await switchTeamVersion(copy.id, version(2, '长发'));
  expect(blobs.has(copy.looks[0].images[0].mediaId)).toBe(true);
  expect(blobs.size).toBe(2);
});

function failSave(error = new Error('full')) {
  vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => {
    throw error;
  });
}

it('keeps a team copy at its version until switched, can go back, and can become one’s own', async () => {
  const world = await createWorld('雨夜组');
  const copy = await importTeamAsset('team-1', version(1, '短发'), world.id);
  // Bringing it in again gives the same copy.
  expect((await importTeamAsset('team-1', version(1, '短发'), world.id)).id).toBe(copy.id);
  expect(copy.fromTeam).toEqual({ teamId: 'team-1', assetId: 'team-asset', version: 1 });

  await switchTeamVersion(copy.id, version(2, '长发'));
  let saved = (await loadLibrary()).assets[0];
  expect([saved.description, saved.fromTeam]).toEqual([
    '长发',
    { teamId: 'team-1', assetId: 'team-asset', version: 2, before: 1 },
  ]);
  // The look keeps its id, so a cast that chose it still does; the old picture is let go.
  expect(saved.looks[0].id).toBe('look-1');
  expect([...blobs.values()]).toHaveLength(1);

  await switchTeamVersion(copy.id, version(1, '短发'));
  expect((await loadLibrary()).assets[0].description).toBe('短发');

  await keepAsOwn(copy.id);
  saved = (await loadLibrary()).assets[0];
  expect(saved.fromTeam).toBeUndefined();
  expect(saved.description).toBe('短发');
});

it('keeps the original pictures when a delayed switch finishes after detaching the copy', async () => {
  const copy = await firstCopy();
  const original = copy.looks[0].images[0].mediaId;
  const picture = delayPicture();
  const pending = switchTeamVersion(copy.id, version(2, '长发'));
  await picture.started;
  await keepAsOwn(copy.id);
  picture.release();
  await pending;

  resetLibraryForTests();
  const [saved] = (await loadLibrary()).assets;
  expect(saved.fromTeam).toBeUndefined();
  expect(saved.description).toBe('短发');
  expect([...blobs.keys()]).toEqual([original]);
});

it('discards only the new downloads if the copy was removed while switching', async () => {
  const copy = await firstCopy();
  const picture = delayPicture();
  const pending = switchTeamVersion(copy.id, version(2, '长发'));
  await picture.started;
  await removeAsset(copy.id);
  vi.mocked(discardImportedMedia).mockClear();
  picture.release();
  await pending;

  expect((await loadLibrary()).assets).toEqual([]);
  expect(discardImportedMedia).not.toHaveBeenCalledWith(copy.looks[0].images[0].mediaId);
  expect(blobs.size).toBe(0);
});

it('does not overwrite a newer choice when an earlier download finishes last', async () => {
  const copy = await firstCopy();
  const picture = delayPicture();
  const pending = switchTeamVersion(copy.id, version(2, '长发'));
  await picture.started;
  await switchTeamVersion(copy.id, version(3, '卷发'));
  const current = (await loadLibrary()).assets[0].looks[0].images[0].mediaId;
  picture.release();
  await pending;

  resetLibraryForTests();
  const [saved] = (await loadLibrary()).assets;
  expect(saved.fromTeam).toMatchObject({ version: 3, before: 1 });
  expect(saved.description).toBe('卷发');
  expect([...blobs.keys()]).toEqual([current]);
});

it('does not switch a copy to another team asset or to the version it already uses', async () => {
  const copy = await firstCopy();
  vi.mocked(teamPicture).mockClear();
  await switchTeamVersion(copy.id, { ...version(2, '长发'), assetId: 'somebody-else' });
  await switchTeamVersion(copy.id, version(1, '短发'));
  expect(teamPicture).not.toHaveBeenCalled();
  expect((await loadLibrary()).assets[0].fromTeam).toEqual(copy.fromTeam);
  expect([...blobs.keys()]).toEqual([copy.looks[0].images[0].mediaId]);
});

it('returns the winning copy and removes redundant downloads on concurrent imports', async () => {
  const world = await createWorld('雨夜组');
  const picture = delayPicture();
  const pending = importTeamAsset('team-1', version(1, '短发'), world.id);
  await picture.started;
  const other = await importTeamAsset('team-1', version(2, '长发'), world.id);
  picture.release();
  const copy = await pending;

  expect(copy.id).toBe(other.id);
  expect(copy.fromTeam?.version).toBe(2);
  resetLibraryForTests();
  expect((await loadLibrary()).assets.map(asset => asset.id)).toEqual([other.id]);
  expect([...blobs.keys()]).toEqual([other.looks[0].images[0].mediaId]);
});

it('does not leave an orphan if the destination world disappears during import', async () => {
  const world = await createWorld('雨夜组');
  const picture = delayPicture();
  const pending = importTeamAsset('team-1', version(1, '短发'), world.id);
  await picture.started;
  await editLibrary(draft => void draft.worlds.pop());
  picture.release();
  await expect(pending).rejects.toThrow();
  expect((await loadLibrary()).assets).toEqual([]);
  expect(blobs.size).toBe(0);
});

it('cleans up successful sibling writes even if another image already failed', async () => {
  const world = await createWorld('雨夜组');
  const next = version(1, '短发');
  next.content.looks.push({ ...next.content.looks[0], id: 'look-2' });
  const picture = delayPicture();
  vi.mocked(teamPicture).mockRejectedValueOnce(new Error('offline'));
  const pending = importTeamAsset('team-1', next, world.id);
  await picture.started;
  picture.release();
  await expect(pending).rejects.toThrow('offline');
  expect((await loadLibrary()).assets).toEqual([]);
  expect(blobs.size).toBe(0);
});

it('also removes an unconfirmed media write when the library was never committed', async () => {
  const world = await createWorld('雨夜组');
  vi.mocked(putMedia).mockImplementationOnce(async (picture, unconfirmed) => {
    blobs.set('media-lost-response', picture);
    unconfirmed?.('media-lost-response');
    throw new Error('lost response');
  });
  await expect(importTeamAsset('team-1', version(1, '短发'), world.id)).rejects.toThrow(
    'lost response',
  );
  expect(blobs.size).toBe(0);
});

it('removes downloaded pictures if the world cannot save a new copy', async () => {
  const world = await createWorld('雨夜组');
  failSave();
  await expect(importTeamAsset('team-1', version(1, '短发'), world.id)).rejects.toThrow('full');
  expect(blobs.size).toBe(0);
  expect((await loadLibrary()).assets).toEqual([]);
});

it('keeps only the original pictures if saving the switch fails', async () => {
  const copy = await firstCopy();
  failSave();
  await expect(switchTeamVersion(copy.id, version(2, '长发'))).rejects.toThrow('full');
  resetLibraryForTests();
  expect((await loadLibrary()).assets[0].fromTeam).toEqual(copy.fromTeam);
  expect([...blobs.keys()]).toEqual([copy.looks[0].images[0].mediaId]);
});

it('keeps both sets of pictures when the library write may already have succeeded', async () => {
  const copy = await firstCopy();
  const unknown = new UnconfirmedLibrarySave('offline');
  failSave(unknown);
  await expect(switchTeamVersion(copy.id, version(2, '长发'))).rejects.toBe(unknown);
  expect(blobs.size).toBe(2);
  expect(discardImportedMedia).not.toHaveBeenCalled();
});
