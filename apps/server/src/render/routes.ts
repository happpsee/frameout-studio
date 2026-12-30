// The engine API's render and file routes: upload clips, pictures and music, ask for a film made
// of them and of finished tasks, wait for it, take the MP4.
import express, { type Request, type RequestHandler, type Response, type Router } from 'express';
import { failure, RelayError, send } from '../relay.ts';
import { EngineError } from '../engine/task.ts';
import { sendResult } from '../object-store.ts';
import type { Render, Renders } from './renders.ts';
import { readSpec } from './spec.ts';

const STATUS: Record<string, number> = {
  NOT_FOUND: 404,
  NOT_FINISHED: 409,
  RENDER_INPUT_IN_USE: 409,
  INVALID_TASK: 400,
  RENDER_DELETE_FAILED: 503,
};
const MEDIA = /^(image|video|audio)\/[\w.+-]+$/;

const handle =
  (route: (req: Request, res: Response) => unknown): RequestHandler =>
  async (req, res) => {
    try {
      await route(req, res);
    } catch (error) {
      if (error instanceof RelayError) send(res, failure(error.status, error.code, error.message));
      else if (error instanceof EngineError)
        send(res, failure(STATUS[error.code] ?? 500, error.code, error.message));
      else throw error;
    }
  };
const reply = (res: Response, status: number, value: unknown) =>
  send(res, { status, body: JSON.stringify(value) });
/** What a caller sees of a render. */
export const shownRender = ({
  spec: _spec,
  caller: _caller,
  callback: _callback,
  ...render
}: Render) => render;
const shown = shownRender;
const caller = (res: Response) => res.locals.caller as string;

/** Mounted after auth and before the JSON parser. Limit the declared and decoded sizes. */
export function fileUpload(router: Router, renders: Renders, limitMb: number) {
  const limit = limitMb * 1024 * 1024;
  const parse = express.raw({ type: () => true, limit });
  const tooLarge = failure(
    413,
    'BODY_TOO_LARGE',
    `单个上传文件不能超过 ${limitMb} MiB，请缩小文件后重试`,
  );
  router.post(
    '/files',
    (req, res, next) => {
      if (Number(req.headers['content-length']) > limit) return send(res, tooLarge);
      parse(req, res, error => {
        if (error?.type === 'entity.too.large') return send(res, tooLarge);
        next(error);
      });
    },
    handle(async (req, res) => {
      const mime = String(req.headers['content-type'] ?? '')
        .split(';')[0]
        .trim();
      if (!MEDIA.test(mime) || !Buffer.isBuffer(req.body) || !req.body.length)
        throw new RelayError(400, 'INVALID_REQUEST', '请上传图片、视频或音频，并写明 Content-Type');
      reply(res, 201, await renders.saveFile(caller(res), mime, req.body));
    }),
  );
}

export function renderRoutes(
  router: Router,
  renders: Renders,
  callbackOf: (value: unknown) => string | undefined,
) {
  router.delete(
    '/files/:id',
    handle(async (req, res) => {
      await renders.removeFile(caller(res), String(req.params.id));
      res.status(204).end();
    }),
  );
  router.post(
    '/renders',
    handle(async (req, res) => {
      const body = req.body as { metadata?: unknown; callback?: unknown } | undefined;
      const spec = readSpec(body);
      const callback = callbackOf(body?.callback);
      const render = await renders.add(caller(res), spec, body?.metadata, callback);
      reply(res, 202, shown(render));
    }),
  );
  router.get('/renders', (_req, res) =>
    reply(res, 200, { renders: renders.list(caller(res)).map(shown) }),
  );
  router.get(
    '/renders/:id',
    handle((req, res) => reply(res, 200, shown(renders.get(caller(res), String(req.params.id))))),
  );
  router.get(
    '/renders/:id/result',
    handle(async (req, res) => {
      const render = renders.get(caller(res), String(req.params.id));
      if (render.status !== 'succeeded') throw new EngineError('NOT_FINISHED', '渲染还没有结果');
      await sendResult(res, renders.store, {
        key: `renders/${render.id}.mp4`,
        file: renders.output(render),
        mime: 'video/mp4',
      });
    }),
  );
  router.delete(
    '/renders/:id',
    handle(async (req, res) => {
      await renders.remove(caller(res), String(req.params.id));
      res.status(204).end();
    }),
  );
}
