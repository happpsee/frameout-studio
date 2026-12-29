// A request-scoped relay for the supported official providers.
//
// Do not log envelopes or upstream errors: they may contain the caller's key.
// No redirects, retries, cookies, incoming authorization headers, or response cache.
import type { Response as ExpressResponse } from 'express';
import {
  customVideo,
  officialCatalog,
  FLUX_IMAGE,
  IMAGINEART_IMAGE,
  imagineArtRoute,
  isSigningKey,
  KLING_JWT_SCHEME,
  manifestAuthorization,
  manifestRequestUrl,
  OFFICIAL_BASE_URLS,
  WAN_ASYNC_HEADER,
  routeOf,
  VIDEO_MANIFESTS,
  type ApiErrorBody,
  type Catalog,
  type OfficialProvider,
  type VideoCalls,
} from '@frameout/shared';
import type { Settings } from './config.ts';

/** Node's fetch reports its own header and body timeouts with these codes. */
const UPSTREAM_TIMEOUT_CODES = new Set([
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
]);
const TIMEOUT_MESSAGE = '供应商响应超时，未自动重试；已提交的生成请求可能仍在处理中';
const UNAVAILABLE_MESSAGE = '无法连接供应商，请检查接口状态后重试';

/** `body` is JSON text. */
export interface Reply {
  status: number;
  body: string;
}

/** Where a call goes: a built-in provider, or one of the operator's video services. */
export interface Endpoint {
  provider: OfficialProvider | 'manifest';
  /** The address calls are sent to: the operator's gateway, or the official one. */
  base: string;
  manifest: VideoCalls | null;
  /** The word before the key in the Authorization header. */
  scheme: string;
}

export interface Target {
  provider: Endpoint['provider'];
  url: string;
  method: 'GET' | 'POST';
  body: Record<string, unknown> | undefined;
  image: boolean;
  /** The path asked for, after the base URL. */
  path: string;
  /** For a video service: whether this creates a task or asks about one, as its manifest says. */
  video: 'create' | 'poll' | null;
  scheme: string;
  /** Headers a provider needs beyond the key and content type. */
  headers: Record<string, string>;
  /** Non-enumerable, so logging or serializing a target never prints the key. */
  readonly apiKey: string;
}

export type FetchImpl = (url: string, init: RequestInit) => Promise<Response>;

export class RelayError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function failure(
  status: number,
  code: string,
  message: string,
  upstreamCode?: string,
): Reply {
  const body: ApiErrorBody = {
    error: { code, message, ...(upstreamCode ? { upstreamCode } : {}) },
  };
  return { status, body: JSON.stringify(body) };
}

export const send = (res: ExpressResponse, reply: Reply) =>
  res
    .status(reply.status)
    .set({ 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
    .type('json')
    .send(reply.body);

export function redactMessage(value: unknown, ...keys: string[]): string {
  let message = typeof value === 'string' ? value : '';
  for (const key of new Set(keys.filter(Boolean))) {
    // Providers may echo the key URL-encoded, so hide that form too.
    for (const secret of new Set([key, encodeURIComponent(key)]))
      message = message.split(secret).join('[已隐藏]');
  }
  // Count code points, not UTF-16 units, so a cut never splits a character.
  // eslint-disable-next-line no-control-regex -- strips control characters on purpose
  return [...message.replace(/[\x00-\x1f\x7f]/g, ' ').trim()].slice(0, 400).join('');
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const isProvider = (value: unknown): value is OfficialProvider =>
  typeof value === 'string' && Object.hasOwn(OFFICIAL_BASE_URLS, value);

/**
 * `provider` and `baseUrl` must name a built-in provider at its official address or the gateway
 * the operator set for it (calls then go to the gateway), or one of the operator's video
 * services at its own address. Nothing a page sends can point a call anywhere else. Also used
 * by the task engine.
 */
export function endpointOf(envelope: Record<string, unknown>, catalog: Catalog): Endpoint {
  const { provider } = envelope;
  const asked = typeof envelope.baseUrl === 'string' ? envelope.baseUrl.replace(/\/+$/, '') : '';
  if (provider === 'manifest') {
    const custom = customVideo(catalog, asked);
    if (!custom)
      throw new RelayError(400, 'INVALID_BASE_URL', '服务端没有这个自定义视频服务，请刷新页面');
    return { provider, base: custom.baseUrl, manifest: custom, scheme: custom.authScheme };
  }
  if (!isProvider(provider))
    throw new RelayError(
      400,
      'UNSUPPORTED_PROVIDER',
      '此转发仅支持 OpenAI、火山方舟、阿里云百炼、DeepSeek、FLUX、ImagineArt、可灵、海螺、Vidu 和服务端添加的视频服务',
    );
  const base =
    provider === 'fal' || provider === 'imagineart'
      ? OFFICIAL_BASE_URLS[provider]
      : catalog.baseUrls[provider];
  if (asked !== base && asked !== OFFICIAL_BASE_URLS[provider]) {
    throw new RelayError(
      400,
      'INVALID_BASE_URL',
      '转发地址必须是所选供应商的官方 Base URL 或服务端设定的网关；自定义接口请使用浏览器直连',
    );
  }
  // A video service's create and query paths are the ones its built-in manifest names.
  const manifest = Object.hasOwn(VIDEO_MANIFESTS, provider) ? VIDEO_MANIFESTS[provider] : null;
  const scheme = provider === 'fal' ? FLUX_IMAGE.authScheme : manifest?.authScheme || 'Bearer';
  return { provider, base, manifest, scheme };
}

export function apiKeyOf(envelope: Record<string, unknown>, scheme = 'Bearer'): string {
  const key = envelope.apiKey;
  if (typeof key !== 'string' || !key)
    throw new RelayError(401, 'MISSING_API_KEY', '请先填写 API Key');
  if (key.length > 4096 || /[^\x21-\x7e]/.test(key))
    throw new RelayError(400, 'INVALID_API_KEY', 'API Key 不能包含空白或控制字符');
  if (scheme === KLING_JWT_SCHEME && !isSigningKey(key))
    throw new RelayError(400, 'INVALID_API_KEY', '请填写 Access Key:Secret Key');
  return key;
}

export function validateTarget(envelope: unknown, catalog: Catalog = officialCatalog()): Target {
  if (!isObject(envelope)) throw new RelayError(400, 'INVALID_REQUEST', '请求格式不正确');
  const { provider, base, manifest, scheme } = endpointOf(envelope, catalog);
  const key = apiKeyOf(envelope, scheme);
  const { path, method } = envelope;
  if (typeof path !== 'string' || (method !== 'GET' && method !== 'POST')) {
    throw new RelayError(400, 'INVALID_OPERATION', '不支持此接口或请求方式');
  }
  const flux = provider === 'fal' && method === 'POST' && path === FLUX_IMAGE.path;
  const imagine = provider === 'imagineart' && imagineArtRoute(method, path);
  const image =
    flux ||
    (imagine && path === IMAGINEART_IMAGE.create) ||
    path === '/images/generations' ||
    path === '/images/edits';
  const video = manifest && routeOf(manifest, method, path);
  let allowed = imagine || flux || Boolean(video);
  if (provider === 'openai' || provider === 'ark') {
    allowed ||=
      method === 'POST' && (path === '/images/generations' || path === '/chat/completions');
    // GPT Image models take reference images through the JSON edit endpoint.
    if (provider === 'openai')
      allowed ||=
        (method === 'GET' && path === '/models') || (method === 'POST' && path === '/images/edits');
    // The connection test lists one task.
    else allowed ||= method === 'GET' && path === '/contents/generations/tasks?page_size=1';
  } else if (provider === 'deepseek') allowed = method === 'POST' && path === '/chat/completions';
  if (!allowed) throw new RelayError(400, 'INVALID_OPERATION', '不支持此接口或请求方式');
  const url = provider === 'manifest' ? manifestRequestUrl(base, path) : base + path;
  if (!url) throw new RelayError(400, 'INVALID_OPERATION', '视频请求超出服务清单的地址范围');
  if (method === 'GET' && Object.hasOwn(envelope, 'body'))
    throw new RelayError(400, 'INVALID_BODY', '查询请求不能包含请求正文');
  const body = envelope.body;
  if (method === 'POST' && !isObject(body))
    throw new RelayError(400, 'INVALID_BODY', '生成请求正文必须是 JSON 对象');
  const target = {
    provider,
    url,
    method,
    body: method === 'POST' ? (body as Record<string, unknown>) : undefined,
    image,
    path,
    video: video ?? null,
    scheme,
    headers: provider === 'dashscope' && method === 'POST' ? { ...WAN_ASYNC_HEADER } : {},
  };
  return Object.defineProperty(target, 'apiKey', { value: key, enumerable: false }) as Target;
}

async function forward(target: Target, fetchImpl: FetchImpl, signal: AbortSignal): Promise<Reply> {
  // Only these headers are created; browser cookies and site authorization stay local.
  const authorization = await manifestAuthorization(target.scheme, target.apiKey);
  const response = await fetchImpl(target.url, {
    method: target.method,
    headers: {
      authorization,
      'content-type': 'application/json',
      ...target.headers,
    },
    body: target.method === 'POST' ? JSON.stringify(target.body) : undefined,
    redirect: 'error',
    signal,
  });
  const text = await response.text();
  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch {
    return failure(502, 'UPSTREAM_INVALID_RESPONSE', '供应商未返回有效的 JSON 数据');
  }
  if (!response.ok) {
    let message = '';
    let upstreamCode = '';
    if (isObject(payload)) {
      const { error } = payload;
      message = redactMessage(
        isObject(error) ? error.message : payload.message,
        target.apiKey,
        authorization.slice(authorization.indexOf(' ') + 1),
      );
      // Keep the provider's code (e.g. a safety-review code) so the client can explain it.
      const code = isObject(error) ? (error.code ?? error.type) : payload.code;
      if (typeof code === 'string' && !code.includes(target.apiKey) && /^[\w.-]{1,120}$/.test(code))
        upstreamCode = code;
    }
    const status = response.status >= 400 && response.status <= 599 ? response.status : 502;
    return failure(
      status,
      `UPSTREAM_${response.status}`,
      message ? `供应商请求失败：${message}` : `供应商请求失败（HTTP ${response.status}）`,
      upstreamCode,
    );
  }
  return { status: response.status, body: text };
}

/** Checks the request, forwards it once, and turns every failure into a reply without the key in it. */
export async function relay(
  envelope: unknown,
  settings: Settings,
  fetchImpl: FetchImpl,
): Promise<Reply> {
  let target: Target;
  try {
    target = validateTarget(envelope, settings.catalog);
  } catch (error) {
    if (error instanceof RelayError) return failure(error.status, error.code, error.message);
    throw error;
  }
  const signal = AbortSignal.timeout(target.image ? settings.imageTimeout : settings.queryTimeout);
  try {
    return await forward(target, fetchImpl, signal);
  } catch (error) {
    const code = (error as { cause?: { code?: unknown } } | null)?.cause?.code;
    if (signal.aborted || (typeof code === 'string' && UPSTREAM_TIMEOUT_CODES.has(code)))
      return failure(504, 'UPSTREAM_TIMEOUT', TIMEOUT_MESSAGE);
    // Upstream errors can carry request details (and keys). Keep them opaque.
    return failure(502, 'UPSTREAM_UNAVAILABLE', UNAVAILABLE_MESSAGE);
  }
}
