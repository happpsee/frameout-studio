// 帧外账号: a user can sign in to FRAMEOUT and pay from a balance instead of bringing a key.
//
// The same server runs in two places. On the user's computer (desktop sidecar, local web) it has
// no platform keys and no account backend: it forwards account requests and 帧外账号 calls to the
// FRAMEOUT cloud (cloudUrl). In the cloud it has both: it asks the account backend (FastAPI) who is
// signed in, holds the call's estimated cost, calls the provider with FRAMEOUT's own key, then
// settles the hold when the call succeeds and voids it when it fails.
import { episodeMedia } from './episode-media.ts';
import express, { type Router } from 'express';
import {
  accountPriceFen,
  imagePrice,
  isTeamBilling,
  OFFICIAL_BASE_URLS,
  RELAY_PATH,
  videoPrice,
  billedVideo,
  VIDEO_MANIFESTS,
  type OfficialProvider,
} from '@frameout/shared';
import { forwardUpload } from './share-proxy.ts';
import type { Settings } from './config.ts';
import {
  failure,
  relay,
  RelayError,
  send,
  validateTarget,
  type FetchImpl,
  type Reply,
  type Target,
} from './relay.ts';
import {
  finishTask,
  queriedTask,
  submittedTask,
  taskOutcome,
  type Backend,
} from './video-holds.ts';

const parsed = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

export const ACCOUNT_PATH = '/api/account';
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const REVOKE_ALL = '/enterprise/tokens/revoke-all';
const RECEIPTS = [
  '/enterprise/tokens/issue-once',
  '/enterprise/tokens/status',
  '/enterprise/tokens/revoke-request',
];
const strictRoute = (path: string) => path === REVOKE_ALL || RECEIPTS.includes(path);
/** The browser's account routes, and where each goes on the account backend. */
const BACKEND: Record<string, { method: string; path: string }> = {
  [`POST ${REVOKE_ALL}`]: { method: 'POST', path: REVOKE_ALL },
  'POST /enterprise/tokens': { method: 'POST', path: '/enterprise/tokens' },
  'POST /enterprise/tokens/revoke': { method: 'POST', path: '/enterprise/tokens/revoke' },
  'POST /register': { method: 'POST', path: '/accounts' },
  'POST /login': { method: 'POST', path: '/sessions' },
  'POST /logout': { method: 'DELETE', path: '/sessions' },
  'GET /me': { method: 'GET', path: '/me' },
  'GET /entries': { method: 'GET', path: '/me/entries' },
  'GET /payment-channels': { method: 'GET', path: '/payments/channels' },
  'POST /orders': { method: 'POST', path: '/me/orders' },
  'GET /shares': { method: 'GET', path: '/shares' },
  'GET /shares/policy': { method: 'GET', path: '/shares/policy' },
  // Personal API tokens, for the engine API and the agent plugin.
  'GET /tokens': { method: 'GET', path: '/me/tokens' },
  'POST /tokens': { method: 'POST', path: '/me/tokens' },
};

/** Team routes keep their method and path; each part of the path is a plain id. */
const TEAM_PATH = /^\/teams(\/[\w-]{1,64}){0,4}$/;
const TEAM_METHODS = new Set(['GET', 'POST', 'PATCH', 'DELETE']);
/** A top-up order the page waits on, by the order number the backend gave. */
const ORDER_PATH = /^\/orders\/(FO\w{1,30})$/;
const TOKEN_PATH = /^\/tokens\/(\d{1,12})$/;
function backendRoute(method: string, path: string) {
  if (method === 'POST' && RECEIPTS.includes(path)) return { method, path };
  if (TEAM_PATH.test(path) && TEAM_METHODS.has(method)) return { method, path };
  if (method === 'DELETE' && /^\/shares\/[\w-]{32}$/.test(path)) return { method, path };
  const order = ORDER_PATH.exec(path);
  if (order && method === 'GET') return { method, path: `/me/orders/${order[1]}` };
  const token = TOKEN_PATH.exec(path);
  if (token && method === 'DELETE') return { method, path: `/me/tokens/${token[1]}` };
  return BACKEND[`${method} ${path}`];
}
const hasBody = (method: string, path: string) =>
  (method === 'POST' || method === 'PATCH') && path !== '/logout';

const OFF = () => failure(503, 'ACCOUNT_OFF', '这台帧外还没连上帧外账号服务，请先用自己的 API Key');

async function reply(response: Response): Promise<Reply> {
  return { status: response.status, body: (await response.text()) || '{}' };
}

/** One request to the account backend, as the user (`authorization`) when given. */
export function backend(
  settings: Settings,
  fetchImpl: FetchImpl,
  method: string,
  path: string,
  o: { body?: unknown; authorization?: string } = {},
) {
  const api = settings.accountApi!;
  return fetchImpl(api.url + path, {
    method,
    headers: {
      'x-internal-token': api.token,
      ...(o.authorization ? { authorization: o.authorization } : {}),
      ...(o.body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: strictRoute(path) && typeof o.body === 'string' ? o.body : JSON.stringify(o.body),
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
  });
}

/** Pass team pictures or a short-lived download location back to the member. */
function mediaRoute(settings: Settings, fetchImpl: FetchImpl): express.RequestHandler {
  return async (req, res) => {
    const { team, hash } = req.params as { team: string; hash: string };
    if (!/^[\w-]{1,64}$/.test(team) || !/^[0-9a-f]{64}$/.test(hash))
      return send(res, failure(404, 'NOT_FOUND', '接口不存在'));
    const path = `/teams/${team}/media/${hash}`;
    const upload = req.method === 'PUT';
    const headers: Record<string, string> = {
      ...(req.headers.authorization ? { authorization: req.headers.authorization } : {}),
      ...(upload ? { 'content-type': String(req.headers['content-type']) } : {}),
    };
    const body = upload && Buffer.isBuffer(req.body) ? new Uint8Array(req.body) : undefined;
    let url: string;
    if (settings.accountApi) {
      url = settings.accountApi.url + path;
      headers['x-internal-token'] = settings.accountApi.token;
    } else if (settings.cloudUrl) url = settings.cloudUrl + ACCOUNT_PATH + path;
    else return send(res, OFF());
    try {
      const answer = await fetchImpl(url, {
        method: req.method,
        headers,
        body,
        redirect: upload ? 'error' : 'manual',
        signal: AbortSignal.timeout(60_000),
      });
      // The cloud and the desktop must never follow a signed URL with account/internal headers.
      if (answer.status === 302 && !upload) {
        const location = answer.headers.get('location') ?? '';
        if (!/^https?:\/\//i.test(location)) throw new Error('Invalid download URL');
        return void res
          .status(302)
          .set('cache-control', 'no-store')
          .set('location', location)
          .end();
      }
      res.status(answer.status);
      const type = answer.headers.get('content-type');
      if (type) res.type(type);
      const cache = answer.headers.get('cache-control');
      if (cache) res.set('cache-control', cache);
      res.send(Buffer.from(await answer.arrayBuffer()));
    } catch {
      send(res, failure(502, 'ACCOUNT_UNREACHABLE', '连不上帧外账号服务，请稍后重试'));
    }
  };
}

// Validate the exact destructive operation here, then pass the original JSON to FastAPI
// so it can also reject duplicate keys instead of silently taking the last subject.
function confirmedTarget(path: string, input: unknown) {
  if (!Buffer.isBuffer(input)) return;
  try {
    const json = new TextDecoder('utf-8', { fatal: true }).decode(input);
    const body = parsed(json);
    if (!isObject(body)) return;
    if (
      path === REVOKE_ALL &&
      (Object.keys(body).length !== 2 || body.scope !== 'sessions_and_tokens')
    )
      return;
    const { subject } = body;
    if (
      typeof subject === 'string' &&
      subject &&
      subject.trim() === subject &&
      [...subject].length <= 255 &&
      !/\p{C}/u.test(subject)
    )
      return json;
  } catch {
    // Invalid UTF-8 must not be replaced with a different subject.
  }
}

export function accountRoutes(settings: Settings, fetchImpl: FetchImpl): Router {
  const router = express.Router();
  router.post('/shares', (req, res) => forwardUpload(req, res, settings, fetchImpl, '/shares'));
  router.use(episodeMedia(settings, fetchImpl));
  const media = mediaRoute(settings, fetchImpl);
  router.get('/teams/:team/media/:hash', media);
  router.put('/teams/:team/media/:hash', express.raw({ type: 'image/*', limit: '20mb' }), media);
  router.post([REVOKE_ALL, ...RECEIPTS], express.raw({ type: 'application/json', limit: '8kb' }));
  // A published asset is a little JSON; its pictures go up one by one above.
  router.use(express.json({ limit: '256kb' }));
  router.all('/{*path}', async (req, res) => {
    const route = backendRoute(req.method, req.path);
    // The desktop can relay known user routes only. Operators must use the cloud server directly.
    if (!route || (!settings.accountApi && route.path.startsWith('/enterprise/')))
      return send(res, failure(404, 'NOT_FOUND', '接口不存在'));
    const authorization = req.headers.authorization;
    try {
      if (settings.accountApi) {
        let body = hasBody(req.method, req.path) ? req.body : undefined;
        if (strictRoute(route.path)) {
          body = confirmedTarget(route.path, body);
          if ((!body || req.url.includes('?')) && route.path !== REVOKE_ALL)
            return send(res, failure(422, 'INVALID_REQUEST', '请核对企业身份和请求参数'));
          if (!body || req.url.includes('?'))
            return send(
              res,
              failure(
                422,
                'INVALID_REVOCATION',
                '请提供唯一的企业身份并确认撤销全部会话和个人令牌',
              ),
            );
        }
        const answer = await backend(settings, fetchImpl, route.method, route.path, {
          body,
          authorization,
        });
        // Only the site placing the hold sets this price. Proxies forward the response unchanged.
        if (answer.ok && ['/me', '/login', '/register'].includes(req.path)) {
          const data: unknown = await answer.json();
          const account = req.path === '/me' ? data : isObject(data) && data.account;
          if (isObject(account)) account.model_markup = settings.markup;
          return send(res, { status: answer.status, body: JSON.stringify(data) });
        }
        return send(res, await reply(answer));
      }
      if (settings.cloudUrl) {
        const forwarded = await fetchImpl(settings.cloudUrl + ACCOUNT_PATH + req.path, {
          method: req.method,
          headers: {
            ...(authorization ? { authorization } : {}),
            ...(hasBody(req.method, '') ? { 'content-type': 'application/json' } : {}),
          },
          body: hasBody(req.method, '') ? JSON.stringify(req.body ?? {}) : undefined,
          redirect: 'error',
          signal: AbortSignal.timeout(15_000),
        });
        return send(res, await reply(forwarded));
      }
      send(res, OFF());
    } catch {
      send(res, failure(502, 'ACCOUNT_UNREACHABLE', '连不上帧外账号服务，请稍后重试'));
    }
  });
  return router;
}

/** What a call costs a 帧外账号, in fen; 0 for queries; null when there is no price for it. */
export function priceFen(target: Target, provider: OfficialProvider, markup: number) {
  if (target.method === 'GET') return 0;
  const body = target.body ?? {};
  let yuan: number | null;
  if (target.image) {
    const image = body.image;
    yuan = imagePrice({
      provider,
      model: typeof body.model === 'string' ? body.model : undefined,
      size: typeof body.size === 'string' ? body.size : undefined,
      references: Array.isArray(image) ? image.length : image ? 1 : 0,
    });
  } else if (target.video === 'create') {
    // Each service says in its manifest where its model, resolution and length are.
    const video = billedVideo(VIDEO_MANIFESTS[provider], target.path, body);
    yuan = videoPrice({
      provider,
      model: video.model || undefined,
      resolution: video.resolution || undefined,
      seconds: video.seconds,
    });
  } else if (target.path === '/chat/completions') yuan = 0.01;
  else yuan = null;
  return yuan === null ? null : accountPriceFen(yuan, markup);
}

/** A 帧外账号 call, paid from the signed-in user's balance. */
export async function accountRelay(
  envelope: unknown,
  authorization: string | undefined,
  settings: Settings,
  fetchImpl: FetchImpl,
): Promise<Reply> {
  if (!authorization) return failure(401, 'SIGNED_OUT', '先登录帧外账号');
  try {
    if (!settings.accountApi) {
      if (!settings.cloudUrl) return OFF();
      return await reply(
        await fetchImpl(
          settings.cloudUrl +
            RELAY_PATH +
            (isObject(envelope) && envelope.teamBilling !== undefined ? '/team' : ''),
          {
            method: 'POST',
            headers: { authorization, 'content-type': 'application/json' },
            body: JSON.stringify(envelope),
            redirect: 'error',
            signal: AbortSignal.timeout(settings.imageTimeout + 30_000),
          },
        ),
      );
    }
    return await platformCall(envelope, authorization, settings, fetchImpl);
  } catch (error) {
    if (error instanceof RelayError) return failure(error.status, error.code, error.message);
    return failure(502, 'ACCOUNT_UNREACHABLE', '连不上帧外账号服务，请稍后重试');
  }
}

async function platformCall(
  envelope: unknown,
  authorization: string,
  settings: Settings,
  fetchImpl: FetchImpl,
): Promise<Reply> {
  if (
    !isObject(envelope) ||
    envelope.provider === 'fal' ||
    envelope.provider === 'imagineart' ||
    !Object.hasOwn(OFFICIAL_BASE_URLS, String(envelope.provider))
  )
    return failure(400, 'UNSUPPORTED_PROVIDER', '帧外账号不支持这个服务商');
  const provider = envelope.provider as OfficialProvider;
  const { teamBilling } = envelope;
  if (teamBilling !== undefined && !isTeamBilling(teamBilling))
    return failure(400, 'BAD_TEAM_BILLING', '请重新选择项目付款来源');
  const key = settings.platformKeys[provider];
  if (!key)
    return failure(503, 'PLATFORM_UNAVAILABLE', '帧外账号暂时不支持这个服务商，请用自己的 Key');
  // FRAMEOUT's key and the official address; nothing the page sent can point the call elsewhere.
  const call = { ...envelope, apiKey: key, baseUrl: OFFICIAL_BASE_URLS[provider] };
  const target = validateTarget(call, settings.catalog);
  const fen = priceFen(target, provider, settings.markup);
  if (fen === null) return failure(400, 'NO_PRICE', '这个模型还没有帧外价格，请改用自己的 Key');
  let holdId: number | null = null;
  const submitsVideo = target.video === 'create';
  if (fen > 0) {
    // An older client may send no quote. Polling an already paid job must always remain possible.
    if (envelope.quotedMarkup !== undefined && envelope.quotedMarkup !== settings.markup)
      return failure(409, 'MODEL_PRICE_CHANGED', '账号计价倍率已变化，请刷新账号后核对报价再试');
    const detail = target.image ? '生成图片' : submitsVideo ? '生成视频' : '导演';
    const held = await backend(
      settings,
      fetchImpl,
      'POST',
      teamBilling ? '/holds/team' : '/holds',
      {
        body: { amount_fen: fen, detail, team_billing: teamBilling },
        authorization,
      },
    );
    if (!held.ok) return reply(held);
    holdId = ((await held.json()) as { hold_id: number }).hold_id;
  } else {
    // A query costs nothing, but only a signed-in user may make it, and only about their own task.
    const task = queriedTask(provider, target.path);
    const check = task ? `/me/tasks?task=${encodeURIComponent(task)}` : '/me';
    const me = await backend(settings, fetchImpl, 'GET', check, { authorization });
    if (!me.ok) return reply(me);
  }
  let result = await relay(call, settings, fetchImpl);
  // The provider refused FRAMEOUT's own key: not the user's doing, and nothing was charged.
  if (result.status === 401 || result.status === 403)
    result = failure(
      502,
      'PLATFORM_KEY_REFUSED',
      '帧外服务这边暂时出了问题，这次没有扣费。请稍后再试，或先改用自己的 Key',
    );
  const ask: Backend = (method, route, o) => backend(settings, fetchImpl, method, route, o);
  if (holdId !== null) {
    const answer = parsed(result.body);
    const done =
      result.status < 400 &&
      !(isObject(answer) && answer.error) &&
      (!submitsVideo || taskOutcome(provider, answer) !== false);
    // A video is paid for when it is made: its hold waits for the task.
    const task = done && submitsVideo ? submittedTask(provider, answer) : null;
    // When the hold cannot be told to wait (or no task came back), the call is settled now.
    const waiting = task
      ? await ask('POST', `/holds/${holdId}/task`, { body: { task } }).then(
          answer => answer.ok,
          () => false,
        )
      : false;
    if (!waiting)
      await ask('POST', `/holds/${holdId}/${done ? 'settle' : 'void'}`, {
        body: done ? {} : undefined,
      }).catch(() => {
        /* The hold stays open; the cloud's sweep gives it back later. */
      });
  } else if (target.method === 'GET') {
    // The user's app asking about a video: when it is over, its hold is settled or given back.
    const task = queriedTask(provider, target.path);
    const ok = task && result.status < 400 ? taskOutcome(provider, parsed(result.body)) : null;
    if (task && ok !== null) await finishTask(ask, task, ok).catch(() => {});
  }
  return result;
}
