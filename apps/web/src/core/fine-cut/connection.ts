// How 精剪 reaches AI MediaKit with the user's own account: their MediaKit API key, the TOS bucket
// the editor keeps clips in, and a Volcengine access key pair that may write there. The bucket is
// a preference; the keys are kept like provider keys: in memory, or in the desktop keychain when
// the user asks to remember them.
import type { ServiceKeyId } from '@frameout/shared';
import { readStoredValue, writeStoredValue } from '../project/desktop-storage';
import { canRememberKeys, rememberedKey, rememberKey } from '../../shell/settings/secrets';

export interface FineCutConnection {
  mediakitKey: string;
  /** `tos://bucket` or `tos://bucket/folder`. */
  storage: string;
  accessKey: string;
  secretKey: string;
}

const STORAGE_KEY = 'frameout-fine-cut-v1';
const session: Partial<Record<ServiceKeyId, string>> = {};
const key = (id: ServiceKeyId) => session[id] || rememberedKey(id);

export const validStorage = (value: string) =>
  /^tos:\/\/[a-z0-9][a-z0-9-]{1,61}[a-z0-9](\/[\w\-./]*)?$/.test(value.trim());

export function loadConnection(): FineCutConnection {
  let storage = '';
  try {
    const saved: unknown = JSON.parse(readStoredValue(STORAGE_KEY) || 'null');
    if (saved && typeof (saved as { storage?: unknown }).storage === 'string')
      storage = (saved as { storage: string }).storage;
  } catch {
    /* No saved bucket. */
  }
  return {
    mediakitKey: key('mediakit'),
    storage,
    accessKey: key('volc-access-key'),
    secretKey: key('volc-secret-key'),
  };
}

export const connected = (c: FineCutConnection) =>
  Boolean(c.mediakitKey && validStorage(c.storage) && c.accessKey && c.secretKey);

/** Keeps the connection for this session, and on this computer when `remember` is set. */
export async function saveConnection(c: FineCutConnection, remember: boolean) {
  const trimmed = {
    mediakitKey: c.mediakitKey.trim(),
    storage: c.storage.trim().replace(/\/+$/, ''),
    accessKey: c.accessKey.trim(),
    secretKey: c.secretKey.trim(),
  };
  session.mediakit = trimmed.mediakitKey;
  session['volc-access-key'] = trimmed.accessKey;
  session['volc-secret-key'] = trimmed.secretKey;
  await writeStoredValue(STORAGE_KEY, JSON.stringify({ storage: trimmed.storage }));
  if (canRememberKeys()) {
    await rememberKey('mediakit', remember ? trimmed.mediakitKey : null);
    await rememberKey('volc-access-key', remember ? trimmed.accessKey : null);
    await rememberKey('volc-secret-key', remember ? trimmed.secretKey : null);
  }
  return trimmed;
}
