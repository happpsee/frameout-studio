import { useSyncExternalStore } from 'react';
import { librarySnapshot, subscribeLibrary, type WorldLibrary } from './world-library';

/** The world library, kept current as any screen changes it; null while it first loads. */
export function useWorldLibrary(): WorldLibrary | null {
  return useSyncExternalStore(subscribeLibrary, librarySnapshot, librarySnapshot);
}
