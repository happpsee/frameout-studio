import { afterEach, expect, it, vi } from 'vitest';
import { RELATED_REVISION, STORAGE_REVISION } from '@frameout/shared';
import { setServerStorage, storageBridge } from '../../platform';
import { ProjectConflict } from './desktop-storage';
import { connectServerStorage } from './server-storage';

const base = '/api/storage';
const key = 'frameout-project-abc';
const versions = 'frameout-checkpoints-abc';
const media = 'media-older_A';
const bytes = (text: string) => new TextEncoder().encode(text).buffer;
const text = (body: unknown) => new TextDecoder().decode(body as ArrayBuffer);

afterEach(() => {
  setServerStorage(undefined);
  localStorage.clear();
  vi.unstubAllGlobals();
});

async function connect(
  supported: boolean,
  request: (url: string, options: RequestInit) => Promise<Response>,
) {
  localStorage.setItem('frameout-account-session', 'me');
  vi.stubGlobal('fetch', async (url: string, options: RequestInit = {}) => {
    if (url === base)
      return Response.json(
        { enabled: true },
        { headers: supported ? { 'x-frameout-create': '1' } : {} },
      );
    expect(new Headers(options.headers).get('authorization')).toBe('Bearer me');
    return request(url.slice(base.length + 1), options);
  });
  await connectServerStorage();
  return storageBridge()!;
}

it('sends a single byte-exact project pair without adopting a migration revision or conflict', async () => {
  const log: [string, string, string][] = [];
  const store = await connect(true, async (url, init) => {
    if (!init.method) return new Response('editing', { headers: { [STORAGE_REVISION]: 'editor' } });
    log.push([init.method, url, text(init.body)]);
    if (init.method === 'PUT') {
      expect(new Headers(init.headers).get(STORAGE_REVISION)).toBe('editor');
      expect(new Headers(init.headers).get(RELATED_REVISION)).toBe('missing');
    }
    return new Response(null, {
      status: log.length === 1 ? 409 : 204,
      headers: { [STORAGE_REVISION]: 'copy' },
    });
  });
  (await store.readForCache!(key)).accept();
  await expect(store.create!(key, bytes('旧'), bytes('v0'))).rejects.toBeInstanceOf(
    ProjectConflict,
  );
  await store.create!(key, bytes('新'), bytes('v2'));
  await store.create!(media, bytes('raw'));
  await store.write(key, bytes('draft'));
  expect(log).toEqual([
    ['POST', key + '/create?canvas=3', '旧v0'],
    ['POST', key + '/create?canvas=3', '新v2'],
    ['POST', media + '/create', 'raw'],
    ['PUT', key, 'draft'],
  ]);
});

it('does not fall back to an unconditional write after an ambiguous response or route failure', async () => {
  const request = vi
    .fn()
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValue(new Response(null, { status: 404 }));
  const store = await connect(true, request);
  await expect(store.create!(media, bytes('new'))).rejects.toThrow();
  await expect(store.create!(key, bytes('new'), null)).rejects.toThrow();
  expect(request.mock.calls.map(([, init]) => init.method)).toEqual(['POST', 'POST']);
});

it('compares old host files before any write and uses only missing, never the active revision', async () => {
  const files = new Map([
    [media, 'shared'],
    [versions, 'old'],
  ]);
  const writes: string[] = [];
  const store = await connect(false, async (url, init) => {
    if (init.method === 'PUT') {
      const headers = new Headers(init.headers);
      expect(headers.get(STORAGE_REVISION)).toBe('missing');
      if (url === key) expect(headers.get(RELATED_REVISION)).toBe('v1');
      writes.push(url);
      files.set(url, text(init.body));
      return new Response(null, { status: 204 });
    }
    const stored = files.get(url);
    return stored === undefined
      ? new Response(null, { status: 404 })
      : new Response(stored, { headers: { [STORAGE_REVISION]: 'v1' } });
  });
  await store.create!(media, bytes('shared'));
  await expect(store.create!(media, bytes('different'))).rejects.toBeInstanceOf(ProjectConflict);
  await expect(store.create!(key, bytes('canvas'))).rejects.toBeInstanceOf(ProjectConflict);
  await expect(store.create!(key, bytes('canvas'), bytes('new'))).rejects.toBeInstanceOf(
    ProjectConflict,
  );
  expect(writes).toEqual([]);
  await store.create!(key, bytes('canvas'), bytes('old'));
  await store.create!(key, bytes('canvas'), bytes('old'));
  await expect(store.create!(key, bytes('changed'), bytes('old'))).rejects.toBeInstanceOf(
    ProjectConflict,
  );
  expect(writes).toEqual([key]);
});

it.each([true, false])(
  'rejects unrelated keys and empty values before I/O (support %s)',
  async supported => {
    const request = vi.fn(async () => new Response(null, { status: 204 }));
    const store = await connect(supported, request);
    for (const invalid of [versions, 'frameout-projects-v1', 'frameout-theme', 'media-../bad'])
      await expect(store.create!(invalid, bytes('x'))).rejects.toThrow();
    await expect(store.create!(key, bytes(''))).rejects.toThrow();
    await expect(store.create!(key, bytes('canvas'), bytes(''))).rejects.toThrow();
    await expect(store.create!(media, bytes('raw'), bytes('extra'))).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
  },
);

it('resumes an old host history-first upload after a lost response and propagates read errors', async () => {
  const files = new Map<string, string>();
  const writes: string[] = [];
  const store = await connect(false, async (url, init) => {
    if (init.method === 'PUT') {
      const headers = new Headers(init.headers);
      expect(headers.get(STORAGE_REVISION)).toBe('missing');
      expect(headers.get(RELATED_REVISION)).toBe(url === versions ? 'missing' : 'stored-history');
      files.set(url, text(init.body));
      writes.push(url);
      if (url === versions) throw new Error('response lost');
      return new Response(null, { status: 204 });
    }
    if (url === media) return new Response(null, { status: 503 });
    if (files.has(url))
      return new Response(files.get(url), { headers: { [STORAGE_REVISION]: 'stored-history' } });
    // A host can stat a present file which is removed before its response is streamed.
    return new Response(null, { status: 404, headers: { [STORAGE_REVISION]: 'old' } });
  });
  await expect(store.create!(media, bytes('image'))).rejects.toThrow('503');
  await expect(store.create!(key, bytes('canvas'), bytes('snapshots'))).rejects.toThrow(
    'response lost',
  );
  expect(writes).toEqual([versions]);
  await store.create!(key, bytes('canvas'), bytes('snapshots'));
  expect(writes).toEqual([versions, key]);
});
