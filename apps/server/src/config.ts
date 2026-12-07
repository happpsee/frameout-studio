// Server configuration. Users' provider keys never come from here: only FRAMEOUT's own, in the
// cloud, for calls paid from a 帧外账号.
import path from 'node:path';
import type { OfficialProvider } from '@frameout/shared';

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
  /** Cloud only: FRAMEOUT's own provider keys, for calls paid from a 帧外账号. */
  platformKeys: Partial<Record<OfficialProvider, string>>;
  /** On the user's computer: the FRAMEOUT cloud that 帧外账号 requests are forwarded to. */
  cloudUrl: string | null;
  /** Cloud only: every few minutes, settle or give back holds left open. Off in tests. */
  sweepHolds: boolean;
  /** What a 帧外账号 call costs over the provider's price: 1.2 is 20% more. */
  markup: number;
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
    platformKeys: {},
    cloudUrl: null,
    markup: 1,
    sweepHolds: false,
    ...overrides,
  };
}

export function settingsFromEnv(env: NodeJS.ProcessEnv = process.env): Settings {
  return createSettings({
    ...(env.FRAMEOUT_FRONTEND_DIST && { frontendDist: path.resolve(env.FRAMEOUT_FRONTEND_DIST) }),
    ...(env.FRAMEOUT_TASKS_DIR && { tasksDirectory: path.resolve(env.FRAMEOUT_TASKS_DIR) }),
    ...(env.FRAMEOUT_AGENT_TOKEN && { agentToken: env.FRAMEOUT_AGENT_TOKEN }),
    ...(env.FRAMEOUT_ACCOUNT_API_URL &&
      env.FRAMEOUT_INTERNAL_TOKEN && {
        accountApi: { url: env.FRAMEOUT_ACCOUNT_API_URL, token: env.FRAMEOUT_INTERNAL_TOKEN },
      }),
    platformKeys: {
      ...(env.FRAMEOUT_PLATFORM_ARK_KEY && { ark: env.FRAMEOUT_PLATFORM_ARK_KEY }),
      ...(env.FRAMEOUT_PLATFORM_OPENAI_KEY && { openai: env.FRAMEOUT_PLATFORM_OPENAI_KEY }),
      ...(env.FRAMEOUT_PLATFORM_DASHSCOPE_KEY && {
        dashscope: env.FRAMEOUT_PLATFORM_DASHSCOPE_KEY,
      }),
      ...(env.FRAMEOUT_PLATFORM_DEEPSEEK_KEY && { deepseek: env.FRAMEOUT_PLATFORM_DEEPSEEK_KEY }),
    },
    ...(env.FRAMEOUT_CLOUD_URL && { cloudUrl: env.FRAMEOUT_CLOUD_URL.replace(/\/+$/, '') }),
    sweepHolds: true,
    ...(Number(env.FRAMEOUT_MARKUP) >= 1 && { markup: Number(env.FRAMEOUT_MARKUP) }),
  });
}
