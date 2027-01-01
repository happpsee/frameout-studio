import {
  MAGIC,
  HEADER_LENGTH,
  MIME,
  damaged,
  workspaces,
  readBackup,
  portableProject,
  type Resource,
  type Manifest,
  type RestoreOptions,
} from './backup-format';
export type { RestoreProgress } from './backup-format';
import { completeFile } from './complete-file';
import { checksum, updateCrc } from './checksum';
import { MAX_MEDIA_BYTES } from '@frameout/shared';
import { msg } from '../../i18n';
import type { Card, ProjectState, WorkspaceSnapshot } from '../../types';
import { DRAFT_LABEL } from '../canvas/card-links';
import { discardImportedMedia, getMedia, putMedia } from './media-store';
import { fetchMediaSource, MEDIA_TIMEOUT } from './media-source';
import { MISSING_MEDIA, serializeProject } from './project';
import { UnconfirmedIndexSave } from './desktop-storage';
import { saveImportedProject } from './projects';
import { randomId } from './random-id';

export const PROJECT_BACKUP_ACCEPT = '.frameout,.json';
function isStoredId(value: unknown): value is string {
  // Imported JSON cannot use internal project, settings or index keys as media ids.
  return typeof value === 'string' && /^media-[a-z0-9_-]{1,115}$/i.test(value);
}

async function sourceBlob(src: string, timeoutMs: number, signal?: AbortSignal): Promise<Blob> {
  if (!/^(?:blob:|data:(?:image|audio|video)\/|https:\/\/|\/?assets\/)/i.test(src)) throw damaged();
  const timeout = AbortSignal.timeout(timeoutMs);
  async function read(signal: AbortSignal) {
    const response = await fetchMediaSource(src, signal);
    if (!completeFile(response)) {
      void response.body?.cancel().catch(() => {});
      throw damaged();
    }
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
      blob = await sourceBlob(card.src, MEDIA_TIMEOUT, signal);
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

// A card can have different pictures in different versions. Only the exact image ID can
// move an annotation. Older backups may have kept the original ID without a matching file.
function remapCritiques(copy: ProjectState, resolve: (id: string) => string | undefined) {
  for (const turn of copy.director?.turns ?? []) {
    for (const region of turn.regions ?? []) {
      if (region.mediaId) region.mediaId = resolve(region.mediaId) ?? region.mediaId;
    }
  }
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
  remapCritiques(manifest.project, id => {
    // A dangling reference from imported JSON must not collide with a new archive slot.
    return refs.get('stored:' + id) ?? (id.startsWith('asset-') ? 'unavailable-' + id : undefined);
  });
  try {
    portableProject(manifest, project);
  } catch (cause) {
    throw new Error(
      msg(
        '无法备份完整工程，请检查当前画布和历史版本中的素材、文本与镜头',
        'Could not back up the entire project. Check the media, notes and shots in the canvas and saved versions.',
      ),
      { cause },
    );
  }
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

// Only an absent file warrants a placeholder. A failed read must roll back the new copy
// so retrying the JSON can still restore the original media, including earlier versions.
async function readLayoutMedia(id: string, name: string, signal?: AbortSignal) {
  if (!isStoredId(id)) return null;
  try {
    return await getMedia(id, signal);
  } catch (cause) {
    signal?.throwIfAborted();
    throw new Error(
      msg(
        `读取素材「${name}」失败，未创建新项目。请检查存储后重试。`,
        `Could not read “${name}”. No project was created. Check your storage and try again.`,
      ),
      { cause },
    );
  }
}

export async function importProjectBackup(file: Blob, options: RestoreOptions = {}) {
  const { signal, onProgress } = options;
  const { state, blobs, canvasImport } = await readBackup(file, options);
  signal?.throwIfAborted();
  // Restore each source once, including those shared with previous versions.
  const sources = new Map<string, Card[]>();
  for (const workspace of workspaces(state)) {
    for (const card of workspace.cards) {
      const embedded = canvasImport && card.label !== DRAFT_LABEL && card.src.startsWith('data:');
      const source = card.mediaId || (embedded ? card.src : '');
      if (!source) continue;
      const cards = sources.get(source);
      if (cards) cards.push(card);
      else sources.set(source, [card]);
    }
  }
  const fresh: string[] = [];
  const images = new Map<string, string>();
  let missingMedia = 0;
  let completed = 0;
  let committing = false;
  try {
    for (const [source, cards] of sources) {
      const card = cards[0];
      onProgress?.({ phase: 'restoring', completed, total: sources.size, name: card.name });
      signal?.throwIfAborted();
      const blob = !card.mediaId
        ? await sourceBlob(source, MEDIA_TIMEOUT, signal)
        : blobs
          ? blobs.get(source)
          : await readLayoutMedia(source, card.name, signal);
      signal?.throwIfAborted();
      let id: string;
      if (blob?.size && blob.type.startsWith(card.kind + '/')) {
        // A write already in progress must finish so rollback also knows its fresh ID.
        id = await putMedia(blob, pending => fresh.push(pending));
        fresh.push(id);
        if (state.director && card.kind === 'image') images.set(source, id);
        signal?.throwIfAborted();
      } else {
        id = 'media-missing-' + randomId();
        missingMedia++;
      }
      for (const target of cards) target.mediaId = id;
      completed++;
    }
    signal?.throwIfAborted();
    remapCritiques(state, id => images.get(id));
    // From this point the new project can own the media. Only a failed commit may undo it.
    committing = true;
    onProgress?.({ phase: 'committing' });
    const project = await saveImportedProject(state);
    return { project, missingMedia, canvasImport };
  } catch (error) {
    if (error instanceof UnconfirmedIndexSave) throw error;
    if (fresh.length) {
      const rollback = Promise.allSettled(fresh.map(discardImportedMedia));
      onProgress?.({ phase: 'cleaning' });
      const results = await rollback;
      if (results.some(result => result.status === 'rejected'))
        throw new Error(
          msg(
            '未能清理本次恢复的全部新增素材，请检查存储。',
            'Some newly imported media could not be removed. Check your storage.',
          ),
          { cause: error },
        );
    }
    if (!committing) signal?.throwIfAborted();
    throw error;
  }
}
