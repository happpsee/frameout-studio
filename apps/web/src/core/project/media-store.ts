import { msg } from '../../i18n';
import { editorText as t } from '../editor-text';
import { MAX_MEDIA_BYTES } from '@frameout/shared';
import { isDesktop, storageBridge } from '../../platform';
import { randomId } from './random-id';

export class DesktopMediaTooLargeError extends Error {
  constructor() {
    super(t('桌面版单个素材最大支持 100 MB'));
  }
}

let database: Promise<IDBDatabase> | undefined;
function open(): Promise<IDBDatabase> {
  if (!database)
    database = new Promise((resolve, reject) => {
      const request = indexedDB.open('frameout-media-v1', 1);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains('media'))
          request.result.createObjectStore('media', { keyPath: 'id' });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => {
        database = undefined;
        reject(new Error(t('浏览器素材存储不可用')));
      };
    });
  return database;
}
/** A file as the desktop and the server keep it: the type's length, the type, then the bytes. */
export async function encodeMedia(blob: Blob): Promise<ArrayBuffer> {
  const type = new TextEncoder().encode(blob.type);
  if (type.length > 255) throw new Error(t('素材类型不可用'));
  return new Blob([Uint8Array.of(type.length), type, blob]).arrayBuffer();
}

export async function putMedia(
  blob: Blob,
  onUnconfirmedWrite?: (id: string) => void,
): Promise<string> {
  if (!/^(image|video|audio)\//.test(blob.type))
    throw new Error(
      msg('素材不是图片、视频或音频', 'This media is not an image, video or audio file.'),
    );
  const id = 'media-' + randomId();
  const storage = storageBridge();
  if (storage) {
    if (blob.size > MAX_MEDIA_BYTES) throw new DesktopMediaTooLargeError();
    const data = await encodeMedia(blob);
    try {
      await storage.write(id, data);
    } catch (error) {
      // A lost response does not prove the storage rejected this new file.
      onUnconfirmedWrite?.(id);
      throw error;
    }
    return id;
  }
  const db = await open();
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction('media', 'readwrite');
    transaction.objectStore('media').put({ id, blob, createdAt: Date.now() });
    transaction.oncomplete = () => resolve();
    transaction.onerror = transaction.onabort = () =>
      reject(new Error(t('素材未能保存到浏览器，请及时下载')));
  });
  return id;
}
export async function getMedia(id: string, signal?: AbortSignal): Promise<Blob | null> {
  const storage = storageBridge();
  if (storage) {
    const data = signal && !isDesktop() ? await storage.read(id, signal) : await storage.read(id);
    signal?.throwIfAborted();
    if (!data) return null;
    if (!data.byteLength) throw new Error(t('本地素材文件不完整'));
    const headerLength = 1 + new Uint8Array(data, 0, 1)[0];
    if (headerLength >= data.byteLength) throw new Error(t('本地素材文件不完整'));
    const type = new TextDecoder().decode(new Uint8Array(data, 1, headerLength - 1));
    if (!/^(image|video|audio)\//.test(type))
      throw new Error(msg('本地素材类型不可用', 'Unsupported local media type'));
    return new Blob([new Uint8Array(data, headerLength)], { type });
  }
  return browserMedia(id);
}

/** A file kept in this browser, even while the server keeps this person's work. */
export async function browserMedia(id: string): Promise<Blob | null> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const request = db.transaction('media', 'readonly').objectStore('media').get(id);
    request.onsuccess = () => resolve(request.result?.blob || null);
    request.onerror = () => reject(new Error(t('未能读取浏览器素材')));
  });
}

/** Roll back a newly written media file if its new project could not be committed. */
export async function discardImportedMedia(id: string): Promise<void> {
  const storage = storageBridge();
  if (storage) {
    // Empty values are the desktop bridge's deletion marker; release the payload on disk.
    await storage.write(id, new ArrayBuffer(0));
    return;
  }
  const db = await open();
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction('media', 'readwrite');
    transaction.objectStore('media').delete(id);
    transaction.oncomplete = () => resolve();
    transaction.onerror = transaction.onabort = () => reject(transaction.error);
  });
}
