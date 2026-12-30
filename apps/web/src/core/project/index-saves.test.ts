import { afterEach, expect, it, vi } from 'vitest';
import { setServerStorage } from '../../platform';
import {
  loadDesktopStorage,
  readStoredValue,
  writeStoredValue,
  PROJECTS_INDEX_KEY,
  flushDesktopStorage,
} from './desktop-storage';
import { connectServerStorage } from './server-storage';
import { purgeDeletedProjects } from './projects';

const item = { id: 'p', title: '原项目', createdAt: 1, updatedAt: 1 };
const remote = { id: 'q', title: '另一台设备', createdAt: 2, updatedAt: 2 };
const json = (...projects: object[]) => JSON.stringify({ version: 1, projects });
const save = (...projects: object[]) => writeStoredValue(PROJECTS_INDEX_KEY, json(...projects));
const guarded = () => {
  const event = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
};
async function connect(start = json(item)) {
  let raw = start;
  let version = 1;
  const changes: string[] = [];
  const remove: string[] = [];
  const purges: { url: string; revision: string | null }[] = [];
  let cleanupStatus = 204;
  let fail = false;
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/storage') return Response.json({ enabled: true });
    if (url.endsWith('/purge') && init?.method === 'POST') {
      purges.push({ url, revision: new Headers(init.headers).get('x-frameout-revision') });
      return new Response(null, { status: cleanupStatus });
    }
    const key = url.split('/').at(-1)!;
    if (key !== PROJECTS_INDEX_KEY) {
      if (init?.method === 'PUT') remove.push(key);
      return new Response(null, { status: 404 });
    }
    if (fail) return new Response(null, { status: 503 });
    if (init?.method === 'PUT') {
      const tag = new Headers(init.headers).get('x-frameout-revision');
      changes.push(String(tag));
      if (tag && tag !== String(version)) return new Response(null, { status: 409 });
      raw = new TextDecoder().decode(init.body as ArrayBuffer);
      version++;
      return new Response(null, {
        status: 204,
        headers: { 'x-frameout-revision': String(version) },
      });
    }
    return new Response(raw, { headers: { 'x-frameout-revision': String(version) } });
  });
  vi.stubGlobal('fetch', fetch);
  localStorage.setItem('frameout-account-session', 'fixture');
  await connectServerStorage();
  await loadDesktopStorage();
  return {
    changes,
    remove,
    purges,
    cleanupStatus: (status: number) => {
      cleanupStatus = status;
    },
    read: () => JSON.parse(raw).projects as object[],
    change: (next: string) => {
      version++;
      raw = next;
    },
    offline: (v: boolean) => {
      fail = v;
    },
  };
}

afterEach(async () => {
  await flushDesktopStorage().catch(() => {});
  setServerStorage(undefined);
  localStorage.clear();
  vi.unstubAllGlobals();
});

it('keeps the other window’s additions during this and subsequent writes', async () => {
  const s = await connect();
  s.change(json(item, remote));
  await save({ ...item, title: '改名' });
  await save({ ...item, title: '再次改名' });
  expect(s.read()).toEqual([{ ...item, title: '再次改名' }, remote]);
  expect(s.changes).toEqual(['1', '2', '3']);
  expect(guarded()).toBe(false);
});
it('preserves both titles on conflict without silently replacing the remote or endlessly retrying', async () => {
  const s = await connect();
  s.change(json({ ...item, title: '已确认' }));
  await expect(save({ ...item, title: '未确认' })).rejects.toThrow();
  expect(s.read()).toEqual([{ ...item, title: '已确认' }]);
  expect(readStoredValue(PROJECTS_INDEX_KEY)).toContain('未确认');
  expect(s.changes).toHaveLength(1);
  expect(guarded()).toBe(true);
});
it('does not purge the files of a project that has just been restored elsewhere', async () => {
  const s = await connect(json({ ...item, deletedAt: 123 }));
  s.change(json(item));
  purgeDeletedProjects();
  await flushDesktopStorage().catch(() => {});
  expect(s.remove).toEqual([]);
  expect(s.read()).toEqual([item]);
  expect(s.purges).toEqual([]);
});
it('does not remove files after an index failure and keeps the close guard until a successful retry', async () => {
  const s = await connect(json({ ...item, deletedAt: 123 }));
  s.offline(true);
  purgeDeletedProjects();
  await flushDesktopStorage().catch(() => {});
  expect(s.remove).toEqual([]);
  expect(guarded()).toBe(true);
  expect(s.purges).toEqual([]);
  s.offline(false);
  await save();
  await flushDesktopStorage();
  expect(guarded()).toBe(false);
  expect(s.purges).toEqual([{ url: '/api/storage/frameout-project-p/purge', revision: '2' }]);
  expect(s.remove).toEqual([]);
});

it('retries a failed cleanup only on a confirmed list save, not as an unsaved edit', async () => {
  const s = await connect(json({ ...item, deletedAt: 123 }));
  s.cleanupStatus(503);
  purgeDeletedProjects();
  await flushDesktopStorage();
  await flushDesktopStorage();
  expect(guarded()).toBe(false);
  expect(s.purges.map(p => p.revision)).toEqual(['2']);
  s.cleanupStatus(204);
  await save(remote);
  await flushDesktopStorage();
  await save(remote);
  await flushDesktopStorage();
  expect(s.purges.map(p => p.revision)).toEqual(['2', '3']);
  expect(s.remove).toEqual([]);
});

it.each([404, 405, 409])(
  'never falls back to an empty PUT after a purge response of %i',
  async status => {
    const s = await connect(json({ ...item, deletedAt: 123 }));
    s.cleanupStatus(status);
    purgeDeletedProjects();
    await flushDesktopStorage();
    await save(remote);
    await flushDesktopStorage();
    expect(s.remove).toEqual([]);
    expect(s.purges).toHaveLength(1);
    expect(guarded()).toBe(false);
  },
);

it('drops an outstanding cleanup if its project reappears before retry', async () => {
  const s = await connect(json({ ...item, deletedAt: 123 }));
  s.offline(true);
  purgeDeletedProjects();
  await flushDesktopStorage().catch(() => {});
  s.offline(false);
  await save(item);
  await flushDesktopStorage();
  await save();
  await flushDesktopStorage();
  expect(s.remove).toEqual([]);
  expect(s.purges).toEqual([]);
});

it('does not treat an old row with implicit defaults as a competing edit on the second write', async () => {
  const s = await connect();
  const expanded = { ...item, cardCount: 0 };
  await save(expanded);
  await save({ ...expanded, cardCount: 1 });
  expect(s.read()).toEqual([{ ...item, cardCount: 1 }]);
});

it('confirms a lost list response by reading it back before undoing a completed import', async () => {
  const s = await connect();
  const { saveImportedProject } = await import('./projects');
  const { initialState } = await import('./project');
  const server = fetch;
  let lost = false;
  vi.stubGlobal('fetch', async (url: string, opts?: RequestInit) => {
    if (
      url.includes('/frameout-project-') &&
      opts?.method === 'PUT' &&
      (opts.body as ArrayBuffer).byteLength
    )
      return new Response(null, { status: 204 });
    const res = await server(url, opts);
    if (url.endsWith(PROJECTS_INDEX_KEY) && opts?.method === 'PUT' && !lost) {
      lost = true;
      throw new Error('response lost');
    }
    return res;
  });
  const entry = await saveImportedProject(initialState());
  expect(s.changes).toEqual(['1']);
  expect(s.remove).toEqual([]);
  expect(s.read()).toContainEqual(expect.objectContaining({ id: entry.id }));
});

it('keeps an uncertain import in memory until the list can be confirmed instead of deleting its files', async () => {
  const s = await connect();
  const { saveImportedProject } = await import('./projects');
  const { initialState } = await import('./project');
  const server = fetch;
  vi.stubGlobal('fetch', async (url: string, options?: RequestInit) => {
    if (
      url.includes('/frameout-project-') &&
      options?.method === 'PUT' &&
      (options.body as ArrayBuffer).byteLength
    )
      return new Response(null, { status: 204 });
    return server(url, options);
  });
  s.offline(true);
  await expect(saveImportedProject(initialState())).rejects.toThrow('尚未确认');
  const local = readStoredValue(PROJECTS_INDEX_KEY)!;
  expect(JSON.parse(local).projects).toHaveLength(2);
  expect(guarded()).toBe(true);
  expect(s.remove).toEqual([]);
  s.offline(false);
  await writeStoredValue(PROJECTS_INDEX_KEY, local);
  expect(guarded()).toBe(false);
  expect(s.read()).toHaveLength(2);
});

it('keeps the freshly fetched server list when copying from an old unversioned host', async () => {
  const { uploadBrowserProjects } = await import('./upload-local');
  const values = new Map<string, string>([[PROJECTS_INDEX_KEY, json(item)]]);
  vi.stubGlobal('fetch', async (url: string, options?: RequestInit) => {
    if (url === '/api/storage') return Response.json({ enabled: true });
    const key = url.split('/').at(-1)!;
    if (options?.method === 'PUT') {
      values.set(key, new TextDecoder().decode(options.body as ArrayBuffer));
      return new Response(null, { status: 204 });
    }
    return values.has(key) ? new Response(values.get(key)) : new Response(null, { status: 404 });
  });
  localStorage.setItem('frameout-account-session', 'fixture');
  localStorage.setItem(PROJECTS_INDEX_KEY, json({ ...item, id: 'r' }));
  localStorage.setItem('frameout-project-r', '{"version":1,"sequence":[],"cards":[]}');
  await connectServerStorage();
  await loadDesktopStorage();
  values.set(PROJECTS_INDEX_KEY, json(item, remote));
  expect(await uploadBrowserProjects()).toBe(1);
  expect(JSON.parse(values.get(PROJECTS_INDEX_KEY)!).projects).toEqual([
    item,
    remote,
    { ...item, id: 'r' },
  ]);
});

it('keeps extensions in the local baseline when navigating before moving a row to trash', async () => {
  const original = { ...item, future: { notes: 'initial' } };
  const s = await connect(json(original));
  await writeStoredValue(
    PROJECTS_INDEX_KEY,
    JSON.stringify({ version: 1, projects: [item], lastOpenedId: item.id }),
  );
  await save({ ...item, deletedAt: 123 });
  expect(s.read()).toEqual([{ ...original, deletedAt: 123 }]);
  expect(guarded()).toBe(false);
});

it('still blocks trash if a second window actually changed an extension', async () => {
  const s = await connect(json({ ...item, future: 1 }));
  await save(item);
  const changed = { ...item, future: 2 };
  s.change(json(changed));
  await expect(save({ ...item, deletedAt: 123 })).rejects.toThrow();
  expect(s.read()).toEqual([changed]);
  expect(guarded()).toBe(true);
});
