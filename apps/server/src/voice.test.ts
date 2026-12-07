import http from 'node:http';
import { expect, it, vi } from 'vitest';
import { createApp } from './app.ts';
import { createSettings } from './config.ts';
import { VOICE_KEY_HEADER } from './voice.ts';

it('reads a line with the user’s 豆包语音 key and answers with the streamed MP3 joined', async () => {
  const chunks =
    JSON.stringify({ code: 0, data: Buffer.from('ID3a').toString('base64') }) +
    '\n' +
    JSON.stringify({ code: 0, data: Buffer.from('bc').toString('base64') }) +
    JSON.stringify({ code: 20000000, message: 'ok', data: null });
  const upstream = vi.fn().mockResolvedValue(new Response(chunks));
  const server = http.createServer(createApp(createSettings(), { fetch: upstream }));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/voice`;
  const post = (body: unknown, headers: Record<string, string> = {}) =>
    fetch(base, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
  try {
    const line = { text: '东西带来了？', voice: 'zh_male_m191_uranus_bigtts' };
    expect((await post(line)).status).toBe(401);
    expect((await post({ ...line, voice: '../x' }, { [VOICE_KEY_HEADER]: 'k' })).status).toBe(400);
    const ok = await post(line, { [VOICE_KEY_HEADER]: 'voice-key' });
    expect(ok.headers.get('content-type')).toContain('audio/mpeg');
    expect(Buffer.from(await ok.arrayBuffer()).toString()).toBe('ID3abc');
    const [url, init] = upstream.mock.calls[0];
    expect(url).toBe('https://openspeech.bytedance.com/api/v3/tts/unidirectional');
    expect(init.headers['X-Api-Key']).toBe('voice-key');
    expect(JSON.parse(init.body).req_params.speaker).toBe(line.voice);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});

it('turns a recording into timed lines with the same key, and silence into none', async () => {
  const said = {
    result: { utterances: [{ text: '东西带来了？', start_time: 1200, end_time: 2700 }] },
  };
  const upstream = vi
    .fn()
    .mockResolvedValueOnce(
      new Response(JSON.stringify(said), { headers: { 'X-Api-Status-Code': '20000000' } }),
    )
    .mockResolvedValueOnce(new Response('{}', { headers: { 'X-Api-Status-Code': '20000003' } }));
  const server = http.createServer(createApp(createSettings(), { fetch: upstream }));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/voice/transcribe`;
  const post = (headers: Record<string, string> = {}) =>
    fetch(base, {
      method: 'POST',
      headers: { 'content-type': 'audio/wav', ...headers },
      body: new Uint8Array(100),
    });
  try {
    expect((await post()).status).toBe(401);
    const ok = await post({ [VOICE_KEY_HEADER]: 'voice-key' });
    expect(await ok.json()).toEqual({ lines: [{ text: '东西带来了？', at: 1.2, length: 1.5 }] });
    const [, init] = upstream.mock.calls[0];
    expect(init.headers['X-Api-Resource-Id']).toBe('volc.bigasr.auc_turbo');
    expect(JSON.parse(init.body).audio.data).toBe(Buffer.alloc(100).toString('base64'));
    expect(await (await post({ [VOICE_KEY_HEADER]: 'voice-key' })).json()).toEqual({ lines: [] });
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});
