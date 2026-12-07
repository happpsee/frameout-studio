// @vitest-environment jsdom
import { Blob as NodeBlob, File as NodeFile } from 'node:buffer';
import { expect, it, vi, beforeEach, afterEach } from 'vitest';
import type { Card } from '../../../types';
import { drawingFile, readDrawing, blankDrawing, type Mark } from './drawing-file';
import { filterEagle, indexEagle } from './eagle';
import { stageCamera, defaultStage } from './previs';
import { gridCells } from './sheet';
import { boardPrompt } from './StoryboardPrompt';
import { readShelf, saveAsset, forgetAsset, shelfFile } from './shelf';
import { default as assert } from 'node:assert/strict';

const blobs = vi.hoisted(() => new Map<string, Blob>());
vi.mock('../../project/media-store', () => ({
  getMedia: vi.fn(async (id: string) => blobs.get(id) ?? null),
  putMedia: vi.fn(async (blob: Blob) => {
    const id = 'media-' + crypto.randomUUID();
    blobs.set(id, blob);
    return id;
  }),
  discardImportedMedia: vi.fn(async (id: string) => {
    blobs.delete(id);
  }),
}));
vi.mock('../../../platform', () => ({
  isDesktop: () => false,
  desktopBridge: () => undefined,
  storageBridge: () => undefined,
}));
beforeEach(() => {
  vi.stubGlobal('Blob', NodeBlob);
  vi.stubGlobal('File', NodeFile);
});
afterEach(() => {
  vi.unstubAllGlobals();
  blobs.clear();
});

it('uses an editable PNG and reopens its original image and strokes after moving the file', async () => {
  const raster = new Blob(
    [
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p8sAAAAASUVORK5CYII=',
        'base64',
      ),
    ],
    { type: 'image/png' },
  );
  const marks: Mark[] = [
    {
      kind: 'pen',
      color: '#ee1111',
      size: 0.01,
      points: [
        { x: 0.1, y: 0.2 },
        { x: 0.7, y: 0.6 },
      ],
    },
  ];
  const file = await drawingFile(
    raster,
    { ...blankDrawing(), width: 1, height: 1, base: raster },
    marks,
    '草图',
  );
  expect(file.type).toBe('image/png');
  const restored = await readDrawing(file);
  assert(restored?.base);
  expect(restored.marks).toEqual(marks);
  expect(await restored.base.arrayBuffer()).toEqual(await raster.arrayBuffer());
  const corrupt = new Uint8Array(await file.arrayBuffer());
  corrupt[54] ^= 32;
  await expect(readDrawing(new Blob([corrupt], { type: 'image/png' }))).rejects.toThrow('校验');
  expect(await readDrawing(raster)).toBeNull();
});
it('cuts in reading order, retaining edge pixels from dimensions that do not divide evenly', () => {
  expect(gridCells(5, 7, 2, 2)).toEqual([
    { x: 0, y: 0, w: 2, h: 3 },
    { x: 2, y: 0, w: 3, h: 3 },
    { x: 0, y: 3, w: 2, h: 4 },
    { x: 2, y: 3, w: 3, h: 4 },
  ]);
  expect(() => gridCells(1, 1, 2, 1)).toThrow();
  expect(boardPrompt('推开门\n走向窗边\n抬头', 2)).toContain('第 2 行第 1 列：抬头');
  expect(boardPrompt('推开门\n走向窗边\n抬头', 2)).toContain('第 2 行第 2 列：留白');
});
it('keeps a private media copy for the local shelf, joins concurrent bookmarks and can clear one without affecting the source', async () => {
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => data.set(k, v),
  });
  vi.stubGlobal('navigator', {});
  const card: Card = {
    id: 'pic',
    x: 0,
    y: 0,
    name: '角色',
    src: 'blob:local',
    mediaId: 'media-original',
    kind: 'image',
  };
  const blob = new Blob(['photo'], { type: 'image/png' });
  blobs.set('media-original', blob);
  await Promise.all([saveAsset(card, '人物', '角色'), saveAsset(card, '小提琴', '道具')]);
  const shelf = await readShelf();
  expect(shelf).toHaveLength(2);
  expect(shelf.every(item => item.mediaId !== 'media-original')).toBe(true);
  expect(await (await shelfFile(shelf[0])).text()).toBe('photo');
  await forgetAsset(shelf[0]);
  expect(await readShelf()).toEqual([shelf[1]]);
  expect(blobs.get('media-original')).toBe(blob);
  expect(blobs.has(shelf[0].mediaId)).toBe(false);
});

it('indexes original media in an Eagle library and searches nested folder names and tags', async () => {
  function file(path: string, data: string) {
    const content = new File([data], path.split('/').at(-1)!);
    Object.defineProperty(content, 'webkitRelativePath', { value: 'props.library/' + path });
    return content;
  }
  const raw = file('images/B.info/Vase.png', 'original');
  const assets = await indexEagle([
    file(
      'metadata.json',
      JSON.stringify({
        folders: [{ id: 'base', name: 'Film', children: [{ id: 'bag', name: 'Kitchen' }] }],
      }),
    ),
    file(
      'images/B.info/metadata.json',
      JSON.stringify({ id: 'B', name: 'Vase', ext: 'png', tags: ['Ceramic'], folders: ['bag'] }),
    ),
    file('images/B.info/Vase_thumbnail.png', 'thumbnail'),
    raw,
    file(
      'images/C.info/metadata.json',
      JSON.stringify({ id: 'C', name: 'Removed', ext: 'png', isDeleted: true }),
    ),
    file('images/C.info/Removed.png', 'deleted'),
  ]);
  expect(assets.map(v => v.file)).toEqual([raw]);
  expect(assets[0].type).toBe('image/png');
  expect(assets[0].thumbnail?.name).toBe('Vase_thumbnail.png');
  expect(filterEagle(assets, 'ceramic')).toEqual(assets);
  expect(filterEagle(assets, 'film / kit')).toEqual(assets);
  await expect(indexEagle([file('plain.png', '')])).rejects.toThrow('Eagle');
});

it('projects the camera target at frame center and changes perspective and magnification with physical camera parameters', () => {
  const stage = { ...defaultStage, angle: 0 };
  const project = stageCamera(stage, 1280, 720);
  const center = project([0, 0.95, 0]);
  expect(center.x).toBeCloseTo(640);
  expect(center.y).toBeCloseTo(360);
  const point = project([1, 1, 0]);
  const tele = stageCamera({ ...stage, lens: stage.lens * 2 }, 1280, 720)([1, 1, 0]);
  expect(tele.x - 640).toBeCloseTo(2 * (point.x - 640));
  const near = stageCamera({ ...stage, distance: stage.distance / 2 }, 1280, 720)([1, 1, 0]);
  expect(near.x).toBeGreaterThan(point.x);
  const side = stageCamera({ ...stage, angle: 90 }, 1280, 720)([1, 1, 0]);
  expect(side.x).toBeCloseTo(640);
  expect(project([1, 1, 1]).x).toBeGreaterThan(point.x);
});
