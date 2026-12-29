import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createProject, deleteProject, projectDataKeys } from './projects';
import { ProjectConflict } from './desktop-storage';
import { useWorkspace } from './useWorkspace';

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  localStorage.clear();
});
const open = (id: string) => renderHook(() => useWorkspace(id));
const tick = () =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(360);
  });
function edit(editor: ReturnType<typeof open>, x: number) {
  act(() => {
    editor.result.current.update(draft => {
      draft.camera.x = x;
    });
  });
}
const blocked = () => {
  const event = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
};

it('does not let a stale browser editor change a newer canvas or version file', async () => {
  const { id } = createProject('原项目');
  const keys = projectDataKeys(id);
  const a = open(id);
  const b = open(id);
  edit(a, 123);
  act(() => {
    a.result.current.createCheckpoint('第一份');
  });
  await tick();
  const canvas = localStorage.getItem(keys.project);
  const versions = localStorage.getItem(keys.checkpoints);
  expect(JSON.parse(canvas!).camera.x).toBe(123);
  expect(JSON.parse(versions!)[0].name).toBe('第一份');
  edit(b, 456);
  act(() => {
    b.result.current.createCheckpoint('另一份');
  });
  await tick();
  expect(b.result.current.saveConflict).toBe(true);
  expect(b.result.current.saveStatus).toContain('冲突');
  expect(b.result.current.project.camera.x).toBe(456);
  expect(blocked()).toBe(true);
  await act(async () => {
    await expect(b.result.current.flush()).rejects.toThrow(ProjectConflict);
  });
  window.dispatchEvent(new Event('pagehide'));
  b.unmount();
  expect(localStorage.getItem(keys.project)).toEqual(canvas);
  expect(localStorage.getItem(keys.checkpoints)).toEqual(versions);
  expect(blocked()).toBe(false);
  edit(a, 789);
  await tick();
  expect(JSON.parse(localStorage.getItem(keys.project)!).camera.x).toBe(789);
});

it('keeps unchanged tabs read-only during debounce and pagehide', async () => {
  const { id } = createProject('未编辑的项目');
  const keys = projectDataKeys(id);
  const passive = open(id);
  const actual = JSON.parse(localStorage.getItem(keys.project)!);
  actual.camera.x = 888;
  const newer = JSON.stringify(actual);
  localStorage.setItem(keys.project, newer);
  await tick();
  window.dispatchEvent(new Event('pagehide'));
  expect(blocked()).toBe(false);
  expect(passive.result.current.saveConflict).toBe(false);
  passive.unmount();
  expect(localStorage.getItem(keys.project)).toBe(newer);
  expect(localStorage.getItem(keys.checkpoints)).toBeNull();
});

it.each(['version', 'missing', 'trash'])(
  'rejects a stale write when only the %s changed',
  async reason => {
    const { id } = createProject('原项目');
    const keys = projectDataKeys(id);
    const editor = open(id);
    if (reason === 'version') localStorage.setItem(keys.checkpoints, '[{"newer":true}]');
    if (reason === 'missing') localStorage.removeItem(keys.project);
    if (reason === 'trash') deleteProject(id);
    const canvas = localStorage.getItem(keys.project);
    const versions = localStorage.getItem(keys.checkpoints);
    edit(editor, 401);
    await tick();
    expect(editor.result.current.saveConflict).toBe(true);
    expect(localStorage.getItem(keys.project)).toBe(canvas);
    expect(localStorage.getItem(keys.checkpoints)).toBe(versions);
  },
);

it('does not publish an empty version key on a passive flush or a stale flush', async () => {
  const { id } = createProject('只读');
  const keys = projectDataKeys(id);
  const passive = open(id);
  await act(async () => {
    await passive.result.current.flush();
  });
  expect(localStorage.getItem(keys.checkpoints)).toBeNull();
  localStorage.setItem(keys.project, 'changed');
  await act(async () => {
    await passive.result.current.flush();
  });
  expect(passive.result.current.saveConflict).toBe(false);
  expect(blocked()).toBe(false);
});

it('retries a transient failure at pagehide without losing the unsaved edit', async () => {
  const { id } = createProject('重试');
  const keys = projectDataKeys(id);
  const editor = open(id);
  const set = Storage.prototype.setItem;
  let failed = false;
  const limited = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
    this: Storage,
    key,
    value,
  ) {
    if (key === keys.project && !failed) {
      failed = true;
      throw new Error('quota');
    }
    set.call(this, key, value);
  });
  try {
    edit(editor, 303);
    await tick();
    expect(editor.result.current.saveStatus).toContain('保存不可用');
    act(() => {
      window.dispatchEvent(new Event('pagehide'));
    });
    expect(JSON.parse(localStorage.getItem(keys.project)!).camera.x).toBe(303);
    expect(blocked()).toBe(false);
  } finally {
    limited.mockRestore();
  }
});

it('does not push the name notification from a different canvas back to local storage', async () => {
  const { id } = createProject('第一集');
  const keys = projectDataKeys(id);
  const passive = open(id);
  const other = open(id);
  act(() => other.result.current.renameProject('另一页改名'));
  await tick();
  await tick();
  expect(JSON.parse(localStorage.getItem(keys.project)!).title).toBe('另一页改名');
  expect(passive.result.current.saveConflict).toBe(false);
  expect(blocked()).toBe(false);
});

it('lets the user keep a conflicting draft when leaving before the debounce', () => {
  const { id } = createProject('未同步的修改');
  const keys = projectDataKeys(id);
  const editor = open(id);
  const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
  try {
    edit(editor, 999);
    localStorage.setItem(keys.project, 'remote');
    act(() => {
      expect(editor.result.current.allowLeave()).toBe(false);
    });
    expect(editor.result.current.project.camera.x).toBe(999);
    expect(editor.result.current.saveConflict).toBe(true);
    act(() => {
      expect(editor.result.current.allowLeave()).toBe(true);
    });
    expect(editor.result.current.allowLeave()).toBe(true);
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(localStorage.getItem(keys.project)).toEqual('remote');
  } finally {
    confirm.mockRestore();
  }
});
