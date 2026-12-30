// The task engine over HTTP, with an SSE event stream (docs/architecture/task-engine.md §4.6).
// Desktop only. Never log a request body: it carries the API key.
import fs from 'node:fs/promises';
import express, { type Request, type RequestHandler, type Response } from 'express';
import { isTeamBilling, type Catalog } from '@frameout/shared';
import { apiKeyOf, endpointOf, failure, RelayError, send } from '../relay.ts';
import { platformTask, type Engine } from './engine.ts';
import { resultPath, type ImageFile, type ImageRequest } from './execute-image.ts';
import type { VideoRequest } from './execute-video.ts';
import { EngineError, validQuote, type TaskView } from './task.ts';

const ENGINE_STATUS: Record<string, number> = {
  INVALID_TASK: 400,
  NOT_FOUND: 404,
  NOT_CANCELLABLE: 409,
  NOT_FINISHED: 409,
  INVALID_TRANSITION: 409,
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The request holds the prompt and reference images, which the page already has. Left out to keep events small. */
const view = ({ request: _request, ...task }: TaskView) => task;
const ok = (res: Response, value: unknown) =>
  send(res, { status: 200, body: JSON.stringify(value) });
const invalid = (message: string) => new RelayError(400, 'INVALID_REQUEST', message);

export function readImageRequest(value: unknown): ImageRequest {
  if (!isObject(value) || typeof value.prompt !== 'string' || typeof value.size !== 'string')
    throw invalid('生成参数不正确');
  const { prompt, size, references } = value;
  if (references === undefined) return { prompt, size };
  if (!Array.isArray(references) || !references.every(item => typeof item === 'string'))
    throw invalid('参考图格式不正确');
  return { prompt, size, references };
}

export function readVideoRequest(value: unknown): VideoRequest {
  if (
    !isObject(value) ||
    typeof value.prompt !== 'string' ||
    typeof value.ratio !== 'string' ||
    typeof value.resolution !== 'string' ||
    typeof value.duration !== 'number' ||
    (value.reference !== undefined && typeof value.reference !== 'string') ||
    (value.lastFrame !== undefined && typeof value.lastFrame !== 'string')
  )
    throw invalid('生成参数不正确');
  const { prompt, ratio, resolution, duration, reference, lastFrame } = value;
  const strings = (list: unknown) =>
    list === undefined
      ? []
      : Array.isArray(list) && list.every(item => typeof item === 'string')
        ? list
        : null;
  const images = strings(value.images);
  const audios = strings(value.audios);
  if (!images || !audios) throw invalid('参考素材格式不正确');
  return {
    prompt,
    ratio,
    resolution,
    duration,
    ...(reference ? { reference } : {}),
    ...(lastFrame ? { lastFrame } : {}),
    ...(images.length ? { images } : {}),
    ...(audios.length ? { audios } : {}),
  };
}

/** Turns the errors a caller can cause into replies; anything else goes to the app's error handler. */
const handle =
  (route: (req: Request, res: Response) => unknown): RequestHandler =>
  async (req, res) => {
    try {
      await route(req, res);
    } catch (error) {
      if (error instanceof RelayError) send(res, failure(error.status, error.code, error.message));
      else if (error instanceof EngineError)
        send(res, failure(ENGINE_STATUS[error.code] ?? 500, error.code, error.message));
      else throw error;
    }
  };

// The token API can share this engine. Only a local task may be shown or acted upon here.
function desktop(task: TaskView | undefined) {
  if (!task || platformTask(task)) throw new EngineError('NOT_FOUND', '找不到这个任务');
  return task;
}

const snapshot = (engine: Engine) =>
  engine
    .list()
    .filter(task => !platformTask(task))
    .map(view);

function watchDesktop(engine: Engine, res: Response) {
  res.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  const write = (event: unknown) => res.write(`data: ${JSON.stringify(event)}\n\n`);
  const tasks = snapshot(engine);
  // A removal event only has an id. Forget ids this connection has actually seen.
  const visible = new Set(tasks.map(task => task.id));
  write({ type: 'snapshot', tasks });
  const stop = engine.subscribe(event => {
    if (event.type === 'removed') {
      if (visible.delete(event.id)) write(event);
    } else if (!platformTask(event.task)) {
      visible.add(event.task.id);
      write({ type: 'task', task: view(event.task) });
    }
  });
  res.on('close', stop);
}

/** Mounted at /api/tasks after a JSON body parser. `ready` is the engine's start(). */
export function taskRoutes(
  engine: Engine,
  directory: string,
  ready: Promise<void>,
  catalog: Catalog,
): express.Router {
  // Requests wait for it and report its failure; this only stops it crashing the process first.
  ready.catch(() => {});
  const router = express.Router();
  const own = (id: string) => desktop(engine.list().find(task => task.id === id));
  router.use(async (_req, _res, next) => {
    await ready;
    next();
  });

  router.post(
    ['/', '/team'],
    handle(async (req, res) => {
      const body: unknown = req.body;
      if (!isObject(body)) throw invalid('请求格式不正确');
      const { provider, base, scheme } = endpointOf(body, catalog);
      const apiKey = apiKeyOf(body, scheme);
      const { id, model, context, teamBilling, quotedMarkup } = body;
      if (isObject(context) && ('caller' in context || 'callback' in context))
        throw invalid('本机任务不能设置 API 调用方或回调');
      if (!validQuote(quotedMarkup)) throw invalid('账号报价无效');
      if ((req.path !== '/' || teamBilling !== undefined) && !isTeamBilling(teamBilling))
        throw invalid('项目付款信息无效');
      const kind = body.kind === 'video' ? 'video' : 'image';
      if (typeof model !== 'string' || !model || model.length > 200) throw invalid('模型名无效');
      const task = await engine.add(
        {
          id: typeof id === 'string' ? id : '',
          kind,
          provider,
          baseUrl: base,
          model,
          teamBilling,
          quotedMarkup,
          request:
            kind === 'video' ? readVideoRequest(body.request) : readImageRequest(body.request),
          context,
        },
        apiKey,
      );
      // An idempotent retry can return a pre-existing task with the same id.
      ok(res, { task: view(desktop(task)) });
    }),
  );

  router.post(
    '/keys',
    handle((req, res) => {
      const body: unknown = req.body;
      if (!isObject(body)) throw invalid('请求格式不正确');
      const { provider, base, scheme } = endpointOf(body, catalog);
      const apiKey = body.apiKey === null ? null : apiKeyOf(body, scheme);
      engine.setDesktopKey(provider, base, apiKey);
      ok(res, { ok: true });
    }),
  );

  router.get('/', (_req, res) => ok(res, { tasks: snapshot(engine) }));
  router.get('/events', (_req, res) => watchDesktop(engine, res));

  router.post(
    '/:id/cancel',
    handle(async (req, res) => {
      const { id } = own(String(req.params.id));
      ok(res, { task: view(await engine.cancel(id)) });
    }),
  );

  router.get(
    '/:id/result',
    handle((req, res) => {
      const task = own(String(req.params.id));
      if (task.status !== 'succeeded') throw new EngineError('NOT_FINISHED', '任务还没有结果');
      const { mime } = task.result as ImageFile;
      // dotfiles: the user-data folder is under ~/.config on Linux.
      res
        .type(mime)
        .set('cache-control', 'no-store')
        .sendFile(resultPath(directory, task.id), { dotfiles: 'allow' }, error => {
          if (error && !res.headersSent)
            send(res, failure(404, 'RESULT_MISSING', '结果文件不存在，请重新生成'));
        });
    }),
  );

  router.post(
    '/:id/ack',
    handle(async (req, res) => {
      const { id } = own(String(req.params.id));
      await engine.acknowledge(id);
      await fs.rm(resultPath(directory, id), { force: true });
      ok(res, { ok: true });
    }),
  );

  return router;
}
