import { msg } from '../../i18n';
import type { ReactNode } from 'react';
import { type ThemePreference, useTheme } from './useTheme';

const themeLabels = (): Record<ThemePreference, string> => ({
  dark: msg('深色', 'Dark'),
  olive: msg('军绿', 'Olive'),
  light: msg('浅色', 'Light'),
  system: msg('跟随系统', 'System'),
});
const NEXT: Record<ThemePreference, ThemePreference> = {
  dark: 'olive',
  olive: 'light',
  light: 'system',
  system: 'dark',
};
const ICONS: Record<ThemePreference, ReactNode> = {
  dark: <path d="M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5Z" />,
  olive: <path d="M5 19c0-8 5-13 14-14 0 9-5 14-13 14Zm0 0 7-7" />,
  light: (
    <path d="M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Zm0-5v2m0 14v2M3 12h2m14 0h2M5.6 5.6 7 7m10 10 1.4 1.4M5.6 18.4 7 17M17 7l1.4-1.4" />
  ),
  system: <path d="M3 5h18v11H3V5Zm5 15h8m-4-4v4" />,
};

/** One button that steps through 深色 → 军绿 → 浅色 → 跟随系统 and shows the current choice. */
export default function ThemeToggle() {
  const { preference, setPreference } = useTheme();
  const label = themeLabels()[preference];
  return (
    <button
      type="button"
      className="fo-text-button fo-theme-toggle"
      aria-label={msg(`界面颜色：${label}，点击切换`, `Theme: ${label}. Click to change.`)}
      title={msg(
        '切换界面颜色：深色、军绿、浅色、跟随系统',
        'Cycle through dark, olive, light and system themes',
      )}
      onClick={() => setPreference(NEXT[preference])}
    >
      <span data-icon="theme" aria-hidden="true">
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          {ICONS[preference]}
        </svg>
      </span>
      <span>{label}</span>
    </button>
  );
}
