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
import { isAdProhibitedRoute, isSafeAdDestinationUrl } from '../src/utils/adsClient.ts';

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
