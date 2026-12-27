import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';

import frontendProxy from '../worker/frontendProxy.ts';
import {
  advanceStartupState,
  createInitialStartupState,
  setStartupError,
  STARTUP_MILESTONES,
} from '../src/utils/startupProgress.ts';
import {
  canTriggerReloadForVersion,
  isVersionMismatch,
} from '../src/utils/appUpdater.ts';

const ROOT = process.cwd();

function getPngDims(filePath) {
  const buf = fs.readFileSync(filePath);
  assert.equal(buf.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

function getMaskableMaxRadius(filePath, bgRgb) {
  const buf = fs.readFileSync(filePath);
  const w = buf.readUInt32BE(16);
  const h = buf.readUInt32BE(20);
  const ch = buf[25] === 6 ? 4 : 3;
  let off = 8;
  const idat = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    if (buf.toString('ascii', off + 4, off + 8) === 'IDAT') {
      idat.push(buf.subarray(off + 8, off + 8 + len));
    }
    off += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = w * ch;
  const prev = Buffer.alloc(stride);
  const curr = Buffer.alloc(stride);
  let maxR = 0;
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    const row = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let i = 0; i < stride; i++) {
      const a = i >= ch ? curr[i - ch] : 0;
      const b = prev[i];
      const c = i >= ch ? prev[i - ch] : 0;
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
    for (let x = 0; x < w; x++) {
      const r = curr[x * ch];
      const g = curr[x * ch + 1];
      const b = curr[x * ch + 2];
      if (Math.abs(r - bgRgb[0]) + Math.abs(g - bgRgb[1]) + Math.abs(b - bgRgb[2]) > 35) {
        const dist = Math.hypot(x - (w - 1) / 2, y - (h - 1) / 2);
        if (dist > maxR) maxR = dist;
      }
    }
    curr.copy(prev);
  }
  return maxR;
}

test('startupProgress weights sum to 100%, advance monotonically, and never fake 100% on error', () => {
  const totalWeight = STARTUP_MILESTONES.reduce((sum, m) => sum + m.weight, 0);
  assert.equal(totalWeight, 100);

  let state = createInitialStartupState(false);
  assert.equal(state.percent, 0);
  assert.equal(state.isReady, false);

  state = advanceStartupState(state, 'app_shell');
  assert.equal(state.percent, 15);
  state = advanceStartupState(state, 'app_shell'); // idempotent
  assert.equal(state.percent, 15);

  state = advanceStartupState(state, ['firebase_init', 'version_check']);
  assert.equal(state.percent, 40);

  state = advanceStartupState(state, 'auth_restored');
  assert.equal(state.percent, 60);

  state = setStartupError(state, 'Database unreachable');
  assert.equal(state.error, 'Database unreachable');
  assert.equal(state.isReady, false);
  assert.ok(state.percent <= 95);

  // Even if remaining milestones resolve while error is active, never report 100%
  state = advanceStartupState(state, ['config_loaded', 'catalog_loaded', 'ready']);
  assert.equal(state.isReady, false);
  assert.ok(state.percent <= 95);

  // Once error is cleared and milestones complete, hits 100% and ready
  state = advanceStartupState(state, 'ready', { clearError: true });
  assert.equal(state.percent, 100);
  assert.equal(state.isReady, true);

  // Offline status messaging works cleanly
  let offlineState = createInitialStartupState(true);
  offlineState = advanceStartupState(offlineState, 'app_shell', { offline: true });
  assert.match(offlineState.statusLabel, /Offline mode/i);
});

test('appUpdater version check and reload-loop guard behave safely', () => {
  assert.equal(isVersionMismatch('dev', 'ep-20261226000000'), false);
  assert.equal(isVersionMismatch('ep-1', 'ep-1'), false);
  assert.equal(isVersionMismatch('ep-1', ''), false);
  assert.equal(isVersionMismatch('ep-1', undefined), false);
  assert.equal(isVersionMismatch('ep-1', 'ep-2'), true);

  const mem = new Map();
  const mockStorage = {
    getItem: (k) => mem.get(k) ?? null,
    setItem: (k, v) => {
      mem.set(k, v);
    },
  };

  assert.equal(canTriggerReloadForVersion('ep-2', mockStorage, 100_000), true);
  assert.equal(canTriggerReloadForVersion('ep-2', mockStorage, 105_000), false);
  assert.equal(canTriggerReloadForVersion('ep-2', mockStorage, 140_000), true);
  assert.equal(canTriggerReloadForVersion('ep-3', mockStorage, 141_000), true);
});

test('frontendProxy forces no-store on HTML, version.json, service-worker.js, and manifest while leaving hashed assets cacheable', async () => {
  const mkEnv = (contentType, cacheControl = 'public, max-age=3600') => ({
    ASSETS: {
      fetch: async () =>
        new Response('body', {
          status: 200,
          headers: { 'content-type': contentType, 'cache-control': cacheControl },
        }),
    },
  });

  const htmlRes = await frontendProxy.fetch(
    new Request('https://english-paradise.tzhplayer6.workers.dev/membership'),
    mkEnv('text/html; charset=utf-8')
  );
  assert.equal(htmlRes.headers.get('cache-control'), 'no-store, no-cache, must-revalidate');

  const verRes = await frontendProxy.fetch(
    new Request('https://english-paradise.tzhplayer6.workers.dev/version.json'),
    mkEnv('application/json')
  );
  assert.equal(verRes.headers.get('cache-control'), 'no-store, no-cache, must-revalidate');

  const swRes = await frontendProxy.fetch(
    new Request('https://english-paradise.tzhplayer6.workers.dev/service-worker.js'),
    mkEnv('application/javascript')
  );
  assert.equal(swRes.headers.get('cache-control'), 'no-store, no-cache, must-revalidate');

  const manifestRes = await frontendProxy.fetch(
    new Request('https://english-paradise.tzhplayer6.workers.dev/manifest.webmanifest'),
    mkEnv('application/manifest+json')
  );
  assert.equal(manifestRes.headers.get('cache-control'), 'no-store, no-cache, must-revalidate');

  const assetRes = await frontendProxy.fetch(
    new Request('https://english-paradise.tzhplayer6.workers.dev/assets/index-abc123.js'),
    mkEnv('application/javascript', 'public, max-age=31536000, immutable')
  );
  assert.equal(assetRes.headers.get('cache-control'), 'public, max-age=31536000, immutable');
});

test('service worker has zero fetch interception, cleans all legacy caches, and supports version messaging', () => {
  const sw = fs.readFileSync(path.join(ROOT, 'public/service-worker.js'), 'utf8');
  const codeOnly = sw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(codeOnly, /addEventListener\(['"]fetch['"]/);
  assert.doesNotMatch(codeOnly, /respondWith|caches\.open|cache\.put|cache\.add/);
  assert.match(codeOnly, /SKIP_WAITING/);
  assert.match(codeOnly, /GET_VERSION/);
  assert.match(codeOnly, /SW_ACTIVATED/);
  assert.match(codeOnly, /SW_BUILD_VERSION/);
  assert.match(codeOnly, /!name\.startsWith\('ep-keep-'\)/);
  assert.match(codeOnly, /LEGACY_CACHE_PREFIXES/);
  assert.match(codeOnly, /'eclub4u-'/);
  assert.match(codeOnly, /'english-paradise-'/);
  assert.match(codeOnly, /\/icons\/icon-192x192\.png\?v=ep20261226/);
});

test('uploaded App Icon, maskable safe zone, responsive splash images, HTML, and CSS are complete', () => {
  assert.deepEqual(
    getPngDims(path.join(ROOT, 'public/assets/aistudio/AppIcon__90a41c2d.png')),
    { width: 1024, height: 1024 }
  );
  assert.deepEqual(
    getPngDims(path.join(ROOT, 'public/assets/aistudio/for_windows_macs_e6974d87.png')),
    { width: 1344, height: 756 }
  );
  assert.deepEqual(
    getPngDims(path.join(ROOT, 'public/assets/aistudio/for_mobile_devices_80ff9f97.png')),
    { width: 756, height: 1344 }
  );

  const maskRadius = getMaskableMaxRadius(
    path.join(ROOT, 'public/icons/icon-maskable-512x512.png'),
    [242, 246, 249]
  );
  assert.ok(maskRadius <= 204.8, `Maskable artwork radius ${maskRadius} exceeds 80% safe circle`);

  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/manifest.webmanifest'), 'utf8'));
  assert.equal(manifest.background_color, '#f2f6f9');
  assert.ok(manifest.icons.some((i) => i.purpose === 'any' && i.sizes === '192x192'));
  assert.ok(manifest.icons.some((i) => i.purpose === 'any' && i.sizes === '512x512'));
  assert.ok(manifest.icons.some((i) => i.purpose === 'maskable' && i.sizes === '512x512'));

  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.match(html, /viewport-fit=cover/);
  assert.match(html, /id="ep-boot-splash"/);
  assert.match(html, /for_mobile_devices_80ff9f97\.png\?v=ep20261226/);
  assert.match(html, /for_windows_macs_e6974d87\.png\?v=ep20261226/);

  const css = fs.readFileSync(path.join(ROOT, 'src/index.css'), 'utf8');
  assert.match(css, /height:\s*100vh/);
  assert.match(css, /height:\s*100dvh/);
  assert.match(css, /env\(safe-area-inset-top/);
  assert.match(css, /env\(safe-area-inset-bottom/);
  assert.match(css, /prefers-reduced-motion:\s*reduce/);
  assert.match(css, /#ecf0f7/);
  assert.match(css, /#f4f8fb/);
});
