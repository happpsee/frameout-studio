import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import App from './App';
import { PROJECTS_INDEX_KEY as index, PROJECT_STORAGE_KEY } from './core/project/desktop-storage';
import { createProject, listProjects, projectDataKeys } from './core/project/projects';
import { useLocaleWithoutPage } from './i18n';
import type { ProjectState } from './types';

const setPrompt = vi.fn();
vi.mock('./shell/landing/useLandingMotion', () => ({
  useLandingMotion: () => ({ phase: 0, replayEntrance: vi.fn() }),
}));
vi.mock('./shell/pages', async () => {
  const { default: Lobby } = await import('./shell/lobby/Lobby');
  const { useWorkspace } = await import('./core/project/useWorkspace');
  const { useExampleImport } = await import('./shell/misc/useExampleImport');
  return {
    Lobby,
    preloadLobby: async () => {},
    preloadStudio: async () => {},
    useStudioReady: () => true,
    Studio: function Editor({ projectId, loaded }: { projectId: string; loaded: ProjectState }) {
      const { project, projectRef, update } = useWorkspace(projectId, loaded);
      useExampleImport({
        active: true,
        projectId,
        projectRef,
        update,
        camera: project.camera,
        viewportRef: { current: null },
        restoreCamera: vi.fn(),
        setPrompt,
        toast: vi.fn(),
      });
      return (
        <main data-testid="editor">
          {project.title}
          {project.cards.map(c => c.name)}
        </main>
      );
    },
  };
});

const empty = JSON.stringify({ version: 1, projects: [] });
const bodies = () => Object.keys(localStorage).filter(key => key.startsWith('frameout-project-'));
const click = (name: string) =>
  act(async () => {
    fireEvent.click(screen.getByRole('button', { name }));
  });
function refuse(where: 'body' | 'list') {
  const setItem = Storage.prototype.setItem;
  let full = true;
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
    this: Storage,
    key: string,
    value: string,
  ) {
    if (full && (where === 'list' ? key === index : key.startsWith('frameout-project-')))
      throw new DOMException('private error', 'QuotaExceededError');
    setItem.call(this, key, value);
  });
  return () => {
    full = false;
  };
}

beforeEach(() => {
  setPrompt.mockClear();
  localStorage.clear();
  localStorage.setItem(index, empty);
  history.replaceState(null, '', '/#/projects');
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  vi.stubGlobal('matchMedia', () => ({ matches: true }));
  vi.stubGlobal('scrollTo', () => {});
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('unexpected request')));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  useLocaleWithoutPage('zh-CN');
  localStorage.clear();
  history.replaceState(null, '', '/');
});

it('cannot apply a failed product-tour example to the next project opened', async () => {
  const existing = createProject();
  const key = projectDataKeys(existing.id).project;
  const original = localStorage.getItem(key);
  render(<App />);
  await click('产品介绍');
  const allow = refuse('list');
  await click('打开示例「森林来信」');
  const notice = screen.queryByRole('status')?.textContent;
  allow();
  await click(existing.title);
  expect(screen.getByTestId('editor').textContent).toBe(existing.title);
  expect(screen.queryByRole('status')).toBeNull();
  expect(setPrompt).not.toHaveBeenCalled();
  cleanup();
  expect(localStorage.getItem(key)).toBe(original);
  expect(bodies()).toEqual([key]);
  expect(notice).toMatch(/无法创建项目.*存储/);
});

it.each(['body', 'list'] as const)(
  'keeps the project dialog usable on a failed %s write, then retries only once',
  async where => {
    const old = createProject('已有的短片');
    const key = projectDataKeys(old.id).project;
    const original = localStorage.getItem(key);
    const previousList = localStorage.getItem(index);
    render(<App />);
    const allow = refuse(where);
    await click('新建项目');
    await click('创建');
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toMatch(/无法创建项目.*存储/);
    expect(document.body.textContent).not.toContain('private error');
    expect(localStorage.getItem(index)).toBe(previousList);
    expect(localStorage.getItem(key)).toBe(original);
    expect(bodies()).toEqual([key]);
    allow();
    await click('创建');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByTestId('editor').textContent).toBe('未命名项目');
    expect(listProjects()).toHaveLength(2);
    expect(bodies()).toHaveLength(2);
  },
);

it('reports a lobby example failure in English and binds only the next chosen example', async () => {
  useLocaleWithoutPage('en');
  render(<App />);
  const allow = refuse('list');
  await click('Letters from the Forest');
  expect(screen.getByRole('alert').textContent).toMatch(/Could not create.*storage/);
  expect(bodies()).toHaveLength(0);
  allow();
  await click('After the Tide');
  expect(screen.getByTestId('editor').textContent).toContain('Breaking waves');
  expect(screen.getByTestId('editor').textContent).not.toContain('Morning mist');
  expect(listProjects()).toHaveLength(1);
});

it('reports a failed creation on a legacy bare studio link instead of breaking the router', async () => {
  history.replaceState(null, '', '/#/studio');
  refuse('body');
  render(<App />);
  expect(screen.getByRole('alert').textContent).toContain('无法创建项目');
  expect(listProjects()).toHaveLength(0);
  await click('返回项目列表');
  expect(screen.getByRole('button', { name: '新建项目' })).toBeTruthy();
});

it('does not try to create a project when access to browser storage is disabled', () => {
  history.replaceState(null, '', '/#/studio');
  const write = vi.spyOn(Storage.prototype, 'setItem');
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
    throw new DOMException('blocked', 'SecurityError');
  });
  render(<App />);
  expect(screen.getByRole('alert').textContent).toContain('无法访问浏览器存储');
  expect(write).not.toHaveBeenCalled();
});

it('does not use the fallback for legacy workspaces to invent a new project in memory', () => {
  localStorage.removeItem(index);
  const legacy = JSON.stringify({ version: 1, title: '旧画布', cards: [], sequence: [] });
  localStorage.setItem(PROJECT_STORAGE_KEY, legacy);
  const allow = refuse('list');
  const [original] = listProjects();
  expect(original.title).toBe('旧画布');
  expect(() => createProject('未保存的项目')).toThrow();
  expect(localStorage.getItem(index)).toBeNull();
  expect(localStorage.getItem(PROJECT_STORAGE_KEY)).toEqual(legacy);
  expect(bodies()).toEqual([projectDataKeys(original.id).project]);
  expect(listProjects()).toEqual([original]);
  allow();
  const created = createProject('恢复后创建');
  expect(
    JSON.parse(localStorage.getItem(index)!).projects.map((p: { id: string }) => p.id),
  ).toEqual([original.id, created.id]);
});

it('keeps an existing project and its versions intact if the random ID collides', async () => {
  const ids = await import('./core/project/random-id');
  const first = createProject('原作');
  const key = projectDataKeys(first.id);
  localStorage.setItem(key.checkpoints, '[]');
  const before = { ...localStorage };
  vi.spyOn(ids, 'randomId').mockReturnValue(first.id);
  expect(() => createProject('重名的工程')).toThrow();
  expect({ ...localStorage }).toEqual(before);
});

it('does not add an empty world episode after a failed list write', async () => {
  localStorage.setItem(
    'frameout-worlds-v1',
    JSON.stringify({ worlds: [{ id: 'bay', name: '海湾' }], assets: [] }),
  );
  render(<App />);
  await click('世界观');
  const allow = refuse('list');
  await click('+ 新的一集');
  expect(screen.getByRole('alert').textContent).toContain('无法创建项目');
  expect(bodies()).toHaveLength(0);
  allow();
  await click('+ 新的一集');
  expect(screen.getByTestId('editor').textContent).toBe('海湾 · 第 1 集');
});

it('keeps the introduction available if browser storage is disabled before choosing an example', async () => {
  history.replaceState(null, '', '/#/intro');
  render(<App />);
  const read = Storage.prototype.getItem;
  let blocked = true;
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, key: string) {
    if (blocked) throw new DOMException('denied', 'SecurityError');
    return read.call(this, key);
  });
  await click('打开示例「森林来信」');
  expect(screen.getByRole('status').textContent).toContain('无法访问浏览器存储');
  blocked = false;
  await click('打开示例「森林来信」');
  expect(screen.getByTestId('editor').textContent).toContain('薄雾森林');
  expect(screen.queryByRole('status')).toBeNull();
});
