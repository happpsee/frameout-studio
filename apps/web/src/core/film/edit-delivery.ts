import { msg } from '../../i18n';
import type { Card, ProjectState } from '../../types';
import { readCardMedia } from '../project/project-backup';
import { packFiles } from './delivery-zip';
import { loadExportPreferences, SIZES } from './export-preferences';
import { cutFrames } from './export-geometry';
import { filmPlan, type FilmPlan } from './film-plan';
import { toSrt } from './srt';

const xml = (s: string) =>
  s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/[^\t\n\r\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, '');
const prop = (name: string, value: string | number) =>
  `<property name="${name}">${xml(String(value))}</property>`;
const frame = (seconds: number) => Math.round(30 * seconds);
type Edit = { card: Card; start: number; end: number; from: number; volume: number };
type Lane = { music?: boolean; name: string; audio: boolean; edits: Edit[] };
type Span = { start: number; end: number };

// Split a shot's original sound where a replacing clip mutes it. Times are output-frame positions.
function audible(shot: Edit, muted: Span[]): Edit[] {
  const result: Edit[] = [];
  let start = shot.start;
  for (const span of muted) {
    if (span.end <= start || span.start >= shot.end) continue;
    if (span.start > start)
      result.push({ ...shot, start, end: span.start, from: shot.from + start - shot.start });
    start = Math.max(start, span.end);
  }
  if (start < shot.end) result.push({ ...shot, start, from: shot.from + start - shot.start });
  return result;
}

function tracks(plan: FilmPlan) {
  const picture: Lane = { name: msg('画面', 'Picture'), audio: false, edits: [] };
  const source: Lane = { name: msg('原声', 'Original audio'), audio: true, edits: [] };
  const overlay: Lane[] = [];
  const muted = plan.sounds
    .filter(s => s.clip.mode === 'replace')
    .map(({ clip }) => ({ start: frame(clip.at), end: frame(clip.at + clip.length) }))
    .sort((a, b) => a.start - b.start);
  const cuts = cutFrames(plan.shots, 30);
  const frames = cuts.at(-1)?.end ?? 0;
  for (const [index, shot] of plan.shots.entries()) {
    const { start, end } = cuts[index];
    const edit = { card: shot.card, start, end, from: frame(shot.from), volume: 1 };
    picture.edits.push(edit);
    if (shot.card.kind === 'video' && shot.volume > 0) {
      const audioEnd = shot.card.duration
        ? Math.min(edit.end, start + frame(shot.card.duration) - edit.from)
        : edit.end;
      source.edits.push(...audible({ ...edit, end: audioEnd, volume: shot.volume }, muted));
    }
  }
  for (const { card, clip } of [...plan.sounds].sort((a, b) => a.clip.at - b.clip.at)) {
    const start = frame(Math.max(0, clip.at));
    const end = Math.min(frames, frame(clip.at + clip.length));
    if (end <= start) continue;
    const music = clip.id.startsWith('music-');
    let lane = overlay.find(
      track => track.music === music && track.edits[track.edits.length - 1].end <= start,
    );
    if (!lane) {
      lane = {
        music,
        name: (music ? msg('配乐', 'Music') : msg('声音', 'Sound')) + ' ' + (overlay.length + 1),
        audio: true,
        edits: [],
      };
      overlay.push(lane);
    }
    lane.edits.push({
      card,
      start,
      end,
      from: frame(clip.from + Math.max(0, -clip.at)),
      volume: clip.volume,
    });
  }
  return {
    lanes: [picture, ...(source.edits.length ? [source] : []), ...overlay],
    frames,
  };
}

export function editXml(
  plan: FilmPlan,
  paths: Map<string, string>,
  size: { width: number; height: number },
) {
  const { lanes, frames } = tracks(plan);
  if (!frames || plan.skipped)
    throw new Error(msg('请先补齐成片中的镜头素材', 'Restore the missing shots before exporting.'));
  const producers: string[] = [];
  const playlists: string[] = [];
  const mix: string[] = [];
  const links = ['<track producer="background"/>'];
  for (const [i, lane] of lanes.entries()) {
    const entries: string[] = [];
    let cursor = 0;
    for (const edit of lane.edits) {
      const id = 'p' + producers.length;
      const resource = paths.get(edit.card.id);
      if (!resource)
        throw new Error(
          msg(`缺少素材「${edit.card.name}」`, `Missing media for “${edit.card.name}”.`),
        );
      const properties = [
        prop('resource', resource),
        prop('shotcut:caption', edit.card.name),
        prop('eof', 'pause'),
      ];
      if (edit.card.kind === 'image') {
        properties.push(
          prop('mlt_service', 'qimage'),
          prop('length', Math.max(edit.from + edit.end - edit.start, 15000)),
        );
      }
      const level = edit.volume > 0 ? Math.max(-100, 20 * Math.log10(edit.volume)) : -100;
      const gain =
        lane.audio && edit.volume !== 1
          ? '<filter>' +
            prop('mlt_service', 'volume') +
            prop('level', level.toFixed(3)) +
            '</filter>'
          : '';
      producers.push(`<producer id="${id}">${properties.join('')}${gain}</producer>`);
      if (edit.start > cursor) entries.push(`<blank length="${edit.start - cursor}"/>`);
      entries.push(
        `<entry producer="${id}" in="${edit.from}" out="${edit.from + edit.end - edit.start - 1}"/>`,
      );
      cursor = edit.end;
    }
    playlists.push(
      `<playlist id="track${i}">${prop(lane.audio ? 'shotcut:audio' : 'shotcut:video', 1)}${prop('shotcut:name', lane.name)}${entries.join('')}</playlist>`,
    );
    links.push(`<track producer="track${i}" hide="${lane.audio ? 'video' : 'audio'}"/>`);
    if (lane.audio)
      mix.push(
        '<transition>' +
          prop('mlt_service', 'mix') +
          prop('a_track', 0) +
          prop('b_track', i + 1) +
          prop('sum', 1) +
          prop('always_active', 1) +
          '</transition>',
      );
  }
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<mlt title="Shotcut" producer="tractor">',
    `<profile description="FRAMEOUT" width="${size.width}" height="${size.height}" progressive="1" sample_aspect_num="1" sample_aspect_den="1" display_aspect_num="${size.width}" display_aspect_den="${size.height}" frame_rate_num="30" frame_rate_den="1" colorspace="709"/>`,
    `<producer id="black" in="0" out="${frames - 1}">${prop('length', frames)}${prop('resource', '0')}${prop('mlt_service', 'color')}</producer>`,
    ...producers,
    `<playlist id="background"><entry producer="black" in="0" out="${frames - 1}"/></playlist>`,
    ...playlists,
    `<tractor id="tractor" in="0" out="${frames - 1}">${prop('shotcut', 1)}${links.join('')}${mix.join('')}</tractor></mlt>`,
  ].join('\n');
}

const extensions: Record<string, string> = {
  'video/quicktime': 'mov',
  'image/jpeg': 'jpg',
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
  'audio/x-wav': 'wav',
  'image/svg+xml': 'svg',
};

export async function editPackage(project: ProjectState) {
  const plan = filmPlan(project);
  if (
    plan.skipped ||
    (project.sounds ?? []).some(clip => !plan.sounds.some(s => s.clip.id === clip.id)) ||
    (project.music && !project.cards.some(c => c.id === project.music!.cardId && !c.missingMedia))
  )
    throw new Error(
      msg('请先补齐时间线中的缺失素材', 'Restore the missing media on the timeline first.'),
    );
  const files: { name: string; data: Blob }[] = [];
  const paths = new Map<string, string>();
  for (const { card } of [...plan.shots, ...plan.sounds]) {
    if (paths.has(card.id)) continue;
    const data = await readCardMedia(card);
    const mime = data.type.split(';')[0].toLowerCase();
    const ext = extensions[mime] || mime.split('/')[1]?.replace(/[^a-z0-9]/g, '') || 'bin';
    const name = 'media/' + String(files.length + 1).padStart(4, '0') + '.' + ext;
    paths.set(card.id, name);
    files.push({ name, data });
  }
  const pref = loadExportPreferences();
  files.push({
    name: 'edit.mlt',
    data: new Blob([editXml(plan, paths, SIZES[pref.ratio][pref.quality])]),
  });
  const duration = plan.shots.reduce((total, s) => total + s.duration, 0);
  const srt = toSrt(plan.subtitles, duration);
  if (srt) files.push({ name: 'subtitles.srt', data: new Blob([srt]) });
  files.push({
    name: 'HANDOFF.txt',
    data: new Blob([
      'Extract the entire ZIP, then open edit.mlt in Shotcut. Picture, original sound, overlays and looped music have editable tracks. Import subtitles.srt if included. Cuts are aligned to 30 fps. Recreate crop, grade, fades and subtitle styling in the editor, and review extended holds.\n\n',
      '解压整个目录后，用 Shotcut 打开 edit.mlt。画面、原声、叠加音频和循环配乐可分别编辑。字幕请从 subtitles.srt 导入（有字幕时提供）。时间线以 30 fps 对齐剪点。画面裁切、调色、字幕样式和淡入淡出需要在剪辑器中重新设置，并复核延长定格。',
    ]),
  });
  return packFiles(files);
}
