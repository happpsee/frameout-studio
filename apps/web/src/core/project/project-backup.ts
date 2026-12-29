import { parseForeignCanvas, type CanvasImportSummary } from './foreign-canvas';
import { checksum, updateCrc } from './checksum';
import { MAX_MEDIA_BYTES } from '@frameout/shared';
import { msg } from '../../i18n';
import type { Card, ProjectState, WorkspaceSnapshot } from '../../types';
import { DRAFT_LABEL } from '../canvas/card-links';
import { FAILED_IMAGE_LABEL } from '../generation/failed-image';
import { discardImportedMedia, getMedia, putMedia } from './media-store';
import { MISSING_MEDIA, restoreProject, serializeProject } from './project';
import { saveImportedProject } from './projects';
import { randomId } from './random-id';

export const PROJECT_BACKUP_ACCEPT = '.frameout,.json';
const MAGIC = new TextEncoder().encode('FRAMEOUT1\n');
// Magic, metadata byte length and metadata CRC-32, then UTF-8 metadata and raw media in order.
const HEADER_LENGTH = MAGIC.length + 8;
const MIME = /^(image|video|audio)\/[a-z0-9.+-]+(?:;[ -~]+)?$/i;
type Resource = { type: string; bytes: number; crc: number };
type Manifest = { project: ProjectState; media: Resource[] };
const damaged = () => new Error('工程备份不完整或格式无法识别，请重新选择文件');

function workspaces(project: ProjectState): WorkspaceSnapshot[] {
  return [project, ...(project.checkpoints ?? []).map(version => version.state)];
}

function isStoredId(value: unknown): value is string {
  // Imported JSON cannot use internal project, settings or index keys as media ids.
  return typeof value === 'string' && /^media-[a-z0-9_-]{1,115}$/i.test(value);
}

async function sourceBlob(src: string, timeoutMs: number, signal?: AbortSignal): Promise<Blob> {
  if (!/^(?:blob:|data:(?:image|audio|video)\/|https:\/\/|\/?assets\/)/i.test(src)) throw damaged();
  const timeout = AbortSignal.timeout(timeoutMs);
  async function read(signal: AbortSignal) {
    const response = await fetch(src, {
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal,
    });
    if (!response.ok) throw damaged();
    return response.blob();
  }
  if (!signal) return read(timeout);
  if (AbortSignal.any) return read(AbortSignal.any([signal, timeout]));
  // Older browsers support timeouts but cannot combine signals natively.
  const request = new AbortController();
  const cancel = () => request.abort(signal.reason);
  const expire = () => request.abort(timeout.reason);
  signal.addEventListener('abort', cancel);
  timeout.addEventListener('abort', expire);
  try {
    return await read(request.signal);
  } finally {
    signal.removeEventListener('abort', cancel);
    timeout.removeEventListener('abort', expire);
  }
}

export async function readCardMedia(card: Card, signal?: AbortSignal): Promise<Blob> {
  signal?.throwIfAborted();
  try {
    let blob = isStoredId(card.mediaId)
      ? await getMedia(card.mediaId, signal).catch(() => null)
      : null;
    signal?.throwIfAborted();
    if (!blob && card.src && !card.missingMedia && card.src !== MISSING_MEDIA)
      blob = await sourceBlob(card.src, 90_000, signal);
    signal?.throwIfAborted();
    if (blob?.size && blob.type.startsWith(card.kind + '/') && MIME.test(blob.type)) return blob;
  } catch (error) {
    signal?.throwIfAborted();
    if (
      typeof error === 'object' &&
      error !== null &&
      'name' in error &&
      error.name === 'TimeoutError'
    )
      throw new Error(
        msg(
          `读取素材「${card.name}」超时，请检查网络后重试`,
          `Reading “${card.name}” timed out. Check your connection and try again.`,
        ),
        { cause: error },
      );
    // Name the card even when storage, a temporary link or a cross-origin fetch failed.
  }
  throw new Error(
    msg(
      `无法备份素材「${card.name}」，请恢复原文件后重试`,
      `Could not back up “${card.name}”. Restore the original file and try again.`,
    ),
  );
}

function asDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

export interface BackupProgress {
  phase: 'reading' | 'checking' | 'packing' | 'preview';
  completed: number;
  total: number;
  name?: string;
}
interface BackupOptions {
  signal?: AbortSignal;
  onProgress?: (value: BackupProgress) => void;
}

// Count exactly the same distinct media that pack() writes, including earlier versions.
function mediaKey(card: Card) {
  if (card.mediaId) return 'stored:' + card.mediaId;
  if (card.label === DRAFT_LABEL || (card.job && card.job.status !== 'succeeded')) return;
  return 'url:' + card.src;
}

function countMedia(project: ProjectState) {
  const keys = new Set<string>();
  for (const workspace of workspaces(project)) {
    for (const card of workspace.cards) {
      const key = mediaKey(card);
      if (key) keys.add(key);
    }
  }
  return keys.size;
}

/** Makes a self-contained file, including media reachable only from a previous version. */
export async function createProjectBackup(
  project: ProjectState,
  { signal, onProgress }: BackupOptions = {},
): Promise<Blob> {
  signal?.throwIfAborted();
  const total = onProgress ? countMedia(project) : 0;
  const blobs: Blob[] = [];
  const media: Resource[] = [];
  const refs = new Map<string, string>();
  const posters = new Map<string, string | undefined>();
  function report(phase: BackupProgress['phase'], name?: string) {
    onProgress?.({ phase, name, completed: media.length, total });
    signal?.throwIfAborted();
  }
  async function pack(workspace: WorkspaceSnapshot): Promise<WorkspaceSnapshot> {
    const cards: Card[] = [];
    for (const original of workspace.cards) {
      signal?.throwIfAborted();
      const card = { ...original };
      const key = mediaKey(card);
      if (card.poster && !card.poster.startsWith('data:image/')) {
        const source = card.poster;
        if (!posters.has(source)) {
          report('preview', card.name);
          try {
            const blob = await sourceBlob(source, 10_000, signal);
            signal?.throwIfAborted();
            if (!blob.size || !blob.type.startsWith('image/')) throw damaged();
            posters.set(source, await asDataUrl(blob));
            signal?.throwIfAborted();
          } catch {
            signal?.throwIfAborted();
            // On restore the canvas regenerates a thumbnail from the video.
            posters.set(source, undefined);
          }
        }
        card.poster = posters.get(source);
      }
      if (key) {
        let ref = refs.get(key);
        if (!ref) {
          report('reading', card.name);
          const blob = await readCardMedia(card, signal);
          signal?.throwIfAborted();
          report('checking', card.name);
          const crc = await checksum(blob, signal);
          signal?.throwIfAborted();
          ref = 'asset-' + media.length;
          media.push({ type: blob.type, bytes: blob.size, crc });
          blobs.push(blob);
          refs.set(key, ref);
        }
        card.mediaId = ref;
        card.src = '';
        delete card.remoteTemporary;
      }
      delete card.sessionOnly;
      cards.push(card);
    }
    return { ...workspace, cards };
  }
  const packed = { ...project, ...(await pack(project)) };
  if (project.checkpoints) {
    packed.checkpoints = [];
    for (const checkpoint of project.checkpoints)
      packed.checkpoints.push({ ...checkpoint, state: await pack(checkpoint.state) });
  }
  signal?.throwIfAborted();
  report('packing');
  const manifest: Manifest = { project: serializeProject(packed), media };
  const metadata = new TextEncoder().encode(
    JSON.stringify(manifest, (key, value) =>
      /^(?:key|apiKey|authorization)$/i.test(key) ? undefined : value,
    ),
  );
  if (metadata.length > MAX_MEDIA_BYTES)
    throw new Error(
      msg('工程描述过大，无法写入备份', 'The project metadata is too large to back up.'),
    );
  const header = new Uint8Array(HEADER_LENGTH);
  header.set(MAGIC);
  const view = new DataView(header.buffer);
  view.setUint32(MAGIC.length, metadata.length, true);
  view.setUint32(MAGIC.length + 4, ~updateCrc(-1, metadata) >>> 0, true);
  return new Blob([header, metadata, ...blobs], { type: 'application/octet-stream' });
}

export async function downloadProjectBackup(
  project: ProjectState,
  options: BackupOptions = {},
): Promise<void> {
  const blob = await createProjectBackup(project, options);
  options.signal?.throwIfAborted();
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download =
    (project.title.replace(/[\\/:*?"<>|]/g, '-').trim() || 'frameout') + '.frameout';
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function checkedProject(raw: unknown, legacy = false): ProjectState {
  const value = raw as Partial<ProjectState> | null;
  if (value?.version !== 1 || !Array.isArray(value.cards) || !Array.isArray(value.sequence))
    throw damaged();
  if (legacy) {
    // A blob URL from a different browser session cannot be opened. Keep the original card
    // and edits instead of letting the normal loader drop them with the expired URL.
    for (const state of workspaces(value as ProjectState)) {
      for (const card of state.cards) {
        if (card && !card.mediaId && (!card.src || card.src.startsWith('blob:')))
          card.mediaId = 'unavailable-' + card.id;
      }
    }
  }
  return restoreProject(value);
}

/** A restored copy cannot resume billing, polling or a local engine job belonging to its source. */
function detachJobs(project: ProjectState): void {
  for (const state of workspaces(project)) {
    for (const card of state.cards) {
      if (!card.job || card.job.status === 'succeeded') continue;
      card.job.id = '';
      delete card.job.engine;
      delete card.job.grid;
      if (['failed', 'rejected', 'cancelled'].includes(card.job.status)) continue;
      card.job.status = 'failed';
      card.job.error = '原工程中的生成任务未随备份迁移，可手动重新生成';
      if (card.kind === 'image') card.label = FAILED_IMAGE_LABEL;
    }
  }
}

async function unpack(
  file: Blob,
  header: ArrayBuffer,
): Promise<{ project: ProjectState; blobs: Map<string, Blob> }> {
  if (header.byteLength !== HEADER_LENGTH) throw damaged();
  const headerView = new DataView(header);
  const length = headerView.getUint32(MAGIC.length, true);
  const start = HEADER_LENGTH + length;
  if (length > MAX_MEDIA_BYTES || start > file.size) throw damaged();
  const bytes = new Uint8Array(await file.slice(HEADER_LENGTH, start).arrayBuffer());
  if (~updateCrc(-1, bytes) >>> 0 !== headerView.getUint32(MAGIC.length + 4, true)) throw damaged();
  const manifest = JSON.parse(new TextDecoder().decode(bytes)) as Manifest;
  if (!Array.isArray(manifest?.media)) throw damaged();
  const project = checkedProject(manifest.project);
  let at = start;
  const blobs = new Map<string, Blob>();
  for (const item of manifest.media) {
    if (
      !item ||
      typeof item.type !== 'string' ||
      !MIME.test(item.type) ||
      !Number.isSafeInteger(item.bytes) ||
      item.bytes <= 0 ||
      item.bytes > file.size - at ||
      !Number.isInteger(item.crc)
    )
      throw damaged();
    const blob = file.slice(at, at + item.bytes, item.type);
    if ((await checksum(blob)) !== item.crc) throw damaged();
    blobs.set('asset-' + blobs.size, blob);
    at += item.bytes;
  }
  if (at !== file.size) throw damaged();
  for (const state of workspaces(project)) {
    for (const card of state.cards) {
      if (card.mediaId) {
        if (!blobs.get(card.mediaId)?.type.startsWith(card.kind + '/')) throw damaged();
      } else if ((!card.job || card.job.status === 'succeeded') && card.label !== DRAFT_LABEL)
        throw damaged();
    }
  }
  return { project, blobs };
}

export async function importProjectBackup(file: Blob) {
  const header = await file.slice(0, HEADER_LENGTH).arrayBuffer();
  const signature = new Uint8Array(header);
  const portable = MAGIC.every((byte, index) => signature[index] === byte);
  let state: ProjectState;
  let canvasImport: CanvasImportSummary | undefined;
  let blobs: Map<string, Blob> | undefined;
  try {
    if (portable) {
      const unpacked = await unpack(file, header);
      state = unpacked.project;
      blobs = unpacked.blobs;
    } else {
      if (file.size > MAX_MEDIA_BYTES) throw damaged();
      const raw = JSON.parse(await file.text());
      const canvas = parseForeignCanvas(
        raw,
        'name' in file && typeof file.name === 'string' ? file.name : undefined,
      );
      state = canvas?.state ?? checkedProject(raw, true);
      canvasImport = canvas?.summary;
    }
  } catch {
    throw damaged();
  }
  detachJobs(state);
  const fresh: string[] = [];
  const ids = new Map<string, string>();
  let missingMedia = 0;
  try {
    for (const workspace of workspaces(state)) {
      for (const card of workspace.cards) {
        const embedded = canvasImport && card.label !== DRAFT_LABEL && card.src.startsWith('data:');
        const source = card.mediaId || (embedded ? card.src : '');
        if (!source) continue;
        let id = ids.get(source);
        if (!id) {
          const blob = embedded
            ? await sourceBlob(card.src, 90_000)
            : blobs
              ? blobs.get(source)
              : isStoredId(source)
                ? await getMedia(source).catch(() => null)
                : null;
          if (blob?.size && blob.type.startsWith(card.kind + '/')) {
            id = await putMedia(blob);
            fresh.push(id);
          } else {
            // Keep the timeline and the missing card without accidentally attaching a local id.
            id = 'media-missing-' + randomId();
            missingMedia++;
          }
          ids.set(source, id);
        }
        card.mediaId = id;
      }
    }
    const project = await saveImportedProject(state);
    return { project, missingMedia, canvasImport };
  } catch (error) {
    await Promise.allSettled(fresh.map(discardImportedMedia));
    throw error;
  }
}
