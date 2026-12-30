import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  ADVERTISEMENT_IMAGEKIT_FOLDER,
  calculateCtr,
  detectPlacementScheduleOverlaps,
  evaluateAdTransition,
  extractImageDimensions,
  formatYangonDateKey,
  hasMaterialAdChanges,
  isAdPubliclyEligible,
  normalizeStoredAdvertisement,
  sanitizeAdText,
  sortPublicAds,
  toPublicAdvertisement,
  validateAdBannerUrl,
  validateAdDestinationUrl,
  validateAdImageBytes,
} from '../worker/advertisements.ts';
import {
  isAdProhibitedRoute,
  isSafeAdDestinationUrl,
  parseJsonOrThrow,
} from '../src/utils/adsClient.ts';

function buildMinimalPng(width, height) {
  const buf = new Uint8Array(24);
  // PNG signature
  buf.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  // IHDR chunk length = 13
  buf.set([0x00, 0x00, 0x00, 0x0d], 8);
  // 'IHDR'
  buf.set([0x49, 0x48, 0x44, 0x52], 12);
  const view = new DataView(buf.buffer);
  view.setUint32(16, width, false);
  view.setUint32(20, height, false);
  return buf;
}

function makeBaseAd(overrides = {}) {
  const now = Date.parse('2026-12-29T08:00:00.000Z');
  const adId = overrides.id || 'ad_test_1';
  return normalizeStoredAdvertisement(adId, {
    id: adId,
    advertiserId: 'adv_1',
    advertiserName: 'Yangon Study Center',
    title: 'IELTS Intensive Batch',
    description: 'Enroll for January intake.',
    adType: 'banner',
    desktopBannerUrl: 'https://ik.imagekit.io/demo/eclub4u/advertisements/banner.png',
    desktopBannerFileId: 'file_123456',
    desktopBannerFilePath: '/eclub4u/advertisements/banner.png',
    desktopBannerWidth: 1200,
    desktopBannerHeight: 300,
    mobileBannerUrl: '',
    destinationUrl: 'https://example.com/ielts',
    placements: ['homepage_hero', 'learning_dashboard_banner'],
    startAt: new Date(now - 60_000).toISOString(),
    endAt: new Date(now + 86_400_000).toISOString(),
    startAtMs: now - 60_000,
    endAtMs: now + 86_400_000,
    priority: 80,
    displayOrder: 1,
    status: 'active',
    approved: true,
    approvedAt: new Date(now - 120_000).toISOString(),
    approvedByUid: 'admin_uid',
    approvedByEmail: 'tzhplayer6@gmail.com',
    agreedPriceMmk: 150000,
    amountPaidMmk: 150000,
    paymentMethod: 'kpay',
    paymentDate: '2026-12-28',
    paymentReference: 'KPAY-998877',
    paymentStatus: 'paid',
    paymentVerified: true,
    paymentVerifiedAt: new Date(now - 120_000).toISOString(),
    paymentVerifiedByUid: 'admin_uid',
    paymentVerifiedByEmail: 'tzhplayer6@gmail.com',
    internalNotes: 'CONFIDENTIAL INTERNAL NOTE — MUST NOT LEAK',
    impressionsCount: 1200,
    clicksCount: 60,
    createdAt: new Date(now - 240_000).toISOString(),
    updatedAt: new Date(now - 60_000).toISOString(),
    createdByUid: 'admin_uid',
    createdByEmail: 'tzhplayer6@gmail.com',
    ...overrides,
  });
}

test('1. Firestore rules enforce admin read-only & zero client mutations for all 3 ad collections', () => {
  const rules = fs.readFileSync(path.resolve('firestore.rules'), 'utf8');
  for (const col of ['advertisers', 'advertisements', 'advertisementStats']) {
    const re = new RegExp(`match\\s+/${col}/\\{[^}]+\\}\\s*\\{([\\s\\S]*?)\\n\\s*\\}`);
    const m = rules.match(re);
    assert.ok(m, `Missing match block for ${col}`);
    const matchBlock = m[1];
    assert.match(matchBlock, /allow\s+get:.*isAdmin\(\)/, `${col} get must require isAdmin()`);
    assert.match(matchBlock, /allow\s+list:\s*if\s+isAdmin\(\);/, `${col} list must require isAdmin()`);
    assert.match(matchBlock, /allow\s+create,\s*update,\s*delete:\s*if\s+false;/, `${col} must block client mutations`);
  }
});

test('2. Worker admin routes require requireAdminCaller and never import R2 storage', () => {
  const src = fs.readFileSync(path.resolve('worker/advertisements.ts'), 'utf8');
  assert.doesNotMatch(src, /from\s+'\.\/r2\.ts'/, 'Advertisement module must NEVER import r2.ts');
  assert.doesNotMatch(src, /from\s+'\.\/storage\.ts'/, 'Advertisement module must NEVER import storage.ts (R2 fallback)');
  assert.match(src, /ADVERTISEMENT_IMAGEKIT_FOLDER\s*=\s*'\/eclub4u\/advertisements'/);
  assert.match(src, /if\s*\(!membership\.isAdmin\)/, 'Admin guard must check membership.isAdmin');
  assert.match(src, /enforceDeviceSessionForRequest/, 'Admin guard must enforce device sessions');
});

test('3. Unpaid, partially paid, refunded, or unverified campaigns cannot be published or scheduled', () => {
  const now = Date.parse('2026-12-29T08:00:00.000Z');
  for (const override of [
    { paymentStatus: 'unpaid', amountPaidMmk: 0, paymentVerified: false },
    { paymentStatus: 'partially_paid', amountPaidMmk: 50000, paymentVerified: false },
    { paymentStatus: 'refunded', amountPaidMmk: 150000, paymentVerified: false },
    { paymentStatus: 'paid', amountPaidMmk: 150000, paymentVerified: false },
    { paymentStatus: 'paid', amountPaidMmk: 100000, paymentVerified: true },
  ]) {
    const ad = makeBaseAd({ status: 'approved', approved: true, ...override });
    const pub = evaluateAdTransition(ad, 'publish', now);
    assert.equal(pub.ok, false, `Expected publish blocked for ${JSON.stringify(override)}`);
    const sch = evaluateAdTransition(ad, 'schedule', now);
    assert.equal(sch.ok, false, `Expected schedule blocked for ${JSON.stringify(override)}`);
    assert.equal(isAdPubliclyEligible(ad, now, 'homepage_hero'), false);
  }
});

test('4. Unapproved campaigns cannot be published and material edits reset approval', () => {
  const now = Date.parse('2026-12-29T08:00:00.000Z');
  const draft = makeBaseAd({ status: 'draft', approved: false });
  assert.equal(evaluateAdTransition(draft, 'publish', now).ok, false);
  assert.equal(isAdPubliclyEligible(draft, now, 'homepage_hero'), false);

  const active = makeBaseAd({ status: 'active', approved: true });
  assert.equal(
    hasMaterialAdChanges(active, {
      title: 'Changed Headline',
      description: active.description,
      adType: active.adType,
      desktopBannerUrl: active.desktopBannerUrl,
      mobileBannerUrl: active.mobileBannerUrl,
      destinationUrl: active.destinationUrl,
      placements: active.placements,
      startAtMs: active.startAtMs,
      endAtMs: active.endAtMs,
    }),
    true
  );
  assert.equal(
    hasMaterialAdChanges(active, {
      title: active.title,
      description: active.description,
      adType: active.adType,
      desktopBannerUrl: active.desktopBannerUrl,
      mobileBannerUrl: active.mobileBannerUrl,
      destinationUrl: active.destinationUrl,
      placements: [...active.placements].reverse(),
      startAtMs: active.startAtMs,
      endAtMs: active.endAtMs,
    }),
    false
  );
});

test('5. Paused, archived, rejected, draft, and pending_review ads are never publicly eligible', () => {
  const now = Date.parse('2026-12-29T08:00:00.000Z');
  for (const status of ['draft', 'pending_review', 'approved', 'scheduled', 'paused', 'expired', 'rejected', 'archived']) {
    const ad = makeBaseAd({ status });
    assert.equal(
      isAdPubliclyEligible(ad, now, 'homepage_hero'),
      false,
      `Status "${status}" must not be publicly eligible`
    );
  }
  const active = makeBaseAd({ status: 'active', approved: true });
  assert.equal(isAdPubliclyEligible(active, now, 'homepage_hero'), true);
  assert.equal(isAdPubliclyEligible(active, now, 'sidebar_ad'), false);
});

test('6. Expired campaigns are excluded immediately even without cron execution', () => {
  const now = Date.parse('2026-12-29T08:00:00.000Z');
  const expiredActive = makeBaseAd({
    status: 'active',
    startAtMs: now - 86_400_000,
    endAtMs: now - 1,
  });
  assert.equal(isAdPubliclyEligible(expiredActive, now, 'homepage_hero'), false);

  const notStarted = makeBaseAd({
    status: 'active',
    startAtMs: now + 60_000,
    endAtMs: now + 86_400_000,
  });
  assert.equal(isAdPubliclyEligible(notStarted, now, 'homepage_hero'), false);
});

test('7. Public ad DTO strips internal notes, payment fields, and admin PII', () => {
  const ad = makeBaseAd();
  const pub = toPublicAdvertisement(ad);
  assert.equal(pub.id, ad.id);
  assert.equal(pub.sponsorName, 'Yangon Study Center');
  assert.equal('internalNotes' in pub, false);
  assert.equal('paymentReference' in pub, false);
  assert.equal('paymentMethod' in pub, false);
  assert.equal('agreedPriceMmk' in pub, false);
  assert.equal('amountPaidMmk' in pub, false);
  assert.equal('approvedByEmail' in pub, false);
  assert.equal('createdByEmail' in pub, false);
  assert.equal('paymentVerifiedByEmail' in pub, false);
});

test('8. Prohibited routes block advertisements completely', () => {
  for (const route of ['membership', 'level-test', 'module', 'admin', 'editor', 'login', 'register', 'otp', 'payment']) {
    assert.equal(isAdProhibitedRoute(route), true, `Route "${route}" must prohibit ads`);
  }
  for (const route of ['home', 'portal', 'about', 'contact', 'courses']) {
    assert.equal(isAdProhibitedRoute(route), false, `Route "${route}" may display eligible ads`);
  }
  const slotSrc = fs.readFileSync(path.resolve('src/components/ads/SponsoredAdSlot.tsx'), 'utf8');
  assert.match(slotSrc, /isAdProhibitedRoute\(route\?\.name\)/);
  assert.match(slotSrc, /authModalOpen/);
  assert.match(slotSrc, /paymentModalOpen/);
  assert.match(slotSrc, /if \(blocked \|\| ads\.length === 0\) \{\s*return null;\s*\}/);
});

test('9. ImageKit banner validation checks MIME, magic bytes, dimensions, size, and URL origin', () => {
  const validPng = buildMinimalPng(1200, 300);
  const dims = extractImageDimensions(validPng);
  assert.deepEqual(dims, { width: 1200, height: 300 });
  const ok = validateAdImageBytes(validPng, 'hero.png', 'image/png');
  assert.equal(ok.valid, true);
  if (ok.valid) {
    assert.equal(ok.normalizedMime, 'image/png');
    assert.equal(ok.width, 1200);
    assert.equal(ok.height, 300);
  }

  const tinyPng = buildMinimalPng(80, 40);
  assert.equal(validateAdImageBytes(tinyPng, 'tiny.png', 'image/png').valid, false);
  assert.equal(validateAdImageBytes(new TextEncoder().encode('<svg></svg>'), 'evil.png', 'image/png').valid, false);
  assert.equal(validateAdImageBytes(new Uint8Array(6 * 1024 * 1024), 'big.png', 'image/png').valid, false);

  const env = { IMAGEKIT_URL_ENDPOINT: 'https://ik.imagekit.io/englishparadise' };
  assert.equal(
    validateAdBannerUrl('https://ik.imagekit.io/englishparadise/eclub4u/advertisements/a.png', env, { required: true }).ok,
    true
  );
  assert.equal(
    validateAdBannerUrl('https://evil.example.com/banner.png', env, { required: true }).ok,
    false
  );
  assert.equal(validateAdBannerUrl('javascript:alert(1)', env, { required: true }).ok, false);
  assert.equal(ADVERTISEMENT_IMAGEKIT_FOLDER, '/eclub4u/advertisements');
});

test('10. Destination URL validation, text sanitization, CTR, priority sort, overlap detection, and Yangon date keys', () => {
  assert.equal(validateAdDestinationUrl('https://example.com/promo').ok, true);
  assert.equal(validateAdDestinationUrl('/about').ok, true);
  assert.equal(validateAdDestinationUrl('javascript:alert(1)').ok, false);
  assert.equal(validateAdDestinationUrl('data:text/html,<script>').ok, false);
  assert.equal(validateAdDestinationUrl('//evil.com').ok, false);
  assert.equal(isSafeAdDestinationUrl('javascript:alert(1)'), false);
  assert.equal(isSafeAdDestinationUrl('https://english-paradise.example'), true);

  assert.equal(sanitizeAdText('  Hello\x00\nWorld  ', 50), 'Hello World');
  assert.equal(calculateCtr(1000, 25), 2.5);
  assert.equal(calculateCtr(0, 10), 0);
  assert.equal(formatYangonDateKey(Date.parse('2026-12-29T18:00:00.000Z')), '20261230'); // UTC+6:30

  const low = makeBaseAd({ id: 'ad_low', priority: 10, displayOrder: 0 });
  const highA = makeBaseAd({ id: 'ad_high_a', priority: 90, displayOrder: 2 });
  const highB = makeBaseAd({ id: 'ad_high_b', priority: 90, displayOrder: 1 });
  assert.deepEqual(
    sortPublicAds([low, highA, highB]).map((a) => a.id),
    ['ad_high_b', 'ad_high_a', 'ad_low']
  );

  const conflicts = detectPlacementScheduleOverlaps(
    { id: 'ad_new', placements: ['homepage_hero'], startAtMs: low.startAtMs, endAtMs: low.endAtMs },
    [low, highA]
  );
  assert.equal(conflicts.length, 2);
});

test('11. adsClient routes every call through resolveApiUrl and attaches auth + device-session headers on all admin endpoints', () => {
  const clientSrc = fs.readFileSync(path.resolve('src/utils/adsClient.ts'), 'utf8');

  // Zero bare apiFetch('/api/...') or apiFetch(`/api/...`) calls allowed
  assert.equal(/apiFetch\(\s*['"`]\/api\//.test(clientSrc), false, 'Found bare relative apiFetch(/api/...) call');

  // safeApiFetch wraps apiFetch(resolveApiUrl(path), init)
  assert.match(clientSrc, /return await apiFetch\(resolveApiUrl\(path\), init\);/);

  // Public helpers explicitly call resolveApiUrl
  assert.match(clientSrc, /resolveApiUrl\(`\/api\/ads\/public\$\{qs\}`\)/);
  assert.match(clientSrc, /resolveApiUrl\('\/api\/ads\/events'\)/);

  // Dynamic Firebase Auth import keeps Node tests clean while attaching Bearer + device-session headers
  assert.match(clientSrc, /await import\('\.\.\/firebase'\)/);
  assert.match(clientSrc, /Authorization: `Bearer \$\{token\}`/);
  assert.match(clientSrc, /\.\.\.getDeviceSessionHeaders\(user\.uid\)/);
  assert.match(clientSrc, /checkResponseForDeviceRevocation\(res\.status, data\)/);

  // Every safeApiFetch('/api/admin/...') call must sit directly after getAuthHeaders
  const adminCalls = clientSrc.match(/safeApiFetch\(\s*['"`]\/api\/admin\//g) || [];
  assert.ok(adminCalls.length >= 18, `Expected at least 18 admin API calls, got ${adminCalls.length}`);
  const authHeaderCalls = clientSrc.match(/const headers = await getAuthHeaders\(/g) || [];
  assert.equal(authHeaderCalls.length, adminCalls.length, 'Every admin safeApiFetch call must pass getAuthHeaders()');

  // Multipart FormData banner upload must NOT force Content-Type: application/json
  assert.match(
    clientSrc,
    /const headers = await getAuthHeaders\(false\);\s*const res = await safeApiFetch\('\/api\/admin\/ads\/upload-banner'/
  );
});

test('12. Cloudflare Worker and Express Preview register matching Advertisement API contracts before JSON 404 fallback', () => {
  const workerSrc = fs.readFileSync(path.resolve('worker/advertisements.ts'), 'utf8');
  const expressSrc = fs.readFileSync(path.resolve('server/advertisementRoutes.ts'), 'utf8');
  const serverSrc = fs.readFileSync(path.resolve('server.ts'), 'utf8');

  const requiredRoutes = [
    ['get', '/api/ads/public'],
    ['post', '/api/ads/events'],
    ['post', '/api/admin/ads/upload-banner'],
    ['get', '/api/admin/ads/overview'],
    ['get', '/api/admin/ads/analytics'],
    ['get', '/api/admin/ads'],
    ['post', '/api/admin/ads'],
    ['get', '/api/admin/ads/:adId'],
    ['patch', '/api/admin/ads/:adId'],
    ['delete', '/api/admin/ads/:adId'],
    ['post', '/api/admin/ads/:adId/action'],
    ['post', '/api/admin/ads/:adId/approve'],
    ['post', '/api/admin/ads/:adId/publish'],
    ['post', '/api/admin/ads/:adId/pause'],
    ['post', '/api/admin/ads/:adId/reject'],
    ['post', '/api/admin/ads/:adId/payment'],
    ['get', '/api/admin/advertisers'],
    ['get', '/api/admin/advertisers/:advertiserId'],
    ['post', '/api/admin/advertisers'],
    ['patch', '/api/admin/advertisers/:advertiserId'],
    ['delete', '/api/admin/advertisers/:advertiserId'],
  ];

  for (const [method, routePath] of requiredRoutes) {
    const escaped = routePath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`app\\.${method}\\(\\s*'${escaped}'`);
    assert.match(workerSrc, re, `Worker missing ${method.toUpperCase()} ${routePath}`);
    assert.match(expressSrc, re, `Express Preview missing ${method.toUpperCase()} ${routePath}`);
  }

  const registerIdx = serverSrc.indexOf('registerExpressAdvertisementRoutes(app);');
  const notFoundIdx = serverSrc.indexOf("app.all('/api/*'");
  assert.ok(registerIdx > 0, 'server.ts must call registerExpressAdvertisementRoutes(app)');
  assert.ok(notFoundIdx > registerIdx, 'Advertisement routes must be registered BEFORE unmatched /api/* JSON 404 handler');

  // Verify ImageKit folder registered in Express server/imagekit.ts and no R2 usage in either backend
  const expressIk = fs.readFileSync(path.resolve('server/imagekit.ts'), 'utf8');
  assert.match(expressIk, /'\/eclub4u\/advertisements'/);
  assert.equal(/\bputPrivateR2Object\b|\bgetR2SignedDownloadUrl\b|\bdeletePrivateR2Object\b/.test(expressSrc), false);
});

test('13. Express Preview enforces fail-closed Firebase auth, admin check, device-session claim binding, and honest 503 when credentials are absent', () => {
  const expressSrc = fs.readFileSync(path.resolve('server/advertisementRoutes.ts'), 'utf8');
  assert.match(expressSrc, /const caller = await verifyBearerRequest\(req\);/);
  assert.match(expressSrc, /if \(caller\.deviceSessionId\)/);
  assert.match(expressSrc, /DEVICE_SESSION_MISMATCH/);
  assert.match(expressSrc, /const membership = await resolveCallerMembership\(caller\);/);
  assert.match(expressSrc, /if \(!membership\.isAdmin\)/);
  assert.match(expressSrc, /PREVIEW_CAPABILITY_UNAVAILABLE/);
  assert.match(expressSrc, /res\.status\(503\)\.json\(/);
  // Must block advertiser deletion when linked campaigns exist
  assert.match(expressSrc, /linkedCampaigns\.length > 0/);
  assert.match(expressSrc, /res\.status\(409\)/);
});

test('14. parseJsonOrThrow rejects non-JSON HTML and classifies 401/403/404/500/503 responses cleanly', async () => {
  const okRes = new Response(JSON.stringify({ ok: true, items: [] }), {
    status: 200,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
  const okData = await parseJsonOrThrow(okRes, 'fallback');
  assert.equal(okData.ok, true);

  const htmlRes = new Response('<!doctype html><html><body>SPA</body></html>', {
    status: 200,
    headers: { 'content-type': 'text/html; charset=utf-8' },
  });
  await assert.rejects(() => parseJsonOrThrow(htmlRes, 'fallback'), /not available on this server environment/i);

  const r401 = new Response('{}', { status: 401, headers: { 'content-type': 'application/json' } });
  await assert.rejects(() => parseJsonOrThrow(r401, 'fallback'), /session has expired|authentication/i);

  const r403 = new Response('{}', { status: 403, headers: { 'content-type': 'application/json' } });
  await assert.rejects(() => parseJsonOrThrow(r403, 'fallback'), /Administrator access is required/i);

  const r404 = new Response('{}', { status: 404, headers: { 'content-type': 'application/json' } });
  await assert.rejects(() => parseJsonOrThrow(r404, 'fallback'), /not found/i);

  const r500 = new Response('{}', { status: 500, headers: { 'content-type': 'application/json' } });
  await assert.rejects(() => parseJsonOrThrow(r500, 'Server boom'), /Server boom/);

  const r503 = new Response(
    JSON.stringify({ error: 'FIREBASE_SERVICE_ACCOUNT_JSON is not configured on the Preview server.', code: 'PREVIEW_CAPABILITY_UNAVAILABLE' }),
    { status: 503, headers: { 'content-type': 'application/json' } }
  );
  await assert.rejects(() => parseJsonOrThrow(r503, 'fallback'), /FIREBASE_SERVICE_ACCOUNT_JSON is not configured/);
});
