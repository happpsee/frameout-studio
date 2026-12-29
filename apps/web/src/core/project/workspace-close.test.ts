import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setServerStorage } from '../../platform';
import {
  flushDesktopStorage,
  loadDesktopStorage,
  PROJECTS_INDEX_KEY,
  THEME_KEY,
  writeStoredValue,
} from './desktop-storage';
import { initialState } from './project';
import { prepareProject, projectDataKeys } from './projects';
import { connectServerStorage, rememberServerSession } from './server-storage';
import { useWorkspace } from './useWorkspace';

const id = 'close';
const keys = projectDataKeys(id);
const session = 'frameout-account-session';
const open = () => renderHook(() => useWorkspace(id), { reactStrictMode: true });
const edit = (editor: ReturnType<typeof open>, x = 123) =>
  act(() =>
    editor.result.current.update(draft => {
      draft.camera.x = x;
    }),
  );
const advance = (ms = 300) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
function warned() {
  const event = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}
async function connect(withMedia = false) {
  const save = vi.fn<(options: RequestInit) => Promise<Response>>(
    async () => new Response(null, { status: 204 }),
  );
  const project = initialState();
  if (withMedia)
    project.cards.push({
      id: 'card',
      name: '素材',
      src: '',
      kind: 'image',
      mediaId: 'media-one',
      x: 12,
      y: 34,
    });
  const index = {
    version: 1,
    projects: [{ id, title: project.title, createdAt: 1, updatedAt: 1 }],
  };
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    if (url === '/api/storage') return Response.json({ enabled: true });
    const key = url.split('/').at(-1);
    if (init.method === 'PUT' && key === THEME_KEY) return new Response(null, { status: 503 });
    if (init.method === 'PUT')
      return key === keys.project ? save(init) : new Response(null, { status: 204 });
    if (key === PROJECTS_INDEX_KEY) return Response.json(index);
    if (key === keys.project || key === 'frameout-project-other') return Response.json(project);
    if (key === 'media-one')
      return new Response(Uint8Array.of(9, ...new TextEncoder().encode('image/png'), 1, 2));
    return new Response(null, { status: 404 });
  });
  vi.stubGlobal('fetch', fetch);
  localStorage.setItem(session, 'original');
  await connectServerStorage();
  await loadDesktopStorage();
  await prepareProject(id);
  return save;
}

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
});
afterEach(async () => {
  cleanup();
  await flushDesktopStorage();
  localStorage.clear();
  setServerStorage(undefined);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('protects edits immediately, including undo, until their debounced saves succeed', async () => {
  const save = await connect();
  const editor = open();
  await advance();
  save.mockClear();
  expect(warned()).toBe(false);
  edit(editor);
  expect(warned()).toBe(true);
  await advance(299);
  expect(warned()).toBe(true);
  expect(save).not.toHaveBeenCalled();
  await advance(1);
  expect(warned()).toBe(false);
  expect(editor.result.current.saveStatus).toBe('已保存到服务器');
  act(() => editor.result.current.renameProject('新标题'));
  await advance();
  act(() => editor.result.current.undo());
  expect(warned()).toBe(true);
  await advance();
  expect(warned()).toBe(false);
});

it('keeps the warning after a failed write and clears both the warning and status on flush', async () => {
  const save = await connect();
  const editor = open();
  await advance();
  save.mockClear();
  save.mockResolvedValueOnce(new Response(null, { status: 503 }));
  edit(editor);
  await advance();
  expect(editor.result.current.saveStatus).toContain('保存不可用');
  expect(warned()).toBe(true);
  await advance(5000);
  expect(save).toHaveBeenCalledTimes(1);
  await act(async () => editor.result.current.flush());
  expect(editor.result.current.saveStatus).toBe('已保存到服务器');
  expect(warned()).toBe(false);
});

it('does not let a slow flush clear a newer edit during its debounce interval', async () => {
  const save = await connect();
  const editor = open();
  await advance();
  save.mockClear();
  let finish!: () => void;
  save.mockReturnValueOnce(
    new Promise<Response>(resolve => {
      finish = () => resolve(new Response(null, { status: 204 }));
    }),
  );
  edit(editor);
  const flush = editor.result.current.flush();
  await advance(50);
  const writing = warned();
  edit(editor, 456);
  await act(async () => {
    finish();
    await flush;
  });
  expect(writing).toBe(true);
  expect(editor.result.current.saveStatus).toBe('正在保存');
  expect(warned()).toBe(true);
  await advance();
  expect(warned()).toBe(false);
  expect(save).toHaveBeenCalledTimes(2);
});

it('does not manufacture writes or warnings by opening an unchanged project', async () => {
  const save = await connect();
  const editor = open();
  expect(warned()).toBe(false);
  act(() =>
    editor.result.current.update(draft => {
      draft.title = initialState().title;
    }),
  );
  await advance();
  await act(async () => editor.result.current.flush());
  expect(warned()).toBe(false);
  expect(save).not.toHaveBeenCalled();
});

it('keeps the original storage credentials when the user stays after session expiry', async () => {
  const reload = vi.fn();
  vi.stubGlobal('location', { reload });
  const save = await connect();
  const editor = open();
  await advance();
  save.mockClear();
  save.mockResolvedValueOnce(new Response(null, { status: 401 }));
  edit(editor);
  await advance();
  expect(reload).toHaveBeenCalledOnce();
  expect(localStorage.getItem(session)).toBeNull();
  expect(warned()).toBe(true);
  rememberServerSession('different');
  await act(async () => editor.result.current.flush());
  expect(save.mock.calls.at(-1)?.[0].headers).toEqual(
    expect.objectContaining({ authorization: 'Bearer original' }),
  );
});

it('unregisters the workspace warning and leaves the pending final write protected', async () => {
  const save = await connect();
  const editor = open();
  await advance();
  save.mockClear();
  edit(editor);
  const remove = vi.spyOn(window, 'removeEventListener');
  editor.unmount();
  expect(warned()).toBe(true);
  await flushDesktopStorage();
  expect(remove).toHaveBeenCalledWith('beforeunload', expect.any(Function));
  expect(save).toHaveBeenCalledOnce();
  expect(warned()).toBe(false);
});

it('restores stored media URLs without treating them as new work', async () => {
  vi.stubGlobal(
    'URL',
    class extends URL {
      static createObjectURL = () => 'blob:hydrated';
      static revokeObjectURL = vi.fn();
    },
  );
  const save = await connect(true);
  const editor = open();
  await advance(20);
  expect(editor.result.current.project.cards[0].src).toBe('blob:hydrated');
  expect(warned()).toBe(false);
  await advance();
  expect(save).not.toHaveBeenCalled();
});

it.each(['before', 'after'])(
  'protects an in-memory edit reopened %s its last write fails',
  async when => {
    const save = await connect();
    const editor = open();
    save.mockResolvedValueOnce(new Response(null, { status: 503 }));
    edit(editor);
    editor.unmount();
    const closing = expect(flushDesktopStorage()).rejects.toThrow('storage 503');
    if (when === 'after') await closing;
    const reopened = open();
    if (when === 'before')
      await act(async () => {
        await closing;
      });
    await advance(1000);
    expect(reopened.result.current.project.camera.x).toBe(123);
    expect(warned()).toBe(true);
    expect(reopened.result.current.saveStatus).toContain('保存不可用');
    expect(save).toHaveBeenCalledTimes(1);
    await act(async () => reopened.result.current.flush());
    expect(save).toHaveBeenCalledTimes(2);
    expect(warned()).toBe(false);
  },
);

it('does not retry an explicit failed flush from the original debounce timer', async () => {
  const save = await connect();
  const editor = open();
  save.mockResolvedValueOnce(new Response(null, { status: 503 }));
  edit(editor);
  await act(async () => {
    await expect(editor.result.current.flush()).rejects.toThrow('storage 503');
  });
  await advance(1000);
  expect(save).toHaveBeenCalledTimes(1);
  expect(warned()).toBe(true);
  expect(editor.result.current.saveStatus).toContain('保存不可用');
});

it('protects the failed workspace while a different clean project is open, but ignores settings failures', async () => {
  const save = await connect();
  await expect(writeStoredValue(THEME_KEY, 'olive')).rejects.toThrow('storage 503');
  expect(warned()).toBe(false);
  const original = open();
  edit(original);
  save.mockResolvedValueOnce(new Response(null, { status: 503 }));
  await advance();
  original.unmount();
  await prepareProject('other');
  const other = renderHook(() => useWorkspace('other'));
  await advance();
  expect(other.result.current.saveStatus).toBe('已保存到服务器');
  expect(save).toHaveBeenCalledOnce();
  expect(warned()).toBe(true);
  other.unmount();
  const reopened = open();
  await act(async () => reopened.result.current.flush());
  expect(warned()).toBe(false);
});

it('marks a server conflict, keeps the local draft available and never reports it as saved', async () => {
  const save = await connect();
  const editor = open();
  save.mockResolvedValueOnce(new Response(null, { status: 409 }));
  edit(editor);
  await advance();
  expect(editor.result.current.saveStatus).toContain('冲突');
  expect(editor.result.current.project.camera.x).toBe(123);
  expect(warned()).toBe(true);
  editor.unmount();
  const again = open();
  expect(again.result.current.saveStatus).toContain('冲突');
  expect(again.result.current.project.camera.x).toBe(123);
});

it('publishes a successful rename when the only change during the PUT is media hydration', async () => {
  let finishPending!: (response: Response) => void;
  const pending = new Promise<Response>(resolve => {
    finishPending = resolve;
  });
  vi.stubGlobal(
    'URL',
    class extends URL {
      static createObjectURL = () => 'blob:hydrated';
      static revokeObjectURL = vi.fn();
    },
  );
  const save = await connect(true);
  const server = fetch;
  let finishBlob!: (response: Response) => void;
  const blob = new Promise<Response>(resolve => {
    finishBlob = resolve;
  });
  vi.stubGlobal('fetch', (url: string, options?: RequestInit) =>
    url.endsWith('/media-one') ? blob.then(r => r.clone()) : server(url, options),
  );
  const editor = open();
  save.mockReturnValueOnce(pending);
  act(() => editor.result.current.renameProject('改名'));
  await advance();
  expect(save).toHaveBeenCalledTimes(1);
  await act(async () => {
    finishBlob(new Response(Uint8Array.of(9, ...new TextEncoder().encode('image/png'), 1, 2)));
  });
  await advance(20);
  expect.soft(editor.result.current.project.cards[0].src).toBe('blob:hydrated');
  await act(async () => {
    finishPending(new Response(null, { status: 204 }));
  });
  await advance();
  expect(editor.result.current.saveStatus).toBe('已保存到服务器');
  expect((await import('./projects')).findProject(id)?.title).toBe('改名');
});
