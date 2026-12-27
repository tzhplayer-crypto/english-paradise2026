import { isAiStudioPreviewHost } from './apiClient';

declare const __APP_BUILD_VERSION__: string | undefined;

const RELOAD_GUARD_PREFIX = 'ep_pwa_reload_';
const RELOAD_COOLDOWN_MS = 30_000;
const VERSION_CHECK_TIMEOUT_MS = 3_500;
const LEGACY_CACHE_PREFIXES = ['eclub4u-', 'english-paradise-'];

export const APP_BUILD_VERSION = ((): string => {
  try {
    if (typeof __APP_BUILD_VERSION__ === 'string' && __APP_BUILD_VERSION__.trim()) {
      return __APP_BUILD_VERSION__.trim();
    }
  } catch {
    // Fallback for Node test environments where Vite define is absent
  }
  return 'dev';
})();

export interface VersionCheckResult {
  status: 'current' | 'updating' | 'offline' | 'skipped' | 'error';
  localVersion: string;
  remoteVersion?: string;
}

export function isPreviewEnvironment(hostname?: string): boolean {
  const host = (
    typeof hostname === 'string'
      ? hostname
      : typeof window !== 'undefined'
        ? window.location.hostname
        : ''
  ).toLowerCase();
  return isAiStudioPreviewHost(host);
}

/**
 * Prevents reload loops by allowing at most one automatic reload per target build ID
 * within the cooldown window.
 */
export function canTriggerReloadForVersion(
  targetKey: string,
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null,
  nowMs = Date.now()
): boolean {
  const targetStorage =
    storage !== undefined
      ? storage
      : typeof window !== 'undefined'
        ? (() => {
            try {
              return window.sessionStorage;
            } catch {
              return null;
            }
          })()
        : null;

  if (!targetStorage) return false;
  const key = `${RELOAD_GUARD_PREFIX}${targetKey}`;
  try {
    const raw = targetStorage.getItem(key);
    if (raw) {
      const lastTs = Number(raw);
      if (Number.isFinite(lastTs) && nowMs - lastTs < RELOAD_COOLDOWN_MS) {
        return false;
      }
    }
    targetStorage.setItem(key, String(nowMs));
    return true;
  } catch {
    return false;
  }
}

export function triggerSingleReload(targetVersion: string): boolean {
  if (typeof window === 'undefined') return false;
  if (!canTriggerReloadForVersion(targetVersion)) return false;

  try {
    // Bust any aggressive mobile WebView/proxy HTML cache without losing path or hash
    const url = new URL(window.location.href);
    url.searchParams.set('_epv', targetVersion);
    window.location.replace(url.toString());
    return true;
  } catch {
    window.location.reload();
    return true;
  }
}

/**
 * Removes any stale query param left behind after a cache-busted update reload.
 */
export function stripUpdateReloadParam(): void {
  if (typeof window === 'undefined') return;
  try {
    const url = new URL(window.location.href);
    if (!url.searchParams.has('_epv')) return;
    url.searchParams.delete('_epv');
    const clean = `${url.pathname}${url.search}${url.hash}`;
    window.history.replaceState(window.history.state, '', clean);
  } catch {
    // Non-fatal
  }
}

export function isVersionMismatch(localVersion: string, remoteVersion: string | undefined): boolean {
  if (!localVersion || localVersion === 'dev') return false;
  if (!remoteVersion || !remoteVersion.trim()) return false;
  return localVersion.trim() !== remoteVersion.trim();
}

export async function clearLegacyAppCaches(): Promise<void> {
  if (typeof caches === 'undefined') return;
  try {
    const names = await caches.keys();
    await Promise.all(
      names
        .filter(
          (name) =>
            !name.startsWith('ep-keep-') &&
            LEGACY_CACHE_PREFIXES.some((prefix) => name.startsWith(prefix))
        )
        .map((name) => caches.delete(name))
    );
  } catch {
    // Ignore restricted cache API errors
  }
}

/**
 * Checks /version.json directly from the network (never cached).
 * If a newer production build is live, cleans stale caches and triggers ONE loop-guarded reload.
 */
export async function checkForAppUpdate(): Promise<VersionCheckResult> {
  if (typeof window === 'undefined') {
    return { status: 'skipped', localVersion: APP_BUILD_VERSION };
  }
  if (isPreviewEnvironment()) {
    return { status: 'skipped', localVersion: APP_BUILD_VERSION };
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { status: 'offline', localVersion: APP_BUILD_VERSION };
  }
  if (APP_BUILD_VERSION === 'dev') {
    return { status: 'skipped', localVersion: APP_BUILD_VERSION };
  }

  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), VERSION_CHECK_TIMEOUT_MS);

  try {
    const res = await fetch(`/version.json?t=${Date.now()}`, {
      cache: 'no-store',
      headers: {
        'Cache-Control': 'no-cache, no-store, must-revalidate',
        Pragma: 'no-cache',
      },
      signal: controller.signal,
    });
    if (!res.ok) {
      return { status: 'error', localVersion: APP_BUILD_VERSION };
    }
    const payload = (await res.json().catch(() => null)) as { buildId?: string } | null;
    const remoteVersion = typeof payload?.buildId === 'string' ? payload.buildId.trim() : '';
    if (isVersionMismatch(APP_BUILD_VERSION, remoteVersion)) {
      await clearLegacyAppCaches();
      const reloaded = triggerSingleReload(remoteVersion);
      return {
        status: reloaded ? 'updating' : 'current',
        localVersion: APP_BUILD_VERSION,
        remoteVersion,
      };
    }
    return {
      status: 'current',
      localVersion: APP_BUILD_VERSION,
      remoteVersion: remoteVersion || APP_BUILD_VERSION,
    };
  } catch {
    return {
      status: typeof navigator !== 'undefined' && !navigator.onLine ? 'offline' : 'error',
      localVersion: APP_BUILD_VERSION,
    };
  } finally {
    window.clearTimeout(timeoutId);
  }
}

let swControllerReloadBound = false;

/**
 * Registers the Service Worker cleanly, ensures waiting workers activate promptly,
 * refreshes checks on reopen/visibility/online, and avoids reload loops on first install.
 */
export async function registerAndUpdateServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return null;
  if (isPreviewEnvironment()) return null;

  try {
    const hadController = Boolean(navigator.serviceWorker.controller);

    if (!swControllerReloadBound) {
      swControllerReloadBound = true;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        // Only reload when replacing an existing controller (never on first install)
        if (!hadController) return;
        void checkForAppUpdate();
      });
    }

    const registration = await navigator.serviceWorker.register('/service-worker.js', {
      scope: '/',
      updateViaCache: 'none',
    });

    if (registration.waiting) {
      registration.waiting.postMessage({ type: 'SKIP_WAITING' });
    }

    registration.addEventListener('updatefound', () => {
      const installing = registration.installing;
      if (!installing) return;
      installing.addEventListener('statechange', () => {
        if (installing.state === 'installed' && navigator.serviceWorker.controller) {
          installing.postMessage({ type: 'SKIP_WAITING' });
        }
      });
    });

    // Proactively ask the browser to check for an updated SW script
    await registration.update().catch(() => {});

    // Check for updates whenever the installed PWA returns to the foreground or reconnects
    const triggerUpdateCheck = () => {
      if (document.visibilityState === 'hidden') return;
      void registration.update().catch(() => {});
      void checkForAppUpdate();
    };
    document.addEventListener('visibilitychange', triggerUpdateCheck);
    window.addEventListener('online', triggerUpdateCheck);
    window.addEventListener('pageshow', (event) => {
      if (event.persisted) {
        triggerUpdateCheck();
      }
    });

    return registration;
  } catch (err) {
    console.warn('Service worker registration skipped:', err);
    return null;
  }
}

export function bindChunkPreloadErrorRecovery(): void {
  if (typeof window === 'undefined') return;
  window.addEventListener('vite:preloadError', (event) => {
    event.preventDefault();
    void clearLegacyAppCaches().finally(() => {
      triggerSingleReload(`chunk_${APP_BUILD_VERSION}`);
    });
  });
}