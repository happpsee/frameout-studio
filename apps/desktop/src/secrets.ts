import type { SafeStorage } from 'electron';
import { isSecretId, queue, SECRET_IDS, type SecretId } from '@frameout/shared';
import { nativeText } from './language.ts';
import { createStorage } from './storage.ts';

const FILE = 'api-keys';

export type KeyStore = Pick<
  SafeStorage,
  'isEncryptionAvailable' | 'encryptString' | 'decryptString'
>;
export type SavedKeys = Partial<Record<SecretId, string>>;

export interface Secrets {
  available(): boolean;
  read(): Promise<SavedKeys>;
  /** `provider` and `key` come from IPC, so they are validated at runtime. */
  write(provider: unknown, key: unknown): Promise<void>;
}

const validKey = (value: string) =>
  value.length > 0 && value.length <= 4096 && /^[\x21-\x7e]+$/.test(value);

/**
 * API keys the user chose to remember: the providers' and other services' (see SECRET_IDS). They are encrypted with Electron safeStorage
 * using the macOS Keychain or Windows DPAPI and never stored in plain text.
 */
export function createSecrets(directory: string, safeStorage: KeyStore): Secrets {
  const storage = createStorage(directory);

  async function read(): Promise<SavedKeys> {
    if (!safeStorage.isEncryptionAvailable()) return {};
    const data = await storage.read(FILE);
    if (!data) return {};
    let saved: Record<string, unknown> | null;
    try {
      saved = JSON.parse(safeStorage.decryptString(Buffer.from(data)));
    } catch {
      return {};
    }
    const keys: SavedKeys = {};
    for (const id of SECRET_IDS) {
      const value = saved?.[id];
      if (typeof value === 'string' && validKey(value)) keys[id] = value;
    }
    return keys;
  }

  return {
    available: () => safeStorage.isEncryptionAvailable(),
    read,
    write(provider, key) {
      if (!isSecretId(provider)) throw new TypeError('Unknown provider');
      if (key !== null && (typeof key !== 'string' || !validKey(key)))
        throw new TypeError('Invalid API key');
      if (!safeStorage.isEncryptionAvailable())
        throw new Error(
          nativeText('本机加密存储不可用', 'Encrypted storage is unavailable on this device.'),
        );
      // Serialize read-modify-write so two providers saved together do not drop one another.
      return queue(directory, async () => {
        const keys = await read();
        if (key) keys[provider] = key;
        else delete keys[provider];
        const encrypted = safeStorage.encryptString(JSON.stringify(keys));
        await storage.write(
          FILE,
          encrypted.buffer.slice(encrypted.byteOffset, encrypted.byteOffset + encrypted.byteLength),
        );
      });
    },
  };
}
