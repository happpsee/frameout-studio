import { describe, expect, it } from 'vitest';
import { AUDIO_RATE, framesBetween, layOver } from './export-audio';
import { shotFrameTimes } from './export-video';

describe('export sound timeline', () => {
  it('gives each shot the audio frames of exactly its video frames, without drift', () => {
    const fps = 30;
    const durations = [3, 0.7, 5, 1.33, 4];
    let written = 0;
    let audioFrames = 0;
    for (const duration of durations) {
      const start = written / fps;
      written += shotFrameTimes(duration, fps).length;
      audioFrames += framesBetween(start, written / fps);
    }
    expect(audioFrames).toBe(Math.round((written / fps) * AUDIO_RATE));
    expect(framesBetween(0, 1)).toBe(48000);
    expect(framesBetween(2, 2)).toBe(0);
  });
});

it("a replacing clip silences the shot's own sound, not music mixed over the same stretch", () => {
  const own = [Float32Array.from([1, 1, 1, 1])];
  const music = {
    at: 0,
    count: 4,
    replace: false,
    volume: 0.5,
    channels: [Float32Array.of(1, 1, 1, 1)],
  };
  const hiss = { at: 1, count: 2, replace: true, volume: 1, channels: [Float32Array.of(3, 3)] };
  // Whichever comes first, the music stays under the hiss.
  layOver(own, [music, hiss]);
  expect([...own[0]]).toEqual([1.5, 3.5, 3.5, 1.5]);
});
