// 精剪: the AI MediaKit editor in the page talks to AI MediaKit through here. The page sends the
// user's own MediaKit key in a header (like the generation relay, the key stays the user's and is
// never kept); this adds it as the Authorization the service expects and forwards the request,
// only to the paths the editor needs.
import express, { type Router } from 'express';
import { failure, send, type FetchImpl } from './relay.ts';

/** Where the editor's requests go. */
export const MEDIAKIT_PROXY = '/api/amk-proxy';
const UPSTREAM = 'https://mediakit.cn-beijing.volces.com';
export const MEDIAKIT_KEY_HEADER = 'x-frameout-mediakit-key';

/** The editor's API surface, as AI MediaKit's integration guide lists it. */
const ALLOWED = [
  /^\/api\/v1\/editing\//,
  /^\/api\/v1\/tools\/(multi-track-edit|asr-subtitles|extract-frames)$/,
  /^\/api\/v1\/tasks\/[^/]+$/,
];
const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
const validKey = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 4096 &&
  /^[\x21-\x7e]+$/.test(value);

export function mediakitRoutes(fetchImpl: FetchImpl, limit: number): Router {
  const router = express.Router();
  router.use(express.raw({ type: () => true, limit }));
  router.all('/{*path}', async (req, res) => {
    const target = req.originalUrl.slice(MEDIAKIT_PROXY.length);
    const path = target.split('?')[0];
    if (!METHODS.has(req.method) || !ALLOWED.some(rule => rule.test(path)))
      return send(res, failure(403, 'MEDIAKIT_PATH_NOT_ALLOWED', '不支持这个剪辑接口'));
    const key = req.headers[MEDIAKIT_KEY_HEADER];
    if (!validKey(key))
      return send(
        res,
        failure(401, 'MEDIAKIT_KEY_MISSING', '先在精剪设置里填 AI MediaKit 的 API Key'),
      );
    const body = Buffer.isBuffer(req.body) && req.body.length ? req.body : undefined;
    try {
      const upstream = await fetchImpl(UPSTREAM + target, {
        method: req.method,
        headers: {
          Authorization: `Bearer ${key}`,
          ...(body ? { 'Content-Type': req.headers['content-type'] ?? 'application/json' } : {}),
        },
        body: req.method === 'GET' ? undefined : body,
        redirect: 'error',
        signal: AbortSignal.timeout(120_000),
      });
      res.status(upstream.status);
      res.setHeader('Content-Type', upstream.headers.get('content-type') ?? 'application/json');
      res.send(Buffer.from(await upstream.arrayBuffer()));
    } catch {
      send(res, failure(502, 'MEDIAKIT_UNREACHABLE', '连不上 AI MediaKit，请检查网络后重试'));
    }
  });
  return router;
}
