import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setServerStorage } from '../../platform';
import {
  flushDesktopStorage,
  hasFailedProjectWrites,
  loadDesktopStorage,
  PROJECTS_INDEX_KEY as index,
  UnconfirmedIndexSave,
} from '../project/desktop-storage';
import { listProjects, prepareProject } from '../project/projects';
import { serverIndex } from '../project/server-index';
import { createWorld, resetLibraryForTests } from './world-library';
import BookPlan from './BookPlan';
import WorldsPage from './WorldsPage';

const world = { id: 'coast', cast: [{ assetId: 'mist', lookId: 'tide' }] };
const lines = ['潮', '雨', '灯'].map(word => word.repeat(320));
const initial = JSON.stringify({ version: 1, projects: [] });
const encode = (s: string) => new TextEncoder().encode(s).buffer;
const decode = (data: ArrayBuffer) => new TextDecoder().decode(data);
const button = (name: RegExp) => screen.getByRole<HTMLButtonElement>('button', { name });
const click = async (name: RegExp) => {
  await act(async () => {
    fireEvent.click(button(name));
  });
};
async function split() {
  fireEvent.change(screen.getByLabelText('整部小说或剧本'), {
    target: { value: lines.join('\n') },
  });
  await click(/按长度自动分/);
  await click(/建好这 3 集/);
}
async function start() {
  const done = vi.fn();
  const close = vi.fn();
  render(<BookPlan world={world} existing={2} worldName="灯塔" onDone={done} onClose={close} />);
  await split();
  return { done, close };
}

beforeEach(() => {
  localStorage.clear();
  resetLibraryForTests();
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('unexpected request')));
});
afterEach(async () => {
  cleanup();
  await flushDesktopStorage().catch(() => {});
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  setServerStorage(undefined);
  await loadDesktopStorage();
  localStorage.clear();
});

async function disk() {
  const files = new Map([[index, encode(initial)]]);
  const write = vi.fn(async (key: string, data: ArrayBuffer) => {
    files.set(key, data);
  });
  const storage = { write, read: async (key: string) => files.get(key) ?? null };
  vi.stubGlobal('frameoutDesktop', { storage });
  await loadDesktopStorage();
  return {
    write,
    files,
    saved: () => JSON.parse(decode(files.get(index)!)).projects as { title: string; id: string }[],
  };
}

it.each(['canvas', 'list'])(
  'keeps completed episodes after a desktop %s failure and retries the unfinished ones',
  async fail => {
    const { write, files, saved } = await disk();
    let full = true;
    write.mockImplementation(async (key, data) => {
      const fails =
        fail === 'canvas'
          ? key.startsWith('frameout-project-') && decode(data).includes('第 4 集')
          : key === index && decode(data).includes('第 4 集');
      if (full && fails) throw Error('private device path');
      files.set(key, data);
    });
    const { done, close } = await start();
    expect(saved().map(p => p.title)).toEqual(['灯塔 · 第 3 集']);
    const id = saved()[0].id;
    expect(listProjects().map(p => p.id)).toEqual([id]);
    expect(done).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toMatch(/第 4 集/);
    expect(screen.getByRole('alert').textContent).not.toContain('private device path');
    expect(button(/重新分/).disabled).toBe(true);
    expect(screen.getByLabelText<HTMLTextAreaElement>('尚未确认保存的剧本').value).toBe(
      lines.slice(1).join('\n'),
    );
    full = false;
    await click(/重试/);
    expect(done).toHaveBeenCalledExactlyOnceWith(id);
    expect(close).toHaveBeenCalledOnce();
    expect(saved().map(p => p.title)).toEqual([
      '灯塔 · 第 3 集',
      '灯塔 · 第 4 集',
      '灯塔 · 第 5 集',
    ]);
    expect(write.mock.calls.filter(([key]) => key === 'frameout-project-' + id)).toHaveLength(1);
    await loadDesktopStorage();
    for (const [i, p] of saved().entries()) {
      expect(await prepareProject(p.id)).toMatchObject({ world, notes: [{ text: lines[i] }] });
    }
    expect(fetch).not.toHaveBeenCalled();
  },
);

it('blocks repeated creation, re-planning and closing until the current write finishes', async () => {
  const { write, saved } = await disk();
  let release!: () => void;
  const wait = new Promise<void>(resolve => {
    release = resolve;
  });
  const original = write.getMockImplementation()!;
  write.mockImplementationOnce(async (key, data) => {
    await wait;
    await original(key, data);
  });
  const { done, close } = await start();
  try {
    expect(saved()).toEqual([]);
    expect(done).not.toHaveBeenCalled();
    expect(button(/重新分/).disabled).toBe(true);
    expect(button(/关闭/).disabled).toBe(true);
    expect(button(/正在保存/).disabled).toBe(true);
    await click(/正在保存/);
  } finally {
    await act(async () => release());
  }
  expect(close).toHaveBeenCalledOnce();
  expect(saved()).toHaveLength(3);
});

it('clears failed desktop writes after retry even if a full disk refused the cleanup', async () => {
  const { write, saved } = await disk();
  const original = write.getMockImplementation()!;
  write.mockRejectedValue(new Error('disk full'));
  const { done } = await start();
  expect(saved()).toHaveLength(0);
  expect(done).not.toHaveBeenCalled();
  write.mockImplementation(original);
  await click(/重试/);
  expect(saved()).toHaveLength(3);
  expect(hasFailedProjectWrites()).toBe(false);
});

it('keeps local episodes available and subsequent numbering correct when the user closes a partial batch', async () => {
  await createWorld('灯塔');
  localStorage.setItem(index, initial);
  const save = Storage.prototype.setItem;
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
    if (key === index && value.includes('第 2 集')) throw Error('quota');
    return save.call(this, key, value);
  });
  const open = vi.fn();
  await act(async () => {
    render(<WorldsPage onOpenProject={open} />);
  });
  await click(/整部导入/);
  await split();
  expect(open).not.toHaveBeenCalled();
  expect(screen.getByRole('alert').textContent).toContain('第 2 集');
  await click(/关闭/);
  expect(button(/灯塔 · 第 1 集/)).toBeTruthy();
  expect(listProjects()).toHaveLength(1);
  expect(Object.keys(localStorage).filter(k => k.startsWith('frameout-project-'))).toHaveLength(1);
  vi.restoreAllMocks();
  await click(/新的一集/);
  expect(listProjects().some(p => p.title === '灯塔 · 第 2 集')).toBe(true);
});

it('never deletes an uncertain self-hosted canvas or duplicates an uncertain list entry on retry', async () => {
  const files = new Map([[index, encode(initial)]]);
  let lostCanvas = true;
  let lostList = true;
  const create = vi.fn(async (key: string, data: ArrayBuffer) => {
    if (files.has(key)) expect(decode(files.get(key)!)).toBe(decode(data));
    files.set(key, data);
    if (lostCanvas) {
      lostCanvas = false;
      throw Error('offline');
    }
  });
  const write = vi.fn(async (key: string, data: ArrayBuffer) => {
    files.set(key, data);
    if (key === index && lostList) {
      lostList = false;
      throw new UnconfirmedIndexSave('unknown');
    }
  });
  setServerStorage({
    create,
    write,
    versionedIndex: true,
    read: async key => files.get(key) ?? null,
    readForCache: async key => ({ bytes: files.get(key) ?? null, accept: () => {} }),
  });
  await loadDesktopStorage();
  const { done, close } = await start();
  expect(done).not.toHaveBeenCalled();
  expect(listProjects()).toHaveLength(0);
  expect(write).not.toHaveBeenCalled();
  await click(/重试/);
  expect(create.mock.calls[0][0]).toBe(create.mock.calls[1][0]);
  expect(screen.getByRole('alert').textContent).toContain('尚未确认');
  expect(close).not.toHaveBeenCalled();
  const [first] = listProjects();
  expect(files.has('frameout-project-' + first.id)).toBe(true);
  await click(/确认.*继续/);
  expect(done).toHaveBeenCalledExactlyOnceWith(first.id);
  expect(listProjects()).toHaveLength(3);
  expect(create).toHaveBeenCalledTimes(4);
  expect(write.mock.calls.every(([key, data]) => key === index && data.byteLength > 0)).toBe(true);
  expect(JSON.parse(decode(files.get(index)!)).projects).toHaveLength(3);
});

it('stops on an unversioned, unconfirmed list, retaining the source for manual recovery', async () => {
  const write = vi.fn(async () => {
    throw Error('offline');
  });
  const create = vi.fn(async () => {});
  setServerStorage({
    create,
    write,
    versionedIndex: false,
    read: async key => (key === index ? encode(initial) : null),
  });
  await loadDesktopStorage();
  const { done } = await start();
  expect(done).not.toHaveBeenCalled();
  expect(screen.getByRole('alert').textContent).toContain('核对');
  expect(screen.queryByRole('button', { name: /重试|继续/ })).toBeNull();
  expect(screen.getByLabelText<HTMLTextAreaElement>('尚未确认保存的剧本').value).toBe(
    lines.join('\n'),
  );
  expect(create).toHaveBeenCalledOnce();
  expect(write).toHaveBeenCalledOnce();
});

it('stops if another device edited the same server episode while its list save was unconfirmed', async () => {
  const create = vi.fn(async () => {});
  let remote = initial;
  let offline = true;
  const revisions: string[] = [];
  const publish = serverIndex(
    { text: initial, revision: '1' },
    async () => {
      if (offline) throw Error('offline');
      return { text: remote, revision: '3' };
    },
    async (data, expected) => {
      revisions.push(expected);
      if (!offline) return new Response(null, { status: 409 });
      remote = decode(data);
      throw Error('lost acknowledgement');
    },
  );
  const read = async (key: string) => (key === index ? encode(initial) : null);
  setServerStorage({
    create,
    versionedIndex: true,
    read,
    readForCache: async key => ({ bytes: await read(key), accept: () => {} }),
    write: (_key, data) => publish(data),
  });
  await loadDesktopStorage();
  const { done } = await start();
  expect(revisions).toEqual(['1']);
  expect(JSON.parse(remote).projects).toHaveLength(1);
  remote = remote.replace('灯塔 · 第 3 集', '另一台设备的标题');
  offline = false;
  await click(/确认.*继续/);
  expect(screen.getByRole('alert').textContent).toContain('核对');
  expect(JSON.parse(remote).projects[0].title).toBe('另一台设备的标题');
  expect(done).not.toHaveBeenCalled();
  expect(create).toHaveBeenCalledOnce();
  expect(revisions).toEqual(['1', '1']);
});
