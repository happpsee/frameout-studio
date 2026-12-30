// Pure provider adapters; request credentials are never persisted.
import type { AIConfig } from './ai-config.ts';
import { directorMessages, type DirectorRequest } from './director-chat.ts';
import { moderationMessage } from './provider-errors.ts';
import {
  OFFICIAL_BASE_URLS,
  PROVIDER_CAPABILITIES,
  PROVIDER_KEY_PAGES,
  type ProviderId,
} from './providers.ts';
import { ACCOUNT_KEY_PREFIX, isAccountKey, RELAY_PATH, type RelayEnvelope } from './relay.ts';
import {
  authorizationFor,
  createCall,
  pollPath,
  readTask,
  VIDEO_MANIFESTS,
} from './manifest/manifest.ts';
import { isSigningKey, KLING_JWT_SCHEME, manifestAuthorization } from './manifest/auth.ts';
import {
  currentCatalog,
  customVideo,
  manifestRequestUrl,
  type Catalog,
} from './manifest/catalog.ts';
import { AIError } from './ai-error.ts';
import { generateImagineArt } from './imagineart.ts';
import {
  FLUX_IMAGE,
  IMAGINEART_IMAGE,
  imageManifestBody,
  imageManifestResult,
} from './manifest/image.ts';
import * as wan from './wan-video.ts';

type Provider = ProviderId;
type ProviderPreset = {
  label: string;
  baseUrl: string;
  defaultImageModel: string;
  defaultVideoModel: string;
  imageSizes: readonly string[];
  videoDurations: readonly string[];
  canVideo: boolean;
  note: string;
  /** Where a user creates an API key; empty for self-hosted services. */
  keyUrl: string;
};
type Transport = AIConfig['transport'];
type ClientOptions = {
  fetchImpl?: typeof fetch;
  proxyPath?: string;
  timeoutMs?: number;
  /** Where the operator's services are; the page's current catalog when left out. */
  catalog?: Catalog;
};
type RequestOptions = { signal?: AbortSignal; raw?: boolean; timeout?: number };
// Untrusted provider JSON; every field is checked where it is read.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type ProviderJson = any;
export type VideoStatus = 'queued' | 'running' | 'succeeded' | 'failed';
export type VideoResult = {
  id: string;
  status: VideoStatus;
  provider: Provider;
  model: string;
  src?: string;
  /** The finished file, when the provider only offers it as a download rather than a URL. */
  data?: Blob;
  progress?: number;
  error?: string;
  requestId?: string;
};
export type ImageResult = {
  src: string;
  kind: 'image';
  provider: Provider;
  model: string;
  requestId?: string;
};

const PROVIDERS: Readonly<Record<Provider, Readonly<ProviderPreset>>> = Object.freeze({
  openai: Object.freeze({
    label: 'OpenAI',
    baseUrl: OFFICIAL_BASE_URLS.openai,
    defaultImageModel: 'gpt-image-1.5',
    defaultVideoModel: '',
    imageSizes: ['1536x1024', '1024x1024', '1024x1536'],
    videoDurations: [],
    canVideo: PROVIDER_CAPABILITIES.openai.video,
    note: '此配置用于图片生成；视频请使用火山方舟或支持视频协议的兼容服务。',
    keyUrl: PROVIDER_KEY_PAGES.openai,
  }),
  ark: Object.freeze({
    label: '火山方舟',
    baseUrl: OFFICIAL_BASE_URLS.ark,
    defaultImageModel: 'doubao-seedream-5-0-pro-260628',
    defaultVideoModel: 'doubao-seedance-2-5-260628',
    imageSizes: ['2K', '1.5K', '1K', '2816x1584', '1584x2816'],
    videoDurations: ['5', '8', '10', '12'],
    canVideo: PROVIDER_CAPABILITIES.ark.video,
    note: '模型需在方舟账号中开通；图生视频会保持首帧比例。',
    keyUrl: PROVIDER_KEY_PAGES.ark,
  }),
  compatible: Object.freeze({
    label: 'OpenAI 兼容接口',
    baseUrl: '',
    defaultImageModel: 'gpt-image-1.5',
    defaultVideoModel: '',
    imageSizes: ['1536x1024', '1024x1024', '1024x1536'],
    videoDurations: ['4', '8', '12'],
    canVideo: PROVIDER_CAPABILITIES.compatible.video,
    note: '浏览器直连；服务需支持跨域和所选图片／视频协议，模型名由服务商提供。',
    keyUrl: '',
  }),
  // Videos only: chosen for 生成视频 in the settings, next to the provider of the rest.
  dashscope: Object.freeze({
    label: '阿里云百炼',
    baseUrl: OFFICIAL_BASE_URLS.dashscope,
    defaultImageModel: '',
    defaultVideoModel: wan.WAN_DEFAULT_MODEL,
    imageSizes: [],
    videoDurations: ['3', '5', '8', '10', '12', '15'],
    canVideo: true,
    note: '万相视频，在阿里云百炼开通后用百炼的 API Key。',
    keyUrl: PROVIDER_KEY_PAGES.dashscope,
  }),
  // Videos only, like 百炼: 可灵's own API with the user's 可灵 key.
  kling: Object.freeze({
    label: '可灵',
    baseUrl: OFFICIAL_BASE_URLS.kling,
    defaultImageModel: '',
    defaultVideoModel: 'kling-2.6',
    imageSizes: [],
    videoDurations: ['5', '10'],
    canVideo: true,
    note: '可灵视频，在可灵开发者平台创建 API Key。',
    keyUrl: PROVIDER_KEY_PAGES.kling,
  }),
  // Videos only, like 百炼: MiniMax's own API with the user's MiniMax key.
  minimax: Object.freeze({
    label: '海螺',
    baseUrl: OFFICIAL_BASE_URLS.minimax,
    defaultImageModel: '',
    defaultVideoModel: 'MiniMax-H3-Highspeed',
    imageSizes: [],
    videoDurations: ['5', '6', '8', '10', '15'],
    canVideo: true,
    note: '海螺视频，在 MiniMax 开放平台创建 API Key。',
    keyUrl: PROVIDER_KEY_PAGES.minimax,
  }),
  // Videos only: Vidu's own API with the user's Vidu key.
  vidu: Object.freeze({
    label: 'Vidu',
    baseUrl: OFFICIAL_BASE_URLS.vidu,
    defaultImageModel: '',
    defaultVideoModel: 'viduq3-turbo',
    imageSizes: [],
    videoDurations: ['5', '10'],
    canVideo: true,
    note: 'Vidu 视频，在 Vidu 开放平台创建 API Key。',
    keyUrl: PROVIDER_KEY_PAGES.vidu,
  }),
  fal: Object.freeze({
    label: 'fal · FLUX',
    baseUrl: OFFICIAL_BASE_URLS.fal,
    defaultImageModel: FLUX_IMAGE.model,
    defaultVideoModel: '',
    imageSizes: FLUX_IMAGE.sizes,
    videoDurations: [],
    canVideo: false,
    note: 'FLUX.1 Schnell 文生图，使用自己的 fal Key，价格以服务商为准。',
    keyUrl: PROVIDER_KEY_PAGES.fal,
  }),
  imagineart: Object.freeze({
    label: 'ImagineArt',
    baseUrl: OFFICIAL_BASE_URLS.imagineart,
    defaultImageModel: IMAGINEART_IMAGE.defaultModel,
    defaultVideoModel: '',
    imageSizes: IMAGINEART_IMAGE.sizes,
    videoDurations: [],
    canVideo: false,
    note: 'ImagineArt 2.0 可使用最多 3 张参考图，使用自己的 Key，由 ImagineArt 计费。',
    keyUrl: PROVIDER_KEY_PAGES.imagineart,
  }),
  // The director only: chosen for AI 导演 in the settings, next to the provider of the rest.
  deepseek: Object.freeze({
    label: 'DeepSeek',
    baseUrl: OFFICIAL_BASE_URLS.deepseek,
    defaultImageModel: '',
    defaultVideoModel: '',
    imageSizes: [],
    videoDurations: [],
    canVideo: false,
    note: 'AI 导演的文字工作（拆分镜、改写、剪辑助手），不看图。',
    keyUrl: PROVIDER_KEY_PAGES.deepseek,
  }),
  // Videos only: a service the operator added with its own manifest, found by its base URL.
  manifest: Object.freeze({
    label: '自定义视频服务',
    baseUrl: '',
    defaultImageModel: '',
    defaultVideoModel: '',
    imageSizes: [],
    videoDurations: ['5', '10'],
    canVideo: true,
    note: '服务端清单里加的视频服务，用它自己的 Key。',
    keyUrl: '',
  }),
});

function publicHostname(hostname: string) {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  return (
    host.includes('.') &&
    !host.includes(':') &&
    !host.startsWith('[') &&
    !/^(?:\d{1,3}\.){3}\d{1,3}$/.test(host) &&
    !/(^|\.)(?:localhost|local|internal|localdomain|lan|home|arpa)$/.test(host)
  );
}

function validateBaseUrl(value: unknown): string {
  let url: URL;
  try {
    url = new URL(String(value || '').trim());
  } catch (_) {
    throw new AIError('请输入完整的 HTTPS Base URL', { code: 'CONFIG_URL' });
  }
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.port && url.port !== '443') ||
    !publicHostname(url.hostname)
  ) {
    throw new AIError('Base URL 需使用公开 HTTPS 域名，不能包含账号、查询参数或私网地址', {
      code: 'CONFIG_URL',
    });
  }
  return url.href.replace(/\/+$/, '');
}

function abortError() {
  const error = new Error('已停止等待');
  error.name = 'AbortError';
  return error;
}

function required(value: unknown, label: string, limit = 1000): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text || text.length > limit)
    throw new AIError(`请填写有效的${label}`, { code: 'CONFIG_VALUE' });
  return text;
}

function safeMediaUrl(value: unknown, imageOnly = false): string {
  if (typeof value !== 'string') return '';
  const text = value.trim();
  if (/^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/=\s]+$/.test(text)) return text;
  if (!imageOnly && /^data:video\/(?:mp4|webm);base64,[A-Za-z0-9+/=\s]+$/.test(text)) return text;
  let url: URL;
  try {
    url = new URL(text);
  } catch (_) {
    return '';
  }
  return url.protocol === 'https:' && !url.username && !url.password && publicHostname(url.hostname)
    ? url.href
    : '';
}

function createClient(config: Partial<AIConfig> = {}, options: ClientOptions = {}) {
  const provider: Provider = config.provider || 'openai';
  // Saved settings are untrusted, so the provider can still be unknown at run time.
  const found: Readonly<ProviderPreset> | undefined = PROVIDERS[provider];
  if (!found) throw new AIError('不支持的供应商', { code: 'CONFIG_PROVIDER' });
  const preset = found;
  const catalog = options.catalog ?? currentCatalog();
  const custom = provider === 'manifest' ? customVideo(catalog, config.baseUrl) : null;
  if (provider === 'manifest' && !custom)
    throw new AIError('找不到这个自定义视频服务，请检查服务端的清单', { code: 'CONFIG_PROVIDER' });
  // The operator's address for this provider (a gateway, or the official one) is trusted as set.
  const trusted =
    provider === 'fal' || provider === 'imagineart'
      ? OFFICIAL_BASE_URLS[provider]
      : (custom?.baseUrl ??
        (Object.hasOwn(catalog.baseUrls, provider)
          ? catalog.baseUrls[provider as keyof Catalog['baseUrls']]
          : ''));
  const asked = String(config.baseUrl || trusted)
    .trim()
    .replace(/\/+$/, '');
  const baseUrl =
    trusted && (asked === trusted || asked === preset.baseUrl) ? trusted : validateBaseUrl(asked);
  if (provider === 'fal' && (baseUrl !== trusted || isAccountKey(config.key)))
    throw new AIError('FLUX 仅支持用自己的 fal Key 连接官方地址', { code: 'CONFIG_PROVIDER' });
  if (provider === 'imagineart' && (baseUrl !== trusted || isAccountKey(config.key)))
    throw new AIError('ImagineArt 仅支持用自己的 Key 连接官方地址', { code: 'CONFIG_PROVIDER' });
  // A 帧外账号 call always goes through FRAMEOUT's relay, which holds the provider key.
  const account = isAccountKey(config.key);
  const transport: Transport = account
    ? 'proxy'
    : config.transport || (provider === 'compatible' ? 'direct' : 'proxy');
  if (transport !== 'direct' && transport !== 'proxy')
    throw new AIError('不支持的请求方式', { code: 'CONFIG_TRANSPORT' });
  if (transport === 'proxy' && (provider === 'compatible' || baseUrl !== trusted)) {
    throw new AIError('后端转发仅支持官方地址；自定义接口请使用浏览器直连', {
      code: 'CONFIG_TRANSPORT',
    });
  }
  const key = required(config.key, ' API Key', 2048);
  // eslint-disable-next-line no-control-regex -- strips control characters on purpose
  if (/\s|[\x00-\x1f\x7f]/.test(key))
    throw new AIError('API Key 不能包含空格或换行', { code: 'CONFIG_KEY' });
  const signed = custom?.authScheme === KLING_JWT_SCHEME;
  if (signed && !isSigningKey(key))
    throw new AIError('请填写 Access Key:Secret Key', { code: 'CONFIG_KEY' });
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const proxyPath = options.proxyPath || RELAY_PATH;
  const imageModel = config.imageModel || preset.defaultImageModel;
  const videoModel = config.videoModel || custom?.defaultModel || preset.defaultVideoModel;
  const imageSize = config.imageSize || preset.imageSizes[0];
  const videoRatio = config.videoRatio || '16:9';
  const duration = Number(
    config.duration || custom?.durations?.[0] || preset.videoDurations[0] || 5,
  );
  const resolution = config.resolution || custom?.resolutions?.[0] || '720p';

  function redact(value: unknown): string {
    return (
      String(value || '')
        .split(key)
        .join('[已隐藏]')
        .replace(/Bearer\s+[^\s,;"<>]+/gi, 'Bearer [已隐藏]')
        .replace(/eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9\.[\w-]+\.[\w-]+/g, '[已隐藏]')
        .replace(/sk-[A-Za-z0-9_-]{8,}/g, '[已隐藏]')
        // eslint-disable-next-line no-control-regex -- strips control characters on purpose
        .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '')
        .slice(0, 350)
    );
  }

  function upstreamError(status: number, body: ProviderJson, requestId: string) {
    const detail =
      typeof body?.error === 'string' ? body.error : body?.error?.message || body?.message || '';
    const moderation = moderationMessage(
      [body?.error?.code ?? body?.code, body?.error?.upstreamCode].filter(Boolean).join(' '),
      detail,
    );
    // Through the relay, error.code is the relay's own and the provider's is in upstreamCode.
    const rawCode = body?.error?.upstreamCode ?? body?.error?.code ?? body?.code;
    const upstreamCode =
      typeof rawCode === 'string' && !rawCode.includes(key) && /^[\w.-]{1,120}$/.test(rawCode)
        ? rawCode
        : '';
    if (moderation)
      return new AIError(moderation, {
        code: 'CONTENT_REJECTED',
        status,
        requestId,
        upstreamCode,
      });
    const labels: Record<number, string> = {
      400: '请求参数不被模型接受',
      401: 'API Key 无效或已过期',
      403: '此 Key 没有调用权限',
      404: '接口或模型不存在',
      429: '请求频率或账户额度受限',
    };
    const message = labels[status] || (status >= 500 ? '供应商暂时不可用' : 'AI 请求失败');
    return new AIError(message + (detail ? '：' + redact(detail) : ''), {
      code: 'UPSTREAM_ERROR',
      status,
      requestId,
      upstreamCode,
    });
  }

  async function request(
    path: string,
    method: 'GET' | 'POST' = 'GET',
    body?: unknown,
    { signal, raw = false, timeout = 30000 }: RequestOptions = {},
  ): Promise<{ json?: ProviderJson; blob?: Blob; requestId: string }> {
    if (signal?.aborted) throw abortError();
    const controller = new AbortController();
    const abort = () => controller.abort();
    if (signal) signal.addEventListener('abort', abort, { once: true });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, options.timeoutMs || timeout);
    try {
      // `cache` is a browser fetch option that Node's fetch types leave out.
      const init: RequestInit & { cache?: 'no-store' } = {
        signal: controller.signal,
        credentials: 'omit',
        redirect: 'error',
        cache: 'no-store',
      };
      const destination = custom ? manifestRequestUrl(baseUrl, path) : baseUrl + path;
      if (!destination)
        throw new AIError('视频请求超出服务清单的地址范围', { code: 'INVALID_OPERATION' });
      let url: string;
      if (transport === 'proxy') {
        // Old relays must reject a team payment, never silently debit a personal balance.
        url = account && config.teamBilling ? proxyPath + '/team' : proxyPath;
        init.method = 'POST';
        init.headers = { 'Content-Type': 'application/json' };
        if (account)
          init.headers = {
            ...init.headers,
            Authorization: 'Bearer ' + key.slice(ACCOUNT_KEY_PREFIX.length),
          };
        const envelope: RelayEnvelope = {
          provider,
          baseUrl,
          ...(account ? { account: true as const } : { apiKey: key }),
          ...(account &&
            config.quotedMarkup !== undefined && { quotedMarkup: config.quotedMarkup }),
          ...(account && config.teamBilling ? { teamBilling: config.teamBilling } : {}),
          path,
          method,
          ...(body === undefined ? {} : { body }),
        };
        init.body = JSON.stringify(envelope);
      } else {
        url = destination;
        init.method = method;
        init.headers = {
          Authorization: custom
            ? await manifestAuthorization(custom.authScheme, key)
            : provider === 'fal'
              ? `${FLUX_IMAGE.authScheme} ${key}`
              : authorizationFor(provider, key),
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
          ...(provider === 'dashscope' && method === 'POST' ? wan.WAN_ASYNC_HEADER : {}),
        };
        if (body !== undefined) init.body = JSON.stringify(body);
      }
      const response = await fetchImpl(url, init);
      const requestId = redact(
        response.headers?.get('x-request-id') || response.headers?.get('x-tt-logid') || '',
      );
      if (raw && response.ok) return { blob: await response.blob(), requestId };
      let json: ProviderJson;
      try {
        json = await response.json();
      } catch (_) {
        if (!response.ok) throw upstreamError(response.status, {}, requestId);
        throw new AIError('供应商未返回有效的 JSON 数据', { code: 'INVALID_RESPONSE', requestId });
      }
      const failedTask = ['failed', 'error', 'cancelled', 'canceled', 'expired'].includes(
        json?.status,
      );
      if (!response.ok || (json?.error && !failedTask))
        throw upstreamError(response.status, json, requestId);
      return { json, requestId };
    } catch (error) {
      if (signal?.aborted) throw abortError();
      if (timedOut)
        throw new AIError('请求超时。供应商可能仍在执行，请先检查供应商控制台，避免重复提交。', {
          code: 'TIMEOUT',
        });
      if (error instanceof AIError) throw error;
      throw new AIError(
        transport === 'direct'
          ? '连接失败。请检查网络、Base URL 和服务的跨域配置。'
          : '后端转发连接失败，请稍后重试。',
        { code: 'NETWORK_ERROR' },
      );
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', abort);
    }
  }

  async function testConnection({ signal }: { signal?: AbortSignal } = {}) {
    if (provider === 'imagineart')
      throw new AIError('ImagineArt 的公开模型列表无法验证 Key', { code: 'TEST_UNAVAILABLE' });
    if (provider === 'fal')
      throw new AIError('请用一次图片生成验证 fal 的 Key，该请求由 fal 计费', {
        code: 'TEST_UNAVAILABLE',
      });
    const { json } = await request(
      provider === 'ark' ? '/contents/generations/tasks?page_size=1' : '/models',
      'GET',
      undefined,
      { signal },
    );
    const validList =
      provider === 'ark'
        ? Array.isArray(json?.items) || (json?.items === null && Number.isFinite(json?.total))
        : Array.isArray(json?.data);
    if (!validList)
      throw new AIError('连接返回的数据不符合供应商接口格式，请检查 Base URL', {
        code: 'INVALID_RESPONSE',
      });
    // Do not return the Ark task list: it may contain the visitor's private work.
    const models =
      provider === 'ark'
        ? undefined
        : json.data
            .map((item: ProviderJson) => redact(item?.id))
            .filter(Boolean)
            .slice(0, 200);
    return {
      ok: true,
      message: '鉴权连接成功；所选模型的生成权限以实际请求为准。',
      ...(models ? { models } : {}),
    };
  }

  async function generateImage({
    prompt: text,
    references = [],
    signal,
  }: { prompt?: string; references?: string[]; signal?: AbortSignal } = {}): Promise<ImageResult> {
    const prompt = required(text, '图片提示词', 32000);
    const model = required(imageModel, '图片模型名', 200);
    const size = required(imageSize, '图片尺寸', 40);
    if (provider === 'fal') return generateFlux(prompt, model, size, references, signal);
    if (references.length > 10) throw new AIError('参考图最多 10 张', { code: 'CONFIG_REFERENCE' });
    if (references.some(value => !safeMediaUrl(value, true)))
      throw new AIError('参考图需为公开 HTTPS 图片或 Base64 图片', { code: 'CONFIG_REFERENCE' });
    if (provider === 'imagineart')
      return generateImagineArt({
        prompt,
        model,
        size,
        references: references.map(value => safeMediaUrl(value, true)),
        request,
        fetchImpl,
        signal,
        timeoutMs: options.timeoutMs,
        resultUrl: value => {
          const url = safeMediaUrl(value, true);
          return url.startsWith('https://') && !url.includes(key) ? url : '';
        },
      });
    if (references.length && provider === 'compatible')
      throw new AIError('参考图仅支持 OpenAI 与火山方舟官方接口', { code: 'CONFIG_REFERENCE' });
    let path = '/images/generations';
    let body: ProviderJson;
    if (provider === 'ark') {
      // Seedream takes references on the same endpoint. 5.0 pro/flash do not accept sequential_image_generation; omit it.
      body = {
        model,
        prompt,
        size,
        response_format: 'b64_json',
        watermark: false,
        ...(references.length
          ? { image: references.length === 1 ? references[0] : references }
          : {}),
      };
    } else if (references.length) {
      // GPT Image models take references through the JSON image edit endpoint.
      path = '/images/edits';
      body = {
        model,
        prompt,
        n: 1,
        size,
        images: references.map(image_url => ({ image_url })),
        ...(/^gpt-image-1\.5\b/.test(model) ? { input_fidelity: 'high' } : {}),
      };
    } else {
      body = { model, prompt, n: 1, size };
    }
    const { json, requestId } = await request(path, 'POST', body, { signal, timeout: 300000 });
    const image = Array.isArray(json?.data)
      ? json.data.find((item: ProviderJson) => item?.b64_json || item?.url)
      : null;
    if (!image)
      throw new AIError('生成请求未返回图片，请检查模型能力与响应格式', {
        code: 'INVALID_RESPONSE',
        requestId,
      });
    let src = safeMediaUrl(image.url, true);
    if (
      typeof image.b64_json === 'string' &&
      /^[A-Za-z0-9+/=\s]+$/.test(image.b64_json) &&
      image.b64_json.trim()
    ) {
      const b64 = image.b64_json.replace(/\s/g, '');
      let format: string =
        image.output_format || json.output_format || (provider === 'ark' ? 'jpeg' : 'png');
      if (b64.startsWith('iVBORw0KGgo')) format = 'png';
      else if (b64.startsWith('/9j/')) format = 'jpeg';
      else if (b64.startsWith('UklGR')) format = 'webp';
      if (!['png', 'jpeg', 'webp', 'gif'].includes(format)) format = 'png';
      src = `data:image/${format};base64,${b64}`;
    }
    if (!src)
      throw new AIError('供应商返回的图片地址或编码无效', { code: 'INVALID_RESPONSE', requestId });
    return { src, kind: 'image', provider, model, ...(requestId ? { requestId } : {}) };
  }

  async function generateFlux(
    prompt: string,
    model: string,
    size: string,
    references: string[],
    signal?: AbortSignal,
  ): Promise<ImageResult> {
    if (model !== FLUX_IMAGE.model || !FLUX_IMAGE.sizes.includes(size))
      throw new AIError('请选择内置的 FLUX 模型和图片尺寸', { code: 'CONFIG_VALUE' });
    if (references.length)
      throw new AIError('此 FLUX 模型仅支持文字生成图片', { code: 'CONFIG_REFERENCE' });
    const { json, requestId } = await request(
      FLUX_IMAGE.path,
      'POST',
      imageManifestBody(FLUX_IMAGE, prompt, size),
      { signal, timeout: 300_000 },
    );
    const src = imageManifestResult(FLUX_IMAGE, json);
    if (typeof src !== 'string' || !/^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/]+=*$/.test(src))
      throw new AIError('FLUX 没有返回有效的内嵌图片', { code: 'INVALID_RESPONSE', requestId });
    return { src, kind: 'image', provider, model, ...(requestId ? { requestId } : {}) };
  }

  function requireVideo() {
    if (!preset.canVideo || new URL(baseUrl).hostname === 'api.openai.com') {
      throw new AIError('此配置不提供 OpenAI 视频调用，请选择火山方舟或提供视频服务的兼容接口', {
        code: 'VIDEO_UNAVAILABLE',
      });
    }
    required(videoModel, '视频模型名', 200);
    if (!Number.isInteger(duration) || duration < 1 || duration > 30)
      throw new AIError('视频时长需为 1 到 30 秒之间的整数', { code: 'CONFIG_VALUE' });
    if (provider === 'compatible' && !['16:9', '9:16'].includes(videoRatio)) {
      throw new AIError('此兼容视频协议仅支持 16:9 或 9:16，请调整视频比例', {
        code: 'CONFIG_VALUE',
      });
    }
  }

  /** The manifest for this provider's videos, built in or the operator's, when it has one. */
  const videoManifest =
    custom ?? (Object.hasOwn(VIDEO_MANIFESTS, provider) ? VIDEO_MANIFESTS[provider] : null);

  function videoResult(
    task: {
      id: string;
      status: VideoStatus | null;
      rawStatus: string;
      src: string;
      model: string;
      progress: unknown;
      code: unknown;
      detail: unknown;
    },
    requestId: string,
  ): VideoResult {
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/.test(task.id))
      throw new AIError('供应商未返回有效的视频任务 ID', { code: 'INVALID_RESPONSE', requestId });
    const { status, rawStatus } = task;
    if (!status)
      throw new AIError('供应商返回了未知的视频任务状态：' + redact(rawStatus), {
        code: 'INVALID_RESPONSE',
        requestId,
      });
    const src = safeMediaUrl(task.src);
    const progress = Number(task.progress);
    const detail = typeof task.detail === 'string' ? task.detail : '';
    const error =
      status === 'failed'
        ? moderationMessage(task.code, detail) || redact(detail || '视频任务未完成：' + rawStatus)
        : '';
    return {
      id: task.id,
      status,
      provider,
      model: task.model || videoModel,
      ...(src ? { src } : {}),
      ...(Number.isFinite(progress) ? { progress: Math.min(100, Math.max(0, progress)) } : {}),
      ...(error ? { error } : {}),
      ...(requestId ? { requestId } : {}),
    };
  }

  function normalizeVideo(value: ProviderJson, fallbackId: string, requestId: string): VideoResult {
    if (videoManifest) {
      const task = readTask(videoManifest, value);
      return videoResult(
        {
          ...task,
          // A task is asked about by the id it was given here, which the reply may not repeat.
          id: fallbackId || task.taskId,
          src: task.video,
          code: task.errorCode,
          detail: task.errorMessage,
        },
        requestId,
      );
    }
    const json =
      value?.data && !Array.isArray(value.data) && typeof value.data === 'object'
        ? value.data
        : value;
    const statusMap: Record<string, VideoStatus> = {
      queued: 'queued',
      pending: 'queued',
      submitted: 'queued',
      running: 'running',
      processing: 'running',
      in_progress: 'running',
      succeeded: 'succeeded',
      completed: 'succeeded',
      success: 'succeeded',
      failed: 'failed',
      error: 'failed',
      cancelled: 'failed',
      canceled: 'failed',
      expired: 'failed',
    };
    const rawStatus = json?.status || 'queued';
    return videoResult(
      {
        id: String(json?.id || json?.task_id || fallbackId || ''),
        status: Object.hasOwn(statusMap, rawStatus) ? statusMap[rawStatus] : null,
        rawStatus,
        src:
          json?.content?.video_url || json?.output?.video_url || json?.video_url || json?.url || '',
        model: json?.model,
        progress: json?.progress,
        code: json?.error?.code,
        detail: typeof json?.error === 'string' ? json.error : json?.error?.message,
      },
      requestId,
    );
  }

  async function submitVideo({
    prompt: text,
    reference,
    lastFrame,
    references,
    signal,
  }: {
    prompt?: string;
    reference?: string;
    /** Ark only, with a first frame: the picture the clip must end on. */
    lastFrame?: string;
    /**
     * Ark "全模态参考": images and audio clips the prompt names as @图像N / @音频N, in this
     * order. It replaces a first frame; the two cannot be sent together.
     */
    references?: { images?: string[]; audios?: string[] };
    signal?: AbortSignal;
  } = {}): Promise<VideoResult> {
    requireVideo();
    if (custom?.durations && !custom.durations.includes(duration))
      throw new AIError('所选时长不在视频服务清单中', { code: 'CONFIG_VALUE' });
    if (custom?.resolutions && !custom.resolutions.includes(resolution))
      throw new AIError('所选分辨率不在视频服务清单中', { code: 'CONFIG_VALUE' });
    const prompt = required(text, '视频提示词', 32000);
    if (reference && !safeMediaUrl(reference, true))
      throw new AIError('首帧需为公开 HTTPS 图片或 Base64 图片', { code: 'CONFIG_REFERENCE' });
    if (lastFrame && (!reference || provider !== 'ark' || !safeMediaUrl(lastFrame, true)))
      throw new AIError('尾帧只支持火山方舟，要和首帧一起用，且需为公开 HTTPS 图片或 Base64 图片', {
        code: 'CONFIG_REFERENCE',
      });
    const images = references?.images ?? [];
    const audios = references?.audios ?? [];
    const referenced = images.length + audios.length > 0;
    if (referenced && (reference || provider !== 'ark'))
      throw new AIError('参考图和参考音频只支持火山方舟，且不能和首帧同时使用', {
        code: 'CONFIG_REFERENCE',
      });
    if (images.length > 30 || audios.length > 10)
      throw new AIError('参考图最多 30 张，参考音频最多 10 段', { code: 'CONFIG_REFERENCE' });
    if (images.some(image => !safeMediaUrl(image, true)))
      throw new AIError('参考图需为公开 HTTPS 图片或 Base64 图片', { code: 'CONFIG_REFERENCE' });
    if (audios.some(audio => !/^data:audio\/(?:wav|mp3|mpeg);base64,[A-Za-z0-9+/=]+$/.test(audio)))
      throw new AIError('参考音频需为 Base64 的 wav 或 mp3', { code: 'CONFIG_REFERENCE' });
    const asked = {
      model: videoModel,
      prompt,
      duration,
      resolution,
      ratio: videoRatio,
      ...(reference ? { firstFrame: reference } : {}),
      ...(lastFrame ? { lastFrame } : {}),
      images,
      audios,
    };
    let call: { path: string; body: ProviderJson };
    if (videoManifest) call = createCall(videoManifest, asked);
    else {
      const portrait = videoRatio === '9:16';
      const size =
        resolution === '1080p'
          ? portrait
            ? '1024x1792'
            : '1792x1024'
          : portrait
            ? '720x1280'
            : '1280x720';
      const body: ProviderJson = { model: videoModel, prompt, seconds: String(duration), size };
      if (reference) body.input_reference = { image_url: reference };
      call = { path: '/videos', body };
    }
    const { json, requestId } = await request(call.path, 'POST', call.body, {
      signal,
      timeout: 90000,
    });
    return normalizeVideo(json, '', requestId);
  }

  async function getVideo({
    id,
    signal,
  }: { id?: string; signal?: AbortSignal } = {}): Promise<VideoResult> {
    requireVideo();
    if (typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/.test(id))
      throw new AIError('视频任务 ID 无效', { code: 'CONFIG_VALUE' });
    const path = videoManifest ? pollPath(videoManifest, id) : '/videos/' + id;
    const { json, requestId } = await request(path, 'GET', undefined, { signal });
    const result = normalizeVideo(json, id, requestId);
    if (result.status === 'succeeded' && !result.src) {
      if (provider !== 'openai' && provider !== 'compatible')
        throw new AIError('已完成的视频任务没有返回视频地址', {
          code: 'INVALID_RESPONSE',
          requestId,
        });
      const { blob } = await request(path + '/content', 'GET', undefined, {
        signal,
        raw: true,
        timeout: 90000,
      });
      if (!blob || !blob.size || (blob.type && !/^video\//.test(blob.type)))
        throw new AIError('视频下载接口未返回有效的视频文件', {
          code: 'INVALID_RESPONSE',
          requestId,
        });
      result.data = blob;
    }
    return result;
  }

  async function directorChat(input: DirectorRequest): Promise<string> {
    const model = required(input.model, '对话模型或接入点 ID', 256);
    const { json, requestId } = await request(
      '/chat/completions',
      'POST',
      {
        model,
        messages: directorMessages(input),
        stream: false,
        ...(input.quick && provider === 'ark' ? { thinking: { type: 'disabled' } } : {}),
      },
      { signal: input.signal, timeout: 120000 },
    );
    const message = json?.choices?.[0]?.message;
    if (typeof message?.content === 'string' && message.content.trim())
      return message.content.trim();
    if (typeof message?.refusal === 'string' && message.refusal.trim())
      return message.refusal.trim();
    throw new AIError('对话模型未返回文本，请确认使用兼容 Chat Completions 的模型。', {
      code: 'INVALID_RESPONSE',
      requestId,
    });
  }

  return Object.freeze({ testConnection, generateImage, submitVideo, getVideo, directorChat });
}

export { PROVIDERS, AIError, createClient, validateBaseUrl };
