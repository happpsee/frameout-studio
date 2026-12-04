import { isAppLocale, LOCALE_KEY, systemLocale, type AppLocale } from '@frameout/shared';
import type { Storage } from './storage.ts';

let locale: AppLocale = 'zh-CN';

export function nativeText(chinese: string, english: string): string {
  return locale === 'en' ? english : chinese;
}

export function updateNativeLocale(bytes: ArrayBuffer): boolean {
  const saved = new TextDecoder().decode(bytes);
  if (!isAppLocale(saved) || saved === locale) return false;
  locale = saved;
  return true;
}

export async function loadNativeLocale(languages: readonly string[], storage: Storage) {
  const system = systemLocale(languages);
  locale = system;
  const stored = await storage.read(LOCALE_KEY);
  if (stored) updateNativeLocale(stored);
  return system;
}
