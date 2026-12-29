// The public API counts accepted submissions, not provider charges. A task is itself its durable
// receipt, even if it fails or is cancelled. Only deleted tasks need a separate record.
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { queue } from '@frameout/shared';
import type { Settings } from './config.ts';
import type { Engine } from './engine/engine.ts';
import { EngineError, isFinished, type NewTask, type TaskView } from './engine/task.ts';
import { RelayError } from './relay.ts';
import { writeStored } from './storage.ts';

export type ApiTaskContext = { caller: string; metadata?: unknown; callback?: string };
export const callerOfTask = (task: TaskView) =>
  (task.context as ApiTaskContext | undefined)?.caller;
const utcDate = (time: number) => new Date(time).toISOString().slice(0, 10);
const unavailable = () =>
  new RelayError(503, 'USAGE_UNAVAILABLE', '无法核对生成用量，请检查任务存储');

async function deletedToday(file: string) {
  const raw = await fs.readFile(file, 'utf8').catch(error => {
    if (error.code === 'ENOENT') return null;
    throw unavailable();
  });
  const date = utcDate(Date.now());
  if (raw === null) return { date, ids: new Set<string>() };
  // A broken record must not give the caller a fresh allowance.
  try {
    const saved = JSON.parse(raw);
    if (
      typeof saved.date !== 'string' ||
      utcDate(Date.parse(saved.date)) !== saved.date ||
      !Array.isArray(saved.ids) ||
      !saved.ids.every((id: unknown) => typeof id === 'string')
    )
      throw unavailable();
    return { date, ids: new Set<string>(saved.date === date ? saved.ids : []) };
  } catch {
    throw unavailable();
  }
}

export function generationUsage(engine: Engine, directory: string, rules: Settings['apiLimits']) {
  // The engine owns its task directory. Serialize each caller's check AND the durable add/remove,
  // so simultaneous requests cannot all claim the last slot while the task file is being written.
  const fileOf = (caller: string) =>
    path.join(directory, 'usage', createHash('sha256').update(caller).digest('hex') + '.json');

  async function usage(caller: string, file: string) {
    const { date, ids } = await deletedToday(file);
    let active = 0;
    for (const task of engine.list()) {
      if (callerOfTask(task) !== caller) continue;
      if (!isFinished(task.status)) active++;
      if (utcDate(task.createdAt) === date) ids.add(task.id);
    }
    const rule = { ...rules['*'], ...(Object.hasOwn(rules, caller) ? rules[caller] : {}) };
    const limits = { concurrent: rule.concurrent ?? null, daily: rule.daily ?? null };
    return { caller, date, active, submitted: ids.size, limits };
  }

  return {
    get: (caller: string) => queue(fileOf(caller), file => usage(caller, file)),
    add(input: NewTask & { context: ApiTaskContext }) {
      const { caller } = input.context;
      return queue(fileOf(caller), async file => {
        const { active, submitted, limits } = await usage(caller, file);
        if (limits.daily !== null && submitted >= limits.daily)
          throw new RelayError(429, 'DAILY_LIMIT_EXCEEDED', '已达到每日生成次数上限，UTC 零点重置');
        if (limits.concurrent !== null && active >= limits.concurrent)
          throw new RelayError(
            429,
            'CONCURRENCY_LIMIT_EXCEEDED',
            '排队和执行中的生成任务已达到并发上限',
          );
        return engine.add(input);
      });
    },
    remove(task: TaskView) {
      if (!isFinished(task.status)) throw new EngineError('NOT_FINISHED', '任务还没有结束');
      return queue(fileOf(callerOfTask(task)!), async file => {
        const { date, ids } = await deletedToday(file);
        if (utcDate(task.createdAt) === date) {
          // Write first. If the process stops before acknowledge, the same id in both places
          // still counts just once. Keep neither prompts nor credentials in this record.
          ids.add(task.id);
          await writeStored(file, JSON.stringify({ date, ids: [...ids] })).catch(() => {
            throw unavailable();
          });
        }
        await engine.acknowledge(task.id);
      });
    },
  };
}
