import { useEffect, useState } from 'react';
import {
  BRAND_SPLASH_DESKTOP,
  BRAND_SPLASH_MOBILE,
} from '../constants/branding';
import { useLanguage } from '../context/LanguageContext';
import type { StartupProgressState } from '../utils/startupProgress';

interface SplashScreenProps {
  state: StartupProgressState;
  onRetry: () => void;
  onContinueOffline?: () => void;
  onExited?: () => void;
}

const FADE_DURATION_MS = 320;

const SPLASH_STATUS_KEY_MAP: Record<string, string> = {
  'Starting English Paradise...': 'splash.starting',
  'Checking for latest version...': 'splash.checkingVersion',
  'Initializing learning services...': 'splash.initializingServices',
  'Restoring your session...': 'splash.restoringSession',
  'Loading platform settings...': 'splash.loadingSettings',
  'Loading courses & lessons...': 'splash.loadingCatalog',
  'Offline mode — preparing local app...': 'splash.offlinePreparing',
  'Offline mode — loading saved content...': 'splash.offlineLoading',
  'Offline mode — ready': 'splash.offlineReady',
  'Ready': 'splash.ready',
};

export function SplashScreen({
  state,
  onRetry,
  onContinueOffline,
  onExited,
}: SplashScreenProps) {
  const { t } = useLanguage();
  const [exiting, setExiting] = useState(false);
  const [removed, setRemoved] = useState(false);

  // Seamlessly remove the static HTML pre-hydration splash once React's splash takes over
  useEffect(() => {
    const bootSplash = document.getElementById('ep-boot-splash');
    if (bootSplash) {
      bootSplash.remove();
    }
  }, []);

  useEffect(() => {
    if (!state.isReady || state.error) {
      setExiting(false);
      return;
    }

    const reducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    const holdMs = reducedMotion ? 80 : 180;
    const fadeMs = reducedMotion ? 0 : FADE_DURATION_MS;

    let removeTimer: ReturnType<typeof setTimeout> | undefined;
    const startTimer = setTimeout(() => {
      setExiting(true);
      removeTimer = setTimeout(() => {
        setRemoved(true);
        onExited?.();
      }, fadeMs);
    }, holdMs);

    return () => {
      clearTimeout(startTimer);
      if (removeTimer !== undefined) clearTimeout(removeTimer);
    };
  }, [state.isReady, state.error, onExited]);

  if (removed) return null;

  const clampedPercent = Math.max(0, Math.min(100, Math.round(state.percent)));
  const statusKey = SPLASH_STATUS_KEY_MAP[state.statusLabel];
  const localizedStatus = statusKey ? t(statusKey) : state.statusLabel;

  return (
    <div
      id="ep-splash-screen"
      className={`ep-splash-overlay${exiting ? ' ep-splash-overlay--exit' : ''}`}
      role="status"
      aria-live="polite"
      aria-busy={!state.isReady && !state.error}
      aria-label={t('splash.loadingApp')}
    >
      {/* Device-specific splash artwork — browser downloads only the matching image */}
      <picture className="ep-splash-picture">
        <source
          media="(min-width: 768px) and (orientation: landscape)"
          srcSet={BRAND_SPLASH_DESKTOP}
          width={1344}
          height={756}
        />
        <img
          src={BRAND_SPLASH_MOBILE}
          alt="English Paradise — Learn, Practice, Achieve"
          width={756}
          height={1344}
          decoding="sync"
          fetchPriority="high"
          className="ep-splash-image"
        />
      </picture>

      {/* Progress & recovery controls safely anchored in the clean lower margin */}
      <div className="ep-splash-footer">
        {state.error ? (
          <div className="ep-splash-error-card" role="alert">
            <p className="ep-splash-error-title">{t('splash.errorTitle')}</p>
            <p className="ep-splash-error-message">{state.error}</p>
            <div className="ep-splash-error-actions">
              <button
                type="button"
                onClick={onRetry}
                className="ep-splash-btn ep-splash-btn--primary"
              >
                {t('splash.retry')}
              </button>
              {onContinueOffline && (
                <button
                  type="button"
                  onClick={onContinueOffline}
                  className="ep-splash-btn ep-splash-btn--secondary"
                >
                  {t('splash.continueOffline')}
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="ep-splash-progress-wrap">
            <div className="ep-splash-progress-meta">
              <span className="ep-splash-status">{localizedStatus}</span>
              <span className="ep-splash-percent font-mono-tabular">{clampedPercent}%</span>
            </div>
            <div
              className="ep-splash-track"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={clampedPercent}
              aria-label={t('splash.loadingProgress')}
            >
              <div
                className="ep-splash-fill"
                style={{ width: `${clampedPercent}%` }}
              />
            </div>
            {state.offline && (
              <p className="ep-splash-offline-note">
                {t('splash.offlineNote')}
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
