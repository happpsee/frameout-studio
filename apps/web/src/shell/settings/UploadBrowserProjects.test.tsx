import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { setServerStorage } from '../../platform';
import { listProjects, subscribeProjects } from '../../core/project/projects';
import {
  PROJECTS_INDEX_KEY as index,
  loadDesktopStorage,
} from '../../core/project/desktop-storage';
import UploadBrowserProjects from './UploadBrowserProjects';

const bytes = (text: string) => new TextEncoder().encode(text).buffer;
const file = (id: string) => 'frameout-project-' + id;
const canvas = '{"version":1,"cards":[],"sequence":[]}';
const row = { id: 'a', title: '海边' };
const drafts = [row, { id: 'b', title: '第二稿' }, { id: 'c', title: '私人笔记' }];
const list = (projects: object[]) => JSON.stringify({ version: 1, projects });
async function setup(versionedIndex = true) {
  localStorage.setItem(
    index,
    list([...drafts, { id: 'd', title: '废稿', deletedAt: 1 }, { id: 'e', title: '已上传' }]),
  );
  for (const draft of drafts) localStorage.setItem(file(draft.id), canvas);
  const files = new Map<string, ArrayBuffer>([
    [index, bytes(list([{ id: 'e', title: '已上传' }]))],
  ]);
  const write = vi.fn(async (key: string, data: ArrayBuffer) => {
    files.set(key, data);
  });
  setServerStorage({ versionedIndex, read: async key => files.get(key) ?? null, write });
  await loadDesktopStorage();
  window.history.replaceState(null, '', '#/studio/active');
  render(<UploadBrowserProjects />);
  fireEvent.click(screen.getByText(/浏览器项目/));
  return { files, write };
}
afterEach(() => {
  cleanup();
  setServerStorage(undefined);
  localStorage.clear();
});
const button = (name: RegExp) => screen.getByRole('button', { name });
const choose = (title: string) => fireEvent.click(screen.getByRole('checkbox', { name: title }));

it.each([true, false])(
  'uploads only the selection, updates the lobby in place and retains the active route (%s)',
  async versioned => {
    const { write } = await setup(versioned);
    expect(screen.queryByText('废稿')).toBeNull();
    expect(screen.queryByText('已上传')).toBeNull();
    expect(button(/上传所选/)).toHaveProperty('disabled', true);
    const changed = vi.fn();
    const stop = subscribeProjects(changed);
    try {
      choose('海边');
      fireEvent.click(button(/上传所选/));
      await screen.findByText(/已上传 1 个项目/);
      expect(write.mock.calls.map(([key]) => key)).toEqual([file('a'), index]);
      expect(changed).toHaveBeenCalledOnce();
      expect(listProjects().map(p => p.id)).toContain('a');
      expect(location.hash).toBe('#/studio/active');
      expect(screen.queryByText('海边')).toBeNull();
      expect(screen.getByText('私人笔记')).toBeTruthy();
      expect(localStorage.getItem(file('a'))).toBe(canvas);
    } finally {
      stop();
    }
  },
);

it('keeps completed uploads, allows deselecting a damaged project and retries only what is still selected', async () => {
  const { write } = await setup();
  localStorage.removeItem(file('b'));
  fireEvent.click(button(/^全选$/));
  fireEvent.click(button(/上传所选/));
  expect((await screen.findByRole('alert')).textContent).toContain('第二稿');
  expect(screen.getByRole('status').textContent).toContain('已上传 1 个项目');
  expect(screen.queryByText('海边')).toBeNull();
  choose('第二稿');
  fireEvent.click(button(/上传所选/));
  await waitFor(() => expect(screen.queryByText('私人笔记')).toBeNull());
  expect(screen.queryByRole('alert')).toBeNull();
  expect(write.mock.calls.map(([key]) => key)).toEqual([file('a'), index, file('c'), index]);
});

it('stops between projects and never discards an upload in progress', async () => {
  const { write, files } = await setup();
  let resume!: () => void;
  write.mockImplementationOnce(async (key, data) => {
    await new Promise<void>(done => {
      resume = done;
    });
    files.set(key, data);
  });
  fireEvent.click(button(/^全选$/));
  fireEvent.click(button(/上传所选/));
  await waitFor(() => expect(write).toHaveBeenCalledOnce());
  fireEvent.click(button(/完成当前项目后停止/));
  await act(async () => resume());
  expect((await screen.findByRole('status')).textContent).toContain('已停止');
  expect(write.mock.calls.map(([key]) => key)).toEqual([file('a'), index]);
  expect(button(/上传所选/).textContent).toContain('2');
});

it('excludes a project added on another device since the selection opened', async () => {
  const { files, write } = await setup();
  choose('海边');
  files.set(index, bytes(list([row])));
  fireEvent.click(button(/上传所选/));
  await screen.findByText(/已跳过 1 个项目/);
  expect(write).not.toHaveBeenCalled();
  expect(screen.queryByText('海边')).toBeNull();
});
