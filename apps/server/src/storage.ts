// Server storage for the page: on a self-hosted FRAMEOUT, a signed-in person's projects, settings
// and media live here instead of in the browser, so they follow the person to any computer.
// It is the same key → bytes store the desktop app keeps on disk; the page uses it the same way.
import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import express, { type Router } from 'express';
import {
  parseProjectIndex,
  queue,
  relatedProjectFile,
  STORAGE_REVISION,
  RELATED_REVISION,
} from '@frameout/shared';
import {
  cancelProjectPurge,
  inProjectTurn,
  purgeExpiredProject,
  recordTrashRemoval,
  revisionOf,
} from './project-revisions.ts';
import type { Settings } from './config.ts';
import { whoIs } from './people.ts';
import { failure, send, type FetchImpl, RelayError } from './relay.ts';

export const STORAGE_PATH = '/api/storage';
const INDEX = 'frameout-projects-v1';
const WORLDS = 'frameout-worlds-v1';
const libraryKey = (key: string) => key === INDEX || key === WORLDS;
const KEY = /^[\w.:-]{1,160}$/;
const MEDIA = /^media-[\w-]{1,115}$/;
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

// Raw GET remains available for recovery. Any decision to replace the list or edit a
// listed project must understand the same v1 data as the studio, including old sparse rows.
function decodeIndex(data: Buffer, incoming = false) {
  try {
    return parseProjectIndex(new TextDecoder('utf-8', { fatal: true }).decode(data));
  } catch {
    if (incoming) throw new RelayError(400, 'INVALID_REQUEST', '项目列表格式无效');
    throw new RelayError(500, 'PROJECT_DATA_INVALID', '项目列表格式异常，请检查存储或备份');
  }
}

export async function readStoredIndex(file: string) {
  const data = await readStored(file);
  return data === null ? parseProjectIndex(null) : decodeIndex(data);
}

// Match readWorldFile's edit guard. Older libraries can omit optional fields, and the
// studio keeps assets whose world lives on another device without interpreting those rows.
function validWorldLibrary(data: Buffer) {
  type Image = { mediaId?: unknown; view?: unknown };
  type Look = { id?: unknown; images?: Image[] };
  type Row = { id?: unknown; name?: unknown; worldId?: unknown; kind?: unknown; looks?: Look[] };
  let library: { worlds?: Row[]; assets?: Row[] } | null;
  try {
    library = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data));
  } catch {
    return false;
  }
  if (!Array.isArray(library?.worlds) || !Array.isArray(library.assets)) return false;
  const id = (value: unknown): value is string => typeof value === 'string' && value.length > 0;
  const named = (row: Row) =>
    id(row?.id) && typeof row.name === 'string' && row.name.trim().length > 0;
  const image = (entry: Image) =>
    typeof entry?.mediaId === 'string' &&
    /^media-[\w-]+$/.test(entry.mediaId) &&
    typeof entry.view === 'string';
  const look = (entry: Look) =>
    id(entry?.id) &&
    (entry.images === undefined || (Array.isArray(entry.images) && entry.images.every(image)));
  if (!library.worlds.every(named)) return false;
  const worlds = new Set(library.worlds.map(world => world.id));
  return library.assets.every(asset => {
    if (!id(asset?.worldId)) return false;
    if (!worlds.has(asset.worldId)) return true;
    return (
      named(asset) &&
      typeof asset.kind === 'string' &&
      ['character', 'prop', 'scene', 'style'].includes(asset.kind) &&
      (asset.looks === undefined || (Array.isArray(asset.looks) && asset.looks.every(look)))
    );
  });
}

async function checkLibraryWrite(file: string, key: string, bytes: Buffer) {
  // Even a legacy unconditional PUT or a removal must leave unreadable data intact.
  if (key === INDEX) {
    const previous = await readStoredIndex(file);
    if (bytes.length) {
      const next = decodeIndex(bytes, true);
      return () => recordTrashRemoval(file, previous, next);
    }
    return;
  }
  const current = await readStored(file);
  if (current !== null && !validWorldLibrary(current))
    throw new RelayError(500, 'WORLD_DATA_INVALID', '世界观文件格式异常，请检查存储或备份');
  if (bytes.length && !validWorldLibrary(bytes))
    throw new RelayError(400, 'INVALID_REQUEST', '世界观文件格式无效');
}

// A stale tab may have an unchanged canvas even though another tab moved its entry
// to the trash. Never acknowledge an edit to a project scheduled for automatic removal.
async function inTrash(file: string, key: string): Promise<boolean> {
  const id = /^frameout-(?:project|checkpoints)-([a-z0-9]+)$/.exec(key)?.[1];
  if (!id) return false;
  const { projects } = await readStoredIndex(file);
  return projects.some(entry => entry.id === id && entry.deletedAt !== undefined);
}

// Migration is independent of any open editor's revisions. Replaying an acknowledged or
// interrupted upload may reuse exact bytes, but must never change a pre-existing file.
async function createCopy(
  root: string,
  user: number,
  key: string,
  bytes: Buffer,
  boundary: unknown,
) {
  const invalid = () => new RelayError(400, 'INVALID_REQUEST', '上传的项目或素材格式无效');
  const conflict = () => new RelayError(409, 'VERSION_CONFLICT', '服务器上已有不同的项目或素材');
  if (!bytes.length) throw invalid();
  const file = storedFile(root, user, key);
  if (MEDIA.test(key)) {
    if (boundary !== undefined) throw invalid();
    return queue(file, async () => {
      const current = await readStored(file);
      if (!current) await writeStored(file, bytes);
      else if (!current.equals(bytes)) throw conflict();
    });
  }
  const id = /^frameout-project-([a-z0-9]{1,40})$/.exec(key)?.[1];
  if (!id || typeof boundary !== 'string' || !/^[1-9]\d*$/.test(boundary)) throw invalid();
  const size = Number(boundary);
  if (size > bytes.length) throw invalid();
  const canvas = bytes.subarray(0, size);
  const versions = bytes.subarray(size);
  const peer = storedFile(root, user, `frameout-checkpoints-${id}`);
  await inProjectTurn(root, user, async () => {
    const index = await readStoredIndex(storedFile(root, user, INDEX));
    const listed = index.projects.find(row => row.id === id);
    if (listed?.deletedAt !== undefined || listed?.storage === 'legacy') throw conflict();
    const current = await readStored(file);
    const history = await readStored(peer);
    if (history && (!versions.length || !history.equals(versions))) throw conflict();
    if (current) {
      if (!current.equals(canvas) || (!history && versions.length)) throw conflict();
      cancelProjectPurge(file);
      return;
    }
    if (listed) throw conflict();
    // Write the canvas last. A retry can finish a matching, interrupted history write.
    if (!history && versions.length) await writeStored(peer, versions);
    await writeStored(file, canvas);
    cancelProjectPurge(file);
  });
}

export function storageRoutes(settings: Settings, fetchImpl: FetchImpl): Router {
  const router = express.Router();
  const root = settings.storageDirectory;
  const enabled = Boolean(root && settings.accountApi);
  // Whether the page should keep a signed-in person's work here.
  router.get('/', (_req, res) => {
    if (enabled) res.set('x-frameout-create', '1');
    res.json({ enabled });
  });
  if (!enabled) return router;
  const who = whoIs(settings, fetchImpl);

  router.use('/:key', async (req, res, next) => {
    const key = String(req.params.key);
    if (!KEY.test(key)) return send(res, failure(404, 'NOT_FOUND', '接口不存在'));
    const user = await who(req.headers.authorization).catch(() => undefined);
    if (user === undefined)
      return send(res, failure(503, 'ACCOUNT_UNAVAILABLE', '账号服务暂时不可用'));
    if (user === null) return send(res, failure(401, 'SIGN_IN_REQUIRED', '请先登录帧外账号'));
    res.locals.user = user;
    res.locals.file = storedFile(root!, user, key);
    next();
  });
  router.get('/:key', async (req, res) => {
    if (libraryKey(req.params.key) || relatedProjectFile(req.params.key)) {
      // A replacement after this stat may cause a conservative conflict, never approval of stale data.
      const revision = await revisionOf(res.locals.file as string).catch(() => null);
      if (!revision) return send(res, failure(503, 'STORAGE_UNAVAILABLE', '项目存储暂时不可用'));
      res.set(STORAGE_REVISION, revision);
      if (revision === 'missing')
        return void res.set('cache-control', 'no-store').status(404).end();
    }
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
  // Both parts share the ordinary upload limit. Keep this route distinct from PUT so
  // an older server cannot interpret a conditional creation as an unconditional replace.
  router.post('/:key/create', express.raw({ type: () => true, limit: LIMIT }), async (req, res) => {
    try {
      const bytes = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      await createCopy(root!, res.locals.user as number, req.params.key, bytes, req.query.canvas);
      res.status(204).end();
    } catch (error) {
      if (!(error instanceof RelayError)) throw error;
      send(res, failure(error.status, error.code, error.message));
    }
  });
  // A delayed cleanup must match the acknowledged list, even when another device has
  // since restored or uploaded this project. Never accept media or legacy workspace keys.
  router.post('/:key/purge', async (req, res) => {
    const key = req.params.key;
    const id = /^frameout-project-([a-z0-9]{1,40})$/.exec(key)?.[1];
    const expected = req.get(STORAGE_REVISION);
    if (!id || !expected)
      return send(res, failure(400, 'INVALID_REQUEST', '请提供项目和已保存的列表版本'));
    const user = res.locals.user as number;
    const index = storedFile(root!, user, INDEX);
    try {
      await inProjectTurn(root!, user, async () => {
        if (
          expected === 'missing' ||
          expected !== (await revisionOf(index)) ||
          (await readStoredIndex(index)).projects.some(row => row.id === id) ||
          !(await purgeExpiredProject(
            storedFile(root!, user, key),
            storedFile(root!, user, `frameout-checkpoints-${id}`),
          ))
        )
          throw new RelayError(409, 'VERSION_CONFLICT', '项目列表已变化，已停止清理');
      });
      res.status(204).end();
    } catch (error) {
      const problem = error instanceof RelayError ? error : unavailable();
      send(res, failure(problem.status, problem.code, problem.message));
    }
  });
  // An empty body removes the value, as on the desktop.
  router.put('/:key', express.raw({ type: () => true, limit: LIMIT }), async (req, res) => {
    const file = res.locals.file as string;
    const bytes = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const user = res.locals.user as number;
    const peer = relatedProjectFile(req.params.key);
    const library = libraryKey(req.params.key);
    const versioned = Boolean(peer || library);
    const commit = async () => {
      const expected = req.get(STORAGE_REVISION);
      let afterSave: (() => void) | undefined;
      if (library) {
        if (expected !== undefined) {
          const current = await revisionOf(file).catch(() => null);
          if (!current) throw unavailable();
          if (expected !== current) {
            const message =
              req.params.key === INDEX ? '项目列表已更新' : '世界观已在别处修改，请刷新后重试';
            return send(res, failure(409, 'VERSION_CONFLICT', message));
          }
        }
        afterSave = await checkLibraryWrite(file, req.params.key, bytes);
      }
      if (peer) {
        const other = req.get(RELATED_REVISION);
        if (
          expected !== undefined &&
          bytes.length &&
          (await inTrash(storedFile(root!, user, INDEX), req.params.key))
        )
          return send(res, failure(409, 'VERSION_CONFLICT', '项目已移入回收站，请先备份当前编辑'));
        // A local-to-server copy may have stored the files but lost the response or failed
        // to add the index entry. A repeated create with identical bytes is a safe no-op.
        const current = await revisionOf(file);
        if (
          expected === 'missing' &&
          current !== 'missing' &&
          bytes.length &&
          (await readStored(file))?.equals(bytes)
        ) {
          cancelProjectPurge(file, storedFile(root!, user, peer));
          res.set(STORAGE_REVISION, current).status(204).end();
          return;
        }
        if (
          (expected !== undefined && expected !== current) ||
          (other !== undefined && other !== (await revisionOf(storedFile(root!, user, peer))))
        )
          return send(
            res,
            failure(409, 'VERSION_CONFLICT', '项目已在别处修改，请先备份当前编辑再刷新'),
          );
      }
      if (bytes.length) await writeStored(file, bytes);
      else await fs.rm(file, { force: true });
      if (peer && bytes.length) cancelProjectPurge(file, storedFile(root!, user, peer));
      afterSave?.();
      if (versioned) res.set(STORAGE_REVISION, await revisionOf(file));
      res.status(204).end();
    };
    if (MEDIA.test(req.params.key)) return queue(file, commit);
    if (!versioned) return commit();
    try {
      await inProjectTurn(root!, user, commit);
    } catch (error) {
      if (!(error instanceof RelayError)) throw error;
      send(res, failure(error.status, error.code, error.message));
    }
  });
  return router;
}
