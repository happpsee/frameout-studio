import { msg } from '../../i18n';
import { editorText as t } from '../editor-text';
import { waitForVideo, type VideoFailure } from '../video-event';
import {
  ALL_FORMATS,
  BlobSource,
  BufferTarget,
  CanvasSink,
  CanvasSource,
  getFirstEncodableVideoCodec,
  Input,
  Mp4OutputFormat,
  Output,
  QUALITY_HIGH,
  type InputAudioTrack,
  type InputVideoTrack,
} from 'mediabunny';
import type { Card, SoundClip } from '../../types';
import { exportSupported } from './export-support';
import {
  probeClipSound,
  SequenceAudio,
  type ClipSound,
  type ExportAudio,
  type Overlay,
} from './export-audio';
import { fadeGain, soundsBetween } from './sound-clips';
import { drawSubtitles, subtitlesAt, type PlacedSubtitle } from './subtitle-style';
import {
  cutFrames,
  frameOffsets,
  fitRect,
  objectPosition,
  TONES,
  type ExportSize,
} from './export-geometry';

export { fitRect, objectPosition, shotFrameTimes } from './export-geometry';
import type { PlannedShot } from './film-plan';

// Renders the sequence the way the preview shows it (same fit, crop and tone, videos
// from their first frame, holding the last frame) and encodes it as an MP4 with WebCodecs.
// Video shots keep their clip's own sound (see export-audio); image shots are silent.

export type ExportShot = PlannedShot;
export type { ExportSize };
type ExportResult = { blob: Blob; audio: ExportAudio };
export type { ExportAudio };
type ExportOptions = ExportSize & {
  fps?: number;
  /** Sound placed on the film, each with the video it is taken from. */
  sounds?: { clip: SoundClip; card: Card }[];
  /** Text burned into the picture, where it shows in the film. */
  subtitles?: PlacedSubtitle[];
  signal?: AbortSignal;
  onProgress?: (fraction: number) => void;
};

export class ExportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ExportError';
  }
}

type Prepared =
  | { kind: 'image'; shot: ExportShot; bitmap: ImageBitmap }
  // track is null when WebCodecs cannot decode the clip; frames then come from a <video> element.
  | {
      kind: 'video';
      shot: ExportShot;
      blob: Blob;
      input: Input;
      track: InputVideoTrack | null;
      last: number;
      sound: ClipSound;
      audio: InputAudioTrack | null;
    };
class Unreadable extends Error {}
class Undecodable extends Error {}

async function loadBlob(card: Card, signal?: AbortSignal): Promise<Blob> {
  // blob:, data: and provider https links; the latter need CORS to be readable.
  const response = await fetch(card.src, {
    signal,
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
  });
  if (!response.ok) throw new Error(String(response.status));
  return response.blob();
}

async function prepare(shot: ExportShot, signal?: AbortSignal): Promise<Prepared> {
  let blob: Blob;
  try {
    blob = await loadBlob(shot.card, signal);
  } catch {
    throw new Unreadable();
  }
  if (shot.card.kind !== 'video') {
    try {
      return { kind: 'image', shot, bitmap: await createImageBitmap(blob) };
    } catch {
      throw new Undecodable();
    }
  }
  const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new Undecodable();
    const last = Math.max(0, (await input.computeDuration()) - 0.001);
    const { track: audio, sound } = await probeClipSound(input);
    return {
      kind: 'video',
      shot,
      blob,
      input,
      track: (await track.canDecode()) ? track : null,
      last,
      sound,
      audio,
    };
  } catch {
    input.dispose();
    throw new Undecodable();
  }
}

type SoundSource = { input: Input | null; track: InputAudioTrack | null; sound: ClipSound };
/** Opens each video that film sound clips take sound from; one that can't be read stays silent. */
async function openSounds(cards: Card[], signal?: AbortSignal) {
  const sources = new Map<string, SoundSource>();
  for (const card of cards) {
    if (sources.has(card.id)) continue;
    try {
      const input = new Input({
        source: new BlobSource(await loadBlob(card, signal)),
        formats: ALL_FORMATS,
      });
      sources.set(card.id, { input, ...(await probeClipSound(input)) });
    } catch {
      sources.set(card.id, { input: null, track: null, sound: 'undecodable' });
    }
  }
  return sources;
}

/** Where each film sound clip falls in the shot spanning `start` to `end` seconds of the film. */
function soundOverlays(
  sounds: { clip: SoundClip; card: Card }[],
  sources: Map<string, SoundSource>,
  start: number,
  end: number,
): Overlay[] {
  return soundsBetween(
    sounds.map(item => item.clip),
    start,
    end,
  ).map(part => {
    const card = sounds.find(item => item.clip.id === part.clip.id)!.card;
    const source = sources.get(card.id);
    return {
      name: msg(`${card.name} 的声音`, `Audio from ${card.name}`),
      track: source?.sound === 'ok' ? source.track : null,
      offset: part.offset,
      from: part.from,
      length: part.length,
      mode: part.clip.mode,
      volume: part.clip.volume,
      into: part.into,
      clipLength: part.clip.length,
      fadeIn: part.clip.fadeIn ?? 0,
      fadeOut: part.clip.fadeOut ?? 0,
    };
  });
}

const cancelled = () => new DOMException(t('已取消导出'), 'AbortError');

function videoFailure(reason: VideoFailure) {
  if (reason === 'cancelled') return cancelled();
  if (reason === 'timeout')
    return new ExportError(
      msg('导出时读取视频超时，请重试', 'Video decoding timed out during export. Please retry.'),
    );
  return new Undecodable();
}

/** Seeks a <video> element to each time; slower than WebCodecs but plays whatever the preview plays. */
async function* elementFrames(
  blob: Blob,
  times: number[],
  signal?: AbortSignal,
): AsyncGenerator<HTMLVideoElement> {
  if (signal?.aborted) throw cancelled();
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  const url = URL.createObjectURL(blob);
  try {
    await waitForVideo(video, { src: url }, videoFailure, signal);
    for (const time of times) {
      if (Math.abs(video.currentTime - time) > 0.0005)
        await waitForVideo(video, { currentTime: time }, videoFailure, signal);
      if (signal?.aborted) throw cancelled();
      yield video;
    }
  } finally {
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url);
  }
}

function preparationError(unreadable: string[], undecodable: string[]): ExportError {
  const reasons = [
    unreadable.length &&
      msg(
        `${unreadable.join('、')} 的素材无法读取，供应商临时链接可能已过期或不允许读取，请下载后重新导入`,
        `Cannot read ${unreadable.join(', ')}. The provider links may have expired or blocked access. Download the media and import it again.`,
      ),
    undecodable.length &&
      msg(
        `${undecodable.join('、')} 的格式无法解码，请转成 MP4（H.264）后重新导入`,
        `Cannot decode ${undecodable.join(', ')}. Convert the media to H.264 MP4 and import it again.`,
      ),
  ].filter(Boolean);
  return new ExportError(msg(reasons.join('；') + '。', reasons.join(' ')));
}

/**
 * Draws each shot's frames onto the canvas and hands them to the encoder, fading toward black
 * where the shot fades. `written` counts the frames so far, which the sound follows.
 */
function frameWriter({
  shots,
  subtitles,
  canvas,
  source,
  fps,
  signal,
  onProgress,
}: {
  shots: ExportShot[];
  subtitles: PlacedSubtitle[];
  canvas: HTMLCanvasElement;
  source: CanvasSource;
  fps: number;
  signal?: AbortSignal;
  onProgress?: (fraction: number) => void;
}) {
  const { width, height } = canvas;
  const context = canvas.getContext('2d')!;
  const cuts = cutFrames(shots, fps);
  const total = cuts.at(-1)?.end ?? 0;
  let written = 0;

  /** Draws a frame over black; `alpha` below 1 fades it toward black. */
  const draw = (image: CanvasImageSource, size: ExportSize, card: Card, alpha = 1) => {
    context.filter = 'none';
    context.globalAlpha = 1;
    context.fillStyle = '#000';
    context.fillRect(0, 0, width, height);
    context.filter = TONES[card.tone ?? ''] ?? 'none';
    context.globalAlpha = alpha;
    const rect = fitRect(
      size,
      { width, height },
      card.provider ? 'contain' : 'cover',
      objectPosition(card.crop),
    );
    context.drawImage(image, rect.x, rect.y, rect.width, rect.height);
  };
  const add = async () => {
    if (signal?.aborted) throw cancelled();
    drawSubtitles(context, subtitlesAt(subtitles, written / fps), width, height);
    await source.add(written / fps, 1 / fps);
    if (signal?.aborted) throw cancelled();
    written++;
    if (written % 10 === 0 || written === total) onProgress?.(written / total);
  };

  const frames = async (item: Prepared, cutIndex: number) => {
    const cut = cuts[cutIndex];
    const times = frameOffsets(cut.end - cut.start, fps);
    const fade = { length: item.shot.duration, ...item.shot };
    const alpha = (index: number) => fadeGain(fade, times[index]);
    if (item.kind === 'image') {
      for (let index = 0; index < times.length; index++) {
        draw(item.bitmap, item.bitmap, item.shot.card, alpha(index));
        await add();
      }
      return;
    }
    let index = 0;
    // From where the shot starts in its clip; past the clip's end the last frame is held, as in the preview.
    const clipTimes = times.map(time => Math.min(item.shot.from + time, item.last));
    if (!item.track) {
      for await (const video of elementFrames(item.blob, clipTimes, signal)) {
        draw(
          video,
          { width: video.videoWidth, height: video.videoHeight },
          item.shot.card,
          alpha(index++),
        );
        await add();
      }
      return;
    }
    const sink = new CanvasSink(item.track, { poolSize: 2 });
    let previous: HTMLCanvasElement | OffscreenCanvas | null = null;
    for await (const frame of sink.canvasesAtTimestamps(clipTimes)) {
      const image: HTMLCanvasElement | OffscreenCanvas | null = frame?.canvas ?? previous;
      if (image) {
        draw(image, image, item.shot.card, alpha(index));
        previous = image;
      } else {
        context.fillStyle = '#000';
        context.fillRect(0, 0, width, height);
      }
      index++;
      await add();
    }
  };

  return { frames, written: () => written };
}

export async function exportSequence(
  shots: ExportShot[],
  { width, height, fps = 30, signal, onProgress, sounds = [], subtitles = [] }: ExportOptions,
): Promise<ExportResult> {
  if (signal?.aborted) throw cancelled();
  if (!shots.length) throw new ExportError(t('成片里还没有可导出的镜头'));
  if (!exportSupported())
    throw new ExportError(t('当前浏览器不支持视频编码，请使用最新版 Chrome、Edge 或桌面版'));
  const codec = await getFirstEncodableVideoCodec(['avc', 'hevc', 'vp9', 'av1'], { width, height });
  if (!codec)
    throw new ExportError(
      msg(
        `当前设备无法编码 ${width}×${height} 的视频，请换一个清晰度`,
        `This device cannot encode ${width}×${height} video. Choose another resolution.`,
      ),
    );

  // Read every shot before encoding so a broken link fails fast, naming the shots.
  const prepared: Prepared[] = [];
  const unreadable: string[] = [];
  const undecodable: string[] = [];
  const settled = await Promise.allSettled(shots.map(shot => prepare(shot, signal)));
  settled.forEach((result, index) => {
    if (result.status === 'fulfilled') prepared.push(result.value);
    else
      (result.reason instanceof Undecodable ? undecodable : unreadable).push(
        shots[index].card.name,
      );
  });
  const soundSources = await openSounds(
    sounds.map(item => item.card),
    signal,
  );
  const release = () => {
    prepared.forEach(item => {
      if (item.kind === 'image') item.bitmap.close();
      else item.input.dispose();
    });
    soundSources.forEach(source => source.input?.dispose());
  };
  if (signal?.aborted) {
    release();
    throw cancelled();
  }
  if (unreadable.length || undecodable.length) {
    release();
    throw preparationError(unreadable, undecodable);
  }

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const output = new Output({
    format: new Mp4OutputFormat({ fastStart: 'in-memory' }),
    target: new BufferTarget(),
  });
  const source = new CanvasSource(canvas, { codec, bitrate: QUALITY_HIGH, keyFrameInterval: 2 });
  output.addVideoTrack(source, { frameRate: fps });
  const writer = frameWriter({ shots, subtitles, canvas, source, fps, signal, onProgress });
  try {
    const { audio, kind: audioKind } = await SequenceAudio.attach(output, [
      ...prepared.map(item => (item.kind === 'video' ? item.sound : 'none')),
      ...[...soundSources.values()].map(source => source.sound),
    ]);
    await output.start();
    for (const [index, item] of prepared.entries()) {
      const start = writer.written() / fps;
      await writer.frames(item, index);
      // The shot's sound follows its frames and spans exactly them.
      await audio?.write(
        item.kind === 'video'
          ? {
              name: item.shot.card.name,
              track: item.audio,
              sound: item.sound,
              from: item.shot.from,
              volume: item.shot.volume,
              fade: {
                length: item.shot.duration,
                fadeIn: item.shot.fadeIn,
                fadeOut: item.shot.fadeOut,
              },
            }
          : { name: item.shot.card.name, track: null, sound: 'none' },
        start,
        writer.written() / fps,
        signal,
        soundOverlays(sounds, soundSources, start, writer.written() / fps),
      );
    }
    await output.finalize();
    return {
      blob: new Blob([output.target.buffer!], { type: 'video/mp4' }),
      audio:
        audioKind === 'kept' ? { kind: 'kept', silent: audio?.silent ?? [] } : { kind: audioKind },
    };
  } catch (error) {
    if (output.state !== 'finalized' && output.state !== 'canceled')
      await output.cancel().catch(() => {});
    throw error;
  } finally {
    release();
  }
}
