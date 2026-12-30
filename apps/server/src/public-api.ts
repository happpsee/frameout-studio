// The engine API for other systems: generate pictures and videos with a token, no page needed.
// Whoever runs the server gives each caller a token (FRAMEOUT_API_TOKENS) and gives the server
// its provider keys (FRAMEOUT_PLATFORM_<PROVIDER>_KEY). A caller sees only its own tasks.
// With accounts, a person's own token (fo_pat_…) works too, and also reaches their projects.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs/promises';
import express, { type Request, type RequestHandler, type Response } from 'express';
import { PROVIDER_CAPABILITIES, type OfficialProvider } from '@frameout/shared';
import { callerOfTask, generationUsage, type ApiTaskContext } from './api-usage.ts';
import { callbacks, readCallback } from './callbacks.ts';
import type { Settings } from './config.ts';
import type { Engine } from './engine/engine.ts';
import type { ImageFile } from './engine/execute-image.ts';
import { resultPath } from './engine/execute-image.ts';
import { readImageRequest, readVideoRequest } from './engine/routes.ts';
import { EngineError, isFinished, type TaskView } from './engine/task.ts';
import { OPENAPI } from './openapi.ts';
import { PERSONAL_TOKEN_PREFIX, whoIs } from './people.ts';
import { loadProjectOps, projectRoutes } from './projects-api.ts';
import { sendResult, type ObjectStore } from './object-store.ts';
import { Renders } from './render/renders.ts';
import { renderRoutes, shownRender } from './render/routes.ts';
import { failure, RelayError, send, type FetchImpl } from './relay.ts';

export const PUBLIC_API_PATH = '/api/v1';

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const digest = (value: string) => createHash('sha256').update(value).digest();
const invalid = (message: string) => new RelayError(400, 'INVALID_REQUEST', message);
const STATUS: Record<string, number> = {
  INVALID_TASK: 400,
  NOT_FOUND: 404,
  NOT_CANCELLABLE: 409,
  NOT_FINISHED: 409,
};

/** The caller a bearer token names, compared in constant time; null when it names none. */
export function callerOf(tokens: Settings['apiTokens'], header: string | undefined) {
  const given = digest(header?.startsWith('Bearer ') ? header.slice(7) : '');
  let found: string | null = null;
  for (const [token, name] of Object.entries(tokens))
    if (timingSafeEqual(digest(token), given)) found = name;
  return found;
}

/** What a caller sees of a task: never the request (it can hold large pictures). */
const shown = ({
  id,
  kind,
  provider,
  model,
  status,
  error,
  progress,
  createdAt,
  ...rest
}: TaskView) => ({
  id,
  kind,
  provider,
  model,
  status,
  ...(error ? { error } : {}),
  ...(progress === undefined ? {} : { progress }),
  metadata: (rest.context as ApiTaskContext | undefined)?.metadata,
  createdAt,
  ...(rest.finishedAt ? { finishedAt: rest.finishedAt } : {}),
});

/** Posts each finished task that has a callback address to it, once. */
function postFinishedTasks(engine: Engine, post: ReturnType<typeof callbacks>) {
  const called = new Set<string>();
  engine.subscribe(event => {
    if (event.type !== 'task' || !isFinished(event.task.status)) return;
    const url = (event.task.context as ApiTaskContext | undefined)?.callback;
    if (!url || called.has(event.task.id)) return;
    called.add(event.task.id);
    void post(url, { type: 'task', data: shown(event.task) });
  });
}

/** Renders that read the caller's finished tasks, and post each finished one to its callback. */
function rendersOf(
  engine: Engine,
  directory: string,
  store: ObjectStore | null,
  post: ReturnType<typeof callbacks> | null,
) {
  return new Renders(
    directory,
    store,
    (caller, id) => {
      const task = engine.list().find(item => item.id === id);
      if (!task || callerOfTask(task) !== caller || task.status !== 'succeeded') return null;
      return { path: resultPath(directory, id), mime: (task.result as ImageFile).mime };
    },
    render => {
      if (post && render.callback)
        void post(render.callback, { type: 'render', data: shownRender(render) });
    },
  );
}

export function publicApiRoutes(
  engine: Engine,
  engineReady: Promise<void>,
  directory: string,
  settings: Settings,
  store: ObjectStore | null = null,
  fetchImpl: FetchImpl = fetch,
) {
  const keyed = Object.keys(settings.platformKeys) as OfficialProvider[];
  for (const provider of keyed)
    engine.setKey(provider, settings.catalog.baseUrls[provider], settings.platformKeys[provider]!);

  const router = express.Router();
  const handle =
    (route: (req: Request, res: Response) => unknown): RequestHandler =>
    async (req, res) => {
      try {
        await route(req, res);
      } catch (error) {
        if (error instanceof RelayError)
          send(res, failure(error.status, error.code, error.message));
        else if (error instanceof EngineError)
          send(res, failure(STATUS[error.code] ?? 500, error.code, error.message));
        // The studio's project rules refuse an edit they cannot make (INVALID_OPERATION…).
        else if (/^INVALID_/.test(String((error as { code?: unknown }).code)))
          send(
            res,
            failure(400, String((error as { code: string }).code), (error as Error).message),
          );
        else throw error;
      }
    };
  const reply = (res: Response, status: number, value: unknown) =>
    send(res, { status, body: JSON.stringify(value) });

  // Finished results are copied to the object store; a failed copy leaves the local file in use.
  engine.subscribe(event => {
    if (!store || event.type !== 'task' || event.task.status !== 'succeeded') return;
    if (!callerOfTask(event.task)) return;
    const { id, result } = event.task;
    void store
      .put(`tasks/${id}`, resultPath(directory, id), (result as ImageFile).mime)
      .catch(() => {});
  });
  // A caller that gave a callback address hears once when its task or render is done.
  const { callbackSecret } = settings;
  const post = callbackSecret ? callbacks(callbackSecret, fetchImpl) : null;
  if (post) postFinishedTasks(engine, post);
  const renders = rendersOf(engine, directory, store, post);
  const callbackOf = (value: unknown) => readCallback(value, callbackSecret);
  // A restored render may use a completed generation before the first HTTP request arrives.
  const ready = engineReady.then(() => renders.start());
  ready.catch(() => {});

  router.get('/openapi.json', (_req, res) => void res.json(OPENAPI));
  // People's own tokens, checked by the account backend; their projects are in server storage.
  const people = settings.accountApi ? whoIs(settings, fetchImpl) : null;
  const root = people ? settings.storageDirectory : undefined;
  router.use(async (req, res, next) => {
    const header = req.headers.authorization;
    let name = callerOf(settings.apiTokens, header);
    if (!name && people && header?.startsWith(`Bearer ${PERSONAL_TOKEN_PREFIX}`)) {
      const user = await people(header).catch(() => undefined);
      if (user === undefined)
        return send(res, failure(503, 'ACCOUNT_UNAVAILABLE', '账号服务暂时不可用'));
      if (user !== null) [name, res.locals.user] = [`user:${user}`, user];
    }
    if (!name) return send(res, failure(401, 'UNAUTHORIZED', '缺少或无效的 API 令牌'));
    res.locals.caller = name;
    ready.then(() => next(), next);
  });

  /** The caller's own task, or 404 as if it did not exist. */
  const own = (res: Response, id: string) => {
    const task = engine.list().find(item => item.id === id);
    if (!task || callerOfTask(task) !== res.locals.caller)
      throw new EngineError('NOT_FOUND', '找不到这个任务');
    return task;
  };

  const usage = generationUsage(engine, directory, settings.apiLimits);
  router.get(
    '/usage',
    handle(async (_req, res) => reply(res, 200, await usage.get(res.locals.caller))),
  );
  const add = (kind: 'image' | 'video') =>
    handle(async (req, res) => {
      const body: unknown = req.body;
      if (!isObject(body)) throw invalid('请求格式不正确');
      const provider = body.provider as OfficialProvider;
      if (!keyed.includes(provider))
        throw new RelayError(400, 'PROVIDER_OFF', `这台服务没有配置 ${String(provider)} 的 Key`);
      if (kind === 'video' && !PROVIDER_CAPABILITIES[provider].video)
        throw invalid('这个服务商不能生成视频');
      const { model } = body;
      const callback = callbackOf(body.callback);
      if (typeof model !== 'string' || !model || model.length > 200) throw invalid('模型名无效');
      const task = await usage.add({
        id: `api_${randomBytes(12).toString('hex')}`,
        kind,
        provider,
        // The operator's gateway when there is one (FRAMEOUT_<PROVIDER>_BASE_URL).
        baseUrl: settings.catalog.baseUrls[provider],
        model,
        request: kind === 'video' ? readVideoRequest(body) : readImageRequest(body),
        context: {
          caller: res.locals.caller as string,
          metadata: body.metadata,
          ...(callback ? { callback } : {}),
        },
      });
      reply(res, 202, shown(task));
    });
  router.post('/images', add('image'));
  router.post('/videos', add('video'));

  router.get('/tasks', (_req, res) => {
    const tasks = engine.list().filter(task => callerOfTask(task) === res.locals.caller);
    reply(res, 200, { tasks: tasks.map(shown) });
  });
  router.get(
    '/tasks/:id',
    handle((req, res) => reply(res, 200, shown(own(res, String(req.params.id))))),
  );
  router.post(
    '/tasks/:id/cancel',
    handle(async (req, res) => {
      const { id } = own(res, String(req.params.id));
      reply(res, 200, shown(await engine.cancel(id)));
    }),
  );
  router.get(
    '/tasks/:id/result',
    handle(async (req, res) => {
      const task = own(res, String(req.params.id));
      if (task.status !== 'succeeded') throw new EngineError('NOT_FINISHED', '任务还没有结果');
      await sendResult(res, store, {
        key: `tasks/${task.id}`,
        file: resultPath(directory, task.id),
        mime: (task.result as ImageFile).mime,
      });
    }),
  );
  // Done with a finished task: forget it and its file.
  router.delete(
    '/tasks/:id',
    handle(async (req, res) => {
      const task = own(res, String(req.params.id));
      const { id } = task;
      await usage.remove(task);
      await fs.rm(resultPath(directory, id), { force: true });
      await store?.remove(`tasks/${id}`).catch(() => {});
      res.status(204).end();
    }),
  );
  renderRoutes(router, renders, callbackOf);
  if (root) {
    const ops = loadProjectOps();
    ops.catch(() => {});
    projectRoutes(router, root, ops, handle, renders, callbackOf);
  }
  return router;
}
