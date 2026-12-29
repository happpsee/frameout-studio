import { useSyncExternalStore } from 'react';
import { useProjectBilling } from '../team/ProjectPayment';
import { msg } from '../../i18n';
import { accountSnapshot, subscribeAccount, usesAccount } from '../../shell/settings/account';
import type { WorkflowStep } from '../../types';

export default function TemplatePayment({
  steps,
}: {
  steps: Pick<WorkflowStep, 'mode' | 'config'>[];
}) {
  const { signedIn } = useSyncExternalStore(subscribeAccount, accountSnapshot);
  const team = useProjectBilling();
  const labels = steps.map(({ mode, config }) => {
    const source = usesAccount(mode)
      ? signedIn
        ? team
          ? msg('团队钱包', 'Team wallet')
          : msg('帧外账号余额', 'FRAMEOUT balance')
        : msg('帧外账号未登录', 'Sign in to FRAMEOUT')
      : msg('自有密钥', 'Your API key');
    return [
      config?.provider,
      mode === 'image' ? msg('图片', 'Image') : msg('视频', 'Video'),
      source,
    ]
      .filter(Boolean)
      .join(' · ');
  });
  return (
    <div className="fo-work-note">
      {[...new Set(labels)].map(label => (
        <div key={label}>{label}</div>
      ))}
    </div>
  );
}
