// The task record, the states it may move between, and the contracts the engine depends on.
// Design: docs/architecture/task-engine.md
import { isProviderId, isTeamBilling, type TeamBilling, type ProviderId } from '@frameout/shared';

export const TASK_STATUSES = [
  'queued',
  'running',
  'succeeded',
  // Definitely failed: refused, invalid, or retries used up.
  'failed',
  // Outcome unknown: the provider may have done the work and charged for it.
  'interrupted',
  'cancelled',
] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];
export type TaskKind = 'image' | 'video';

/** A task id is also its file name, so it must never contain a path separator or a dot. */
export const TASK_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** Only these moves are allowed; a running task can never go back to queued (no automatic resubmit). */
const NEXT: Record<TaskStatus, readonly TaskStatus[]> = {
  queued: ['running', 'cancelled', 'interrupted'],
  running: ['succeeded', 'failed', 'interrupted'],
  succeeded: [],
  failed: [],
  interrupted: [],
  cancelled: [],
};
export const canMove = (from: TaskStatus, to: TaskStatus) => NEXT[from].includes(to);
export const isFinished = (status: TaskStatus) => NEXT[status].length === 0;

export interface TaskError {
  code: string;
  message: string;
  /** The provider's own error code, when it gave one. */
  upstreamCode?: string;
}

/** Never holds an API key: keys stay in the engine's memory. */
export interface Task {
  id: string;
  kind: TaskKind;
  provider: ProviderId;
  baseUrl: string;
  model: string;
  /** Keep the account rate the user saw even if this job runs after a restart. */
  quotedMarkup?: number;
  teamBilling?: TeamBilling;
  /** Desktop payments only. A submitted video needs the same source, not the old session. */
  paymentSource?: 'account' | 'own';
  /** Per-task verifier for an unsubmitted desktop payment. Never included in task views. */
  keyTag?: string;
  /** What to generate. Dropped once the task finishes. */
  request?: unknown;
  status: TaskStatus;
  error?: TaskError;
  /** Submit-then-poll providers (video): saved before polling starts. */
  providerJobId?: string;
  /** 0–100, as the provider last reported it. Not saved to disk. */
  progress?: number;
  /** Where the executor put the result. */
  result?: unknown;
  /** The caller's own data (project, card position); stored and returned untouched. */
  context?: unknown;
  createdAt: number;
  startedAt?: number;
  finishedAt?: number;
}

export type NewTask = Pick<Task, 'id' | 'kind' | 'provider' | 'baseUrl' | 'model'> &
  Pick<Partial<Task>, 'request' | 'context' | 'teamBilling' | 'quotedMarkup'>;

/** A task as callers see it. `needsKey`: queued, and the engine has no key for its provider. */
export type TaskView = Omit<Task, 'keyTag'> & { needsKey: boolean };

export type Outcome =
  | { status: 'succeeded'; result?: unknown }
  | { status: 'failed' | 'interrupted'; error: TaskError };

export interface Execution {
  key: string;
  /**
   * For submit-then-poll providers. A job id is on disk before this resolves, so a restart polls it
   * instead of submitting again. Progress only reaches subscribers.
   */
  update(patch: { providerJobId?: string; progress?: number }): Promise<void>;
}

/**
 * Calls the provider. A thrown error is treated as an unknown outcome (`interrupted`).
 * Called again after a restart for a task that has `providerJobId`: it must only poll that job.
 */
export type Execute = (task: Task, execution: Execution) => Promise<Outcome>;

export interface TaskStore {
  /** `skipped`: records that could not be read; they are left alone and do not stop the others. */
  load(): Promise<{ tasks: Task[]; skipped: number }>;
  put(task: Task): Promise<void>;
  remove(id: string): Promise<void>;
}

export class EngineError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const optional = (value: unknown, type: 'number' | 'string') =>
  value === undefined || typeof value === type;

export function validQuote(value: unknown): value is number | undefined {
  return value === undefined || (typeof value === 'number' && Number.isFinite(value) && value >= 1);
}

/** Checks a record read from disk. Returns the task, or undefined when it is not a valid one. */
export function readTask(value: unknown): Task | undefined {
  if (!isObject(value)) return undefined;
  const valid =
    typeof value.id === 'string' &&
    TASK_ID.test(value.id) &&
    (value.kind === 'image' || value.kind === 'video') &&
    isProviderId(value.provider) &&
    typeof value.baseUrl === 'string' &&
    typeof value.model === 'string' &&
    validQuote(value.quotedMarkup) &&
    (value.teamBilling === undefined || isTeamBilling(value.teamBilling)) &&
    (value.paymentSource === undefined ||
      (!value.teamBilling &&
        (value.paymentSource === 'account' || value.paymentSource === 'own'))) &&
    (value.keyTag === undefined ||
      (value.paymentSource !== undefined &&
        typeof value.keyTag === 'string' &&
        /^[a-f0-9]{64}$/.test(value.keyTag))) &&
    (TASK_STATUSES as readonly unknown[]).includes(value.status) &&
    typeof value.createdAt === 'number' &&
    optional(value.startedAt, 'number') &&
    optional(value.finishedAt, 'number') &&
    optional(value.providerJobId, 'string') &&
    (value.error === undefined ||
      (isObject(value.error) &&
        typeof value.error.code === 'string' &&
        typeof value.error.message === 'string'));
  return valid ? (value as unknown as Task) : undefined;
}
