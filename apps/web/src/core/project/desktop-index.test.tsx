import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import App from '../../App';
import { setServerStorage } from '../../platform';
import {
  DESKTOP_INTRO_KEY,
  PROJECTS_INDEX_KEY as index,
  flushDesktopStorage,
  hasFailedProjectWrites,
  indexFailure,
  loadDesktopStorage,
  readStoredValue,
  writeStoredValue,
} from './desktop-storage';
import {
  createProject,
  deleteProject,
  findProject,
  markProjectOpened,
  renameProject,
  restoreDeletedProject,
} from './projects';

const editorReady = vi.fn();
const retryEditor = vi.fn<() => Promise<void>>();
vi.mock('../../shell/pages', async () => {
  const IndexFailure = (await import('./IndexFailure')).default;
  const { useEffect } = await import('react');
  return {
    Lobby: ({ onOpenProject }: { onOpenProject: (id: string) => void }) => (
      <>
        <button onClick={() => onOpenProject('a')}>打开</button>
        <IndexFailure />
      </>
    ),
    Studio: function Editor({
      saveEditor,
    }: {
      saveEditor: { current: (() => Promise<void>) | null };
    }) {
      useEffect(() => {
        saveEditor.current = retryEditor;
        editorReady();
        return () => {
          saveEditor.current = null;
        };
      }, [saveEditor]);
      return <p>画布</p>;
    },
    preloadStudio: async () => {},
    useStudioReady: () => true,
  };
});

const initial = JSON.stringify({ version: 1, projects: [{ id: 'a', title: '原片' }] });
const encode = (text: string) => new TextEncoder().encode(text).buffer;
const decode = (bytes: ArrayBuffer) => new TextDecoder().decode(bytes);

async function desktop(start = initial) {
  const files = new Map([
    [index, encode(start)],
    [DESKTOP_INTRO_KEY, encode('seen')],
  ]);
  let blocked = true;
  const close = new Set<() => Promise<void>>();
  const storage = {
    read: async (key: string) => files.get(key) ?? null,
    write: vi.fn(async (key: string, data: ArrayBuffer) => {
      if (key === index && blocked) throw new Error('disk full');
      files.set(key, data);
    }),
  };
  vi.stubGlobal('frameoutDesktop', {
    storage,
    onBeforeClose(handler: () => Promise<void>) {
      close.add(handler);
      return () => close.delete(handler);
    },
  });
  await loadDesktopStorage();
  return {
    storage,
    files,
    allow: () => {
      blocked = false;
    },
    saved: () => JSON.parse(decode(files.get(index)!)),
    quit: async () => {
      expect(close.size).toBeGreaterThan(0);
      const results = await Promise.allSettled([...close].map(run => run()));
      return results.every(result => result.status === 'fulfilled');
    },
  };
}

afterEach(async () => {
  cleanup();
  await flushDesktopStorage().catch(() => {});
  setServerStorage(undefined);
  vi.unstubAllGlobals();
  editorReady.mockReset();
  retryEditor.mockReset();
  localStorage.clear();
});

const settle = () => flushDesktopStorage().catch(() => {});

it('exposes an unsaved desktop list, rejects a later quit and retries the latest data', async () => {
  const device = await desktop();
  render(<App />);
  let id!: string;
  await act(async () => {
    id = createProject('第一稿').id;
    markProjectOpened(id);
    await settle();
  });
  expect(device.files.has('frameout-project-' + id)).toBe(true);
  expect(device.saved().projects).toHaveLength(1);
  expect(findProject(id)?.title).toBe('第一稿');
  expect(indexFailure()).toBe('failed');
  expect(screen.getByRole('alert').textContent).toContain('项目列表保存失败');
  expect(await device.quit()).toBe(false);
  await act(async () => {
    renameProject(id, '第二稿');
    await settle();
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    await settle();
  });
  expect(await device.quit()).toBe(false);
  device.allow();
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    await flushDesktopStorage();
  });
  expect(screen.queryByRole('alert')).toBeNull();
  expect(indexFailure()).toBeUndefined();
  expect(await device.quit()).toBe(true);
  expect(device.saved().lastOpenedId).toBe(id);
  await loadDesktopStorage();
  expect(findProject(id)?.title).toBe('第二稿');
});

it('a later successful list write clears a previous failure, never an unrelated write', async () => {
  const device = await desktop();
  deleteProject('a');
  await settle();
  await writeStoredValue('frameout-theme', 'dark');
  expect(indexFailure()).toBe('failed');
  device.allow();
  restoreDeletedProject('a');
  await flushDesktopStorage();
  expect(indexFailure()).toBeUndefined();
  expect(device.saved().projects[0].deletedAt).toBeUndefined();
});

it('keeps a failure isolated from the next storage and removes the old retry action', async () => {
  await desktop();
  render(<App />);
  await act(async () => {
    renameProject('a', '失败草稿');
    await settle();
  });
  expect(screen.getByRole('alert')).toBeTruthy();
  const write = vi.fn(async () => {});
  await act(async () => {
    vi.stubGlobal('frameoutDesktop', {
      storage: { read: async (key: string) => (key === index ? encode(initial) : null), write },
    });
    await loadDesktopStorage();
  });
  expect(indexFailure()).toBeUndefined();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(readStoredValue(index)).toBe(initial);
  expect(write).not.toHaveBeenCalled();
});

it('does not let a late failure from another storage mark the current list as unsaved', async () => {
  const device = await desktop();
  let fail!: () => void;
  const late = new Promise<void>((_, reject) => {
    fail = () => reject(new Error('old device'));
  });
  device.storage.write.mockImplementationOnce(() => late);
  renameProject('a', '旧磁盘');
  const old = settle();
  vi.stubGlobal('frameoutDesktop', undefined);
  setServerStorage({
    read: async (key: string) => (key === index ? encode(initial) : null),
    write: vi.fn(async () => {}),
  });
  await loadDesktopStorage();
  fail();
  await old;
  expect(indexFailure()).toBeUndefined();
  expect(hasFailedProjectWrites()).toBe(false);
  expect(readStoredValue(index)).toBe(initial);
});

it('keeps the close warning after an earlier project failed even when another is saved', async () => {
  const device = await desktop();
  render(<App />);
  device.storage.write.mockRejectedValueOnce(new Error('disk full'));
  await expect(writeStoredValue('frameout-project-a', 'first draft')).rejects.toThrow();
  await writeStoredValue('frameout-project-b', 'second draft');
  expect(await device.quit()).toBe(false);
  await writeStoredValue('frameout-project-a', 'first draft');
  expect(await device.quit()).toBe(true);
});

it('treats the last-opened hint alone as optional, without hiding a failed change to a row', async () => {
  const device = await desktop();
  render(<App />);
  await act(async () => {
    markProjectOpened('a');
    await settle();
  });
  expect(indexFailure()).toBeUndefined();
  expect(await device.quit()).toBe(true);
  await act(async () => {
    const id = createProject('未保存的项目').id;
    await settle();
    markProjectOpened(id);
    await settle();
  });
  expect(indexFailure()).toBe('failed');
  expect(await device.quit()).toBe(false);
});

it('uses a confirmed queued rename as the baseline for a subsequent failed last-opened hint', async () => {
  const device = await desktop();
  render(<App />);
  device.storage.write.mockImplementationOnce(async (key, data) => {
    device.files.set(key, data);
  });
  await act(async () => {
    renameProject('a', '最终稿');
    markProjectOpened('a');
    expect(await device.quit()).toBe(true);
  });
  expect(device.saved().projects[0].title).toBe('最终稿');
  expect(indexFailure()).toBeUndefined();
});

it('does not warn when switching back to the saved project after an unsuccessful visit', async () => {
  const device = await desktop(
    JSON.stringify({ version: 1, projects: [{ id: 'a' }, { id: 'b' }], lastOpenedId: 'a' }),
  );
  render(<App />);
  await act(async () => {
    markProjectOpened('b');
    await settle();
    markProjectOpened('a');
    await settle();
  });
  expect(indexFailure()).toBeUndefined();
  expect(await device.quit()).toBe(true);
});

it('checks for past failures only after the editor has retried its save during quit', async () => {
  const device = await desktop();
  const key = 'frameout-project-a';
  const draft = JSON.stringify({ version: 1, cards: [], sequence: [] });
  device.files.set(key, encode(draft));
  device.allow();
  render(<App />);
  fireEvent.click(screen.getByRole('button', { name: '打开' }));
  await screen.findByText('画布');
  await waitFor(() => expect(editorReady).toHaveBeenCalled());
  await flushDesktopStorage();
  device.storage.write.mockRejectedValueOnce(new Error('disk full'));
  await expect(writeStoredValue(key, draft)).rejects.toThrow();
  expect(hasFailedProjectWrites()).toBe(true);
  retryEditor.mockImplementationOnce(async () => {
    await Promise.resolve();
    await writeStoredValue(key, draft);
  });
  expect(await device.quit()).toBe(true);
  expect(retryEditor).toHaveBeenCalledOnce();
  expect(hasFailedProjectWrites()).toBe(false);
});
