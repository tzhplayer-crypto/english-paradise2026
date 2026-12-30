import {
  apiFetch,
  checkResponseForDeviceRevocation,
  getDeviceSessionHeaders,
  getStoredDeviceSessionId,
  resolveApiUrl,
} from './apiClient';
import { auth } from '../firebase';
import type {
  AdminPushStatus,
  PushCampaign,
  PushCategoryPreferences,
  PushDeliveryStats,
  PushNotificationCategory,
  PushPlatform,
  PushPreferences,
  PushPublicConfig,
} from '../types';

export interface PushCategoryMeta {
  id: PushNotificationCategory;
  label: string;
  description: string;
}

/**
 * Exactly the 5 supported Web Push notification categories.
 * Membership expiration reminders are intentionally excluded.
 */
export const PUSH_CATEGORIES: PushCategoryMeta[] = [
  {
    id: 'new_lesson',
    label: 'New Lesson Announcements',
    description: 'Get notified when new Listening, Reading, Speaking, Writing, or Grammar lessons are published.',
  },
  {
    id: 'daily_reminder',
    label: 'Daily Learning Reminders',
    description: 'Short study nudges to help keep your English practice routine consistent.',
  },
  {
    id: 'membership_update',
    label: 'Membership Updates',
    description: 'Important membership approval and account status updates.',
  },
  {
    id: 'admin_announcement',
    label: 'Admin Announcements',
    description: 'Direct updates, workshops, and messages from English Paradise instructors.',
  },
  {
    id: 'platform_update',
    label: 'Platform Updates',
    description: 'Important feature improvements and service notices.',
  },
];

export const DEFAULT_PUSH_CATEGORY_PREFS: PushCategoryPreferences = {
  new_lesson: true,
  daily_reminder: true,
  membership_update: true,
  admin_announcement: true,
  platform_update: true,
};

export interface PushEnvironmentInfo {
  platform: PushPlatform;
  browser: string;
  deviceLabel: string;
  isStandalone: boolean;
  isIOS: boolean;
  isIPadOS: boolean;
  requiresHomeScreenInstall: boolean;
  supportsPushApi: boolean;
  permission: NotificationPermission | 'unsupported';
  isPreviewHost: boolean;
}

export function detectPushEnvironment(): PushEnvironmentInfo {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return {
      platform: 'unknown',
      browser: '',
      deviceLabel: 'Unknown device',
      isStandalone: false,
      isIOS: false,
      isIPadOS: false,
      requiresHomeScreenInstall: false,
      supportsPushApi: false,
      permission: 'unsupported',
      isPreviewHost: false,
    };
  }

  const ua = navigator.userAgent || '';
  const hostname = window.location.hostname || '';
  const isPreviewHost =
    (hostname.startsWith('ais-dev-') || hostname.startsWith('ais-pre-')) &&
    hostname.endsWith('.run.app');

  const isIPadOS =
    /iPad/i.test(ua) ||
    (navigator.platform === 'MacIntel' && typeof navigator.maxTouchPoints === 'number' && navigator.maxTouchPoints > 1);
  const isIPhone = /iPhone|iPod/i.test(ua);
  const isIOS = isIPhone || isIPadOS;
  const isAndroid = /Android/i.test(ua);
  const isWindows = /Windows NT/i.test(ua);
  const isMac = /Macintosh|Mac OS X/i.test(ua) && !isIPadOS;
  const isLinux = /Linux/i.test(ua) && !isAndroid;

  const platform: PushPlatform = isIPadOS
    ? 'ipados'
    : isIPhone
      ? 'ios'
      : isAndroid
        ? 'android'
        : isWindows
          ? 'windows'
          : isMac
            ? 'macos'
            : isLinux
              ? 'linux'
              : 'unknown';

  const browser = /Edg\//i.test(ua)
    ? 'Edge'
    : /Chrome\//i.test(ua) && !/Edg\//i.test(ua)
      ? 'Chrome'
      : /Firefox\//i.test(ua)
        ? 'Firefox'
        : /Safari\//i.test(ua) && !/Chrome\//i.test(ua)
          ? 'Safari'
          : 'Browser';

  const isStandalone =
    window.matchMedia?.('(display-mode: standalone)').matches === true ||
    (window.navigator as Navigator & { standalone?: boolean }).standalone === true;

  const requiresHomeScreenInstall = isIOS && !isStandalone;
  const supportsPushApi =
    !requiresHomeScreenInstall &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window;

  const permission: NotificationPermission | 'unsupported' =
    typeof Notification !== 'undefined' ? Notification.permission : 'unsupported';

  const platformName =
    platform === 'ipados'
      ? 'iPad'
      : platform === 'ios'
        ? 'iPhone'
        : platform === 'android'
          ? 'Android'
          : platform === 'windows'
            ? 'Windows'
            : platform === 'macos'
              ? 'macOS'
              : platform === 'linux'
                ? 'Linux'
                : 'Device';

  return {
    platform,
    browser,
    deviceLabel: `${platformName} · ${browser}${isStandalone ? ' (App)' : ''}`,
    isStandalone,
    isIOS,
    isIPadOS,
    requiresHomeScreenInstall,
    supportsPushApi,
    permission,
    isPreviewHost,
  };
}

export function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

const PUSH_LAST_OWNER_KEY = 'ep_push_last_owner_uid';

export function getLastPushOwnerUid(): string {
  if (typeof window === 'undefined') return '';
  try {
    return (window.localStorage.getItem(PUSH_LAST_OWNER_KEY) || '').trim();
  } catch {
    return '';
  }
}

export function setLastPushOwnerUid(uid: string): void {
  if (typeof window === 'undefined') return;
  try {
    if (uid) {
      window.localStorage.setItem(PUSH_LAST_OWNER_KEY, uid);
    } else {
      window.localStorage.removeItem(PUSH_LAST_OWNER_KEY);
    }
  } catch {
    // Non-fatal
  }
}

/**
 * Returns true when a silent background push sync is safe for `uid`.
 * Prevents a newly signed-in account on a shared browser from silently
 * taking over a previous user's active push subscription.
 */
export function canSilentlySyncPushForUser(uid: string): boolean {
  if (!uid) return false;
  const owner = getLastPushOwnerUid();
  return !owner || owner === uid;
}

async function getAuthHeaders(): Promise<Record<string, string>> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Please sign in first.');
  }
  const token = await user.getIdToken();
  return {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
    ...getDeviceSessionHeaders(user.uid),
  };
}

async function parseJsonOrThrow<T>(res: Response, fallbackMsg: string): Promise<T> {
  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  const isJson = contentType.includes('application/json');
  const data = isJson
    ? ((await res.json().catch(() => ({}))) as T & { error?: string; code?: string })
    : ({} as T & { error?: string; code?: string });
  if (!res.ok) {
    checkResponseForDeviceRevocation(res.status, data);
    throw new Error(data?.error || fallbackMsg);
  }
  if (!isJson) {
    throw new Error(
      'Web Push API is not available on this server environment. Deploy the Cloudflare API Worker to manage push notifications.'
    );
  }
  return data;
}

export async function fetchPushPublicConfig(): Promise<PushPublicConfig> {
  const res = await fetch(resolveApiUrl('/api/push/config'));
  return parseJsonOrThrow<PushPublicConfig>(res, 'Unable to load notification configuration.');
}

export async function computeEndpointHashId(endpoint: string): Promise<string> {
  const bytes = new TextEncoder().encode((endpoint || '').trim());
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const hex = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return `ps_${hex.slice(0, 24)}`;
}

export async function ensureServiceWorkerReady(timeoutMs = 12_000): Promise<ServiceWorkerRegistration> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    throw new Error('Service workers are not supported in this browser.');
  }
  let reg = await navigator.serviceWorker.getRegistration('/');
  if (!reg) {
    reg = await navigator.serviceWorker.register('/service-worker.js', {
      scope: '/',
      updateViaCache: 'none',
    });
  }
  const readyWithTimeout = await Promise.race([
    navigator.serviceWorker.ready,
    new Promise<ServiceWorkerRegistration>((_, reject) =>
      window.setTimeout(
        () => reject(new Error('Service worker activation timed out. Please refresh and try again.')),
        timeoutMs
      )
    ),
  ]);
  return readyWithTimeout || reg;
}

function applicationServerKeyMatches(sub: PushSubscription, vapidPublicKey: string): boolean {
  try {
    const existing = sub.options?.applicationServerKey;
    if (!existing) return true; // Browser does not expose key bytes; keep subscription unless server rejects
    const existingBytes = new Uint8Array(existing);
    const expectedBytes = urlBase64ToUint8Array(vapidPublicKey);
    if (existingBytes.byteLength !== expectedBytes.byteLength) return false;
    for (let i = 0; i < existingBytes.byteLength; i += 1) {
      if (existingBytes[i] !== expectedBytes[i]) return false;
    }
    return true;
  } catch {
    return false;
  }
}

export async function getActiveBrowserSubscription(): Promise<PushSubscription | null> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return null;
  const reg = await navigator.serviceWorker.getRegistration('/');
  if (!reg || !reg.pushManager) return null;
  return reg.pushManager.getSubscription();
}

async function postSubscriptionToBackend(
  sub: PushSubscription,
  env: PushEnvironmentInfo
): Promise<{ subscriptionId: string; endpoint: string }> {
  const user = auth.currentUser;
  const deviceSessionId = getStoredDeviceSessionId(user?.uid);
  const serialized = sub.toJSON();
  const headers = await getAuthHeaders();
  const res = await apiFetch(resolveApiUrl('/api/push/subscribe'), {
    method: 'POST',
    headers,
    body: JSON.stringify({
      subscription: {
        endpoint: sub.endpoint,
        keys: serialized.keys,
      },
      platform: env.platform,
      browser: env.browser,
      deviceLabel: env.deviceLabel,
      isStandalone: env.isStandalone,
      ...(deviceSessionId ? { deviceSessionId } : {}),
    }),
  });
  const data = await parseJsonOrThrow<{ ok: boolean; subscriptionId: string }>(
    res,
    'Failed to save push notification subscription.'
  );
  if (user?.uid) {
    setLastPushOwnerUid(user.uid);
  }
  return { subscriptionId: data.subscriptionId, endpoint: sub.endpoint };
}

async function ensureMatchingPushSubscription(
  reg: ServiceWorkerRegistration,
  vapidPublicKey: string
): Promise<PushSubscription> {
  let sub = await reg.pushManager.getSubscription();
  if (sub && !applicationServerKeyMatches(sub, vapidPublicKey)) {
    const staleEndpoint = sub.endpoint;
    await sub.unsubscribe().catch(() => {});
    if (staleEndpoint && auth.currentUser) {
      const headers = await getAuthHeaders().catch(() => null);
      if (headers) {
        await apiFetch(resolveApiUrl('/api/push/unsubscribe'), {
          method: 'POST',
          headers,
          body: JSON.stringify({ endpoint: staleEndpoint }),
        }).catch(() => {});
      }
    }
    sub = null;
  }
  if (!sub) {
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(vapidPublicKey),
    });
  }
  return sub;
}

export async function subscribeCurrentDevice(
  vapidPublicKey: string
): Promise<{ subscriptionId: string; endpoint: string }> {
  const env = detectPushEnvironment();
  if (!env.supportsPushApi) {
    throw new Error(
      env.requiresHomeScreenInstall
        ? 'Add English Paradise to your Home Screen first to enable notifications on iPhone or iPad.'
        : 'Push notifications are not supported in this browser.'
    );
  }

  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    throw new Error(
      permission === 'denied'
        ? 'Notifications were blocked in your browser settings.'
        : 'Notification permission was dismissed.'
    );
  }

  const reg = await ensureServiceWorkerReady();
  const sub = await ensureMatchingPushSubscription(reg, vapidPublicKey);
  return postSubscriptionToBackend(sub, env);
}

/**
 * Silently ensures an already-granted browser subscription matches the current VAPID key
 * and is saved on the backend. NEVER calls Notification.requestPermission().
 */
export async function syncSubscriptionWithBackend(
  vapidPublicKey: string
): Promise<{ subscriptionId: string; endpoint: string } | null> {
  if (!auth.currentUser || !vapidPublicKey) return null;
  const env = detectPushEnvironment();
  if (!env.supportsPushApi || env.permission !== 'granted') return null;
  const reg = await ensureServiceWorkerReady();
  const sub = await ensureMatchingPushSubscription(reg, vapidPublicKey);
  return postSubscriptionToBackend(sub, env);
}

export async function unsubscribeCurrentDevice(): Promise<void> {
  const sub = await getActiveBrowserSubscription();
  const endpoint = sub?.endpoint || '';
  if (sub) {
    await sub.unsubscribe().catch(() => {});
  }
  if (endpoint && auth.currentUser) {
    const headers = await getAuthHeaders();
    await apiFetch(resolveApiUrl('/api/push/unsubscribe'), {
      method: 'POST',
      headers,
      body: JSON.stringify({ endpoint }),
    }).catch(() => {});
  }
  setLastPushOwnerUid('');
}

export async function removeUserPushDevice(subscriptionId: string): Promise<void> {
  const headers = await getAuthHeaders();
  const res = await apiFetch(resolveApiUrl('/api/push/unsubscribe'), {
    method: 'POST',
    headers,
    body: JSON.stringify({ subscriptionId }),
  });
  await parseJsonOrThrow(res, 'Unable to remove this device.');
}

export interface PushDeviceSummary {
  id: string;
  platform: PushPlatform;
  browser: string;
  deviceLabel: string;
  isStandalone: boolean;
  enabled: boolean;
  updatedAt?: string;
}

export async function fetchUserPushPreferences(): Promise<{
  preferences: PushPreferences;
  deviceCount: number;
  devices: PushDeviceSummary[];
  firestoreError?: string;
}> {
  const headers = await getAuthHeaders();
  const res = await apiFetch(resolveApiUrl('/api/push/preferences'), { headers });
  return parseJsonOrThrow(res, 'Unable to load notification preferences.');
}

export async function saveUserPushPreferences(payload: {
  enabled: boolean;
  categories: PushCategoryPreferences;
}): Promise<PushPreferences> {
  const headers = await getAuthHeaders();
  const res = await apiFetch(resolveApiUrl('/api/push/preferences'), {
    method: 'PUT',
    headers,
    body: JSON.stringify(payload),
  });
  const data = await parseJsonOrThrow<{ ok: boolean; preferences: PushPreferences }>(
    res,
    'Unable to save notification preferences.'
  );
  return data.preferences;
}

// --- Admin API helpers ---

export async function fetchAdminPushStatus(): Promise<AdminPushStatus> {
  const headers = await getAuthHeaders();
  const res = await apiFetch(resolveApiUrl('/api/admin/push/status'), { headers });
  const data = await parseJsonOrThrow<Partial<AdminPushStatus>>(
    res,
    'Unable to load Web Push status.'
  );
  return {
    configured: Boolean(data.configured),
    missingSecrets: Array.isArray(data.missingSecrets) ? data.missingSecrets : [],
    invalidConfig: Array.isArray(data.invalidConfig) ? data.invalidConfig : [],
    reason: typeof data.reason === 'string' ? data.reason : undefined,
    vapidPublicKeyConfigured: Boolean(data.vapidPublicKeyConfigured),
    vapidPrivateKeyConfigured: Boolean(data.vapidPrivateKeyConfigured),
    vapidSubjectConfigured: Boolean(data.vapidSubjectConfigured),
    cronServiceAccountConfigured: Boolean(data.cronServiceAccountConfigured),
    activeSubscriptions: Number(data.activeSubscriptions || 0),
    totalSubscriptions: Number(data.totalSubscriptions || 0),
    uniqueSubscribers: Number(data.uniqueSubscribers || 0),
    setupInstructions: Array.isArray(data.setupInstructions) ? data.setupInstructions : [],
  };
}

export async function fetchAdminPushCampaigns(): Promise<PushCampaign[]> {
  const headers = await getAuthHeaders();
  const res = await apiFetch(resolveApiUrl('/api/admin/push/campaigns'), { headers });
  const data = await parseJsonOrThrow<{ campaigns?: PushCampaign[] }>(
    res,
    'Unable to load push campaigns.'
  );
  return Array.isArray(data.campaigns) ? data.campaigns : [];
}

export interface SavePushCampaignInput {
  title: string;
  message: string;
  category: PushNotificationCategory;
  destinationUrl: string;
  targetAudience: 'all_opted_in' | 'specific_users' | 'membership_group';
  targetUserIds?: string[];
  targetMembershipGroup?: 'all' | 'approved' | 'inactive' | 'pending' | 'rejected';
  scheduledAt?: string;
  mode: 'draft' | 'scheduled' | 'send_now';
}

export async function createAdminPushCampaign(
  input: SavePushCampaignInput
): Promise<{ campaign: PushCampaign; stats?: PushDeliveryStats; vapidMissing?: boolean }> {
  const headers = await getAuthHeaders();
  const res = await apiFetch(resolveApiUrl('/api/admin/push/campaigns'), {
    method: 'POST',
    headers,
    body: JSON.stringify(input),
  });
  return parseJsonOrThrow(res, 'Unable to create notification campaign.');
}

export async function updateAdminPushCampaign(
  id: string,
  input: Omit<SavePushCampaignInput, 'mode'> & { mode?: 'draft' | 'scheduled' }
): Promise<{ campaign: PushCampaign }> {
  const headers = await getAuthHeaders();
  const res = await apiFetch(resolveApiUrl(`/api/admin/push/campaigns/${encodeURIComponent(id)}`), {
    method: 'PUT',
    headers,
    body: JSON.stringify(input),
  });
  return parseJsonOrThrow(res, 'Unable to update notification campaign.');
}

export async function sendAdminPushCampaignNow(
  id: string
): Promise<{ campaign: PushCampaign; stats: PushDeliveryStats; vapidMissing?: boolean }> {
  const headers = await getAuthHeaders();
  const res = await apiFetch(
    resolveApiUrl(`/api/admin/push/campaigns/${encodeURIComponent(id)}/send`),
    { method: 'POST', headers }
  );
  return parseJsonOrThrow(res, 'Unable to send notification campaign.');
}

export async function cancelAdminPushCampaign(id: string): Promise<{ campaign: PushCampaign }> {
  const headers = await getAuthHeaders();
  const res = await apiFetch(
    resolveApiUrl(`/api/admin/push/campaigns/${encodeURIComponent(id)}/cancel`),
    { method: 'POST', headers }
  );
  return parseJsonOrThrow(res, 'Unable to cancel scheduled campaign.');
}

export async function deleteAdminPushCampaign(id: string): Promise<void> {
  const headers = await getAuthHeaders();
  const res = await apiFetch(resolveApiUrl(`/api/admin/push/campaigns/${encodeURIComponent(id)}`), {
    method: 'DELETE',
    headers,
  });
  await parseJsonOrThrow(res, 'Unable to delete campaign.');
}

export async function sendAdminSelfTestPush(): Promise<{
  ok: boolean;
  sent?: number;
  expired?: number;
  failed?: number;
  error?: string;
  vapidMissing?: boolean;
}> {
  const headers = await getAuthHeaders();
  const res = await apiFetch(resolveApiUrl('/api/admin/push/test-self'), {
    method: 'POST',
    headers,
  });
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    sent?: number;
    expired?: number;
    failed?: number;
    error?: string;
    vapidMissing?: boolean;
  };
  return {
    ok: Boolean(data.ok),
    sent: data.sent,
    expired: data.expired,
    failed: data.failed,
    error: data.error,
    vapidMissing: data.vapidMissing,
  };
}
