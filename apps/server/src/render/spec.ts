// What a caller asks to render: clips in order, background music, subtitles. Read strictly, so
// nothing a caller sends reaches ffmpeg except numbers and the files it owns.
import { RelayError } from '../relay.ts';

export type Source = { task: string } | { file: string };
export interface Clip {
  source: Source;
  /** Seconds into the source; a picture is held for `duration` instead. */
  start: number;
  end?: number;
  duration?: number;
  fadeIn: number;
  fadeOut: number;
  volume: number;
}
/** Timeline excerpts prepared by the project route only. No client-supplied file paths. */
export interface Overlay {
  source: Source;
  from: number;
  at: number;
  length: number;
  volume: number;
  fadeIn: number;
  fadeOut: number;
  replace: boolean;
}

export interface RenderSpec {
  overlays?: Overlay[];
  /** Private media snapshots, removed when the project render ends. */
  stagedFiles?: string[];
  width: number;
  height: number;
  fps: number;
  clips: Clip[];
  music?: { source: Source; volume: number; fadeIn: number; fadeOut: number };
  subtitles: { start: number; end: number; text: string }[];
  burnSubtitles: boolean;
}

const invalid = (message: string) => new RelayError(400, 'INVALID_REQUEST', message);
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const ID = /^[\w-]{1,64}$/;

function number(
  value: unknown,
  name: string,
  fallback: number | undefined,
  min: number,
  max: number,
) {
  if (value === undefined && fallback !== undefined) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max)
    throw invalid(`${name} 应是 ${min} 到 ${max} 之间的数`);
  return value;
}
const optional = (value: unknown, name: string, max: number) =>
  value === undefined ? undefined : number(value, name, undefined, 0, max);

function source(value: unknown): Source {
  if (isObject(value) && typeof value.task === 'string' && ID.test(value.task))
    return { task: value.task };
  if (isObject(value) && typeof value.file === 'string' && ID.test(value.file))
    return { file: value.file };
  throw invalid('素材要写成 {"task": 任务 ID} 或 {"file": 文件 ID}');
}

export function readSpec(body: unknown): RenderSpec {
  if (
    !isObject(body) ||
    !Array.isArray(body.clips) ||
    !body.clips.length ||
    body.clips.length > 200
  )
    throw invalid('clips 应是 1 到 200 个片段');
  const even = (value: number) => Math.round(value / 2) * 2;
  const clips = body.clips.map((raw: unknown, i): Clip => {
    if (!isObject(raw)) throw invalid(`第 ${i + 1} 个片段格式不正确`);
    const start = number(raw.start, 'start', 0, 0, 36_000);
    const end = optional(raw.end, 'end', 36_000);
    if (end !== undefined && end <= start) throw invalid(`第 ${i + 1} 个片段 end 要大于 start`);
    return {
      source: source(raw.source),
      start,
      ...(end === undefined ? {} : { end }),
      ...(raw.duration === undefined
        ? {}
        : { duration: number(raw.duration, 'duration', undefined, 0.1, 600) }),
      fadeIn: number(raw.fadeIn, 'fadeIn', 0, 0, 10),
      fadeOut: number(raw.fadeOut, 'fadeOut', 0, 0, 10),
      volume: number(raw.volume, 'volume', 1, 0, 4),
    };
  });
  const music = body.music;
  const subtitles = body.subtitles ?? [];
  if (!Array.isArray(subtitles) || subtitles.length > 2000) throw invalid('subtitles 格式不正确');
  return {
    width: even(number(body.width, 'width', 1280, 160, 3840)),
    height: even(number(body.height, 'height', 720, 160, 3840)),
    fps: number(body.fps, 'fps', 30, 1, 60),
    clips,
    ...(music === undefined
      ? {}
      : isObject(music)
        ? {
            music: {
              source: source(music.source),
              volume: number(music.volume, 'music.volume', 0.3, 0, 4),
              fadeIn: number(music.fadeIn, 'music.fadeIn', 0, 0, 30),
              fadeOut: number(music.fadeOut, 'music.fadeOut', 0, 0, 30),
            },
          }
        : (() => {
            throw invalid('music 格式不正确');
          })()),
    subtitles: subtitles.map((raw: unknown) => {
      if (!isObject(raw) || typeof raw.text !== 'string' || raw.text.length > 500)
        throw invalid('字幕要有 text、start、end');
      const start = number(raw.start, 'subtitle.start', undefined, 0, 36_000);
      const end = number(raw.end, 'subtitle.end', undefined, 0, 36_000);
      if (end <= start) throw invalid('字幕 end 要大于 start');
      return { start, end, text: raw.text };
    }),
    burnSubtitles: body.burnSubtitles === true,
  };
}

/** A project render may release only private copies its shots or audio actually use. */
export function snapshotFiles(spec: RenderSpec) {
  const files = new Set<string>();
  for (const { source } of [...spec.clips, ...(spec.overlays ?? [])]) {
    if (!('file' in source)) throw invalid('项目渲染需要已保存的素材');
    files.add(source.file);
  }
  return files;
}
