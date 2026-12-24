import { useEffect, useState } from 'react';
import {
  AlertCircle,
  Bell,
  BellOff,
  CheckCircle2,
  Share,
  Smartphone,
  Trash2,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import {
  computeEndpointHashId,
  DEFAULT_PUSH_CATEGORY_PREFS,
  detectPushEnvironment,
  fetchPushPublicConfig,
  fetchUserPushPreferences,
  getActiveBrowserSubscription,
  PUSH_CATEGORIES,
  removeUserPushDevice,
  saveUserPushPreferences,
  subscribeCurrentDevice,
  syncSubscriptionWithBackend,
  unsubscribeCurrentDevice,
  type PushDeviceSummary,
  type PushEnvironmentInfo,
} from '../utils/webPushClient';
import type { PushCategoryPreferences, PushNotificationCategory, PushPublicConfig } from '../types';

export function PushNotificationSettings() {
  const { firebaseUser } = useApp();
  const [envInfo, setEnvInfo] = useState<PushEnvironmentInfo>(() => detectPushEnvironment());
  const [config, setConfig] = useState<PushPublicConfig | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [removingDeviceId, setRemovingDeviceId] = useState<string | null>(null);
  const [currentSubId, setCurrentSubId] = useState<string | null>(null);
  const [isSubscribedHere, setIsSubscribedHere] = useState(false);
  const [globalEnabled, setGlobalEnabled] = useState(true);
  const [categories, setCategories] = useState<PushCategoryPreferences>(
    DEFAULT_PUSH_CATEGORY_PREFS
  );
  const [devices, setDevices] = useState<PushDeviceSummary[]>([]);
  const [firestoreError, setFirestoreError] = useState('');
  const [statusMessage, setStatusMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');

  useEffect(() => {
    let active = true;
    async function load() {
      setLoading(true);
      const env = detectPushEnvironment();
      setEnvInfo(env);
      setFirestoreError('');
      try {
        const [cfg, localSub] = await Promise.all([
          fetchPushPublicConfig().catch(() => null),
          getActiveBrowserSubscription().catch(() => null),
        ]);
        if (!active) return;
        setConfig(cfg);

        const localId = localSub ? await computeEndpointHashId(localSub.endpoint).catch(() => null) : null;
        if (!active) return;
        setCurrentSubId(localId);

        if (firebaseUser) {
          let prefRes = await fetchUserPushPreferences().catch(() => null);
          if (!active) return;
          const backendList = prefRes?.devices || [];
          let syncedOnBackend = Boolean(
            localId && backendList.some((d) => d.id === localId && d.enabled)
          );

          // If this browser already granted permission and has a local subscription missing on backend
          // (or rotated), silently resync once without ever re-prompting.
          if (
            cfg?.configured &&
            cfg.vapidPublicKey &&
            env.permission === 'granted' &&
            localSub &&
            !syncedOnBackend &&
            !prefRes?.firestoreError
          ) {
            const synced = await syncSubscriptionWithBackend(cfg.vapidPublicKey).catch(() => null);
            if (active && synced) {
              setCurrentSubId(synced.subscriptionId);
              prefRes = await fetchUserPushPreferences().catch(() => prefRes);
              if (!active) return;
              const updatedList = prefRes?.devices || [];
              syncedOnBackend = updatedList.some((d) => d.id === synced.subscriptionId && d.enabled);
            }
          }

          if (prefRes) {
            setGlobalEnabled(prefRes.preferences.enabled !== false);
            setCategories({
              ...DEFAULT_PUSH_CATEGORY_PREFS,
              ...(prefRes.preferences.categories || {}),
            });
            setDevices(prefRes.devices || []);
            if (prefRes.firestoreError) {
              setFirestoreError(prefRes.firestoreError);
            }
          }
          setIsSubscribedHere(Boolean(localSub && syncedOnBackend));
        } else {
          setIsSubscribedHere(Boolean(localSub));
        }
      } finally {
        if (active) setLoading(false);
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [firebaseUser]);

  const handleEnablePush = async () => {
    if (!config?.configured || !config.vapidPublicKey) return;
    setBusy(true);
    setErrorMessage('');
    setStatusMessage('');
    try {
      const res = await subscribeCurrentDevice(config.vapidPublicKey);
      setCurrentSubId(res.subscriptionId);
      setIsSubscribedHere(true);
      setEnvInfo(detectPushEnvironment());
      const prefRes = await fetchUserPushPreferences().catch(() => null);
      if (prefRes) {
        setGlobalEnabled(true);
        setDevices(prefRes.devices || []);
        setFirestoreError(prefRes.firestoreError || '');
      }
      setStatusMessage('Push notifications are enabled on this device.');
    } catch (err) {
      setEnvInfo(detectPushEnvironment());
      setErrorMessage(
        err instanceof Error ? err.message : 'Could not enable push notifications.'
      );
    } finally {
      setBusy(false);
    }
  };

  const handleDisablePush = async () => {
    setBusy(true);
    setErrorMessage('');
    setStatusMessage('');
    try {
      await unsubscribeCurrentDevice();
      setIsSubscribedHere(false);
      setCurrentSubId(null);
      const prefRes = await fetchUserPushPreferences().catch(() => null);
      if (prefRes) {
        setDevices(prefRes.devices || []);
      }
      setStatusMessage('Push notifications have been turned off on this device.');
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Could not disable push notifications.'
      );
    } finally {
      setBusy(false);
    }
  };

  const handleRemoveDevice = async (deviceId: string) => {
    setRemovingDeviceId(deviceId);
    setErrorMessage('');
    setStatusMessage('');
    try {
      if (currentSubId && deviceId === currentSubId) {
        await unsubscribeCurrentDevice();
        setIsSubscribedHere(false);
        setCurrentSubId(null);
      } else {
        await removeUserPushDevice(deviceId);
      }
      setDevices((prev) => prev.filter((d) => d.id !== deviceId));
      setStatusMessage('Device removed from push notifications.');
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Could not remove that device.'
      );
    } finally {
      setRemovingDeviceId(null);
    }
  };

  const handleToggleCategory = async (categoryId: PushNotificationCategory) => {
    const next = {
      ...categories,
      [categoryId]: !categories[categoryId],
    };
    setCategories(next);
    setErrorMessage('');
    try {
      await saveUserPushPreferences({ enabled: globalEnabled, categories: next });
      setStatusMessage('Notification preferences saved.');
    } catch (err) {
      setCategories(categories);
      setErrorMessage(
        err instanceof Error ? err.message : 'Unable to save preference change.'
      );
    }
  };

  const handleToggleGlobal = async () => {
    const nextEnabled = !globalEnabled;
    setGlobalEnabled(nextEnabled);
    setErrorMessage('');
    try {
      await saveUserPushPreferences({ enabled: nextEnabled, categories });
      setStatusMessage(
        nextEnabled ? 'Push alerts resumed.' : 'Push alerts paused across your devices.'
      );
    } catch (err) {
      setGlobalEnabled(globalEnabled);
      setErrorMessage(
        err instanceof Error ? err.message : 'Unable to update notification setting.'
      );
    }
  };

  const activeDevicesCount = devices.filter((d) => d.enabled).length;
  const blockedByBrowser = envInfo.permission === 'denied';
  const serverReady = Boolean(config?.configured);

  return (
    <section className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-5 sm:p-6 space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 border-b border-[var(--theme-border)] pb-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Bell className="w-4 h-4 text-[var(--theme-accent)] shrink-0" />
            <h2 className="text-lg font-semibold text-[var(--theme-text-primary)]">
              Device Push Notifications
            </h2>
          </div>
          <p className="text-xs text-[var(--theme-text-secondary)] leading-relaxed">
            Receive instant English Paradise alerts for new lessons, reminders, membership updates, and announcements. You choose what arrives on each device.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {!loading && serverReady && envInfo.supportsPushApi && !blockedByBrowser && (
            isSubscribedHere ? (
              <button
                type="button"
                disabled={busy}
                onClick={handleDisablePush}
                className="min-h-[40px] px-4 py-2 rounded-lg border border-[var(--theme-border)] hover:bg-[var(--theme-hover-bg)] text-xs font-semibold text-[var(--theme-text-primary)] inline-flex items-center gap-2 disabled:opacity-60"
              >
                <BellOff className="w-3.5 h-3.5" />
                <span>{busy ? 'Updating...' : 'Disable on This Device'}</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={busy}
                onClick={handleEnablePush}
                className="min-h-[40px] px-4 py-2 rounded-lg bg-[var(--theme-button-bg)] text-[var(--theme-button-text)] hover:opacity-90 text-xs font-semibold inline-flex items-center gap-2 disabled:opacity-60"
              >
                <Bell className="w-3.5 h-3.5" />
                <span>{busy ? 'Enabling...' : 'Enable Notifications'}</span>
              </button>
            )
          )}
        </div>
      </div>

      {statusMessage && (
        <div className="rounded-lg border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 px-3.5 py-2.5 text-xs text-emerald-900 dark:text-emerald-200 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{statusMessage}</span>
        </div>
      )}

      {errorMessage && (
        <div className="rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 px-3.5 py-2.5 text-xs text-rose-900 dark:text-rose-200 flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{errorMessage}</span>
        </div>
      )}

      {/* iOS / iPadOS Add to Home Screen guidance */}
      {envInfo.requiresHomeScreenInstall && (
        <div className="rounded-xl border border-blue-200 dark:border-blue-800/70 bg-blue-50 dark:bg-blue-950/40 p-4 text-xs text-blue-950 dark:text-blue-100 space-y-1.5">
          <div className="font-semibold flex items-center gap-2">
            <Share className="w-4 h-4 shrink-0" />
            <span>Install English Paradise for iPhone &amp; iPad Notifications</span>
          </div>
          <p className="leading-relaxed">
            On iPhone and iPad, Safari delivers Web Push notifications only to installed Home Screen apps. Tap <strong>Share</strong>, choose <strong>Add to Home Screen</strong>, then open English Paradise from your Home Screen and return here to enable alerts.
          </p>
        </div>
      )}

      {/* Blocked permission guidance (never re-prompts automatically) */}
      {blockedByBrowser && (
        <div className="rounded-xl border border-amber-200 dark:border-amber-800/70 bg-amber-50 dark:bg-amber-950/40 p-4 text-xs text-amber-950 dark:text-amber-100 space-y-1">
          <div className="font-semibold">Notifications are blocked in this browser</div>
          <p className="leading-relaxed">
            To enable alerts later, open your browser&apos;s site settings for English Paradise and allow notifications.
          </p>
        </div>
      )}

      {/* Server VAPID not yet configured or invalid */}
      {!loading && !serverReady && (
        <div className="rounded-xl border border-[var(--theme-border)] bg-[var(--theme-hover-bg)]/60 p-4 text-xs text-[var(--theme-text-secondary)] space-y-1">
          <div>
            Device push alerts are currently awaiting server configuration by the administrator. Your category preferences below are still saved for when push alerts are activated.
          </div>
          {config?.reason && (
            <div className="text-amber-700 dark:text-amber-300 font-medium">{config.reason}</div>
          )}
        </div>
      )}

      {firestoreError && (
        <div className="rounded-xl border border-amber-200 dark:border-amber-800/70 bg-amber-50 dark:bg-amber-950/40 p-3.5 text-xs text-amber-950 dark:text-amber-100">
          {firestoreError}
        </div>
      )}

      {/* Unsupported browser */}
      {!loading && serverReady && !envInfo.supportsPushApi && !envInfo.requiresHomeScreenInstall && (
        <div className="rounded-xl border border-[var(--theme-border)] bg-[var(--theme-hover-bg)]/60 p-4 text-xs text-[var(--theme-text-secondary)]">
          {envInfo.isPreviewHost
            ? 'Push registration is disabled on temporary preview hosts. Open the live English Paradise website to subscribe this device.'
            : 'This browser does not support Web Push notifications. Use Chrome, Edge, Firefox, or Safari on a supported device.'}
        </div>
      )}

      {/* Device summary */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--theme-text-secondary)]">
        <span className="inline-flex items-center gap-1.5">
          <Smartphone className="w-3.5 h-3.5" />
          <span>
            This device: <strong className="text-[var(--theme-text-primary)]">{envInfo.deviceLabel}</strong> ·{' '}
            {isSubscribedHere ? 'Subscribed' : blockedByBrowser ? 'Blocked' : 'Not subscribed'}
          </span>
        </span>
        {activeDevicesCount > 0 && (
          <span className="font-mono-tabular">
            {activeDevicesCount} active device{activeDevicesCount === 1 ? '' : 's'} linked
          </span>
        )}
      </div>

      {/* Linked Devices list with independent per-device removal */}
      {firebaseUser && devices.length > 0 && (
        <div className="space-y-2">
          <div className="text-xs font-semibold text-[var(--theme-text-primary)]">
            Linked Devices
          </div>
          <div className="divide-y divide-[var(--theme-border)] rounded-xl border border-[var(--theme-border)] overflow-hidden">
            {devices.map((device) => {
              const isCurrent = Boolean(currentSubId && device.id === currentSubId);
              const isRemoving = removingDeviceId === device.id;
              return (
                <div
                  key={device.id}
                  className="flex items-center justify-between gap-3 px-3.5 py-2.5 bg-[var(--theme-card-bg)] text-xs"
                >
                  <div className="min-w-0">
                    <div className="font-medium text-[var(--theme-text-primary)] truncate">
                      {device.deviceLabel || `${device.platform} · ${device.browser || 'Browser'}`}
                      {isCurrent && (
                        <span className="ml-2 text-[11px] font-semibold text-emerald-700 dark:text-emerald-400">
                          (This device)
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-[var(--theme-text-secondary)]">
                      {device.enabled ? 'Active' : 'Paused'}
                      {device.isStandalone ? ' · Installed App' : ''}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={isRemoving || busy}
                    onClick={() => void handleRemoveDevice(device.id)}
                    className="min-h-[34px] px-2.5 py-1.5 rounded-lg border border-[var(--theme-border)] hover:bg-rose-50 dark:hover:bg-rose-950/40 hover:border-rose-200 dark:hover:border-rose-800 text-rose-700 dark:text-rose-400 font-medium inline-flex items-center gap-1.5 shrink-0 disabled:opacity-50"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>{isRemoving ? 'Removing...' : 'Remove'}</span>
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Category Preferences */}
      {firebaseUser && (
        <div className="space-y-3 pt-2 border-t border-[var(--theme-border)]">
          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="text-sm font-semibold text-[var(--theme-text-primary)]">
                Alert Categories
              </div>
              <p className="text-xs text-[var(--theme-text-secondary)]">
                Choose which types of push notifications you want to receive.
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={globalEnabled}
              onClick={handleToggleGlobal}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors ${
                globalEnabled
                  ? 'border-emerald-300 dark:border-emerald-700 bg-emerald-50 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-200'
                  : 'border-[var(--theme-border)] bg-[var(--theme-hover-bg)] text-[var(--theme-text-secondary)]'
              }`}
            >
              {globalEnabled ? 'All Alerts Active' : 'Alerts Paused'}
            </button>
          </div>

          <div className="divide-y divide-[var(--theme-border)] rounded-xl border border-[var(--theme-border)] overflow-hidden">
            {PUSH_CATEGORIES.map((cat) => {
              const checked = globalEnabled && categories[cat.id];
              return (
                <div
                  key={cat.id}
                  className="flex items-start justify-between gap-4 px-4 py-3 bg-[var(--theme-card-bg)]"
                >
                  <div className="space-y-0.5 min-w-0">
                    <div className="text-sm font-medium text-[var(--theme-text-primary)]">
                      {cat.label}
                    </div>
                    <p className="text-xs text-[var(--theme-text-secondary)] leading-relaxed">
                      {cat.description}
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={checked}
                    aria-label={cat.label}
                    disabled={!globalEnabled}
                    onClick={() => handleToggleCategory(cat.id)}
                    className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors mt-0.5 disabled:opacity-50 ${
                      checked ? 'bg-amber-600' : 'bg-slate-300 dark:bg-slate-600'
                    }`}
                  >
                    <span
                      className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                        checked ? 'translate-x-6' : 'translate-x-1'
                      }`}
                    />
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}
