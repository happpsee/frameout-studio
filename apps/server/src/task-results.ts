// Object storage is an optional copy of the engine's local results. Deletion must wait for
// the copy to settle, even if it failed: the server may have received the bytes.
import fs from 'node:fs/promises';
import { queue } from '@frameout/shared';
import { callerOfTask } from './api-usage.ts';
import type { Engine } from './engine/engine.ts';
import { resultPath, type ImageFile } from './engine/execute-image.ts';
import type { TaskView } from './engine/task.ts';
import type { ObjectStore } from './object-store.ts';
import { RelayError } from './relay.ts';

export function taskResults(
  engine: Engine,
  directory: string,
  store: ObjectStore | null,
  recordRemoval: (task: TaskView) => Promise<void>,
) {
  const deleting = new Map<string, Promise<void>>();
  if (store)
    engine.subscribe(event => {
      if (event.type !== 'task' || event.task.status !== 'succeeded') return;
      if (!callerOfTask(event.task)) return;
      const { id, result } = event.task;
      // A failed copy still leaves the local file available for download.
      void queue(resultPath(directory, id), file =>
        store.put(`tasks/${id}`, file, (result as ImageFile).mime),
      ).catch(() => {});
    });

  async function remove(task: TaskView) {
    const { id } = task;
    // First keep the daily receipt, then release the caller's usage lock before waiting for S3.
    await recordRemoval(task);
    try {
      await queue(resultPath(directory, id), async file => {
        // If persisting success failed, a restart can mark the task interrupted or resume a poll.
        if (task.status === 'succeeded' || task.status === 'interrupted' || task.providerJobId)
          await store?.remove(`tasks/${id}`);
        await fs.rm(file, { force: true });
        await engine.acknowledge(id);
      });
    } catch {
      throw new RelayError(
        503,
        'TASK_DELETE_FAILED',
        '任务删除未完成，请检查存储后用同一任务 ID 重试',
      );
    }
  }

  // Each request has already passed the ownership check, including concurrent retries.
  return (task: TaskView) => {
    const pending = deleting.get(task.id);
    if (pending) return pending;
    const deletion = remove(task).finally(() => deleting.delete(task.id));
    deleting.set(task.id, deletion);
    return deletion;
  };
}
