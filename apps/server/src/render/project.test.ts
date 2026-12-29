import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { createApp } from '../app.ts';
import { createSettings, readApiTokens } from '../config.ts';
import { FFMPEG, FFPROBE } from './ffmpeg.ts';

const ann = 'fo_pat_first';
const bob = 'fo_pat_second';
const admin = 'x'.repeat(32);
const available = [FFMPEG, FFPROBE].every(program => spawnSync(program, ['-version']).status === 0);

async function setup() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'frameout-test-project-render-'));
  const settings = createSettings({
    tasksDirectory: path.join(root, 'tasks'),
    storageDirectory: path.join(root, 'storage'),
    apiTokens: readApiTokens('ops:' + admin),
    accountApi: { url: 'http://accounts', token: 'internal' },
  });
  const server = http.createServer(
    createApp(settings, {
      fetch: async (_, init) =>
        Response.json({
          id: new Headers(init?.headers).get('authorization') === 'Bearer ' + ann ? 1 : 2,
        }),
    }),
  );
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const base = 'http://127.0.0.1:' + (server.address() as { port: number }).port + '/api/v1';
  const call = (
    url: string,
    body?: unknown,
    token = ann,
    mime = 'application/json',
    method = body === undefined ? 'GET' : 'POST',
  ) =>
    fetch(base + url, {
      method,
      headers: { authorization: 'Bearer ' + token, 'content-type': mime },
      body: Buffer.isBuffer(body) ? new Uint8Array(body) : JSON.stringify(body),
    });
  const project =
    '/projects/' + ((await (await call('/projects', {})).json()) as { id: string }).id;
  const upload = async (mime: string, bytes: Buffer) =>
    (await (await call(project + '/media', bytes, ann, mime)).json()) as {
      cardId: string;
      version: string;
    };
  const edit = async (version: string, operations: unknown[]) => {
    const reply = await call(project, { version, operations }, ann, 'application/json', 'PATCH');
    expect(reply.status).toBe(200);
    return (await reply.json()) as { version: string };
  };
  const close = async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await fs.rm(root, { recursive: true, force: true });
  };
  return { root, call, upload, project, edit, close, render: project + '/render' };
}

it('checks project ownership, version, saved media and empty timelines before queueing', async () => {
  const { root, call, upload, edit, render, close } = await setup();
  try {
    expect((await call(render, {}, admin)).status).toBe(403);
    expect((await call(render, {}, bob)).status).toBe(404);
    expect((await call(render, {})).status).toBe(400);
    const picture = await upload('image/png', Buffer.from('temporary'));
    await edit(picture.version, [{ op: 'set_film', shots: [{ cardId: picture.cardId }] }]);
    expect((await call(render, { version: picture.version })).status).toBe(409);
    expect((await call(render, { width: 1 })).status).toBe(400);
    const dir = path.join(root, 'storage/users/1');
    const media = (await fs.readdir(dir)).find(file => file.startsWith('media-'))!;
    await fs.unlink(path.join(dir, media));
    expect((await call(render, {})).status).toBe(409);
    expect(await fs.readdir(path.join(root, 'tasks/files'))).toEqual([]);
    expect(await (await call('/renders')).json()).toEqual({ renders: [] });
  } finally {
    await close();
  }
});

it.skipIf(!available)(
  'renders the project snapshot with picture, mixed sound, music and subtitles',
  async () => {
    const { root, call, upload, project, edit, render, close } = await setup();
    try {
      const make = (input: string, format: string) =>
        execFileSync(FFMPEG, [
          '-v',
          'error',
          '-f',
          'lavfi',
          '-i',
          input,
          ...(format === 'image2pipe' ? ['-c:v', 'png'] : []),
          '-f',
          format,
          'pipe:1',
        ]);
      const image = await upload('image/png', make('color=blue:s=160x160:d=0.04', 'image2pipe'));
      const sound = await upload('audio/wav', make('sine=frequency=440:duration=0.75', 'wav'));
      const { version } = await edit(sound.version, [
        {
          op: 'set_film',
          shots: [
            { cardId: image.cardId, seconds: 0.5 },
            { cardId: image.cardId, seconds: 1 },
          ],
        },
        {
          op: 'add_sound',
          cardId: sound.cardId,
          at: 0.5,
          length: 0.6,
          mode: 'replace',
          follow: true,
        },
        { op: 'set_music', cardId: sound.cardId, volume: 0.2 },
        { op: 'add_subtitle', text: 'hello', at: 0.65, length: 0.5 },
      ]);
      const made = await call(render, { version, metadata: { project }, width: 320, height: 180 });
      expect(made.status).toBe(202);
      const data = (await made.json()) as { id: string };
      expect(data).toMatchObject({ metadata: { project } });
      expect(data).not.toHaveProperty('spec');
      const job = '/renders/' + data.id;
      expect((await call(job, undefined, bob)).status).toBe(404);
      const dir = path.join(root, 'storage/users/1');
      for (const name of await fs.readdir(dir))
        if (name.startsWith('media-')) await fs.unlink(path.join(dir, name));
      await expect
        .poll(async () => ((await (await call(job)).json()) as { status: string }).status, {
          timeout: 20000,
        })
        .toBe('succeeded');
      const file = path.join(root, 'film.mp4');
      await fs.writeFile(file, Buffer.from(await (await call(job + '/result')).arrayBuffer()));
      const info = JSON.parse(
        execFileSync(FFPROBE, [
          '-v',
          'error',
          '-show_entries',
          'format=duration:stream=codec_type',
          '-of',
          'json',
          file,
        ]).toString(),
      );
      expect(+info.format.duration).toBeCloseTo(1.5, 1);
      expect(info.streams.map((s: { codec_type: string }) => s.codec_type).sort()).toEqual([
        'audio',
        'subtitle',
        'video',
      ]);
      expect(
        execFileSync(FFMPEG, [
          '-v',
          'error',
          '-i',
          file,
          '-map',
          '0:s',
          '-f',
          'srt',
          '-',
        ]).toString(),
      ).toContain('hello');
      const pcm = execFileSync(FFMPEG, [
        '-v',
        'error',
        '-i',
        file,
        '-ac',
        '1',
        '-ar',
        '8000',
        '-f',
        's16le',
        '-',
      ]);
      const level = (from: number) =>
        Math.max(
          ...Array.from({ length: 800 }, (_, i) => Math.abs(pcm.readInt16LE(2 * (i + from)))),
        );
      expect(level(800)).toBeGreaterThan(100);
      expect(level(5200)).toBeGreaterThan(2 * level(800));
      expect(await fs.readdir(path.join(root, 'tasks/files'))).toEqual([]);
    } finally {
      await close();
    }
  },
  30000,
);
