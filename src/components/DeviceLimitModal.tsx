import { Laptop, LogOut, RefreshCw, ShieldAlert, Smartphone, Tablet } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { useLanguage } from '../context/LanguageContext';

function DeviceIcon({ type }: { type: string }) {
  if (type === 'mobile') return <Smartphone className="w-4 h-4 shrink-0" />;
  if (type === 'tablet') return <Tablet className="w-4 h-4 shrink-0" />;
  return <Laptop className="w-4 h-4 shrink-0" />;
}

/**
 * Full-screen blocking modal shown on a 3rd device when 2 active sessions
 * are already signed in for this Firebase account. Never auto-evicts an existing device.
 */
export function DeviceLimitModal() {
  const { deviceLimitState, signOut, retryDeviceRegistration } = useApp();
  const { t } = useLanguage();

  if (!deviceLimitState?.exceeded) return null;

  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="device-limit-title"
      className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-black/65 backdrop-blur-sm"
    >
      <div className="w-full max-w-[440px] rounded-2xl border border-[var(--theme-border)] bg-[var(--theme-card-bg)] text-[var(--theme-text-primary)] shadow-2xl p-6 space-y-5">
        <div className="flex items-start gap-3">
          <div className="w-11 h-11 rounded-xl bg-amber-500/15 text-amber-700 dark:text-amber-300 flex items-center justify-center shrink-0">
            <ShieldAlert className="w-5 h-5" />
          </div>
          <div className="space-y-1">
            <h2 id="device-limit-title" className="font-display text-lg font-semibold">
              {t('devices.limitTitle')}
            </h2>
            <p className="text-xs leading-relaxed text-[var(--theme-text-secondary)]">
              {deviceLimitState.message || t('devices.limitBody')}
            </p>
          </div>
        </div>

        {deviceLimitState.activeDevices.length > 0 && (
          <div className="rounded-xl border border-[var(--theme-border)] divide-y divide-[var(--theme-border)] overflow-hidden">
            {deviceLimitState.activeDevices.map((d, idx) => (
              <div
                key={`${d.deviceName}-${idx}`}
                className="px-3.5 py-2.5 flex items-center gap-3 text-xs bg-[var(--theme-hover-bg)]/45"
              >
                <DeviceIcon type={d.deviceType} />
                <div className="min-w-0 flex-1">
                  <div className="font-semibold text-[var(--theme-text-primary)] truncate">
                    {d.deviceName}
                  </div>
                  <div className="text-[11px] text-[var(--theme-text-secondary)]">
                    Last active: {new Date(d.lastActiveAt).toLocaleString()}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}

        <div className="flex flex-col sm:flex-row gap-2.5">
          <button
            type="button"
            onClick={() => void retryDeviceRegistration()}
            className="flex-1 min-h-[44px] px-4 py-2.5 rounded-xl bg-[var(--theme-button-bg)] text-[var(--theme-button-text)] text-sm font-semibold hover:opacity-90 inline-flex items-center justify-center gap-2"
          >
            <RefreshCw className="w-4 h-4" />
            <span>{t('devices.limitRetryBtn')}</span>
          </button>
          <button
            type="button"
            onClick={() => void signOut()}
            className="sm:w-auto min-h-[44px] px-4 py-2.5 rounded-xl border border-[var(--theme-border)] text-sm font-semibold text-[var(--theme-text-primary)] hover:bg-[var(--theme-hover-bg)] inline-flex items-center justify-center gap-2"
          >
            <LogOut className="w-4 h-4" />
            <span>{t('devices.limitSignOutBtn')}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
