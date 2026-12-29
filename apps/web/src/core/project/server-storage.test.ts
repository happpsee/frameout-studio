import { afterEach, expect, it, vi } from 'vitest';
import { setServerStorage, storageBridge } from '../../platform';
import { loadDesktopStorage, readStoredValue, writeStoredValue } from './desktop-storage';
import { getMedia, putMedia } from './media-store';
import { prepareProject } from './projects';
import {
  connectServerStorage,
  rememberServerSession,
  serverSession,
  usesServerStorage,
} from './server-storage';

// jsdom's Blob has no arrayBuffer() or text(); browsers do.
const readBlob = (blob: Blob) =>
  new Promise<ArrayBuffer>(resolve => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.readAsArrayBuffer(blob);
  });
Blob.prototype.arrayBuffer ??= function (this: Blob) {
  return readBlob(this);
};

afterEach(() => {
  setServerStorage(undefined);
  localStorage.clear();
  vi.unstubAllGlobals();
});

it('signed in on a server that keeps work, projects and media are stored there', async () => {
  const stored = new Map<string, ArrayBuffer>();
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/storage') return Response.json({ enabled: true });
    expect((init?.headers as Record<string, string>).authorization).toBe('Bearer tok');
    const key = decodeURIComponent(url.slice('/api/storage/'.length));
    if (init?.method === 'PUT') {
      stored.set(key, init.body as ArrayBuffer);
      return new Response(null, { status: 204 });
    }
    const value = stored.get(key);
    return value ? new Response(value) : new Response(null, { status: 404 });
  });
  vi.stubGlobal('fetch', fetch);
  localStorage.setItem('frameout-account-session', 'tok');
  const bytes = (text: string) => new TextEncoder().encode(text).buffer as ArrayBuffer;
  const index = '{"version":1,"projects":[{"id":"p1","title":"码头","createdAt":1,"updatedAt":1}]}';
  stored.set('frameout-projects-v1', bytes(index));
  const project = '{"version":1,"title":"码头","cards":[],"sequence":[]}';
  stored.set('frameout-project-p1', bytes(project));

  await connectServerStorage();
  await loadDesktopStorage();
  expect(usesServerStorage()).toBe(true);
  expect(readStoredValue('frameout-projects-v1')).toBe(index);
  // A project is read from the server before it opens, not started empty (and saved over).
  await prepareProject('p1');
  expect(readStoredValue('frameout-project-p1')).toBe(project);
  await writeStoredValue('frameout-theme', 'dark');
  expect(new TextDecoder().decode(stored.get('frameout-theme'))).toBe('dark');
  // Nothing went to the browser's own storage.
  expect(localStorage.getItem('frameout-theme')).toBeNull();

  const id = await putMedia(new Blob(['png'], { type: 'image/png' }));
  expect(stored.has(id)).toBe(true);
  const back = await getMedia(id);
  expect(back?.type).toBe('image/png');
  expect(new TextDecoder().decode(await readBlob(back!))).toBe('png');
});

it.each(['read', 'write'] as const)(
  'an expired %s must not remove the login saved by another tab',
  async method => {
    let respond!: (response: Response) => void;
    const late = new Promise<Response>(done => {
      respond = done;
    });
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ enabled: true }))
      .mockReturnValueOnce(late);
    vi.stubGlobal('fetch', fetch);
    vi.stubGlobal('location', { reload: vi.fn() });
    localStorage.setItem('frameout-account-session', 'first');
    await connectServerStorage();
    const storage = storageBridge()!;
    const pending =
      method === 'read' ? storage.read('project') : storage.write('project', new ArrayBuffer(1));
    localStorage.setItem('frameout-account-session', 'second');
    // Account and storage must agree even if another tab logs in during the initial reads.
    expect(serverSession()).toBe('first');
    respond(new Response(null, { status: 401 }));
    await expect(pending).rejects.toThrow('storage 401');
    expect(localStorage.getItem('frameout-account-session')).toBe('second');
  },
);

it('signing out only clears the session used to open these projects', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ enabled: true })),
  );
  vi.stubGlobal('location', { reload: vi.fn() });
  localStorage.setItem('frameout-account-session', 'first');
  await connectServerStorage();
  localStorage.setItem('frameout-account-session', 'second');
  rememberServerSession(null);
  expect(localStorage.getItem('frameout-account-session')).toBe('second');
  await connectServerStorage();
  rememberServerSession(null);
  expect(localStorage.getItem('frameout-account-session')).toBeNull();
});

it('keeps the current login on a storage outage and clears it on a real expiry', async () => {
  const reload = vi.fn();
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ enabled: true }))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(new Response(null, { status: 401 }));
  vi.stubGlobal('fetch', fetch);
  vi.stubGlobal('location', { reload });
  localStorage.setItem('frameout-account-session', 'current');
  await connectServerStorage();
  await expect(storageBridge()!.read('project')).rejects.toThrow('storage 503');
  expect(localStorage.getItem('frameout-account-session')).toBe('current');
  expect(reload).not.toHaveBeenCalled();
  await expect(storageBridge()!.read('project')).rejects.toThrow('storage 401');
  expect(localStorage.getItem('frameout-account-session')).toBeNull();
  expect(reload).toHaveBeenCalledOnce();
});

it('retries discovery instead of opening browser projects after a server outage', async () => {
  localStorage.setItem('frameout-account-session', 'saved');
  const fetch = vi
    .fn()
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.json({}))
    .mockResolvedValueOnce(Response.json({ enabled: false }))
    .mockResolvedValueOnce(Response.json({ enabled: true }));
  vi.stubGlobal('fetch', fetch);
  for (let i = 0; i < 3; i++) await expect(connectServerStorage()).rejects.toThrow();
  await connectServerStorage();
  expect(usesServerStorage()).toBe(false);
  await connectServerStorage();
  expect(serverSession()).toBe('saved');
});

it('only advances a project revision with the body actually accepted by the workspace', async () => {
  const { loadDesktopKeys } = await import('./desktop-storage');
  let calls = 0;
  let finishPending!: (response: Response) => void;
  const pending = new Promise<Response>(resolve => {
    finishPending = resolve;
  });
  const key = 'frameout-project-parallel';
  const item = (version: string) =>
    new Response(version, { headers: { 'x-frameout-revision': version } });
  let last: Headers | undefined;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, opts?: RequestInit) => {
      if (url === '/api/storage') return Response.json({ enabled: true });
      if (opts?.method === 'PUT') {
        last = new Headers(opts.headers);
        return new Response(null, { status: 409, headers: { 'x-frameout-revision': 'newer' } });
      }
      if (url.endsWith('/' + key)) return ++calls === 1 ? item('first') : pending;
      return new Response(null, { status: 404 });
    }),
  );
  localStorage.setItem('frameout-account-session', 'a');
  await connectServerStorage();
  await loadDesktopStorage();
  const one = loadDesktopKeys([key]);
  const two = loadDesktopKeys([key]);
  await one;
  finishPending(item('newer'));
  await two;
  expect(readStoredValue(key)).toBe('first');
  await expect(writeStoredValue(key, 'edit')).rejects.toThrow('409');
  expect(last?.get('x-frameout-revision')).toBe('first');
  await expect(writeStoredValue(key, 'edit again')).rejects.toThrow('409');
  expect(last?.get('x-frameout-revision')).toBe('first');
});

it('uses the latest pair of accepted revisions and never falls back over a version conflict', async () => {
  const key = 'frameout-project-pair';
  const peer = 'frameout-checkpoints-pair';
  const { loadDesktopKeys } = await import('./desktop-storage');
  const writes: string[][] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/storage') return Response.json({ enabled: true });
      const k = url.split('/').at(-1)!;
      if (init?.method === 'PUT') {
        const headers = new Headers(init.headers);
        writes.push([
          k,
          headers.get('x-frameout-revision')!,
          headers.get('x-frameout-related-revision')!,
        ]);
        if (writes.length === 3) return new Response(null, { status: 409 });
        return new Response(null, {
          status: 204,
          headers: { 'x-frameout-revision': 'new' + writes.length },
        });
      }
      if (k !== key && k !== peer) return new Response(null, { status: 404 });
      return new Response('data', {
        headers: { 'x-frameout-revision': k === key ? 'main' : 'versions' },
      });
    }),
  );
  localStorage.setItem('frameout-account-session', 'a');
  await connectServerStorage();
  await loadDesktopStorage();
  await loadDesktopKeys([key, peer]);
  await writeStoredValue(peer, 'v1');
  await writeStoredValue(key, 'm1');
  const failed = writeStoredValue(peer, 'v2')!;
  const inline = vi.fn(() => 'inline');
  await expect(writeStoredValue(key, 'm2', failed, inline)).rejects.toThrow('409');
  expect(inline).not.toHaveBeenCalled();
  expect(writes).toEqual([
    [peer, 'versions', 'main'],
    [key, 'main', 'new1'],
    [peer, 'new1', 'new2'],
  ]);
});
