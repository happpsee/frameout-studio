import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { createApp } from '../app.ts';
import { createSettings, readApiTokens } from '../config.ts';

const hasFfmpeg = (() => {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();
const ALICE = 'a'.repeat(32);
const BOB = 'b'.repeat(32);

/** A one-second test clip with a tone, a picture, and a tone for music. */
async function fixtures(dir: string) {
  const make = (args: string[], name: string) => {
    execFileSync('ffmpeg', ['-y', '-v', 'error', ...args, path.join(dir, name)]);
    return fs.readFile(path.join(dir, name));
  };
  return {
    clip: await make(
      [
        '-f',
        'lavfi',
        '-i',
        'testsrc=size=320x240:rate=25:duration=1',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=440:duration=1',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-shortest',
      ],
      'clip.mp4',
    ),
    picture: await make(
      ['-f', 'lavfi', '-i', 'color=c=red:size=200x300', '-frames:v', '1'],
      'still.png',
    ),
    music: await make(
      ['-f', 'lavfi', '-i', 'sine=frequency=220:duration=0.7', '-c:a', 'aac'],
      'music.m4a',
    ),
  };
}

it.skipIf(!hasFfmpeg)(
  'renders clips, a held picture, looped music and subtitles into one MP4',
  async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'frameout-render-test-'));
    const files = await fixtures(dir);
    const settings = createSettings({
      tasksDirectory: path.join(dir, 'tasks'),
      apiTokens: readApiTokens(`alice:${ALICE},bob:${BOB}`),
    });
    const server = http.createServer(createApp(settings));
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/v1`;
    const call = async (token: string, route: string, init: RequestInit = {}) =>
      fetch(base + route, {
        ...init,
        headers: { authorization: `Bearer ${token}`, ...init.headers },
      });
    const upload = async (bytes: Buffer, type: string) =>
      (
        (await (
          await call(ALICE, '/files', {
            method: 'POST',
            headers: { 'content-type': type },
            body: new Uint8Array(bytes),
          })
        ).json()) as { id: string }
      ).id;
    try {
      const clip = await upload(files.clip, 'video/mp4');
      const picture = await upload(files.picture, 'image/png');
      const music = await upload(files.music, 'audio/mp4');
      const spec = {
        width: 640,
        height: 360,
        clips: [
          { source: { file: clip }, fadeIn: 0.2 },
          { source: { file: picture }, duration: 1.5, fadeOut: 0.5 },
        ],
        music: { source: { file: music }, volume: 0.5 },
        subtitles: [{ start: 0.2, end: 1.2, text: '雨夜码头' }],
      };
      const json = { 'content-type': 'application/json' };
      // Bob cannot render Alice's files.
      const theirs = await call(BOB, '/renders', {
        method: 'POST',
        headers: json,
        body: JSON.stringify(spec),
      });
      expect(theirs.status).toBe(404);
      const made = await call(ALICE, '/renders', {
        method: 'POST',
        headers: json,
        body: JSON.stringify(spec),
      });
      expect(made.status).toBe(202);
      const { id } = (await made.json()) as { id: string };
      let render = { status: 'queued', error: undefined as unknown };
      for (let i = 0; i < 300 && (render.status === 'queued' || render.status === 'running'); i++) {
        await new Promise(resolve => setTimeout(resolve, 50));
        render = (await (await call(ALICE, `/renders/${id}`)).json()) as typeof render;
      }
      expect(render).toMatchObject({ status: 'succeeded' });
      const film = path.join(dir, 'film.mp4');
      await fs.writeFile(
        film,
        new Uint8Array(await (await call(ALICE, `/renders/${id}/result`)).arrayBuffer()),
      );
      const info = JSON.parse(
        execFileSync('ffprobe', [
          '-v',
          'error',
          '-show_entries',
          'format=duration:stream=codec_type,width,height',
          '-of',
          'json',
          film,
        ]).toString(),
      ) as { format: { duration: string }; streams: { codec_type: string; width?: number }[] };
      expect(Number(info.format.duration)).toBeCloseTo(2.5, 1);
      expect(info.streams.map(stream => stream.codec_type).sort()).toEqual([
        'audio',
        'subtitle',
        'video',
      ]);
      expect(info.streams.find(stream => stream.codec_type === 'video')?.width).toBe(640);
    } finally {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
  },
  60_000,
);
