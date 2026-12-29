import { useEffect, useState } from 'react';
import { accountCall } from '../../shell/settings/account';

export const MAX_DAYS = 36_500;
type Policy = { enabled: boolean; max_days?: number | null };

async function sharingPolicy(signal: AbortSignal): Promise<Policy> {
  let data: Policy;
  try {
    data = await accountCall<Policy>('/shares/policy', { signal });
  } catch (error) {
    // Older desktop proxies return 404 and older account servers may return 405.
    const status = (error as { status?: number })?.status;
    if (status !== 404 && status !== 405) throw error;
    const list = await accountCall<Policy>('/shares', { signal });
    if (typeof list?.enabled !== 'boolean') throw new Error('Invalid share list', { cause: error });
    return { enabled: list.enabled };
  }
  const max = data?.max_days;
  if (
    typeof data?.enabled !== 'boolean' ||
    (max !== null &&
      (typeof max !== 'number' || !Number.isInteger(max) || max < 1 || max > MAX_DAYS))
  )
    throw new Error('Invalid sharing policy');
  return data;
}

export function useSharingPolicy() {
  const [policy, setPolicy] = useState<Policy | 'failed'>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void sharingPolicy(signal).then(
      result => {
        if (!signal.aborted) setPolicy(result);
      },
      () => {
        if (!signal.aborted) setPolicy('failed');
      },
    );
    return () => controller.abort();
  }, [attempt]);
  function refresh() {
    setPolicy(undefined);
    setAttempt(value => value + 1);
  }
  return { policy, refresh };
}
