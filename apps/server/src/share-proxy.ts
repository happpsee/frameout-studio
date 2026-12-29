import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import express, { type Request, type Response } from 'express';
import type { Settings } from './config.ts';
import { failure, send, type FetchImpl } from './relay.ts';

const MAX_UPLOAD = 300 * 1024 * 1024;
const unavailable = () => failure(502, 'ACCOUNT_UNREACHABLE', '连不上帧外账号服务，请稍后重试');

/** Forward the browser's multipart body intact, without holding the movie in either BFF. */
export async function forwardUpload(
  req: Request,
  res: Response,
  settings: Settings,
  fetchImpl: FetchImpl,
  path: string,
) {
  const api = settings.accountApi;
  const base = api ? api.url : settings.cloudUrl ? settings.cloudUrl + '/api/account' : null;
  if (!base) return send(res, failure(503, 'ACCOUNT_OFF', '未配置帧外账号服务'));
  const authorization = req.headers.authorization;
  if (!authorization) return send(res, failure(401, 'SIGNED_OUT', '先登录帧外账号'));
  const size = req.headers['content-length'];
  if (!size || !/^\d+$/.test(size))
    return send(res, failure(411, 'SIZE_REQUIRED', '需要上传文件的大小'));
  if (Number(size) > MAX_UPLOAD)
    return send(res, failure(413, 'TOO_LARGE', '上传文件不能超过 300 MiB'));
  const type = req.headers['content-type'];
  if (!type || !/^multipart\/form-data\s*;/i.test(type))
    return send(res, failure(415, 'BAD_UPLOAD', '请用表单上传成片'));
  const cancel = new AbortController();
  res.once('close', () => cancel.abort());
  const init: RequestInit & { duplex: 'half' } = {
    method: 'POST',
    duplex: 'half',
    body: Readable.toWeb(req) as ReadableStream<Uint8Array>,
    headers: {
      authorization,
      'content-type': type,
      'content-length': size,
      ...(api ? { 'x-internal-token': api.token } : {}),
    },
    redirect: 'error',
    signal: AbortSignal.any([cancel.signal, AbortSignal.timeout(300_000)]),
  };
  try {
    const answer = await fetchImpl(base + path, init);
    send(res, { status: answer.status, body: (await answer.text()) || '{}' });
  } catch {
    if (!res.destroyed) send(res, unavailable());
  }
}

/** Only the cloud can serve a link. Never pass viewer credentials to the account service. */
export function publicShareRoutes(settings: Settings, fetchImpl: FetchImpl) {
  const router = express.Router();
  router.get(['/:token', '/:token/:index'], async (req, res) => {
    res.set('cache-control', 'private, no-store');
    const api = settings.accountApi;
    const { token, index } = req.params as { token: string; index?: string };
    if (!api || !/^[\w-]{32}$/.test(token) || (index !== undefined && !/^\d{1,2}$/.test(index))) {
      return void res.sendStatus(404);
    }
    const path = '/s/' + token + (index === undefined ? '' : '/' + index);
    const cancel = new AbortController();
    res.once('close', () => cancel.abort());
    try {
      const answer = await fetchImpl(api.url + path, {
        method: req.method,
        redirect: 'error',
        signal: cancel.signal,
        headers: {
          'x-internal-token': api.token,
          ...(req.headers.range ? { range: req.headers.range } : {}),
        },
      });
      res.status(answer.status);
      for (const header of [
        'content-type',
        'content-length',
        'content-range',
        'accept-ranges',
        'referrer-policy',
        'content-security-policy',
        'x-robots-tag',
        'x-content-type-options',
      ]) {
        const value = answer.headers.get(header);
        if (value) res.set(header, value);
      }
      if (!answer.body) return void res.end();
      await pipeline(Readable.fromWeb(answer.body), res);
    } catch {
      if (res.headersSent || res.destroyed) return res.destroy();
      send(res, unavailable());
    }
  });
  return router;
}
