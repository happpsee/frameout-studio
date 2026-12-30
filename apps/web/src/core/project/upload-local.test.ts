import { Blob as NodeBlob } from 'node:buffer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setServerStorage } from '../../platform';
import {
  CHECKPOINTS_STORAGE_KEY,
  PROJECT_STORAGE_KEY,
  PROJECTS_INDEX_KEY as index,
  ProjectConflict,
  UnconfirmedIndexSave,
  loadDesktopStorage,
} from './desktop-storage';
import * as media from './media-store';
import { browserProjectsToUpload, uploadBrowserProjects } from './upload-local';

const row = { id: 'p', title: '纸飞机' };
const main = 'frameout-project-p';
const versions = 'frameout-checkpoints-p';
const picture = 'media-' + 'a'.repeat(32);
const historical = 'media-' + 'b'.repeat(32);
const cover = 'media-' + 'c'.repeat(32);
const unrelated = 'media-' + 'd'.repeat(32);
const localList = (...projects: object[]) =>
  localStorage.setItem(index, JSON.stringify({ version: 1, projects }));
const canvas = (...ids: string[]) => ({
  version: 1,
  sequence: [],
  cards: ids.map(mediaId => ({ id: mediaId, x: 0, y: 0, kind: 'image', mediaId })),
});
const snapshots = (...ids: string[]) => [{ id: 'old', name: '初稿', state: canvas(...ids) }];
const image = () => new Blob(['picture'], { type: 'image/png' });

async function host(versionedIndex = true) {
  const files = new Map<string, ArrayBuffer>();
  const read = vi.fn(async (key: string) => files.get(key) ?? null);
  const write = vi.fn(async (key: string, data: ArrayBuffer) => {
    files.set(key, data);
  });
  setServerStorage({ read, write, versionedIndex });
  await loadDesktopStorage();
  const text = (key: string) => new TextDecoder().decode(files.get(key));
  const fromBrowser = vi.spyOn(media, 'browserMedia').mockImplementation(async () => image());
  return { files, text, read, write, fromBrowser };
}

beforeEach(() => {
  vi.stubGlobal('Blob', NodeBlob);
  localList(row);
});

afterEach(() => {
  setServerStorage(undefined);
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it.each([
  [null, null],
  ['{broken', null],
  ['{"version":1,"cards":[]}', null],
  [JSON.stringify(canvas(picture)), '{broken'],
  [JSON.stringify(canvas(picture)), '[{"id":"old","name":"初稿","state":{}}]'],
  [JSON.stringify({ ...canvas(picture), checkpoints: {} }), '[]'],
])('stops before copying an unreadable source (%s, %s)', async (project, checkpoints) => {
  const { write, fromBrowser } = await host();
  if (project !== null) localStorage.setItem(main, project);
  if (checkpoints !== null) localStorage.setItem(versions, checkpoints);
  const original = { ...localStorage };
  const progress = vi.fn();
  await expect(uploadBrowserProjects(progress)).rejects.toThrow(row.title);
  expect(progress).not.toHaveBeenCalledWith(1, 1);
  expect(write).not.toHaveBeenCalled();
  expect(fromBrowser).not.toHaveBeenCalled();
  expect({ ...localStorage }).toEqual(original);
});

it.each(['canvas', 'checkpoint', 'cover'])(
  'keeps completed projects and retries a missing %s file without changing local data',
  async source => {
    const { files, text, write, fromBrowser } = await host();
    const first = { id: 'a', title: '已完成' };
    localList(first, { ...row, ...(source === 'cover' && { coverMediaId: picture }) });
    localStorage.setItem('frameout-project-a', JSON.stringify(canvas()));
    localStorage.setItem(main, JSON.stringify(source === 'canvas' ? canvas(picture) : canvas()));
    if (source === 'checkpoint') localStorage.setItem(versions, JSON.stringify(snapshots(picture)));
    const original = { ...localStorage };
    fromBrowser.mockResolvedValueOnce(null);
    const progress = vi.fn();
    await expect(uploadBrowserProjects(progress)).rejects.toThrow(/纸飞机.*素材/);
    expect(progress).not.toHaveBeenCalledWith(2, 2);
    expect(JSON.parse(text(index)).projects).toEqual([first]);
    expect(files.has(main)).toBe(false);
    expect(browserProjectsToUpload()).toBe(1);
    write.mockClear();
    await expect(uploadBrowserProjects()).resolves.toBe(1);
    expect(write.mock.calls.map(([key]) => key)).not.toContain('frameout-project-a');
    expect(files.get(picture)).toEqual(await media.encodeMedia(image()));
    expect(JSON.parse(text(index)).projects).toHaveLength(2);
    expect(browserProjectsToUpload()).toBe(0);
    expect({ ...localStorage }).toEqual(original);
  },
);

it.each(['offline', 'empty', 'wrong type', 'invalid key'])(
  'does not publish a project with unreadable media (%s)',
  async reason => {
    const { write, fromBrowser } = await host(false);
    if (reason === 'offline') fromBrowser.mockRejectedValueOnce(new Error('IDB unavailable'));
    if (reason === 'empty') fromBrowser.mockResolvedValueOnce(new Blob([], { type: 'image/png' }));
    if (reason === 'wrong type')
      fromBrowser.mockResolvedValueOnce(new Blob(['sound'], { type: 'audio/wav' }));
    localStorage.setItem(main, JSON.stringify(canvas(reason === 'invalid key' ? index : picture)));
    await expect(uploadBrowserProjects()).rejects.toThrow(/纸飞机.*素材/);
    expect(write).not.toHaveBeenCalled();
    if (reason === 'invalid key') expect(fromBrowser).not.toHaveBeenCalled();
  },
);

it('copies only active references, once per upload, preserving inline versions and legacy data', async () => {
  const { files, text, read, write, fromBrowser } = await host();
  localList(
    { ...row, coverMediaId: cover },
    { id: 'q', storage: 'legacy' },
    { id: 'z', deletedAt: 1 },
  );
  const inline = JSON.stringify({
    ...canvas(picture),
    checkpoints: snapshots(historical),
    notes: [{ id: 'n', text: unrelated }],
    extension: 'preserved',
  });
  localStorage.setItem(main, inline);
  localStorage.setItem(versions, JSON.stringify(snapshots(unrelated)));
  localStorage.setItem(PROJECT_STORAGE_KEY, JSON.stringify(canvas(picture)));
  localStorage.setItem(CHECKPOINTS_STORAGE_KEY, JSON.stringify(snapshots(historical)));
  const original = { ...localStorage };
  const progress = vi.fn();
  await expect(uploadBrowserProjects(progress)).resolves.toBe(2);
  expect(progress.mock.calls).toEqual([
    [0, 2],
    [1, 2],
    [2, 2],
  ]);
  const copied = [picture, historical, cover].sort();
  expect(read.mock.calls.some(([key]) => key.startsWith('media-'))).toBe(false);
  expect(fromBrowser.mock.calls.map(([id]) => id).sort()).toEqual(copied);
  expect(
    write.mock.calls
      .map(([k]) => k)
      .filter(k => k.startsWith('media-'))
      .sort(),
  ).toEqual(copied);
  expect(text(main)).toBe(inline);
  expect(files.has(versions)).toBe(false);
  expect(text('frameout-checkpoints-q')).toBe(localStorage.getItem(CHECKPOINTS_STORAGE_KEY));
  expect(JSON.parse(text(index)).projects).toEqual([{ ...row, coverMediaId: cover }, { id: 'q' }]);
  expect({ ...localStorage }).toEqual(original);
});

it('checks all local references before sending any part of the project', async () => {
  const { write, fromBrowser } = await host();
  localStorage.setItem(main, JSON.stringify(canvas(picture)));
  localStorage.setItem(versions, JSON.stringify(snapshots(historical)));
  fromBrowser.mockResolvedValueOnce(image()).mockResolvedValueOnce(null);
  await expect(uploadBrowserProjects()).rejects.toThrow(/纸飞机.*素材/);
  expect(write).not.toHaveBeenCalled();
});

it('names the failed project and resends unacknowledged media on the next upload', async () => {
  const { files, write } = await host();
  localStorage.setItem(main, JSON.stringify(canvas(picture)));
  write.mockRejectedValueOnce(new Error('storage 503'));
  await expect(uploadBrowserProjects()).rejects.toThrow(row.title);
  expect(files.size).toBe(0);
  await expect(uploadBrowserProjects()).resolves.toBe(1);
  expect(files.get(picture)).toEqual(await media.encodeMedia(image()));
});

it('uses conditional creation for media and the exact pair, never replacing a conflicting server file', async () => {
  const { write, read, files } = await host();
  const create = vi
    .fn<() => Promise<void>>()
    .mockResolvedValue(undefined)
    .mockRejectedValueOnce(new ProjectConflict('同名文件'));
  setServerStorage({ read, write, create, versionedIndex: true });
  const body = JSON.stringify(canvas(picture));
  const history = JSON.stringify(snapshots(picture));
  localStorage.setItem(main, body);
  localStorage.setItem(versions, history);
  await expect(uploadBrowserProjects()).rejects.toThrow(/纸飞机.*同名文件/);
  expect(write).not.toHaveBeenCalled();
  expect(files.size).toBe(0);
  await expect(uploadBrowserProjects()).resolves.toBe(1);
  expect(create.mock.calls).toEqual([
    [picture, await media.encodeMedia(image())],
    [picture, await media.encodeMedia(image())],
    [main, new TextEncoder().encode(body).buffer, new TextEncoder().encode(history).buffer],
  ]);
  expect(write.mock.calls.map(([key]) => key)).toEqual([index]);
});

it('keeps the index verification warning if the server might have accepted the project', async () => {
  const { files, write } = await host();
  localStorage.setItem(main, JSON.stringify(canvas(picture)));
  write.mockImplementation(async (key, bytes) => {
    files.set(key, bytes);
    if (key === index) throw new UnconfirmedIndexSave('尚未确认项目列表是否保存');
  });
  const result = await uploadBrowserProjects().catch((error: unknown) => error);
  expect(result).toBeInstanceOf(UnconfirmedIndexSave);
  expect(result).toMatchObject({ message: expect.stringMatching(/纸飞机.*尚未确认/) });
  expect(files.has(main)).toBe(true);
  expect(files.has(picture)).toBe(true);
  write.mockClear();
  await expect(uploadBrowserProjects()).resolves.toBe(0);
  expect(write).not.toHaveBeenCalled();
});

it('keeps listing and empty selections available when transfer code cannot load', async () => {
  vi.resetModules();
  const load = vi.fn(() => {
    throw new Error('chunk unavailable');
  });
  vi.doMock('./upload-temporary', load);
  try {
    const platform = await import('../../platform');
    const { loadDesktopStorage } = await import('./desktop-storage');
    const write = vi.fn();
    platform.setServerStorage({ read: async () => null, write });
    try {
      await loadDesktopStorage();
      localStorage.setItem(main, JSON.stringify(canvas()));
      const { browserUploadChoices, uploadBrowserProjects } = await import('./upload-local');
      expect(browserUploadChoices()).toEqual([row]);
      await expect(uploadBrowserProjects(undefined, { selected: new Set() })).resolves.toBe(0);
      expect(load).not.toHaveBeenCalled();
      await expect(
        uploadBrowserProjects(undefined, { selected: new Set([row.id]) }),
      ).rejects.toThrow(/上传.*重试/);
      expect(load).toHaveBeenCalledOnce();
      expect(write).not.toHaveBeenCalled();
    } finally {
      platform.setServerStorage(undefined);
    }
  } finally {
    vi.doUnmock('./upload-temporary');
    vi.resetModules();
  }
});
