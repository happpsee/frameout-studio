import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  flushDesktopStorage,
  hasPendingWrites,
  loadDesktopStorage,
  readStoredValue,
} from '../project/desktop-storage';
import { keepAsOwn } from '../team/team-import';
import {
  createAsset,
  createWorld,
  editLibrary,
  librarySnapshot,
  loadLibrary,
  resetLibraryForTests,
  updateWorld,
  WORLDS_KEY,
} from './world-library';

const files = new Map<string, ArrayBuffer>();
const read = vi.fn(async (key: string) => files.get(key) ?? null);
const write = vi.fn(async (key: string, value: ArrayBuffer) => {
  files.set(key, value);
});
const link = { teamId: 'crew', assetId: 'character', version: 3 };
let world: string;
let asset: string;

async function reopen() {
  resetLibraryForTests();
  await loadDesktopStorage();
  return loadLibrary();
}

beforeEach(async () => {
  files.clear();
  vi.stubGlobal('frameoutDesktop', { storage: { read, write } });
  await reopen();
  world = (await createWorld('城')).id;
  asset = (await createAsset(world, 'character', '主角')).id;
  await editLibrary(draft => {
    draft.assets[0].fromTeam = link;
  });
  write.mockClear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  resetLibraryForTests();
});

it('never includes a failed unlink in the next queued edit or after restart', async () => {
  write.mockRejectedValueOnce(new Error('disk full'));
  const unlink = keepAsOwn(asset);
  const rename = updateWorld(world, { name: '新城' });
  await expect(unlink).rejects.toThrow('disk full');
  expect((await rename).assets[0].fromTeam).toEqual(link);
  const saved = await reopen();
  expect(saved.worlds[0].name).toBe('新城');
  expect(saved.assets[0].fromTeam).toEqual(link);
});

it('exposes only confirmed library bytes while a write is pending and tracks it on quit', async () => {
  const saved = readStoredValue(WORLDS_KEY);
  let start!: () => void;
  const started = new Promise<void>(resolve => {
    start = resolve;
  });
  let finish!: () => void;
  write.mockImplementationOnce(
    (key, data) =>
      new Promise<void>(resolve => {
        finish = () => {
          files.set(key, data);
          resolve();
        };
        start();
      }),
  );
  const pending = keepAsOwn(asset);
  await started;
  const closing = flushDesktopStorage();
  const during = readStoredValue(WORLDS_KEY);
  expect(librarySnapshot()?.assets[0].fromTeam).toEqual(link);
  expect(hasPendingWrites()).toBe(true);
  finish();
  await Promise.all([pending, closing]);
  expect(during).toBe(saved);
  expect(hasPendingWrites()).toBe(false);
  expect((await reopen()).assets[0].fromTeam).toBeUndefined();
});

it('confirms a lost acknowledgement by reading the exact saved bytes without retrying the write', async () => {
  write.mockImplementationOnce(async (key, data) => {
    files.set(key, data);
    throw new Error('connection reset');
  });
  await keepAsOwn(asset);
  expect(write).toHaveBeenCalledTimes(1);
  expect((await reopen()).assets[0].fromTeam).toBeUndefined();
});

it('requires a fresh read before more edits after an indeterminate save', async () => {
  write.mockRejectedValueOnce(new Error('connection reset'));
  read.mockRejectedValueOnce(new Error('offline'));
  await expect(keepAsOwn(asset)).rejects.toMatchObject({ name: 'UnconfirmedLibrarySave' });
  expect(librarySnapshot()?.assets[0].fromTeam).toEqual(link);
  read.mockRejectedValueOnce(new Error('offline'));
  await expect(updateWorld(world, { name: '禁止覆盖' })).rejects.toThrow('offline');
  expect(write).toHaveBeenCalledTimes(1);
  await updateWorld(world, { name: '新城' });
  expect((await reopen()).assets[0].fromTeam).toEqual(link);
});

it('does not overwrite an unreadable library with an unrelated new world', async () => {
  const broken = new TextEncoder().encode('{"worlds":[').buffer;
  files.set(WORLDS_KEY, broken);
  await reopen();
  await expect(createWorld('新世界')).rejects.toThrow();
  expect(files.get(WORLDS_KEY)).toBe(broken);
});

it.each([
  ['invalid UTF-8 inside text', Uint8Array.of(123, 34, 120, 34, 58, 34, 255, 34, 125).buffer],
  ['empty file', new ArrayBuffer(0)],
  ['missing arrays', new TextEncoder().encode('{}').buffer],
  ['invalid asset row', new TextEncoder().encode('{"worlds":[],"assets":[null]}').buffer],
] as const)('protects the original bytes on %s', async (_, bytes) => {
  files.set(WORLDS_KEY, bytes);
  await reopen();
  await expect(createWorld('新世界')).rejects.toThrow();
  expect(files.get(WORLDS_KEY)).toBe(bytes);
  expect(write).not.toHaveBeenCalled();
});

it('retains a different readable copy when another writer saved during a failed edit', async () => {
  write.mockImplementationOnce(async key => {
    const copy = JSON.parse(new TextDecoder().decode(files.get(key)));
    copy.worlds[0].setting = '夜晚';
    files.set(key, new TextEncoder().encode(JSON.stringify(copy)).buffer);
    throw new Error('offline');
  });
  await expect(keepAsOwn(asset)).rejects.toMatchObject({ name: 'UnconfirmedLibrarySave' });
  await updateWorld(world, { name: '新城' });
  const saved = await reopen();
  expect(saved.worlds[0]).toMatchObject({ name: '新城', setting: '夜晚' });
  expect(saved.assets[0].fromTeam).toEqual(link);
});

it('keeps a delayed server save safe until reopening after the first check returned stale bytes', async () => {
  const readForCache = async (key: string) => ({ bytes: await read(key), accept: () => {} });
  vi.stubGlobal('frameoutDesktop', { storage: { read, readForCache, write } });
  let delayed!: ArrayBuffer;
  write.mockImplementationOnce(async (_, value) => {
    delayed = value;
    throw new Error('connection reset');
  });
  await expect(keepAsOwn(asset)).rejects.toMatchObject({ name: 'UnconfirmedLibrarySave' });
  files.set(WORLDS_KEY, delayed);
  await expect(updateWorld(world, { name: '旧窗口' })).rejects.toThrow();
  expect(write).toHaveBeenCalledOnce();
  expect((await reopen()).assets[0].fromTeam).toBeUndefined();
  await updateWorld(world, { name: '新城' });
  expect((await reopen()).assets[0].fromTeam).toBeUndefined();
});

it('never claims an asset was added to a world missing from this device', async () => {
  await expect(createAsset('elsewhere', 'character', '演员')).rejects.toThrow();
  expect(write).not.toHaveBeenCalled();
  await createWorld('新城');
  expect((await reopen()).assets).toHaveLength(1);
});

it('retains old orphan assets on disk without blocking edits to other worlds', async () => {
  const saved = JSON.parse(new TextDecoder().decode(files.get(WORLDS_KEY)));
  const orphan = { ...saved.assets[0], id: 'other', worldId: 'elsewhere' };
  saved.assets.push(orphan);
  files.set(WORLDS_KEY, new TextEncoder().encode(JSON.stringify(saved)).buffer);
  expect((await reopen()).assets).toHaveLength(1);
  await updateWorld(world, { name: '新城' });
  expect(JSON.parse(new TextDecoder().decode(files.get(WORLDS_KEY))).assets).toContainEqual(orphan);
  expect((await reopen()).worlds[0].name).toBe('新城');
});
