import { MAX_MEDIA_BYTES } from '@frameout/shared';
import type { Card } from '../../types';
import { completeFile } from './complete-file';
import { MIME, damaged } from './backup-format';

export const MEDIA_TIMEOUT = 90_000;

/** Both portable backups and account copies read provider results without browser credentials. */
export function fetchMediaSource(
  src: string,
  signal: AbortSignal,
  redirect: RequestRedirect = 'follow',
) {
  return fetch(src, { credentials: 'omit', referrerPolicy: 'no-referrer', redirect, signal });
}

/** Download a whole temporary result, bounding the actual stream even without Content-Length. */
export async function temporaryResult(src: string, kind: Card['kind']) {
  const url = new URL(src);
  if (!/^https:\/\//i.test(src) || url.protocol !== 'https:' || url.username || url.password)
    throw damaged();
  const signal = AbortSignal.timeout(MEDIA_TIMEOUT);
  const response = await fetchMediaSource(src, signal, 'error');
  const reader = response.body?.getReader();
  if (!reader) throw damaged();
  try {
    const type = response.headers.get('content-type')?.toLowerCase();
    if (
      !completeFile(response) ||
      !type?.startsWith(kind + '/') ||
      !MIME.test(type) ||
      type.length > 255 ||
      Number(response.headers.get('content-length')) > MAX_MEDIA_BYTES
    )
      throw damaged();
    const parts: BlobPart[] = [];
    let length = 0;
    for (;;) {
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_MEDIA_BYTES) throw damaged();
      parts.push(value);
    }
    if (!length) throw damaged();
    return new Blob(parts, { type });
  } catch (error) {
    void reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
}
