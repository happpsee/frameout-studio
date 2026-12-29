/** Every provider the app can be configured for. */
export const PROVIDER_IDS = [
  'openai',
  'ark',
  'compatible',
  'dashscope',
  'deepseek',
  'kling',
  'minimax',
  'vidu',
  // A video service from the operator's own manifest, the one at the config's base URL.
  'manifest',
  'fal',
  'imagineart',
] as const;
export type ProviderId = (typeof PROVIDER_IDS)[number];

export const isProviderId = (value: unknown): value is ProviderId =>
  typeof value === 'string' && (PROVIDER_IDS as readonly string[]).includes(value);

/**
 * Keys of other services a user can bring: AI MediaKit for 精剪, a Volcengine access key pair
 * for the storage its editor reads clips from, and 豆包语音 for 配音.
 */
export const SERVICE_KEY_IDS = [
  'mediakit',
  'volc-access-key',
  'volc-secret-key',
  // A 帧外账号 sign-in, kept like a key on the desktop.
  'frameout-account',
  // 豆包语音, for 配音.
  'doubao-voice',
] as const;
export type ServiceKeyId = (typeof SERVICE_KEY_IDS)[number];
/** Everything the desktop keychain may hold, and a key for each of the operator's video services. */
export const SECRET_IDS = [...PROVIDER_IDS, ...SERVICE_KEY_IDS] as const;
export type SecretId = (typeof SECRET_IDS)[number] | `manifest-${string}`;
/** Where the key of the operator's video service with this manifest id is kept. */
export const manifestSecretId = (id: string): SecretId => `manifest-${id}`;
export const isSecretId = (value: unknown): value is SecretId =>
  typeof value === 'string' &&
  ((SECRET_IDS as readonly string[]).includes(value) ||
    /^manifest-[a-z0-9][a-z0-9-]{0,39}$/.test(value));

/** Official base URLs the server-side relay may forward to. */
export const OFFICIAL_BASE_URLS = {
  openai: 'https://api.openai.com/v1',
  ark: 'https://ark.cn-beijing.volces.com/api/v3',
  // 阿里云百炼, for 万相 videos.
  dashscope: 'https://dashscope.aliyuncs.com/api/v1',
  // DeepSeek, for the director's text work only.
  deepseek: 'https://api.deepseek.com/v1',
  fal: 'https://fal.run',
  imagineart: 'https://api.imagine.art/v1',
  // 可灵, for videos; its address for users in China.
  kling: 'https://api-beijing.klingai.com',
  // MiniMax 海螺, for videos.
  minimax: 'https://api.minimax.cn',
  // Vidu (生数科技), for videos; its address for users in China.
  vidu: 'https://api.vidu.cn/ent/v2',
} as const;

export type OfficialProvider = keyof typeof OFFICIAL_BASE_URLS;

/** What each provider can do in this app. */
export const PROVIDER_CAPABILITIES: Readonly<
  Record<ProviderId, { readonly video: boolean; readonly references: boolean }>
> = {
  openai: { video: false, references: true },
  ark: { video: true, references: true },
  compatible: { video: true, references: false },
  dashscope: { video: true, references: false },
  deepseek: { video: false, references: false },
  fal: { video: false, references: false },
  imagineart: { video: false, references: true },
  kling: { video: true, references: false },
  minimax: { video: true, references: false },
  vidu: { video: true, references: false },
  manifest: { video: true, references: false },
};

/** Pages where a user creates an API key. The desktop app opens only these hosts. */
export const PROVIDER_KEY_PAGES = {
  openai: 'https://platform.openai.com/api-keys',
  ark: 'https://console.volcengine.com/ark',
  dashscope: 'https://bailian.console.aliyun.com/',
  deepseek: 'https://platform.deepseek.com/api_keys',
  fal: 'https://fal.ai/dashboard/keys',
  imagineart: 'https://platform.imagine.art/keys',
  kling: 'https://klingai.com/dev/api-key',
  minimax: 'https://platform.minimax.cn/user-center/basic-information/interface-key',
  vidu: 'https://platform.vidu.cn/api-keys',
} as const;
