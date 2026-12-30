import { afterEach, expect, it, vi } from 'vitest';
import {
  PROJECTS_INDEX_KEY as index,
  flushDesktopStorage,
  hasFailedProjectWrites,
  loadDesktopStorage,
  readStoredValue,
  writeStoredValue,
  indexFailure,
} from './desktop-storage';
import { purgeDeletedProjects, subscribeProjects } from './projects';

const expired = JSON.stringify({ version: 1, projects: [{ id: 'a', deletedAt: 1 }] });
const empty = JSON.stringify({ version: 1, projects: [] });
const body = 'frameout-project-a';
const versions = 'frameout-checkpoints-a';
const bytes = (v: string) => new TextEncoder().encode(v).buffer;
async function device() {
  const files = new Map([
    [index, expired],
    [body, 'canvas'],
    [versions, 'v1'],
    ['media-shared', 'shared'],
  ]);
  const write = vi.fn(async (key: string, data: ArrayBuffer) => {
    files.set(key, new TextDecoder().decode(data));
  });
  const read = async (key: string) => (files.has(key) ? bytes(files.get(key)!) : null);
  vi.stubGlobal('frameoutDesktop', { storage: { read, write } });
  await loadDesktopStorage();
  return { files, write };
}
afterEach(async () => {
  vi.unstubAllGlobals();
  await loadDesktopStorage();
});
it('retries cleanup after a rejected desktop list and retains shared media', async () => {
  const { files, write } = await device();
  write.mockRejectedValueOnce(Error('full'));
  purgeDeletedProjects();
  await flushDesktopStorage().catch(() => {});
  expect(indexFailure()).toBe('failed');
  expect(files.get(body)).toBe('canvas');
  expect(files.get(versions)).toBe('v1');
  await writeStoredValue(index, readStoredValue(index)!);
  await flushDesktopStorage();
  expect(files.get(index)).toBe(empty);
  await vi.waitFor(() => expect(files.get(versions)).toBe(''));
  expect(files.get(body)).toBe('');
  expect(files.get('media-shared')).toBe('shared');
  expect(hasFailedProjectWrites()).toBe(false);
});
it('does not report an expired file cleanup failure as unsaved work or forget to retry it', async () => {
  const { files, write } = await device();
  write
    .mockImplementationOnce(async (k, data) => {
      files.set(k, new TextDecoder().decode(data));
    })
    .mockRejectedValueOnce(Error('locked'));
  purgeDeletedProjects();
  await flushDesktopStorage();
  await flushDesktopStorage().catch(() => {});
  expect(files.get(body)).toBe('canvas');
  expect(hasFailedProjectWrites()).toBe(false);
  await writeStoredValue(index, empty);
  await flushDesktopStorage();
  await vi.waitFor(() => expect(files.get(versions)).toBe(''));
  expect(files.get(body)).toBe('');
  expect(hasFailedProjectWrites()).toBe(false);
});
it('does not run a previous storage’s cleanup on a new device with the same names', async () => {
  const first = await device();
  let finish!: () => void;
  first.write.mockImplementationOnce(
    () =>
      new Promise<void>(done => {
        finish = done;
      }),
  );
  purgeDeletedProjects();
  const old = flushDesktopStorage();
  await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
  const other = await device();
  finish();
  await old;
  await flushDesktopStorage();
  await writeStoredValue(index, empty);
  await flushDesktopStorage();
  expect(other.files.get(body)).toBe('canvas');
  expect(other.files.get(versions)).toBe('v1');
  expect(other.write).toHaveBeenCalledOnce();
});

it('keeps a project put back in the list by a subscriber before cleanup was queued', async () => {
  const { files } = await device();
  const restored = JSON.stringify({ version: 1, projects: [{ id: 'a' }] });
  const stop = subscribeProjects(() => {
    void writeStoredValue(index, restored);
  });
  try {
    purgeDeletedProjects();
  } finally {
    stop();
  }
  await flushDesktopStorage();
  expect(files.get(index)).toBe(restored);
  expect(files.get(body)).toBe('canvas');
  expect(files.get(versions)).toBe('v1');
});

it('does not make closing an editor wait for background file cleanup', async () => {
  const { files, write } = await device();
  let finish!: () => void;
  let started!: () => void;
  const cleaning = new Promise<void>(resolve => {
    started = resolve;
  });
  write.mockImplementation(async (k, data) => {
    if (k === body) {
      await new Promise<void>(resolve => {
        finish = resolve;
        started();
      });
    }
    files.set(k, new TextDecoder().decode(data));
  });
  purgeDeletedProjects();
  await cleaning;
  try {
    const closed = vi.fn();
    void flushDesktopStorage().then(closed);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(closed).toHaveBeenCalledOnce();
  } finally {
    finish();
    await vi.waitFor(() => expect(files.get(versions)).toBe(''));
  }
});
