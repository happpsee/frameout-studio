// Keep only verified bytes, never a signed URL. The team's access check still runs on every read.
import { queue } from '@frameout/shared';
import { msg } from '../../i18n';
import { desktopBridge } from '../../platform';
import { accountBytes, accountCall } from '../../shell/settings/account';
import { encodeMedia, getMedia } from '../project/media-store';

const CACHE = 'frameout-team-pictures-v1';
const LIMIT = 20 * 1024 * 1024;

export async function sha256(blob: Blob) {
  const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

async function valid(blob: Blob, hash: string) {
  return blob.type.startsWith('image/') && blob.size <= LIMIT && (await sha256(blob)) === hash;
}

// The desktop's loopback port changes on every launch. Use its storage bridge, not that origin's
// browser cache. In a browser the local cache must stay local even in server-project mode.
async function cached(key: string) {
  if (desktopBridge()) return getMedia(key);
  const cache = await caches.open(CACHE);
  return (await cache.match('/' + key))?.blob();
}

async function remember(key: string, blob: Blob) {
  const desktop = desktopBridge();
  if (desktop) return desktop.storage.write(key, await encodeMedia(blob));
  const cache = await caches.open(CACHE);
  await cache.put('/' + key, new Response(blob));
}

type Access = { user_id: number; url: string | null };

export async function teamPicture(teamId: string, hash: string): Promise<Blob> {
  const path = `/teams/${teamId}/media/${hash}`;
  const { user_id, url } = await accountCall<Access>(path + '/access');
  const key = `team-picture-${user_id}-${teamId}-${hash}`;
  return queue(key, async () => {
    const hit = await cached(key).catch(() => null);
    if (hit && (await valid(hit, hash))) return hit;
    const blob = url ? await download(url) : await accountBytes(path);
    if (!(await valid(blob, hash)))
      throw new Error(msg('团队图片校验失败', 'Could not verify the team picture.'));
    // Lack of cache space must not prevent a member from using the picture.
    await remember(key, blob).catch(() => {});
    return blob;
  });
}

async function download(url: string) {
  const response = await fetch(url, {
    credentials: 'omit',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
    cache: 'no-store',
  });
  if (!response.ok || Number(response.headers.get('content-length')) > LIMIT)
    throw new Error(msg('图片没能传输', 'The picture did not transfer'));
  return response.blob();
}
