import { Blob as NodeBlob } from 'node:buffer';
import { afterEach, expect, test, vi } from 'vitest';
import type { ProjectState } from '../../types';
import { parseForeignCanvas } from './foreign-canvas';
import { loadDesktopStorage, readStoredValue } from './desktop-storage';
import { getMedia } from './media-store';
import { importProjectBackup } from './project-backup';
import { projectDataKeys } from './projects';

afterEach(() => vi.unstubAllGlobals());
// Public exporter: bozoyan/Tapnow-Studio, Tapnow Studio-V2.6-1.html, handleSaveProject.
// Node/connection fields here are from its text, media input and generation nodes.
const nodes = [
  { id: 'note', type: 'text-node', x: -120, y: 14, settings: { text: 'Walk through the frame.' } },
  { id: 'image', type: 'input-image', x: 120, y: -250, content: 'data:image/png;base64,aW1hZ2U=' },
  {
    id: 'video',
    type: 'gen-video',
    x: 620,
    y: 42,
    settings: { videoPrompt: 'Walk slowly', model: 'example' },
  },
  { id: 'other', type: 'image-compare', x: 0, y: 55 },
];
const edges = [
  { from: 'note', to: 'video' },
  { from: 'image', to: 'video' },
  { from: 'image', to: 'other' },
];
test('restores a Tapnow Studio full export with local media, coordinates, notes, references and a summary', async () => {
  vi.stubGlobal('Blob', NodeBlob);
  const files = new Map<string, ArrayBuffer>();
  vi.stubGlobal('frameoutDesktop', {
    storage: {
      read: async (k: string) => files.get(k) ?? null,
      write: async (k: string, data: ArrayBuffer) => {
        files.set(k, data);
      },
    },
  });
  await loadDesktopStorage();
  const fetchLocal = vi.spyOn(globalThis, 'fetch');
  const file = new Blob([
    JSON.stringify({
      version: '2.5.7',
      projectName: 'Garden',
      nodes,
      connections: edges,
      view: { x: 3, y: 10, zoom: 1.2 },
      history: [{ key: 'discard' }],
      chatSessions: [{ key: 'discard' }],
    }),
  ]);
  const result = await importProjectBackup(file);
  expect(fetchLocal.mock.calls.every(call => String(call[0]).startsWith('data:'))).toBe(true);
  expect(result.canvasImport).toMatchObject({
    cards: 2,
    notes: 1,
    links: 2,
    skippedNodes: ['image-compare'],
    skippedLinks: 1,
    remote: 0,
  });
  const saved: ProjectState = JSON.parse(
    readStoredValue(projectDataKeys(result.project.id).project)!,
  );
  expect(saved.title).toBe('Garden');
  expect(saved.camera).toEqual({ x: 3, y: 10, zoom: 1.2 });
  expect(saved.notes![0]).toMatchObject({ x: -120, y: 14, text: 'Walk through the frame.' });
  const [image, video] = saved.cards;
  expect(image).toMatchObject({ x: 120, y: -250, src: '' });
  expect(await (await getMedia(image.mediaId!))?.text()).toBe('image');
  expect(video).toMatchObject({
    label: '待生成',
    prompt: 'Walk slowly',
    referenceIds: [image.id],
    textIds: [saved.notes![0].id],
  });
  expect(JSON.stringify(saved)).not.toContain('discard');
});

test('accepts localized filenames and selected Tapnow workflows; unrelated graph JSON stays unrecognized', () => {
  const result = parseForeignCanvas(
    { version: '2.8', type: 'workflow', nodes, connections: edges },
    '部分画布.json',
  )!;
  expect(result.state.title).toBe('部分画布');
  expect(result.summary.format).toBe('Tapnow Studio V2.6');
  expect(parseForeignCanvas({ nodes, connections: edges })).toBeUndefined();
  expect(
    parseForeignCanvas({ version: '2.8', type: 'keys', nodes, connections: edges }),
  ).toBeUndefined();
});

test.each([
  ['libtv', 'projectUuid'],
  ['tapnow', 'shareId'],
])(
  'accepts saved BeefTV %s transfers and counts unknown links or missing media',
  (provider, idKey) => {
    const snapshot = {
      batchId: 'transfer',
      projectName: 'Demo',
      [idKey]: 'public-ref',
      nodes: [
        {
          id: 'one',
          x: 5,
          y: 2,
          type: 'image',
          title: 'First',
          content: 'https://example.org/still.png',
          metadata: { provider },
        },
        {
          id: 'two',
          x: 333,
          y: 455,
          type: 'video',
          title: 'Cut',
          content: 'blob:expired',
          durationMs: 2200,
          metadata: { provider },
        },
        { id: 'txt', x: -2, y: 3, type: 'text', content: 'Source words', metadata: { provider } },
      ],
      connections: [
        { fromNodeId: 'one', toNodeId: 'two' },
        { fromNodeId: 'txt', toNodeId: 'two' },
        { fromNodeId: 'gone', toNodeId: 'one' },
      ],
    };
    const result = parseForeignCanvas({ data: snapshot })!;
    expect(result.summary).toMatchObject({
      cards: 2,
      notes: 1,
      links: 2,
      skippedLinks: 1,
      remote: 1,
      missing: 1,
    });
    expect(result.state.cards[1]).toMatchObject({
      duration: 2.2,
      x: 333,
      y: 455,
      referenceIds: [result.state.cards[0].id],
    });
    expect(result.state.cards[1].mediaId).toMatch(/^unavailable-/);
  },
);
