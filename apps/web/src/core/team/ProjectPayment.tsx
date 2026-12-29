import { createContext, useContext, useMemo, useSyncExternalStore, type ReactNode } from 'react';
import type { TeamBilling } from '@frameout/shared';
import { msg } from '../../i18n';
import { accountSnapshot, subscribeAccount } from '../../shell/settings/account';
import { displayProjectTitle } from '../project/project';
import { findProject, setProjectPayer, subscribeProjects } from '../project/projects';
import './TeamWallet.css';

interface Choice {
  id: string;
  name: string;
  userId?: number;
  billing?: TeamBilling;
}
const Payment = createContext<Choice | null>(null);

export function ProjectPayment({
  projectId,
  children,
}: {
  projectId: string;
  children: ReactNode;
}) {
  const project = useSyncExternalStore(subscribeProjects, () => findProject(projectId));
  const { view, signedIn } = useSyncExternalStore(subscribeAccount, accountSnapshot);
  const userId = view?.id;
  const team = project?.team;
  const chosen = project?.teamWalletUser;
  const title = project?.title;
  const value = useMemo<Choice | null>(() => {
    if (!team || !signedIn) return null;
    // While restoring a session, keep its choice. The backend verifies this user id before a hold.
    const billing =
      chosen && (!userId || chosen === userId)
        ? {
            team_id: team.id,
            user_id: chosen,
            project_id: projectId,
            project_title: displayProjectTitle(title ?? '').slice(0, 120),
          }
        : undefined;
    return { id: projectId, name: team.name, userId, billing };
  }, [team, chosen, projectId, signedIn, userId, title]);
  return <Payment.Provider value={value}>{children}</Payment.Provider>;
}

export const useProjectBilling = () => useContext(Payment)?.billing;

export function PaymentChoice() {
  const choice = useContext(Payment);
  if (!choice?.userId) return null;
  return (
    <div className="fo-team-payer">
      <strong>{msg('本项目的帧外账号付款来源', 'Account payer for this project')}</strong>
      <div role="group" aria-label={msg('付款来源', 'Payer')}>
        <button
          type="button"
          aria-pressed={!choice.billing}
          onClick={() => setProjectPayer(choice.id, undefined)}
        >
          {msg('个人余额', 'Personal')}
        </button>
        <button
          type="button"
          aria-pressed={!!choice.billing}
          onClick={() => setProjectPayer(choice.id, choice.userId)}
        >
          {msg('团队钱包', 'Team wallet')} · {choice.name}
        </button>
      </div>
      <small>
        {choice.billing
          ? msg(
              '只影响下方选用帧外账号的调用。团队创建者可以看到项目名称和费用。余额或额度不足时停止，不扣个人余额。',
              'Only calls using your FRAMEOUT account are affected. The team owner sees the project name and charges. Insufficient team funds stop the call.',
            )
          : msg(
              '选用帧外账号的调用从个人余额扣费。自备 Key 的调用不受影响。',
              'Account calls use your personal balance. Your own keys are unaffected.',
            )}
      </small>
    </div>
  );
}
