// Server storage for the page: on a self-hosted FRAMEOUT, a signed-in person's projects, settings
// and media live here instead of in the browser, so they follow the person to any computer.
// It is the same key → bytes store the desktop app keeps on disk; the page uses it the same way.
import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import express, { type Router } from 'express';
import type { Settings } from './config.ts';
import { whoIs } from './people.ts';
import { failure, send, type FetchImpl } from './relay.ts';

export const STORAGE_PATH = '/api/storage';
const KEY = /^[\w.:-]{1,160}$/;
// A little over the page's largest media file (100 MB).
const LIMIT = '110mb';

/** Where a person's stored value lives. */
export const storedFile = (root: string, user: number, key: string) =>
  path.join(root, 'users', String(user), key);

/** Written beside it, then moved over it: a reader never sees half a file. */
export async function writeStored(file: string, bytes: Buffer | string) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const partial = `${file}.${randomBytes(6).toString('hex')}.partial`;
  await fs.writeFile(partial, bytes);
  await fs.rename(partial, file);
}

export function storageRoutes(settings: Settings, fetchImpl: FetchImpl): Router {
  const router = express.Router();
  const root = settings.storageDirectory;
  const enabled = Boolean(root && settings.accountApi);
  // Whether the page should keep a signed-in person's work here.
  router.get('/', (_req, res) => void res.json({ enabled }));
  if (!enabled) return router;
  const who = whoIs(settings, fetchImpl);

  router.use('/:key', async (req, res, next) => {
    const key = String(req.params.key);
    if (!KEY.test(key)) return send(res, failure(404, 'NOT_FOUND', '接口不存在'));
    const user = await who(req.headers.authorization).catch(() => undefined);
    if (user === undefined)
      return send(res, failure(503, 'ACCOUNT_UNAVAILABLE', '账号服务暂时不可用'));
    if (user === null) return send(res, failure(401, 'SIGN_IN_REQUIRED', '请先登录帧外账号'));
    res.locals.file = storedFile(root!, user, key);
    next();
  });
  router.get('/:key', (_req, res) => {
    res.type('application/octet-stream').set('cache-control', 'no-store');
    res.sendFile(res.locals.file as string, { dotfiles: 'allow' }, error => {
      if (error && !res.headersSent) res.status(404).end();
    });
  });
  // An empty body removes the value, as on the desktop.
  router.put('/:key', express.raw({ type: () => true, limit: LIMIT }), async (req, res) => {
    const file = res.locals.file as string;
    const bytes = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (!bytes.length) {
      await fs.rm(file, { force: true });
      return void res.status(204).end();
    }
    await writeStored(file, bytes);
    res.status(204).end();
  });
  return router;
}
