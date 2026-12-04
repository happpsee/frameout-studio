export type AppLocale = 'zh-CN' | 'en';
export const LOCALE_KEY = 'frameout-locale';

export function isAppLocale(value: unknown): value is AppLocale {
  return value === 'zh-CN' || value === 'en';
}

/** Choose the first supported language in the user's ordered system preferences. */
export function systemLocale(languages: readonly string[]): AppLocale {
  for (const tag of languages) {
    const language = tag.toLowerCase().split(/[-_]/)[0];
    if (language === 'zh') return 'zh-CN';
    if (language === 'en') return 'en';
  }
  return 'en';
}
