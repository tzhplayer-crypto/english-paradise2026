import { useEffect } from 'react';
import { ErrorBoundary } from './components/ErrorBoundary';
import { LanguageProvider, useLanguage } from './context/LanguageContext';
import { AppProvider, useApp } from './context/AppContext';
import { isBurmeseCmsDoc } from './i18n/burmeseCms';
import { normalizeCustomPageSlug } from './utils/pageRegistry';
import { apiFetch, getDeviceSessionHeaders, resolveApiUrl } from './utils/apiClient';
import { Navbar, resolveNavTarget } from './components/Navbar';
import { Footer } from './components/Footer';
import { AuthModal } from './components/AuthModal';
import { PaymentSubmissionModal } from './components/PaymentSubmissionModal';
import { VisualPageRenderer } from './components/VisualPageRenderer';
import { HomePage } from './pages/HomePage';
import { ModulePage } from './pages/ModulePage';
import { LevelTestPage } from './pages/LevelTestPage';
import { MembershipPage } from './pages/MembershipPage';
import { AboutPage, ContactPage } from './pages/AboutContactPages';
import { StudentPortalPage } from './pages/StudentPortalPage';
import { AdminDashboardPage } from './pages/AdminDashboardPage';
import { VisualWebsiteEditor } from './editor/VisualWebsiteEditor';

import {
  canSilentlySyncPushForUser,
  fetchPushPublicConfig,
  syncSubscriptionWithBackend,
} from './utils/webPushClient';
import { PushPromptModal } from './components/PushPromptModal';
import { DeviceLimitModal } from './components/DeviceLimitModal';
import { SplashScreen } from './components/SplashScreen';

function AppShell() {
  const {
    route,
    sitePages,
    isAdmin,
    firebaseUser,
    deviceSessionVerified,
    authStatusError,
    retryAuthStatusSync,
    signOut,
    navigate,
    startupProgress,
    retryStartup,
    continueOfflineStartup,
    deviceRevokedNotice,
    clearDeviceRevokedNotice,
  } = useApp();
  const { language } = useLanguage();

  useEffect(() => {
    if (!firebaseUser) return;
    let cancelled = false;
    void firebaseUser
      .getIdToken()
      .then((token) => {
        if (cancelled || !token) return null;
        return apiFetch(resolveApiUrl('/api/push/language'), {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
            ...getDeviceSessionHeaders(firebaseUser.uid),
          },
          body: JSON.stringify({ language }),
        });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [firebaseUser, language]);

  useEffect(() => {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
    const handleSwMessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; url?: string } | undefined;
      if (!data || !data.type) return;

      if (data.type === 'PUSH_NOTIFICATION_CLICK' && typeof data.url === 'string') {
        const target = data.url.trim();
        if (!target.startsWith('/') || target.startsWith('//') || target.includes('\\')) {
          navigate({ name: 'home' });
          return;
        }
        resolveNavTarget(target, navigate);
        return;
      }

      if (
        data.type === 'PUSH_SUBSCRIPTION_CHANGE' &&
        firebaseUser &&
        canSilentlySyncPushForUser(firebaseUser.uid)
      ) {
        void fetchPushPublicConfig()
          .then((cfg) => {
            if (cfg.configured && cfg.vapidPublicKey) {
              return syncSubscriptionWithBackend(cfg.vapidPublicKey);
            }
            return null;
          })
          .catch(() => {});
        return;
      }

      if (data.type === 'PUSH_NOTIFICATION_RECEIVED') {
        window.dispatchEvent(new CustomEvent('ep-push-received', { detail: data }));
      }
    };
    navigator.serviceWorker.addEventListener('message', handleSwMessage);
    return () => navigator.serviceWorker.removeEventListener('message', handleSwMessage);
  }, [firebaseUser, navigate]);

  if (route.name === 'editor') {
    if (!isAdmin) {
      return (
        <>
          <Navbar />
          <AdminDashboardPage />
          <Footer />
          <AuthModal />
          <PaymentSubmissionModal />
        </>
      );
    }
    return <VisualWebsiteEditor initialPageId={route.pageId} />;
  }

  const renderPage = () => {
    switch (route.name) {
      case 'home':
      case 'courses':
        return <HomePage />;
      case 'module':
        return <ModulePage module={route.module} initialLessonId={route.lessonId} />;
      case 'level-test':
        return <LevelTestPage />;
      case 'membership':
        return <MembershipPage />;
      case 'about':
        return <AboutPage />;
      case 'contact':
        return <ContactPage />;
      case 'portal':
        return <StudentPortalPage initialTab={route.tab} />;
      case 'admin':
        return <AdminDashboardPage initialTab={route.tab} />;
      case 'custom-page': {
        const targetSlug = normalizeCustomPageSlug(route.slug);
        const pg = sitePages.find(
          (p) => !isBurmeseCmsDoc(p) && normalizeCustomPageSlug(p.slug) === targetSlug
        );
        const canView = pg && (pg.isPublished !== false || isAdmin);
        if (!canView) {
          return (
            <main className="max-w-[720px] mx-auto px-4 sm:px-6 py-20 text-center space-y-4">
              <h1 className="font-display text-2xl sm:text-3xl font-bold text-[var(--theme-text-primary)]">
                Page not found
              </h1>
              <p className="text-sm text-[var(--theme-text-secondary)]">
                This page may have been unpublished, renamed, or removed.
              </p>
              <button
                type="button"
                onClick={() => navigate({ name: 'home' })}
                className="px-5 py-2.5 rounded-lg bg-[var(--theme-button-bg)] text-[var(--theme-button-text)] text-sm font-semibold hover:opacity-90 transition-opacity"
              >
                Back to Home
              </button>
            </main>
          );
        }
        return (
          <main>
            {isAdmin && pg.isPublished === false && (
              <div className="bg-amber-50 dark:bg-amber-950/60 border-b border-amber-200 dark:border-amber-800 px-4 py-2 text-center text-xs font-medium text-amber-800 dark:text-amber-200">
                Draft preview — this page is currently unpublished and hidden from visitors.
              </div>
            )}
            <VisualPageRenderer page={pg} />
          </main>
        );
      }
    }
  };

  const splashOverlay = (
    <SplashScreen
      state={startupProgress}
      onRetry={retryStartup}
      onContinueOffline={continueOfflineStartup}
    />
  );

  return (
    <>
      <div className="min-h-screen flex flex-col bg-[var(--theme-page-bg)] text-[var(--theme-text-primary)] overflow-x-clip transition-colors duration-150">
        {deviceRevokedNotice && (
          <div className="bg-amber-600 text-white px-4 py-2.5 text-xs font-medium flex items-center justify-center gap-3">
            <span>{deviceRevokedNotice}</span>
            <button
              type="button"
              onClick={clearDeviceRevokedNotice}
              className="underline font-semibold hover:opacity-85 shrink-0"
            >
              Dismiss
            </button>
          </div>
        )}
        {firebaseUser && !deviceSessionVerified && authStatusError && (
          <div
            role="alert"
            className="bg-amber-50 dark:bg-amber-950/70 border-b border-amber-200 dark:border-amber-800 text-amber-900 dark:text-amber-100 px-4 py-2.5 text-xs font-medium flex flex-wrap items-center justify-center gap-3"
          >
            <span>
              {authStatusError.message}
              {authStatusError.code ? ` (${authStatusError.code})` : ''}
            </span>
            <button
              type="button"
              onClick={() => void retryAuthStatusSync()}
              className="px-2.5 py-1 rounded-md bg-amber-700 text-white font-semibold hover:bg-amber-800 transition-colors shrink-0"
            >
              Retry
            </button>
            <button
              type="button"
              onClick={() => void signOut()}
              className="underline font-semibold hover:opacity-80 shrink-0"
            >
              Sign out
            </button>
          </div>
        )}
        <Navbar />
        <div className="flex-1 min-w-0">{renderPage()}</div>
        <Footer />
        <AuthModal />
        <PaymentSubmissionModal />
        <PushPromptModal />
        <DeviceLimitModal />
      </div>
      {splashOverlay}
    </>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <LanguageProvider>
        <AppProvider>
          <AppShell />
        </AppProvider>
      </LanguageProvider>
    </ErrorBoundary>
  );
}
