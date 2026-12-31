export const PRODUCTION_API_BASE_URL = 'https://english-paradise-api.tzhplayer6.workers.dev';
export const FRONTEND_APP_ORIGIN = 'https://english-paradise.tzhplayer6.workers.dev';

/**
 * Normalizes a configured API base URL by trimming whitespace, removing trailing
 * slashes, and stripping a single trailing `/api` segment to prevent duplicate
 * `/api/api/...` paths when joined with `/api/...` routes.
 *
 * Also corrects a known misconfiguration where `VITE_API_BASE_URL` points to the
 * frontend static-asset Worker (`english-paradise.tzhplayer6.workers.dev`), which
 * does not serve `/api/*` routes or CORS headers, to the real API Worker.
 */
export function normalizeApiBaseUrl(raw?: string): string {
  const trimmed = (raw || '').trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  const withoutApi = trimmed.replace(/\/api$/i, '');
  try {
    const parsed = new URL(withoutApi);
    if (parsed.origin.toLowerCase() === FRONTEND_APP_ORIGIN) {
      return PRODUCTION_API_BASE_URL;
    }
  } catch {
    // Preserve relative or non-URL values unchanged.
  }
  return withoutApi;
}

/**
 * Returns true when the app is running inside a Google AI Studio Preview host
 * (`ais-dev-*.run.app` or `ais-pre-*.run.app`).
 */
export function isAiStudioPreviewHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase();
  return (
    host.endsWith('.run.app') &&
    (host.startsWith('ais-dev-') || host.startsWith('ais-pre-'))
  );
}

/**
 * Returns the configured API base URL (without trailing slash or trailing `/api`).
 * - Always honors an explicit `import.meta.env.VITE_API_BASE_URL` when set.
 * - On Google AI Studio Preview hosts (`ais-dev-*.run.app` / `ais-pre-*.run.app`),
 *   defaults to the Cloudflare API Worker (`PRODUCTION_API_BASE_URL`) because the
 *   local Express preview server does not host all Worker routes (such as
 *   `/api/auth/devices/register`).
 * - On local development hosts with no `VITE_API_BASE_URL`, returns `''` so
 *   requests stay same-origin (`/api/...`).
 */
export function getApiBaseUrl(): string {
  const envApiBase =
    typeof import.meta !== 'undefined' && import.meta.env
      ? (import.meta.env.VITE_API_BASE_URL as string | undefined)
      : '';
  const configured = normalizeApiBaseUrl(envApiBase);
  if (configured) {
    return configured;
  }
  if (typeof window !== 'undefined' && isAiStudioPreviewHost(window.location.hostname)) {
    return PRODUCTION_API_BASE_URL;
  }
  return '';
}

/**
 * Resolves backend API paths against the active API base URL while avoiding
 * duplicate `/api` path segments. Already-absolute `http://` / `https://` URLs
 * are returned unchanged.
 */
export function resolveApiUrl(path: string): string {
  const trimmed = (path || '').trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  const normalizedPath = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  const rawBase = getApiBaseUrl();
  if (!rawBase) return normalizedPath;
  return `${rawBase}${normalizedPath}`;
}

/**
 * Returns true when a pathname belongs to a backend-served media endpoint.
 */
export function isBackendMediaPath(pathname: string): boolean {
  return (
    pathname.startsWith('/api/media/') ||
    pathname.startsWith('/api/private/') ||
    pathname.startsWith('/uploads/')
  );
}

/**
 * Resolves relative backend media paths (`/api/media/access`, `/api/private/*`,
 * `/uploads/public/*`, `/uploads/avatars/*`, etc.) against `VITE_API_BASE_URL`
 * while preserving existing behavior when `VITE_API_BASE_URL` is empty.
 */
export function resolveMediaUrl(url?: string): string {
  if (!url) return '';
  const trimmed = url.trim();
  if (!trimmed) return '';
  if (isBackendMediaPath(trimmed)) {
    return resolveApiUrl(trimmed);
  }
  return trimmed;
}

/**
 * Returns true if `url` points to a backend `/api/private/*` endpoint on either
 * the current origin or the configured `VITE_API_BASE_URL` origin, ensuring
 * Firebase Bearer tokens are sent cross-origin ONLY to our own backend.
 */
export function isBackendProtectedApiUrl(url: string): boolean {
  const trimmed = (url || '').trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('/api/private/') || trimmed.startsWith('/api/')) {
    return true;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    if (!parsed.pathname.startsWith('/api/private/')) return false;

    const base = getApiBaseUrl();
    const apiOrigin = base ? new URL(base).origin : '';
    const currentOrigin = typeof window !== 'undefined' ? window.location.origin : '';
    return Boolean(
      (apiOrigin && parsed.origin === apiOrigin) ||
        (currentOrigin && parsed.origin === currentOrigin)
    );
  } catch {
    return false;
  }
}

export const DEVICE_SESSION_STORAGE_PREFIX = 'ep_device_session_id:';
export const DEVICE_SESSION_REVOKED_EVENT = 'ep:device-session-revoked';

export function getStoredDeviceSessionId(uid?: string | null): string {
  if (!uid || typeof window === 'undefined') return '';
  try {
    return (window.localStorage.getItem(`${DEVICE_SESSION_STORAGE_PREFIX}${uid}`) || '').trim();
  } catch {
    return '';
  }
}

export function setStoredDeviceSessionId(uid: string, sessionId: string): void {
  if (!uid || typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(`${DEVICE_SESSION_STORAGE_PREFIX}${uid}`, sessionId);
  } catch {
    // Non-fatal in private browsing contexts
  }
}

export function clearStoredDeviceSessionId(uid?: string | null): void {
  if (!uid || typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(`${DEVICE_SESSION_STORAGE_PREFIX}${uid}`);
  } catch {
    // Non-fatal
  }
}

export function getDeviceSessionHeaders(uid?: string | null): Record<string, string> {
  const sessionId = getStoredDeviceSessionId(uid);
  return sessionId ? { 'X-Device-Session-Id': sessionId } : {};
}

export function notifyDeviceSessionRevoked(message?: string, code = 'DEVICE_SESSION_REVOKED'): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent(DEVICE_SESSION_REVOKED_EVENT, {
      detail: { code, message: message || 'This device was signed out from another session.' },
    })
  );
}

/**
 * Checks a JSON API response payload for server-enforced device revocation
 * and dispatches the global revocation event when detected.
 */
export function checkResponseForDeviceRevocation(status: number, data: unknown): boolean {
  if (status !== 401 && status !== 403) return false;
  const payload = data as { code?: string; error?: string } | null;
  if (payload?.code === 'DEVICE_SESSION_REVOKED' || payload?.code === 'DEVICE_SESSION_INACTIVE') {
    notifyDeviceSessionRevoked(payload.error, payload.code);
    return true;
  }
  return false;
}

let activeUidProvider: () => string | null = () => null;
let fetchInterceptorInstalled = false;
let capturedNativeFetch: typeof fetch | null = null;

export function setActiveDeviceSessionUidProvider(fn: () => string | null): void {
  activeUidProvider = fn;
}

function isOurBackendApiEndpoint(rawUrl: string): boolean {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('/api/')) return true;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    if (!parsed.pathname.startsWith('/api/')) return false;
    const base = getApiBaseUrl();
    const apiOrigin = base ? new URL(base).origin : '';
    const currentOrigin = typeof window !== 'undefined' ? window.location.origin : '';
    return Boolean(
      (apiOrigin && parsed.origin === apiOrigin) ||
        (currentOrigin && parsed.origin === currentOrigin)
    );
  } catch {
    return false;
  }
}

function getBaseFetch(): typeof fetch {
  if (capturedNativeFetch) return capturedNativeFetch;
  if (typeof window !== 'undefined' && typeof window.fetch === 'function') {
    return window.fetch.bind(window);
  }
  return globalThis.fetch.bind(globalThis);
}

/**
 * Wrapper around `fetch` that:
 * 1. Attaches `X-Device-Session-Id` ONLY to authenticated `/api/*` requests targeting our own backend.
 * 2. Detects `DEVICE_SESSION_REVOKED` / `DEVICE_SESSION_INACTIVE` responses and notifies AppContext immediately.
 * Works reliably even in sandboxed/preview environments where `window.fetch` is a read-only getter.
 */
export async function apiFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const baseFetch = getBaseFetch();
  const urlStr =
    typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.toString()
        : input.url;

  if (!isOurBackendApiEndpoint(urlStr)) {
    return baseFetch(input, init);
  }

  const headers = new Headers(
    init?.headers ?? (input instanceof Request ? input.headers : undefined)
  );
  const hasAuth = headers.has('Authorization');
  if (hasAuth && !headers.has('X-Device-Session-Id')) {
    const uid = activeUidProvider();
    const sessionId = getStoredDeviceSessionId(uid);
    if (sessionId) {
      headers.set('X-Device-Session-Id', sessionId);
    }
  }

  const nextInit: RequestInit = hasAuth ? { ...(init || {}), headers } : init || {};
  const response = await baseFetch(input, nextInit);

  if (hasAuth && (response.status === 401 || response.status === 403)) {
    const contentType = response.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      void response
        .clone()
        .json()
        .then((body) => {
          checkResponseForDeviceRevocation(response.status, body);
        })
        .catch(() => {});
    }
  }

  return response;
}

/**
 * Installs a single idempotent fetch wrapper on `window.fetch` when the host
 * environment permits redefining it. Safely no-ops if `window.fetch` is a
 * non-configurable or getter-only property (in which case direct `apiFetch`
 * calls still enforce device session headers and revocation detection).
 */
export function installDeviceSessionFetchInterceptor(): void {
  if (fetchInterceptorInstalled || typeof window === 'undefined' || typeof window.fetch !== 'function') {
    return;
  }
  fetchInterceptorInstalled = true;
  capturedNativeFetch = window.fetch.bind(window);

  try {
    const descriptor = Object.getOwnPropertyDescriptor(window, 'fetch');
    if (descriptor && !descriptor.configurable && !descriptor.writable) {
      return;
    }
    const wrappedFetch: typeof fetch = (input: RequestInfo | URL, init?: RequestInit) =>
      apiFetch(input, init);

    if (descriptor && !descriptor.writable) {
      Object.defineProperty(window, 'fetch', {
        value: wrappedFetch,
        configurable: true,
        writable: true,
      });
    } else if (!descriptor) {
      Object.defineProperty(window, 'fetch', {
        value: wrappedFetch,
        configurable: true,
        writable: true,
      });
    } else {
      window.fetch = wrappedFetch;
    }
  } catch {
    // Host environment exposes a read-only/getter-only window.fetch; rely on apiFetch() directly.
  }
}
