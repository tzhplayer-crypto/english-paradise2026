import { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  Laptop,
  LogOut,
  RefreshCw,
  Shield,
  Smartphone,
  Tablet,
} from 'lucide-react';
import { useApp } from '../../context/AppContext';
import { useLanguage } from '../../context/LanguageContext';
import {
  fetchActiveDeviceSessions,
  revokeDeviceSessionRemote,
  type ActiveDeviceSession,
} from '../../utils/deviceSessionClient';

function DeviceIcon({ type }: { type: string }) {
  if (type === 'mobile') return <Smartphone className="w-4 h-4 shrink-0" />;
  if (type === 'tablet') return <Tablet className="w-4 h-4 shrink-0" />;
  return <Laptop className="w-4 h-4 shrink-0" />;
}

function formatDateTime(iso?: string): string {
  if (!iso) return '—';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '—';
  return new Date(ms).toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function ManageDevicesSection() {
  const { firebaseUser, signOut } = useApp();
  const { t } = useLanguage();

  const [devices, setDevices] = useState<ActiveDeviceSession[]>([]);
  const [maxDevices, setMaxDevices] = useState(2);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');
  const [confirmTarget, setConfirmTarget] = useState<ActiveDeviceSession | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  const loadDevices = useCallback(async () => {
    if (!firebaseUser) return;
    setLoading(true);
    setErrorMsg('');
    try {
      const res = await fetchActiveDeviceSessions();
      setMaxDevices(res.maxDevices || 2);
      setDevices(res.devices || []);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load active devices.');
    } finally {
      setLoading(false);
    }
  }, [firebaseUser]);

  useEffect(() => {
    void loadDevices();
  }, [loadDevices]);

  const handleConfirmRevoke = async () => {
    if (!confirmTarget || revokingId) return;
    const target = confirmTarget;
    setRevokingId(target.deviceSessionId);
    setErrorMsg('');
    try {
      const res = await revokeDeviceSessionRemote(target.deviceSessionId);
      setConfirmTarget(null);
      if (res.selfRevoked || target.isCurrent) {
        await signOut();
        return;
      }
      setDevices((prev) => prev.filter((d) => d.deviceSessionId !== target.deviceSessionId));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to sign out that device.');
    } finally {
      setRevokingId(null);
    }
  };

  if (!firebaseUser) return null;

  return (
    <section className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-5 sm:p-7 space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[var(--theme-border)] pb-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Shield className="w-4 h-4 text-[var(--theme-accent)] shrink-0" />
            <h2 className="text-lg font-semibold text-[var(--theme-text-primary)]">
              {t('devices.sectionTitle')}
            </h2>
            <span className="font-mono-tabular text-[11px] font-semibold px-2 py-0.5 rounded bg-[var(--theme-hover-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)]">
              {devices.length}/{maxDevices}
            </span>
          </div>
          <p className="text-xs text-[var(--theme-text-secondary)]">
            {t('devices.sectionSubtitle')}
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadDevices()}
          disabled={loading}
          className="min-h-[38px] px-3 py-1.5 rounded-lg border border-[var(--theme-border)] hover:bg-[var(--theme-hover-bg)] text-xs font-semibold text-[var(--theme-text-primary)] inline-flex items-center gap-1.5 self-start sm:self-auto disabled:opacity-60"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>Refresh</span>
        </button>
      </div>

      {errorMsg && (
        <div className="rounded-lg border border-rose-200 dark:border-rose-800/70 bg-rose-50 dark:bg-rose-950/40 px-3.5 py-2.5 text-xs text-rose-800 dark:text-rose-200 flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {loading && devices.length === 0 ? (
        <div className="text-xs text-[var(--theme-text-secondary)] py-3">Loading active devices...</div>
      ) : devices.length === 0 ? (
        <div className="text-xs text-[var(--theme-text-secondary)] py-3">
          No active device sessions recorded yet.
        </div>
      ) : (
        <div className="divide-y divide-[var(--theme-border)] rounded-xl border border-[var(--theme-border)] overflow-hidden">
          {devices.map((device) => (
            <div
              key={device.deviceSessionId}
              className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3 bg-[var(--theme-card-bg)]"
            >
              <div className="flex items-start gap-3 min-w-0">
                <div className="mt-0.5 w-9 h-9 rounded-lg bg-[var(--theme-hover-bg)] text-[var(--theme-text-primary)] flex items-center justify-center shrink-0">
                  <DeviceIcon type={device.deviceType} />
                </div>
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold text-[var(--theme-text-primary)] truncate">
                      {device.deviceName}
                    </span>
                    {device.isCurrent && (
                      <span className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/70 px-1.5 py-0.5 rounded">
                        {t('devices.currentBadge')}
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] text-[var(--theme-text-secondary)] capitalize">
                    {device.deviceType} · {device.browserName}
                  </div>
                  <div className="text-[11px] text-[var(--theme-text-secondary)] font-mono-tabular">
                    Signed in: {formatDateTime(device.createdAt)} · Last active: {formatDateTime(device.lastActiveAt)}
                  </div>
                </div>
              </div>

              <button
                type="button"
                disabled={Boolean(revokingId)}
                onClick={() => setConfirmTarget(device)}
                className="min-h-[38px] px-3 py-1.5 rounded-lg border border-[var(--theme-border)] hover:bg-rose-50 dark:hover:bg-rose-950/40 hover:border-rose-200 dark:hover:border-rose-800 text-xs font-semibold text-rose-700 dark:text-rose-300 inline-flex items-center gap-1.5 shrink-0 self-end sm:self-auto disabled:opacity-50"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>{t('devices.signOutBtn')}</span>
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Confirmation dialog for remote/current device sign-out */}
      {confirmTarget && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="confirm-device-signout-title"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-[2px]"
          onClick={(e) => {
            if (e.target === e.currentTarget && !revokingId) setConfirmTarget(null);
          }}
        >
          <div className="w-full max-w-[380px] rounded-2xl border border-[var(--theme-border)] bg-[var(--theme-card-bg)] text-[var(--theme-text-primary)] shadow-2xl p-5 space-y-4">
            <div className="space-y-1.5">
              <h3 id="confirm-device-signout-title" className="font-display text-lg font-semibold">
                {t('devices.confirmTitle')}
              </h3>
              <p className="text-xs font-medium text-[var(--theme-text-primary)]">
                {confirmTarget.deviceName}
              </p>
              <p className="text-xs text-[var(--theme-text-secondary)] leading-relaxed">
                {t('devices.confirmBody')}
              </p>
            </div>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={Boolean(revokingId)}
                onClick={() => setConfirmTarget(null)}
                className="min-h-[40px] px-4 py-2 rounded-lg border border-[var(--theme-border)] text-xs font-semibold hover:bg-[var(--theme-hover-bg)] disabled:opacity-50"
              >
                {t('devices.cancelBtn')}
              </button>
              <button
                type="button"
                disabled={Boolean(revokingId)}
                onClick={() => void handleConfirmRevoke()}
                className="min-h-[40px] px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold disabled:opacity-50"
              >
                {revokingId ? 'Signing out...' : t('devices.confirmBtn')}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
