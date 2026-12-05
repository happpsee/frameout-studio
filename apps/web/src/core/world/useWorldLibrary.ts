import { useSyncExternalStore } from 'react';
import {
  librarySnapshot,
  problemSnapshot,
  subscribeLibrary,
  type WorldLibrary,
} from './world-library';

/** The world library, kept current as any screen changes it; null while it first loads. */
export function useWorldLibrary(): WorldLibrary | null {
  return useSyncExternalStore(subscribeLibrary, librarySnapshot, librarySnapshot);
}

/** What last failed to save, or ''. */
export function useLibraryProblem(): string {
  return useSyncExternalStore(subscribeLibrary, problemSnapshot, problemSnapshot);
}
