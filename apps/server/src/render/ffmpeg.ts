// Turns a render spec, with its files found and measured, into one ffmpeg command: every clip
// scaled and padded to the frame, faded, given sound (silence if it has none), joined in order;
// music looped under it; subtitles as a track, or drawn into the picture when asked.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { cutFrames } from '@frameout/shared';
import type { RenderSpec } from './spec.ts';

const run = promisify(execFile);
export const FFMPEG = process.env.FRAMEOUT_FFMPEG ?? 'ffmpeg';
export const FFPROBE = process.env.FRAMEOUT_FFPROBE ?? 'ffprobe';

export interface Media {
  path: string;
  /** A picture is held still; a video or audio file is cut. */
  still: boolean;
  /** Seconds, of the whole file. Unknown for a picture. */
  duration?: number;
  hasAudio: boolean;
}

/** How long a file runs and whether it has sound, from ffprobe. */
export async function probe(path: string, mime: string): Promise<Media> {
  if (mime.startsWith('image/')) return { path, still: true, hasAudio: false };
  const { stdout } = await run(FFPROBE, [
    '-v',
    'error',
    '-show_entries',
    'format=duration:stream=codec_type',
    '-of',
    'json',
    path,
  ]);
  const info = JSON.parse(stdout) as {
    format?: { duration?: string };
    streams?: { codec_type: string }[];
  };
  return {
    path,
    still: false,
    duration: Number(info.format?.duration) || undefined,
    hasAudio: Boolean(info.streams?.some(stream => stream.codec_type === 'audio')),
  };
}

const s = (value: number) => value.toFixed(3);

/** Seconds each clip lasts in the film. */
export function clipLengths(spec: RenderSpec, media: Media[]) {
  return spec.clips.map((clip, i) => {
    const file = media[i];
    if (file.still) return clip.duration ?? 3;
    if (spec.stagedFiles && clip.duration) return clip.duration;
    const end = Math.min(clip.end ?? Infinity, file.duration ?? Infinity);
    if (!Number.isFinite(end)) throw new Error('片段时长未知，请写 end');
    return Math.max(0.1, end - clip.start);
  });
}

// Replacement clips mute the shot audio only. Other overlays, including music, keep playing.
function mixTimeline(
  sounds: NonNullable<RenderSpec['overlays']>,
  sources: Media[],
  args: string[],
  filters: string[],
  next: number,
) {
  let original = '[acat]';
  const inputs: string[] = [];
  sounds.forEach((sound, i) => {
    const { at, from, length, volume, replace, fadeIn, fadeOut } = sound;
    if (replace) {
      filters.push(`${original}volume=0:enable='between(t,${s(at)},${s(at + length)})'[mute${i}]`);
      original = `[mute${i}]`;
    }
    args.push('-ss', s(from), '-t', s(length), '-i', sources[i].path);
    const fades = [
      fadeIn ? `,afade=t=in:st=0:d=${s(fadeIn)}` : '',
      fadeOut ? `,afade=t=out:st=${s(length - fadeOut)}:d=${s(fadeOut)}` : '',
    ].join('');
    filters.push(
      `[${next + i}:a]aresample=48000,aformat=channel_layouts=stereo,asetpts=PTS-STARTPTS,` +
        `volume=${s(volume)}${fades},adelay=${Math.round(at * 1000)}:all=1[overlay${i}]`,
    );
    inputs.push(`[overlay${i}]`);
  });
  filters.push(
    `${original}${inputs.join('')}amix=inputs=${inputs.length + 1}:duration=first:normalize=0[timeline]`,
  );
  return '[timeline]';
}

export function renderArgs(
  spec: RenderSpec,
  media: Media[],
  o: { overlays?: Media[]; music?: Media; srt?: string; output: string },
) {
  const { width: w, height: h, fps } = spec;
  const lengths = clipLengths(spec, media);
  const cuts = cutFrames(
    lengths.map(duration => ({ duration })),
    fps,
  );
  const total = cuts[cuts.length - 1].end / fps;
  const args = ['-y', '-v', 'error'];
  const filters: string[] = [];
  spec.clips.forEach((clip, i) => {
    const file = media[i];
    const length = lengths[i];
    const { start, end } = cuts[i];
    const frames = end - start;
    const samples = Math.round((end / fps) * 48000) - Math.round((start / fps) * 48000);
    if (file.still) args.push('-loop', '1', '-t', s(length), '-i', file.path);
    else args.push('-ss', s(clip.start), '-t', s(length), '-i', file.path);
    const fades = [
      clip.fadeIn ? `,fade=t=in:st=0:d=${s(clip.fadeIn)}` : '',
      clip.fadeOut
        ? `,fade=t=out:st=${s(Math.max(0, length - clip.fadeOut))}:d=${s(clip.fadeOut)}`
        : '',
    ].join('');
    // A short source (or a cut rounded up by one frame) holds its last picture.
    filters.push(
      `[${i}:v]scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,` +
        `setsar=1,fps=${fps}:start_time=0:eof_action=pass,format=yuv420p,` +
        `tpad=stop_mode=clone:stop=${frames},trim=end_frame=${frames},setpts=PTS-STARTPTS${fades}[v${i}]`,
    );
    const afades = [
      clip.fadeIn ? `,afade=t=in:st=0:d=${s(clip.fadeIn)}` : '',
      clip.fadeOut
        ? `,afade=t=out:st=${s(Math.max(0, length - clip.fadeOut))}:d=${s(clip.fadeOut)}`
        : '',
    ].join('');
    filters.push(
      file.hasAudio
        ? `[${i}:a]aresample=48000,aformat=channel_layouts=stereo,volume=${clip.volume},` +
            `apad,atrim=end_sample=${samples},asetpts=PTS-STARTPTS${afades}[a${i}]`
        : `anullsrc=r=48000:cl=stereo,atrim=end_sample=${samples}[a${i}]`,
    );
  });
  const n = spec.clips.length;
  // A combined concat pads each pair to the longer stream. Join separately and
  // rebuild timestamps from frame/sample numbers so those tiny gaps cannot add up.
  filters.push(
    `${cuts.map((_, i) => `[v${i}]`).join('')}concat=n=${n}:v=1:a=0,settb=1/${fps},setpts=N[vcat]`,
    `${cuts.map((_, i) => `[a${i}]`).join('')}concat=n=${n}:v=0:a=1,asettb=1/48000,asetpts=N[acat]`,
  );
  let audio = '[acat]';
  let next = n;
  if (spec.music && o.music) {
    const m = spec.music;
    args.push('-stream_loop', '-1', '-i', o.music.path);
    const fades = [
      m.fadeIn ? `,afade=t=in:st=0:d=${s(m.fadeIn)}` : '',
      m.fadeOut ? `,afade=t=out:st=${s(Math.max(0, total - m.fadeOut))}:d=${s(m.fadeOut)}` : '',
    ].join('');
    filters.push(
      `[${next}:a]aresample=48000,aformat=channel_layouts=stereo,volume=${m.volume},` +
        `atrim=end_sample=${Math.round(total * 48000)}${fades}[music]`,
      `[acat][music]amix=inputs=2:duration=first:normalize=0[amix]`,
    );
    audio = '[amix]';
    next += 1;
  }
  if (spec.overlays?.length && o.overlays) {
    audio = mixTimeline(spec.overlays, o.overlays, args, filters, next);
    next += o.overlays.length;
  }
  let video = '[vcat]';
  if (o.srt && spec.burnSubtitles) {
    // The path is ours (a temp file), never the caller's; still quoted for the filter parser.
    filters.push(`[vcat]subtitles='${o.srt.replace(/[\\':]/g, '\\$&')}'[vsub]`);
    video = '[vsub]';
  } else if (o.srt) args.push('-i', o.srt);
  args.push('-filter_complex', filters.join(';'), '-map', video, '-map', audio);
  if (o.srt && !spec.burnSubtitles) args.push('-map', `${next}:s`, '-c:s', 'mov_text');
  args.push(
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '20',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-b:a',
    '192k',
    '-movflags',
    '+faststart',
    '-t',
    total.toFixed(6),
    o.output,
  );
  return args;
}

const time = (seconds: number) => {
  const ms = Math.round(seconds * 1000);
  const pad = (value: number, size = 2) => String(value).padStart(size, '0');
  return `${pad(Math.floor(ms / 3_600_000))}:${pad(Math.floor(ms / 60_000) % 60)}:${pad(Math.floor(ms / 1000) % 60)},${pad(ms % 1000, 3)}`;
};

export const toSrt = (subtitles: RenderSpec['subtitles']) =>
  subtitles
    .map(
      (line, i) =>
        `${i + 1}\n${time(line.start)} --> ${time(line.end)}\n${line.text.replace(/\r?\n/g, ' ')}\n`,
    )
    .join('\n');

export const ffmpeg = (args: string[]) =>
  run(FFMPEG, args, { maxBuffer: 16 * 1024 * 1024, timeout: 60 * 60_000 });
