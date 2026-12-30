// What 精剪 starts from: the film's clips in shot order (numbered, so they lie in the editor's
// library in the order they play), its background music and sounds, and its subtitles as an SRT
// file the editor puts on a subtitle track.
import { msg } from '../../i18n';
import type { Card, ProjectState } from '../../types';
import { soundAt } from '../film/sound-clips';
import { readCardMedia } from '../project/project-backup';

export interface FilmMaterial {
  /** Stable across openings, so a clip already in the editor is not sent again. */
  id: string;
  name: string;
  read: (signal?: AbortSignal) => Promise<Blob>;
}

const stable = (card: Card) => `frameout:${card.mediaId || card.id}`;
const extension = (card: Card, blob: Blob) =>
  blob.type.includes('png')
    ? 'png'
    : blob.type.includes('jpeg')
      ? 'jpg'
      : card.kind === 'audio'
        ? blob.type.includes('wav')
          ? 'wav'
          : 'mp3'
        : 'mp4';
const named = (card: Card, base: string) => async (signal?: AbortSignal) => {
  const blob = await readCardMedia(card, signal);
  return new File([blob], `${base}.${extension(card, blob)}`, { type: blob.type });
};

const time = (seconds: number) => {
  const ms = Math.max(0, Math.round(seconds * 1000));
  const pad = (n: number, width = 2) => String(n).padStart(width, '0');
  return `${pad(Math.floor(ms / 3_600_000))}:${pad(Math.floor(ms / 60_000) % 60)}:${pad(Math.floor(ms / 1000) % 60)},${pad(ms % 1000, 3)}`;
};

/** The film's subtitles as SRT, at the times they show in the film. */
export function filmSrt(project: Pick<ProjectState, 'subtitles' | 'sequence'>) {
  return (project.subtitles ?? [])
    .map(item => ({ ...item, start: soundAt(item, project.sequence) }))
    .sort((a, b) => a.start - b.start)
    .map(
      (item, index) =>
        `${index + 1}\n${time(item.start)} --> ${time(item.start + item.length)}\n${item.text}\n`,
    )
    .join('\n');
}

// The editor deduplicates uploads by source_material_id. Fingerprint the entire
// SRT, including timing, without copying the first lines of dialogue into that ID.
function subtitleId(srt: string) {
  // FNV-1a over the UTF-8 bytes of the file, used only for material matching.
  let hash = 0xcbf29ce484222325n;
  for (const byte of new TextEncoder().encode(srt))
    hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001b3n);
  return `frameout:subtitles:v2:${srt.length}:${hash.toString(16)}`;
}

export function filmMaterials(project: ProjectState): FilmMaterial[] {
  const byId = new Map(project.cards.map(card => [card.id, card]));
  const seen = new Set<string>();
  const items: FilmMaterial[] = [];
  const add = (card: Card | undefined, name: string) => {
    if (!card || card.missingMedia || seen.has(stable(card))) return;
    seen.add(stable(card));
    items.push({ id: stable(card), name, read: named(card, name) });
  };
  project.sequence.forEach((shot, index) => {
    const card = byId.get(shot.cardId);
    add(card, `${String(index + 1).padStart(2, '0')} ${card?.name ?? ''}`.trim());
  });
  if (project.music) add(byId.get(project.music.cardId), msg('背景音乐', 'Music'));
  for (const clip of project.sounds ?? [])
    add(byId.get(clip.cardId), `${msg('声音', 'Sound')} ${byId.get(clip.cardId)?.name ?? ''}`);
  const srt = filmSrt(project);
  if (srt) {
    items.push({
      id: subtitleId(srt),
      name: msg('字幕', 'Subtitles'),
      read: async () =>
        new File([srt], msg('字幕.srt', 'subtitles.srt'), { type: 'application/x-subrip' }),
    });
  }
  return items;
}
