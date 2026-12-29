import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  flushDesktopStorage,
  loadDesktopStorage,
  PROJECTS_INDEX_KEY,
  readStoredValue,
} from './desktop-storage';
import { prepareProject, projectDataKeys } from './projects';
import { useWorkspace } from './useWorkspace';

const id = 'saveorder';
const keys = projectDataKeys(id);
const open = () => renderHook(() => useWorkspace(id));
const change = (editor: ReturnType<typeof open>, x: number) =>
  act(() =>
    editor.result.current.update(draft => {
      draft.camera.x = x;
    }),
  );
const checkpoint = (editor: ReturnType<typeof open>, name: string) =>
  act(() => {
    editor.result.current.createCheckpoint(name);
  });
const autosave = () =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(350);
  });

function gate() {
  let finish!: () => void;
  let fail!: () => void;
  const pending = new Promise<void>((resolve, reject) => {
    finish = resolve;
    fail = () => reject(new Error('write failed'));
  });
  return { pending, finish, fail };
}

async function device(main?: Promise<void>) {
  const files = new Map<string, ArrayBuffer>();
  const index = { version: 1, projects: [{ id, title: '测试', createdAt: 1, updatedAt: 1 }] };
  files.set(PROJECTS_INDEX_KEY, new TextEncoder().encode(JSON.stringify(index)).buffer);
  const blocked = gate();
  let first = true;
  const write = vi.fn(async (key: string, bytes: ArrayBuffer) => {
    if (key === keys.checkpoints && first) {
      first = false;
      await blocked.pending;
    }
    if (key === keys.project && main) await main;
    files.set(key, bytes);
  });
  const read = async (key: string) => files.get(key) ?? null;
  vi.stubGlobal('frameoutDesktop', { storage: { read, write } });
  await loadDesktopStorage();
  const saved = (key = keys.project) => JSON.parse(new TextDecoder().decode(files.get(key)));
  return { blocked, files, write, saved };
}

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
});
afterEach(async () => {
  cleanup();
  await flushDesktopStorage();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it.each(['success', 'failure'])(
  'preserves edits made during a delayed checkpoint %s',
  async outcome => {
    const { blocked, saved } = await device();
    const editor = open();
    change(editor, 100);
    checkpoint(editor, 'first');
    await autosave();
    change(editor, 200);
    await autosave();
    change(editor, 300);
    await autosave();

    await act(async () => {
      if (outcome === 'success') blocked.finish();
      else blocked.fail();
    });
    expect(saved().camera.x).toBe(300);
    if (outcome === 'failure') {
      expect(saved().checkpoints[0]).toMatchObject({
        name: 'first',
        state: { camera: { x: 100 } },
      });
      expect(editor.result.current.saveStatus).toContain('保存不可用');
      await act(async () => editor.result.current.flush());
      expect(editor.result.current.saveStatus).toBe('已保存到本机');
    }
    expect(saved(keys.checkpoints)[0].name).toBe('first');
    expect(saved().checkpoints).toBeUndefined();
    editor.unmount();
    await flushDesktopStorage();
    await loadDesktopStorage();
    await prepareProject(id);
    const restored = open();
    expect(restored.result.current.project.camera.x).toBe(300);
    expect(restored.result.current.project.checkpoints?.[0].name).toBe('first');
  },
);

it('keeps an unmounted workspace readable when reopened before its checkpoint completes', async () => {
  const { blocked, saved } = await device();
  const editor = open();
  change(editor, 100);
  checkpoint(editor, 'first');
  editor.unmount();
  await prepareProject(id);
  const reopened = open();
  const snapshot = reopened.result.current.project;
  change(reopened, 200);
  const flush = reopened.result.current.flush();
  blocked.finish();
  await flush;
  expect(snapshot.camera.x).toBe(100);
  expect(snapshot.checkpoints?.[0].name).toBe('first');
  expect(saved().camera.x).toBe(200);
});

it('persists a browser pagehide synchronously including its versions', () => {
  const editor = open();
  change(editor, 100);
  checkpoint(editor, 'first');
  change(editor, 200);
  window.dispatchEvent(new Event('pagehide'));
  expect(JSON.parse(localStorage.getItem(keys.project)!).camera.x).toBe(200);
  expect(JSON.parse(localStorage.getItem(keys.checkpoints)!)[0].name).toBe('first');
});

it('holds both flushes until the main file is durable, without duplicating an unchanged save', async () => {
  const main = gate();
  const { blocked, write, saved } = await device(main.pending);
  const editor = open();
  change(editor, 100);
  await autosave();
  const done = vi.fn();
  const closing = editor.result.current.flush().then(done);
  const allFiles = flushDesktopStorage().then(done);
  await act(async () => blocked.finish());
  const early = done.mock.calls.length;
  main.finish();
  await Promise.all([closing, allFiles]);
  expect(early).toBe(0);
  expect(write.mock.calls.map(([key]) => key)).toEqual([keys.checkpoints, keys.project]);
  expect(saved().camera.x).toBe(100);
});

it('queues newer versions after a failed one without blocking a different project', async () => {
  const { blocked, files, saved } = await device();
  const editor = open();
  change(editor, 100);
  checkpoint(editor, 'first');
  await autosave();
  change(editor, 200);
  checkpoint(editor, 'second');
  const other = renderHook(() => useWorkspace('other'));
  change(other, 800);
  await autosave();
  change(editor, 300);
  await autosave();
  const otherKey = projectDataKeys('other').project;
  const otherSaved = files.has(otherKey);
  await act(async () => blocked.fail());
  expect(JSON.parse(readStoredValue(keys.project)!).camera.x).toBe(300);
  expect(otherSaved).toBe(true);
  expect(saved(otherKey).camera.x).toBe(800);
  expect(saved().camera.x).toBe(300);
  expect(saved().checkpoints).toBeUndefined();
  expect(saved(keys.checkpoints)).toMatchObject([{ name: 'first' }, { name: 'second' }]);
  expect(editor.result.current.saveStatus).toContain('已保存到本机');
});

it('reports a failed main file to concurrent flushes and retries the same contents', async () => {
  const { blocked, write, saved } = await device();
  const editor = open();
  change(editor, 100);
  await autosave();
  const closing = editor.result.current.flush();
  const again = editor.result.current.flush();
  write.mockRejectedValueOnce(new Error('disk full'));
  blocked.finish();
  const results = await Promise.allSettled([closing, again]);
  expect(results.map(result => result.status)).toEqual(['rejected', 'rejected']);
  await editor.result.current.flush();
  expect(saved().camera.x).toBe(100);
  expect(write.mock.calls.map(([key]) => key)).toEqual([
    keys.checkpoints,
    keys.project,
    keys.project,
  ]);
});

it('reopens the inline fallback after a synchronous browser quota failure', async () => {
  const set = Storage.prototype.setItem;
  const limited = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
    this: Storage,
    key: string,
    value: string,
  ) {
    if (key === keys.checkpoints) throw new Error('quota');
    set.call(this, key, value);
  });
  const editor = open();
  change(editor, 100);
  checkpoint(editor, 'first');
  change(editor, 200);
  window.dispatchEvent(new Event('pagehide'));
  expect(JSON.parse(localStorage.getItem(keys.project)!).checkpoints[0].name).toBe('first');
  editor.unmount();
  const reopened = open();
  expect(reopened.result.current.project.camera.x).toBe(200);
  expect(reopened.result.current.project.checkpoints?.[0].name).toBe('first');
  limited.mockRestore();
  await reopened.result.current.flush();
  expect(JSON.parse(localStorage.getItem(keys.project)!).checkpoints).toBeUndefined();
  expect(JSON.parse(localStorage.getItem(keys.checkpoints)!)[0].name).toBe('first');
});

it('retains a new version when only the versions changed and their file fails', async () => {
  const { blocked, write, saved } = await device();
  const editor = open();
  change(editor, 100);
  blocked.finish();
  await editor.result.current.flush();
  checkpoint(editor, 'only change');
  write.mockRejectedValueOnce(new Error('disk full'));
  await expect(editor.result.current.flush()).rejects.toThrow('disk full');
  expect(saved().checkpoints[0].name).toBe('only change');
  await editor.result.current.flush();
  expect(saved(keys.checkpoints)[0].name).toBe('only change');
  expect(saved().checkpoints).toBeUndefined();
});
