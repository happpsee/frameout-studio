import { useEffect, useState } from 'react';
import { accountCall } from '../../shell/settings/account';

export const MAX_DAYS = 36_500;
export const MIB = 1024 * 1024;
const ORIGINAL_LIMIT = 250 * MIB;
type Policy = { enabled: boolean; max_days?: number | null; max_film_bytes: number };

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
    return { enabled: list.enabled, max_film_bytes: ORIGINAL_LIMIT };
  }
  const max = data?.max_days;
  // A missing field denotes a server predating the size policy. Explicit null is invalid.
  const bytes = data?.max_film_bytes === undefined ? ORIGINAL_LIMIT : data.max_film_bytes;
  if (
    typeof data?.enabled !== 'boolean' ||
    !Number.isSafeInteger(bytes) ||
    bytes < MIB ||
    bytes > ORIGINAL_LIMIT ||
    bytes % MIB !== 0 ||
    (max !== null &&
      (typeof max !== 'number' || !Number.isInteger(max) || max < 1 || max > MAX_DAYS))
  )
    throw new Error('Invalid sharing policy');
  return { ...data, max_film_bytes: bytes };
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
