// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';
import { initialState, restoreProject, serializeProject } from '../project/project';
import { castInText, planPictures, withCast } from './cast';
import {
  addLook,
  createAsset,
  createWorld,
  loadLibrary,
  resetLibraryForTests,
  setLookImage,
  updateAsset,
  type WorldLibrary,
} from './world-library';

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
vi.mock('../../platform', () => ({
  isDesktop: () => false,
  desktopBridge: () => undefined,
  storageBridge: () => undefined,
}));

beforeEach(() => {
  localStorage.clear();
  blobs.clear();
  resetLibraryForTests();
});

it('keeps worlds, assets, looks and their pictures when the app starts again', async () => {
  const world = await createWorld('哈利波特宇宙');
  const asset = await createAsset(world.id, 'character', '邓布利多', new Blob(['a']));
  await updateAsset(asset.id, { aliases: ['校长'], description: '银白长须' });
  const young = await addLook(asset.id, '年轻');
  await setLookImage(asset.id, young.id, '正面', new Blob(['b']));
  resetLibraryForTests();
  const library = await loadLibrary();
  expect(library.worlds.map(item => item.name)).toEqual(['哈利波特宇宙']);
  expect(library.assets[0]).toMatchObject({ name: '邓布利多', aliases: ['校长'] });
  expect(library.assets[0].looks.map(look => [look.name, look.images.length])).toEqual([
    ['默认', 1],
    ['年轻', 1],
  ]);
});

function library(): WorldLibrary {
  const look = (id: string, name: string) => ({ id, name, description: '', images: [] });
  const asset = (id: string, name: string, aliases: string[], worldId = 'hp') => ({
    id,
    worldId,
    kind: 'character' as const,
    name,
    aliases,
    description: name + '的设定',
    looks: [look(id + '-old', '老年'), look(id + '-young', '年轻')],
    createdAt: 0,
  });
  return {
    worlds: [
      { id: 'hp', name: '哈利波特宇宙', setting: '', createdAt: 0 },
      { id: 'other', name: '雾港', setting: '', createdAt: 0 },
    ],
    assets: [
      asset('dumbledore', '邓布利多', ['校长']),
      asset('harry', '哈利', []),
      asset('hermione', '赫敏', []),
      asset('stranger', '邓布利多', [], 'other'),
    ],
  };
}

it('finds the cast a shot names, by name or alias, in the look this episode uses', () => {
  const world = {
    id: 'hp',
    cast: [
      { assetId: 'harry', lookId: 'harry-young' },
      { assetId: 'dumbledore', lookId: 'dumbledore-old' },
    ],
  };
  const hits = castInText('校长把分院帽戴到哈利头上，@赫敏在旁边看', world, library());
  expect(hits.map(hit => [hit.asset.id, hit.look.name])).toEqual([
    ['dumbledore', '老年'],
    ['harry', '年轻'],
    // Not in the cast, but named with @ and of the same world: its first look.
    ['hermione', '老年'],
  ]);
  // Another world's asset of the same name is never brought in.
  expect(hits.some(hit => hit.asset.worldId !== 'hp')).toBe(false);
  // A name outside the cast without @ is left alone.
  expect(castInText('赫敏在看书', world, library())).toEqual([]);
  expect(withCast('镜头', hits.slice(0, 1))).toContain('邓布利多（老年）：邓布利多的设定');
});

it('reads Latin names as whole words, and gives everyone named a picture before anyone gets two', () => {
  const data = library();
  data.assets[1].name = 'Tom';
  for (const asset of data.assets)
    for (const look of asset.looks)
      look.images = ['正面', '侧面', '背面'].map(view => ({ mediaId: `${look.id}-${view}`, view }));
  const world = { id: 'hp', cast: [{ assetId: 'harry', lookId: 'harry-old' }] };
  expect(castInText('a tomato on the table', world, data)).toEqual([]);
  expect(castInText('TOM walks in', world, data).map(hit => hit.asset.id)).toEqual(['harry']);
  const hits = castInText('@邓布利多看着@赫敏，Tom 走进来', world, data);
  const plan = planPictures(hits, 4);
  expect(plan.picked.map(item => `${item.hit.asset.id}:${item.view}`)).toEqual([
    'dumbledore:正面',
    'hermione:正面',
    'harry:正面',
    'dumbledore:侧面',
  ]);
  expect(planPictures(hits, 2).without.map(hit => hit.asset.id)).toEqual(['harry']);
});

it('keeps the project’s world and what each card was made with through save and load', () => {
  const project = initialState();
  project.world = { id: 'hp', cast: [{ assetId: 'harry', lookId: 'harry-young' }] };
  project.cards = [
    {
      id: 'c',
      x: 0,
      y: 0,
      name: '镜头',
      src: 'https://media.example/a.png',
      kind: 'image',
      cast: [{ assetId: 'harry', lookId: 'harry-young' }],
    },
  ];
  const restored = restoreProject(serializeProject(project));
  expect(restored.world).toEqual(project.world);
  expect(restored.cards[0].cast).toEqual(project.cards[0].cast);
});
