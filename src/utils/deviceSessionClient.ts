import { auth } from '../firebase';
import {
  apiFetch,
  checkResponseForDeviceRevocation,
  clearStoredDeviceSessionId,
  getDeviceSessionHeaders,
  getStoredDeviceSessionId,
  resolveApiUrl,
  setStoredDeviceSessionId,
} from './apiClient';

export type DeviceType = 'mobile' | 'tablet' | 'desktop' | 'unknown';

export interface ActiveDeviceSession {
  deviceSessionId: string;
  deviceName: string;
  deviceType: DeviceType;
  browserName: string;
  status: 'active' | 'revoked' | 'logged_out';
  createdAt: string;
  lastActiveAt: string;
  isCurrent: boolean;
}

export interface DeviceLimitActiveSummary {
  deviceName: string;
  deviceType: string;
  browserName: string;
  lastActiveAt: string;
}

export interface DeviceLimitState {
  exceeded: boolean;
  maxDevices: number;
  message: string;
  activeDevices: DeviceLimitActiveSummary[];
}

function generateRandomSessionId(): string {
  const randomBytes = new Uint8Array(18);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(randomBytes);
  } else {
    for (let i = 0; i < randomBytes.length; i += 1) {
      randomBytes[i] = Math.floor(Math.random() * 256);
    }
  }
  const hex = Array.from(randomBytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return `ds_${hex}`;
}

export function getOrCreateDeviceSessionId(uid: string): string {
  const existing = getStoredDeviceSessionId(uid);
  if (existing && /^[a-zA-Z0-9_-]{16,96}$/.test(existing)) {
    return existing;
  }
  const fresh = generateRandomSessionId();
  setStoredDeviceSessionId(uid, fresh);
  return fresh;
}

export function detectDeviceMetadata(): {
  deviceName: string;
  deviceType: DeviceType;
  browserName: string;
} {
  if (typeof navigator === 'undefined') {
    return { deviceName: 'Unknown device', deviceType: 'unknown', browserName: 'Browser' };
  }
  const ua = navigator.userAgent || '';
  const isIPadOS =
    /iPad/i.test(ua) ||
    (navigator.platform === 'MacIntel' && typeof navigator.maxTouchPoints === 'number' && navigator.maxTouchPoints > 1);
  const isIPhone = /iPhone|iPod/i.test(ua);
  const isAndroid = /Android/i.test(ua);
  const isAndroidTablet = isAndroid && !/Mobile/i.test(ua);
  const isWindows = /Windows NT/i.test(ua);
  const isMac = /Macintosh|Mac OS X/i.test(ua) && !isIPadOS;
  const isLinux = /Linux/i.test(ua) && !isAndroid;

  const deviceType: DeviceType =
    isIPadOS || isAndroidTablet
      ? 'tablet'
      : isIPhone || isAndroid
        ? 'mobile'
        : isWindows || isMac || isLinux
          ? 'desktop'
          : 'unknown';

  const platformName = isIPadOS
    ? 'iPad'
    : isIPhone
      ? 'iPhone'
      : isAndroidTablet
        ? 'Android Tablet'
        : isAndroid
          ? 'Android Phone'
          : isWindows
            ? 'Windows PC'
            : isMac
              ? 'Mac'
              : isLinux
                ? 'Linux PC'
                : 'Device';

  const browserName = /Edg\//i.test(ua)
    ? 'Edge'
    : /Chrome\//i.test(ua) && !/Edg\//i.test(ua)
      ? 'Chrome'
      : /Firefox\//i.test(ua)
        ? 'Firefox'
        : /Safari\//i.test(ua) && !/Chrome\//i.test(ua)
          ? 'Safari'
          : 'Browser';

  const isStandalone =
    typeof window !== 'undefined' &&
    (window.matchMedia?.('(display-mode: standalone)').matches === true ||
      (navigator as Navigator & { standalone?: boolean }).standalone === true);

  return {
    deviceName: `${platformName} · ${browserName}${isStandalone ? ' (App)' : ''}`,
    deviceType,
    browserName,
  };
}

const DEVICE_SESSION_ID_RE = /^[a-zA-Z0-9_-]{16,96}$/;

export function isValidDeviceSessionClaim(raw: unknown): raw is string {
  return typeof raw === 'string' && DEVICE_SESSION_ID_RE.test(raw.trim());
}

export type DeviceSessionRegistrationResult =
  | {
      ok: true;
      sessionId: string;
      maxDevices: number;
      activeCount: number;
      firestoreSynced?: boolean;
      customToken?: string | null;
    }
  | {
      ok: false;
      code: string;
      message: string;
      httpStatus?: number;
      maxDevices?: number;
      activeDevices?: DeviceLimitActiveSummary[];
    };

export type DeviceSessionVerificationOutcome =
  | { state: 'verified'; sessionId: string }
  | { state: 'upgrade_needed'; sessionId: string; customToken: string }
  | {
      state: 'limit_exceeded';
      code: 'DEVICE_LIMIT_EXCEEDED';
      message: string;
      maxDevices: number;
      activeDevices: DeviceLimitActiveSummary[];
    }
  | { state: 'revoked'; code: string; message: string }
  | {
      state: 'error';
      code: string;
      httpStatus?: number;
      message: string;
      retryable: true;
    };

/**
 * Classifies client-side exceptions thrown during device-session registration
 * without exposing tokens, secrets, or raw internal stack details.
 */
export function classifyDeviceSessionRequestError(err: unknown): {
  code: 'DEVICE_SESSION_TIMEOUT' | 'DEVICE_SESSION_NETWORK_ERROR' | 'DEVICE_SESSION_CLIENT_ERROR';
  message: string;
} {
  const name = err instanceof Error ? err.name : '';
  if (name === 'AbortError' || name === 'TimeoutError') {
    return {
      code: 'DEVICE_SESSION_TIMEOUT',
      message: 'The device verification request timed out. Please retry.',
    };
  }
  if (err instanceof TypeError) {
    return {
      code: 'DEVICE_SESSION_NETWORK_ERROR',
      message:
        'Unable to reach the device verification service. Please check your connection and retry.',
    };
  }
  return {
    code: 'DEVICE_SESSION_CLIENT_ERROR',
    message: 'Unable to complete device verification in this browser. Please retry or sign in again.',
  };
}

/**
 * Pure state machine deciding whether the current Firebase session is verified
 * for protected Firestore reads/writes requiring `hasActiveDeviceSession()`.
 * Never treats registration failures, missing Firestore sync, missing custom
 * tokens, or failed token upgrades as ready.
 */
export function evaluateDeviceSessionVerification(input: {
  reg: DeviceSessionRegistrationResult | null;
  regErrorCode?: string;
  regErrorMessage?: string;
  boundClaimSessionId?: string | null;
  customTokenUpgradeFailed?: boolean;
  attemptAlreadyMade?: boolean;
}): DeviceSessionVerificationOutcome {
  const {
    reg,
    regErrorCode,
    regErrorMessage,
    boundClaimSessionId,
    customTokenUpgradeFailed,
    attemptAlreadyMade,
  } = input;

  if (!reg) {
    return {
      state: 'error',
      code: regErrorCode || 'DEVICE_SESSION_NETWORK_ERROR',
      message:
        regErrorMessage ||
        'Unable to verify this device session right now. Please check your connection and retry.',
      retryable: true,
    };
  }

  if (!reg.ok) {
    if (reg.code === 'DEVICE_LIMIT_EXCEEDED') {
      return {
        state: 'limit_exceeded',
        code: 'DEVICE_LIMIT_EXCEEDED',
        message: reg.message,
        maxDevices: reg.maxDevices || 2,
        activeDevices: reg.activeDevices || [],
      };
    }
    if (reg.code === 'DEVICE_SESSION_REVOKED' || reg.code === 'DEVICE_SESSION_INACTIVE') {
      return {
        state: 'revoked',
        code: reg.code,
        message: reg.message,
      };
    }
    return {
      state: 'error',
      code: reg.code || 'DEVICE_SESSION_ERROR',
      httpStatus: reg.httpStatus,
      message:
        reg.message ||
        'Unable to verify this device session right now. Please retry or sign in again.',
      retryable: true,
    };
  }

  // Explicitly fail when backend reports the Firestore deviceSessions mirror write failed.
  // Undefined is tolerated for backward compatibility with older deployed API Workers.
  if (reg.firestoreSynced === false) {
    return {
      state: 'error',
      code: 'DEVICE_SESSION_SYNC_FAILED',
      message:
        'Your device session could not be synced to the database yet. Please retry in a moment.',
      retryable: true,
    };
  }

  const safeBoundClaim =
    typeof boundClaimSessionId === 'string' && isValidDeviceSessionClaim(boundClaimSessionId)
      ? boundClaimSessionId.trim()
      : '';

  if (safeBoundClaim && safeBoundClaim === reg.sessionId) {
    return { state: 'verified', sessionId: reg.sessionId };
  }

  if (customTokenUpgradeFailed) {
    return {
      state: 'error',
      code: 'DEVICE_SESSION_UPGRADE_FAILED',
      message:
        'Unable to finish securing this device session. Please retry or sign out and sign in again.',
      retryable: true,
    };
  }

  if (reg.customToken && !attemptAlreadyMade) {
    return {
      state: 'upgrade_needed',
      sessionId: reg.sessionId,
      customToken: reg.customToken,
    };
  }

  return {
    state: 'error',
    code: 'DEVICE_SESSION_CLAIM_MISSING',
    message:
      'Your sign-in session is missing device verification. Please retry or sign out and sign in again.',
    retryable: true,
  };
}

export async function registerDeviceSessionForUser(
  uid: string,
  token: string,
  boundClaimSessionId?: string | null
): Promise<DeviceSessionRegistrationResult> {
  const safeBoundClaim =
    typeof boundClaimSessionId === 'string' && DEVICE_SESSION_ID_RE.test(boundClaimSessionId.trim())
      ? boundClaimSessionId.trim()
      : '';
  // Prefer the Firebase ID token's authoritative signed deviceSessionId claim when present so
  // cleared or stale localStorage never creates a mismatched random ID that breaks API auth.
  const sessionId = safeBoundClaim || getOrCreateDeviceSessionId(uid);
  const meta = detectDeviceMetadata();

  const attempt = async (candidateId: string) => {
    const res = await apiFetch(resolveApiUrl('/api/auth/devices/register'), {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'X-Device-Session-Id': candidateId,
      },
      body: JSON.stringify({
        deviceSessionId: candidateId,
        ...meta,
      }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      code?: string;
      error?: string;
      maxDevices?: number;
      activeCount?: number;
      firestoreSynced?: boolean;
      customToken?: string | null;
      activeDevices?: DeviceLimitActiveSummary[];
    };
    return { res, data };
  };

  const { res, data } = await attempt(sessionId);

  // If this session ID was previously revoked, clear it immediately and
  // require fresh explicit sign-in (checked atomically against the 2-device limit on the backend).
  if (!res.ok && data.code === 'DEVICE_SESSION_REVOKED') {
    clearStoredDeviceSessionId(uid);
    return {
      ok: false,
      code: 'DEVICE_SESSION_REVOKED',
      httpStatus: res.status,
      message:
        data.error || 'This device was signed out from another session. Please sign in again.',
    };
  }

  if (res.ok && data.ok) {
    setStoredDeviceSessionId(uid, sessionId);
    return {
      ok: true,
      sessionId,
      maxDevices: Number(data.maxDevices || 2),
      activeCount: Number(data.activeCount || 1),
      ...(typeof data.firestoreSynced === 'boolean'
        ? { firestoreSynced: data.firestoreSynced }
        : {}),
      customToken: typeof data.customToken === 'string' && data.customToken.trim() ? data.customToken : null,
    };
  }

  return {
    ok: false,
    code: data.code || 'DEVICE_SESSION_ERROR',
    httpStatus: res.status,
    message: data.error || 'Unable to verify device limit.',
    maxDevices: data.maxDevices,
    activeDevices: data.activeDevices,
  };
}

export async function fetchActiveDeviceSessions(): Promise<{
  maxDevices: number;
  devices: ActiveDeviceSession[];
}> {
  const user = auth.currentUser;
  if (!user) throw new Error('Please sign in first.');
  const token = await user.getIdToken();
  const res = await apiFetch(resolveApiUrl('/api/auth/devices'), {
    headers: {
      Authorization: `Bearer ${token}`,
      ...getDeviceSessionHeaders(user.uid),
    },
  });
  const data = (await res.json().catch(() => ({}))) as {
    maxDevices?: number;
    devices?: ActiveDeviceSession[];
    error?: string;
    code?: string;
  };
  if (!res.ok) {
    checkResponseForDeviceRevocation(res.status, data);
    throw new Error(data.error || 'Unable to load active devices.');
  }
  return {
    maxDevices: Number(data.maxDevices || 2),
    devices: Array.isArray(data.devices) ? data.devices : [],
  };
}

export async function revokeDeviceSessionRemote(targetSessionId: string): Promise<{
  ok: boolean;
  selfRevoked: boolean;
}> {
  const user = auth.currentUser;
  if (!user) throw new Error('Please sign in first.');
  const token = await user.getIdToken();
  const res = await apiFetch(
    resolveApiUrl(`/api/auth/devices/${encodeURIComponent(targetSessionId)}/revoke`),
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        ...getDeviceSessionHeaders(user.uid),
      },
    }
  );
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    selfRevoked?: boolean;
    error?: string;
    code?: string;
  };
  if (!res.ok) {
    checkResponseForDeviceRevocation(res.status, data);
    throw new Error(data.error || 'Unable to sign out that device.');
  }
  return { ok: Boolean(data.ok), selfRevoked: Boolean(data.selfRevoked) };
}

export async function sendDeviceSessionHeartbeat(uid: string): Promise<void> {
  const user = auth.currentUser;
  if (!user || user.uid !== uid) return;
  const sessionId = getStoredDeviceSessionId(uid);
  if (!sessionId) return;
  const token = await user.getIdToken().catch(() => '');
  if (!token) return;
  const res = await apiFetch(resolveApiUrl('/api/auth/devices/heartbeat'), {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      'X-Device-Session-Id': sessionId,
    },
    body: JSON.stringify({ deviceSessionId: sessionId }),
  }).catch(() => null);
  if (res && !res.ok) {
    const data = await res.json().catch(() => null);
    checkResponseForDeviceRevocation(res.status, data);
  }
}

export async function logoutCurrentDeviceSessionOnServer(uid: string): Promise<void> {
  const sessionId = getStoredDeviceSessionId(uid);
  const user = auth.currentUser;
  if (user && sessionId) {
    const token = await user.getIdToken().catch(() => '');
    if (token) {
      await apiFetch(resolveApiUrl('/api/auth/devices/logout'), {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          'X-Device-Session-Id': sessionId,
        },
        body: JSON.stringify({ deviceSessionId: sessionId }),
      }).catch(() => {});
    }
  }
  clearStoredDeviceSessionId(uid);
}

export interface AdminUserDeviceSession {
  deviceSessionId: string;
  deviceName: string;
  deviceType: DeviceType;
  browserName: string;
  status: 'active' | 'revoked' | 'logged_out';
  createdAt: string;
  lastActiveAt: string;
  revokedAt: string | null;
  isCurrentAdminSession: boolean;
}

export interface AdminUserDevicesResponse {
  ok: true;
  userId: string;
  maxDevices: number;
  totalDevices: number;
  activeCount: number;
  revokedCount: number;
  devices: AdminUserDeviceSession[];
}

export async function fetchAdminUserDevices(userId: string): Promise<AdminUserDevicesResponse> {
  const user = auth.currentUser;
  if (!user) throw new Error('Please sign in first.');
  const token = await user.getIdToken();
  const res = await apiFetch(
    resolveApiUrl(`/api/admin/users/${encodeURIComponent(userId)}/devices`),
    {
      headers: {
        Authorization: `Bearer ${token}`,
        ...getDeviceSessionHeaders(user.uid),
      },
    }
  );
  const data = (await res.json().catch(() => ({}))) as Partial<AdminUserDevicesResponse> & {
    error?: string;
    code?: string;
  };
  if (!res.ok) {
    checkResponseForDeviceRevocation(res.status, data);
    throw new Error(data.error || 'Unable to load student devices.');
  }
  return {
    ok: true,
    userId: data.userId || userId,
    maxDevices: Number(data.maxDevices || 2),
    totalDevices: Number(data.totalDevices ?? (Array.isArray(data.devices) ? data.devices.length : 0)),
    activeCount: Number(
      data.activeCount ??
        (Array.isArray(data.devices) ? data.devices.filter((d) => d.status === 'active').length : 0)
    ),
    revokedCount: Number(
      data.revokedCount ??
        (Array.isArray(data.devices) ? data.devices.filter((d) => d.status === 'revoked').length : 0)
    ),
    devices: Array.isArray(data.devices) ? data.devices : [],
  };
}

export async function revokeAdminUserDevice(
  userId: string,
  targetSessionId: string
): Promise<{
  ok: true;
  revokedSessionId: string;
  session: Omit<AdminUserDeviceSession, 'isCurrentAdminSession'>;
}> {
  const user = auth.currentUser;
  if (!user) throw new Error('Please sign in first.');
  const token = await user.getIdToken();
  const res = await apiFetch(
    resolveApiUrl(
      `/api/admin/users/${encodeURIComponent(userId)}/devices/${encodeURIComponent(targetSessionId)}/revoke`
    ),
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        ...getDeviceSessionHeaders(user.uid),
      },
    }
  );
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    revokedSessionId?: string;
    session?: Omit<AdminUserDeviceSession, 'isCurrentAdminSession'>;
    error?: string;
    code?: string;
  };
  if (!res.ok || !data.ok || !data.session) {
    checkResponseForDeviceRevocation(res.status, data);
    throw new Error(data.error || 'Unable to sign out student device.');
  }
  return {
    ok: true,
    revokedSessionId: data.revokedSessionId || targetSessionId,
    session: data.session,
  };
}
