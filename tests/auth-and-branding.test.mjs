import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';

import frontendProxy, {
  buildProxyResponseHeaders,
  buildUpstreamHeaders,
  FIREBASE_AUTH_ORIGIN,
  isAllowedFirebaseAuthPath,
} from '../worker/frontendProxy.ts';
import {
  BRAND_ASSET_VERSION,
  BRAND_LOGO_DARK,
  BRAND_LOGO_LIGHT,
} from '../src/constants/branding.ts';
import { resolveBrandLogoSrc } from '../src/components/BrandLogo.tsx';
import {
  getAuthErrorMessage,
  isRecoverableWithRedirectError,
  resolveFirebaseAuthDomain,
  shouldPreferRedirectAuth,
} from '../src/firebase.ts';

const ROOT = process.cwd();

function inspectPngAlpha(filePath) {
  const buf = fs.readFileSync(filePath);
  assert.equal(buf.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', `${filePath} must be PNG`);
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  const bitDepth = buf[24];
  const colorType = buf[25];
  assert.equal(bitDepth, 8, `${filePath} expected 8-bit depth`);
  assert.equal(colorType, 6, `${filePath} expected RGBA colorType 6`);

  let offset = 8;
  const idat = [];
  while (offset < buf.length) {
    const len = buf.readUInt32BE(offset);
    const type = buf.toString('ascii', offset + 4, offset + 8);
    if (type === 'IDAT') idat.push(buf.subarray(offset + 8, offset + 8 + len));
    offset += 12 + len;
  }

  const raw = zlib.inflateSync(Buffer.concat(idat));
  const channels = 4;
  const stride = width * channels;
  const prev = Buffer.alloc(stride);
  const curr = Buffer.alloc(stride);
  let transparent = 0;
  let opaque = 0;
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)];
    const row = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let i = 0; i < stride; i++) {
      const a = i >= channels ? curr[i - channels] : 0;
      const b = prev[i];
      const c = i >= channels ? prev[i - channels] : 0;
      let v = row[i];
      if (f === 1) v = (v + a) & 255;
      else if (f === 2) v = (v + b) & 255;
      else if (f === 3) v = (v + ((a + b) >> 1)) & 255;
      else if (f === 4) {
        const pp = a + b - c;
        const pa = Math.abs(pp - a);
        const pb = Math.abs(pp - b);
        const pc = Math.abs(pp - c);
        v = (v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 255;
      }
      curr[i] = v;
    }
    for (let x = 0; x < width; x++) {
      const alpha = curr[x * channels + 3];
      if (alpha === 0) transparent++;
      else if (alpha === 255) opaque++;
    }
    curr.copy(prev);
  }
  return { width, height, transparent, opaque, total: width * height };
}

test('frontendProxy allows only strict Firebase Auth paths and safe methods', () => {
  assert.equal(isAllowedFirebaseAuthPath('/__/auth/handler', 'GET'), true);
  assert.equal(isAllowedFirebaseAuthPath('/__/auth/handler', 'HEAD'), true);
  assert.equal(isAllowedFirebaseAuthPath('/__/auth/iframe.js', 'GET'), true);
  assert.equal(isAllowedFirebaseAuthPath('/__/auth/handler', 'POST'), true);
  assert.equal(isAllowedFirebaseAuthPath('/__/firebase/init.json', 'GET'), true);
  assert.equal(isAllowedFirebaseAuthPath('/__/firebase/init.json', 'HEAD'), true);

  assert.equal(isAllowedFirebaseAuthPath('/__/firebase/init.json', 'POST'), false);
  assert.equal(isAllowedFirebaseAuthPath('/__/auth/handler', 'DELETE'), false);
  assert.equal(isAllowedFirebaseAuthPath('/__/auth/handler', 'PUT'), false);
  assert.equal(isAllowedFirebaseAuthPath('/api/push/config', 'GET'), false);
  assert.equal(isAllowedFirebaseAuthPath('/__/auth/../secret', 'GET'), false);
  assert.equal(isAllowedFirebaseAuthPath('/__/auth/%2e%2e/secret', 'GET'), false);
  assert.equal(isAllowedFirebaseAuthPath('/__/auth/%5csecret', 'GET'), false);
  assert.equal(isAllowedFirebaseAuthPath('/__/auth/foo\\bar', 'GET'), false);
  assert.equal(isAllowedFirebaseAuthPath('//__/auth/handler', 'GET'), false);
  assert.equal(isAllowedFirebaseAuthPath('/__/auth//handler', 'GET'), false);
  assert.equal(isAllowedFirebaseAuthPath('/__/auth/%00handler', 'GET'), false);
});

test('frontendProxy builds safe upstream and no-store response headers preserving Set-Cookie', () => {
  const upstreamReqHeaders = buildUpstreamHeaders(
    new Headers({
      host: 'english-paradise.tzhplayer6.workers.dev',
      'cf-connecting-ip': '1.2.3.4',
      cookie: 'session=abc',
      'accept-language': 'en-US',
    }),
    'english-paradise.tzhplayer6.workers.dev'
  );
  assert.equal(upstreamReqHeaders.get('host'), 'gen-lang-client-0307998828.firebaseapp.com');
  assert.equal(upstreamReqHeaders.get('x-forwarded-host'), 'english-paradise.tzhplayer6.workers.dev');
  assert.equal(upstreamReqHeaders.get('x-forwarded-proto'), 'https');
  assert.equal(upstreamReqHeaders.get('cf-connecting-ip'), null);
  assert.equal(upstreamReqHeaders.get('cookie'), 'session=abc');

  const rawResponseHeaders = new Headers({
    'cache-control': 'max-age=1800',
    pragma: 'public',
    expires: 'Wed, 01 Jan 2030 00:00:00 GMT',
    connection: 'keep-alive',
    'transfer-encoding': 'chunked',
    location: 'https://accounts.google.com/o/oauth2/auth?client_id=test',
    'content-type': 'text/html; charset=utf-8',
  });
  rawResponseHeaders.append('set-cookie', 'a=1; Path=/; Secure; HttpOnly');
  rawResponseHeaders.append('set-cookie', 'b=2; Path=/; Secure; SameSite=None');

  const safeHeaders = buildProxyResponseHeaders(rawResponseHeaders);
  assert.equal(safeHeaders.get('cache-control'), 'no-store, no-cache, must-revalidate');
  assert.equal(safeHeaders.get('pragma'), 'no-cache');
  assert.equal(safeHeaders.get('expires'), '0');
  assert.equal(safeHeaders.get('x-content-type-options'), 'nosniff');
  assert.equal(safeHeaders.get('connection'), null);
  assert.equal(safeHeaders.get('transfer-encoding'), null);
  assert.equal(safeHeaders.get('location'), 'https://accounts.google.com/o/oauth2/auth?client_id=test');
  const cookies = safeHeaders.getSetCookie();
  assert.equal(cookies.length, 2);
  assert.ok(cookies.includes('a=1; Path=/; Secure; HttpOnly'));
  assert.ok(cookies.includes('b=2; Path=/; Secure; SameSite=None'));
});

test('frontendProxy handles upstream success, 502 error, 504 timeout, and static fallback', async () => {
  const originalFetch = globalThis.fetch;
  let assetCalled = 0;
  const mockEnv = {
    ASSETS: {
      fetch: async () => {
        assetCalled++;
        return new Response('<html>ok</html>', { status: 200 });
      },
    },
  };

  try {
    // Static route bypasses upstream proxy
    const staticRes = await frontendProxy.fetch(
      new Request('https://english-paradise.tzhplayer6.workers.dev/'),
      mockEnv
    );
    assert.equal(staticRes.status, 200);
    assert.equal(assetCalled, 1);

    // Upstream success forces no-store and locks origin to firebaseapp.com
    let seenUrl = '';
    let seenRedirect = '';
    globalThis.fetch = async (req) => {
      seenUrl = req.url;
      seenRedirect = req.redirect;
      return new Response('auth-handler', {
        status: 200,
        headers: { 'cache-control': 'max-age=1800', 'content-type': 'text/html' },
      });
    };
    const okRes = await frontendProxy.fetch(
      new Request('https://english-paradise.tzhplayer6.workers.dev/__/auth/handler?state=123'),
      mockEnv
    );
    assert.equal(okRes.status, 200);
    assert.equal(seenUrl, `${FIREBASE_AUTH_ORIGIN}/__/auth/handler?state=123`);
    assert.equal(seenRedirect, 'manual');
    assert.equal(okRes.headers.get('cache-control'), 'no-store, no-cache, must-revalidate');

    // Upstream network error -> 502 no-store
    globalThis.fetch = async () => {
      throw new TypeError('fetch failed');
    };
    const errRes = await frontendProxy.fetch(
      new Request('https://english-paradise.tzhplayer6.workers.dev/__/auth/handler'),
      mockEnv
    );
    assert.equal(errRes.status, 502);
    assert.equal(errRes.headers.get('cache-control'), 'no-store, no-cache, must-revalidate');

    // Upstream timeout -> 504 no-store
    globalThis.fetch = async () => {
      const abortErr = new Error('The operation was aborted.');
      abortErr.name = 'AbortError';
      throw abortErr;
    };
    const timeoutRes = await frontendProxy.fetch(
      new Request('https://english-paradise.tzhplayer6.workers.dev/__/auth/handler'),
      mockEnv
    );
    assert.equal(timeoutRes.status, 504);
    assert.equal(timeoutRes.headers.get('cache-control'), 'no-store, no-cache, must-revalidate');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('firebase auth helpers validate authDomain, platform redirect detection, and error messages', () => {
  const fallback = 'gen-lang-client-0307998828.firebaseapp.com';
  assert.equal(
    resolveFirebaseAuthDomain({
      isPreviewRuntime: true,
      envAuthDomain: 'english-paradise.tzhplayer6.workers.dev',
      fallbackAuthDomain: fallback,
    }),
    fallback
  );
  assert.equal(
    resolveFirebaseAuthDomain({
      isPreviewRuntime: false,
      envAuthDomain: '',
      fallbackAuthDomain: fallback,
    }),
    fallback
  );
  assert.equal(
    resolveFirebaseAuthDomain({
      isPreviewRuntime: false,
      envAuthDomain: 'YOUR_AUTH_DOMAIN',
      fallbackAuthDomain: fallback,
    }),
    fallback
  );
  assert.equal(
    resolveFirebaseAuthDomain({
      isPreviewRuntime: false,
      envAuthDomain: 'https://evil.example.com/path?x=1',
      fallbackAuthDomain: fallback,
    }),
    fallback
  );
  assert.equal(
    resolveFirebaseAuthDomain({
      isPreviewRuntime: false,
      envAuthDomain: 'https://english-paradise.tzhplayer6.workers.dev/',
      fallbackAuthDomain: fallback,
    }),
    'english-paradise.tzhplayer6.workers.dev'
  );

  // Platform redirect detection
  assert.equal(shouldPreferRedirectAuth('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0', false), false);
  assert.equal(shouldPreferRedirectAuth('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', false), false);
  assert.equal(shouldPreferRedirectAuth('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', true), true);
  assert.equal(shouldPreferRedirectAuth('Mozilla/5.0 Instagram 320.0.0.0', false), true);
  assert.equal(shouldPreferRedirectAuth('Mozilla/5.0 FBAN/FBIOS', false), true);

  // Error messages and redirect recoverability
  assert.match(getAuthErrorMessage({ code: 'auth/timeout' }), /Use Redirect Sign-In/);
  assert.match(getAuthErrorMessage({ code: 'auth/network-request-failed' }), /Use Redirect Sign-In/);
  assert.match(getAuthErrorMessage({ code: 'auth/popup-blocked' }), /Use Redirect Sign-In/);
  assert.match(getAuthErrorMessage({ code: 'auth/redirect-cancelled-by-user' }), /cancelled/i);
  assert.match(getAuthErrorMessage({ code: 'auth/redirect-operation-pending' }), /already in progress/i);
  assert.equal(isRecoverableWithRedirectError({ code: 'auth/timeout' }), true);
  assert.equal(isRecoverableWithRedirectError({ code: 'auth/popup-blocked' }), true);
  assert.equal(isRecoverableWithRedirectError({ code: 'auth/network-request-failed' }), true);
  assert.equal(isRecoverableWithRedirectError({ code: 'auth/popup-closed-by-user' }), false);
  assert.equal(isRecoverableWithRedirectError({ code: 'auth/wrong-password' }), false);
});

test('BrandLogo maps Light/Dark website theme and fixed dark surface to transparent PNGs', () => {
  assert.equal(BRAND_ASSET_VERSION, 'ep20261225');
  assert.equal(resolveBrandLogoSrc('light'), BRAND_LOGO_LIGHT);
  assert.equal(resolveBrandLogoSrc('dark'), BRAND_LOGO_DARK);
  assert.equal(resolveBrandLogoSrc('light', 'dark'), BRAND_LOGO_DARK);
  assert.equal(resolveBrandLogoSrc('dark', 'light'), BRAND_LOGO_LIGHT);
  assert.ok(BRAND_LOGO_LIGHT.includes('/assets/aistudio/Weblightmode_8fcde112.png'));
  assert.ok(BRAND_LOGO_DARK.includes('/assets/aistudio/WebDarkMode_96559ece.png'));

  const lightLogo = inspectPngAlpha(path.join(ROOT, 'public/assets/aistudio/Weblightmode_8fcde112.png'));
  const darkLogo = inspectPngAlpha(path.join(ROOT, 'public/assets/aistudio/WebDarkMode_96559ece.png'));
  assert.ok(lightLogo.transparent / lightLogo.total > 0.5, 'Light logo must preserve transparency');
  assert.ok(darkLogo.transparent / darkLogo.total > 0.5, 'Dark logo must preserve transparency');
  assert.ok(lightLogo.opaque > 1000 && darkLogo.opaque > 1000, 'Both logos must contain opaque artwork');
});

test('Single PWA app icon assets, manifest, index.html, and push icons are aligned', () => {
  const expectedSizes = [
    ['public/favicon.png', 32, 32],
    ['public/apple-touch-icon.png', 180, 180],
    ['public/icons/favicon-16x16.png', 16, 16],
    ['public/icons/favicon-32x32.png', 32, 32],
    ['public/icons/favicon-48x48.png', 48, 48],
    ['public/icons/apple-touch-icon.png', 180, 180],
    ['public/icons/icon-192x192.png', 192, 192],
    ['public/icons/icon-512x512.png', 512, 512],
    ['public/icons/icon-maskable-512x512.png', 512, 512],
  ];
  for (const [rel, w, h] of expectedSizes) {
    const info = inspectPngAlpha(path.join(ROOT, rel));
    assert.equal(info.width, w, `${rel} width`);
    assert.equal(info.height, h, `${rel} height`);
  }

  const ico = fs.readFileSync(path.join(ROOT, 'public/favicon.ico'));
  assert.equal(ico.readUInt16LE(0), 0);
  assert.equal(ico.readUInt16LE(2), 1, 'favicon.ico type must be 1 (ICO)');
  assert.equal(ico.readUInt16LE(4), 3, 'favicon.ico must contain 16/32/48 resolutions');

  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.doesNotMatch(html, /favicon-dark-|icon-dark-/, 'index.html must not declare dark favicon overrides');
  assert.match(html, /manifest\.webmanifest\?v=ep20261225/);
  assert.match(html, /apple-touch-icon\.png\?v=ep20261225/);
  assert.match(html, /Weblightmode_8fcde112\.png\?v=ep20261225/);
  assert.match(html, /WebDarkMode_96559ece\.png\?v=ep20261225/);

  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/manifest.webmanifest'), 'utf8'));
  assert.equal(manifest.id, '/');
  assert.equal(manifest.name, 'English Paradise');
  assert.equal(manifest.short_name, 'English Paradise');
  assert.equal(manifest.display, 'standalone');
  for (const icon of manifest.icons) {
    assert.match(icon.src, /\?v=ep20261225$/);
    assert.doesNotMatch(icon.src, /dark/i);
    const diskPath = path.join(ROOT, 'public', icon.src.split('?')[0]);
    assert.equal(fs.existsSync(diskPath), true, `manifest icon missing: ${diskPath}`);
  }

  const sw = fs.readFileSync(path.join(ROOT, 'public/service-worker.js'), 'utf8');
  assert.match(sw, /\/icons\/icon-192x192\.png\?v=ep20261225/);
  // Ensure zero caching calls (only comments mention them)
  const swWithoutComments = sw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(swWithoutComments, /respondWith|caches\.open|cache\.put|cache\.add/);

  for (const rel of [
    'worker/pushRoutes.ts',
    'worker/webPush.ts',
    'src/components/admin/AdminPushNotificationsPanel.tsx',
  ]) {
    const content = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.match(content, /\/icons\/icon-192x192\.png\?v=ep20261225/, `${rel} icon version`);
  }
});
