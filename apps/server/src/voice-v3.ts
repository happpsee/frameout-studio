// https://docs.volcengine.com/docs/doubao-voice/seed-tts-3-0-http-streaming?lang=zh
import { failure, type FetchImpl, type Reply } from './relay.ts';

const endpoint = 'https://voice.cn-beijing.volces.com/api/v3/text-to-speech/';
const incomplete = () =>
  failure(502, 'VOICE_INCOMPLETE', '豆包语音没有返回完整音频，请先核对用量再决定是否重试');

/** JSONL boundaries are unrelated to HTTP chunks. Only release audio after a clean final event. */
export function readStream(text: string): Buffer | Reply {
  const audio: Buffer[] = [];
  let ready = false;
  let closed = false;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    if (closed) return incomplete();
    let item;
    try {
      item = JSON.parse(line);
    } catch {
      return incomplete();
    }
    if (item?.event === 'error' || item?.error)
      return failure(502, 'VOICE_FAILED', '豆包语音 3.0 合成失败，请检查所选音色的权限和额度');
    if (!ready) {
      if (item?.event !== 'ready') return incomplete();
      ready = true;
    } else if (item?.event === 'audio') {
      const part = item.audio;
      if (
        typeof part !== 'string' ||
        !part ||
        Buffer.from(part, 'base64').toString('base64') !== part
      )
        return incomplete();
      audio.push(Buffer.from(part, 'base64'));
    } else if (item?.event === 'final') {
      closed = item.is_final === true && item.reason === 'TTS_STREAM_FINAL_REASON_CLOSED';
      if (!closed) return incomplete();
    } else if (item?.event !== 'alignment') return incomplete();
  }
  return closed && audio.length ? Buffer.concat(audio) : incomplete();
}

export async function synthesizeV3(
  fetchImpl: FetchImpl,
  key: string,
  voice: string,
  text: string,
  rate: number,
): Promise<Buffer | Reply> {
  const response = await fetchImpl(endpoint + encodeURIComponent(voice) + '/streaming', {
    method: 'POST',
    headers: { 'X-Api-Key': key, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model_id: 'doubao-seed-tts-3.0',
      text,
      enable_subtitle: false,
      output_format: { format: 'mp3', sample_rate: 24000 },
      voice_settings: { speed: 1 + rate / 100 },
    }),
    redirect: 'error',
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) {
    await response.body?.cancel();
    if (response.status === 401)
      return failure(401, 'VOICE_KEY_REFUSED', '豆包语音没有接受这个 Key，请检查后重填');
    if (response.status === 403)
      return failure(403, 'VOICE_FORBIDDEN', '请在豆包语音控制台检查语音合成 3.0 和所选音色的权限');
    return failure(502, 'VOICE_FAILED', '豆包语音 3.0 合成失败，请检查音色、额度和服务状态');
  }
  return readStream(await response.text());
}
