import { afterEach, expect, it, vi } from 'vitest';
import { setServerStorage } from '../../platform';
import { loadDesktopStorage, readStoredValue, writeStoredValue } from './desktop-storage';
import { getMedia, putMedia } from './media-store';
import { prepareProject } from './projects';
import { connectServerStorage, usesServerStorage } from './server-storage';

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
