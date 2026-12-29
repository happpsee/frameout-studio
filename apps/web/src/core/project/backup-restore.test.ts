import { Blob as NodeBlob } from 'node:buffer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Card } from '../../types';
import { loadDesktopStorage, PROJECTS_INDEX_KEY } from './desktop-storage';
import { createProjectBackup, importProjectBackup, type RestoreProgress } from './project-backup';
import { initialState } from './project';
import { putMedia } from './media-store';
import { listProjects } from './projects';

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
