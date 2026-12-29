import { expect, it, vi } from 'vitest';
import { billedCharacters, voiceYuan } from '@frameout/shared';
import { readStream, synthesizeV3 } from './voice-v3.ts';

const voice = 'multi_female_tuanzi_v3_uranus_bigtts';
const ready = { event: 'ready', session_id: 'abc' };
const chunk = { event: 'audio', audio: 'SUQz' };
const final = { event: 'final', is_final: true, reason: 'TTS_STREAM_FINAL_REASON_CLOSED' };
const lines = (...items: unknown[]) => items.map(i => JSON.stringify(i)).join('\r\n');

it('uses the 3.0 endpoint once, preserves inline text and joins base64 frames', async () => {
  const json = lines(
    ready,
    chunk,
    { event: 'alignment' },
    { event: 'audio', audio: 'YQ==' },
    final,
  );
  const source = new ReadableStream({
    start(c) {
      for (const byte of Buffer.from(json)) c.enqueue(Uint8Array.of(byte));
      c.close();
    },
  });
  const fetch = vi.fn().mockResolvedValue(new Response(source));
  const text = '你好，world!';
  expect(await synthesizeV3(fetch, 'test', voice, text, 15)).toEqual(Buffer.from('ID3a'));
  expect(fetch).toHaveBeenCalledOnce();
  const [url, options] = fetch.mock.calls[0];
  expect(url).toBe(
    'https://voice.cn-beijing.volces.com/api/v3/text-to-speech/' + voice + '/streaming',
  );
  expect(options.headers).toEqual({ 'X-Api-Key': 'test', 'Content-Type': 'application/json' });
  expect(JSON.parse(options.body)).toMatchObject({
    model_id: 'doubao-seed-tts-3.0',
    text,
    voice_settings: { speed: 1.15 },
    output_format: { format: 'mp3' },
  });
  expect(billedCharacters(text, voice)).toBe(11);
  expect(voiceYuan(text, voice)).toBeCloseTo((11 * 1.5) / 10000, 7);
  expect(voiceYuan(text, 'zh_male_m191_uranus_bigtts')).toBeCloseTo((9 * 3) / 10000, 7);
});

it('does not deliver partial audio or expose a provider error payload', () => {
  for (const body of [
    lines(ready, chunk),
    lines(chunk, final),
    lines(ready, final),
    lines(ready, { event: 'audio', audio: '%%' }, final),
    lines(ready, chunk, { event: 'error', error: { message: 'private' } }, final),
    lines(ready, chunk, { ...final, reason: 'other' }),
  ]) {
    const reply = readStream(body);
    expect(reply).toMatchObject({ status: 502 });
    expect(JSON.stringify(reply)).not.toContain('private');
  }
});
