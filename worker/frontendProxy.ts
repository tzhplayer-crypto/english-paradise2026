import type { Fetcher } from '@cloudflare/workers-types';

export interface FrontendProxyEnv {
  ASSETS: Fetcher;
}

const FIREBASE_AUTH_ORIGIN = 'https://gen-lang-client-0307998828.firebaseapp.com';
const FIREBASE_AUTH_HOST = 'gen-lang-client-0307998828.firebaseapp.com';

const ALLOWED_PROXY_METHODS = new Set(['GET', 'HEAD', 'POST']);
const STRIPPED_REQUEST_HEADERS = new Set([
  'host',
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'content-length',
]);

function isAllowedFirebaseAuthPath(pathname: string, method: string): boolean {
  if (!ALLOWED_PROXY_METHODS.has(method.toUpperCase())) return false;
  if (pathname.includes('..') || pathname.includes('\\')) return false;
  if (pathname.startsWith('/__/auth/')) return true;
  if (pathname === '/__/firebase/init.json' && (method === 'GET' || method === 'HEAD')) {
    return true;
  }
  return false;
}

function buildUpstreamHeaders(incoming: Headers, frontendHost: string): Headers {
  const out = new Headers();
  incoming.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (STRIPPED_REQUEST_HEADERS.has(lower) || lower.startsWith('cf-')) return;
    out.set(key, value);
  });
  out.set('Host', FIREBASE_AUTH_HOST);
  if (frontendHost) {
    out.set('X-Forwarded-Host', frontendHost);
  }
  return out;
}

export default {
  async fetch(request: Request, env: FrontendProxyEnv): Promise<Response> {
    const url = new URL(request.url);

    if (isAllowedFirebaseAuthPath(url.pathname, request.method)) {
      const targetUrl = new URL(`${url.pathname}${url.search}`, FIREBASE_AUTH_ORIGIN);
      const upstreamRequest = new Request(targetUrl.toString(), {
        method: request.method,
        headers: buildUpstreamHeaders(request.headers, url.host),
        body: request.method === 'GET' || request.method === 'HEAD' ? undefined : request.body,
        redirect: 'manual',
      });

      try {
        const upstream = await fetch(upstreamRequest);
        return new Response(upstream.body, {
          status: upstream.status,
          statusText: upstream.statusText,
          headers: upstream.headers,
        });
      } catch {
        return new Response(
          JSON.stringify({
            error: 'Authentication proxy could not reach Firebase Auth upstream.',
          }),
          {
            status: 502,
            headers: {
              'Content-Type': 'application/json; charset=utf-8',
              'Cache-Control': 'no-store',
            },
          }
        );
      }
    }

    return env.ASSETS.fetch(request as unknown as Parameters<Fetcher['fetch']>[0]) as unknown as Promise<Response>;
  },
};
