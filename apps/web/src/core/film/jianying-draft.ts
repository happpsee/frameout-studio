// The film as a 剪映 draft: its media files and JSON, ready for the desktop app to put into
// 剪映's draft folder. Cuts, volumes, fades and subtitles follow the film's timeline.
import { msg } from '../../i18n';
import type { Card, ProjectState } from '../../types';
import { wavBytes } from '../agent/media-data';
import { readCardMedia } from '../project/project-backup';
import { loadExportPreferences, SIZES } from './export-preferences';
import { filmPlan } from './film-plan';
import { draftContent, type DraftMedia, type DraftShot, type DraftSound } from './jianying-json';
import { metaInfo } from './jianying-template';

const RATE = 44_100;
const EXTENSIONS: Record<string, string> = {
  'video/mp4': 'mp4',
  'video/quicktime': 'mov',
  'video/webm': 'webm',
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
};

type Span = { start: number; end: number };

/** Length and size of a media file, read the way the page plays it. */
async function probe(blob: Blob, kind: Card['kind']) {
  if (kind === 'image') {
    const bitmap = await createImageBitmap(blob);
    const size = { duration: 0, width: bitmap.width, height: bitmap.height };
    bitmap.close();
    return size;
  }
  const url = URL.createObjectURL(blob);
  try {
    const element = document.createElement(kind === 'video' ? 'video' : 'audio');
    element.preload = 'metadata';
    element.src = url;
    await new Promise((resolve, reject) => {
      element.onloadedmetadata = resolve;
      element.onerror = () =>
        reject(new Error(msg('读不出素材的时长', 'Could not read the media duration.')));
    });
    const video = element as HTMLVideoElement;
    return {
      duration: element.duration,
      width: video.videoWidth ?? 0,
      height: video.videoHeight ?? 0,
    };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Splits a shot where a replacing sound mutes it, so the muted part has its volume at 0. */
function pieces(shot: DraftShot, muted: Span[]): DraftShot[] {
  const result: DraftShot[] = [];
  let at = shot.at;
  const end = shot.at + shot.length;
  const piece = (until: number, volume: number) => {
    if (until - at > 0.001)
      result.push({ ...shot, at, from: shot.from + at - shot.at, length: until - at, volume });
    at = until;
  };
  for (const span of muted) {
    if (span.end <= at || span.start >= end) continue;
    piece(Math.max(at, span.start), shot.volume);
    piece(Math.min(end, span.end), 0);
  }
  piece(end, shot.volume);
  return result;
}

/** The draft's files: media under media/, and the JSON 剪映 reads, by both of its names. */
export async function jianyingFiles(project: ProjectState) {
  const plan = filmPlan(project);
  if (plan.skipped || (project.sounds ?? []).some(c => !plan.sounds.some(s => s.clip.id === c.id)))
    throw new Error(
      msg('请先补齐时间线中的缺失素材', 'Restore the missing media on the timeline first.'),
    );
  const files: { name: string; data: ArrayBuffer }[] = [];
  const add = async (data: Blob, ext: string) => {
    const file = `media/${String(files.length + 1).padStart(4, '0')}.${ext}`;
    files.push({ name: file, data: await data.arrayBuffer() });
    return file;
  };
  const whole = new Map<string, DraftMedia>();
  async function media(card: Card) {
    const known = whole.get(card.id);
    if (known) return known;
    const blob = await readCardMedia(card);
    const ext = EXTENSIONS[blob.type.split(';')[0].toLowerCase()];
    if (!ext)
      throw new Error(
        msg(
          `剪映不认识「${card.name}」的格式`,
          `Jianying does not support the format of “${card.name}”.`,
        ),
      );
    const kind = card.kind === 'image' ? 'photo' : card.kind;
    const made = { file: await add(blob, ext), kind, ...(await probe(blob, card.kind)) } as const;
    whole.set(card.id, made);
    return made;
  }
  // A video's sound goes to 剪映 as a WAV of just the part used: it takes no video as audio.
  const decoded = new Map<string, Promise<AudioBuffer>>();
  async function soundOf(card: Card, from: number, length: number): Promise<DraftMedia> {
    if (!decoded.has(card.id))
      decoded.set(
        card.id,
        readCardMedia(card)
          .then(blob => blob.arrayBuffer())
          .then(data => new OfflineAudioContext(2, RATE, RATE).decodeAudioData(data)),
      );
    const context = new OfflineAudioContext(2, Math.max(1, Math.round(length * RATE)), RATE);
    const node = context.createBufferSource();
    node.buffer = await decoded.get(card.id)!;
    node.connect(context.destination);
    node.start(0, from, length);
    const wav = wavBytes(await context.startRendering());
    return {
      file: await add(new Blob([wav as BlobPart], { type: 'audio/wav' }), 'wav'),
      kind: 'audio',
      duration: length,
      width: 0,
      height: 0,
    };
  }

  const muted = plan.sounds
    .filter(s => s.clip.mode === 'replace')
    .map(({ clip }) => ({ start: clip.at, end: clip.at + clip.length }))
    .sort((a, b) => a.start - b.start);
  const shots: DraftShot[] = [];
  let at = 0;
  for (const shot of plan.shots) {
    const volume = shot.card.kind === 'video' ? shot.volume : 0;
    const placed = { media: await media(shot.card), at, from: shot.from, length: shot.duration };
    shots.push(...pieces({ ...placed, volume }, muted));
    at += shot.duration;
  }
  const sounds: DraftSound[] = [];
  for (const { clip, card } of plan.sounds) {
    // Music that starts before the film is cut at the film's start.
    const early = Math.max(0, -clip.at);
    const length = Math.min(clip.length - early, at - Math.max(0, clip.at));
    if (length <= 0) continue;
    const from = clip.from + early;
    sounds.push({
      media: card.kind === 'audio' ? await media(card) : await soundOf(card, from, length),
      at: Math.max(0, clip.at),
      from: card.kind === 'audio' ? from : 0,
      length,
      volume: clip.volume,
      fadeIn: clip.fadeIn ?? 0,
      fadeOut: clip.fadeOut ?? 0,
      music: clip.id.startsWith('music-'),
    });
  }
  const pref = loadExportPreferences();
  const content = draftContent({
    ...SIZES[pref.ratio][pref.quality],
    shots,
    sounds,
    subtitles: plan.subtitles,
  });
  const text = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).buffer;
  // 剪映 5 reads draft_content.json; later versions read draft_info.json.
  files.push(
    { name: 'draft_content.json', data: text(content) },
    { name: 'draft_info.json', data: text(content) },
    {
      name: 'draft_meta_info.json',
      data: text(metaInfo(project.title || msg('帧外成片', 'FRAMEOUT film'), content.duration)),
    },
  );
  return files;
}
