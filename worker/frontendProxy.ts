import type { Fetcher } from '@cloudflare/workers-types';

export interface FrontendProxyEnv {
  ASSETS: Fetcher;
}

export const FIREBASE_AUTH_ORIGIN = 'https://gen-lang-client-0307998828.firebaseapp.com';
const FIREBASE_AUTH_HOST = 'gen-lang-client-0307998828.firebaseapp.com';
const UPSTREAM_TIMEOUT_MS = 15_000;

const ALLOWED_PROXY_METHODS = new Set(['GET', 'HEAD', 'POST']);
const STRIPPED_REQUEST_HEADERS = new Set([
  'host',
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'upgrade',
  'transfer-encoding',
  'content-length',
]);
const STRIPPED_RESPONSE_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'upgrade',
  'transfer-encoding',
]);

export function isAllowedFirebaseAuthPath(pathname: string, method: string): boolean {
  const upperMethod = method.toUpperCase();
  if (!ALLOWED_PROXY_METHODS.has(upperMethod)) return false;
  if (!pathname.startsWith('/')) return false;
  if (pathname.startsWith('//') || pathname.includes('//')) return false;
  if (pathname.includes('..') || pathname.includes('\\')) return false;
  if (/[\u0000-\u001F\u007F]/.test(pathname)) return false;

  let decoded = pathname;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return false;
  }
  if (decoded.includes('..') || decoded.includes('\\') || decoded.includes('//')) return false;
  if (/[\u0000-\u001F\u007F]/.test(decoded)) return false;

  if (pathname.startsWith('/__/auth/')) return true;
  if (pathname === '/__/firebase/init.json' && (upperMethod === 'GET' || upperMethod === 'HEAD')) {
    return true;
  }
  return false;
}

export function buildUpstreamHeaders(incoming: Headers, frontendHost: string): Headers {
  const out = new Headers();
  incoming.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (STRIPPED_REQUEST_HEADERS.has(lower) || lower.startsWith('cf-')) return;
    out.set(key, value);
  });
  out.set('Host', FIREBASE_AUTH_HOST);
  out.set('X-Forwarded-Proto', 'https');
  if (frontendHost) {
    out.set('X-Forwarded-Host', frontendHost);
  }
  return out;
}

export function buildProxyResponseHeaders(upstreamHeaders: Headers): Headers {
  const out = new Headers();
  upstreamHeaders.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (STRIPPED_RESPONSE_HEADERS.has(lower)) return;
    if (lower === 'set-cookie') return;
    if (lower === 'cache-control' || lower === 'pragma' || lower === 'expires') return;
    out.set(key, value);
  });

  // Preserve multiple Set-Cookie headers intact for OAuth session state
  const getSetCookie = (upstreamHeaders as Headers & { getSetCookie?: () => string[] }).getSetCookie;
  if (typeof getSetCookie === 'function') {
    for (const cookie of getSetCookie.call(upstreamHeaders)) {
      out.append('Set-Cookie', cookie);
    }
  } else {
    const singleCookie = upstreamHeaders.get('set-cookie');
    if (singleCookie) {
      out.append('Set-Cookie', singleCookie);
    }
  }

  // Never allow browser/CDN caching of OAuth handler responses or auth tokens
  out.set('Cache-Control', 'no-store, no-cache, must-revalidate');
  out.set('Pragma', 'no-cache');
  out.set('Expires', '0');
  out.set('X-Content-Type-Options', 'nosniff');
  return out;
}

function buildErrorResponse(status: number, message: string): Response {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store, no-cache, must-revalidate',
      Pragma: 'no-cache',
      Expires: '0',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

export default {
  async fetch(request: Request, env: FrontendProxyEnv): Promise<Response> {
    const url = new URL(request.url);

    if (isAllowedFirebaseAuthPath(url.pathname, request.method)) {
      const targetUrl = new URL(`${url.pathname}${url.search}`, FIREBASE_AUTH_ORIGIN);
      // Enforce strict origin lock — never forward to any external host
      if (targetUrl.origin !== FIREBASE_AUTH_ORIGIN) {
        return buildErrorResponse(400, 'Invalid authentication proxy target.');
      }

      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);

      try {
        const upstreamRequest = new Request(targetUrl.toString(), {
          method: request.method,
          headers: buildUpstreamHeaders(request.headers, url.host),
          body: request.method === 'GET' || request.method === 'HEAD' ? undefined : request.body,
          redirect: 'manual',
          signal: controller.signal,
        });

        const upstream = await fetch(upstreamRequest);
        return new Response(upstream.body, {
          status: upstream.status,
          statusText: upstream.statusText,
          headers: buildProxyResponseHeaders(upstream.headers),
        });
      } catch (err) {
        const isTimeout =
          err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError');
        return buildErrorResponse(
          isTimeout ? 504 : 502,
          isTimeout
            ? 'Authentication proxy timed out waiting for Firebase Auth upstream.'
            : 'Authentication proxy could not reach Firebase Auth upstream.'
        );
      } finally {
        clearTimeout(timeoutId);
      }
    }

    const assetResponse = await (env.ASSETS.fetch(
      request as unknown as Parameters<Fetcher['fetch']>[0]
    ) as unknown as Promise<Response>);

    const contentType = (assetResponse.headers.get('content-type') || '').toLowerCase();
    const shouldDisableCache =
      contentType.includes('text/html') ||
      url.pathname === '/version.json' ||
      url.pathname === '/service-worker.js' ||
      url.pathname === '/manifest.webmanifest';

    if (!shouldDisableCache) {
      return assetResponse;
    }

    const freshHeaders = new Headers(assetResponse.headers);
    freshHeaders.set('Cache-Control', 'no-store, no-cache, must-revalidate');
    freshHeaders.set('Pragma', 'no-cache');
    freshHeaders.set('Expires', '0');
    return new Response(assetResponse.body, {
      status: assetResponse.status,
      statusText: assetResponse.statusText,
      headers: freshHeaders,
    });
  },
};
