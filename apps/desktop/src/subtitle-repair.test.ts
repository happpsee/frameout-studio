import { execFile, spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect, test, onTestFinished } from 'vitest';
import { repairRegion, subtitleRepairService } from './subtitle-repair.ts';

const region = { x: 20, y: 42, width: 40, height: 13, frameWidth: 96, frameHeight: 64 };
test('accepts only bounded integer rectangles inset from the frame edge', async () => {
  expect(repairRegion(region)).toEqual(region);
  expect(() => repairRegion({ ...region, width: '42' })).toThrow();
  expect(() => repairRegion({ ...region, x: 0 })).toThrow();
  expect(() => repairRegion({ ...region, width: 96 })).toThrow();
  await expect(subtitleRepairService().render(new ArrayBuffer(20), region)).rejects.toThrow('MP4');
});
const exec = promisify(execFile);
const filters = spawnSync('ffmpeg', ['-hide_banner', '-filters'], { encoding: 'utf8' }).stdout;
const encoders = spawnSync('ffmpeg', ['-hide_banner', '-encoders'], { encoding: 'utf8' }).stdout;
test.skipIf(!filters?.includes(' delogo ') || !encoders?.includes(' libx264 '))(
  'repairs actual burnt-in lettering while retaining the source AAC packets and frame count',
  async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'frameout-repair-test-'));
    onTestFinished(() => fs.rm(dir, { recursive: true, force: true }));
    const input = path.join(dir, 'subtitled.mp4');
    const output = path.join(dir, 'clean.mp4');
    // Burn the letters HI into the lower third using strokes. No font installation is required.
    const text = [
      [26, 45, 2, 8],
      [33, 45, 2, 8],
      [26, 48, 9, 2],
      [40, 45, 7, 2],
      [43, 45, 2, 8],
      [40, 51, 7, 2],
    ]
      .map(
        ([x, y, w, h]) => 'drawbox=x=' + x + ':y=' + y + ':w=' + w + ':h=' + h + ':c=white:t=fill',
      )
      .join(',');
    const ff = (args: string[]) =>
      exec('ffmpeg', ['-nostdin', '-hide_banner', '-loglevel', 'error', ...args]);
    await ff([
      '-f',
      'lavfi',
      '-i',
      'color=color=0x202020:size=96x64:rate=10:duration=1',
      '-f',
      'lavfi',
      '-i',
      'sine=f=440:d=1',
      '-vf',
      text,
      '-c:v',
      'libx264',
      '-c:a',
      'aac',
      input,
    ]);
    const source = await fs.readFile(input);
    const service = subtitleRepairService();
    expect(await service.check()).toBe('');
    const result = await service.render(Uint8Array.from(source).buffer, region);
    await fs.writeFile(output, Buffer.from(result));
    async function packetHash(file: string) {
      return (await ff(['-i', file, '-map', '0:a', '-c', 'copy', '-f', 'hash', '-'])).stdout.trim();
    }
    const originalAudio = await packetHash(input);
    expect(originalAudio).toMatch(/^SHA256=[a-f0-9]{64}$/);
    expect(await packetHash(output)).toBe(originalAudio);
    async function pixels(file: string) {
      const { stdout } = await exec(
        'ffmpeg',
        ['-v', 'error', '-i', file, '-map', '0:v', '-pix_fmt', 'gray', '-f', 'rawvideo', 'pipe:1'],
        { encoding: 'buffer' },
      );
      return stdout;
    }
    const before = await pixels(input);
    const after = await pixels(output);
    expect(after.length).toBe(96 * 64 * 10);
    expect(after.length).toBe(before.length);
    for (let frame = 0; frame < 10; frame++) {
      const i = frame * 96 * 64 + 46 * 96 + 26;
      expect(before[i]).toBeGreaterThan(200);
      expect(after[i]).toBeLessThan(50);
      expect(Math.abs(after[frame * 96 * 64 + 100] - before[frame * 96 * 64 + 100])).toBeLessThan(
        5,
      );
    }
  },
  15000,
);
