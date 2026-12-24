import { useApp } from '../context/AppContext';
import { BRAND_LOGO_DARK, BRAND_NAME } from '../constants/branding';
import { DEFAULT_NAV_ITEMS } from '../data/defaultSeed';
import { resolveNavTarget } from './Navbar';

export function Footer() {
  const { navigate, siteSettings, isAdmin, isTeacher } = useApp();

  const navItems = (
    siteSettings.navItems && siteSettings.navItems.length > 0
      ? siteSettings.navItems
      : DEFAULT_NAV_ITEMS
  )
    .filter((item) => item.visible !== false)
    .slice()
    .sort((a, b) => a.order - b.order);

  return (
    <footer className="bg-[#0F2342] dark:bg-[#070D1B] text-slate-300 border-t border-slate-800 dark:border-[var(--theme-border)]">
      <div className="max-w-[1200px] mx-auto px-4 sm:px-6 py-12 sm:py-16 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-8 sm:gap-10">
        <div className="sm:col-span-2 lg:col-span-1 min-w-0">
          <div className="flex items-center gap-2.5 font-display text-xl font-bold text-white mb-3">
            <img
              src={BRAND_LOGO_DARK}
              alt=""
              width={36}
              height={36}
              className="w-9 h-9 rounded-lg object-contain shrink-0"
            />
            <span>{siteSettings.brandName || BRAND_NAME}</span>
          </div>
          <p className="text-sm text-slate-300 leading-relaxed break-words">
            {siteSettings.footerSummary}
          </p>
        </div>

        <div className="min-w-0">
          <h4 className="text-sm font-semibold text-white mb-4">Skill Modules</h4>
          <ul className="space-y-2 text-sm">
            <li>
              <button
                type="button"
                onClick={() => navigate({ name: 'module', module: 'listening' })}
                className="py-1 text-left hover:text-white transition-colors"
              >
                Listening Practice
              </button>
            </li>
            <li>
              <button
                type="button"
                onClick={() => navigate({ name: 'module', module: 'reading' })}
                className="py-1 text-left hover:text-white transition-colors"
              >
                Reading Comprehension
              </button>
            </li>
            <li>
              <button
                type="button"
                onClick={() => navigate({ name: 'module', module: 'speaking' })}
                className="py-1 text-left hover:text-white transition-colors"
              >
                Speaking & Pronunciation
              </button>
            </li>
            <li>
              <button
                type="button"
                onClick={() => navigate({ name: 'module', module: 'writing' })}
                className="py-1 text-left hover:text-white transition-colors"
              >
                Writing & Essay Lab
              </button>
            </li>
            <li>
              <button
                type="button"
                onClick={() => navigate({ name: 'module', module: 'grammar' })}
                className="py-1 text-left hover:text-white transition-colors"
              >
                Grammar Reference
              </button>
            </li>
          </ul>
        </div>

        <div className="min-w-0">
          <h4 className="text-sm font-semibold text-white mb-4">Navigation</h4>
          <ul className="space-y-2 text-sm">
            {navItems.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  onClick={() => resolveNavTarget(item.target, navigate)}
                  className="py-1 text-left hover:text-white transition-colors"
                >
                  {item.label}
                </button>
              </li>
            ))}
            <li>
              <button
                type="button"
                onClick={() => navigate({ name: 'level-test' })}
                className="py-1 text-left hover:text-white transition-colors"
              >
                CEFR Level Test
              </button>
            </li>
            {(isAdmin || isTeacher) && (
              <li>
                <button
                  type="button"
                  onClick={() => navigate({ name: 'admin' })}
                  className="py-1 text-left hover:text-white transition-colors text-amber-300"
                >
                  Admin Dashboard
                </button>
              </li>
            )}
          </ul>
        </div>

        <div className="min-w-0">
          <h4 className="text-sm font-semibold text-white mb-4">Admissions & Support</h4>
          <div className="space-y-2 text-sm text-slate-300 break-words">
            <p className="break-all">{siteSettings.contactEmail}</p>
            <p className="font-mono-tabular">{siteSettings.contactPhone}</p>
            <p>{siteSettings.contactAddress}</p>
          </div>
        </div>
      </div>

      <div className="border-t border-slate-800/80">
        <div className="max-w-[1200px] mx-auto px-4 sm:px-6 py-5 flex flex-col sm:flex-row items-center justify-between gap-3 sm:gap-4 text-xs text-slate-400 text-center sm:text-left">
          <p>© {new Date().getFullYear()} {siteSettings.brandName || BRAND_NAME}. All rights reserved.</p>
          <p>CEFR A1–C2 Online English Learning Platform</p>
        </div>
      </div>
    </footer>
  );
}
