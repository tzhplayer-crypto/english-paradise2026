import { useEffect, useRef, useState } from 'react';
import {
  Bell,
  Bookmark,
  ChevronDown,
  LineChart,
  Menu,
  Monitor,
  Moon,
  Shield,
  Sun,
  User,
  X,
} from 'lucide-react';
import { useApp, parseUrlToRoute } from '../context/AppContext';
import { useLanguage } from '../context/LanguageContext';
import { getBurmeseNavLabel } from '../i18n/burmeseCms';
import { BRAND_NAME } from '../constants/branding';
import { BrandLogo } from './BrandLogo';
import { LanguageSwitcher } from './LanguageSwitcher';
import { DEFAULT_NAV_ITEMS } from '../data/defaultSeed';
import type { AppRoute, NavItemConfig, SkillModule, ThemeMode } from '../types';

const MODULE_LINKS: { id: SkillModule; labelKey: string; descKey: string }[] = [
  { id: 'listening', labelKey: 'nav.listening', descKey: 'nav.listeningDesc' },
  { id: 'reading', labelKey: 'nav.reading', descKey: 'nav.readingDesc' },
  { id: 'speaking', labelKey: 'nav.speaking', descKey: 'nav.speakingDesc' },
  { id: 'writing', labelKey: 'nav.writing', descKey: 'nav.writingDesc' },
  { id: 'grammar', labelKey: 'nav.grammar', descKey: 'nav.grammarDesc' },
];

export function resolveNavTarget(
  target: string,
  navigate: (route: AppRoute) => void
) {
  const trimmed = (target || '/').trim();
  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    window.open(trimmed, '_blank', 'noopener,noreferrer');
    return;
  }
  const clean = trimmed.replace(/^\/+/, '');
  if (!clean || clean === 'home' || clean === 'courses') {
    navigate({ name: 'home' });
    return;
  }
  if (clean === 'skills') {
    navigate({ name: 'module', module: 'listening' });
    return;
  }
  if (clean === 'membership') {
    navigate({ name: 'membership' });
    return;
  }
  if (clean === 'about') {
    navigate({ name: 'about' });
    return;
  }
  if (clean === 'contact') {
    navigate({ name: 'contact' });
    return;
  }
  if (clean === 'level-test') {
    navigate({ name: 'level-test' });
    return;
  }
  if (clean === 'portal' || clean.startsWith('portal/')) {
    const sub = clean.split('/')[1];
    const validTab =
      sub === 'progress' || sub === 'saved' || sub === 'notifications' || sub === 'profile'
        ? sub
        : undefined;
    navigate({ name: 'portal', tab: validTab });
    return;
  }
  if (clean === 'admin' || clean.startsWith('admin/')) {
    const sub = clean.split('/')[1];
    navigate({ name: 'admin', tab: sub || undefined });
    return;
  }
  const [first, second] = clean.split('/').filter(Boolean);
  if (first && ['listening', 'reading', 'speaking', 'writing', 'grammar'].includes(first)) {
    navigate(parseUrlToRoute(`/${clean}`));
    return;
  }
  if (second) {
    navigate(parseUrlToRoute(`/${clean}`));
    return;
  }
  navigate({ name: 'custom-page', slug: clean.replace(/^page\//, '') });
}

function isNavItemActive(item: NavItemConfig, route: AppRoute): boolean {
  if (item.kind === 'skills_dropdown' || item.target === 'skills') {
    return route.name === 'module' || route.name === 'level-test';
  }
  if (item.kind === 'about_dropdown') {
    return route.name === 'about' || route.name === 'custom-page';
  }
  const clean = (item.target || '/').replace(/^\/+/, '');
  if (!clean || clean === 'home') return route.name === 'home';
  if (clean === 'membership') return route.name === 'membership';
  if (clean === 'about') return route.name === 'about';
  if (clean === 'contact') return route.name === 'contact';
  if (clean === 'level-test') return route.name === 'level-test';
  if (clean === 'admin' || clean.startsWith('admin/')) return route.name === 'admin';
  if (['listening', 'reading', 'speaking', 'writing', 'grammar'].includes(clean)) {
    return route.name === 'module' && route.module === clean;
  }
  if (route.name === 'custom-page') {
    return route.slug === clean.replace(/^page\//, '');
  }
  return false;
}

export function Navbar() {
  const {
    route,
    navigate,
    themePreference,
    resolvedTheme,
    setThemePreference,
    firebaseUser,
    userProfile,
    isAdmin,
    isTeacher,
    unreadNotificationsCount,
    setAuthModalOpen,
    signOut,
    siteSettings,
    sitePages,
    burmeseContent,
  } = useApp();
  const { language, t, translateCms } = useLanguage();
  const resolveNavLabel = (item: NavItemConfig) =>
    (language === 'my' ? getBurmeseNavLabel(burmeseContent, item.id) : undefined) ||
    translateCms(item.label);

  const [openDropdownId, setOpenDropdownId] = useState<string | null>(null);
  const [accountOpen, setAccountOpen] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [themeMenuOpen, setThemeMenuOpen] = useState(false);

  const headerRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      if (headerRef.current && !headerRef.current.contains(e.target as Node)) {
        setAccountOpen(false);
        setOpenDropdownId(null);
        setThemeMenuOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setAccountOpen(false);
        setOpenDropdownId(null);
        setThemeMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleKey);
    };
  }, []);

  const customPages = sitePages.filter((p) => !p.isSystemPage && p.isPublished);
  const navItems = (
    siteSettings.navItems && siteSettings.navItems.length > 0
      ? siteSettings.navItems
      : DEFAULT_NAV_ITEMS
  )
    .filter((item) => item.visible !== false)
    .slice()
    .sort((a, b) => a.order - b.order);

  const go = (next: Parameters<typeof navigate>[0]) => {
    setOpenDropdownId(null);
    setAccountOpen(false);
    setMobileOpen(false);
    navigate(next);
  };

  const handleNavClick = (item: NavItemConfig) => {
    setOpenDropdownId(null);
    setAccountOpen(false);
    setMobileOpen(false);
    resolveNavTarget(item.target, navigate);
  };

  const canSwitchTheme = isAdmin || siteSettings.themeConfig?.allowUserThemeSwitch !== false;
  const activeThemeChoice: ThemeMode = canSwitchTheme
    ? themePreference
    : siteSettings.themeConfig?.defaultTheme || 'system';
  const themeOptions: { mode: ThemeMode; label: string; icon: typeof Sun }[] = [
    { mode: 'system', label: t('nav.themeSystem'), icon: Monitor },
    { mode: 'light', label: t('nav.themeLight'), icon: Sun },
    { mode: 'dark', label: t('nav.themeDark'), icon: Moon },
  ];
  const handleSelectTheme = (mode: ThemeMode) => {
    setThemeMenuOpen(false);
    void setThemePreference(mode);
  };
  const ActiveThemeIcon =
    activeThemeChoice === 'system' ? Monitor : resolvedTheme === 'dark' ? Moon : Sun;

  return (
    <header
      ref={headerRef}
      className="sticky top-0 z-40 border-b border-[var(--theme-border)] bg-[var(--theme-nav-bg)]/95 backdrop-blur transition-colors duration-150"
    >
      <div className="max-w-[1280px] mx-auto px-3 sm:px-8 h-16 flex items-center justify-between gap-2 sm:gap-6">
        {/* Zone 1: Brand Logo & Wordmark */}
        <button
          type="button"
          onClick={() => go({ name: 'home' })}
          className="flex items-center gap-2 sm:gap-2.5 font-display text-base sm:text-xl font-bold tracking-tight text-[var(--theme-text-primary)] whitespace-nowrap min-w-0 shrink hover:opacity-85 transition-opacity"
        >
          <BrandLogo className="w-8 h-8 sm:w-10 sm:h-10 object-contain bg-transparent shrink-0" width={40} height={40} />
          <span className="truncate">{siteSettings.brandName || BRAND_NAME}</span>
        </button>

        {/* Zone 2: Dynamic Navigation Managed in Admin Dashboard */}
        <nav className="hidden lg:flex items-center gap-4 xl:gap-7 text-sm font-medium text-[var(--theme-text-secondary)]">
          {navItems.map((item) => {
            const active = isNavItemActive(item, route);
            const isSkillsDropdown =
              item.kind === 'skills_dropdown' || item.target.trim().toLowerCase() === 'skills';
            const isAboutDropdown = item.kind === 'about_dropdown' && customPages.length > 0;

            if (isSkillsDropdown) {
              const isOpen = openDropdownId === item.id;
              return (
                <div
                  key={item.id}
                  className="relative"
                  onMouseEnter={() => setOpenDropdownId(item.id)}
                  onMouseLeave={() => setOpenDropdownId(null)}
                >
                  <button
                    type="button"
                    onClick={() => setOpenDropdownId(isOpen ? null : item.id)}
                    className={`flex items-center gap-1 whitespace-nowrap shrink-0 py-1 border-b-2 transition-colors ${
                      active
                        ? 'border-[var(--theme-text-primary)] text-[var(--theme-text-primary)]'
                        : 'border-transparent hover:text-[var(--theme-text-primary)]'
                    }`}
                  >
                    <span>{resolveNavLabel(item)}</span>
                    <ChevronDown className="w-3.5 h-3.5 opacity-70" />
                  </button>
                  {isOpen && (
                    <div className="absolute left-0 top-full pt-2 w-64">
                      <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-xl shadow-lg p-2">
                        {MODULE_LINKS.map((mod) => (
                          <button
                            key={mod.id}
                            type="button"
                            onClick={() => go({ name: 'module', module: mod.id })}
                            className="w-full text-left px-3 py-2.5 rounded-lg hover:bg-[var(--theme-hover-bg)] transition-colors block"
                          >
                            <div className="text-sm font-semibold text-[var(--theme-text-primary)]">
                              {t(mod.labelKey)}
                            </div>
                            <div className="text-xs text-[var(--theme-text-secondary)]">
                              {t(mod.descKey)}
                            </div>
                          </button>
                        ))}
                        <button
                          type="button"
                          onClick={() => go({ name: 'level-test' })}
                          className="w-full text-left px-3 py-2.5 rounded-lg hover:bg-[var(--theme-hover-bg)] transition-colors block border-t border-[var(--theme-border)] mt-1"
                        >
                          <div className="text-sm font-semibold text-blue-600 dark:text-blue-400">
                            {t('nav.levelTest')}
                          </div>
                          <div className="text-xs text-[var(--theme-text-secondary)]">
                            {t('nav.levelTestDesc')}
                          </div>
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            }

            if (isAboutDropdown) {
              const isOpen = openDropdownId === item.id;
              return (
                <div
                  key={item.id}
                  className="relative"
                  onMouseEnter={() => setOpenDropdownId(item.id)}
                  onMouseLeave={() => setOpenDropdownId(null)}
                >
                  <button
                    type="button"
                    onClick={() => handleNavClick(item)}
                    className={`flex items-center gap-1 whitespace-nowrap shrink-0 py-1 border-b-2 transition-colors ${
                      active
                        ? 'border-[var(--theme-text-primary)] text-[var(--theme-text-primary)]'
                        : 'border-transparent hover:text-[var(--theme-text-primary)]'
                    }`}
                  >
                    <span>{resolveNavLabel(item)}</span>
                    <ChevronDown className="w-3.5 h-3.5 opacity-70" />
                  </button>
                  {isOpen && (
                    <div className="absolute left-0 top-full pt-2 w-52">
                      <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-xl shadow-lg p-2">
                        <button
                          type="button"
                          onClick={() => handleNavClick(item)}
                          className="w-full text-left px-3 py-2 rounded-lg text-sm font-medium text-[var(--theme-text-primary)] hover:bg-[var(--theme-hover-bg)]"
                        >
                          {resolveNavLabel(item)}
                        </button>
                        {customPages.map((pg) => (
                          <button
                            key={pg.id}
                            type="button"
                            onClick={() => go({ name: 'custom-page', slug: pg.slug })}
                            className="w-full text-left px-3 py-2 rounded-lg text-sm font-medium text-[var(--theme-text-primary)] hover:bg-[var(--theme-hover-bg)] truncate"
                          >
                            {pg.title}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              );
            }

            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleNavClick(item)}
                className={`whitespace-nowrap shrink-0 py-1 border-b-2 transition-colors ${
                  active
                    ? 'border-[var(--theme-text-primary)] text-[var(--theme-text-primary)]'
                    : 'border-transparent hover:text-[var(--theme-text-primary)]'
                }`}
              >
                {resolveNavLabel(item)}
              </button>
            );
          })}
          {isAdmin && (
            <button
              type="button"
              onClick={() => go({ name: 'admin' })}
              className={`inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 py-1 border-b-2 font-semibold transition-colors ${
                route.name === 'admin'
                  ? 'border-amber-600 text-amber-700 dark:text-amber-400'
                  : 'border-transparent text-amber-700 dark:text-amber-400 hover:text-amber-600 dark:hover:text-amber-300'
              }`}
            >
              <Shield className="w-3.5 h-3.5 shrink-0" />
              <span>{t('nav.adminDashboard')}</span>
            </button>
          )}
        </nav>

        {/* Zone 3: Theme/Settings + Exact Language Switcher (always visible) + Account + Mobile Menu */}
        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          {canSwitchTheme && (
            <div className="relative shrink-0">
              <button
                type="button"
                aria-label={t('nav.themePreference')}
                aria-expanded={themeMenuOpen}
                data-testid="header-theme-menu-button"
                onClick={() => {
                  setOpenDropdownId(null);
                  setAccountOpen(false);
                  setThemeMenuOpen((v) => !v);
                }}
                className="inline-flex items-center justify-center w-9 h-9 rounded-lg border border-[var(--theme-border)] text-[var(--theme-text-secondary)] hover:text-[var(--theme-text-primary)] hover:bg-[var(--theme-hover-bg)] transition-colors"
                title={t('nav.themePreference')}
              >
                <ActiveThemeIcon className="w-4 h-4" />
              </button>
              {themeMenuOpen && (
                <div
                  role="menu"
                  aria-label={t('nav.selectThemeMode')}
                  className="absolute right-0 top-full mt-2 w-40 bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-xl shadow-xl p-1.5 z-50 space-y-0.5"
                >
                  {themeOptions.map((opt) => {
                    const Icon = opt.icon;
                    const selected = activeThemeChoice === opt.mode;
                    return (
                      <button
                        key={opt.mode}
                        type="button"
                        role="menuitemradio"
                        aria-checked={selected}
                        data-testid={`header-theme-option-${opt.mode}`}
                        onClick={() => handleSelectTheme(opt.mode)}
                        className={`w-full text-left px-2.5 py-2 rounded-lg text-sm flex items-center gap-2 transition-colors ${
                          selected
                            ? 'bg-[var(--theme-hover-bg)] text-[var(--theme-text-primary)] font-semibold'
                            : 'text-[var(--theme-text-secondary)] hover:bg-[var(--theme-hover-bg)] hover:text-[var(--theme-text-primary)]'
                        }`}
                      >
                        <Icon className="w-4 h-4 shrink-0" />
                        <span>{opt.label}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* Compact Language Switcher immediately beside the Settings/Theme control on ALL viewports */}
          <LanguageSwitcher />

          {!firebaseUser ? (
            <div className="hidden sm:flex items-center gap-2">
              <button
                type="button"
                onClick={() => setAuthModalOpen(true)}
                style={{
                  backgroundColor: 'var(--theme-button-bg)',
                  color: 'var(--theme-button-text)',
                }}
                className="inline-flex items-center justify-center px-4 py-2 text-sm font-semibold rounded-lg hover:opacity-90 transition-opacity whitespace-nowrap shrink-0"
              >
                {t('nav.signIn')}
              </button>
            </div>
          ) : (
            <div className="relative hidden sm:block">
              <button
                type="button"
                onClick={() => {
                  setOpenDropdownId(null);
                  setAccountOpen((v) => !v);
                }}
                style={{
                  backgroundColor: 'var(--theme-button-bg)',
                  color: 'var(--theme-button-text)',
                }}
                className="inline-flex items-center gap-2 px-3.5 py-2 text-sm font-semibold rounded-lg hover:opacity-90 transition-opacity whitespace-nowrap shrink-0"
              >
                <span className="max-w-[130px] truncate">
                  {isAdmin ? t('nav.adminConsole') : isTeacher ? t('nav.reviewerPortal') : t('nav.myLearning')}
                </span>
                <ChevronDown className="w-3.5 h-3.5 opacity-80" />
              </button>
              {accountOpen && (
                <div className="absolute right-0 top-full mt-2 w-64 bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-xl shadow-xl p-2 z-50">
                  <div className="px-3 py-2 border-b border-[var(--theme-border)] mb-1">
                    <div className="text-sm font-semibold text-[var(--theme-text-primary)] truncate">
                      {userProfile?.displayName || firebaseUser.displayName || t('common.learner')}
                    </div>
                    <div className="text-xs text-[var(--theme-text-secondary)] truncate">
                      {firebaseUser.email}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => go({ name: 'portal', tab: 'progress' })}
                    className="w-full text-left px-3 py-2 rounded-lg text-sm text-[var(--theme-text-primary)] hover:bg-[var(--theme-hover-bg)] flex items-center gap-2.5"
                  >
                    <LineChart className="w-4 h-4 text-[var(--theme-text-secondary)] shrink-0" />
                    <span>{t('nav.learningProgress')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => go({ name: 'portal', tab: 'saved' })}
                    className="w-full text-left px-3 py-2 rounded-lg text-sm text-[var(--theme-text-primary)] hover:bg-[var(--theme-hover-bg)] flex items-center gap-2.5"
                  >
                    <Bookmark className="w-4 h-4 text-[var(--theme-text-secondary)] shrink-0" />
                    <span>{t('nav.mySavedLessons')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => go({ name: 'portal', tab: 'notifications' })}
                    className="w-full text-left px-3 py-2 rounded-lg text-sm text-[var(--theme-text-primary)] hover:bg-[var(--theme-hover-bg)] flex items-center justify-between gap-2"
                  >
                    <span className="inline-flex items-center gap-2.5">
                      <Bell className="w-4 h-4 text-[var(--theme-text-secondary)] shrink-0" />
                      <span>{t('nav.notifications')}</span>
                    </span>
                    {unreadNotificationsCount > 0 && (
                      <span className="text-xs font-mono-tabular font-bold text-[var(--theme-accent)]">
                        {unreadNotificationsCount}
                      </span>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => go({ name: 'portal', tab: 'profile' })}
                    className="w-full text-left px-3 py-2 rounded-lg text-sm text-[var(--theme-text-primary)] hover:bg-[var(--theme-hover-bg)] flex items-center gap-2.5"
                  >
                    <User className="w-4 h-4 text-[var(--theme-text-secondary)] shrink-0" />
                    <span>{t('nav.studentProfile')}</span>
                  </button>
                  {(isAdmin || isTeacher) && (
                    <button
                      type="button"
                      onClick={() => go({ name: 'admin' })}
                      className="w-full text-left px-3 py-2 rounded-lg text-sm font-medium text-[var(--theme-text-primary)] hover:bg-[var(--theme-hover-bg)] mt-1 border-t border-[var(--theme-border)]"
                    >
                      {t('nav.adminDashboard')}
                    </button>
                  )}
                  {isAdmin && (
                    <button
                      type="button"
                      onClick={() => go({ name: 'editor', pageId: 'home' })}
                      className="w-full text-left px-3 py-2 rounded-lg text-sm font-semibold text-amber-700 dark:text-amber-400 hover:bg-amber-50 dark:hover:bg-amber-950/40"
                    >
                      {t('nav.editWebsite')}
                    </button>
                  )}

                  {canSwitchTheme && (
                    <div
                      className="mt-1 pt-2 px-2 pb-1 border-t border-[var(--theme-border)]"
                      data-testid="dropdown-theme-selector"
                    >
                      <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--theme-text-secondary)] px-1 mb-1.5">
                        {t('nav.appearance')}
                      </div>
                      <div className="grid grid-cols-3 gap-1 p-0.5 rounded-lg bg-[var(--theme-hover-bg)] border border-[var(--theme-border)]">
                        {themeOptions.map((opt) => {
                          const Icon = opt.icon;
                          const selected = activeThemeChoice === opt.mode;
                          return (
                            <button
                              key={opt.mode}
                              type="button"
                              aria-pressed={selected}
                              data-testid={`dropdown-theme-option-${opt.mode}`}
                              onClick={() => handleSelectTheme(opt.mode)}
                              className={`flex items-center justify-center gap-1 px-1.5 py-1.5 rounded-md text-xs font-medium transition-colors ${
                                selected
                                  ? 'bg-[var(--theme-card-bg)] text-[var(--theme-text-primary)] shadow-sm'
                                  : 'text-[var(--theme-text-secondary)] hover:text-[var(--theme-text-primary)]'
                              }`}
                            >
                              <Icon className="w-3.5 h-3.5 shrink-0" />
                              <span>{opt.label}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      setAccountOpen(false);
                      signOut();
                    }}
                    className="w-full text-left px-3 py-2 rounded-lg text-sm text-rose-700 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 mt-1 border-t border-[var(--theme-border)]"
                  >
                    {t('nav.signOut')}
                  </button>
                </div>
              )}
            </div>
          )}

          <button
            type="button"
            aria-label={mobileOpen ? t('nav.closeMenu') : t('nav.openMenu')}
            aria-expanded={mobileOpen}
            onClick={() => {
              setMobileOpen((v) => !v);
            }}
            className="lg:hidden min-w-[40px] min-h-[40px] flex items-center justify-center rounded-lg text-[var(--theme-text-primary)] hover:bg-[var(--theme-hover-bg)]"
          >
            {mobileOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
          </button>
        </div>
      </div>

      {/* Owner Studio Strip ONLY shown when verified single Admin is signed in */}
      {isAdmin && route.name !== 'admin' && (
        <div className="bg-[#0F2342] dark:bg-[#091020] text-white border-t border-slate-800 px-4 sm:px-8 py-2">
          <div className="max-w-[1280px] mx-auto flex flex-wrap items-center justify-between gap-2 sm:gap-3 text-xs">
            <span className="hidden sm:inline text-slate-300">
              {t('nav.ownerModeFull')}
            </span>
            <span className="sm:hidden text-slate-300 font-medium">
              {t('nav.ownerModeShort')}
            </span>
            <div className="flex items-center gap-2 sm:gap-2.5">
              <button
                type="button"
                onClick={() => go({ name: 'admin' })}
                className="px-3 py-1.5 rounded-md bg-white/10 hover:bg-white/20 font-semibold whitespace-nowrap inline-flex items-center gap-1.5"
              >
                <Shield className="w-3.5 h-3.5 shrink-0" />
                <span>{t('nav.adminDashboard')}</span>
              </button>
              <button
                type="button"
                onClick={() => go({ name: 'editor', pageId: 'home' })}
                className="px-3.5 py-1.5 rounded-md bg-amber-600 hover:bg-amber-500 font-bold whitespace-nowrap"
              >
                {t('nav.editWebsite')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Mobile Navigation Drawer */}
      {mobileOpen && (
        <div className="lg:hidden border-t border-[var(--theme-border)] bg-[var(--theme-nav-bg)] px-4 py-4 space-y-4 max-h-[calc(100vh-4rem)] overflow-y-auto">
          <div className="grid grid-cols-2 gap-2">
            {navItems.map((item) => {
              const isSkills =
                item.kind === 'skills_dropdown' || item.target.trim().toLowerCase() === 'skills';
              if (isSkills) {
                return MODULE_LINKS.map((mod) => (
                  <button
                    key={`${item.id}_${mod.id}`}
                    type="button"
                    onClick={() => go({ name: 'module', module: mod.id })}
                    className="text-left px-3 py-2.5 min-h-[44px] rounded-lg text-sm font-medium text-[var(--theme-text-primary)] hover:bg-[var(--theme-hover-bg)]"
                  >
                    {t(mod.labelKey)}
                  </button>
                ));
              }
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleNavClick(item)}
                  className="text-left px-3 py-2.5 min-h-[44px] rounded-lg text-sm font-medium text-[var(--theme-text-primary)] hover:bg-[var(--theme-hover-bg)] truncate"
                >
                  {resolveNavLabel(item)}
                </button>
              );
            })}
            <button
              type="button"
              onClick={() => go({ name: 'level-test' })}
              className="text-left px-3 py-2.5 min-h-[44px] rounded-lg text-sm font-medium text-blue-600 dark:text-blue-400 hover:bg-[var(--theme-hover-bg)]"
            >
              {t('nav.levelTest')}
            </button>
            {customPages.map((pg) => (
              <button
                key={pg.id}
                type="button"
                onClick={() => go({ name: 'custom-page', slug: pg.slug })}
                className="text-left px-3 py-2.5 min-h-[44px] rounded-lg text-sm font-medium text-[var(--theme-text-primary)] hover:bg-[var(--theme-hover-bg)] truncate"
              >
                {pg.title}
              </button>
            ))}
          </div>

          <div className="pt-3 border-t border-[var(--theme-border)] flex flex-wrap gap-2">
            {!firebaseUser ? (
              <div className="w-full space-y-2">
                {canSwitchTheme && (
                  <div className="space-y-1.5" data-testid="mobile-guest-theme-selector">
                    <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--theme-text-secondary)] px-1">
                      {t('nav.appearance')}
                    </div>
                    <div className="grid grid-cols-3 gap-1 p-1 rounded-lg bg-[var(--theme-hover-bg)] border border-[var(--theme-border)]">
                      {themeOptions.map((opt) => {
                        const Icon = opt.icon;
                        const selected = activeThemeChoice === opt.mode;
                        return (
                          <button
                            key={opt.mode}
                            type="button"
                            aria-pressed={selected}
                            onClick={() => handleSelectTheme(opt.mode)}
                            className={`min-h-[38px] flex items-center justify-center gap-1.5 rounded-md text-xs font-medium transition-colors ${
                              selected
                                ? 'bg-[var(--theme-card-bg)] text-[var(--theme-text-primary)] shadow-sm'
                                : 'text-[var(--theme-text-secondary)] hover:text-[var(--theme-text-primary)]'
                            }`}
                          >
                            <Icon className="w-3.5 h-3.5 shrink-0" />
                            <span>{opt.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setMobileOpen(false);
                    setAuthModalOpen(true);
                  }}
                  style={{
                    backgroundColor: 'var(--theme-button-bg)',
                    color: 'var(--theme-button-text)',
                  }}
                  className="w-full min-h-[44px] py-2.5 px-4 text-sm font-semibold rounded-lg"
                >
                  {t('nav.signInRegister')}
                </button>
              </div>
            ) : (
              <div className="w-full space-y-2">
                <div className="px-3 py-2 rounded-lg bg-[var(--theme-hover-bg)] border border-[var(--theme-border)]">
                  <div className="text-sm font-semibold text-[var(--theme-text-primary)] truncate">
                    {userProfile?.displayName || firebaseUser.displayName || t('common.learner')}
                  </div>
                  <div className="text-xs text-[var(--theme-text-secondary)] truncate">
                    {firebaseUser.email}
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => go({ name: 'portal', tab: 'progress' })}
                    className="min-h-[44px] py-2.5 px-3 bg-[var(--theme-hover-bg)] text-[var(--theme-text-primary)] text-xs font-semibold rounded-lg inline-flex items-center justify-center gap-1.5 border border-[var(--theme-border)]"
                  >
                    <LineChart className="w-3.5 h-3.5 shrink-0" />
                    <span>{t('nav.progress')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => go({ name: 'portal', tab: 'saved' })}
                    className="min-h-[44px] py-2.5 px-3 bg-[var(--theme-hover-bg)] text-[var(--theme-text-primary)] text-xs font-semibold rounded-lg inline-flex items-center justify-center gap-1.5 border border-[var(--theme-border)]"
                  >
                    <Bookmark className="w-3.5 h-3.5 shrink-0" />
                    <span>{t('nav.savedLessons')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => go({ name: 'portal', tab: 'notifications' })}
                    className="min-h-[44px] py-2.5 px-3 bg-[var(--theme-hover-bg)] text-[var(--theme-text-primary)] text-xs font-semibold rounded-lg inline-flex items-center justify-center gap-1.5 border border-[var(--theme-border)]"
                  >
                    <Bell className="w-3.5 h-3.5 shrink-0" />
                    <span>
                      {t('nav.notifications')}{unreadNotificationsCount > 0 ? ` (${unreadNotificationsCount})` : ''}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => go({ name: 'portal', tab: 'profile' })}
                    className="min-h-[44px] py-2.5 px-3 bg-[var(--theme-hover-bg)] text-[var(--theme-text-primary)] text-xs font-semibold rounded-lg inline-flex items-center justify-center gap-1.5 border border-[var(--theme-border)]"
                  >
                    <User className="w-3.5 h-3.5 shrink-0" />
                    <span>{t('nav.profile')}</span>
                  </button>
                </div>
                {(isAdmin || isTeacher) && (
                  <button
                    type="button"
                    onClick={() => go({ name: 'admin' })}
                    style={{
                      backgroundColor: 'var(--theme-button-bg)',
                      color: 'var(--theme-button-text)',
                    }}
                    className="w-full min-h-[44px] py-2.5 px-3 text-sm font-semibold rounded-lg inline-flex items-center justify-center gap-2"
                  >
                    <Shield className="w-4 h-4 shrink-0" />
                    <span>{t('nav.adminDashboard')}</span>
                  </button>
                )}
                {isAdmin && (
                  <button
                    type="button"
                    onClick={() => go({ name: 'editor', pageId: 'home' })}
                    className="w-full min-h-[44px] py-2.5 px-3 bg-amber-600 text-white text-sm font-semibold rounded-lg"
                  >
                    {t('nav.editWebsite')}
                  </button>
                )}

                {canSwitchTheme && (
                  <div className="space-y-1.5 pt-1" data-testid="mobile-theme-selector">
                    <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--theme-text-secondary)] px-1">
                      {t('nav.appearance')}
                    </div>
                    <div className="grid grid-cols-3 gap-1 p-1 rounded-lg bg-[var(--theme-hover-bg)] border border-[var(--theme-border)]">
                      {themeOptions.map((opt) => {
                        const Icon = opt.icon;
                        const selected = activeThemeChoice === opt.mode;
                        return (
                          <button
                            key={opt.mode}
                            type="button"
                            aria-pressed={selected}
                            onClick={() => handleSelectTheme(opt.mode)}
                            className={`min-h-[38px] flex items-center justify-center gap-1.5 rounded-md text-xs font-medium transition-colors ${
                              selected
                                ? 'bg-[var(--theme-card-bg)] text-[var(--theme-text-primary)] shadow-sm'
                                : 'text-[var(--theme-text-secondary)] hover:text-[var(--theme-text-primary)]'
                            }`}
                          >
                            <Icon className="w-3.5 h-3.5 shrink-0" />
                            <span>{opt.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => {
                    setMobileOpen(false);
                    signOut();
                  }}
                  className="w-full min-h-[44px] py-2.5 px-3 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-400 text-sm font-semibold rounded-lg"
                >
                  {t('nav.signOut')}
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </header>
  );
}
