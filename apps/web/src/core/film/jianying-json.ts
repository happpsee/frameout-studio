// The JSON of a 剪映 draft: one picture track, sound tracks, a subtitle track. Field names and
// fixed values follow pyJianYingDraft (Apache-2.0, Copyright 2024 Gary Guan), which documents
// the format 剪映 reads; nothing else of it is used. Times in a draft are whole microseconds.
import { JIANYING_DRAFT_ROOT } from '@frameout/shared';
import type { PlacedSubtitle } from './subtitle-style';
import { contentTemplate } from './jianying-template';

/** A file in the draft's media folder, as 剪映 must be told about it. */
export type DraftMedia = {
  /** Under the draft folder, e.g. media/0001.mp4. */
  file: string;
  kind: 'video' | 'photo' | 'audio';
  /** Seconds; ignored for photos. */
  duration: number;
  width: number;
  height: number;
};
/** Seconds: where on the film, where in the media, how long. */
type Placed = { media: DraftMedia; at: number; from: number; length: number; volume: number };
export type DraftShot = Placed;
export type DraftSound = Placed & { fadeIn: number; fadeOut: number; music: boolean };

const us = (seconds: number) => Math.round(seconds * 1e6);
const PHOTO_US = 10_800_000_000;
const HDR = { intensity: 1, mode: 1, nits: 1000 };
const hex = () => crypto.randomUUID().replace(/-/g, '');
const path = (media: DraftMedia) => `${JIANYING_DRAFT_ROOT}/${media.file}`;
const base = (media: DraftMedia) => media.file.split('/').pop()!;

const CROP = {
  upper_left_x: 0,
  upper_left_y: 0,
  upper_right_x: 1,
  upper_right_y: 0,
  lower_left_x: 0,
  lower_left_y: 1,
  lower_right_x: 1,
  lower_right_y: 1,
};
const clip = (y = 0) => ({
  alpha: 1,
  flip: { horizontal: false, vertical: false },
  rotation: 0,
  scale: { x: 1, y: 1 },
  transform: { x: 0, y },
});
const SEGMENT = {
  enable_adjust: true,
  enable_color_correct_adjust: false,
  enable_color_curves: true,
  enable_color_match_adjust: false,
  enable_color_wheels: true,
  enable_lut: true,
  enable_smart_color_adjust: false,
  last_nonzero_volume: 1,
  reverse: false,
  track_attribute: 0,
  track_render_index: 0,
  visible: true,
  common_keyframes: [],
  keyframe_refs: [],
  speed: 1,
  is_tone_modify: false,
};

/** Builds draft_content.json's content; `materials` lists are filled as segments are made. */
function builder() {
  const materials: Record<string, object[]> = {
    videos: [],
    audios: [],
    speeds: [],
    audio_fades: [],
    texts: [],
  };
  const ids = new Map<DraftMedia, string>();
  const speed = () => {
    const id = hex();
    materials.speeds.push({ curve_speed: null, id, mode: 0, speed: 1, type: 'speed' });
    return id;
  };
  function material(media: DraftMedia) {
    let id = ids.get(media);
    if (id) return id;
    id = hex();
    ids.set(media, id);
    if (media.kind === 'audio')
      materials.audios.push({
        app_id: 0,
        category_id: '',
        category_name: 'local',
        check_flag: 3,
        copyright_limit_type: 'none',
        duration: us(media.duration),
        effect_id: '',
        formula_id: '',
        id,
        local_material_id: id,
        music_id: id,
        name: base(media),
        path: path(media),
        source_platform: 0,
        type: 'extract_music',
        wave_points: [],
      });
    else
      materials.videos.push({
        audio_fade: null,
        category_id: '',
        category_name: 'local',
        check_flag: 63487,
        crop: CROP,
        crop_ratio: 'free',
        crop_scale: 1,
        duration: media.kind === 'photo' ? PHOTO_US : us(media.duration),
        height: media.height,
        id,
        local_material_id: '',
        material_id: id,
        material_name: base(media),
        media_path: '',
        path: path(media),
        type: media.kind,
        width: media.width,
      });
    return id;
  }
  /** A segment of `item`, kept inside its media; null when nothing of it is left. */
  function segment(item: Placed, refs: string[] = []) {
    const start = us(item.from);
    const room = item.media.kind === 'photo' ? Infinity : us(item.media.duration) - start;
    const duration = Math.min(us(item.length), room);
    if (duration <= 0) return null;
    const range = { start, duration };
    return {
      ...SEGMENT,
      id: hex(),
      material_id: material(item.media),
      target_timerange: { start: us(item.at), duration },
      source_timerange: range,
      volume: item.volume,
      extra_material_refs: [speed(), ...refs],
    };
  }
  return { materials, segment };
}

type Segment = { target_timerange: { start: number; duration: number } };
type Track = { type: 'video' | 'audio' | 'text'; name: string; segments: Segment[] };

/** Sounds on as few tracks as they fit without overlapping; music apart from the rest. */
function soundTracks(sounds: DraftSound[], make: (sound: DraftSound) => Segment | null): Track[] {
  const tracks: (Track & { music: boolean; end: number })[] = [];
  for (const sound of [...sounds].sort((a, b) => a.at - b.at)) {
    const made = make(sound);
    if (!made) continue;
    let track = tracks.find(t => t.music === sound.music && t.end <= us(sound.at));
    if (!track) {
      const count = tracks.filter(t => t.music === sound.music).length + 1;
      track = {
        type: 'audio',
        name: (sound.music ? '配乐 ' : '声音 ') + count,
        segments: [],
        music: sound.music,
        end: 0,
      };
      tracks.push(track);
    }
    track.segments.push(made);
    track.end = us(sound.at) + us(sound.length);
  }
  return tracks.map(({ type, name, segments }) => ({ type, name, segments }));
}

function subtitleMaterial(text: string) {
  const content = {
    styles: [
      {
        fill: {
          alpha: 1,
          content: { render_type: 'solid', solid: { alpha: 1, color: [1, 1, 1] } },
        },
        range: [0, [...text].length],
        size: 5,
        bold: false,
        italic: false,
        underline: false,
        strokes: [],
      },
    ],
    text,
  };
  return {
    id: hex(),
    content: JSON.stringify(content),
    typesetting: 0,
    alignment: 1,
    letter_spacing: 0,
    line_spacing: 0.02,
    line_feed: 1,
    line_max_width: 0.82,
    force_apply_line_max_width: false,
    check_flag: 7,
    type: 'subtitle',
    global_alpha: 1,
  };
}

/** draft_content.json for these shots, sounds and subtitles on a `width`×`height` canvas. */
export function draftContent(o: {
  width: number;
  height: number;
  shots: DraftShot[];
  sounds: DraftSound[];
  subtitles: PlacedSubtitle[];
}) {
  const { materials, segment } = builder();
  const picture: Track = {
    type: 'video',
    name: '画面',
    segments: o.shots.flatMap(shot => segment(shot) ?? []),
  };
  const sounds = soundTracks(o.sounds, sound => {
    const fade =
      sound.fadeIn || sound.fadeOut
        ? {
            id: hex(),
            fade_in_duration: us(sound.fadeIn),
            fade_out_duration: us(sound.fadeOut),
            fade_type: 0,
            type: 'audio_fade',
          }
        : null;
    const made = segment(sound, fade ? [fade.id] : []);
    if (made && fade) materials.audio_fades.push(fade);
    return made && { ...made, clip: null, hdr_settings: null };
  });
  const subtitles: Track = {
    type: 'text',
    name: '字幕',
    segments: o.subtitles.map(line => {
      const text = subtitleMaterial(line.text);
      materials.texts.push(text);
      return {
        ...SEGMENT,
        id: hex(),
        material_id: text.id,
        target_timerange: { start: us(line.at), duration: us(line.length) },
        source_timerange: null,
        volume: 1,
        extra_material_refs: [],
        clip: clip(-0.8),
        uniform_scale: { on: true, value: 1 },
      };
    }),
  };
  const tracks = [picture, ...sounds, ...(subtitles.segments.length ? [subtitles] : [])].map(
    (track, index) => ({
      attribute: 0,
      flag: 0,
      id: hex(),
      is_default_name: false,
      name: track.name,
      type: track.type,
      segments: track.segments.map(item => ({
        ...(track.type === 'video'
          ? { clip: clip(), uniform_scale: { on: true, value: 1 }, hdr_settings: HDR }
          : {}),
        ...item,
        render_index: index,
      })),
    }),
  );
  const duration = Math.max(
    0,
    ...tracks.flatMap(track =>
      track.segments.map(({ target_timerange: t }) => t.start + t.duration),
    ),
  );
  return {
    ...contentTemplate(materials),
    canvas_config: { width: o.width, height: o.height, ratio: 'original' },
    duration,
    tracks,
  };
}
