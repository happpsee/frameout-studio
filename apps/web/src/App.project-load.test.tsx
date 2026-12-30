import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import App from './App';
import type { ProjectState } from './types';
import {
  DESKTOP_INTRO_KEY,
  PROJECTS_INDEX_KEY,
  flushDesktopStorage,
  loadDesktopKeys,
  loadDesktopStorage,
} from './core/project/desktop-storage';
import { initialState } from './core/project/project';
import { setServerStorage } from './platform';
import * as pages from './shell/pages';
import { bindExampleRequest } from './shell/misc/examples';

vi.mock('./shell/lobby/Lobby', () => ({
  default: ({ onOpenProject }: { onOpenProject: (id: string) => void }) => (
    <>
      <button onClick={() => onOpenProject('film')}>打开短片</button>
      <button onClick={() => onOpenProject('another')}>打开其他项目</button>
    </>
  ),
}));
vi.mock('./core/Studio', async () => {
  const { useWorkspace } = await import('./core/project/useWorkspace');
  const { useExampleImport } = await import('./shell/misc/useExampleImport');
  return {
    default: function Studio({ projectId, loaded }: { projectId: string; loaded?: ProjectState }) {
      const { project, projectRef, update } = useWorkspace(projectId, loaded);
      useExampleImport({
        projectId,
        active: true,
        projectRef,
        update,
        camera: project.camera,
        viewportRef: { current: null },
        restoreCamera: vi.fn(),
        setPrompt: vi.fn(),
        toast: vi.fn(),
      });
      return (
        <main>
          镜头位置 {project.camera.x}
          {project.cards[0]?.name}
        </main>
      );
    },
  };
});

const key = 'frameout-project-film';
const versions = 'frameout-checkpoints-film';
const index = JSON.stringify({
  version: 1,
  projects: [{ id: 'film', title: '短片', cardCount: 2 }],
});
const restored = JSON.stringify({ ...initialState(), camera: { x: 743, y: 0, zoom: 1 } });

function device(server = false) {
  const files = new Map([
    [DESKTOP_INTRO_KEY, 'seen'],
    [PROJECTS_INDEX_KEY, index],
    [versions, '[]'],
  ]);
  const read = vi.fn(async (name: string) =>
    files.has(name) ? new TextEncoder().encode(files.get(name)).buffer : null,
  );
  const write = vi.fn(async (name: string, value: ArrayBuffer) => {
    files.set(name, new TextDecoder().decode(value));
  });
  if (server) setServerStorage({ read, write });
  else
    vi.stubGlobal('frameoutDesktop', {
      storage: { read, write },
      onBeforeClose: () => () => {},
    });
  return { files, read, write };
}

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  vi.stubGlobal('matchMedia', () => ({ matches: true }));
  history.replaceState(null, '', '/#/projects');
});

afterEach(async () => {
  cleanup();
  await flushDesktopStorage();
  localStorage.clear();
  history.replaceState(null, '', '/');
  setServerStorage(undefined);
  vi.unstubAllGlobals();
});

it.each(['{incomplete', '{"version":1,"cards":[{}]}'])(
  'leaves an unreadable browser project and its history untouched on a direct link (%s)',
  async raw => {
    localStorage.setItem(PROJECTS_INDEX_KEY, index);
    localStorage.setItem(key, raw);
    localStorage.setItem(versions, '[{"id":"original"}]');
    history.replaceState(null, '', '/#/studio/film');
    render(<App />, { reactStrictMode: true });
    await waitFor(() =>
      expect(
        screen.queryByRole('main') ?? screen.queryByRole('button', { name: '重试' }),
      ).toBeTruthy(),
    );
    act(() => window.dispatchEvent(new Event('pagehide')));
    expect(localStorage.getItem(key)).toBe(raw);
    expect(localStorage.getItem(versions)).toBe('[{"id":"original"}]');
    expect(localStorage.getItem(PROJECTS_INDEX_KEY)).toBe(index);
    expect(screen.queryByRole('main')).toBeNull();
    expect(await screen.findByRole('button', { name: '重试' })).toBeTruthy();
  },
);

it('never saves a blank canvas over a missing desktop file and retries without restarting', async () => {
  const { files, write } = device();
  await loadDesktopStorage();
  render(<App />, { reactStrictMode: true });
  fireEvent.click(await screen.findByText('打开短片'));
  await waitFor(() =>
    expect(
      screen.queryByRole('main') ?? screen.queryByRole('button', { name: '重试' }),
    ).toBeTruthy(),
  );
  await act(async () => {
    window.dispatchEvent(new Event('pagehide'));
    await flushDesktopStorage();
  });
  expect(write).not.toHaveBeenCalled();
  expect(screen.queryByRole('main')).toBeNull();
  files.set(key, restored);
  fireEvent.click(await screen.findByRole('button', { name: '重试' }));
  expect(await screen.findByText('镜头位置 743')).toBeTruthy();
});

it('starts loading the editor while a direct server link is still reading the project', async () => {
  const { read, write } = device(true);
  await loadDesktopStorage();
  let finish!: (value: ArrayBuffer) => void;
  read.mockImplementationOnce(
    () =>
      new Promise(resolve => {
        finish = resolve;
      }),
  );
  history.replaceState(null, '', '/#/studio/film');
  const preload = vi.spyOn(pages, 'preloadStudio');
  try {
    render(<App />);
    await waitFor(() => expect(read).toHaveBeenCalledWith(key));
    expect(preload).toHaveBeenCalled();
    expect(screen.queryByRole('main')).toBeNull();
    expect(write).not.toHaveBeenCalled();
    await act(async () => finish(new TextEncoder().encode(restored).buffer));
    expect(await screen.findByText('镜头位置 743')).toBeTruthy();
    expect(read.mock.calls.filter(([name]) => name === key)).toHaveLength(1);
  } finally {
    preload.mockRestore();
  }
});

it('loads the server project for an old studio link instead of opening an empty workspace', async () => {
  const { files } = device(true);
  files.set(key, restored);
  await loadDesktopStorage();
  history.replaceState(null, '', '/#studio');
  render(<App />);
  expect((await screen.findByRole('main')).textContent).toBe('镜头位置 743');
});

it('validates cached reads from the project list and fetches repaired files on retry', async () => {
  const { files } = device(true);
  files.set(key, '{damaged');
  await loadDesktopStorage();
  await loadDesktopKeys([key]);
  render(<App />);
  fireEvent.click(await screen.findByText('打开短片'));
  expect(await screen.findByRole('button', { name: '重试' })).toBeTruthy();
  expect(screen.queryByRole('main')).toBeNull();
  files.set(key, restored);
  fireEvent.click(screen.getByRole('button', { name: '重试' }));
  expect(await screen.findByText('镜头位置 743')).toBeTruthy();
});

it('protects a damaged version list from being replaced by the first autosave', async () => {
  const { files, write } = device();
  files.set(key, restored);
  files.set(versions, '{incomplete');
  await loadDesktopStorage();
  render(<App />);
  fireEvent.click(await screen.findByText('打开短片'));
  expect(await screen.findByRole('button', { name: '重试' })).toBeTruthy();
  expect(screen.queryByRole('main')).toBeNull();
  expect(write).not.toHaveBeenCalled();
  files.set(versions, '[]');
  fireEvent.click(screen.getByRole('button', { name: '重试' }));
  expect(await screen.findByText('镜头位置 743')).toBeTruthy();
});

it.each(['inline', 'separate'])(
  'protects incomplete %s snapshots from being saved empty',
  async mode => {
    const bad = [{ id: 'one', name: '草稿', state: { version: 1, cards: [{}] } }];
    const saved =
      mode === 'inline' ? JSON.stringify({ ...initialState(), checkpoints: bad }) : restored;
    localStorage.setItem(PROJECTS_INDEX_KEY, index);
    localStorage.setItem(key, saved);
    if (mode === 'separate') localStorage.setItem(versions, JSON.stringify(bad));
    render(<App />);
    fireEvent.click(await screen.findByText('打开短片'));
    expect(await screen.findByRole('button', { name: '重试' })).toBeTruthy();
    expect(screen.queryByRole('main')).toBeNull();
    expect(localStorage.getItem(key)).toBe(saved);
    if (mode === 'separate') expect(localStorage.getItem(versions)).toBe(JSON.stringify(bad));
  },
);

it('keeps a failed example request for its own project and never imports it into another one', async () => {
  localStorage.setItem(
    PROJECTS_INDEX_KEY,
    JSON.stringify({
      version: 1,
      projects: [
        { id: 'film', title: '森林来信' },
        { id: 'another', title: '已有用户作品' },
      ],
    }),
  );
  localStorage.setItem('frameout-project-another', restored);
  render(<App />);
  bindExampleRequest('film', 'forest');
  fireEvent.click(await screen.findByText('打开短片'));
  await screen.findByRole('dialog');
  fireEvent.click(await screen.findByRole('button', { name: '返回项目列表' }));
  fireEvent.click(await screen.findByText('打开其他项目'));
  expect((await screen.findByRole('main')).textContent).toBe('镜头位置 743');
  localStorage.setItem(key, restored);
  await act(async () => {
    location.hash = '#/studio/film';
  });
  expect(await screen.findByText(/薄雾森林/)).toBeTruthy();
  expect(JSON.parse(localStorage.getItem('frameout-project-another')!).cards).toEqual([]);
});

it('does not accept a late desktop read after returning to the list', async () => {
  const { files, read, write } = device();
  await loadDesktopStorage();
  let finish!: (value: ArrayBuffer) => void;
  read.mockImplementationOnce(
    () =>
      new Promise(resolve => {
        finish = resolve;
      }),
  );
  render(<App />);
  fireEvent.click(await screen.findByText('打开短片'));
  fireEvent.click(await screen.findByRole('button', { name: '返回项目列表' }));
  await screen.findByText('打开短片');
  await act(async () => finish(new TextEncoder().encode(JSON.stringify(initialState())).buffer));
  expect(screen.queryByRole('main')).toBeNull();
  expect(write).not.toHaveBeenCalled();
  files.set(key, restored);
  fireEvent.click(screen.getByText('打开短片'));
  expect(await screen.findByText('镜头位置 743')).toBeTruthy();
});
