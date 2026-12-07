// 识别台词: a recording sent to 豆包语音's quick recording recognition with the same key as 配音,
// answered with its sentences and when each is said. The page sends 16 kHz mono WAV.
import { randomUUID } from 'node:crypto';
import type { RequestHandler } from 'express';
import { failure, send, type FetchImpl } from './relay.ts';

const UPSTREAM = 'https://openspeech.bytedance.com/api/v3/auc/bigmodel/recognize/flash';
const RESOURCE = 'volc.bigasr.auc_turbo';
const OK = '20000000';
/** Silence, or a recording with no sound: no lines, not a failure. */
const NOTHING_SAID = new Set(['20000003', '45000002']);
export const MAX_RECORDING = 60 * 1024 * 1024;

type Utterance = { text?: string; start_time?: number; end_time?: number };

/** The recognized sentences, in seconds from the start of the recording. */
export function spokenLines(body: unknown) {
  const utterances = (body as { result?: { utterances?: Utterance[] } })?.result?.utterances;
  return (Array.isArray(utterances) ? utterances : []).flatMap(({ text, start_time, end_time }) =>
    typeof text === 'string' &&
    text.trim() &&
    Number.isFinite(start_time) &&
    Number.isFinite(end_time) &&
    end_time! > start_time!
      ? [{ text: text.trim(), at: start_time! / 1000, length: (end_time! - start_time!) / 1000 }]
      : [],
  );
}

export const transcribe =
  (fetchImpl: FetchImpl, key: (value: unknown) => value is string): RequestHandler =>
  async (req, res) => {
    const apiKey = req.headers['x-frameout-voice-key'];
    if (!key(apiKey))
      return send(res, failure(401, 'VOICE_KEY_MISSING', '先在 API 设置里填豆包语音的 API Key'));
    if (!Buffer.isBuffer(req.body) || req.body.length < 45)
      return send(res, failure(400, 'VOICE_AUDIO', '没有收到要识别的声音'));
    try {
      const upstream = await fetchImpl(UPSTREAM, {
        method: 'POST',
        headers: {
          'X-Api-Key': apiKey,
          'X-Api-Resource-Id': RESOURCE,
          'X-Api-Request-Id': randomUUID(),
          'X-Api-Sequence': '-1',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          user: { uid: 'frameout' },
          audio: { data: req.body.toString('base64') },
          request: { model_name: 'bigmodel', enable_itn: true, enable_punc: true },
        }),
        redirect: 'error',
        signal: AbortSignal.timeout(180_000),
      });
      const status = upstream.headers.get('x-api-status-code') ?? '';
      const body: unknown = await upstream.json().catch(() => null);
      if (upstream.status === 401 || upstream.status === 403)
        return send(
          res,
          failure(401, 'VOICE_KEY_REFUSED', '豆包语音没有接受这个 Key，请检查后重填'),
        );
      if (NOTHING_SAID.has(status)) return res.json({ lines: [] });
      if (!upstream.ok || status !== OK) {
        const reason = upstream.headers.get('x-api-message') || status || upstream.status;
        return send(res, failure(502, 'VOICE_FAILED', `豆包语音没能识别：${reason}`));
      }
      res.json({ lines: spokenLines(body) });
    } catch {
      send(res, failure(502, 'VOICE_UNREACHABLE', '连不上豆包语音，请检查网络后重试'));
    }
  };
