import { useEffect, useRef, useState } from 'react';
import { msg } from '../../i18n';
import { accountCall, accountSnapshot } from '../../shell/settings/account';

export type DeliveryPolicy = {
  enabled: boolean;
  max_bytes: number;
  max_duration_ms: number;
};
const MIB = 1024 * 1024;
const original: DeliveryPolicy = {
  enabled: true,
  max_bytes: 100 * MIB,
  max_duration_ms: 900_000,
};

function valid(policy: DeliveryPolicy) {
  return (
    typeof policy?.enabled === 'boolean' &&
    Number.isSafeInteger(policy.max_bytes) &&
    policy.max_bytes > 0 &&
    policy.max_bytes <= original.max_bytes &&
    Number.isSafeInteger(policy.max_duration_ms) &&
    policy.max_duration_ms > 0 &&
    policy.max_duration_ms <= original.max_duration_ms
  );
}

type Limits = { policy: DeliveryPolicy; legacy?: boolean };
type Read = Limits | 'loading' | 'failed';

async function readPolicy(path: string, allowLegacy: boolean): Promise<Limits> {
  const team = /^\/teams\/([\w-]{1,64})\/episodes\/[\w-]{1,64}$/.exec(path)?.[1];
  if (!team) throw new Error('Invalid episode path');
  try {
    const policy = await accountCall<DeliveryPolicy>('/teams/' + team + '/delivery-policy');
    if (!valid(policy)) throw new Error('Invalid delivery policy');
    return { policy };
  } catch (error) {
    const { status, code } = (error ?? {}) as { status?: number; code?: string };
    // Older FastAPI installations have no route. A coded 404 (including NO_TEAM) is a denial.
    if (allowLegacy && status === 404 && code === undefined)
      return { policy: original, legacy: true };
    throw error;
  }
}

export function useDeliveryPolicy(path: string, sessionId: number) {
  const [state, setState] = useState<Read>('loading');
  const [attempt, setAttempt] = useState(0);
  const supported = useRef(false);
  const refresh = () => {
    if (accountSnapshot().sessionId !== sessionId) return;
    setState('loading');
    setAttempt(value => value + 1);
  };
  useEffect(() => {
    if (accountSnapshot().sessionId !== sessionId) return;
    let active = true;
    const current = () => active && accountSnapshot().sessionId === sessionId;
    void readPolicy(path, !supported.current).then(
      limits => {
        if (!current()) return;
        // A later failure must not silently relax a policy this team has already returned.
        if (!limits.legacy) supported.current = true;
        setState(limits);
      },
      () => current() && setState('failed'),
    );
    return () => void (active = false);
  }, [attempt, path, sessionId]);

  function rejected(error: unknown): never {
    const { status, code } = (error ?? {}) as { status?: number; code?: string };
    if (
      (status === 403 && code === 'DELIVERY_DISABLED') ||
      (status === 413 && code === 'CLIP_SIZE') ||
      (status === 422 && code === 'CLIP_DURATION')
    ) {
      refresh();
      const message = msg(
        '本次交付未通过站点限制。请核对最新限制后再交付。',
        'The upload was rejected. Check the latest delivery limits before trying again.',
      );
      throw Object.assign(new Error(message), { status, code });
    }
    throw error;
  }
  return { state, refresh, rejected };
}

function bytes(size: number) {
  if (size < 1024) return size + ' B';
  if (size < MIB) return Number((size / 1024).toFixed(2)) + ' KiB';
  return Number((size / MIB).toFixed(2)) + ' MiB';
}

function seconds(ms: number) {
  return ms / 1000 + msg(' 秒', ' s');
}

export function measurements(size: number, ms?: number) {
  return ms ? bytes(size) + ' · ' + seconds(ms) : bytes(size);
}

export function overLimit(policy: DeliveryPolicy | undefined, size: number, ms?: number) {
  const errors: string[] = [];
  if (policy && size > policy.max_bytes) {
    const extra = bytes(size - policy.max_bytes);
    errors.push(msg('超出大小上限 ' + extra, 'File size exceeds the limit by ' + extra));
  }
  if (policy && ms && ms > policy.max_duration_ms) {
    const extra = seconds(ms - policy.max_duration_ms);
    errors.push(msg('超出时长上限 ' + extra, 'Duration exceeds the limit by ' + extra));
  }
  return errors;
}
