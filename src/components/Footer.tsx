import { useApp } from '../context/AppContext';
import { useLanguage } from '../context/LanguageContext';
import { getBurmeseFooterSummary, getBurmeseNavLabel } from '../i18n/burmeseCms';
import { BRAND_NAME } from '../constants/branding';
import { BrandLogo } from './BrandLogo';
import { DEFAULT_NAV_ITEMS } from '../data/defaultSeed';
import { resolveNavTarget } from './Navbar';

export function Footer() {
  const { navigate, siteSettings, burmeseContent, isAdmin, isTeacher } = useApp();
  const { language, t, translateCms } = useLanguage();

  const navItems = (
    siteSettings.navItems && siteSettings.navItems.length > 0
      ? siteSettings.navItems
      : DEFAULT_NAV_ITEMS
  )
    .filter((item) => item.visible !== false)
    .slice()
    .sort((a, b) => a.order - b.order);

  const brand = siteSettings.brandName || BRAND_NAME;

  return (
    <footer className="bg-[#0F2342] dark:bg-[#070D1B] text-slate-300 border-t border-slate-800 dark:border-[var(--theme-border)]">
      <div className="max-w-[1200px] mx-auto px-4 sm:px-6 py-12 sm:py-16 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-8 sm:gap-10">
        <div className="sm:col-span-2 lg:col-span-1 min-w-0">
          <div className="flex items-center gap-2.5 font-display text-xl font-bold text-white mb-3">
            <BrandLogo surface="dark" className="w-10 h-10 object-contain bg-transparent shrink-0" width={40} height={40} />
            <span>{brand}</span>
          </div>
          <p className="text-sm text-slate-300 leading-relaxed break-words">
            {(language === 'my' ? getBurmeseFooterSummary(burmeseContent) : undefined) ||
              translateCms(siteSettings.footerSummary)}
          </p>
        </div>

        <div className="min-w-0">
          <h4 className="text-sm font-semibold text-white mb-4">{t('footer.skillModules')}</h4>
          <ul className="space-y-2 text-sm">
            <li>
              <button
                type="button"
                onClick={() => navigate({ name: 'module', module: 'listening' })}
                className="py-1 text-left hover:text-white transition-colors"
              >
                {t('footer.listeningPractice')}
              </button>
            </li>
            <li>
              <button
                type="button"
                onClick={() => navigate({ name: 'module', module: 'reading' })}
                className="py-1 text-left hover:text-white transition-colors"
              >
                {t('footer.readingComprehension')}
              </button>
            </li>
            <li>
              <button
                type="button"
                onClick={() => navigate({ name: 'module', module: 'speaking' })}
                className="py-1 text-left hover:text-white transition-colors"
              >
                {t('footer.speakingPronunciation')}
              </button>
            </li>
            <li>
              <button
                type="button"
                onClick={() => navigate({ name: 'module', module: 'writing' })}
                className="py-1 text-left hover:text-white transition-colors"
              >
                {t('footer.writingEssayLab')}
              </button>
            </li>
            <li>
              <button
                type="button"
                onClick={() => navigate({ name: 'module', module: 'grammar' })}
                className="py-1 text-left hover:text-white transition-colors"
              >
                {t('footer.grammarReference')}
              </button>
            </li>
          </ul>
        </div>

        <div className="min-w-0">
          <h4 className="text-sm font-semibold text-white mb-4">{t('footer.navigation')}</h4>
          <ul className="space-y-2 text-sm">
            {navItems.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  onClick={() => resolveNavTarget(item.target, navigate)}
                  className="py-1 text-left hover:text-white transition-colors"
                >
                  {(language === 'my' ? getBurmeseNavLabel(burmeseContent, item.id) : undefined) ||
                    translateCms(item.label)}
                </button>
              </li>
            ))}
            <li>
              <button
                type="button"
                onClick={() => navigate({ name: 'level-test' })}
                className="py-1 text-left hover:text-white transition-colors"
              >
                {t('footer.cefrLevelTest')}
              </button>
            </li>
            {(isAdmin || isTeacher) && (
              <li>
                <button
                  type="button"
                  onClick={() => navigate({ name: 'admin' })}
                  className="py-1 text-left hover:text-white transition-colors text-amber-300"
                >
                  {t('nav.adminDashboard')}
                </button>
              </li>
            )}
          </ul>
        </div>

        <div className="min-w-0">
          <h4 className="text-sm font-semibold text-white mb-4">{t('footer.admissionsSupport')}</h4>
          <div className="space-y-2 text-sm text-slate-300 break-words">
            <p className="break-all">{siteSettings.contactEmail}</p>
            <p className="font-mono-tabular">{siteSettings.contactPhone}</p>
            <p>{siteSettings.contactAddress}</p>
          </div>
        </div>
      </div>

      <div className="border-t border-slate-800/80">
        <div className="max-w-[1200px] mx-auto px-4 sm:px-6 py-5 flex flex-col sm:flex-row items-center justify-between gap-3 sm:gap-4 text-xs text-slate-400 text-center sm:text-left">
          <p>{t('footer.rightsReserved', { year: new Date().getFullYear(), brand })}</p>
          <p>{t('footer.tagline')}</p>
        </div>
      </div>
    </footer>
  );
}
