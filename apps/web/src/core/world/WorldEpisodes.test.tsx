import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { loadDesktopStorage, PROJECTS_INDEX_KEY } from '../project/desktop-storage';
import * as projects from '../project/projects';
import { createWorld, resetLibraryForTests, updateWorld } from './world-library';
import * as episodes from './world-projects';
import WorldsPage from './WorldsPage';

const episode = (id: string, updatedAt = 1): episodes.WorldProject => ({
  id,
  title: id,
  updatedAt,
  cards: [],
  cast: [{ assetId: id, lookId: id + '-look' }],
});
const button = (name: RegExp) => screen.getByRole<HTMLButtonElement>('button', { name });
const next = () => button(/新的一集/);
const plan = () => button(/整部导入/);
const choose = (world: string) => fireEvent.click(button(new RegExp(world)));

function pending() {
  let resolve!: (data: episodes.WorldProject[]) => void;
  const promise = new Promise<episodes.WorldProject[]>(done => {
    resolve = done;
  });
  return { promise, finish: (...data: episodes.WorldProject[]) => act(async () => resolve(data)) };
}

async function worlds() {
  const a = await createWorld('雨港');
  const b = await createWorld('山城');
  const create = vi.spyOn(projects, 'createProject');
  const read = vi.spyOn(episodes, 'worldProjects');
  const open = vi.fn();
  return { a, b, read, open, create };
}

beforeEach(() => {
  localStorage.clear();
  resetLibraryForTests();
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('waits for the chosen world before opening, numbering or carrying over a cast', async () => {
  const { a, b, read, open, create } = await worlds();
  const first = pending();
  const second = pending();
  read.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  render(<WorldsPage onOpenProject={open} />);
  expect(read).toHaveBeenCalledWith(a.id);
  expect(next().disabled).toBe(true);
  expect(plan().disabled).toBe(true);
  await first.finish(episode('雨港序章'));
  expect(next().disabled).toBe(false);
  choose('山城');
  expect(read).toHaveBeenLastCalledWith(b.id);
  expect(screen.queryByText('雨港序章')).toBeNull();
  fireEvent.click(next());
  fireEvent.click(plan());
  expect(create).not.toHaveBeenCalled();
  expect(screen.queryByRole('dialog')).toBeNull();
  const latest = episode('山城新作', 10);
  await second.finish(latest, episode('山城旧作'));
  fireEvent.click(button(/^山城旧作$/));
  expect(open).toHaveBeenCalledWith('山城旧作');
  fireEvent.click(next());
  expect(create).toHaveBeenCalledWith('山城 · 第 3 集', { id: b.id, cast: latest.cast });
  expect(open).toHaveBeenLastCalledWith(create.mock.results[0].value.id);
});

it('discards an earlier visit even after returning to the same world', async () => {
  const { a, read, open } = await worlds();
  const old = pending();
  const other = pending();
  const current = pending();
  read
    .mockReturnValueOnce(old.promise)
    .mockReturnValueOnce(other.promise)
    .mockReturnValueOnce(current.promise);
  render(<WorldsPage onOpenProject={open} />);
  choose('山城');
  choose('雨港');
  const latest = episode('本次剧集');
  await current.finish(latest);
  await old.finish(episode('过期剧集'));
  await other.finish(episode('不属于这里的剧集'));
  expect(screen.getByText('本次剧集')).toBeTruthy();
  expect(screen.queryByText('过期剧集')).toBeNull();
  expect(screen.queryByText('不属于这里的剧集')).toBeNull();
  fireEvent.click(plan());
  const source = screen.getByLabelText('整部小说或剧本');
  fireEvent.change(source, { target: { value: '潮水退去。' } });
  await act(async () => {
    await updateWorld(a.id, { setting: '黄昏' });
  });
  expect((screen.getByLabelText('整部小说或剧本') as HTMLTextAreaElement).value).toBe('潮水退去。');
  fireEvent.click(button(/按长度自动分/));
  await act(async () => {
    fireEvent.click(button(/建好这 1 集/));
  });
  const [saved] = projects.listProjects();
  expect(open).toHaveBeenCalledExactlyOnceWith(saved.id);
  expect(await projects.prepareProject(saved.id)).toMatchObject({
    title: '雨港 · 第 2 集',
    world: { id: a.id, cast: latest.cast },
    notes: [{ kind: 'script', text: '潮水退去。' }],
  });
});

it('distinguishes failure from an empty world and lets the user retry the selection', async () => {
  const { a, read, open, create } = await worlds();
  read.mockRejectedValueOnce(new Error('private path')).mockResolvedValueOnce([]);
  render(<WorldsPage onOpenProject={open} />);
  const notice = await screen.findByRole('alert');
  expect(notice.textContent).toContain('重试');
  expect(notice.textContent).not.toContain('private path');
  expect(next().disabled).toBe(true);
  expect(plan().disabled).toBe(true);
  await act(async () => {
    choose('雨港');
  });
  expect(screen.queryByRole('alert')).toBeNull();
  fireEvent.click(next());
  expect(create).toHaveBeenCalledWith('雨港 · 第 1 集', { id: a.id, cast: [] });
});

it('does not treat a wholly unreadable project list as a world with no episodes', async () => {
  const project = projects.createProject('旧剧集', { id: 'world', cast: [] });
  localStorage.setItem(projects.projectDataKeys(project.id).project, '{damaged');
  await expect(episodes.worldProjects('world')).rejects.toThrow();
});

it('reads restored project bytes on retry after a damaged desktop episode', async () => {
  const index = JSON.stringify({ version: 1, projects: [{ id: 'one', title: '第一集' }] });
  let canvas = '{damaged';
  const file = projects.projectDataKeys('one').project;
  const read = async (key: string) => {
    const raw = key === PROJECTS_INDEX_KEY ? index : key === file ? canvas : null;
    return raw && new TextEncoder().encode(raw).buffer;
  };
  vi.stubGlobal('frameoutDesktop', { storage: { read, write: vi.fn() } });
  await loadDesktopStorage();
  await expect(episodes.worldProjects('world')).rejects.toThrow();
  canvas = JSON.stringify({ world: { id: 'world', cast: [] } });
  await expect(episodes.worldProjects('world')).resolves.toMatchObject([{ id: 'one' }]);
});

it('keeps a blank project with no saved canvas distinct from a failed read', async () => {
  const project = projects.createProject('空白项目');
  localStorage.removeItem(projects.projectDataKeys(project.id).project);
  await expect(episodes.worldProjects('world')).resolves.toEqual([]);
});

it('keeps readable episodes available if one other project is damaged', async () => {
  const bad = projects.createProject('损坏的项目');
  const good = projects.createProject('可读剧集', { id: 'world', cast: [] });
  localStorage.setItem(projects.projectDataKeys(bad.id).project, '{damaged');
  await expect(episodes.worldProjects('world')).resolves.toMatchObject([{ id: good.id }]);
});

it('checks every episode before creating the first and lets the user revise the whole source', async () => {
  const { read, open } = await worlds();
  const pendingRead = pending();
  read.mockReturnValueOnce(pendingRead.promise);
  render(<WorldsPage onOpenProject={open} />);
  await pendingRead.finish();
  fireEvent.click(plan());
  const source = '序章\n' + '字'.repeat(320001);
  fireEvent.change(screen.getByLabelText('整部小说或剧本'), { target: { value: source } });
  fireEvent.click(button(/按长度自动分/));
  fireEvent.click(button(/建好这 2 集/));
  expect(projects.listProjects()).toHaveLength(0);
  expect(open).not.toHaveBeenCalled();
  expect(screen.getByRole('alert').textContent).toMatch(/第 2 集.*40/);
  fireEvent.click(button(/重新分/));
  const input = screen.getByLabelText<HTMLTextAreaElement>('整部小说或剧本');
  expect(input.value).toBe(source);
  expect(screen.queryByRole('alert')).toBeNull();
  fireEvent.change(input, { target: { value: '序章' } });
  fireEvent.click(button(/按长度自动分/));
  await act(async () => {
    fireEvent.click(button(/建好这 1 集/));
  });
  expect(projects.listProjects()).toHaveLength(1);
  expect(open).toHaveBeenCalledOnce();
});
