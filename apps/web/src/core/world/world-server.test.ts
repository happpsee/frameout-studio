import { STORAGE_REVISION } from '@frameout/shared';
import { afterEach, expect, it, vi } from 'vitest';
import { setServerStorage, storageBridge } from '../../platform';
import { loadDesktopStorage, readStoredValue } from '../project/desktop-storage';
import { connectServerStorage } from '../project/server-storage';
import {
  createWorld,
  loadLibrary,
  resetLibraryForTests,
  updateWorld,
  WORLDS_KEY,
} from './world-library';

afterEach(() => {
  resetLibraryForTests();
  setServerStorage(undefined);
  localStorage.clear();
  vi.unstubAllGlobals();
});

async function openTab() {
  localStorage.setItem('frameout-account-session', 'user');
  await connectServerStorage();
  await loadDesktopStorage();
  resetLibraryForTests();
  await loadLibrary();
  return storageBridge()!;
}

// Match the hosted store, including its unconditional PUT for older clients.
function hostedWorlds() {
  let saved: ArrayBuffer | null = null;
  let version = 0;
  let loseReply = false;
  const puts: (string | null)[] = [];
  const rev = () => (version ? String(version) : 'missing');
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url === '/api/storage') return Response.json({ enabled: true });
    if (!url.endsWith('/' + WORLDS_KEY)) return new Response(null, { status: 404 });
    if (init?.method === 'PUT') {
      const expected = new Headers(init.headers).get(STORAGE_REVISION);
      puts.push(expected);
      if (expected && expected !== rev()) {
        if (loseReply) {
          loseReply = false;
          throw new Error('reply lost');
        }
        return new Response(null, { status: 409 });
      }
      saved = init.body as ArrayBuffer;
      version++;
      if (loseReply) {
        loseReply = false;
        throw new Error('offline');
      }
      return new Response(null, { status: 204, headers: { [STORAGE_REVISION]: rev() } });
    }
    return new Response(saved, {
      status: saved ? 200 : 404,
      headers: { [STORAGE_REVISION]: rev() },
    });
  });
  return {
    puts,
    dropNextReply: () => {
      loseReply = true;
    },
  };
}

it('two clients creating their first world cannot replace one another', async () => {
  const server = hostedWorlds();
  const other = await openTab();
  await openTab();
  await createWorld('原世界');
  await expect(
    other.write(WORLDS_KEY, new TextEncoder().encode('{"worlds":[],"assets":[]}').buffer),
  ).rejects.toThrow(/刷新|reload/i);
  expect(server.puts).toEqual(['missing', 'missing']);
  await openTab();
  expect((await loadLibrary()).worlds[0].name).toBe('原世界');
});

it('rejects an old edit and its queue until the user reloads the newer library', async () => {
  const server = hostedWorlds();
  const other = await openTab();
  const world = await createWorld('城');
  await openTab();
  const before = readStoredValue(WORLDS_KEY)!;
  await other.write(WORLDS_KEY, new TextEncoder().encode(before.replace('城', '山城')).buffer);
  // A download or a rejected read must not advance the editor's revision.
  await storageBridge()!.read(WORLDS_KEY);
  await storageBridge()!.readForCache!(WORLDS_KEY);
  const stale = updateWorld(world.id, { name: '旧窗口' });
  const queued = updateWorld(world.id, { setting: '深夜' });
  await expect(stale).rejects.toThrow(/刷新|reload/i);
  await expect(queued).rejects.toThrow(/刷新|reload/i);
  expect(server.puts).toEqual(['missing', '1', '1']);
  expect(readStoredValue(WORLDS_KEY)).toBe(before);
  await openTab();
  expect((await loadLibrary()).worlds[0]).toMatchObject({ name: '山城', setting: '' });
  await updateWorld(world.id, { setting: '晨曦' });
  expect(server.puts.at(-1)).toBe('2');
});

it('does not replay a queued change on an unseen remote version after losing the conflict reply', async () => {
  const server = hostedWorlds();
  const other = await openTab();
  const world = await createWorld('城');
  await openTab();
  const before = readStoredValue(WORLDS_KEY)!;
  await other.write(WORLDS_KEY, new TextEncoder().encode(before.replace('城', '雨港')).buffer);
  server.dropNextReply();
  const stale = updateWorld(world.id, { name: '旧名' });
  const queued = updateWorld(world.id, { name: '再次改名' });
  await expect(stale).rejects.toMatchObject({ name: 'UnconfirmedLibrarySave' });
  await expect(queued).rejects.toThrow();
  expect(server.puts).toEqual(['missing', '1', '1']);
  expect(readStoredValue(WORLDS_KEY)).toBe(before);
  await openTab();
  expect((await loadLibrary()).worlds[0].name).toBe('雨港');
});

it('advances only on successful writes or a confirmed read after a lost reply', async () => {
  const server = hostedWorlds();
  await openTab();
  const world = await createWorld('城');
  server.dropNextReply();
  await updateWorld(world.id, { name: '山城' });
  await updateWorld(world.id, { setting: '雪' });
  expect(server.puts).toEqual(['missing', '1', '2']);
  await openTab();
  expect((await loadLibrary()).worlds[0]).toMatchObject({ name: '山城', setting: '雪' });
});
