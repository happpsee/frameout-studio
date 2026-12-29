import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setServerStorage } from '../../platform';
import {
  PROJECTS_INDEX_KEY as key,
  PROJECT_STORAGE_KEY,
  loadDesktopStorage,
  flushDesktopStorage,
  writeStoredValue,
} from './desktop-storage';
import {
  createProject,
  listProjects,
  markProjectOpened,
  renameProject,
  purgeDeletedProjects,
  saveImportedProject,
} from './projects';
import { initialState } from './project';
import { browserProjectsToUpload, uploadBrowserProjects } from './upload-local';

const encoded = (raw: string) => new TextEncoder().encode(raw).buffer;
const legacy = JSON.stringify({ ...initialState(), title: '曾经的工作区' });
const valid = JSON.stringify({ version: 1, projects: [{ id: 'a', title: '新作' }] });
const earlier = 'frameout-projects-v1-damaged';
const unsafe = [
  '',
  ' ',
  '{incomplete',
  'null',
  '[]',
  '{}',
  '{"version":1,"projects":{}}',
  '{"version":2,"projects":[]}',
  '{"version":2,"projects":[{"id":"a","deletedAt":1}]}',
  '{"version":1,"projects":[{"id":"a"},{}]}',
  '{"version":1,"projects":[{"id":"a"},{"id":"a"}]}',
  '{"version":1,"projects":[{"id":"a","deletedAt":"old"}]}',
];

beforeEach(() => localStorage.clear());
afterEach(async () => {
  await flushDesktopStorage().catch(() => {});
  localStorage.clear();
  setServerStorage(undefined);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it.each(unsafe)('leaves unsafe indexes, backups and all project keys untouched (%s)', async raw => {
  localStorage.setItem(key, raw);
  localStorage.setItem(earlier, 'first backup');
  localStorage.setItem(PROJECT_STORAGE_KEY, legacy);
  localStorage.setItem('frameout-project-a', legacy);
  localStorage.setItem('frameout-checkpoints-a', '[]');
  const initial = { ...localStorage };
  expect(() => createProject('误建')).toThrow(/项目列表/);
  expect(() => renameProject('a', '更名')).toThrow(/项目列表/);
  expect(() => markProjectOpened('a')).toThrow(/项目列表/);
  expect(() => purgeDeletedProjects()).toThrow(/项目列表/);
  await expect(saveImportedProject(initialState())).rejects.toThrow(/项目列表/);
  expect({ ...localStorage }).toEqual(initial);
});

it('does not migrate an existing zero-length index when listing projects', () => {
  localStorage.setItem(PROJECT_STORAGE_KEY, legacy);
  localStorage.setItem(key, '');
  const before = { ...localStorage };
  expect(() => listProjects()).toThrow(/项目列表/);
  expect({ ...localStorage }).toEqual(before);
});

it('preserves sparse v1 projects, legacy locations and unknown extensions on edit', () => {
  const old = {
    version: 1,
    future: 'keep',
    projects: [{ id: 'a', storage: 'legacy', extra: [1], team: { id: 'abc', extra: { p: 1 } } }],
  };
  localStorage.setItem(key, JSON.stringify(old));
  expect(listProjects()).toMatchObject([{ id: 'a', title: '未命名项目', shotCount: 0 }]);
  renameProject('a', '改名');
  expect(JSON.parse(localStorage.getItem(key)!)).toMatchObject(old);
});

it.each(['desktop', 'server'])(
  'does not replace an empty %s file with migrated data',
  async mode => {
    const write = vi.fn(async () => {});
    const storage = {
      read: async (k: string) =>
        k === key ? encoded('') : k === PROJECT_STORAGE_KEY ? encoded(legacy) : null,
      write,
    };
    if (mode === 'desktop') vi.stubGlobal('frameoutDesktop', { storage });
    else setServerStorage(storage);
    await loadDesktopStorage();
    expect(() => listProjects()).toThrow(/项目列表/);
    await flushDesktopStorage();
    expect(write).not.toHaveBeenCalled();
  },
);

it.each(['{broken', '', '{"version":2,"projects":[]}', Uint8Array.of(255).buffer])(
  'blocks browser copies when a fresh read from an older host is damaged (%s)',
  async broken => {
    localStorage.setItem(key, valid);
    localStorage.setItem('frameout-project-a', legacy);
    const write = vi.fn(async () => {});
    let bytes = encoded('{"version":1,"projects":[]}');
    setServerStorage({ read: async k => (k === key ? bytes : null), write });
    await loadDesktopStorage();
    bytes = typeof broken === 'string' ? encoded(broken) : broken;
    await expect(uploadBrowserProjects()).rejects.toThrow();
    expect(write).not.toHaveBeenCalled();
  },
);

it('stops an old write if another tab has since replaced the index with a damaged value', () => {
  localStorage.setItem(key, valid);
  expect(listProjects()).toHaveLength(1);
  localStorage.setItem(key, '{damaged');
  expect(() => writeStoredValue(key, valid)).toThrow(/项目列表/);
  expect(localStorage.getItem(key)).toBe('{damaged');
});

it('does not upload a damaged browser source into a healthy server library', async () => {
  const write = vi.fn(async () => {});
  setServerStorage({ read: async k => (k === key ? encoded(valid) : null), write });
  await loadDesktopStorage();
  localStorage.setItem(key, '{"version":1,"projects":[{"id":"a"},null]}');
  expect(browserProjectsToUpload()).toBeNull();
  await expect(uploadBrowserProjects()).rejects.toThrow(/项目列表/);
  expect(write).not.toHaveBeenCalled();
});

it('rejects malformed data before replacing an otherwise healthy list', () => {
  localStorage.setItem(key, valid);
  expect(() =>
    writeStoredValue(key, '{"version":1,"projects":[{"id":"a","coverMediaId":123}]}'),
  ).toThrow(/项目列表/);
  expect(localStorage.getItem(key)).toBe(valid);
});

it.each([
  { kind: 'image', mediaId: 123 },
  { kind: 'poster', mediaId: 'old' },
])('keeps unsupported legacy cover data out of the migrated index (%o)', fields => {
  const old = JSON.stringify({
    ...initialState(),
    title: '老电影',
    cards: [{ id: 'x', x: 0, y: 0, ...fields }],
  });
  localStorage.setItem(PROJECT_STORAGE_KEY, old);
  const entries = listProjects();
  expect(entries).toHaveLength(1);
  expect(entries[0].title).toBe('老电影');
  expect(entries[0].coverMediaId).toBeUndefined();
  expect(entries[0].coverKind).toBeUndefined();
  expect(localStorage.getItem(PROJECT_STORAGE_KEY)).toBe(old);
  renameProject(entries[0].id, '新片名');
  expect(listProjects()[0].title).toBe('新片名');
});
