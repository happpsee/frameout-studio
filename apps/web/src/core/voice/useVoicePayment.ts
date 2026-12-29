import { useProjectBilling } from '../team/ProjectPayment';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { accountSnapshot, subscribeAccount } from '../../shell/settings/account';
import { msg } from '../../i18n';

let pending: Promise<number | null> | undefined;
function quote() {
  return (pending ??= fetch('/api/voice/rate', {
    credentials: 'omit',
    cache: 'no-store',
    signal: AbortSignal.timeout(10_000),
  })
    .then(async response => {
      const { markup } = (await response.json()) as { markup: unknown };
      return response.ok && typeof markup === 'number' && Number.isFinite(markup) && markup >= 1
        ? markup
        : null;
    })
    .catch(() => null)
    .finally(() => {
      pending = undefined;
    }));
}

export function useVoicePayment() {
  const { signedIn, sources } = useSyncExternalStore(subscribeAccount, accountSnapshot);
  const account = sources.voice === 'account';
  const [rate, setRate] = useState<number | null>();
  useEffect(() => {
    let current = true;
    if (account && signedIn)
      void quote().then(price => {
        if (current) setRate(price);
      });
    return () => {
      current = false;
    };
  }, [account, signedIn]);
  const problem = !account
    ? ''
    : !signedIn
      ? msg('请先登录帧外账号', 'Sign in first')
      : rate === null
        ? msg(
            '账号配音暂不可用，请在设置中改用自己的 Key',
            'Account voices unavailable. Choose your own key in settings.',
          )
        : !rate
          ? msg('正在查询价格…', 'Checking price…')
          : '';
  const teamBilling = useProjectBilling();
  return { account, teamBilling, markup: account && signedIn && rate ? rate : undefined, problem };
}
