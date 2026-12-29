import type { RequestHandler } from 'express';
import { ACCOUNT_KEY_PREFIX, isTeamBilling } from '@frameout/shared';
import { failure, send, type FetchImpl } from '../relay.ts';
import type { Engine } from './engine.ts';

/** On restart the desktop can resume a saved job, but cannot replace its payer. */
export function teamSession(
  engine: Engine,
  cloudUrl: string | null,
  fetchImpl: FetchImpl,
): RequestHandler {
  return async (req, res) => {
    const auth = req.headers.authorization;
    const billing: unknown = req.body;
    if (
      !cloudUrl ||
      !auth?.startsWith('Bearer ') ||
      auth.startsWith('Bearer fo_pat_') ||
      !isTeamBilling(billing)
    )
      return send(res, failure(403, 'SESSION_REQUIRED', '请登录提交任务时的帧外账号'));
    try {
      const me = await fetchImpl(cloudUrl + '/api/account/me', {
        method: 'GET',
        headers: { authorization: auth },
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
      });
      if (!me.ok || ((await me.json()) as { id: number }).id !== billing.user_id)
        return send(res, failure(403, 'WRONG_ACCOUNT', '请登录提交任务时的帧外账号'));
      engine.restoreTeamSession(billing, ACCOUNT_KEY_PREFIX + auth.slice(7));
      res.sendStatus(204);
    } catch {
      send(res, failure(502, 'ACCOUNT_UNREACHABLE', '暂时无法恢复团队任务'));
    }
  };
}
