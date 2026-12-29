import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Bell,
  BookOpen,
  CheckCircle2,
  CreditCard,
  Loader2,
  MessageSquareText,
  Share,
  X,
} from 'lucide-react';
import { auth } from '../firebase';
import { useApp } from '../context/AppContext';
import { useLanguage } from '../context/LanguageContext';
import {
  canSilentlySyncPushForUser,
  computeEndpointHashId,
  detectPushEnvironment,
  fetchPushPublicConfig,
  fetchUserPushPreferences,
  getActiveBrowserSubscription,
  subscribeCurrentDevice,
  syncSubscriptionWithBackend,
} from '../utils/webPushClient';

type PromptView = 'prompt' | 'ios_install' | 'unsupported' | 'success' | 'denied' | 'error';

export const PUSH_PROMPT_DISMISS_PREFIX = 'ep_push_prompt_dismissed_v1:';

export function isPushPromptDismissed(uid: string): boolean {
  try {
    return window.localStorage.getItem(`${PUSH_PROMPT_DISMISS_PREFIX}${uid}`) === '1';
  } catch {
    return false;
  }
}

export function markPushPromptDismissed(uid: string): void {
  try {
    window.localStorage.setItem(`${PUSH_PROMPT_DISMISS_PREFIX}${uid}`, '1');
  } catch {
    // Non-fatal in private browsing contexts
  }
}

export function PushPromptModal() {
  const {
    firebaseUser,
    authReady,
    authModalOpen,
    startupProgress,
    deviceLimitState,
    newlyRegisteredUid,
    clearNewlyRegisteredUid,
    navigate,
  } = useApp();
  const { t } = useLanguage();

  const [open, setOpen] = useState(false);
  const [view, setView] = useState<PromptView>('prompt');
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [vapidPublicKey, setVapidPublicKey] = useState('');

  const checkedUidRef = useRef<string | null>(null);
  const autoCloseTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (autoCloseTimerRef.current !== null) {
        window.clearTimeout(autoCloseTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!authReady || !firebaseUser) {
      checkedUidRef.current = null;
      setOpen(false);
      setView('prompt');
      setErrorMsg('');
      return;
    }

    // Wait until splash screen, auth modal, and device-limit gate are out of the way
    if (authModalOpen || !startupProgress.isReady || deviceLimitState?.exceeded) {
      return;
    }

    const uid = firebaseUser.uid;
    const isNewAccount = newlyRegisteredUid === uid;
    if (checkedUidRef.current === uid) return;
    if (isPushPromptDismissed(uid)) {
      checkedUidRef.current = uid;
      if (isNewAccount) clearNewlyRegisteredUid();
      return;
    }

    let cancelled = false;
    const delayMs = isNewAccount ? 250 : 650;
    const timer = window.setTimeout(() => {
      void (async () => {
        const env = detectPushEnvironment();

        // Skip automatically on preview hosts or browsers where notifications are already denied
        if (env.isPreviewHost || env.permission === 'denied') {
          checkedUidRef.current = uid;
          if (env.permission === 'denied') {
            markPushPromptDismissed(uid);
          }
          if (isNewAccount) clearNewlyRegisteredUid();
          return;
        }

        // Respect iOS/iPadOS Home Screen PWA requirement without bypassing Safari rules
        if (env.requiresHomeScreenInstall) {
          const cfg = await fetchPushPublicConfig().catch(() => null);
          if (cancelled) return;
          if (!cfg?.configured || !cfg.vapidPublicKey) {
            checkedUidRef.current = uid;
            if (isNewAccount) clearNewlyRegisteredUid();
            return;
          }
          setVapidPublicKey(cfg.vapidPublicKey);
          checkedUidRef.current = uid;
          setView('ios_install');
          setOpen(true);
          return;
        }

        // For newly registered accounts on unsupported browsers, show a friendly one-time explanation
        if (!env.supportsPushApi) {
          checkedUidRef.current = uid;
          if (isNewAccount) {
            setView('unsupported');
            setOpen(true);
          }
          return;
        }

        const cfg = await fetchPushPublicConfig().catch(() => null);
        if (cancelled) return;
        if (!cfg?.configured || !cfg.vapidPublicKey) {
          checkedUidRef.current = uid;
          if (isNewAccount) clearNewlyRegisteredUid();
          return;
        }

        setVapidPublicKey(cfg.vapidPublicKey);

        const [localSub, prefRes] = await Promise.all([
          getActiveBrowserSubscription().catch(() => null),
          fetchUserPushPreferences().catch(() => null),
        ]);
        if (cancelled) return;

        const localId = localSub
          ? await computeEndpointHashId(localSub.endpoint).catch(() => null)
          : null;
        if (cancelled) return;

        const devices = prefRes?.devices || [];
        const syncedOnBackend = Boolean(
          localId && devices.some((d) => d.id === localId && d.enabled)
        );

        // Already granted: silently repair/sync ONLY if this browser subscription belongs to this user
        if (env.permission === 'granted') {
          checkedUidRef.current = uid;
          if ((!localSub || !syncedOnBackend) && canSilentlySyncPushForUser(uid)) {
            await syncSubscriptionWithBackend(cfg.vapidPublicKey).catch(() => null);
          }
          if (isNewAccount) clearNewlyRegisteredUid();
          return;
        }

        // If already subscribed on this device & backend, skip prompting
        if (localSub && syncedOnBackend) {
          checkedUidRef.current = uid;
          if (isNewAccount) clearNewlyRegisteredUid();
          return;
        }

        checkedUidRef.current = uid;
        setView('prompt');
        setErrorMsg('');
        setOpen(true);
      })();
    }, delayMs);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    authModalOpen,
    authReady,
    clearNewlyRegisteredUid,
    deviceLimitState?.exceeded,
    firebaseUser,
    newlyRegisteredUid,
    startupProgress.isReady,
  ]);

  const handleDismiss = () => {
    if (autoCloseTimerRef.current !== null) {
      window.clearTimeout(autoCloseTimerRef.current);
      autoCloseTimerRef.current = null;
    }
    if (firebaseUser) {
      markPushPromptDismissed(firebaseUser.uid);
      if (newlyRegisteredUid === firebaseUser.uid) {
        clearNewlyRegisteredUid();
      }
    }
    setOpen(false);
  };

  const handleAllowNotifications = async () => {
    if (busy || !vapidPublicKey) return;
    const targetUid = firebaseUser?.uid || '';
    setBusy(true);
    setErrorMsg('');
    try {
      const subResult = await subscribeCurrentDevice(vapidPublicKey);
      if (auth.currentUser?.uid !== targetUid) return;

      // Confirm the backend saved this subscription for the authenticated user
      const prefs = await fetchUserPushPreferences().catch(() => null);
      if (auth.currentUser?.uid !== targetUid) return;
      if (prefs && Array.isArray(prefs.devices)) {
        const verified = prefs.devices.some(
          (d) => d.id === subResult.subscriptionId && d.enabled
        );
        if (!verified) {
          setErrorMsg(t('pushPrompt.verifyFailed'));
          setView('error');
          return;
        }
      }

      setView('success');
      if (targetUid) {
        markPushPromptDismissed(targetUid);
        if (newlyRegisteredUid === targetUid) {
          clearNewlyRegisteredUid();
        }
      }
      autoCloseTimerRef.current = window.setTimeout(() => {
        setOpen(false);
      }, 2400);
    } catch (err) {
      if (auth.currentUser?.uid !== targetUid) return;
      const latestPermission =
        typeof Notification !== 'undefined' ? Notification.permission : 'default';
      if (latestPermission === 'denied') {
        setView('denied');
        if (targetUid) {
          markPushPromptDismissed(targetUid);
          if (newlyRegisteredUid === targetUid) {
            clearNewlyRegisteredUid();
          }
        }
      } else {
        setErrorMsg(
          err instanceof Error && err.message.trim()
            ? err.message
            : t('pushPrompt.genericError')
        );
        setView('error');
      }
    } finally {
      setBusy(false);
    }
  };

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="push-prompt-title"
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-4 bg-black/45 backdrop-blur-[2px]"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) {
          handleDismiss();
        }
      }}
    >
      <div className="relative w-full max-w-[420px] rounded-2xl border border-[var(--theme-border)] bg-[var(--theme-card-bg)] text-[var(--theme-text-primary)] shadow-2xl p-5 sm:p-6 space-y-4">
        <button
          type="button"
          onClick={handleDismiss}
          disabled={busy}
          aria-label={t('pushPrompt.closeAria')}
          className="absolute top-3.5 right-3.5 p-1.5 rounded-lg text-[var(--theme-text-secondary)] hover:bg-[var(--theme-hover-bg)] hover:text-[var(--theme-text-primary)] disabled:opacity-50"
        >
          <X className="w-4 h-4" />
        </button>

        {view === 'prompt' && (
          <>
            <div className="w-11 h-11 rounded-xl bg-[var(--theme-accent)]/12 text-[var(--theme-accent)] flex items-center justify-center">
              <Bell className="w-5 h-5" />
            </div>
            <div className="space-y-1.5 pr-6">
              <h2
                id="push-prompt-title"
                className="font-display text-lg font-semibold text-[var(--theme-text-primary)]"
              >
                {t('pushPrompt.title')}
              </h2>
              <p className="text-sm leading-relaxed text-[var(--theme-text-secondary)]">
                {t('pushPrompt.description')}
              </p>
            </div>
            <ul className="space-y-2 rounded-xl border border-[var(--theme-border)] bg-[var(--theme-hover-bg)]/60 p-3.5 text-xs text-[var(--theme-text-secondary)]">
              <li className="flex items-center gap-2.5">
                <BookOpen className="w-4 h-4 shrink-0 text-[var(--theme-accent)]" />
                <span>{t('pushPrompt.benefitLessons')}</span>
              </li>
              <li className="flex items-center gap-2.5">
                <MessageSquareText className="w-4 h-4 shrink-0 text-[var(--theme-accent)]" />
                <span>{t('pushPrompt.benefitFeedback')}</span>
              </li>
              <li className="flex items-center gap-2.5">
                <CreditCard className="w-4 h-4 shrink-0 text-[var(--theme-accent)]" />
                <span>{t('pushPrompt.benefitMembership')}</span>
              </li>
            </ul>
            <div className="flex flex-col sm:flex-row gap-2.5 pt-1">
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleAllowNotifications()}
                className="flex-1 min-h-[44px] px-4 py-2.5 rounded-xl bg-[var(--theme-button-bg)] text-[var(--theme-button-text)] text-sm font-semibold hover:opacity-90 disabled:opacity-60 inline-flex items-center justify-center gap-2"
              >
                {busy && <Loader2 className="w-4 h-4 animate-spin shrink-0" />}
                <span>{busy ? t('pushPrompt.allowingBtn') : t('pushPrompt.allowBtn')}</span>
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={handleDismiss}
                className="sm:w-auto min-h-[44px] px-4 py-2.5 rounded-xl border border-[var(--theme-border)] text-sm font-semibold text-[var(--theme-text-primary)] hover:bg-[var(--theme-hover-bg)] disabled:opacity-60"
              >
                {t('pushPrompt.maybeLaterBtn')}
              </button>
            </div>
          </>
        )}

        {view === 'ios_install' && (
          <>
            <div className="w-11 h-11 rounded-xl bg-[var(--theme-accent)]/12 text-[var(--theme-accent)] flex items-center justify-center">
              <Share className="w-5 h-5" />
            </div>
            <div className="space-y-1.5 pr-6">
              <h2
                id="push-prompt-title"
                className="font-display text-lg font-semibold text-[var(--theme-text-primary)]"
              >
                {t('pushPrompt.iosTitle')}
              </h2>
              <p className="text-sm leading-relaxed text-[var(--theme-text-secondary)]">
                {t('pushPrompt.iosBody')}
              </p>
            </div>
            <div className="pt-1">
              <button
                type="button"
                onClick={handleDismiss}
                className="w-full min-h-[44px] px-4 py-2.5 rounded-xl bg-[var(--theme-button-bg)] text-[var(--theme-button-text)] text-sm font-semibold hover:opacity-90"
              >
                {t('pushPrompt.gotItBtn')}
              </button>
            </div>
          </>
        )}

        {view === 'unsupported' && (
          <>
            <div className="w-11 h-11 rounded-xl bg-amber-500/15 text-amber-700 dark:text-amber-300 flex items-center justify-center">
              <AlertCircle className="w-5 h-5" />
            </div>
            <div className="space-y-1.5 pr-6">
              <h2
                id="push-prompt-title"
                className="font-display text-lg font-semibold text-[var(--theme-text-primary)]"
              >
                {t('pushPrompt.unsupportedTitle')}
              </h2>
              <p className="text-sm leading-relaxed text-[var(--theme-text-secondary)]">
                {t('pushPrompt.unsupportedBody')}
              </p>
            </div>
            <div className="pt-1">
              <button
                type="button"
                onClick={handleDismiss}
                className="w-full min-h-[44px] px-4 py-2.5 rounded-xl bg-[var(--theme-button-bg)] text-[var(--theme-button-text)] text-sm font-semibold hover:opacity-90"
              >
                {t('pushPrompt.continueBtn')}
              </button>
            </div>
          </>
        )}

        {view === 'success' && (
          <>
            <div className="w-11 h-11 rounded-xl bg-emerald-500/12 text-emerald-600 dark:text-emerald-400 flex items-center justify-center">
              <CheckCircle2 className="w-5 h-5" />
            </div>
            <div className="space-y-1.5 pr-6">
              <h2
                id="push-prompt-title"
                className="font-display text-lg font-semibold text-[var(--theme-text-primary)]"
              >
                {t('pushPrompt.successTitle')}
              </h2>
              <p className="text-sm leading-relaxed text-[var(--theme-text-secondary)]">
                {t('pushPrompt.successBody')}
              </p>
            </div>
            <div className="pt-1">
              <button
                type="button"
                onClick={handleDismiss}
                className="w-full min-h-[44px] px-4 py-2.5 rounded-xl bg-[var(--theme-button-bg)] text-[var(--theme-button-text)] text-sm font-semibold hover:opacity-90"
              >
                {t('pushPrompt.doneBtn')}
              </button>
            </div>
          </>
        )}

        {view === 'denied' && (
          <>
            <div className="w-11 h-11 rounded-xl bg-amber-500/15 text-amber-700 dark:text-amber-300 flex items-center justify-center">
              <AlertCircle className="w-5 h-5" />
            </div>
            <div className="space-y-1.5 pr-6">
              <h2
                id="push-prompt-title"
                className="font-display text-lg font-semibold text-[var(--theme-text-primary)]"
              >
                {t('pushPrompt.deniedTitle')}
              </h2>
              <p className="text-sm leading-relaxed text-[var(--theme-text-secondary)]">
                {t('pushPrompt.deniedBody')}
              </p>
              <p className="text-xs leading-relaxed text-[var(--theme-text-secondary)]">
                {t('pushPrompt.deniedAccountSafe')}
              </p>
            </div>
            <div className="flex flex-col sm:flex-row gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => {
                  handleDismiss();
                  navigate({ name: 'portal', tab: 'notifications' });
                }}
                className="flex-1 min-h-[44px] px-4 py-2.5 rounded-xl bg-[var(--theme-button-bg)] text-[var(--theme-button-text)] text-sm font-semibold hover:opacity-90"
              >
                {t('pushPrompt.openSettingsBtn')}
              </button>
              <button
                type="button"
                onClick={handleDismiss}
                className="sm:w-auto min-h-[44px] px-4 py-2.5 rounded-xl border border-[var(--theme-border)] text-sm font-semibold text-[var(--theme-text-primary)] hover:bg-[var(--theme-hover-bg)]"
              >
                {t('pushPrompt.gotItBtn')}
              </button>
            </div>
          </>
        )}

        {view === 'error' && (
          <>
            <div className="w-11 h-11 rounded-xl bg-rose-500/12 text-rose-600 dark:text-rose-400 flex items-center justify-center">
              <AlertCircle className="w-5 h-5" />
            </div>
            <div className="space-y-1.5 pr-6">
              <h2
                id="push-prompt-title"
                className="font-display text-lg font-semibold text-[var(--theme-text-primary)]"
              >
                {t('pushPrompt.title')}
              </h2>
              <p className="text-sm leading-relaxed text-[var(--theme-text-secondary)]">
                {errorMsg || t('pushPrompt.genericError')}
              </p>
            </div>
            <div className="flex flex-col sm:flex-row gap-2.5 pt-1">
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleAllowNotifications()}
                className="flex-1 min-h-[44px] px-4 py-2.5 rounded-xl bg-[var(--theme-button-bg)] text-[var(--theme-button-text)] text-sm font-semibold hover:opacity-90 disabled:opacity-60 inline-flex items-center justify-center gap-2"
              >
                {busy && <Loader2 className="w-4 h-4 animate-spin shrink-0" />}
                <span>{t('pushPrompt.retryBtn')}</span>
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={handleDismiss}
                className="sm:w-auto min-h-[44px] px-4 py-2.5 rounded-xl border border-[var(--theme-border)] text-sm font-semibold text-[var(--theme-text-primary)] hover:bg-[var(--theme-hover-bg)] disabled:opacity-60"
              >
                {t('pushPrompt.maybeLaterBtn')}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
