// Top-up payments in the cloud. WeChat Pay and Alipay call back on a public address; the call
// is passed as it came (raw body and signature headers) to the account backend, which checks
// the signature, credits the order once, and says what to answer the channel.
import express, { type Router } from 'express';
import type { Settings } from './config.ts';
import { failure, send, type FetchImpl } from './relay.ts';

export const PAY_NOTIFY_PATH = '/api/pay/notify';
const CHANNELS = new Set(['wechat', 'alipay']);
// WeChat Pay signs with these headers; Alipay signs inside the form.
const SIGNED_HEADERS = /^wechatpay-/;

export function payNotifyRoutes(settings: Settings, fetchImpl: FetchImpl): Router {
  const router = express.Router();
  router.post('/:channel', express.raw({ type: () => true, limit: '64kb' }), async (req, res) => {
    const { channel } = req.params as { channel: string };
    if (!settings.accountApi || !CHANNELS.has(channel))
      return send(res, failure(404, 'NOT_FOUND', '接口不存在'));
    const headers: Record<string, string> = {
      'x-internal-token': settings.accountApi.token,
      'content-type': String(req.headers['content-type'] ?? 'application/octet-stream'),
    };
    for (const [name, value] of Object.entries(req.headers))
      if (SIGNED_HEADERS.test(name) && typeof value === 'string') headers[name] = value;
    try {
      const answer = await fetchImpl(`${settings.accountApi.url}/payments/${channel}/notify`, {
        method: 'POST',
        headers,
        body: Buffer.isBuffer(req.body) ? new Uint8Array(req.body) : undefined,
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
      });
      res.status(answer.status);
      const type = answer.headers.get('content-type');
      if (type) res.type(type);
      res.send(await answer.text());
    } catch {
      // Not acknowledged: the channel sends the notice again later.
      res.status(503).end();
    }
  });
  return router;
}

/** Every few minutes: ask the channels about unpaid orders, close expired ones. */
export function startPaymentReconciler(settings: Settings, fetchImpl: FetchImpl) {
  const api = settings.accountApi!;
  const timer = setInterval(
    () =>
      void fetchImpl(`${api.url}/payments/reconcile`, {
        method: 'POST',
        headers: { 'x-internal-token': api.token },
        redirect: 'error',
        signal: AbortSignal.timeout(120_000),
      }).catch(() => {}),
    5 * 60_000,
  );
  timer.unref();
  return () => clearInterval(timer);
}
