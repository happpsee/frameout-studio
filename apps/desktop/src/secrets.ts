import type { SafeStorage } from 'electron';
import { isSecretId, queue, type SecretId } from '@frameout/shared';
import { nativeText } from './language.ts';
import { createStorage } from './storage.ts';

const FILE = 'api-keys';

export type KeyStore = Pick<
  SafeStorage,
  'isEncryptionAvailable' | 'encryptString' | 'decryptString'
>;
export type SavedKeys = Partial<Record<SecretId, string>>;

export interface Secrets {
  /** Whether to offer remembering a key. A first save still needs OS permission. */
  available(): Promise<boolean>;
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
export function createSecrets(
  directory: string,
  safeStorage: KeyStore,
  platform: NodeJS.Platform = process.platform,
): Secrets {
  const storage = createStorage(directory);

  function unavailable() {
    return new Error(
      nativeText('本机加密存储不可用', 'Encrypted storage is unavailable on this device.'),
    );
  }

  function decode(data: ArrayBuffer, writing: boolean): SavedKeys {
    const keys: SavedKeys = {};
    try {
      const saved: unknown = JSON.parse(safeStorage.decryptString(Buffer.from(data)));
      if (!saved || typeof saved !== 'object' || Array.isArray(saved)) throw new Error();
      for (const [id, value] of Object.entries(saved)) {
        if (isSecretId(id) && typeof value === 'string' && validKey(value)) keys[id] = value;
        else if (writing) throw new Error();
      }
    } catch {
      // A denied decryption or an unknown record must never turn into an empty replacement.
      if (!writing) return {};
      throw new Error(
        nativeText(
          '无法读取原有凭据，未修改已存内容。',
          'Cannot read existing credentials. No changes were saved.',
        ),
      );
    }
    return keys;
  }

  return {
    async available() {
      // On macOS the availability probe itself can open a Keychain prompt before the
      // first window renders. An empty profile has nothing to unlock yet.
      if (platform === 'darwin' && (await storage.read(FILE)) === null) return true;
      return safeStorage.isEncryptionAvailable();
    },
    async read() {
      const data = await storage.read(FILE);
      return data && safeStorage.isEncryptionAvailable() ? decode(data, false) : {};
    },
    write(provider, key) {
      if (!isSecretId(provider)) throw new TypeError('Unknown provider');
      if (key !== null && (typeof key !== 'string' || !validKey(key)))
        throw new TypeError('Invalid API key');
      if (key !== null && !safeStorage.isEncryptionAvailable()) throw unavailable();
      return queue(directory, async () => {
        // Check inside the queue so a pending first save cannot outlive a later removal.
        const data = await storage.read(FILE);
        if (!data && key === null) return;
        if (!safeStorage.isEncryptionAvailable()) throw unavailable();
        const keys = data ? decode(data, true) : {};
        if (key === null && !(provider in keys)) return;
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
