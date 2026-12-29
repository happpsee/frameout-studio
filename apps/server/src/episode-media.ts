import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import express from 'express';
import { forwardUpload } from './share-proxy.ts';
import type { Settings } from './config.ts';
import { failure, send, type FetchImpl } from './relay.ts';

/** Media never passes through the account JSON parser. Each read requires current membership. */
export function episodeMedia(settings: Settings, fetchImpl: FetchImpl) {
  const router = express.Router();
  router.post(/^\/teams\/[a-f0-9]{16}\/episodes\/[a-f0-9]{16}\/deliver$/, (req, res) => {
    const size = Number(req.headers['content-length']);
    if (size > 101 * 1024 * 1024)
      return send(res, failure(413, 'CLIP_SIZE', '请交付 100 MB 内的视频'));
    return forwardUpload(req, res, settings, fetchImpl, req.path);
  });
  router.get(/^\/teams\/[a-f0-9]{16}\/clips\/[a-f0-9]{32}\/video$/, async (req, res) => {
    const api = settings.accountApi;
    const base = api ? api.url : settings.cloudUrl ? settings.cloudUrl + '/api/account' : null;
    if (!base) return send(res, failure(503, 'ACCOUNT_OFF', '未配置帧外账号服务'));
    const authorization = req.headers.authorization;
    if (!authorization) return send(res, failure(401, 'SIGNED_OUT', '请先登录帧外账号'));
    const cancel = new AbortController();
    res.once('close', () => cancel.abort());
    try {
      const reply = await fetchImpl(base + req.path, {
        headers: { authorization, ...(api && { 'x-internal-token': api.token }) },
        redirect: 'error',
        signal: AbortSignal.any([cancel.signal, AbortSignal.timeout(300_000)]),
      });
      res.status(reply.status).set({
        'cache-control': 'private, no-store',
        'content-type': reply.headers.get('content-type') ?? 'application/octet-stream',
        'x-content-type-options': 'nosniff',
      });
      if (reply.body) await pipeline(Readable.fromWeb(reply.body), res);
      else res.end();
    } catch {
      if (res.headersSent || res.destroyed) return res.destroy();
      send(res, failure(502, 'ACCOUNT_UNREACHABLE', '暂时无法读取交付视频'));
    }
  });
  return router;
}
