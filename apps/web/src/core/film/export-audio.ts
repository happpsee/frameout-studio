import { editorText as t } from '../editor-text';
import {
  AudioBufferSink,
  AudioBufferSource,
  getFirstEncodableAudioCodec,
  QUALITY_HIGH,
  type Input,
  type InputAudioTrack,
  type Output,
} from 'mediabunny';
import { exportAudioSupported } from './export-support';
import { fadeGain } from './sound-clips';

// The exported sound track: each video shot keeps its clip's own sound from the clip's start,
// cut to the shot's length; image shots, and the held last frame past a clip's end, are silent.
// Everything is resampled to one fixed format and written shot by shot, so only one shot's
// decoded sound is held in memory at a time.

export const AUDIO_RATE = 48000;
const AUDIO_CHANNELS = 2;

/** What a clip offers: no sound track, sound this browser can decode, or sound it cannot. */
export type ClipSound = 'none' | 'ok' | 'undecodable';
/** How the export ended up with sound. `silent` names the shots whose sound could not be read. */
export type ExportAudio =
  { kind: 'none' } | { kind: 'unsupported' } | { kind: 'kept'; silent: string[] };

/** Audio frames between two timeline positions, rounded at both ends so shots never drift apart. */
export function framesBetween(start: number, end: number, rate = AUDIO_RATE): number {
  return Math.max(0, Math.round(end * rate) - Math.round(start * rate));
}

/**
 * Where a decoded piece of a clip (starting at clip time `timestamp`, `frames` long at `rate`)
 * goes in a shot buffer `total` frames long: the frame it lands on, the frame of the piece to
 * copy from, and how many frames. Null when the piece falls outside the shot.
 */
export function placeFrames(
  timestamp: number,
  frames: number,
  rate: number,
  total: number,
): { at: number; from: number; count: number } | null {
  const start = Math.round(timestamp * rate);
  const at = Math.max(0, start);
  const from = at - start;
  const count = Math.min(frames - from, total - at);
  return count > 0 ? { at, from, count } : null;
}

/** Whether the export gets a sound track, given what each shot's clip offers. */
export function planAudio(clips: ClipSound[], canEncode: boolean): ExportAudio['kind'] {
  if (clips.every(clip => clip === 'none')) return 'none';
  if (!canEncode || !clips.includes('ok')) return 'unsupported';
  return 'kept';
}

/** Finds a clip's sound track and whether this browser can decode it. */
export async function probeClipSound(
  input: Input,
): Promise<{ track: InputAudioTrack | null; sound: ClipSound }> {
  try {
    const track = await input.getPrimaryAudioTrack();
    if (!track) return { track: null, sound: 'none' };
    if (exportAudioSupported() && (await track.canDecode())) return { track, sound: 'ok' };
    return { track: null, sound: 'undecodable' };
  } catch {
    return { track: null, sound: 'undecodable' };
  }
}

function aborted(signal?: AbortSignal) {
  if (signal?.aborted) throw new DOMException(t('已取消导出'), 'AbortError');
}

/**
 * Decodes `frames` worth of the clip's sound from second `start` into one buffer in the export
 * format.
 */
async function renderClip(track: InputAudioTrack, frames: number, signal?: AbortSignal, start = 0) {
  const length = frames / AUDIO_RATE;
  // Pieces are first joined at the clip's own rate, so resampling has no seams between them.
  let joined: AudioBuffer | null = null;
  for await (const piece of new AudioBufferSink(track).buffers(start, start + length)) {
    aborted(signal);
    const { sampleRate, numberOfChannels } = piece.buffer;
    joined ??= new AudioBuffer({
      length: Math.ceil(length * sampleRate),
      numberOfChannels,
      sampleRate,
    });
    const place = placeFrames(
      piece.timestamp - start,
      piece.buffer.length,
      sampleRate,
      joined.length,
    );
    if (!place) continue;
    for (let channel = 0; channel < Math.min(numberOfChannels, joined.numberOfChannels); channel++)
      joined.copyToChannel(
        piece.buffer.getChannelData(channel).subarray(place.from, place.from + place.count),
        channel,
        place.at,
      );
  }
  const context = new OfflineAudioContext(AUDIO_CHANNELS, frames, AUDIO_RATE);
  if (joined) {
    // The context resamples to the export rate and up- or down-mixes to stereo.
    const node = context.createBufferSource();
    node.buffer = joined;
    node.connect(context.destination);
    node.start(0);
  }
  return context.startRendering();
}

/** A film sound clip's part within one shot: where it lands, from which second of its video. */
export type Overlay = {
  name: string;
  track: InputAudioTrack | null;
  offset: number;
  from: number;
  length: number;
  mode: 'replace' | 'mix';
  volume: number;
  /** How far into its clip this part starts, the clip's length and fades, for the fades. */
  into?: number;
  clipLength?: number;
  fadeIn?: number;
  fadeOut?: number;
};

/** A sound clip's samples placed on a shot: `count` frames from frame `at`; null when unreadable. */
type Laid = {
  at: number;
  count: number;
  replace: boolean;
  volume: number;
  channels: Float32Array[] | null;
  /** Fades over the whole clip: frame `i` here is `into + i / rate` seconds into it. */
  fade?: { into: number; length: number; fadeIn: number; fadeOut: number; rate: number };
};

const channelsOf = (buffer: AudioBuffer) =>
  Array.from({ length: buffer.numberOfChannels }, (_, channel) => buffer.getChannelData(channel));

/**
 * Lays sound clips over a shot's own sound, in place. A replacing clip silences the shot's own
 * sound under it and nothing else: music mixed over the same stretch keeps playing.
 */
export function layOver(own: Float32Array[], clips: Laid[]) {
  for (const clip of clips)
    if (clip.replace) for (const channel of own) channel.fill(0, clip.at, clip.at + clip.count);
  for (const clip of clips)
    clip.channels?.forEach((source, channel) => {
      const target = own[channel];
      const fade = clip.fade;
      for (let i = 0; i < clip.count; i++) {
        const gain = fade
          ? fadeGain(
              { length: fade.length, fadeIn: fade.fadeIn, fadeOut: fade.fadeOut },
              fade.into + i / fade.rate,
            )
          : 1;
        target[clip.at + i] += source[i] * clip.volume * gain;
      }
    });
}

/** Writes the sound track shot by shot, in step with the video frames. */
export class SequenceAudio {
  readonly silent: string[] = [];
  private readonly source: AudioBufferSource;
  private constructor(source: AudioBufferSource) {
    this.source = source;
  }

  /** Adds a sound track to the output when some clip has sound this browser can handle. */
  static async attach(
    output: Output,
    clips: ClipSound[],
  ): Promise<{ audio: SequenceAudio | null; kind: ExportAudio['kind'] }> {
    const codec = clips.some(clip => clip === 'ok')
      ? await getFirstEncodableAudioCodec(['aac', 'opus'], {
          numberOfChannels: AUDIO_CHANNELS,
          sampleRate: AUDIO_RATE,
          quality: QUALITY_HIGH,
        }).catch(() => null)
      : null;
    const kind = planAudio(clips, codec !== null);
    if (kind !== 'kept' || !codec) return { audio: null, kind };
    const source = new AudioBufferSource({ codec, quality: QUALITY_HIGH });
    output.addAudioTrack(source);
    return { audio: new SequenceAudio(source), kind };
  }

  /**
   * Writes the shot that spans `start` to `end` on the timeline: its clip's sound (or silence),
   * with the film's sound clips that fall there replacing or mixing over it.
   */
  async write(
    shot: {
      name: string;
      track: InputAudioTrack | null;
      sound: ClipSound;
      /** Where in its clip the shot starts, and how loud its own sound plays. */
      from?: number;
      volume?: number;
      /** The shot's fades, which its own sound follows. */
      fade?: { length: number; fadeIn: number; fadeOut: number };
    },
    start: number,
    end: number,
    signal?: AbortSignal,
    overlays: Overlay[] = [],
  ) {
    const frames = framesBetween(start, end);
    if (!frames) return;
    let buffer: AudioBuffer | null = null;
    if (shot.track && shot.sound === 'ok') {
      buffer = await this.render(shot.track, frames, signal, shot.from);
      const volume = shot.volume ?? 1;
      const fade = shot.fade && (shot.fade.fadeIn || shot.fade.fadeOut) ? shot.fade : null;
      if (buffer && (volume !== 1 || fade))
        for (const channel of channelsOf(buffer))
          for (let i = 0; i < channel.length; i++)
            channel[i] *= volume * (fade ? fadeGain(fade, i / AUDIO_RATE) : 1);
    }
    if (!buffer && shot.sound !== 'none') this.silent.push(shot.name);
    buffer ??= new AudioBuffer({
      length: frames,
      numberOfChannels: AUDIO_CHANNELS,
      sampleRate: AUDIO_RATE,
    });
    const laid: Laid[] = [];
    for (const overlay of overlays) {
      const at = framesBetween(0, overlay.offset);
      const count = Math.min(framesBetween(0, overlay.length), frames - at);
      if (count <= 0) continue;
      const sound =
        overlay.track && (await this.render(overlay.track, count, signal, overlay.from));
      if (!sound && !this.silent.includes(overlay.name)) this.silent.push(overlay.name);
      laid.push({
        at,
        count,
        replace: overlay.mode === 'replace',
        volume: overlay.volume,
        channels: sound ? channelsOf(sound) : null,
        ...(overlay.fadeIn || overlay.fadeOut
          ? {
              fade: {
                into: overlay.into ?? 0,
                length: overlay.clipLength ?? overlay.length,
                fadeIn: overlay.fadeIn ?? 0,
                fadeOut: overlay.fadeOut ?? 0,
                rate: AUDIO_RATE,
              },
            }
          : {}),
      });
    }
    layOver(channelsOf(buffer), laid);
    await this.source.add(buffer);
  }

  /** The decoded sound, or null when it cannot be read; cancelling still stops the export. */
  private async render(track: InputAudioTrack, frames: number, signal?: AbortSignal, from = 0) {
    try {
      return await renderClip(track, frames, signal, from);
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') throw error;
      return null;
    }
  }
}
