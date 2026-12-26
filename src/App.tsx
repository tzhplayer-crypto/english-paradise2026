import { useEffect } from 'react';
import { ErrorBoundary } from './components/ErrorBoundary';
import { LanguageProvider, useLanguage } from './context/LanguageContext';
import { AppProvider, useApp } from './context/AppContext';
import { resolveApiUrl } from './utils/apiClient';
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

import { fetchPushPublicConfig, syncSubscriptionWithBackend } from './utils/webPushClient';
import { SplashScreen } from './components/SplashScreen';

function AppShell() {
  const {
    route,
    sitePages,
    isAdmin,
    firebaseUser,
    navigate,
    startupProgress,
    retryStartup,
    continueOfflineStartup,
  } = useApp();
  const { language } = useLanguage();

  useEffect(() => {
    if (!firebaseUser) return;
    let cancelled = false;
    void firebaseUser
      .getIdToken()
      .then((token) => {
        if (cancelled || !token) return null;
        return fetch(resolveApiUrl('/api/push/language'), {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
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

      if (data.type === 'PUSH_SUBSCRIPTION_CHANGE' && firebaseUser) {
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
        const pg = sitePages.find((p) => p.slug === route.slug);
        if (!pg) return <HomePage />;
        return (
          <main>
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
        <Navbar />
        <div className="flex-1 min-w-0">{renderPage()}</div>
        <Footer />
        <AuthModal />
        <PaymentSubmissionModal />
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
