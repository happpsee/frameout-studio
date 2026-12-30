import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  PROJECTS_INDEX_KEY as index,
  PROJECT_STORAGE_KEY,
} from '../../core/project/desktop-storage';
import * as media from '../../core/project/media-store';
import {
  listProjects,
  prepareProject,
  renameProject,
  deleteProject,
} from '../../core/project/projects';
import { useLocaleWithoutPage } from '../../i18n';
import Lobby from './Lobby';

const day = 86400000;
const kept = { id: 'a', title: '海边' };
const past = { id: 'b', title: '潮汐', deletedAt: Date.now() - 31 * day };
const recent = { id: 'c', title: '夜雨', deletedAt: Date.now() - day };
const canvas = JSON.stringify({
  version: 1,
  title: '海边',
  sequence: [],
  cards: [{ id: 'pic', x: 0, y: 0, kind: 'image', mediaId: 'media-shared', name: '画面' }],
});
const versions = JSON.stringify([
  { id: 'v1', name: '第一版', createdAt: 1, state: JSON.parse(canvas) },
]);
const button = (name: string) => screen.getByRole('button', { name });
function library(...rows: { id: string; title: string; deletedAt?: number }[]) {
  localStorage.setItem(index, JSON.stringify({ version: 1, projects: rows }));
  for (const row of rows) {
    localStorage.setItem('frameout-project-' + row.id, canvas);
    localStorage.setItem('frameout-checkpoints-' + row.id, versions);
  }
}
function open() {
  const write = Storage.prototype.setItem;
  let blocked = true;
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
    this: Storage,
    key: string,
    value: string,
  ) {
    if (blocked && key === index) throw new DOMException('internal detail', 'QuotaExceededError');
    write.call(this, key, value);
  });
  const original = { ...localStorage };
  render(<Lobby onOpenProject={vi.fn()} onShowIntro={vi.fn()} />);
  return {
    original,
    allow: () => {
      blocked = false;
    },
  };
}

beforeEach(() => {
  localStorage.clear();
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('no network')));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  useLocaleWithoutPage('zh-CN');
  localStorage.clear();
});

it.each(['重命名', '删除'])(
  'keeps the %s dialog open on a rejected list write, then retries the same edit',
  async action => {
    library(kept);
    const user = userEvent.setup();
    const { original, allow } = open();
    await user.click(button('「海边」更多操作'));
    await user.click(screen.getByRole('menuitem', { name: action }));
    const dialog = screen.getByRole('dialog');
    const rename = action === '重命名';
    if (rename) fireEvent.change(screen.getByLabelText('项目名称'), { target: { value: '海风' } });
    const save = within(dialog).getByRole('button', { name: rename ? '保存' : '删除' });
    await user.click(save);
    expect({ ...localStorage }).toEqual(original);
    expect(screen.queryByRole('dialog')).toBe(dialog);
    expect(within(dialog).getByRole('alert').textContent).toMatch(/项目列表.*存储.*重试/);
    if (rename) expect(screen.getByLabelText('项目名称')).toHaveProperty('value', '海风');
    expect(document.body.textContent).not.toContain('internal detail');
    allow();
    await user.click(save);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(button(rename ? '海风' : '已删除项目（1 个）')).toBeTruthy();
    expect(localStorage.getItem('frameout-project-a')).toBe(canvas);
    expect(localStorage.getItem('frameout-checkpoints-a')).toBe(versions);
  },
);

it('keeps a failed restoration actionable in English and preserves original versions', async () => {
  useLocaleWithoutPage('en');
  library(kept, recent);
  const { original, allow } = open();
  fireEvent.click(button('Deleted projects (1)'));
  fireEvent.click(button('Restore “夜雨”'));
  expect({ ...localStorage }).toEqual(original);
  expect(within(button('Restore “夜雨”').closest('li')!).getByRole('alert').textContent).toMatch(
    /project list.*storage.*try again/i,
  );
  allow();
  fireEvent.click(button('Restore “夜雨”'));
  expect(screen.queryByRole('alert')).toBeNull();
  expect(button('夜雨')).toBeTruthy();
  expect((await prepareProject('c')).checkpoints?.[0].name).toBe('第一版');
});

it('preserves all files on failed automatic cleanup and retries only the still-expired rows', async () => {
  const discard = vi.spyOn(media, 'discardImportedMedia');
  library(kept, past, recent, { ...past, id: 'd', title: '旧片' });
  const { original, allow } = open();
  expect({ ...localStorage }).toEqual(original);
  expect(screen.getByRole('alert').textContent).toMatch(/清理.*存储/);
  fireEvent.click(button('已删除项目（3 个）'));
  expect(screen.getAllByText(/待清理/)).toHaveLength(2);
  allow();
  fireEvent.click(button('恢复「潮汐」'));
  fireEvent.click(button('关闭'));
  fireEvent.click(button('重试清理'));
  expect(screen.queryByRole('alert')).toBeNull();
  expect(localStorage.getItem('frameout-project-d')).toBeNull();
  expect(localStorage.getItem('frameout-checkpoints-d')).toBeNull();
  for (const id of ['a', 'b', 'c']) {
    expect((await prepareProject(id)).cards[0].mediaId).toBe('media-shared');
    expect(localStorage.getItem('frameout-checkpoints-' + id)).toBe(versions);
  }
  expect(discard).not.toHaveBeenCalled();
  expect(listProjects().map(p => p.id)).toEqual(['a', 'b']);
});

it('drops the cleanup notice if the last expired project has been restored', () => {
  library(kept, past);
  const { allow } = open();
  expect(button('重试清理')).toBeTruthy();
  allow();
  fireEvent.click(button('已删除项目（1 个）'));
  fireEvent.click(button('恢复「潮汐」'));
  fireEvent.click(button('关闭'));
  expect(screen.queryByRole('alert')).toBeNull();
  expect(localStorage.getItem('frameout-project-b')).toBe(canvas);
});

it('retains a migrated workspace in memory without applying a failed rename or deletion', () => {
  localStorage.setItem(PROJECT_STORAGE_KEY, canvas);
  const { allow } = open();
  const [original] = listProjects();
  expect(original.title).toBe('海边');
  cleanup();
  expect(() => renameProject(original.id, '新名')).toThrow();
  expect(() => deleteProject(original.id)).toThrow();
  expect(listProjects()).toEqual([original]);
  expect(localStorage.getItem(index)).toBeNull();
  allow();
  renameProject(original.id, '新名');
  expect(listProjects()[0].title).toBe('新名');
  expect(localStorage.getItem(PROJECT_STORAGE_KEY)).toBe(canvas);
});
