import type { TeamBilling } from '@frameout/shared';
import { accountSnapshot, resumeTeamJob, subscribeAccount } from '../../shell/settings/account';
import type { EngineTask, watchTasks } from './engine-tasks';

/** The initial snapshot and sign-in may arrive in either order. Never submit a new job here. */
export function restoreTeamJobs(
  projectId: string,
  seen: (task: EngineTask) => void,
  watch: typeof watchTasks,
) {
  const waiting = new Map<string, TeamBilling>();
  const wake = () => {
    const id = accountSnapshot().view?.id;
    if (!id) return;
    for (const [key, billing] of waiting) {
      if (billing.user_id !== id) continue;
      waiting.delete(key);
      void resumeTeamJob(billing)
        .catch(() => false)
        .then(ok => {
          if (!ok) waiting.set(key, billing);
        });
    }
  };
  const stopAccount = subscribeAccount(wake);
  window.addEventListener('online', wake);
  const stopTasks = watch(event => {
    const tasks =
      event.type === 'snapshot' ? event.tasks : event.type === 'task' ? [event.task] : [];
    for (const task of tasks) {
      if (task.context?.projectId !== projectId) continue;
      const billing = task.teamBilling;
      if (task.needsKey && billing?.project_id === projectId)
        waiting.set(billing.team_id + ':' + billing.user_id, billing);
      seen(task);
    }
    wake();
  });
  return () => {
    stopAccount();
    stopTasks();
    window.removeEventListener('online', wake);
  };
}
