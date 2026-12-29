// 配音: a line of text read aloud by a 豆包语音 voice, with the user's own 豆包语音 key. The page
// sends the key in a header (it is used for this call and never kept); this calls the speech
// service, gathers the audio it streams back and answers with one MP3.
import { isVoice3 } from '@frameout/shared';
import { synthesizeV3 } from './voice-v3.ts';
import express, { type Router } from 'express';
import { failure, send, type FetchImpl } from './relay.ts';
import { MAX_RECORDING, transcribe } from './transcribe.ts';

export const VOICE_PATH = '/api/voice';
export const VOICE_KEY_HEADER = 'x-frameout-voice-key';
const UPSTREAM = 'https://openspeech.bytedance.com/api/v3/tts/unidirectional';
/** 豆包语音合成模型 2.0: its voices end in `_uranus_bigtts`. */
const RESOURCE = 'seed-tts-2.0';
const MAX_TEXT = 600;

const validKey = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 512 &&
  /^[\x21-\x7e]+$/.test(value);

/** The JSON objects in a stream of them written back to back, as the service sends its chunks. */
export function jsonObjects(text: string): unknown[] {
  const found: unknown[] = [];
  let depth = 0;
  let start = -1;
  let quoted = false;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === '{') {
      if (depth++ === 0) start = i;
    } else if (char === '}' && depth > 0 && --depth === 0) {
      try {
        found.push(JSON.parse(text.slice(start, i + 1)));
      } catch {
        /* A damaged chunk: skip it. */
      }
    }
  }
  return found;
}

type Chunk = { code?: number; message?: string; data?: string | null };

/** The MP3 the chunks carry, or the service's own reason it made none. */
export function gatherAudio(chunks: Chunk[]): Buffer | string {
  const parts: Buffer[] = [];
  for (const chunk of chunks) {
    if (chunk.code && chunk.code !== 20000000) return chunk.message || `错误码 ${chunk.code}`;
    if (typeof chunk.data === 'string' && chunk.data) parts.push(Buffer.from(chunk.data, 'base64'));
  }
  return parts.length ? Buffer.concat(parts) : '没有返回声音';
}

export function voiceRoutes(fetchImpl: FetchImpl): Router {
  const router = express.Router();
  router.post(
    '/transcribe',
    express.raw({ type: 'audio/wav', limit: MAX_RECORDING }),
    transcribe(fetchImpl, validKey),
  );
  router.post('/', express.json({ limit: '16kb' }), async (req, res) => {
    const key = req.headers[VOICE_KEY_HEADER];
    if (!validKey(key))
      return send(res, failure(401, 'VOICE_KEY_MISSING', '先在 API 设置里填豆包语音的 API Key'));
    const { text, voice, speed } = (req.body ?? {}) as Record<string, unknown>;
    if (typeof text !== 'string' || !text.trim() || text.length > MAX_TEXT)
      return send(res, failure(400, 'VOICE_TEXT', `每句台词 1 到 ${MAX_TEXT} 个字`));
    if (typeof voice !== 'string' || !/^[a-z0-9_]{3,80}$/i.test(voice))
      return send(res, failure(400, 'VOICE_UNKNOWN', '没有这个音色'));
    const rate = Number.isFinite(speed)
      ? Math.max(-50, Math.min(100, Math.round(speed as number)))
      : 0;
    try {
      if (isVoice3(voice)) {
        const result = await synthesizeV3(fetchImpl, key, voice, text.trim(), rate);
        if (!Buffer.isBuffer(result)) return send(res, result);
        return res.status(200).type('audio/mpeg').send(result);
      }
      const upstream = await fetchImpl(UPSTREAM, {
        method: 'POST',
        headers: {
          'X-Api-Key': key,
          'X-Api-Resource-Id': RESOURCE,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          user: { uid: 'frameout' },
          req_params: {
            text: text.trim(),
            speaker: voice,
            audio_params: { format: 'mp3', sample_rate: 24000, speech_rate: rate },
          },
        }),
        redirect: 'error',
        signal: AbortSignal.timeout(60_000),
      });
      const body = await upstream.text();
      if (upstream.status === 401 || upstream.status === 403)
        return send(
          res,
          failure(401, 'VOICE_KEY_REFUSED', '豆包语音没有接受这个 Key，请检查后重填'),
        );
      const audio = gatherAudio(jsonObjects(body) as Chunk[]);
      if (!upstream.ok || typeof audio === 'string')
        return send(
          res,
          failure(
            502,
            'VOICE_FAILED',
            `豆包语音没能合成：${typeof audio === 'string' ? audio : upstream.status}`,
          ),
        );
      res.status(200).type('audio/mpeg').send(audio);
    } catch {
      send(res, failure(502, 'VOICE_UNREACHABLE', '连不上豆包语音，请检查网络后重试'));
    }
  });
  return router;
}
