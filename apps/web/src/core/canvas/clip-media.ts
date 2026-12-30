// Media files made from a card: its sound alone, or a stretch of it cut out.
import {
  ALL_FORMATS,
  BlobSource,
  BufferTarget,
  Conversion,
  Input,
  Mp4OutputFormat,
  Output,
} from 'mediabunny';
import { msg } from '../../i18n';
import type { Card } from '../../types';

/** A video's sound as a file of its own: the same audio, copied out without its picture. */
export async function extractAudio(card: Card): Promise<File> {
  const blob = await (await fetch(card.src)).blob();
  const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
  try {
    if (!(await input.getPrimaryAudioTrack()))
      throw new Error(msg(`「${card.name}」没有声音`, `“${card.name}” has no audio track.`));
    const output = new Output({ format: new Mp4OutputFormat(), target: new BufferTarget() });
    const conversion = await Conversion.init({
      input,
      output,
      video: { discard: true },
      showWarnings: false,
    });
    if (!conversion.isValid)
      throw new Error(
        msg(`「${card.name}」的声音提取不出来`, `Could not extract audio from “${card.name}”.`),
      );
    await conversion.execute();
    return new File([output.target.buffer!], `${card.name} · 音频.m4a`, { type: 'audio/mp4' });
  } finally {
    input.dispose();
  }
}

const seconds = (value: number) => (Math.round(value * 10) / 10).toFixed(1);

/**
 * Seconds `start` to `end` of a video as a file of its own. Picture and sound are encoded again,
 * so the cut lands on the exact frame rather than the nearest keyframe.
 */
export async function trimVideo(card: Card, start: number, end: number): Promise<File> {
  const blob = await (await fetch(card.src)).blob();
  const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
  try {
    const output = new Output({ format: new Mp4OutputFormat(), target: new BufferTarget() });
    const conversion = await Conversion.init({
      input,
      output,
      trim: { start, end },
      video: { forceTranscode: true },
      audio: { forceTranscode: true },
      showWarnings: false,
    });
    if (!conversion.isValid) throw new Error(`「${card.name}」剪不出这一段`);
    await conversion.execute();
    return new File(
      [output.target.buffer!],
      `${card.name} · 剪辑 ${seconds(start)}–${seconds(end)} 秒.mp4`,
      { type: 'video/mp4' },
    );
  } finally {
    input.dispose();
  }
}
