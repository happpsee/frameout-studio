import { Blob as NodeBlob } from 'node:buffer';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setLocale } from '../../i18n';
import { loadDesktopStorage, PROJECTS_INDEX_KEY } from '../../core/project/desktop-storage';
import { initialState } from '../../core/project/project';
import { createProjectBackup } from '../../core/project/project-backup';
import { listProjects } from '../../core/project/projects';
import RestoreProjectButton from './RestoreProjectButton';

const button = (name: string) => screen.getByRole('button', { name });
const open = vi.fn();
const files = new Map<string, ArrayBuffer>();
const write = vi.fn(async (key: string, data: ArrayBuffer) => {
  if (data.byteLength) files.set(key, data);
  else files.delete(key);
});
function gate() {
  let release!: () => void;
  const waiting = new Promise<void>(resolve => {
    release = resolve;
  });
  return { waiting, release };
}
async function backup() {
  const data = await createProjectBackup({
    ...initialState(),
    title: '潮汐',
    cards: ['海岸', '灯塔', '山谷'].map((name, i) => ({
      id: 'c' + i,
      name,
      kind: 'image',
      src: 'https://media.example.test/' + i,
      x: 0,
      y: 0,
    })),
  });
  return Object.assign(data, { name: '潮汐.frameout' });
}
function choose(file: Blob) {
  fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [file] } });
}

beforeEach(async () => {
  setLocale('zh-CN');
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '');
  };
  files.clear();
  files.set(
    PROJECTS_INDEX_KEY,
    new TextEncoder().encode(JSON.stringify({ version: 1, projects: [] })).buffer,
  );
  vi.stubGlobal('Blob', NodeBlob);
  vi.stubGlobal('fetch', async () => new Response(new Blob(['test'], { type: 'image/png' })));
  vi.stubGlobal('frameoutDesktop', {
    storage: { read: async (key: string) => files.get(key) ?? null, write },
  });
  await loadDesktopStorage();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  setLocale('zh-CN');
});

it('shows distinct progress and waits for cleanup before a single retry of the same file', async () => {
  const file = await backup();
  const copying = gate();
  const cleaning = gate();
  let n = 0;
  write.mockImplementation(async (key, data) => {
    if (data.byteLength) {
      if (++n === 2) await copying.waiting;
      files.set(key, data);
    } else {
      await cleaning.waiting;
      files.delete(key);
    }
  });
  render(<RestoreProjectButton onOpenProject={open} />);
  await act(async () => {
    choose(file);
    choose(file);
  });
  expect(screen.getByRole('progressbar')).toHaveProperty('value', 1);
  expect(screen.getByRole('progressbar')).toHaveProperty('max', 3);
  expect(screen.getByText('灯塔')).toBeTruthy();
  expect(button('恢复项目')).toHaveProperty('disabled', true);
  fireEvent.click(button('取消恢复'));
  expect(button('取消恢复')).toHaveProperty('disabled', true);
  await act(async () => copying.release());
  expect(screen.getByRole('status').textContent).toContain('清理');
  choose(file);
  expect(n).toBe(2);
  await act(async () => cleaning.release());
  expect(screen.getByRole('status').textContent).toContain('已取消');
  expect([...files.keys()]).toEqual([PROJECTS_INDEX_KEY]);
  expect(open).not.toHaveBeenCalled();
  await act(async () => {
    choose(file);
  });
  expect(listProjects()).toHaveLength(1);
  expect(open).toHaveBeenCalledOnce();
});

it('locks cancellation, Escape and repeated input during the final project commit', async () => {
  setLocale('en');
  const file = await backup();
  const saving = gate();
  write.mockImplementation(async (key, data) => {
    if (key.startsWith('frameout-project-')) await saving.waiting;
    files.set(key, data);
  });
  render(<RestoreProjectButton onOpenProject={open} />);
  await act(async () => {
    choose(file);
  });
  expect(screen.getByRole('status').textContent).toContain('Saving the new project');
  expect(button('Cancel restore')).toHaveProperty('disabled', true);
  expect(button('Close')).toHaveProperty('disabled', true);
  fireEvent.click(button('Cancel restore'));
  fireEvent(screen.getByRole('dialog'), new Event('cancel', { cancelable: true }));
  choose(file);
  await act(async () => saving.release());
  expect(open).toHaveBeenCalledOnce();
  expect(listProjects()).toHaveLength(1);
  expect(write.mock.calls.filter(([key]) => key === PROJECTS_INDEX_KEY)).toHaveLength(1);
});

it('aborts staged work when the lobby unmounts without opening a project', async () => {
  const file = await backup();
  const copying = gate();
  write.mockImplementationOnce(async (key, data) => {
    await copying.waiting;
    files.set(key, data);
  });
  const view = render(<RestoreProjectButton onOpenProject={open} />);
  await act(async () => {
    choose(file);
  });
  view.unmount();
  await act(async () => copying.release());
  expect(open).not.toHaveBeenCalled();
  expect([...files.keys()]).toEqual([PROJECTS_INDEX_KEY]);
});

it('keeps JSON missing-media confirmation and malformed file errors in English', async () => {
  setLocale('en');
  render(<RestoreProjectButton onOpenProject={open} />);
  await act(async () => {
    choose(new Blob(['{']));
  });
  expect(screen.getByRole('alert').textContent).toContain('incomplete');
  expect(button('Choose another file')).toBeTruthy();
  const source = {
    ...initialState(),
    cards: [
      { id: 'gone', name: 'Photo', kind: 'image', mediaId: 'media-gone', x: 1, y: 2, src: '' },
    ],
  };
  await act(async () => {
    choose(new Blob([JSON.stringify(source)]));
  });
  expect(screen.getByRole('status').textContent).toContain('missing');
  expect(open).not.toHaveBeenCalled();
  fireEvent.click(button('Open restored project'));
  expect(open).toHaveBeenCalledOnce();
});
