import path from 'node:path';
import express, { type ErrorRequestHandler, type RequestHandler, type Response } from 'express';
import { PROVIDERS_PATH, RELAY_PATH, isTeamBilling } from '@frameout/shared';
import type { Settings } from './config.ts';
import { Engine } from './engine/engine.ts';
import { createImageExecutor } from './engine/execute-image.ts';
import { createVideoExecutor } from './engine/execute-video.ts';
import { createFileStore } from './engine/file-store.ts';
import { teamSession } from './engine/team-session.ts';
import { taskRoutes } from './engine/routes.ts';
import { agentRoutes } from './agent/routes.ts';
import { mcpRoutes } from './mcp.ts';
import { failure, relay, send, type FetchImpl } from './relay.ts';
import { MEDIAKIT_PROXY, mediakitRoutes } from './mediakit.ts';
import { publicShareRoutes } from './share-proxy.ts';
import { ACCOUNT_PATH, accountRelay, accountRoutes, backend } from './account.ts';
import { startHoldSweeper } from './video-holds.ts';
import { PAY_NOTIFY_PATH, payNotifyRoutes, startPaymentReconciler } from './payments.ts';
import { VOICE_PATH, voiceRoutes } from './voice.ts';
import { OIDC_PATH, oidcRoutes } from './oidc.ts';
import { providerRoutes } from './manifests.ts';
import { PUBLIC_API_PATH, publicApiRoutes } from './public-api.ts';
import { STORAGE_PATH, storageRoutes } from './storage.ts';
import { objectStoreFromEnv, type ObjectStore } from './object-store.ts';

// The page is small and names the current build's files, so it is always revalidated.
const HTML_HEADERS = { 'cache-control': 'no-cache' };

/** Rejects requests whose Host is not allowed (desktop: loopback only, against DNS rebinding). */
function trustedHost(allowedHosts: readonly string[]): RequestHandler {
  return (req, res, next) => {
    const raw = `http://${req.headers.host ?? ''}`;
    const host = URL.canParse(raw) ? new URL(raw).hostname : '';
    if (allowedHosts.includes(host)) return next();
    send(res, failure(400, 'INVALID_HOST', '请求地址无效'));
  };
}

/** A page on another site must not call the API from the user's browser. */
const sameOrigin: RequestHandler = (req, res, next) => {
  const { origin, host } = req.headers;
  if (origin === undefined || (URL.canParse(origin) && new URL(origin).host === host))
    return next();
  send(res, failure(403, 'CROSS_ORIGIN_BLOCKED', '只允许从本站页面发起请求'));
};

export interface AppOptions {
  fetch?: FetchImpl;
  /** Where the engine API keeps results; by default from FRAMEOUT_S3_* in the environment. */
  objectStore?: ObjectStore | null;
}

export function createApp(
  settings: Settings,
  { fetch: fetchImpl = globalThis.fetch, objectStore = objectStoreFromEnv() }: AppOptions = {},
): express.Express {
  const app = express();
  app.disable('x-powered-by');
  if (settings.allowedHosts) app.use(trustedHost(settings.allowedHosts));

  app.use('/api', sameOrigin);
  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', service: 'frameout-api' });
  });
  app.get('/api/ready', async (_req, res) => {
    const api = settings.accountApi;
    res.set('cache-control', 'no-store');
    if (api) {
      try {
        const check = await fetchImpl(api.url + '/ready', {
          headers: { 'x-internal-token': api.token },
          signal: AbortSignal.timeout(3000),
          redirect: 'error',
        });
        const body = check.ok ? await check.json() : null;
        if (body && typeof body === 'object' && 'status' in body && body.status === 'ok') {
          res.json({ status: 'ok' });
          return;
        }
      } catch {
        // Keep internal addresses, secrets and database errors out of public probes.
      }
    }
    res.status(503).json({ status: 'unavailable' });
  });
  app.post(
    [RELAY_PATH, RELAY_PATH + '/team'],
    express.json({ limit: settings.requestLimit }),
    async (req, res) => {
      // A call paid from a 帧外账号 carries the user's sign-in instead of a key.
      const paidByAccount = (req.body as { account?: unknown } | undefined)?.account === true;
      if (/\/team\/?$/i.test(req.path) && (!paidByAccount || !isTeamBilling(req.body?.teamBilling)))
        return send(res, failure(400, 'BAD_TEAM_BILLING', '请重新选择项目付款来源'));
      send(
        res,
        paidByAccount
          ? await accountRelay(req.body, req.headers.authorization, settings, fetchImpl)
          : await relay(req.body, settings, fetchImpl),
      );
    },
  );
  app.use(OIDC_PATH, oidcRoutes(settings, fetchImpl));
  let taskEngine: Engine | undefined;
  app.use(
    PROVIDERS_PATH,
    providerRoutes(settings, baseUrl => taskEngine?.setKey('manifest', baseUrl, null)),
  );
  app.use(ACCOUNT_PATH, accountRoutes(settings, fetchImpl));
  app.use('/s', publicShareRoutes(settings, fetchImpl));
  app.use(STORAGE_PATH, storageRoutes(settings, fetchImpl));
  app.use(PAY_NOTIFY_PATH, payNotifyRoutes(settings, fetchImpl));
  // In the cloud: holds nobody came back for are settled or given back; unpaid orders checked.
  if (settings.accountApi && settings.sweepHolds) {
    startHoldSweeper(settings, fetchImpl, (method, route, o) =>
      backend(settings, fetchImpl, method, route, o),
    );
    startPaymentReconciler(settings, fetchImpl);
  }
  if (settings.tasksDirectory) {
    const directory = settings.tasksDirectory;
    const accountRelayUrl = settings.cloudUrl ? settings.cloudUrl + RELAY_PATH : undefined;
    const image = createImageExecutor({
      directory,
      timeoutMs: settings.imageTimeout,
      fetchImpl,
      accountRelayUrl,
      catalog: settings.catalog,
    });
    const video = createVideoExecutor({
      directory,
      timeoutMs: settings.queryTimeout,
      fetchImpl,
      accountRelayUrl,
      catalog: settings.catalog,
    });
    const engine = new Engine({
      store: createFileStore(directory),
      execute: (task, execution) => (task.kind === 'video' ? video : image)(task, execution),
    });
    taskEngine = engine;
    const started = engine.start();
    // A video with reference images and audio may send up to Ark's 64 MB.
    const limit = Math.max(settings.requestLimit, 64 * 1024 * 1024);
    // The page's own task routes take keys and have no sign-in: only on the user's computer.
    if (settings.allowedHosts) {
      app.post(
        '/api/tasks/team-session',
        express.json({ limit: '2kb' }),
        teamSession(engine, settings.cloudUrl, fetchImpl),
      );
      app.use(
        '/api/tasks',
        express.json({ limit }),
        taskRoutes(engine, directory, started, settings.catalog),
      );
    }
    // For the operator's callers, or for people's own tokens when accounts keep their work here.
    if (
      Object.keys(settings.apiTokens).length ||
      (settings.accountApi && settings.storageDirectory)
    )
      app.use(
        PUBLIC_API_PATH,
        express.json({ limit }),
        async (_req, _res, next) => {
          await started;
          next();
        },
        publicApiRoutes(engine, started, directory, settings, objectStore, fetchImpl),
      );
    if (!settings.allowedHosts && settings.accountApi && settings.storageDirectory)
      app.use('/api/mcp', mcpRoutes(settings, fetchImpl));
  }
  if (settings.agentToken) app.use('/api/agent', agentRoutes(settings.agentToken));
  // 精剪: clips and edits go to AI MediaKit with the user's own key.
  app.use(MEDIAKIT_PROXY, mediakitRoutes(fetchImpl, settings.requestLimit));
  // 配音: a personal key or an explicitly selected account balance.
  app.use(VOICE_PATH, voiceRoutes(settings, fetchImpl));
  app.use('/api', (_req, res) => {
    send(res, failure(404, 'NOT_FOUND', '接口不存在'));
  });

  // The built UI. Any path without a file extension is a page of the single-page app.
  const noCacheHtml = (res: Response, file: string) => {
    if (file.endsWith('.html')) res.set(HTML_HEADERS);
  };
  app.use(express.static(settings.frontendDist, { setHeaders: noCacheHtml }));
  app.get('/{*path}', (req, res) => {
    if (path.extname(req.path)) return void send(res, failure(404, 'NOT_FOUND', '文件不存在'));
    res.sendFile('index.html', { root: settings.frontendDist, headers: HTML_HEADERS }, error => {
      if (error) send(res, failure(404, 'FRONTEND_NOT_BUILT', '前端尚未构建，请先运行 pnpm build'));
    });
  });

  const onError: ErrorRequestHandler = (error, _req, res, _next) => {
    if (res.headersSent) return void res.destroy();
    const type = (error as { type?: unknown } | null)?.type;
    if (type === 'entity.too.large')
      send(res, failure(413, 'BODY_TOO_LARGE', '数据过大，请减小图片或请求大小后重试'));
    else if (type === 'entity.parse.failed')
      send(res, failure(400, 'INVALID_JSON', '请求正文不是有效的 JSON'));
    // Never echo internal errors; they can include request data.
    else send(res, failure(500, 'INTERNAL_ERROR', '服务内部错误'));
  };
  app.use(onError);
  return app;
}
