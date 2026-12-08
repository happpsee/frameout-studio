import { useSyncExternalStore } from 'react';
import { isAppLocale, LOCALE_KEY, systemLocale, type AppLocale } from '@frameout/shared';
import { desktopBridge } from './platform';
import { readStoredValue, writeStoredValue } from './core/project/desktop-storage';

const listeners = new Set<() => void>();
let preference: AppLocale | null = null;
let current: AppLocale | undefined;

function preferredLocale(): AppLocale {
  const desktopLocale = desktopBridge()?.systemLocale;
  return (
    desktopLocale ??
    systemLocale(navigator.languages.length ? navigator.languages : [navigator.language])
  );
}

function applyLocale() {
  current = preference ?? preferredLocale();
  document.documentElement.lang = current;
  for (const listener of listeners) listener();
  return current;
}

/** With no page (the server's project tools): use this language, touch no document. */
export function useLocaleWithoutPage(locale: AppLocale) {
  current = locale;
}

/** Call again after Electron has loaded settings from disk, before mounting the UI. */
export function initializeLocale() {
  try {
    const stored = readStoredValue(LOCALE_KEY);
    preference = isAppLocale(stored) ? stored : null;
  } catch {
    preference = null;
  }
  return applyLocale();
}

export function getLocale(): AppLocale {
  return current ?? initializeLocale();
}

/** Select application copy at render time. Project content stays in its author's language. */
export function msg(chinese: string, english: string): string {
  return getLocale() === 'en' ? english : chinese;
}

export function setLocale(locale: AppLocale) {
  preference = locale;
  try {
    void writeStoredValue(LOCALE_KEY, locale)?.catch(() => {});
  } catch {
    // Storage may be unavailable; the choice still applies in this window.
  }
  applyLocale();
}

function onStorage(event: StorageEvent) {
  if (event.key === LOCALE_KEY || event.key === null) initializeLocale();
}

function onLanguagesChanged() {
  if (!preference) applyLocale();
}

function subscribe(listener: () => void) {
  if (!listeners.size) {
    window.addEventListener('storage', onStorage);
    window.addEventListener('languagechange', onLanguagesChanged);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('languagechange', onLanguagesChanged);
    }
  };
}

export function useLocale(): AppLocale {
  return useSyncExternalStore(subscribe, getLocale);
}
