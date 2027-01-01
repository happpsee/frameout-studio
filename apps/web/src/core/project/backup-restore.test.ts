import { Blob as NodeBlob } from 'node:buffer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Card } from '../../types';
import { loadDesktopStorage, PROJECTS_INDEX_KEY } from './desktop-storage';
import { createProjectBackup, importProjectBackup, type RestoreProgress } from './project-backup';
import { initialState } from './project';
import { HEADER_LENGTH, MAGIC, type Manifest } from './backup-format';
import { updateCrc } from './checksum';
import { getMedia, putMedia } from './media-store';
import { projectLayout } from './project-layout';
import { listProjects, prepareProject } from './projects';

const content = (size = 16) => new Blob([new Uint8Array(size)], { type: 'image/png' });
const bytes = (text: string) => new TextEncoder().encode(text).buffer;
const files = new Map<string, ArrayBuffer>();
const write = vi.fn(async (key: string, data: ArrayBuffer) => {
  if (data.byteLength) files.set(key, data);
  else files.delete(key);
});
const original = { id: 'original', title: '旧项目', createdAt: 1, updatedAt: 1 };
beforeEach(async () => {
  files.clear();
  files.set(PROJECTS_INDEX_KEY, bytes(JSON.stringify({ version: 1, projects: [original] })));
  files.set(
    'frameout-project-original',
    bytes(JSON.stringify({ ...initialState(), title: '旧项目' })),
  );
  vi.stubGlobal('Blob', NodeBlob);
  vi.stubGlobal('frameoutDesktop', {
    storage: { read: async (key: string) => files.get(key) ?? null, write },
  });
  await loadDesktopStorage();
});
afterEach(() => vi.unstubAllGlobals());

async function portable(size = 16) {
  const image = async (id: string, length: number): Promise<Card> => ({
    id,
    name: id,
    kind: 'image',
    x: 0,
    y: 0,
    src: '',
    mediaId: await putMedia(content(length)),
  });
  const first = await image('晨光', size);
  const second = await image('灯塔', 16);
  const backup = await createProjectBackup({
    ...initialState(),
    cards: [first, { ...first, id: 'copy' }],
    checkpoints: [
      {
        id: 'prev',
        name: '旧版',
        createdAt: 1,
        state: { ...initialState(), cards: [first, second] },
      },
    ],
  });
  write.mockClear();
  return backup;
}

// A well-formed checksum does not ensure that the workspace can actually be opened.
async function repack(edit: (manifest: Manifest) => void, badUtf8 = false) {
  const source = await portable();
  const header = new DataView(await source.slice(0, HEADER_LENGTH).arrayBuffer());
  const end = HEADER_LENGTH + header.getUint32(MAGIC.length, true);
  const data: Manifest = JSON.parse(await source.slice(HEADER_LENGTH, end).text());
  edit(data);
  const metadata = new TextEncoder().encode(JSON.stringify(data));
  if (badUtf8) metadata[metadata.indexOf(new TextEncoder().encode('灯')[0])] = 255;
  header.setUint32(MAGIC.length, metadata.byteLength, true);
  header.setUint32(MAGIC.length + 4, ~updateCrc(-1, metadata) >>> 0, true);
  return new Blob([header.buffer, metadata, source.slice(end)]);
}

it('retains a legacy critique without guessing that its original image is still on the card', async () => {
  const oldId = 'media-' + 'c'.repeat(32);
  const backup = await repack(({ project }) => {
    // Earlier backups used asset-N on the card but left the original storage ID on the region.
    project.director = {
      provider: 'ark',
      model: 'vision',
      turns: [
        {
          id: 'turn',
          provider: 'ark',
          model: 'vision',
          question: '点评',
          answer: '构图不错',
          context: '',
          regions: [
            {
              cardId: project.cards[0].id,
              mediaId: oldId,
              x: 10,
              y: 5,
              width: 30,
              height: 40,
              issue: '太亮',
              prompt: '降低曝光',
            },
          ],
        },
      ],
    };
  });
  const { project } = await importProjectBackup(backup);
  const saved = await prepareProject(project.id);
  const region = saved.director!.turns[0].regions![0];
  expect(region).toMatchObject({ cardId: saved.cards[0].id, mediaId: oldId, prompt: '降低曝光' });
  expect(saved.cards[0].mediaId).not.toBe(region.mediaId);
});

const invalid: [string, (manifest: Manifest) => void][] = [
  [
    'duplicate card',
    ({ project }) => {
      project.cards[1].id = project.cards[0].id;
    },
  ],
  [
    'missing reference',
    ({ project }) => {
      delete project.cards[0].mediaId;
    },
  ],
  [
    'lost shot',
    ({ project }) => {
      project.sequence = [{ id: 's', cardId: 'lost', duration: 1 }];
    },
  ],
  [
    'invalid checkpoint',
    ({ project }) => {
      Reflect.deleteProperty(project.checkpoints![0], 'name');
    },
  ],
  [
    'empty fallback',
    ({ project }) => {
      Reflect.deleteProperty(project.checkpoints![0].state, 'sequence');
    },
  ],
  [
    'invalid position',
    ({ project }) => {
      Reflect.deleteProperty(project.checkpoints![0].state.cards[1], 'x');
    },
  ],
  [
    'orphan media',
    ({ project }) => {
      project.checkpoints![0].state.cards.pop();
    },
  ],
  [
    'temporary card',
    ({ project }) => {
      project.cards[0].sessionOnly = true;
      project.sequence = [{ id: 's', cardId: project.cards[0].id, duration: 2 }];
    },
  ],
  [
    'truncated script',
    ({ project }) => {
      project.checkpoints![0].state.notes = [
        { id: 'n', x: 0, y: 0, title: '开场', kind: 'script', text: '字'.repeat(8001) },
      ];
    },
  ],
  ['invalid UTF-8', () => {}],
];
it.each(invalid)('rejects a checksummed file with %s before any writes', async (problem, edit) => {
  const backup = await repack(edit, problem === 'invalid UTF-8');
  await expect(importProjectBackup(backup)).rejects.toThrow('不完整');
  expect(write).not.toHaveBeenCalled();
  expect(listProjects().map(p => p.id)).toEqual(['original']);
});

it('rejects invalid UTF-8 inside a JSON title without changing the project list', async () => {
  const file = new Blob([
    '{"version":1,"cards":[],"sequence":[],"title":"',
    new Uint8Array([255]),
    '"}',
  ]);
  write.mockClear();
  await expect(importProjectBackup(file)).rejects.toThrow('不完整');
  expect(write).not.toHaveBeenCalled();
});

it('reports verified bytes within a large file, then distinct media across checkpoints', async () => {
  const chunk = 2 * 1024 * 1024;
  const file = await portable(chunk + 10);
  const events: RestoreProgress[] = [];
  const result = await importProjectBackup(file, { onProgress: step => events.push(step) });
  expect(events.filter(item => item.phase === 'checking')).toContainEqual({
    phase: 'checking',
    completed: chunk,
    total: chunk + 26,
  });
  expect(events.filter(item => item.phase === 'restoring')).toEqual([
    { phase: 'restoring', completed: 0, total: 2, name: '晨光' },
    { phase: 'restoring', completed: 1, total: 2, name: '灯塔' },
  ]);
  expect(events.at(-1)?.phase).toBe('committing');
  expect(result.missingMedia).toBe(0);
  expect(listProjects()).toHaveLength(2);
});

it.each(['reading', 'checking', 'restoring'] as const)(
  'stops during %s without touching existing files or the index',
  async phase => {
    const file = await portable();
    const before = new Map(files);
    const controller = new AbortController();
    const job = importProjectBackup(file, {
      signal: controller.signal,
      onProgress: step => {
        if (step.phase === phase) controller.abort();
      },
    });
    await expect(job).rejects.toMatchObject({ name: 'AbortError' });
    expect(files).toEqual(before);
    expect(write).not.toHaveBeenCalled();
    expect(listProjects().map(item => item.id)).toEqual(['original']);
  },
);

it('waits for a late write on cancellation and removes only the new media', async () => {
  const file = await portable();
  const before = new Map(files);
  const controller = new AbortController();
  const events: RestoreProgress[] = [];
  write.mockImplementationOnce(async (key, data) => {
    files.set(key, data);
  });
  write.mockImplementationOnce(async (key, data) => {
    controller.abort();
    await Promise.resolve();
    files.set(key, data);
  });
  const job = importProjectBackup(file, {
    signal: controller.signal,
    onProgress: step => events.push(step),
  });
  await expect(job).rejects.toMatchObject({ name: 'AbortError' });
  expect(events.at(-1)?.phase).toBe('cleaning');
  expect(files).toEqual(before);
  expect(
    write.mock.calls.map(([key]) => key).every(key => key.startsWith('media-') && !before.has(key)),
  ).toBe(true);
  expect(write.mock.calls.filter(([, data]) => !data.byteLength)).toHaveLength(2);
});

it('reports incomplete cleanup instead of claiming cancellation succeeded', async () => {
  const file = await portable();
  const controller = new AbortController();
  write.mockImplementationOnce(async (key, data) => {
    files.set(key, data);
    controller.abort();
  });
  write.mockRejectedValueOnce(new Error('disk offline'));
  await expect(importProjectBackup(file, { signal: controller.signal })).rejects.toThrow(
    '未能清理',
  );
  expect(listProjects()).toHaveLength(1);
});

it('does not roll back a committed copy if an abort arrives at the commit boundary', async () => {
  const file = await portable();
  const controller = new AbortController();
  const result = await importProjectBackup(file, {
    signal: controller.signal,
    onProgress: step => {
      if (step.phase === 'committing') controller.abort();
    },
  });
  expect(controller.signal.aborted).toBe(true);
  expect(listProjects().map(item => item.id)).toContain(result.project.id);
  expect(write.mock.calls.every(([, data]) => data.byteLength > 0)).toBe(true);
});

it('rolls back a JSON restore on a storage read error and allows retrying the same file', async () => {
  const current: Card = {
    id: 'frame',
    kind: 'image',
    name: '晨光',
    x: 0,
    y: 0,
    src: '',
    mediaId: await putMedia(content()),
  };
  const oldId = await putMedia(content(32));
  const { layout } = projectLayout({
    ...initialState(),
    cards: [current],
    checkpoints: [
      {
        id: 'prev',
        name: '旧版',
        createdAt: 1,
        state: { ...initialState(), cards: [{ ...current, name: '灯塔', mediaId: oldId }] },
      },
    ],
  });
  const file = new Blob([JSON.stringify(layout)]);
  const before = new Map(files);
  const read = vi.spyOn(window.frameoutDesktop!.storage, 'read').mockImplementation(async key => {
    if (key === oldId) throw new Error('device offline');
    return files.get(key) ?? null;
  });
  const events: RestoreProgress[] = [];
  await expect(
    importProjectBackup(file, { onProgress: step => events.push(step) }),
  ).rejects.toThrow(/灯塔.*重试/);
  expect(events.at(-1)?.phase).toBe('cleaning');
  expect(files).toEqual(before);
  expect(listProjects().map(item => item.id)).toEqual(['original']);

  read.mockRestore();
  const result = await importProjectBackup(file);
  expect(result.missingMedia).toBe(0);
  const saved = await prepareProject(result.project.id);
  expect((await getMedia(saved.cards[0].mediaId!))?.size).toBe(16);
  expect((await getMedia(saved.checkpoints![0].state.cards[0].mediaId!))?.size).toBe(32);
});

it('cancels a legacy JSON import without discarding its existing source media', async () => {
  const id = await putMedia(content());
  const json = new Blob([
    JSON.stringify({
      ...initialState(),
      cards: [{ id: 'shot', kind: 'image', name: '画面', src: '', x: 0, y: 0, mediaId: id }],
    }),
  ]);
  const before = new Map(files);
  const controller = new AbortController();
  write.mockImplementationOnce(async (key, data) => {
    files.set(key, data);
    controller.abort();
  });
  await expect(importProjectBackup(json, { signal: controller.signal })).rejects.toMatchObject({
    name: 'AbortError',
  });
  expect(files).toEqual(before);
});

it('also cleans up a new write that reached storage but lost its acknowledgement during cancellation', async () => {
  const file = await portable();
  const before = new Map(files);
  const controller = new AbortController();
  write.mockImplementationOnce(async (key, data) => {
    files.set(key, data);
    controller.abort();
    throw new Error('response lost');
  });
  await expect(importProjectBackup(file, { signal: controller.signal })).rejects.toMatchObject({
    name: 'AbortError',
  });
  expect([...files.keys()]).toEqual([...before.keys()]);
});
