// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';
import { createWorld, loadLibrary, resetLibraryForTests } from '../world/world-library';
import { importTeamAsset, keepAsOwn, switchTeamVersion } from './team-import';
import type { TeamVersion } from './team-library';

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
