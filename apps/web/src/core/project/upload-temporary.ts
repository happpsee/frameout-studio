import type { ProjectIndexEntry } from '@frameout/shared';
import { msg } from '../../i18n';
import type { Card, ProjectCheckpoint, ProjectState, WorkspaceSnapshot } from '../../types';
import { DRAFT_LABEL } from '../canvas/card-links';
import { checksum, updateCrc } from './checksum';
import { temporaryResult } from './media-source';
import { PENDING_MEDIA } from './project';

type Source = { state: ProjectState; project: string; checkpoints?: string };

const hex = (value: number) => (value >>> 0).toString(16).padStart(8, '0');

// A retried create must send identical project bytes, even after a reload. Use the project's
// stable ID, the result's slot in this copy and its checksum. The server compares all bytes.
async function mediaId(project: string, slot: number, blob: Blob) {
  const prefix = /^[a-f0-9]{16}$/.test(project)
    ? project
    : hex(updateCrc(-1, new TextEncoder().encode(project))).padStart(16, '0');
  return 'media-' + prefix + hex(slot) + hex(await checksum(blob));
}

function finished(card: Card) {
  return card.label !== DRAFT_LABEL && (!card.job || card.job.status === 'succeeded');
}

/** Edit only the outgoing copies, preserving extension fields and the layout of versions. */
export async function copyTemporaryResults(
  source: Source,
  entry: ProjectIndexEntry,
  files: Map<string, Blob>,
  selected: boolean,
  title: string,
) {
  const raw: ProjectState = JSON.parse(source.project);
  const versions: ProjectCheckpoint[] =
    raw.checkpoints ?? (source.checkpoints ? JSON.parse(source.checkpoints) : []);
  const links = new Set<string>();
  const requests = new Map<string, { kind: Card['kind']; mediaId?: string }>();

  function inspect(canvas: WorkspaceSnapshot, restored?: WorkspaceSnapshot) {
    for (const card of canvas.cards) {
      if (!card?.remoteTemporary) continue;
      // Never download a reference that the loader dropped as unsafe or malformed.
      if (card.remoteTemporary !== true || restored?.cards.length !== canvas.cards.length)
        throw new Error('Invalid canvas');
      if (card.src) links.add(card.src);
      if (card.poster && !card.poster.startsWith('data:image/')) links.add(card.poster);
      if (card.mediaId || !finished(card)) continue;
      if (!selected || !['image', 'video', 'audio'].includes(card.kind))
        throw new Error('Invalid selection');
      const other = requests.get(card.src);
      if (other && other.kind !== card.kind) throw new Error('Conflicting media types');
      requests.set(card.src, { kind: card.kind });
    }
  }

  // Old versions can reuse the same expiring link without the flag. They can only reuse the
  // copy made above, never trigger a new request. The canvas regenerates missing thumbnails.
  function rewrite(canvas: WorkspaceSnapshot) {
    let changed = false;
    for (const card of canvas.cards) {
      if (!card) continue;
      if (card.poster && links.has(card.poster)) {
        delete card.poster;
        changed = true;
      }
      if (!card.remoteTemporary && !links.has(card.src)) continue;
      if (!card.mediaId && finished(card)) {
        const copy = requests.get(card.src);
        if (!copy?.mediaId || card.kind !== copy.kind) throw new Error('Invalid reference');
        card.mediaId = copy.mediaId;
      }
      card.src = card.mediaId ? '' : PENDING_MEDIA;
      delete card.remoteTemporary;
      changed = true;
    }
    return changed;
  }

  try {
    inspect(raw, source.state);
    for (const [i, version] of versions.entries()) {
      const restored = source.state.checkpoints?.[i];
      inspect(version.state, restored?.id === version.id ? restored.state : undefined);
    }
    let slot = 0;
    for (const [src, result] of requests) {
      const blob = await temporaryResult(src, result.kind);
      const id = await mediaId(entry.id, slot++, blob);
      if (files.has(id)) throw new Error('Duplicate media ID');
      files.set(id, blob);
      result.mediaId = id;
    }
    if (typeof entry.coverSrc === 'string' && links.has(entry.coverSrc)) {
      const cover = requests.get(entry.coverSrc);
      if (cover?.mediaId && cover.kind !== 'audio') {
        entry.coverMediaId = cover.mediaId;
        entry.coverKind = cover.kind;
      } else if (!entry.coverMediaId) delete entry.coverKind;
      delete entry.coverSrc;
    }
    const changed = rewrite(raw);
    let changedHistory = false;
    for (const version of versions) if (rewrite(version.state)) changedHistory = true;
    if (changed || (changedHistory && raw.checkpoints)) source.project = JSON.stringify(raw);
    if (changedHistory && !raw.checkpoints) source.checkpoints = JSON.stringify(versions);
  } catch (cause) {
    throw new Error(
      msg(
        `「${title}」的临时素材无法复制。请检查链接是否有效、文件是否超过 100 MB，再重新选择项目上传。`,
        `Could not copy temporary media in “${title}”. Check that the links work and each file is at most 100 MB, then select the project and retry.`,
      ),
      { cause },
    );
  }
}
