// Every request needs a fresh decision. A session or PAT can expire or be revoked by a
// different account server instance while this process is still running.
import { backend } from './account.ts';
import type { Settings } from './config.ts';
import type { FetchImpl } from './relay.ts';

export const PERSONAL_TOKEN_PREFIX = 'fo_pat_';

export function whoIs(settings: Settings, fetchImpl: FetchImpl) {
  return async (authorization: string | undefined) => {
    if (!authorization?.startsWith('Bearer ') || !settings.accountApi) return null;
    const answer = await backend(settings, fetchImpl, 'GET', '/me', { authorization });
    // Only a 401 proves that the credential is invalid. A 403 on /me means that the
    // account service rejected the BFF's internal secret, not the person's session.
    if (answer.status === 401) return null;
    if (!answer.ok) throw new Error('Account service unavailable');
    const { id } = (await answer.json()) as { id?: unknown };
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0)
      throw new Error('Invalid account response');
    return id;
  };
}
