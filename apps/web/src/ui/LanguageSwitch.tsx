import { setLocale, useLocale } from '../i18n';
import './LanguageSwitch.css';

export default function LanguageSwitch() {
  const next = useLocale() === 'en' ? 'zh-CN' : 'en';
  const label = next === 'en' ? 'Switch to English' : '切换到简体中文';
  return (
    <button
      type="button"
      className="fo-language-switch"
      lang={next}
      title={label}
      aria-label={label}
      onClick={() => setLocale(next)}
    >
      <svg
        width="15"
        height="15"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        aria-hidden="true"
      >
        <circle cx="12" cy="12" r="9" />
        <ellipse cx="12" cy="12" rx="4" ry="9" />
        <path d="M3 12h18" />
      </svg>
      {next === 'en' ? 'EN' : '中文'}
    </button>
  );
}
