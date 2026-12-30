// Runs generation tasks without the page: queues them, runs a few at a time per provider,
// saves every state change, and tells subscribers.
//
// Rules that keep a user from being charged twice (docs/architecture/task-engine.md §5):
// - A task is saved as `running` before the provider is called, so a crash is never mistaken for "not sent".
// - After a restart, a `running` task becomes `interrupted`, unless the provider's job id was saved:
//   then it waits for its key and polls that job. Nothing is ever resubmitted automatically.
// - Only a queued task can be cancelled.
import { createHmac } from 'node:crypto';
import { queue, isAccountKey, type TeamBilling, type ProviderId } from '@frameout/shared';
import {
  canMove,
  EngineError,
  isFinished,
  TASK_ID,
  type Execute,
  type NewTask,
  type Outcome,
  type Task,
  type TaskStatus,
  type TaskStore,
  type TaskView,
} from './task.ts';

export type EngineEvent = { type: 'task'; task: TaskView } | { type: 'removed'; id: string };

export interface EngineOptions {
  store: TaskStore;
  execute: Execute;
  /** Tasks run at once for each provider and kind. */
  limit?: number;
  now?: () => number;
}

const groupOf = (task: Task) => `${task.provider}:${task.kind}`;
const keyId = (provider: ProviderId, baseUrl: string) =>
  `${provider}\n${baseUrl.replace(/\/+$/, '')}`;

// A queued team task must never inherit a provider key or someone else's session.
const teamKey = (billing: TeamBilling) =>
  ['team', billing.team_id, billing.user_id, billing.project_id].join(':');
const sourceOf = (key: string) => (isAccountKey(key) ? 'account' : 'own');
// The desktop may return a different key for the very same provider. Persist only a
// task-specific verifier until submission, never the session, key or a reusable key id.
const keyTag = (task: NewTask, key: string) =>
  createHmac('sha256', key)
    .update(task.id + '\n' + keyId(task.provider, task.baseUrl))
    .digest('hex');
export const platformTask = (task: Task) =>
  typeof (task.context as { caller?: unknown } | undefined)?.caller === 'string';

export class Engine {
  /** Insertion order is queue order. */
  readonly #tasks = new Map<string, Task>();
  /** Platform keys and team sessions. Desktop payments are bound to individual tasks. */
  readonly #keys = new Map<string, string>();
  readonly #desktopKeys = new Map<string, string>();
  readonly #listeners = new Set<(event: EngineEvent) => void>();
  /** Running tasks from before a restart, with a provider job id, not yet polled again. */
  readonly #resumable = new Set<string>();
  readonly #store: TaskStore;
  readonly #execute: Execute;
  readonly #limit: number;
  readonly #now: () => number;

  constructor(options: EngineOptions) {
    this.#store = options.store;
    this.#execute = options.execute;
    this.#limit = options.limit ?? 2;
    this.#now = options.now ?? Date.now;
  }

  /** Loads saved tasks. Call once, before anything else. */
  async start(): Promise<void> {
    const { tasks } = await this.#store.load();
    tasks.sort((a, b) => a.createdAt - b.createdAt);
    for (const task of tasks) {
      this.#tasks.set(task.id, task);
      // Older desktop records cannot tell us whom to charge. Never guess from a new key.
      if (task.status === 'queued' && !task.teamBilling && !task.keyTag && !platformTask(task))
        await this.#finish(task.id, {
          status: 'interrupted',
          error: {
            code: 'UNKNOWN_PAYMENT_SOURCE',
            message: '无法确认原任务的付款来源，未发出请求。请确认付款来源后重新生成',
          },
        });
      else if (task.status === 'running' && task.kind === 'video' && task.providerJobId)
        this.#resumable.add(task.id);
      // The app stopped mid-request. The provider may have finished and charged; never run it again.
      else if (task.status === 'running')
        await this.#finish(task.id, {
          status: 'interrupted',
          error: {
            code: 'RESTART_INTERRUPTED',
            message: '应用在生成过程中退出，供应商可能已经完成并计费',
          },
        });
    }
    this.#pump();
  }

  list(): TaskView[] {
    return [...this.#tasks.values()].map(task => this.#view(task));
  }

  /** Returns a function that stops the subscription. */
  subscribe(listener: (event: EngineEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** Gives the engine a key to use, or takes it away with `null`. */
  setKey(provider: ProviderId, baseUrl: string, key: string | null): void {
    const endpoint = keyId(provider, baseUrl);
    if (!key) this.#keys.delete(endpoint);
    else if (!isAccountKey(key)) this.#keys.set(endpoint, key);
    this.setDesktopKey(provider, baseUrl, key);
  }

  /** The desktop can restore its own payments without replacing or clearing the operator's key. */
  setDesktopKey(provider: ProviderId, baseUrl: string, key: string | null): void {
    this.#supplyDesktopKey(keyId(provider, baseUrl), key, true);
    this.#pump();
  }

  #supplyDesktopKey(endpoint: string, key: string | null, resumeLegacy = false) {
    for (const task of this.#tasks.values()) {
      // An old desktop video with a job id may be polled with a supplied provider key only.
      const source =
        task.paymentSource ?? (resumeLegacy && this.#resumable.has(task.id) ? 'own' : undefined);
      if (
        !source ||
        task.teamBilling ||
        platformTask(task) ||
        keyId(task.provider, task.baseUrl) !== endpoint
      )
        continue;
      if (!key) this.#desktopKeys.delete(task.id);
      else if (
        source === sourceOf(key) &&
        (this.#resumable.has(task.id) ||
          (task.status === 'queued' && task.keyTag === keyTag(task, key)))
      )
        this.#desktopKeys.set(task.id, key);
    }
  }

  #keyFor(task: Task) {
    if (task.teamBilling) return this.#keys.get(teamKey(task.teamBilling));
    if (task.paymentSource || (this.#resumable.has(task.id) && !platformTask(task)))
      return this.#desktopKeys.get(task.id);
    return this.#keys.get(keyId(task.provider, task.baseUrl));
  }

  restoreTeamSession(billing: TeamBilling, key: string): void {
    if (!isAccountKey(key)) throw new EngineError('INVALID_TASK', '团队付款需要帧外账号');
    this.#keys.set(teamKey(billing), key);
    this.#pump();
  }

  /** Adds a task. Adding the same id again returns the existing task, so the call is safe to repeat. */
  async add(input: NewTask, key?: string): Promise<TaskView> {
    // The id is also the file name.
    if (!TASK_ID.test(input.id)) throw new EngineError('INVALID_TASK', '任务 ID 无效');
    return queue(`add:${input.id}`, () => this.#add(input, key));
  }

  async #add(input: NewTask, key?: string): Promise<TaskView> {
    const existing = this.#tasks.get(input.id);
    if (existing) return this.#view(existing);
    if (input.quotedMarkup !== undefined && !isAccountKey(key))
      throw new EngineError('INVALID_TASK', '个人 Key 任务不能使用账号报价');
    if (input.teamBilling && (!key || !isAccountKey(key)))
      throw new EngineError('INVALID_TASK', '团队付款需要帧外账号');
    const { id, kind, provider, baseUrl, model, request, context } = input;
    const task: Task = {
      id,
      kind,
      provider,
      baseUrl,
      model,
      ...(input.quotedMarkup !== undefined && { quotedMarkup: input.quotedMarkup }),
      ...(input.teamBilling && { teamBilling: input.teamBilling }),
      ...(key &&
        !input.teamBilling && { paymentSource: sourceOf(key), keyTag: keyTag(input, key) }),
      request,
      context,
      status: 'queued',
      createdAt: this.#now(),
    };
    // Saved before it can run, so a task is never lost on a restart.
    await this.#persist(task);
    this.#tasks.set(id, task);
    if (key && input.teamBilling) this.#keys.set(teamKey(input.teamBilling), key);
    else if (key) this.#supplyDesktopKey(keyId(provider, baseUrl), key);
    this.#emit(task);
    this.#pump();
    return this.#view(this.#require(id));
  }

  /** Cancels a queued task. A running task cannot be cancelled: its request is already paid for. */
  async cancel(id: string): Promise<TaskView> {
    if (this.#require(id).status !== 'queued')
      throw new EngineError('NOT_CANCELLABLE', '只有排队中的任务可以取消');
    const next = this.#apply(id, 'cancelled', { finishedAt: this.#now() });
    await this.#persist(next);
    return this.#view(next);
  }

  /** The caller has what it needs from a finished task; forget it. */
  async acknowledge(id: string): Promise<void> {
    const task = this.#require(id);
    if (!isFinished(task.status)) throw new EngineError('NOT_FINISHED', '任务还没有结束');
    // Keep the task visible and the id occupied until its durable removal succeeds.
    await queue(`task:${id}`, async () => {
      if (this.#tasks.get(id) !== task) throw new EngineError('NOT_FOUND', '找不到这个任务');
      await this.#store.remove(id);
      this.#tasks.delete(id);
      for (const listener of this.#listeners) listener({ type: 'removed', id });
    });
  }

  /** Starts queued tasks, oldest first, while their group is under the limit and has a key. */
  #pump(): void {
    // Already running and already counted below; they only waited for a key.
    for (const id of this.#resumable) {
      const task = this.#require(id);
      const key = this.#keyFor(task);
      if (!key) continue;
      this.#resumable.delete(id);
      this.#desktopKeys.delete(id);
      void this.#execution(id, key);
    }
    const running = new Map<string, number>();
    for (const task of this.#tasks.values())
      if (task.status === 'running')
        running.set(groupOf(task), (running.get(groupOf(task)) ?? 0) + 1);
    for (const task of [...this.#tasks.values()]) {
      const key = this.#keyFor(task);
      const count = running.get(groupOf(task)) ?? 0;
      if (task.status !== 'queued' || !key || count >= this.#limit) continue;
      running.set(groupOf(task), count + 1);
      void this.#run(task.id, key);
    }
  }

  async #run(id: string, key: string): Promise<void> {
    // In memory first, so the next pump counts it; on disk before the provider is called.
    const task = this.#apply(id, 'running', { startedAt: this.#now() });
    try {
      await this.#persist(task);
    } catch {
      return this.#finish(id, {
        status: 'interrupted',
        error: { code: 'EXECUTOR_ERROR', message: '执行中断，供应商可能已经处理了这次请求' },
      });
    }
    await this.#execution(id, key);
  }

  async #execution(id: string, key: string): Promise<void> {
    const update = async (patch: { providerJobId?: string; progress?: number }) => {
      const next: Task = { ...this.#require(id), ...patch };
      this.#tasks.set(id, next);
      this.#emit(next);
      if (patch.providerJobId) await this.#persist(next);
    };
    let outcome: Outcome;
    try {
      outcome = await this.#execute(this.#require(id), { key, update });
    } catch {
      // Not `failed`: the request may have reached the provider, and a retry could charge twice.
      outcome = {
        status: 'interrupted',
        error: { code: 'EXECUTOR_ERROR', message: '执行中断，供应商可能已经处理了这次请求' },
      };
    }
    await this.#finish(id, outcome);
  }

  async #finish(id: string, outcome: Outcome): Promise<void> {
    const patch =
      outcome.status === 'succeeded' ? { result: outcome.result } : { error: outcome.error };
    const next = this.#apply(id, outcome.status, { ...patch, finishedAt: this.#now() });
    // If this write fails the file still says `running`, which a restart turns into `interrupted`.
    await this.#persist(next).catch(() => {});
    this.#pump();
  }

  /** Moves a task to a new status in memory and tells subscribers. The only place a status changes. */
  #apply(id: string, status: TaskStatus, patch: Partial<Task>): Task {
    const task = this.#require(id);
    if (!canMove(task.status, status))
      throw new EngineError('INVALID_TRANSITION', `任务不能从 ${task.status} 变为 ${status}`);
    const next: Task = { ...task, ...patch, status };
    this.#desktopKeys.delete(id);
    delete next.keyTag;
    // A finished task no longer needs its prompt and reference images.
    if (isFinished(status)) delete next.request;
    this.#tasks.set(id, next);
    this.#emit(next);
    return next;
  }

  /** Writes for one task go to disk in the order they were made. */
  #persist(task: Task): Promise<void> {
    return queue(`task:${task.id}`, () => this.#store.put(task));
  }

  #require(id: string): Task {
    const task = this.#tasks.get(id);
    if (!task) throw new EngineError('NOT_FOUND', '找不到这个任务');
    return task;
  }

  #view(task: Task): TaskView {
    const needsKey =
      (task.status === 'queued' || this.#resumable.has(task.id)) && !this.#keyFor(task);
    const { keyTag: _tag, ...view } = task;
    return { ...view, needsKey };
  }

  #emit(task: Task): void {
    for (const listener of this.#listeners) listener({ type: 'task', task: this.#view(task) });
  }
}
