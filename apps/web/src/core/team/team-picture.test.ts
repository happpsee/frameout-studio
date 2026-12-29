import { Blob as ByteBlob } from 'node:buffer';
import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { desktopBridge } from '../../platform';
import { accountBytes, accountCall } from '../../shell/settings/account';
import { sha256, teamPicture } from './team-picture';

vi.mock('../../shell/settings/account', () => ({ accountBytes: vi.fn(), accountCall: vi.fn() }));

const signed = 'https://bucket.test/picture?signature=temporary';
const bytes = new Uint8Array([1, 2, 3]);
const picture = () => new Blob([bytes], { type: 'image/png' });
const entries = new Map<string, Response>();
const open = vi.fn(async () => ({
  match: async (key: string) => entries.get(key)?.clone(),
  put: async (key: string, response: Response) => void entries.set(key, response),
}));
const request = vi.fn(async () => new Response(picture()));
const access = vi.mocked(accountCall);
let hash: string;
beforeEach(async () => {
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal('Blob', ByteBlob);
  vi.stubGlobal('fetch', request);
  vi.stubGlobal('caches', { open });
  hash = await sha256(picture());
  entries.clear();
  access.mockResolvedValue({ user_id: 1, url: signed });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

it('checks membership even on cache hits and never gives the object store account credentials', async () => {
  const values = await Promise.all([teamPicture('a', hash), teamPicture('a', hash)]);
  expect(await Promise.all(values.map(sha256))).toEqual([hash, hash]);
  expect(access).toHaveBeenCalledWith(`/teams/a/media/${hash}/access`);
  expect(request).toHaveBeenCalledExactlyOnceWith(signed, {
    credentials: 'omit',
    cache: 'no-store',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
  });
  expect([...entries.keys()]).toEqual([`/team-picture-1-a-${hash}`]);
  access.mockRejectedValueOnce(new Error('NO_TEAM'));
  await expect(teamPicture('a', hash)).rejects.toThrow('NO_TEAM');
  access.mockResolvedValue({ user_id: 2, url: signed });
  await teamPicture('a', hash);
  await teamPicture('b', hash);
  expect(request).toHaveBeenCalledTimes(3);
});

it('replaces corrupt cache data and refuses mismatched downloads', async () => {
  const bad = () => new Response(new Blob(['broken'], { type: 'image/png' }));
  entries.set(`/team-picture-1-a-${hash}`, bad());
  request.mockResolvedValueOnce(bad());
  await expect(teamPicture('a', hash)).rejects.toThrow();
  expect(await sha256(await teamPicture('a', hash))).toBe(hash);
  expect(request).toHaveBeenCalledTimes(2);
});

it('still reads from a local deployment without S3 or a usable browser cache', async () => {
  open.mockRejectedValue(new Error('offline cache disabled'));
  access.mockResolvedValue({ user_id: 3, url: null });
  vi.mocked(accountBytes).mockResolvedValue(picture());
  expect(await sha256(await teamPicture('a', hash))).toBe(hash);
  expect(accountBytes).toHaveBeenCalledWith(`/teams/a/media/${hash}`);
  expect(request).not.toHaveBeenCalled();
});

it('uses the desktop disk across loopback port changes', async () => {
  const files = new Map<string, ArrayBuffer>();
  const storage = {
    write: async (key: string, data: ArrayBuffer) => void files.set(key, data),
    read: async (key: string) => files.get(key) ?? null,
  };
  vi.stubGlobal('frameoutDesktop', { storage });
  expect(desktopBridge()?.storage).toBe(storage);
  await teamPicture('a', hash);
  expect([...files.keys()]).toEqual([`team-picture-1-a-${hash}`]);
  await teamPicture('a', hash);
  expect(request).toHaveBeenCalledTimes(1);
  expect(open).not.toHaveBeenCalled();
});
