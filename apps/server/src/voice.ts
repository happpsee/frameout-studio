// Voice synthesis with a personal key or a server-side account hold.
import type { Settings } from './config.ts';
import { voiceBilling, type Line } from './voice-billing.ts';
import { isVoice3, MAX_VOICE_TEXT } from '@frameout/shared';
import { synthesizeV3 } from './voice-v3.ts';
import express, { type Router } from 'express';
import { failure, send, type FetchImpl } from './relay.ts';
import { MAX_RECORDING, transcribe } from './transcribe.ts';

export const VOICE_PATH = '/api/voice';
export const VOICE_KEY_HEADER = 'x-frameout-voice-key';
const UPSTREAM = 'https://openspeech.bytedance.com/api/v3/tts/unidirectional';
/** 豆包语音合成模型 2.0: its voices end in `_uranus_bigtts`. */
const RESOURCE = 'seed-tts-2.0';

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
        return [];
      }
    }
  }
  return depth === 0 && !quoted ? found : [];
}

type Chunk = { code?: number; message?: string; data?: string | null };

/** The MP3 the chunks carry, or the service's own reason it made none. */
export function gatherAudio(chunks: Chunk[]): Buffer | string {
  const parts: Buffer[] = [];
  for (const chunk of chunks) {
    if (chunk.code && chunk.code !== 20000000) return chunk.message || `错误码 ${chunk.code}`;
    if (typeof chunk.data === 'string' && chunk.data) {
      const bytes = Buffer.from(chunk.data, 'base64');
      if (!bytes.length || bytes.toString('base64') !== chunk.data) return '音频数据损坏';
      parts.push(bytes);
    }
  }
  return parts.length && chunks.at(-1)?.code === 20000000 ? Buffer.concat(parts) : '音频未完整返回';
}

// Raw provider responses can include a key or the user's text. Only expose fixed messages.
export function voiceFailure(status: number, body: string) {
  if (
    status === 402 ||
    /insufficient[_ -]*(balance|funds|credit)|balance.{0,20}(low|insufficient)|arrears|余额不足|欠费/i.test(
      body,
    )
  )
    return failure(
      402,
      'VOICE_BALANCE',
      '豆包语音可用余额不足，请检查火山引擎账号余额和语音资源包',
    );
  if (
    /speaker permission denied|speaker.{0,50}(not granted|unauthorized|not found)|音色.{0,12}(无权限|未授权|未开通|不存在)/i.test(
      body,
    )
  )
    return failure(
      403,
      'VOICE_SPEAKER',
      '这个音色未开通或不可用，请换一个已开通的音色，或检查音色授权',
    );
  if (status === 401 || /invalid[_ -]*(api[_ -]*)?(key|token)|illegalToken/i.test(body))
    return failure(401, 'VOICE_KEY_REFUSED', '豆包语音没有接受这个 Key，请在 API 设置里检查后重填');
  if (status === 403 || /access denied|not granted|deniednamespace/i.test(body))
    return failure(
      403,
      'VOICE_ACCESS',
      '请在火山引擎控制台检查豆包语音合成服务是否开通并已授权给此 Key',
    );
  if (status === 429 || /quota exceeded for types: concurrency/i.test(body))
    return failure(429, 'VOICE_BUSY', '豆包语音请求过多，请稍后再试');
  return failure(502, 'VOICE_FAILED', '豆包语音没能返回完整音频，请先核对用量再决定是否重试');
}

async function synthesize(fetchImpl: FetchImpl, key: string, { text, voice, rate }: Line) {
  if (isVoice3(voice)) return synthesizeV3(fetchImpl, key, voice, text, rate);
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
  const audio = gatherAudio(jsonObjects(body) as Chunk[]);
  if (!upstream.ok || typeof audio === 'string') return voiceFailure(upstream.status, body);
  return audio;
}

export function voiceRoutes(settings: Settings, fetchImpl: FetchImpl): Router {
  const router = express.Router();
  const billing = voiceBilling(settings, fetchImpl);
  router.get('/rate', async (_req, res) => {
    res.set('Cache-Control', 'no-store').json(await billing.price());
  });
  router.post(
    '/transcribe',
    express.raw({ type: 'audio/wav', limit: MAX_RECORDING }),
    transcribe(fetchImpl, validKey),
  );
  router.post(['/', '/team'], express.json({ limit: '16kb' }), async (req, res) => {
    const key = req.headers[VOICE_KEY_HEADER];
    const paid = req.body?.account === true;
    if (/\/team\/?$/i.test(req.path) && (!paid || !req.body?.teamBilling))
      return send(res, failure(400, 'BAD_TEAM_BILLING', '请重新选择项目付款来源'));
    if (!paid && !validKey(key))
      return send(res, failure(401, 'VOICE_KEY_MISSING', '先在 API 设置里填豆包语音的 API Key'));
    const { text, voice, speed } = (req.body ?? {}) as Record<string, unknown>;
    if (typeof text !== 'string' || !text.trim() || text.length > MAX_VOICE_TEXT)
      return send(res, failure(400, 'VOICE_TEXT', `每句台词 1 到 ${MAX_VOICE_TEXT} 个字`));
    if (typeof voice !== 'string' || !/^[a-z0-9_]{3,80}$/i.test(voice))
      return send(res, failure(400, 'VOICE_UNKNOWN', '没有这个音色'));
    const rate = Number.isFinite(speed)
      ? Math.max(-50, Math.min(100, Math.round(speed as number)))
      : 0;
    const line = { text: text.trim(), voice, rate };
    try {
      const result = paid
        ? await billing.charge(
            line,
            req.body.quoted,
            req.headers.authorization,
            platformKey => synthesize(fetchImpl, platformKey, line),
            req.body.teamBilling,
          )
        : await synthesize(fetchImpl, key as string, line);
      if (!Buffer.isBuffer(result)) return send(res, result);
      res.set('Cache-Control', 'no-store').status(200).type('audio/mpeg').send(result);
    } catch {
      send(res, failure(502, 'VOICE_UNREACHABLE', '连不上豆包语音，请检查网络后重试'));
    }
  });
  return router;
}
