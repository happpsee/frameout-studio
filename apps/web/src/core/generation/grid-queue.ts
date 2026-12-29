import { msg } from '../../i18n';
import type { Card } from '../../types';
import type { EngineWorkspace } from './place-engine-result';
import { listTasks, type EngineTask } from './engine-tasks';

type Workspace = EngineWorkspace & { projectId: string };

const missing = () =>
  msg(
    '本机任务列表中没有这张宫格。请先核对供应商记录，避免重复计费。',
    'This grid is missing from the local queue. Check your provider history before submitting again.',
  );
const uncertain = () =>
  msg(
    '暂时无法确认宫格是否已提交。请核对任务记录，避免重复计费。',
    'The grid submission could not be confirmed. Check task history before submitting again.',
  );

function matches(task: EngineTask, projectId: string, cardId: string, id: string) {
  return (
    task.kind === 'image' &&
    task.context?.projectId === projectId &&
    task.context.cardId === cardId &&
    task.id === id
  );
}

/** A crash between saving the layout and sending the request leaves a placeholder without a task.
 * Release its shots only on a complete snapshot. Keep the ID and plan for a late engine event. */
export function releaseMissingGrids(
  workspace: Workspace,
  tasks: EngineTask[],
  inFlight: (id: string) => boolean,
) {
  const orphan = ({ job, id }: Card) =>
    job?.engine &&
    job.grid &&
    ['queued', 'running', 'submitting'].includes(job.status) &&
    !inFlight(job.id) &&
    !tasks.some(task => matches(task, workspace.projectId, id, job.id));
  if (!workspace.getProject().cards.some(orphan)) return;
  const message = missing();
  workspace.update(draft => {
    for (const card of draft.cards) {
      if (!card.job || !orphan(card)) continue;
      card.job.status = 'paused';
      card.job.error = message;
    }
  }, false);
  workspace.toast?.(message);
}

/** A failed HTTP response doesn't prove that a paid task was rejected. Only read the local queue.
 * Live events take precedence over a potentially stale GET response. */
export async function recoverGridSubmission(
  workspace: Workspace,
  cardId: string,
  id: string,
  observed: () => boolean,
  receiver: () => ((task: EngineTask) => void) | null,
) {
  if (observed()) return;
  const tasks = await listTasks().catch(() => undefined);
  if (observed()) return;
  const onTask = receiver();
  if (!onTask) return uncertain();
  const task = tasks?.find(item => matches(item, workspace.projectId, cardId, id));
  if (task) {
    onTask(task);
    return;
  }
  const message = tasks ? missing() : uncertain();
  workspace.update(draft => {
    const job = draft.cards.find(card => card.id === cardId)?.job;
    if (!job?.grid || job.id !== id) return;
    if (tasks) job.status = 'paused';
    job.error = message;
  }, false);
  return message;
}
