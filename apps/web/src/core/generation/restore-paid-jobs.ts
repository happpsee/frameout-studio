import { PROVIDERS, type TeamBilling } from '@frameout/shared';
import {
  accountSnapshot,
  resumeTeamJob,
  subscribeAccount,
  ACCOUNT_VIDEO_SERVICES,
  resumeAccountJob,
  type AccountVideoService,
} from '../../shell/settings/account';
import type { EngineTask, watchTasks } from './engine-tasks';

/** The initial snapshot and sign-in may arrive in either order. Never submit a new job here. */
export function restorePaidJobs(
  projectId: string,
  seen: (task: EngineTask) => void,
  watch: typeof watchTasks,
) {
  const waiting = new Map<string, TeamBilling>();
  const personal = new Set<AccountVideoService>();
  const wake = () => {
    const id = accountSnapshot().view?.id;
    if (!id) return;
    for (const provider of personal) {
      personal.delete(provider);
      void resumeAccountJob(provider).catch(() => personal.add(provider));
    }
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
      if (task.needsKey && !billing && task.paymentSource === 'account') {
        const provider = ACCOUNT_VIDEO_SERVICES.find(id => id === task.provider);
        if (provider && task.baseUrl === PROVIDERS[provider].baseUrl) personal.add(provider);
      }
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
