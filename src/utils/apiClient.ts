/**
 * Returns true when the app is running inside a Google AI Studio Preview host
 * (`ais-dev-*.run.app` or `ais-pre-*.run.app`), where backend API requests must
 * always target the paired same-origin Express server instead of Production.
 */
export function isAiStudioPreviewHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase();
  return (
    host.endsWith('.run.app') &&
    (host.startsWith('ais-dev-') || host.startsWith('ais-pre-'))
  );
}

/**
 * Returns the configured cross-origin API base URL (without trailing slash),
 * or `''` when using same-origin requests (always `''` on AI Studio Preview).
 */
export function getApiBaseUrl(): string {
  if (typeof window !== 'undefined' && isAiStudioPreviewHost(window.location.hostname)) {
    return '';
  }
  return (import.meta.env.VITE_API_BASE_URL || '').trim().replace(/\/+$/, '');
}

/**
 * Resolves backend API paths against an optional `VITE_API_BASE_URL`.
 *
 * Defaults to `''` so existing same-origin `/api/...` requests continue working
 * unchanged on local dev, AI Studio preview, and Cloudflare `/api/*` route bindings.
 * Already-absolute `http://` / `https://` URLs are returned unchanged.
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
