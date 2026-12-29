// Server configuration. Users' provider keys never come from here: only FRAMEOUT's own, in the
// cloud, for calls paid from a 帧外账号.
import path from 'node:path';
import { cloudOrigin } from './cloud-origin.ts';
import {
  officialCatalog,
  OFFICIAL_BASE_URLS,
  type Catalog,
  type OfficialProvider,
} from '@frameout/shared';
import { catalogFromEnv } from './manifests.ts';

export interface Settings {
  /** Desktop only: reject requests whose Host is not one of these (DNS rebinding). */
  allowedHosts: readonly string[] | null;
  frontendDist: string;
  /** Bytes. */
  requestLimit: number;
  /** Milliseconds. */
  imageTimeout: number;
  /** Milliseconds. */
  queryTimeout: number;
  /** Desktop only: where the task engine keeps its tasks. Unset, the engine and /api/tasks are off. */
  tasksDirectory: string | null;
  /** Desktop only: the secret an agent (the frameout MCP server) must send. Unset, /api/agent is off. */
  agentToken: string | null;
  /** Cloud only: the 帧外账号 backend (FastAPI) and the secret it shares with this server. */
  accountApi: { url: string; token: string } | null;
  /** Self-hosted: where signed-in people's projects and media are kept. Unset, the browser keeps them. */
  storageDirectory: string | null;
  /** The engine API (/api/v1): each token, and the caller it names. Empty, the API is off. */
  apiTokens: Record<string, string>;
  /** Per caller, with optional '*' defaults. Missing limits leave generation unrestricted. */
  apiLimits: Record<string, { concurrent?: number; daily?: number }>;
  /** The engine API signs the callbacks it sends with this (FRAMEOUT_CALLBACK_SECRET). Unset, callbacks are off. */
  callbackSecret: string | null;
  /** Cloud only: FRAMEOUT's own provider keys, for calls paid from a 帧外账号. */
  voicePlatformKey: string | null;
  platformKeys: Partial<Record<OfficialProvider, string>>;
  /** On the user's computer: the FRAMEOUT cloud that 帧外账号 requests are forwarded to. */
  cloudUrl: string | null;
  /** Cloud only: every few minutes, settle or give back holds left open. Off in tests. */
  sweepHolds: boolean;
  /** What a 帧外账号 call costs over the provider's price: 1.2 is 20% more. */
  markup: number;
  /** The operator's gateways and video services. Set only from the environment, never by a page. */
  catalog: Catalog;
  /** Where the operator's video manifests are (FRAMEOUT_MANIFESTS_DIR). */
  manifestsDirectory: string | null;
  /** Desktop only, where the user runs the server: the page may add a manifest to the folder. */
  importManifests: boolean;
}

// apps/server/{src,dist} → apps/web/dist
const DEFAULT_FRONTEND_DIST = path.resolve(import.meta.dirname, '..', '..', 'web', 'dist');

export function createSettings(overrides: Partial<Settings> = {}): Settings {
  return {
    allowedHosts: null,
    frontendDist: DEFAULT_FRONTEND_DIST,
    requestLimit: 16 * 1024 * 1024,
    imageTimeout: 300_000,
    queryTimeout: 90_000,
    tasksDirectory: null,
    agentToken: null,
    accountApi: null,
    storageDirectory: null,
    apiTokens: {},
    apiLimits: {},
    callbackSecret: null,
    platformKeys: {},
    voicePlatformKey: null,
    cloudUrl: null,
    markup: 1,
    sweepHolds: false,
    catalog: officialCatalog(),
    manifestsDirectory: null,
    importManifests: false,
    ...overrides,
  };
}

/** `desktop`: the app's own server, where a wrong manifest file is skipped rather than fatal. */
export function settingsFromEnv(
  env: NodeJS.ProcessEnv = process.env,
  { desktop = false } = {},
): Settings {
  return createSettings({
    ...(env.FRAMEOUT_FRONTEND_DIST && { frontendDist: path.resolve(env.FRAMEOUT_FRONTEND_DIST) }),
    ...(env.FRAMEOUT_TASKS_DIR && { tasksDirectory: path.resolve(env.FRAMEOUT_TASKS_DIR) }),
    ...(env.FRAMEOUT_AGENT_TOKEN && { agentToken: env.FRAMEOUT_AGENT_TOKEN }),
    ...(env.FRAMEOUT_ACCOUNT_API_URL &&
      env.FRAMEOUT_INTERNAL_TOKEN && {
        accountApi: { url: env.FRAMEOUT_ACCOUNT_API_URL, token: env.FRAMEOUT_INTERNAL_TOKEN },
      }),
    ...(env.FRAMEOUT_STORAGE_DIR && { storageDirectory: path.resolve(env.FRAMEOUT_STORAGE_DIR) }),
    apiTokens: readApiTokens(env.FRAMEOUT_API_TOKENS),
    apiLimits: readApiLimits(env.FRAMEOUT_API_LIMITS),
    ...(env.FRAMEOUT_CALLBACK_SECRET && { callbackSecret: env.FRAMEOUT_CALLBACK_SECRET }),
    // FRAMEOUT_PLATFORM_ARK_KEY, FRAMEOUT_PLATFORM_KLING_KEY and so on, one per official provider.
    voicePlatformKey: env.FRAMEOUT_PLATFORM_VOICE_KEY || null,
    platformKeys: Object.fromEntries(
      Object.keys(OFFICIAL_BASE_URLS).flatMap(provider => {
        const key = env[`FRAMEOUT_PLATFORM_${provider.toUpperCase()}_KEY`];
        return key ? [[provider, key]] : [];
      }),
    ),
    ...(env.FRAMEOUT_CLOUD_URL && { cloudUrl: cloudOrigin(env.FRAMEOUT_CLOUD_URL) }),
    sweepHolds: true,
    ...(Number(env.FRAMEOUT_MARKUP) >= 1 && { markup: Number(env.FRAMEOUT_MARKUP) }),
    // FRAMEOUT_ARK_BASE_URL and so on, and every *.json in FRAMEOUT_MANIFESTS_DIR.
    catalog: catalogFromEnv(env, desktop),
    ...(env.FRAMEOUT_MANIFESTS_DIR && {
      manifestsDirectory: path.resolve(env.FRAMEOUT_MANIFESTS_DIR),
    }),
  });
}

/** `name:token,name:token`. A token shorter than 24 characters is too easy to guess and is refused. */
export function readApiTokens(value = ''): Record<string, string> {
  const tokens: Record<string, string> = {};
  for (const pair of value.split(',').filter(Boolean)) {
    const [name, token] = pair.split(':').map(part => part.trim());
    if (!name || !token || token.length < 24)
      throw new Error(`FRAMEOUT_API_TOKENS: "${name}" 需要写成 名字:令牌，令牌至少 24 位`);
    tokens[token] = name;
  }
  return tokens;
}

function readApiLimits(value = ''): Settings['apiLimits'] {
  if (!value.trim()) return {};
  const invalid = () =>
    new Error('FRAMEOUT_API_LIMITS 需为按调用方配置的 JSON，concurrent 和 daily 必须是非负整数');
  let rules: unknown;
  try {
    rules = JSON.parse(value);
  } catch {
    throw invalid();
  }
  if (!rules || typeof rules !== 'object' || Array.isArray(rules)) throw invalid();
  for (const [name, rule] of Object.entries(rules)) {
    if (!name || name.trim() !== name || !rule || typeof rule !== 'object' || Array.isArray(rule))
      throw invalid();
    const fields = Object.entries(rule);
    if (!fields.length) throw invalid();
    for (const [field, limit] of fields)
      if (
        (field !== 'concurrent' && field !== 'daily') ||
        typeof limit !== 'number' ||
        !Number.isSafeInteger(limit) ||
        limit < 0
      )
        throw invalid();
  }
  return rules as Settings['apiLimits'];
}
