import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import App from './App';
import { deferredPage } from './shell/pages';
import {
  PROJECTS_INDEX_KEY,
  loadDesktopStorage,
  flushDesktopStorage,
} from './core/project/desktop-storage';
import { initialState } from './core/project/project';
import { setServerStorage } from './platform';
import { setLocale } from './i18n';
import type { ProjectState } from './types';

type Editor = { loaded: ProjectState };
let editor: ReturnType<typeof deferredPage<Editor>>;

vi.mock('./shell/pages', async original => ({
  ...(await original<typeof import('./shell/pages')>()),
  get Studio() {
    return editor.Page;
  },
  get StudioStatus() {
    return editor.Status;
  },
  preloadStudio: () => editor.preload(),
  useStudioReady: () => editor.useReady(),
  Lobby: () => <h1>Projects</h1>,
  preloadLobby: async () => {},
}));

afterEach(async () => {
  cleanup();
  await flushDesktopStorage();
  setServerStorage(undefined);
  vi.unstubAllGlobals();
  setLocale('zh-CN');
  localStorage.clear();
  history.replaceState(null, '', '/');
});

const key = 'frameout-project-film';
const index = JSON.stringify({ version: 1, projects: [{ id: 'film', title: '冬日' }] });

it.each([false, true])(
  'leaves a stalled editor immediately and ignores its late completion (server: %s)',
  async server => {
    const saved = JSON.stringify(initialState());
    const files = new Map([
      [PROJECTS_INDEX_KEY, index],
      [key, saved],
    ]);
    const write = vi.fn(async () => {});
    if (server) {
      setLocale('en');
      setServerStorage({
        read: async name =>
          files.has(name) ? new TextEncoder().encode(files.get(name)).buffer : null,
        write,
      });
      await loadDesktopStorage();
    } else {
      for (const [name, value] of files) localStorage.setItem(name, value);
    }
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('no-preference') }));
    const mount = vi.fn(({ loaded }: Editor) => <h1>Camera {loaded.camera.x}</h1>);
    let resume!: () => void;
    const download = new Promise<void>(resolve => {
      resume = resolve;
    });
    editor = deferredPage(async () => {
      await download;
      return { default: mount };
    });
    history.replaceState(null, '', '/#/studio/film');
    render(<App />);
    // Wait for the module status, not the separate project-file spinner.
    await waitFor(() =>
      expect(screen.getByRole('status').textContent).toContain(server ? 'Loading' : '正在加载'),
    );
    const back = screen.getByRole('button', { name: server ? 'Back to projects' : '返回项目列表' });
    await act(async () => fireEvent.click(back));
    expect(location.hash).toBe('#/projects');
    expect(screen.getByText('Projects')).toBeTruthy();
    await act(async () => {
      resume();
      await editor.preload();
    });
    expect(mount).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
    expect(localStorage.getItem(PROJECTS_INDEX_KEY)).toBe(server ? null : index);
    if (!server) {
      const latest = initialState();
      latest.camera.x = 357;
      localStorage.setItem(key, JSON.stringify(latest));
    }
    await act(async () => {
      history.replaceState(null, '', '/#/studio/film');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(
      await screen.findByText('Camera ' + (server ? initialState().camera.x : 357)),
    ).toBeTruthy();
  },
);

it('lets the user leave a failed editor without retrying again or reloading', async () => {
  editor = deferredPage<Editor>(async () => {
    throw new Error('offline');
  });
  localStorage.setItem(PROJECTS_INDEX_KEY, index);
  localStorage.setItem(key, JSON.stringify(initialState()));
  history.replaceState(null, '', '/#/studio/film');
  render(<App />);
  const back = () => screen.getByRole('button', { name: '返回项目列表' });
  await screen.findByRole('alert');
  expect(back()).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '重试' }));
  await screen.findByRole('button', { name: '刷新页面' });
  fireEvent.click(back());
  expect(await screen.findByText('Projects')).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
});
