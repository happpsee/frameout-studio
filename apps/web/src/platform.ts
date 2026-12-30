// The only module that reads the Electron bridge. Everything else asks here
// whether it runs on the desktop, so browser and desktop paths stay in one place.
import type { DesktopBridge } from '@frameout/shared';

declare global {
  interface Window {
    frameoutDesktop?: DesktopBridge;
  }
}

/** The desktop bridge, or undefined in a browser. Read on every call so tests can stub it. */
export const desktopBridge = (): DesktopBridge | undefined => window.frameoutDesktop;

export const isDesktop = (): boolean => desktopBridge() !== undefined;

// Server reads are cancellable. Desktop reads only accept the key.
type Storage = Omit<DesktopBridge['storage'], 'read'> & {
  read(key: string, signal?: AbortSignal): Promise<ArrayBuffer | null>;
  // Server migration only. A project and its optional history are compared together.
  create?(key: string, data: ArrayBuffer, checkpoints?: ArrayBuffer | null): Promise<void>;
  // Only a server can check its committed list and remove the unlisted project in one turn.
  purgeProject?(key: string): Promise<boolean>;
  // Commit a revision only if this response actually won the race to populate the cache.
  readonly versionedIndex?: boolean;
  readForCache?(
    key: string,
    signal?: AbortSignal,
  ): Promise<{ bytes: ArrayBuffer | null; accept: () => void }>;
};
let serverStorage: Storage | undefined;
/** A self-hosted server that keeps the signed-in person's work; see core/project/server-storage. */
export function setServerStorage(storage: Storage | undefined) {
  serverStorage = storage;
}
/**
 * Where projects, settings and media are kept as key → bytes: the desktop app's disk, the
 * server, or undefined for the browser's own storage.
 */
export const storageBridge = (): Storage | undefined => desktopBridge()?.storage ?? serverStorage;
