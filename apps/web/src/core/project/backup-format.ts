import { MAX_MEDIA_BYTES } from '@frameout/shared';
import { msg } from '../../i18n';
import type { ProjectState, WorkspaceSnapshot } from '../../types';
import { DRAFT_LABEL } from '../canvas/card-links';
import { FAILED_IMAGE_LABEL } from '../generation/failed-image';
import { checksum, updateCrc } from './checksum';
import { parseForeignCanvas, type CanvasImportSummary } from './foreign-canvas';
import { restoreProject } from './project';

export const MAGIC = new TextEncoder().encode('FRAMEOUT1\n');
// Magic, metadata byte length and metadata CRC-32, then UTF-8 metadata and raw media in order.
export const HEADER_LENGTH = MAGIC.length + 8;
export const MIME = /^(image|video|audio)\/[a-z0-9.+-]+(?:;[ -~]+)?$/i;
export type Resource = { type: string; bytes: number; crc: number };
export type Manifest = { project: ProjectState; media: Resource[] };
export const damaged = () =>
  new Error(
    msg(
      '工程备份不完整或格式无法识别，请重新选择文件',
      'This backup is incomplete or unreadable. Choose a different file.',
    ),
  );

export function workspaces(project: ProjectState): WorkspaceSnapshot[] {
  return [project, ...(project.checkpoints ?? []).map(version => version.state)];
}

export type RestoreProgress =
  | { phase: 'reading' | 'committing' | 'cleaning' }
  | { phase: 'checking'; completed: number; total: number }
  | { phase: 'restoring'; completed: number; total: number; name: string };

export interface RestoreOptions {
  signal?: AbortSignal;
  onProgress?: (progress: RestoreProgress) => void;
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
  { signal, onProgress }: RestoreOptions,
): Promise<{ project: ProjectState; blobs: Map<string, Blob> }> {
  if (header.byteLength !== HEADER_LENGTH) throw damaged();
  const headerView = new DataView(header);
  const length = headerView.getUint32(MAGIC.length, true);
  const start = HEADER_LENGTH + length;
  if (length > MAX_MEDIA_BYTES || start > file.size) throw damaged();
  const bytes = new Uint8Array(await file.slice(HEADER_LENGTH, start).arrayBuffer());
  signal?.throwIfAborted();
  if (~updateCrc(-1, bytes) >>> 0 !== headerView.getUint32(MAGIC.length + 4, true)) throw damaged();
  const manifest = JSON.parse(new TextDecoder().decode(bytes)) as Manifest;
  if (!Array.isArray(manifest?.media)) throw damaged();
  const project = checkedProject(manifest.project);
  let at = start;
  const blobs = new Map<string, Blob>();
  const total = file.size - start;
  if (total) onProgress?.({ phase: 'checking', completed: 0, total });
  for (const item of manifest.media) {
    signal?.throwIfAborted();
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
    const crc = await checksum(blob, signal, verified => {
      onProgress?.({ phase: 'checking', completed: at - start + verified, total });
    });
    signal?.throwIfAborted();
    if (crc !== item.crc) throw damaged();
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

export async function readBackup(file: Blob, options: RestoreOptions) {
  const { signal, onProgress } = options;
  signal?.throwIfAborted();
  onProgress?.({ phase: 'reading' });
  signal?.throwIfAborted();
  const header = await file.slice(0, HEADER_LENGTH).arrayBuffer();
  signal?.throwIfAborted();
  const signature = new Uint8Array(header);
  const portable = MAGIC.every((byte, index) => signature[index] === byte);
  let state: ProjectState;
  let canvasImport: CanvasImportSummary | undefined;
  let blobs: Map<string, Blob> | undefined;
  try {
    if (portable) {
      const unpacked = await unpack(file, header, options);
      state = unpacked.project;
      blobs = unpacked.blobs;
    } else {
      if (file.size > MAX_MEDIA_BYTES) throw damaged();
      const text = await file.text();
      signal?.throwIfAborted();
      const raw = JSON.parse(text);
      const canvas = parseForeignCanvas(
        raw,
        'name' in file && typeof file.name === 'string' ? file.name : undefined,
      );
      state = canvas?.state ?? checkedProject(raw, true);
      canvasImport = canvas?.summary;
    }
  } catch {
    signal?.throwIfAborted();
    throw damaged();
  }
  signal?.throwIfAborted();
  detachJobs(state);
  return { state, blobs, canvasImport };
}
