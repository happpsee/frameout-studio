// Tells a caller's own system when its task or render is done: a POST to the address it gave,
// signed so the receiver knows it came from this server, tried again a few times until it
// answers 2xx. Retries live in memory: a restart drops the ones still waiting.
import { createHmac } from 'node:crypto';
import { RelayError, type FetchImpl } from './relay.ts';

/** Waits before each try: at once, then after 5 seconds, 30 seconds and 2 minutes. */
export const CALLBACK_DELAYS = [0, 5_000, 30_000, 120_000];
const TIMEOUT = 10_000;

/** The `callback` a caller sent, as a URL to post to; undefined when it sent none. */
export function readCallback(value: unknown, secret: string | null) {
  if (value === undefined || value === null || value === '') return undefined;
  if (!secret)
    throw new RelayError(
      400,
      'CALLBACKS_OFF',
      '这台服务没有开启回调（运维需设置 FRAMEOUT_CALLBACK_SECRET）',
    );
  const url = typeof value === 'string' && value.length <= 2000 ? URL.parse(value) : null;
  if (!url || !/^https?:$/.test(url.protocol))
    throw new RelayError(400, 'INVALID_REQUEST', 'callback 需为 http 或 https 地址');
  return url.href;
}

/** `t=<seconds>,v1=<HMAC-SHA256 of "<seconds>.<body>">`, the X-Frameout-Signature header. */
export const signature = (secret: string, seconds: number, body: string) =>
  `t=${seconds},v1=${createHmac('sha256', secret).update(`${seconds}.${body}`).digest('hex')}`;

export type CallbackEvent = { type: 'task' | 'render'; data: { id: string } };

/** Sends an event to a URL in the background; resolves true once the receiver took it. */
export function callbacks(secret: string, fetchImpl: FetchImpl, delays = CALLBACK_DELAYS) {
  return async (url: string, event: CallbackEvent) => {
    const body = JSON.stringify(event);
    for (const delay of delays) {
      if (delay) await new Promise(resolve => setTimeout(resolve, delay).unref());
      const seconds = Math.floor(Date.now() / 1000);
      const answer = await fetchImpl(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-frameout-event': event.type,
          'x-frameout-signature': signature(secret, seconds, body),
        },
        body,
        signal: AbortSignal.timeout(TIMEOUT),
      }).catch(() => null);
      if (answer?.ok) return true;
    }
    console.warn(`回调 ${event.type} ${event.data.id} 发送失败，已放弃`);
    return false;
  };
}
