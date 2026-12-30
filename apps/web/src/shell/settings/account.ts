// 帧外账号 in the page: signing in and out, the balance, and for each capability whether it is
// paid with the user's own key or from the 帧外账号. The two can be mixed: images on the user's
// key, say, and the director on the account. The sign-in is kept like a key: in memory, and in
// the desktop keychain when the user asks.
import { ACCOUNT_KEY_PREFIX, PROVIDERS } from '@frameout/shared';
import { giveKey } from '../../core/generation/engine-tasks';
import { msg } from '../../i18n';
import { ACCOUNT_PATH } from './oidc';
import type { AIConfig } from '../../types';
import { readStoredValue, writeStoredValue } from '../../core/project/desktop-storage';
import { canRememberKeys, rememberedKey, rememberKey } from './secrets';
import { rememberServerSession, serverSession } from '../../core/project/server-storage';
import { customKeyValue, customVideos, findCustomVideo } from './custom-videos';
import { accountView, type AccountView, type Profile } from './account-view';

export type { AccountView } from './account-view';

export type Capability = 'image' | 'video' | 'director' | 'voice';
/**
 * `wan`: videos only, on the user's 阿里云百炼 key (万相, cheaper than Seedance).
 * `kling`, `minimax`, `vidu`: videos only, on the user's 可灵, MiniMax 海螺 or Vidu key.
 * `deepseek`: the director's text work only, on the user's DeepSeek key.
 * `manifest:<id>`: videos only, on a service the operator added with a manifest, with the user's key.
 */
export type Source =
  'own' | 'account' | 'wan' | 'kling' | 'minimax' | 'vidu' | 'deepseek' | `manifest:${string}`;
const MANIFEST = 'manifest:';
/** The sources each capability can be paid from. */
export const SOURCES: Record<Capability, readonly Source[]> = {
  image: ['own', 'account'],
  voice: ['own', 'account'],
  video: ['own', 'account', 'wan', 'kling', 'minimax', 'vidu'],
  director: ['own', 'account', 'deepseek'],
};
/** DeepSeek's chat model: fast, and the director's work here is text. */
export const DEEPSEEK_MODEL = 'deepseek-chat';
export const CAPABILITIES: Capability[] = ['image', 'video', 'director', 'voice'];
/** The sources a capability can use now, with the operator's video services. */
export const sourcesOf = (capability: Capability): readonly Source[] =>
  capability === 'video'
    ? [...SOURCES.video, ...customVideos().map(video => `${MANIFEST}${video.id}` as const)]
    : SOURCES[capability];
/** The operator's video service a source names, if it names one. */
export const customVideoOf = (source: Source) =>
  source.startsWith(MANIFEST) ? findCustomVideo(source.slice(MANIFEST.length)) : null;
export const capabilityLabel = (capability: Capability) =>
  ({
    image: msg('生成图片', 'Images'),
    voice: msg('台词配音', 'Voice acting'),
    video: msg('生成视频', 'Videos'),
    director: msg('AI 导演（拆分镜、改写、对话）', 'AI director'),
  })[capability];

const SOURCES_KEY = 'frameout-sources-v1';
const ACCOUNT_VIDEO_KEY = 'frameout-account-video-v1';

/** The services a video paid from the 帧外账号 can be made with. */
export const ACCOUNT_VIDEO_SERVICES = ['ark', 'dashscope', 'kling', 'minimax', 'vidu'] as const;
export type AccountVideoService = (typeof ACCOUNT_VIDEO_SERVICES)[number];
export const accountVideoLabel = (service: AccountVideoService) =>
  ({
    ark: msg('火山方舟 Seedance', 'Seedance'),
    dashscope: msg('阿里云万相', 'Alibaba Wan'),
    kling: msg('可灵', 'Kling'),
    minimax: msg('海螺', 'Hailuo'),
    vidu: 'Vidu',
  })[service];

let token = '';
// Scopes private caches to this sign-in, even before /me returns. Balance updates keep the same id.
let sessionId = 0;
let rememberFailed = false;
function setToken(next: string) {
  token = next;
  sessionId++;
  rememberFailed = false;
}
/** The 百炼 key for this session, when it is not remembered in the keychain. */
let wanKey = '';
/** The DeepSeek key for this session, when it is not remembered in the keychain. */
let deepseekKey = '';
/** The 可灵 key for this session, when it is not remembered in the keychain. */
let klingKey = '';
/** The MiniMax key for this session, when it is not remembered in the keychain. */
let minimaxKey = '';
/** The Vidu key for this session, when it is not remembered in the keychain. */
let viduKey = '';
let view: AccountView | null = null;
let sources: Record<Capability, Source> = {
  image: 'own',
  video: 'own',
  director: 'own',
  voice: 'own',
};
let accountVideo: AccountVideoService = 'ark';
/** Why the last 企业账号 sign-in did not work, shown by the sign-in form. */
let problem = '';
function makeSnapshot() {
  return { sessionId, view, sources, accountVideo, signedIn: !!token, problem, rememberFailed };
}
let snapshot = makeSnapshot();
const listeners = new Set<() => void>();
function changed() {
  snapshot = makeSnapshot();
  listeners.forEach(listener => listener());
}

export const accountSnapshot = () => snapshot;
export const resumeAccountJob = (provider: AccountVideoService) =>
  giveKey(provider, PROVIDERS[provider].baseUrl, ACCOUNT_KEY_PREFIX + token);
export const resumeTeamJob = (billing: import('@frameout/shared').TeamBilling) =>
  fetch('/api/tasks/team-session', {
    method: 'POST',
    credentials: 'omit',
    redirect: 'error',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify(billing),
  }).then(reply => reply.ok);
export function subscribeAccount(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** Reads the saved choices and a remembered sign-in; called once when the app starts. */
export function loadAccount() {
  try {
    const saved: unknown = JSON.parse(readStoredValue(SOURCES_KEY) || 'null');
    if (saved && typeof saved === 'object')
      for (const capability of CAPABILITIES) {
        const value = (saved as Record<string, unknown>)[capability];
        // The operator's services are not known yet; one that has gone is reported when used.
        const custom = capability === 'video' && /^manifest:[a-z0-9-]+$/.test(String(value));
        if (custom || SOURCES[capability].includes(value as Source))
          sources[capability] = value as Source;
      }
  } catch {
    /* Defaults: everything on the user's own key. */
  }
  const service = readStoredValue(ACCOUNT_VIDEO_KEY);
  if ((ACCOUNT_VIDEO_SERVICES as readonly (string | null)[]).includes(service))
    accountVideo = service as AccountVideoService;
  if (!token) {
    const saved = rememberedKey('frameout-account') || serverSession();
    if (saved) setToken(saved);
  }
  changed();
  if (backFromOidc()) return;
  if (token) void refreshAccount();
}

/** Back from the company's identity provider: picks up the sign-in and cleans the address. */
function backFromOidc() {
  const url = new URL(window.location.href);
  const back = url.searchParams.get('signin');
  if (back !== 'oidc' && back !== 'oidc-failed') return false;
  const paused = url.searchParams.get('oidc_reason') === 'provisioning';
  url.searchParams.delete('signin');
  url.searchParams.delete('oidc_reason');
  window.history.replaceState(window.history.state, '', url);
  const failed = msg(
    '企业账号登录没有成功，请重试或联系管理员',
    'Company sign-in did not work. Try again or ask your administrator',
  );
  if (back === 'oidc-failed') {
    problem = paused
      ? msg(
          '本站已暂停通过企业登录自动创建账号，请联系管理员。',
          'This site has paused automatic account creation through company sign-in. Contact your administrator.',
        )
      : failed;
    changed();
    return true;
  }
  // The server hands the sign-in over in a one-minute cookie, so this request sends cookies.
  void fetch(ACCOUNT_PATH + '/oidc/finish', { method: 'POST', credentials: 'same-origin' })
    .then(async response => {
      if (!response.ok) throw new Error(failed);
      await adopt((await response.json()) as Signed, true);
    })
    .catch(() => {
      problem = failed;
      changed();
    });
  return true;
}

/** A request to the 帧外账号 service as the signed-in user. */
export async function accountCall<T>(path: string, init: RequestInit = {}): Promise<T> {
  // A late failure belongs to the credentials sent, even if someone else has signed in.
  const session = path === '/login' || path === '/register' ? '' : token;
  const response = await fetch(ACCOUNT_PATH + path, {
    ...init,
    headers: {
      ...(init.body && !(init.body instanceof FormData)
        ? { 'Content-Type': 'application/json' }
        : {}),
      ...(session ? { Authorization: `Bearer ${session}` } : {}),
    },
    credentials: 'omit',
  });
  const reply = (await response.json().catch(() => null)) as
    (T & { error?: { message?: string; code?: string } }) | null;
  if (!response.ok) {
    if (response.status === 401) await forget(session);
    throw Object.assign(
      new Error(
        reply?.error?.message || msg('帧外账号服务没有响应', 'The account service did not answer'),
      ),
      { code: reply?.error?.code, status: response.status },
    );
  }
  return reply as T;
}

/** Bytes to or from the 帧外账号 service (a team picture), as the signed-in user. */
export async function accountBytes(path: string, upload?: Blob): Promise<Blob> {
  const response = await fetch(ACCOUNT_PATH + path, {
    method: upload ? 'PUT' : 'GET',
    headers: {
      ...(upload ? { 'Content-Type': upload.type || 'image/png' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: upload,
    credentials: 'omit',
  });
  if (!response.ok)
    throw new Error(
      path.endsWith('/video')
        ? msg(
            '视频暂不可用，请刷新团队后再试',
            'Could not load this video. Refresh your team and try again.',
          )
        : msg('图片没能传输', 'The picture did not transfer'),
    );
  return response.blob();
}

type Signed = { account: Profile; token: string };

async function signIn(
  path: '/register' | '/login',
  email: string,
  password: string,
  remember: boolean,
) {
  const signed = await accountCall<Signed>(path, {
    method: 'POST',
    body: JSON.stringify({ email, password }),
  });
  await adopt(signed, remember);
}

async function adopt(signed: Signed, remember: boolean) {
  setToken(signed.token);
  const current = sessionId;
  view = accountView(signed.account);
  problem = '';
  changed();
  if (remember && canRememberKeys()) {
    try {
      await rememberKey('frameout-account', signed.token);
    } catch {
      if (sessionId !== current) return;
      rememberFailed = true;
      changed();
    }
  }
  if (sessionId !== current) return;
  // On a server that keeps people's work: from now on the projects are the ones stored there.
  rememberServerSession(token);
}

export const register = (email: string, password: string, remember: boolean) =>
  signIn('/register', email, password, remember);
export const login = (email: string, password: string, remember: boolean) =>
  signIn('/login', email, password, remember);

async function forget(session: string) {
  if (!session || token !== session) return;
  setToken('');
  view = null;
  changed();
  rememberServerSession(null);
  if (canRememberKeys()) await rememberKey('frameout-account', null).catch(() => {});
}

export async function logout() {
  const session = token;
  await accountCall('/logout', { method: 'POST' }).catch(() => {});
  await forget(session);
}

let refreshId = 0;
/** Keep the balance on a transient failure, but do not keep quoting an unconfirmed rate. */
export async function refreshAccount() {
  if (!token) return;
  const session = sessionId;
  const request = ++refreshId;
  const me = await accountCall<Profile>('/me', { cache: 'no-store' }).catch(() => null);
  if (session !== sessionId || request !== refreshId) return;
  if (me) view = accountView(me);
  else if (view?.modelMarkup) view = { ...view, modelMarkup: undefined };
  else return;
  changed();
}

export function setSource(capability: Capability, source: Source) {
  sources = { ...sources, [capability]: source };
  void writeStoredValue(SOURCES_KEY, JSON.stringify(sources))?.catch(() => {});
  changed();
}

/** Which service a video paid from the 帧外账号 is made with. */
export function setAccountVideo(service: AccountVideoService) {
  accountVideo = service;
  void writeStoredValue(ACCOUNT_VIDEO_KEY, service)?.catch(() => {});
  changed();
}

export async function accountSpeech(body: string, signal?: AbortSignal, team = false) {
  if (!token || !usesAccount('voice')) throw new Error(msg('请先登录帧外账号', 'Sign in first'));
  const request = fetch(team ? '/api/voice/team' : '/api/voice', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    credentials: 'omit',
    redirect: 'error',
    body,
    signal,
  });
  return request.finally(() => {
    void refreshAccount();
  });
}

export const usesAccount = (capability: Capability) => sources[capability] === 'account';
export const usesDeepseek = () => sources.director === 'deepseek';

export const wanKeyValue = () => wanKey || rememberedKey('dashscope');
/** Saves the 百炼 key; remembered in the keychain when the user asks, else kept for this session. */
export async function saveWanKey(key: string, remember: boolean) {
  wanKey = key.trim();
  if (canRememberKeys()) await rememberKey('dashscope', remember && wanKey ? wanKey : null);
  changed();
}

export const klingKeyValue = () => klingKey || rememberedKey('kling');
export async function saveKlingKey(key: string, remember: boolean) {
  klingKey = key.trim();
  if (canRememberKeys()) await rememberKey('kling', remember && klingKey ? klingKey : null);
  changed();
}

export const minimaxKeyValue = () => minimaxKey || rememberedKey('minimax');
export async function saveMinimaxKey(key: string, remember: boolean) {
  minimaxKey = key.trim();
  if (canRememberKeys()) await rememberKey('minimax', remember && minimaxKey ? minimaxKey : null);
  changed();
}

export const viduKeyValue = () => viduKey || rememberedKey('vidu');
export async function saveViduKey(key: string, remember: boolean) {
  viduKey = key.trim();
  if (canRememberKeys()) await rememberKey('vidu', remember && viduKey ? viduKey : null);
  changed();
}

export const deepseekKeyValue = () => deepseekKey || rememberedKey('deepseek');
export async function saveDeepseekKey(key: string, remember: boolean) {
  deepseekKey = key.trim();
  if (canRememberKeys())
    await rememberKey('deepseek', remember && deepseekKey ? deepseekKey : null);
  changed();
}

/** Videos on a video-only service (万相, 可灵, 海螺, Vidu): its official address with the user's key for it. */
function onVideoService(
  config: AIConfig,
  provider: 'dashscope' | 'kling' | 'minimax' | 'vidu',
  key: string,
): AIConfig {
  const service = PROVIDERS[provider];
  return {
    ...config,
    provider,
    baseUrl: service.baseUrl,
    transport: 'proxy',
    key,
    videoModel: service.defaultVideoModel,
  };
}

/**
 * The settings a capability is called with: the user's own as they are, or, when it is paid from
 * the 帧外账号, Volcano Ark's official address with the sign-in in place of the key. Signed out,
 * the key is empty, so the call asks the user to connect, as with no key.
 */
export function sourced(config: AIConfig, capability: Capability, images = false): AIConfig {
  if (capability === 'video' && sources.video.startsWith(MANIFEST)) {
    const id = sources.video.slice(MANIFEST.length);
    const video = findCustomVideo(id);
    // Found by its base URL; without one, the call says the service is gone.
    return {
      ...config,
      provider: 'manifest',
      baseUrl: video?.baseUrl ?? '',
      transport: 'proxy',
      key: video ? customKeyValue(video) : '',
      videoModel: video?.defaultModel ?? '',
      duration: video?.durations?.includes(config.duration)
        ? config.duration
        : (video?.durations?.[0] ?? config.duration),
      resolution: video?.resolutions?.includes(config.resolution)
        ? config.resolution
        : (video?.resolutions?.[0] ?? config.resolution),
    };
  }
  if (capability === 'video' && sources.video === 'wan')
    return onVideoService(config, 'dashscope', wanKeyValue());
  if (capability === 'video' && sources.video === 'kling')
    return onVideoService(config, 'kling', klingKeyValue());
  if (capability === 'video' && sources.video === 'minimax')
    return onVideoService(config, 'minimax', minimaxKeyValue());
  if (capability === 'video' && sources.video === 'vidu')
    return onVideoService(config, 'vidu', viduKeyValue());
  // DeepSeek reads no pictures: a question about a picture goes to the provider of the rest.
  if (capability === 'director' && sources.director === 'deepseek')
    return images
      ? config
      : {
          ...config,
          provider: 'deepseek',
          baseUrl: PROVIDERS.deepseek.baseUrl,
          transport: 'proxy',
          key: deepseekKeyValue(),
        };
  if (!usesAccount(capability)) return config;
  const signIn = token ? ACCOUNT_KEY_PREFIX + token : '';
  const quotedMarkup = view?.modelMarkup;
  // A video on another service is made there with FRAMEOUT's key for it, paid from the balance.
  if (capability === 'video' && accountVideo !== 'ark')
    return onVideoService({ ...config, quotedMarkup }, accountVideo, signIn);
  const ark = PROVIDERS.ark;
  const switching = config.provider !== 'ark';
  return {
    ...config,
    provider: 'ark',
    baseUrl: ark.baseUrl,
    transport: 'proxy',
    key: signIn,
    quotedMarkup,
    ...(switching && {
      imageModel: ark.defaultImageModel,
      videoModel: ark.defaultVideoModel,
      imageSize: ark.imageSizes[0],
    }),
  };
}

/** Tests only. */
export function resetAccountForTests() {
  setToken('');
  wanKey = '';
  deepseekKey = '';
  klingKey = '';
  minimaxKey = '';
  viduKey = '';
  view = null;
  sources = { image: 'own', video: 'own', director: 'own', voice: 'own' };
  accountVideo = 'ark';
  problem = '';
  changed();
}
