// Server storage for the page: on a self-hosted FRAMEOUT, a signed-in person's projects, settings
// and media live here instead of in the browser, so they follow the person to any computer.
// It is the same key → bytes store the desktop app keeps on disk; the page uses it the same way.
import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import express, { type Router } from 'express';
import type { Settings } from './config.ts';
import { whoIs } from './people.ts';
import { failure, send, type FetchImpl, RelayError } from './relay.ts';

export const STORAGE_PATH = '/api/storage';
const KEY = /^[\w.:-]{1,160}$/;
// A little over the page's largest media file (100 MB).
const LIMIT = '110mb';

/** Where a person's stored value lives. */
export const storedFile = (root: string, user: number, key: string) =>
  path.join(root, 'users', String(user), key);

const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT';
const unavailable = () => new RelayError(503, 'STORAGE_UNAVAILABLE', '项目存储暂时不可用');

/** Only ENOENT is an empty slot. A failed read must not authorize creating a replacement. */
function absentOrThrow(error: unknown): null {
  if (missing(error)) return null;
  throw unavailable();
}

export function readStored(file: string) {
  return fs.readFile(file).catch(absentOrThrow);
}

export async function hasStoredFile(file: string) {
  const info = await fs.stat(file).catch(absentOrThrow);
  if (!info) return false;
  if (!info.isFile()) throw unavailable();
  return true;
}

/** Written beside it, then moved over it: a reader never sees half a file. */
export async function writeStored(file: string, bytes: Buffer | string) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const partial = `${file}.${randomBytes(6).toString('hex')}.partial`;
  let written = false;
  try {
    await fs.writeFile(partial, bytes, { flag: 'wx' });
    written = true;
    await fs.rename(partial, file);
  } catch (error) {
    // An exclusive create can collide with someone else's file. Never remove that one.
    if (written || (error as NodeJS.ErrnoException)?.code !== 'EEXIST')
      await fs.rm(partial, { force: true }).catch(() => {});
    throw error;
  }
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
      if (!error || res.destroyed) return;
      // An interrupted stream must not look like a successful short download.
      if (res.headersSent) return void res.destroy();
      res.removeHeader('Content-Length');
      const { status } = error as { status?: number };
      if (status === 412 || status === 416) return void res.status(status).end();
      // sendFile can already have populated the range and validators for the failed read.
      for (const header of ['Content-Range', 'Accept-Ranges', 'Last-Modified', 'ETag'])
        res.removeHeader(header);
      if (missing(error)) return void res.status(404).end();
      const problem = unavailable();
      send(res, failure(problem.status, problem.code, problem.message));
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
