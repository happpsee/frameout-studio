// Who a bearer token belongs to: a 帧外账号 sign-in or a personal API token (fo_pat_…), both
// checked by the account backend. Only cache sessions. Revoked personal tokens must stop working immediately.
import { createHash } from 'node:crypto';
import { backend } from './account.ts';
import type { Settings } from './config.ts';
import type { FetchImpl } from './relay.ts';

export const PERSONAL_TOKEN_PREFIX = 'fo_pat_';

export function whoIs(settings: Settings, fetchImpl: FetchImpl) {
  const seen = new Map<string, { id: number; until: number }>();
  return async (authorization: string | undefined) => {
    if (!authorization?.startsWith('Bearer ') || !settings.accountApi) return null;
    const hash = createHash('sha256').update(authorization).digest('hex');
    const known = seen.get(hash);
    if (known && known.until > Date.now()) return known.id;
    const answer = await backend(settings, fetchImpl, 'GET', '/me', { authorization });
    if (!answer.ok) return null;
    const { id } = (await answer.json()) as { id?: unknown };
    if (typeof id !== 'number') return null;
    if (authorization.slice('Bearer '.length).trim().startsWith(PERSONAL_TOKEN_PREFIX)) return id;
    if (seen.size > 10_000) seen.clear();
    seen.set(hash, { id, until: Date.now() + 60_000 });
    return id;
  };
}
