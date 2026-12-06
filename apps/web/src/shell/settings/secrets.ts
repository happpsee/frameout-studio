import { SECRET_IDS, type SecretId } from '@frameout/shared';
import { desktopBridge } from '../../platform';

// Desktop only: API keys the user opted to remember, decrypted by the main process.
// The browser build never persists keys, so everything here is a no-op there.
const remembered = new Map<SecretId, string>();
let available = false;

export async function loadRememberedKeys(): Promise<void> {
  available = false;
  remembered.clear();
  const secrets = desktopBridge()?.secrets;
  if (!secrets) return;
  try {
    available = await secrets.available();
    if (!available) return;
    const keys = await secrets.read();
    for (const id of SECRET_IDS) {
      const key = keys[id];
      if (typeof key === 'string' && key) remembered.set(id, key);
    }
  } catch {
    available = false;
    remembered.clear();
  }
}

export const canRememberKeys = () => available;
export const rememberedKey = (id: SecretId) => remembered.get(id) ?? '';

/** Saves (or with null forgets) a provider key in the keychain. */
export async function rememberKey(provider: SecretId, key: string | null): Promise<void> {
  const secrets = desktopBridge()?.secrets;
  if (!secrets || !available) return;
  await secrets.write(provider, key);
  if (key) remembered.set(provider, key);
  else remembered.delete(provider);
}
