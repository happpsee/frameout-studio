import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { FFMPEG, FFPROBE, ffmpeg, probe, renderArgs } from './ffmpeg.ts';
import { readSpec } from './spec.ts';

const available = [FFMPEG, FFPROBE].every(program => spawnSync(program, ['-version']).status === 0);

it('rounds whole, trimmed and still clips at absolute frame and sample boundaries', () => {
  const spec = readSpec({
    fps: 29.97,
    clips: [
      { source: { file: 'whole' }, duration: 9 },
      { source: { file: 'trimmed' }, start: 0.7, end: 1.25 },
      { source: { file: 'picture' }, duration: 0.55 },
    ],
  });
  const args = renderArgs(
    spec,
    [
      { path: 'whole', still: false, duration: 0.55, hasAudio: true },
      { path: 'trimmed', still: false, duration: 3, hasAudio: false },
      { path: 'picture', still: true, hasAudio: false },
    ],
    { output: 'film.mp4' },
  );
  const graph = args[args.indexOf('-filter_complex') + 1];
  // Cuts at 16, 33 and 49 frames correspond to samples 25626, 52853 and 78478.
  expect(Array.from(graph.matchAll(/trim=end_frame=(\d+)/g), m => Number(m[1]))).toEqual([
    16, 17, 16,
  ]);
  expect(Array.from(graph.matchAll(/atrim=end_sample=(\d+)/g), m => Number(m[1]))).toEqual([
    25626, 27227, 25625,
  ]);
  expect(Number(args[args.lastIndexOf('-t') + 1])).toBeCloseTo(49 / 29.97, 6);
});

function transitions(output: string) {
  const pixels = execFileSync(FFMPEG, [
    '-v',
    'error',
    '-i',
    output,
    '-map',
    '0:v',
    '-vf',
    'scale=2:2',
    '-pix_fmt',
    'gray',
    '-vsync',
    '0',
    '-f',
    'rawvideo',
    '-',
  ]);
  const white = (offset: number) => pixels[offset] > 128;
  const starts: number[] = [];
  for (let i = 0; i < pixels.length; i += 4) {
    if (!i || white(i) !== white(i - 4)) starts.push(i / 4);
  }
  return { starts, frames: pixels.length / 4 };
}

it.skipIf(!available)(
  'keeps picture cuts, held video and original sound on the same cumulative frame clock',
  async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'frameout-cuts-'));
    try {
      const make = async (color: string, video = false, tone = false) => {
        const file = path.join(dir, color + (video ? '.mp4' : '.png'));
        await ffmpeg([
          '-v',
          'error',
          '-f',
          'lavfi',
          '-i',
          `color=c=${color}:s=160x160:r=25:d=0.2`,
          ...(tone ? ['-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.2', '-c:a', 'aac'] : []),
          ...(video ? ['-c:v', 'libx264'] : ['-frames:v', '1']),
          file,
        ]);
        return probe(file, video ? 'video/mp4' : 'image/png');
      };
      const black = await make('black');
      const white = await make('white');
      const silent = await make('black', true);
      const voiced = await make('white', true, true);
      const media = [black, white, silent, white, black, voiced];
      const output = path.join(dir, 'film.mp4');
      const spec = readSpec({
        width: 160,
        height: 160,
        fps: 30,
        clips: media.map((file, i) => ({
          source: { file: String(i) },
          start: file.still ? 0 : 0.04,
          duration: 0.55,
        })),
      });
      spec.stagedFiles = media.map(file => file.path);
      await ffmpeg(renderArgs(spec, media, { output }));
      // 16.5 frames per shot. Each pair must contribute exactly 33 frames.
      expect(transitions(output)).toEqual({ starts: [0, 17, 33, 50, 66, 83], frames: 99 });

      const pcm = execFileSync(FFMPEG, [
        '-v',
        'error',
        '-i',
        output,
        '-map',
        '0:a',
        '-ac',
        '1',
        '-ar',
        '48000',
        '-f',
        's16le',
        '-',
      ]);
      const peak = (seconds: number) =>
        Math.max(
          ...Array.from({ length: 960 }, (_, i) =>
            Math.abs(pcm.readInt16LE(2 * (Math.round(seconds * 48000) + i))),
          ),
        );
      const start = 83 / 30;
      expect(peak(start - 0.03)).toBeLessThan(100);
      expect(peak(start + 0.01)).toBeGreaterThan(1000);
      expect(peak(start + 0.3)).toBeLessThan(100);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  },
  30000,
);
