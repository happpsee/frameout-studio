import { act, cleanup, renderHook } from '@testing-library/react';
import { RELATED_REVISION, STORAGE_REVISION } from '@frameout/shared';
import { afterEach, expect, it, vi } from 'vitest';
import { setServerStorage } from '../../platform';
import {
  flushDesktopStorage,
  hasFailedProjectWrites,
  loadDesktopStorage,
  PROJECTS_INDEX_KEY,
  ProjectConflict,
  readStoredValue,
  writeStoredValue,
} from './desktop-storage';
import { initialState } from './project';
import { prepareProject } from './projects';
import { connectServerStorage } from './server-storage';
import { useWorkspace } from './useWorkspace';

const id = 'draft';
const canvas = 'frameout-project-' + id;
const versions = 'frameout-checkpoints-' + id;

afterEach(async () => {
  cleanup();
  await flushDesktopStorage();
  setServerStorage(undefined);
  localStorage.clear();
  vi.unstubAllGlobals();
});

async function server() {
  const project = initialState();
  const files = new Map([
    [canvas, { rev: 'main', text: JSON.stringify(project) }],
    [versions, { rev: 'history', text: '[]' }],
  ]);
  const reads: string[] = [];
  const writes: string[] = [];
  const read = vi.fn(
    async (text: string, rev: string, _signal?: AbortSignal | null) =>
      new Response(text, { headers: { [STORAGE_REVISION]: rev } }),
  );
  const acknowledge = vi.fn(
    async (_key: string, rev: string) =>
      new Response(null, { status: 204, headers: { [STORAGE_REVISION]: rev } }),
  );
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (url === '/api/storage') return Response.json({ enabled: true });
    const key = url.split('/').at(-1)!;
    if (key === PROJECTS_INDEX_KEY)
      return Response.json({ version: 1, projects: [{ id, title: project.title }] });
    const current = files.get(key);
    if (!current) return new Response(null, { status: 404 });
    if (init.method !== 'PUT') {
      reads.push(key);
      return read(current.text, current.rev, init.signal);
    }
    const headers = new Headers(init.headers);
    const other = files.get(key === canvas ? versions : canvas)!;
    writes.push(key);
    if (
      headers.get(STORAGE_REVISION) !== current.rev ||
      headers.get(RELATED_REVISION) !== other.rev
    )
      return new Response(null, { status: 409 });
    current.text = new TextDecoder().decode(init.body as ArrayBuffer);
    current.rev = 'saved-' + writes.length;
    return acknowledge(key, current.rev);
  });
  localStorage.setItem('frameout-account-session', 'test');
  await connectServerStorage();
  await loadDesktopStorage();
  await prepareProject(id);
  reads.length = 0;
  return { files, reads, writes, read, acknowledge };
}

it.each([
  [canvas, 'network'],
  [versions, 'gateway'],
  [canvas, 'no revision'],
] as const)(
  'confirms the saved %s after a lost reply (%s) and accepts the next edit',
  async (key, reason) => {
    const { files, reads, writes, acknowledge } = await server();
    acknowledge.mockImplementation(async (file, rev) => {
      if (file === key && writes.length <= 2) {
        if (reason === 'network') throw new Error('connection reset after commit');
        return new Response(null, { status: reason === 'gateway' ? 502 : 204 });
      }
      return new Response(null, { status: 204, headers: { [STORAGE_REVISION]: rev } });
    });
    const editor = renderHook(() => useWorkspace(id));
    act(() => {
      editor.result.current.update(draft => {
        draft.notes = [{ id: 's', kind: 'script', title: '一', text: '第一稿', x: 0, y: 0 }];
      });
      editor.result.current.createCheckpoint('保留初稿');
    });
    await act(async () => editor.result.current.flush());
    expect(editor.result.current.saveStatus).toBe('已保存到服务器');
    expect(hasFailedProjectWrites()).toBe(false);
    expect(reads).toEqual([key]);
    act(() =>
      editor.result.current.update(draft => {
        draft.notes![0].text = '第二稿';
      }),
    );
    await act(async () => editor.result.current.flush());
    expect(editor.result.current.saveConflict).toBe(false);
    expect(writes).toEqual([versions, canvas, canvas]);
    expect(JSON.parse(files.get(canvas)!.text).notes[0].text).toBe('第二稿');
    expect(JSON.parse(files.get(versions)!.text)[0].state.notes[0].text).toBe('第一稿');
  },
);

it('keeps a newer queued draft while confirming an earlier save', async () => {
  const { files, reads, writes, acknowledge } = await server();
  acknowledge.mockRejectedValueOnce(new Error('offline'));
  const first = writeStoredValue(canvas, 'draft A');
  const second = writeStoredValue(canvas, 'draft B');
  await Promise.all([first, second]);
  expect(reads).toEqual([canvas]);
  expect(writes).toEqual([canvas, canvas]);
  expect(readStoredValue(canvas)).toBe('draft B');
  expect(files.get(canvas)?.text).toBe('draft B');
});

it.each([
  'different bytes',
  'old revision',
  'no revision',
  'partial',
  'absent',
  'offline',
  'timeout',
])('never accepts an uncertain read (%s) as a save', async reason => {
  const { files, reads, writes, read, acknowledge } = await server();
  acknowledge.mockRejectedValueOnce(new Error('offline'));
  read.mockImplementationOnce(async (text, rev) => {
    if (reason === 'offline') throw new Error('still offline');
    if (reason === 'timeout') throw new DOMException('timeout', 'TimeoutError');
    if (reason === 'absent') return new Response(null, { status: 404 });
    if (reason === 'different bytes') {
      text = 'other';
      files.get(canvas)!.text = text;
    }
    if (reason === 'old revision') rev = 'main';
    return new Response(text, {
      status: reason === 'partial' ? 206 : 200,
      headers: reason === 'no revision' ? {} : { [STORAGE_REVISION]: rev },
    });
  });
  await expect(writeStoredValue(canvas, 'draft')).rejects.toThrow('offline');
  expect(reads).toEqual([canvas]);
  expect(read.mock.calls.at(-1)?.[2]).toBeInstanceOf(AbortSignal);
  expect(hasFailedProjectWrites()).toBe(true);
  expect(readStoredValue(canvas)).toBe('draft');
  await expect(writeStoredValue(canvas, 'next edit')).rejects.toBeInstanceOf(ProjectConflict);
  expect(files.get(canvas)?.text).toBe(reason === 'different bytes' ? 'other' : 'draft');
  expect(writes).toEqual([canvas, canvas]);
});

it('never takes the other file’s revision from a concurrent editor', async () => {
  const { files, reads, writes, acknowledge } = await server();
  acknowledge.mockImplementationOnce(async () => {
    files.set(versions, { rev: 'elsewhere', text: 'other history' });
    throw new Error('offline');
  });
  await writeStoredValue(canvas, 'draft');
  await expect(writeStoredValue(versions, 'new history')).rejects.toBeInstanceOf(ProjectConflict);
  await expect(writeStoredValue(canvas, 'later edit')).rejects.toBeInstanceOf(ProjectConflict);
  expect(reads).toEqual([canvas]);
  expect(writes).toEqual([canvas, versions]);
  expect(files.get(versions)?.text).toBe('other history');
});

it('keeps real version conflicts definitive without an extra read or write', async () => {
  const { files, reads, writes } = await server();
  files.set(canvas, { rev: 'elsewhere', text: 'other work' });
  await expect(writeStoredValue(canvas, 'other work')).rejects.toBeInstanceOf(ProjectConflict);
  await expect(writeStoredValue(versions, '[]')).rejects.toBeInstanceOf(ProjectConflict);
  expect(reads).toEqual([]);
  expect(writes).toEqual([canvas]);
});

it('never converts a definite rejection into success even if the bytes match', async () => {
  const { reads, writes, acknowledge } = await server();
  acknowledge.mockResolvedValueOnce(new Response(null, { status: 403 }));
  await expect(writeStoredValue(canvas, 'draft')).rejects.toThrow('storage 403');
  expect(reads).toEqual([]);
  expect(writes).toEqual([canvas]);
});

it('only confirms edits, never a deletion', async () => {
  const { reads, writes, acknowledge } = await server();
  acknowledge.mockRejectedValueOnce(new Error('offline'));
  await expect(writeStoredValue(canvas, '')).rejects.toThrow('offline');
  expect(reads).toEqual([]);
  expect(writes).toEqual([canvas]);
});
