import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const PROD_API = 'https://english-paradise-api.tzhplayer6.workers.dev';

function withMockBrowser(locationObj, fn) {
  const prevWindow = globalThis.window;
  const prevNavigator = globalThis.navigator;
  const prevLocalStorage = globalThis.localStorage;
  const store = new Map();
  const mockLocalStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(String(k), String(v)),
    removeItem: (k) => store.delete(String(k)),
    clear: () => store.clear(),
  };
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      location: locationObj,
      localStorage: mockLocalStorage,
      matchMedia: () => ({ matches: false }),
      dispatchEvent: () => true,
    },
  });
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0.0.0 Safari/537.36' },
  });
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: mockLocalStorage,
  });

  const cleanup = () => {
    if (prevWindow === undefined) delete globalThis.window;
    else Object.defineProperty(globalThis, 'window', { configurable: true, value: prevWindow });
    if (prevNavigator === undefined) delete globalThis.navigator;
    else Object.defineProperty(globalThis, 'navigator', { configurable: true, value: prevNavigator });
    if (prevLocalStorage === undefined) delete globalThis.localStorage;
    else Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: prevLocalStorage });
  };

  try {
    const out = fn();
    if (out && typeof out.then === 'function') {
      return out.finally(cleanup);
    }
    cleanup();
    return out;
  } catch (err) {
    cleanup();
    throw err;
  }
}

test('AI Studio Preview hosts (ais-dev-* and ais-pre-*) resolve /api/* to the production Cloudflare API Worker without duplicate /api', async () => {
  const { getApiBaseUrl, resolveApiUrl, PRODUCTION_API_BASE_URL } = await import(
    `../src/utils/apiClient.ts?preview=${Date.now()}`
  );
  assert.equal(PRODUCTION_API_BASE_URL, PROD_API);

  for (const host of [
    'ais-dev-bfz3h372b46rdtp44f3dpg-685392778944.asia-east1.run.app',
    'ais-pre-bfz3h372b46rdtp44f3dpg-685392778944.asia-east1.run.app',
  ]) {
    withMockBrowser({ origin: `https://${host}`, hostname: host }, () => {
      assert.equal(getApiBaseUrl(), PROD_API);
      assert.equal(resolveApiUrl('/api/auth/devices/register'), `${PROD_API}/api/auth/devices/register`);
      assert.equal(resolveApiUrl('api/membership/status'), `${PROD_API}/api/membership/status`);
      assert.equal(resolveApiUrl('/api/auth/devices/register').includes('/api/api/'), false);
      assert.equal(resolveApiUrl('https://custom.example.com/api/ping'), 'https://custom.example.com/api/ping');
    });
  }
});

test('Local development without VITE_API_BASE_URL keeps same-origin relative /api/* paths', async () => {
  const { getApiBaseUrl, resolveApiUrl } = await import(
    `../src/utils/apiClient.ts?local=${Date.now()}`
  );
  withMockBrowser({ origin: 'http://localhost:3000', hostname: 'localhost' }, () => {
    assert.equal(getApiBaseUrl(), '');
    assert.equal(resolveApiUrl('/api/auth/devices/register'), '/api/auth/devices/register');
    assert.equal(resolveApiUrl('/api/membership/status'), '/api/membership/status');
  });
});

test('Production/vite.config.ts preserves explicit VITE_API_BASE_URL, defaults prod & Preview to Worker, and strips trailing /api', () => {
  const apiClientSrc = fs.readFileSync('src/utils/apiClient.ts', 'utf8');
  const viteConfigSrc = fs.readFileSync('vite.config.ts', 'utf8');

  // normalizeApiBaseUrl strips trailing slashes and a trailing /api segment
  assert.match(apiClientSrc, /replace\(\/\\\/api\$\/i,\s*''\)/);
  assert.match(apiClientSrc, /isAiStudioPreviewHost\(window\.location\.hostname\)/);
  assert.match(apiClientSrc, /return PRODUCTION_API_BASE_URL;/);

  // vite.config.ts must never force VITE_API_BASE_URL to '' in Preview/serve mode
  assert.equal(viteConfigSrc.includes("JSON.stringify('')"), false);
  assert.match(viteConfigSrc, /const PRODUCTION_API_BASE_URL = 'https:\/\/english-paradise-api\.tzhplayer6\.workers\.dev';/);
  assert.match(viteConfigSrc, /const isAiStudioServePreview = command === 'serve' && process\.env\.DISABLE_HMR === 'true';/);
  assert.match(viteConfigSrc, /replace\(\/\\\/api\$\/i,\s*''\)/);
});

test('POST /api/auth/devices/register from AI Studio Preview targets the Cloudflare API Worker with Auth and X-Device-Session-Id headers intact', async () => {
  const prevFetch = globalThis.fetch;
  const captured = [];
  globalThis.fetch = async (input, init = {}) => {
    const h = new Headers(init.headers || {});
    captured.push({
      url: String(input),
      method: init.method || 'GET',
      auth: h.get('Authorization'),
      sessionId: h.get('X-Device-Session-Id'),
    });
    return new Response(
      JSON.stringify({ ok: true, maxDevices: 2, activeCount: 1, firestoreSynced: true }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  };

  try {
    const host = 'ais-dev-bfz3h372b46rdtp44f3dpg-685392778944.asia-east1.run.app';
    await withMockBrowser({ origin: `https://${host}`, hostname: host }, async () => {
      const { registerDeviceSessionForUser } = await import(
        `../src/utils/deviceSessionClient.ts?regurl=${Date.now()}`
      );
      const claim = 'ds_preview_url_test_123456';
      const res = await registerDeviceSessionForUser('uid_preview_1', 'tok_preview_abc', claim);
      assert.equal(res.ok, true);
      assert.equal(captured.length, 1);
      assert.equal(captured[0].url, `${PROD_API}/api/auth/devices/register`);
      assert.equal(captured[0].method, 'POST');
      assert.equal(captured[0].auth, 'Bearer tok_preview_abc');
      assert.equal(captured[0].sessionId, claim);
    });
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test('Worker CORS allowlist from wrangler.jsonc permits exact AI Studio Preview, prod, and localhost origins while rejecting unrelated and arbitrary run.app origins', async () => {
  const { app } = await import('../worker/index.ts');
  const rawWrangler = fs.readFileSync('wrangler.jsonc', 'utf8').replace(/^\s*\/\/.*$/gm, '');
  const wranglerCfg = JSON.parse(rawWrangler);
  const env = {
    ...wranglerCfg.vars,
  };

  assert.equal(env.ALLOWED_ORIGINS.includes('*'), false, 'ALLOWED_ORIGINS must never contain wildcard *');

  const allowedOrigins = [
    'https://english-paradise.tzhplayer6.workers.dev',
    'http://localhost:3000',
    'http://localhost:5173',
    'https://ais-dev-bfz3h372b46rdtp44f3dpg-685392778944.asia-east1.run.app',
    'https://ais-pre-bfz3h372b46rdtp44f3dpg-685392778944.asia-east1.run.app',
  ];

  // 1 & 2 & 4. All exact allowed origins pass OPTIONS preflight with required headers & methods
  for (const origin of allowedOrigins) {
    const res = await app.request(
      'https://english-paradise-api.tzhplayer6.workers.dev/api/auth/devices/register',
      {
        method: 'OPTIONS',
        headers: {
          Origin: origin,
          'Access-Control-Request-Method': 'POST',
          'Access-Control-Request-Headers': 'Authorization, Content-Type, X-Device-Session-Id',
        },
      },
      env
    );
    assert.equal(res.status, 204, `Expected 204 OPTIONS for ${origin}`);
    assert.equal(res.headers.get('Access-Control-Allow-Origin'), origin);
    assert.notEqual(res.headers.get('Access-Control-Allow-Origin'), '*');
    assert.equal(res.headers.get('Access-Control-Allow-Credentials'), 'true');
    assert.equal(res.headers.get('Vary'), 'Origin');
    const methods = res.headers.get('Access-Control-Allow-Methods') || '';
    for (const m of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
      assert.ok(methods.includes(m), `Missing allowed method ${m}`);
    }
    const headers = res.headers.get('Access-Control-Allow-Headers') || '';
    for (const h of ['Authorization', 'Content-Type', 'X-Device-Session-Id']) {
      assert.ok(headers.includes(h), `Missing allowed header ${h}`);
    }

    // Actual request also echoes exact allowed origin
    const healthRes = await app.request(
      'https://english-paradise-api.tzhplayer6.workers.dev/api/health',
      { method: 'GET', headers: { Origin: origin } },
      env
    );
    assert.equal(healthRes.status, 200);
    assert.equal(healthRes.headers.get('Access-Control-Allow-Origin'), origin);
  }

  // 3. Unrelated origin and arbitrary *.run.app subdomain are rejected
  for (const badOrigin of [
    'https://evil.example.com',
    'https://other-app-123456.asia-east1.run.app',
    'https://ais-dev-other-project.asia-east1.run.app',
  ]) {
    const preflightRes = await app.request(
      'https://english-paradise-api.tzhplayer6.workers.dev/api/auth/devices/register',
      {
        method: 'OPTIONS',
        headers: {
          Origin: badOrigin,
          'Access-Control-Request-Method': 'POST',
          'Access-Control-Request-Headers': 'Authorization, Content-Type, X-Device-Session-Id',
        },
      },
      env
    );
    assert.equal(preflightRes.status, 403, `Expected 403 OPTIONS rejection for ${badOrigin}`);
    assert.equal(preflightRes.headers.get('Access-Control-Allow-Origin'), null);

    const getRes = await app.request(
      'https://english-paradise-api.tzhplayer6.workers.dev/api/health',
      { method: 'GET', headers: { Origin: badOrigin } },
      env
    );
    assert.equal(getRes.headers.get('Access-Control-Allow-Origin'), null);
  }
});

test('normalizeApiBaseUrl redirects misconfigured frontend Worker origin to API Worker while preserving valid URLs', async () => {
  const { normalizeApiBaseUrl, FRONTEND_APP_ORIGIN, PRODUCTION_API_BASE_URL } = await import(
    `../src/utils/apiClient.ts?norm=${Date.now()}`
  );

  assert.equal(FRONTEND_APP_ORIGIN, 'https://english-paradise.tzhplayer6.workers.dev');
  assert.equal(PRODUCTION_API_BASE_URL, PROD_API);

  // Known wrong frontend static-asset Worker origin must always map to the real API Worker
  assert.equal(normalizeApiBaseUrl('https://english-paradise.tzhplayer6.workers.dev'), PROD_API);
  assert.equal(normalizeApiBaseUrl('https://english-paradise.tzhplayer6.workers.dev/'), PROD_API);
  assert.equal(normalizeApiBaseUrl('https://english-paradise.tzhplayer6.workers.dev/api'), PROD_API);
  assert.equal(normalizeApiBaseUrl('https://ENGLISH-PARADISE.TZHPLAYER6.WORKERS.DEV/api/'), PROD_API);

  // Valid API URLs must remain untouched (except trailing slashes / single trailing /api)
  assert.equal(normalizeApiBaseUrl(PROD_API), PROD_API);
  assert.equal(normalizeApiBaseUrl(`${PROD_API}/api`), PROD_API);
  assert.equal(normalizeApiBaseUrl('http://localhost:8787'), 'http://localhost:8787');
  assert.equal(normalizeApiBaseUrl('http://localhost:8787/api/'), 'http://localhost:8787');
  assert.equal(normalizeApiBaseUrl('https://staging-api.example.com/api'), 'https://staging-api.example.com');
  assert.equal(normalizeApiBaseUrl(''), '');
});

test('vite.config.ts rewrites misconfigured frontend Worker VITE_API_BASE_URL to the API Worker', async () => {
  const prevApiBase = process.env.VITE_API_BASE_URL;
  const prevDisableHmr = process.env.DISABLE_HMR;
  const prevDirname = globalThis.__dirname;
  const prevWarn = console.warn;
  const warnings = [];
  console.warn = (...args) => warnings.push(args.join(' '));
  globalThis.__dirname = process.cwd();

  try {
    const configMod = await import(`../vite.config.ts?cfg=${Date.now()}`);
    const configFn = configMod.default;
    assert.equal(typeof configFn, 'function');

    // Misconfigured frontend Worker URL in AI Studio Preview
    process.env.VITE_API_BASE_URL = 'https://english-paradise.tzhplayer6.workers.dev';
    process.env.DISABLE_HMR = 'true';
    const previewCfg = configFn({ command: 'serve', mode: 'development' });
    assert.equal(
      previewCfg.define['import.meta.env.VITE_API_BASE_URL'],
      JSON.stringify(PROD_API)
    );
    assert.ok(warnings.some((w) => w.includes('frontend Worker')));

    // Explicit local API Worker URL is preserved
    warnings.length = 0;
    process.env.VITE_API_BASE_URL = 'http://localhost:8787/api';
    const localCfg = configFn({ command: 'serve', mode: 'development' });
    assert.equal(
      localCfg.define['import.meta.env.VITE_API_BASE_URL'],
      JSON.stringify('http://localhost:8787')
    );
    assert.equal(warnings.length, 0);

    // Unset VITE_API_BASE_URL in AI Studio Preview defaults to the API Worker
    delete process.env.VITE_API_BASE_URL;
    process.env.DISABLE_HMR = 'true';
    const defaultPreviewCfg = configFn({ command: 'serve', mode: 'development' });
    assert.equal(
      defaultPreviewCfg.define['import.meta.env.VITE_API_BASE_URL'],
      JSON.stringify(PROD_API)
    );
  } finally {
    console.warn = prevWarn;
    if (prevDirname === undefined) delete globalThis.__dirname;
    else globalThis.__dirname = prevDirname;
    if (prevApiBase === undefined) delete process.env.VITE_API_BASE_URL;
    else process.env.VITE_API_BASE_URL = prevApiBase;
    if (prevDisableHmr === undefined) delete process.env.DISABLE_HMR;
    else process.env.DISABLE_HMR = prevDisableHmr;
  }
});

test('classifyDeviceSessionRequestError distinguishes timeout, network/CORS, and client errors', async () => {
  const { classifyDeviceSessionRequestError, evaluateDeviceSessionVerification } = await import(
    `../src/utils/deviceSessionClient.ts?err=${Date.now()}`
  );

  const netErr = classifyDeviceSessionRequestError(new TypeError('Failed to fetch'));
  assert.equal(netErr.code, 'DEVICE_SESSION_NETWORK_ERROR');

  const abortErr = new Error('The operation was aborted.');
  abortErr.name = 'AbortError';
  const timeoutErr = classifyDeviceSessionRequestError(abortErr);
  assert.equal(timeoutErr.code, 'DEVICE_SESSION_TIMEOUT');

  const clientErr = classifyDeviceSessionRequestError(new RangeError('Unexpected client failure'));
  assert.equal(clientErr.code, 'DEVICE_SESSION_CLIENT_ERROR');
  assert.equal(clientErr.message.includes('Unexpected client failure'), false);

  const outcome = evaluateDeviceSessionVerification({
    reg: null,
    regErrorCode: timeoutErr.code,
    regErrorMessage: timeoutErr.message,
  });
  assert.equal(outcome.state, 'error');
  assert.equal(outcome.code, 'DEVICE_SESSION_TIMEOUT');
  assert.equal(outcome.message, timeoutErr.message);
});
