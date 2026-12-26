import { useLanguage } from '../context/LanguageContext';

/**
 * Crisp inline official Myanmar national flag (3:2 ratio).
 * Using an inline SVG prevents OS/browser emoji fallbacks that render 🇲🇲 as "MM"
 * on Windows, Linux, and older Android WebViews.
 */
function MyanmarFlagSvg() {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 18 12"
      width={22}
      height={15}
      aria-hidden="true"
      focusable="false"
      data-testid="myanmar-flag-svg"
      className="block rounded-[2px] shadow-[0_0_0_0.5px_rgba(15,35,66,0.18)] shrink-0"
    >
      <rect width="18" height="4" y="0" fill="#FECB00" />
      <rect width="18" height="4" y="4" fill="#34B233" />
      <rect width="18" height="4" y="8" fill="#EA2839" />
      <polygon
        fill="#FFFFFF"
        points="9,1.8 9.99,4.84 13.19,4.84 10.6,6.72 11.59,9.76 9,7.88 6.41,9.76 7.4,6.72 4.81,4.84 8.01,4.84"
      />
    </svg>
  );
}

/**
 * Exact compact Language Switcher for the top navigation bar:
 * - When English ('en') is active: displays ONLY the actual Myanmar flag SVG image.
 * - When Burmese ('my') is active: displays ONLY the text Eng.
 * Never displays MM, မြန်မာ, the UK flag, or a flag beside text.
 */
export function LanguageSwitcher() {
  const { language, toggleLanguage, t } = useLanguage();
  const isEnglish = language === 'en';

  return (
    <button
      type="button"
      onClick={toggleLanguage}
      aria-label={isEnglish ? t('lang.switchToBurmese') : t('lang.switchToEnglish')}
      title={isEnglish ? t('lang.switchToBurmese') : t('lang.switchToEnglish')}
      data-testid="header-language-switcher"
      data-active-lang={language}
      className="inline-flex items-center justify-center min-w-[36px] h-9 px-2 rounded-lg border border-[var(--theme-border)] text-[var(--theme-text-primary)] hover:bg-[var(--theme-hover-bg)] transition-colors shrink-0 leading-none select-none"
    >
      {isEnglish ? (
        <MyanmarFlagSvg />
      ) : (
        <span className="text-xs font-semibold tracking-tight leading-none font-sans-ui">
          Eng
        </span>
      )}
    </button>
  );
}
