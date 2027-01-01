// Server configuration. Users' provider keys never come from here: only FRAMEOUT's own, in the
// cloud, for calls paid from a 帧外账号.
import path from 'node:path';
import {
  readApiFileLimit,
  readApiLimits,
  readApiMaxActive,
  readApiTokens,
  type ApiLimits,
} from './engine-config.ts';
export { readApiTokens } from './engine-config.ts';
import { cloudOrigin } from './cloud-origin.ts';
import {
  officialCatalog,
  OFFICIAL_BASE_URLS,
  type Catalog,
  type OfficialProvider,
} from '@frameout/shared';
import { readMarkup } from './markup.ts';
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
  apiLimits: ApiLimits;
  /** Total queued and running API generations, across callers. Null leaves the cap off. */
  apiMaxActive: number | null;
  /** MiB per upload to POST /api/v1/files, independent of JSON and project storage. */
  apiFileLimitMb: number;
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
    apiMaxActive: null,
    apiFileLimitMb: readApiFileLimit(),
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
    apiMaxActive: readApiMaxActive(env.FRAMEOUT_API_MAX_ACTIVE),
    apiFileLimitMb: readApiFileLimit(env.FRAMEOUT_API_FILE_LIMIT_MB),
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
    markup: readMarkup(env.FRAMEOUT_MARKUP),
    // FRAMEOUT_ARK_BASE_URL and so on, and every *.json in FRAMEOUT_MANIFESTS_DIR.
    catalog: catalogFromEnv(env, desktop),
    ...(env.FRAMEOUT_MANIFESTS_DIR && {
      manifestsDirectory: path.resolve(env.FRAMEOUT_MANIFESTS_DIR),
    }),
  });
}
