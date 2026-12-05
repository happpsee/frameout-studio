import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { prepareClip, videoTools } from './comfy-video.ts';
const tools = await videoTools().catch(() => null);
const exec = promisify(execFile);

it.runIf(tools)(
  'splits by frame boundaries, remuxes fractional fps and copies original audio packets',
  async () => {
    const { ffmpeg, probe } = tools!;
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'frameout-clip-test-'));
    const source = path.join(dir, 'source.mp4');
    const finish = path.join(dir, 'out.mp4');
    try {
      await exec(ffmpeg, [
        '-v',
        'error',
        '-f',
        'lavfi',
        '-i',
        'testsrc2=size=32x24:rate=24000/1001',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=431:sample_rate=48000',
        '-t',
        '1.335',
        '-c:v',
        'libx264',
        '-c:a',
        'aac',
        source,
      ]);
      const clip = await prepareClip(await fs.readFile(source), new AbortController().signal);
      try {
        let calls = 0;
        // Deterministic encoder fixture exercises the chunk transport; real model inference is verified independently.
        const result = await clip.process(async payload => {
          calls++;
          const incoming = path.join(dir, 'part-in.mp4');
          const outgoing = path.join(dir, 'part-out.mp4');
          await fs.writeFile(incoming, Buffer.from(payload));
          await exec(ffmpeg, [
            '-v',
            'error',
            '-y',
            '-i',
            incoming,
            '-an',
            '-vf',
            'scale=64:48',
            '-c:v',
            'libx264',
            outgoing,
          ]);
          return fs.readFile(outgoing);
        });
        expect(calls).toBe(2);
        await fs.writeFile(finish, new Uint8Array(result));
        const metadata = (file: string) =>
          exec(probe, [
            '-v',
            'error',
            '-select_streams',
            'v:0',
            '-show_entries',
            'stream=avg_frame_rate,nb_frames',
            '-of',
            'csv=p=0',
            file,
          ]);
        expect((await metadata(finish)).stdout).toBe((await metadata(source)).stdout);
        const hash = (file: string) =>
          exec(ffmpeg, [
            '-v',
            'error',
            '-i',
            file,
            '-map',
            'a:0',
            '-c:a',
            'copy',
            '-f',
            'hash',
            '-hash',
            'sha256',
            '-',
          ]);
        expect((await hash(finish)).stdout).toBe((await hash(source)).stdout);
      } finally {
        await clip.close();
      }
    } finally {
      await fs.rm(dir, { force: true, recursive: true });
    }
  },
);
