import { spawnSync, execFileSync } from 'node:child_process';
import http from 'node:http';
import { expect, it, vi } from 'vitest';
import { createApp } from './app.ts';
import { createSettings } from './config.ts';
import type { FetchImpl } from './relay.ts';
import { FFMPEG } from './render/ffmpeg.ts';
import { VOICE_KEY_HEADER, VOICE_PATH } from './voice.ts';

async function speak(fetchImpl: FetchImpl, key: string) {
  const server = http.createServer(createApp(createSettings(), { fetch: fetchImpl }));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const port = (server.address() as { port: number }).port;
    const response = await fetch('http://127.0.0.1:' + port + VOICE_PATH, {
      method: 'POST',
      redirect: 'error',
      headers: { 'content-type': 'application/json', [VOICE_KEY_HEADER]: key },
      body: JSON.stringify({ text: '你好，帧外。', voice: 'zh_male_m191_uranus_bigtts' }),
    });
    return { status: response.status, bytes: Buffer.from(await response.arrayBuffer()) };
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}

const ffmpeg = spawnSync(FFMPEG, ['-version']).status === 0;
const decode = (input: Buffer) =>
  execFileSync(
    FFMPEG,
    ['-v', 'error', '-xerror', '-f', 'mp3', '-i', 'pipe:0', '-f', 's16le', 'pipe:1'],
    { input },
  );
const end = JSON.stringify({ code: 20000000, message: 'ok', data: null });
const packet = (data: Buffer) => JSON.stringify({ code: 0, data: data.toString('base64') });

it.skipIf(!ffmpeg)('decodes an MP3 split inside a frame through the local HTTP route', async () => {
  const input = execFileSync(FFMPEG, [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=510:duration=0.35',
    '-f',
    'mp3',
    'pipe:1',
  ]);
  const body = packet(input.subarray(0, 103)) + '\n' + packet(input.subarray(103)) + end;
  const upstream = vi.fn().mockResolvedValue(new Response(body));
  const reply = await speak(upstream, 'local-test');
  expect(reply.status).toBe(200);
  expect(reply.bytes.equals(input)).toBe(true);
  expect(decode(reply.bytes).length).toBeGreaterThan(1000);
  expect(upstream).toHaveBeenCalledOnce();
});

it.each([
  [401, 'invalid api key', 'VOICE_KEY_REFUSED'],
  [403, 'insufficient balance', 'VOICE_BALANCE'],
  [200, 'speaker permission denied: get resource id: access denied', 'VOICE_SPEAKER'],
  [429, 'quota exceeded for types: concurrency', 'VOICE_BUSY'],
] as const)('explains %s %s without exposing credentials', async (status, message, code) => {
  const body =
    packet(Buffer.from('partial')) +
    JSON.stringify({ code: 45000000, message: message + ' private-test-key' });
  const upstream = vi.fn().mockResolvedValue(new Response(body, { status }));
  const reply = await speak(upstream, 'private-test-key');
  expect(JSON.parse(reply.bytes.toString()).error.code).toBe(code);
  expect(reply.bytes.toString()).not.toContain('private-test-key');
  expect(upstream).toHaveBeenCalledOnce();
});

it('rejects an interrupted or damaged response even with an audio prefix', async () => {
  for (const tail of ['', '{"bad":', '{bad}' + end]) {
    const upstream = vi.fn().mockResolvedValue(new Response(packet(Buffer.from('partial')) + tail));
    expect((await speak(upstream, 'local-test')).status).toBe(502);
    expect(upstream).toHaveBeenCalledOnce();
  }
});

// Explicit opt-in only. No real credential or paid call in normal test runs.
it.skipIf(process.env.FRAMEOUT_VERIFY_TTS !== 'one-paid-line' || !!process.env.CI)(
  'verifies one real Doubao 2.0 line without saving or logging audio or credentials',
  async () => {
    const key = process.env.FRAMEOUT_VERIFY_VOICE_KEY;
    if (!key || !ffmpeg) throw new Error('需要 FFmpeg 和 FRAMEOUT_VERIFY_VOICE_KEY');
    let requests = 0;
    const reply = await speak(async (url, options) => {
      if (++requests !== 1) throw new Error('拒绝重复提交');
      return fetch(url, options);
    }, key);
    if (reply.status !== 200) throw new Error('合成失败，HTTP ' + reply.status);
    expect(requests).toBe(1);
    expect(decode(reply.bytes).length).toBeGreaterThan(1000);
  },
  75000,
);
