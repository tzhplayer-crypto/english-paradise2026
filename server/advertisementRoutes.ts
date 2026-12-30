import crypto from 'crypto';
import type { Express, NextFunction, Request, Response } from 'express';
import multer from 'multer';
import { HttpError, verifyBearerRequest, type VerifiedFirebaseCaller } from './auth.ts';
import {
  hasServiceAccountSecret,
  mintServiceAccountFirestoreToken,
} from './firebaseServiceAccount.ts';
import {
  fromFirestoreDoc,
  fsCommit,
  fsDeleteDoc,
  fsGetDoc,
  fsListAllRawDocs,
  resolveCallerMembership,
  type CommitWriteInput,
} from './firestoreRest.ts';
import {
  deleteImageKitFile,
  getImageKitConfig,
  isImageKitConfigured,
  sanitizeImageKitError,
  uploadBufferToImageKit,
} from './imagekit.ts';
import { isValidFirestoreId } from '../worker/types.ts';
import { isValidEmailAddress, randomHex, safeBasename } from '../worker/paymentValidation.ts';
import {
  ADVERTISEMENT_IMAGEKIT_FOLDER,
  ADVERTISEMENT_STATS_COLLECTION,
  ADVERTISEMENTS_COLLECTION,
  ADVERTISERS_COLLECTION,
  AD_PAYMENT_METHODS,
  AD_PAYMENT_STATUSES,
  AD_PLACEMENTS,
  AD_TRANSITION_ACTIONS,
  AD_TYPES,
  MAX_AD_BANNER_BYTES,
  buildAdvertiserSummary,
  calculateCtr,
  computeScheduleReconciliation,
  detectPlacementScheduleOverlaps,
  evaluateAdTransition,
  formatYangonDateKey,
  hasMaterialAdChanges,
  isAdPubliclyEligible,
  normalizeAdPlacements,
  normalizeStoredAdvertisement,
  normalizeStoredAdvertiser,
  parseIsoDateToMs,
  sanitizeAdText,
  sanitizeDisplayOrder,
  sanitizeNonNegativeInt,
  sanitizePriority,
  sortPublicAds,
  toPublicAdvertisement,
  validateAdBannerUrl,
  validateAdDestinationUrl,
  validateAdImageBytes,
  validateOptionalSocialUrl,
  type AdPaymentMethodValue,
  type AdPaymentStatusValue,
  type AdPlacementValue,
  type AdStatusValue,
  type AdTransitionAction,
  type AdTypeValue,
  type StoredAdvertisement,
  type StoredAdvertisementStat,
  type StoredAdvertiser,
} from '../worker/advertisements.ts';

const AD_PLACEMENT_SET = new Set<string>(AD_PLACEMENTS);
const AD_TYPE_SET = new Set<string>(AD_TYPES);
const AD_PAYMENT_STATUS_SET = new Set<string>(AD_PAYMENT_STATUSES);
const AD_PAYMENT_METHOD_SET = new Set<string>(AD_PAYMENT_METHODS);

const adBannerUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_AD_BANNER_BYTES,
    files: 1,
  },
});

const previewRateLimits = new Map<string, { count: number; resetAtMs: number }>();
const previewEventDedupe = new Map<string, number>();

function checkPreviewRateLimit(bucket: string, windowMs: number, maxCount: number): boolean {
  const now = Date.now();
  const existing = previewRateLimits.get(bucket);
  if (!existing || existing.resetAtMs <= now) {
    previewRateLimits.set(bucket, { count: 1, resetAtMs: now + windowMs });
    if (previewRateLimits.size > 500) {
      for (const [k, v] of previewRateLimits) {
        if (v.resetAtMs <= now) previewRateLimits.delete(k);
      }
    }
    return true;
  }
  if (existing.count >= maxCount) return false;
  existing.count += 1;
  return true;
}

function checkPreviewEventDedupe(key: string): boolean {
  const now = Date.now();
  const expiresAt = previewEventDedupe.get(key);
  if (expiresAt && expiresAt > now) return true;
  if (previewEventDedupe.size > 1000) {
    for (const [k, exp] of previewEventDedupe) {
      if (exp <= now) previewEventDedupe.delete(k);
    }
  }
  return false;
}

function getPreviewImageKitEnv() {
  return {
    IMAGEKIT_URL_ENDPOINT: process.env.IMAGEKIT_URL_ENDPOINT,
    IMAGEKIT_PUBLIC_KEY: process.env.IMAGEKIT_PUBLIC_KEY,
    IMAGEKIT_PRIVATE_KEY: process.env.IMAGEKIT_PRIVATE_KEY,
  };
}

function getClientIp(req: Request): string {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim()) {
    return fwd.split(',')[0].trim();
  }
  return req.socket?.remoteAddress || 'unknown';
}

function sendSafeError(res: Response, err: unknown, fallback: string) {
  const status = err instanceof HttpError ? err.status : 500;
  const message = err instanceof HttpError ? err.message : fallback;
  const code =
    typeof err === 'object' && err !== null && 'code' in err && typeof (err as { code?: unknown }).code === 'string'
      ? (err as { code: string }).code
      : undefined;
  res.status(status).json({ error: message, ...(code ? { code } : {}) });
}

class PreviewCapabilityError extends HttpError {
  code = 'PREVIEW_CAPABILITY_UNAVAILABLE';
  constructor(message: string) {
    super(503, message);
  }
}

async function requireExpressAdminCaller(
  req: Request
): Promise<{ caller: VerifiedFirebaseCaller; saToken: string }> {
  const caller = await verifyBearerRequest(req);

  // Enforce device-session header binding when the Firebase ID token carries a deviceSessionId claim.
  // Note: AI Studio Preview Express does not have Cloudflare Durable Objects for live revocation storage.
  if (caller.deviceSessionId) {
    const rawHeader = req.headers['x-device-session-id'];
    const headerSessionId = typeof rawHeader === 'string' ? rawHeader.trim() : '';
    if (!headerSessionId || headerSessionId !== caller.deviceSessionId) {
      resThrowDeviceMismatch();
    }
  }

  const membership = await resolveCallerMembership(caller);
  if (!membership.isAdmin) {
    throw new HttpError(403, 'Administrator access is required for Advertisement Management.');
  }

  if (!hasServiceAccountSecret()) {
    throw new PreviewCapabilityError(
      'FIREBASE_SERVICE_ACCOUNT_JSON is not configured on the Preview server. Configure it in Preview environment variables or use the production Cloudflare API Worker to manage advertisements.'
    );
  }

  const saToken = await mintServiceAccountFirestoreToken();
  if (!saToken) {
    throw new PreviewCapabilityError(
      'Unable to mint a Firestore service-account token on the Preview server. Verify FIREBASE_SERVICE_ACCOUNT_JSON.'
    );
  }

  return { caller, saToken };
}

function resThrowDeviceMismatch(): never {
  const err = new HttpError(
    401,
    'Device session header is missing or does not match the active authentication token.'
  ) as HttpError & { code: string };
  err.code = 'DEVICE_SESSION_MISMATCH';
  throw err;
}

async function listAllAdvertisements(saToken: string): Promise<StoredAdvertisement[]> {
  const items = await fsListAllRawDocs(ADVERTISEMENTS_COLLECTION, saToken, 200, 10);
  return items.map((item) => {
    const parsed = fromFirestoreDoc<Partial<StoredAdvertisement>>({
      name: `projects/_/databases/_/documents/${ADVERTISEMENTS_COLLECTION}/${item.id}`,
      fields: item.fields,
    });
    return normalizeStoredAdvertisement(item.id, parsed);
  });
}

async function listAllAdvertisers(saToken: string): Promise<StoredAdvertiser[]> {
  const items = await fsListAllRawDocs(ADVERTISERS_COLLECTION, saToken, 200, 10);
  return items.map((item) => {
    const parsed = fromFirestoreDoc<Partial<StoredAdvertiser>>({
      name: `projects/_/databases/_/documents/${ADVERTISERS_COLLECTION}/${item.id}`,
      fields: item.fields,
    });
    return normalizeStoredAdvertiser(item.id, parsed);
  });
}

async function listAllStats(saToken: string): Promise<StoredAdvertisementStat[]> {
  const items = await fsListAllRawDocs(ADVERTISEMENT_STATS_COLLECTION, saToken, 200, 20);
  return items.map((item) => {
    const parsed = fromFirestoreDoc<Partial<StoredAdvertisementStat>>({
      name: `projects/_/databases/_/documents/${ADVERTISEMENT_STATS_COLLECTION}/${item.id}`,
      fields: item.fields,
    });
    return {
      id: item.id,
      adId: typeof parsed.adId === 'string' ? parsed.adId : '',
      dateKey: typeof parsed.dateKey === 'string' ? parsed.dateKey : '',
      placement: AD_PLACEMENT_SET.has(String(parsed.placement || ''))
        ? (parsed.placement as AdPlacementValue)
        : 'homepage_hero',
      impressions: sanitizeNonNegativeInt(parsed.impressions, 1_000_000_000),
      clicks: sanitizeNonNegativeInt(parsed.clicks, 1_000_000_000),
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : '',
    };
  });
}

async function reconcileDueAdsInExpress(
  ads: StoredAdvertisement[],
  saToken: string,
  nowMs: number
): Promise<StoredAdvertisement[]> {
  const nowIso = new Date(nowMs).toISOString();
  const updatedAds: StoredAdvertisement[] = [];
  for (const ad of ads) {
    const nextStatus = computeScheduleReconciliation(ad, nowMs);
    if (!nextStatus || nextStatus === ad.status) {
      updatedAds.push(ad);
      continue;
    }
    try {
      await fsCommit(
        [
          {
            collection: ADVERTISEMENTS_COLLECTION,
            docId: ad.id,
            fields: { status: nextStatus, updatedAt: nowIso },
            updateMaskPaths: ['status', 'updatedAt'],
            mustExist: true,
          },
        ],
        saToken
      );
      updatedAds.push({ ...ad, status: nextStatus, updatedAt: nowIso });
    } catch {
      updatedAds.push(ad);
    }
  }
  return updatedAds;
}

function parseBannerUploadMiddleware(req: Request, res: Response, next: NextFunction) {
  adBannerUpload.single('file')(req, res, (err: unknown) => {
    if (err) {
      if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
        res.status(400).json({ error: 'Banner image exceeds the 5 MB maximum file size limit.' });
        return;
      }
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Invalid banner image upload.',
      });
      return;
    }
    next();
  });
}

/**
 * Registers Advertisement Management routes on the AI Studio Preview Express server.
 * Reuses the exact pure validation, eligibility, state-machine, and DTO helpers from
 * `worker/advertisements.ts`, enforces fail-closed Firebase Bearer + admin authorization,
 * and returns honest 503 structured JSON when required Preview server credentials are absent.
 */
export function registerExpressAdvertisementRoutes(app: Express): void {
  // ── PUBLIC DELIVERY ────────────────────────────────────────────────────────
  app.get('/api/ads/public', async (req: Request, res: Response) => {
    try {
      const ip = getClientIp(req);
      if (!checkPreviewRateLimit(`ads-public:${ip}`, 60_000, 120)) {
        res.status(429).json({ ads: [], error: 'Too many requests.' });
        return;
      }

      const rawPlacement = typeof req.query.placement === 'string' ? req.query.placement.trim() : '';
      const placement =
        rawPlacement && AD_PLACEMENT_SET.has(rawPlacement)
          ? (rawPlacement as AdPlacementValue)
          : undefined;
      if (rawPlacement && !placement) {
        res.status(400).json({ error: 'Invalid advertisement placement.' });
        return;
      }

      if (!hasServiceAccountSecret()) {
        res.json({
          ok: true,
          ads: [],
          unavailable: true,
          code: 'PREVIEW_CAPABILITY_UNAVAILABLE',
        });
        return;
      }

      const saToken = await mintServiceAccountFirestoreToken();
      if (!saToken) {
        res.json({
          ok: true,
          ads: [],
          unavailable: true,
          code: 'PREVIEW_CAPABILITY_UNAVAILABLE',
        });
        return;
      }

      const rawAds = await listAllAdvertisements(saToken);
      const nowMs = Date.now();
      const allAds = await reconcileDueAdsInExpress(rawAds, saToken, nowMs);
      const eligible = sortPublicAds(
        allAds.filter((ad) => isAdPubliclyEligible(ad, nowMs, placement))
      ).map(toPublicAdvertisement);

      res.setHeader('Cache-Control', 'public, max-age=30');
      res.json({ ok: true, ads: eligible });
    } catch (err) {
      sendSafeError(res, err, 'Unable to load advertisements.');
    }
  });

  // ── PUBLIC ANALYTICS TRACKING ──────────────────────────────────────────────
  app.post('/api/ads/events', async (req: Request, res: Response) => {
    try {
      const ip = getClientIp(req);
      if (!checkPreviewRateLimit(`ads-evt:${ip}`, 60_000, 60)) {
        res.status(429).json({ ok: false, recorded: false, reason: 'rate_limited' });
        return;
      }

      const body = (req.body || {}) as {
        adId?: unknown;
        placement?: unknown;
        eventType?: unknown;
        sessionKey?: unknown;
      };
      const adId = typeof body.adId === 'string' ? body.adId.trim() : '';
      const placement = typeof body.placement === 'string' ? body.placement.trim() : '';
      const eventType = typeof body.eventType === 'string' ? body.eventType.trim() : '';
      const sessionKey = sanitizeAdText(body.sessionKey, 128).replace(/[^a-zA-Z0-9_-]/g, '');

      if (!isValidFirestoreId(adId)) {
        res.status(400).json({ error: 'Invalid advertisement ID.' });
        return;
      }
      if (!AD_PLACEMENT_SET.has(placement)) {
        res.status(400).json({ error: 'Invalid advertisement placement.' });
        return;
      }
      if (eventType !== 'impression' && eventType !== 'click') {
        res.status(400).json({ error: 'Invalid event type.' });
        return;
      }

      if (!hasServiceAccountSecret()) {
        res.status(503).json({
          ok: false,
          recorded: false,
          code: 'PREVIEW_CAPABILITY_UNAVAILABLE',
          error: 'Advertisement analytics tracking requires FIREBASE_SERVICE_ACCOUNT_JSON.',
        });
        return;
      }

      const ua = String(req.headers['user-agent'] || '').slice(0, 120);
      const visitorHash = crypto
        .createHash('sha256')
        .update(`${ip}|${ua}|${sessionKey}`)
        .digest('hex')
        .slice(0, 20);
      const dedupeKey = `ad_evt:${eventType}:${adId}:${placement}:${visitorHash}`;
      if (checkPreviewEventDedupe(dedupeKey)) {
        res.json({ ok: true, recorded: false, deduplicated: true });
        return;
      }

      const saToken = await mintServiceAccountFirestoreToken();
      if (!saToken) {
        res.status(503).json({
          ok: false,
          recorded: false,
          code: 'PREVIEW_CAPABILITY_UNAVAILABLE',
          error: 'Unable to mint Firestore service-account token.',
        });
        return;
      }

      const rawAd = await fsGetDoc<Partial<StoredAdvertisement>>(
        ADVERTISEMENTS_COLLECTION,
        adId,
        saToken
      );
      if (!rawAd) {
        res.status(404).json({ ok: true, recorded: false, reason: 'not_found' });
        return;
      }

      const ad = normalizeStoredAdvertisement(adId, rawAd);
      const nowMs = Date.now();
      if (!isAdPubliclyEligible(ad, nowMs, placement as AdPlacementValue)) {
        res.json({ ok: true, recorded: false, reason: 'not_eligible' });
        return;
      }

      const ttlMs = eventType === 'impression' ? 30 * 60 * 1000 : 15 * 1000;
      previewEventDedupe.set(dedupeKey, nowMs + ttlMs);

      const dateKey = formatYangonDateKey(nowMs);
      const statDocId = `${adId}_${dateKey}_${placement}`;
      const existingStat = await fsGetDoc<Partial<StoredAdvertisementStat>>(
        ADVERTISEMENT_STATS_COLLECTION,
        statDocId,
        saToken
      ).catch(() => null);

      const nowIso = new Date(nowMs).toISOString();
      const nextImpressions = (existingStat?.impressions || 0) + (eventType === 'impression' ? 1 : 0);
      const nextClicks = (existingStat?.clicks || 0) + (eventType === 'click' ? 1 : 0);

      await fsCommit(
        [
          {
            collection: ADVERTISEMENT_STATS_COLLECTION,
            docId: statDocId,
            fields: {
              id: statDocId,
              adId,
              dateKey,
              placement,
              impressions: nextImpressions,
              clicks: nextClicks,
              updatedAt: nowIso,
            },
          },
          {
            collection: ADVERTISEMENTS_COLLECTION,
            docId: adId,
            fields:
              eventType === 'impression'
                ? { impressionsCount: (ad.impressionsCount || 0) + 1, updatedAt: nowIso }
                : { clicksCount: (ad.clicksCount || 0) + 1, updatedAt: nowIso },
            updateMaskPaths:
              eventType === 'impression'
                ? ['impressionsCount', 'updatedAt']
                : ['clicksCount', 'updatedAt'],
            mustExist: true,
          },
        ],
        saToken
      );

      res.json({ ok: true, recorded: true });
    } catch (err) {
      sendSafeError(res, err, 'Unable to record advertisement event.');
    }
  });

  // ── ADMIN: IMAGEKIT BANNER UPLOAD ──────────────────────────────────────────
  app.post(
    '/api/admin/ads/upload-banner',
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { caller } = await requireExpressAdminCaller(req);
        if (!checkPreviewRateLimit(`ads-upload:${caller.uid}`, 15 * 60 * 1000, 30)) {
          res.status(429).json({ error: 'Too many banner uploads. Please wait a few minutes.' });
          return;
        }
        if (!isImageKitConfigured() || !getImageKitConfig()) {
          res.status(503).json({
            code: 'PREVIEW_CAPABILITY_UNAVAILABLE',
            error:
              'ImageKit is not configured on the Preview server. Configure IMAGEKIT_URL_ENDPOINT, IMAGEKIT_PUBLIC_KEY, and IMAGEKIT_PRIVATE_KEY.',
          });
          return;
        }
        next();
      } catch (err) {
        sendSafeError(res, err, 'Unable to authorize banner upload.');
      }
    },
    parseBannerUploadMiddleware,
    async (req: Request, res: Response) => {
      try {
        const file = req.file;
        if (!file || !file.buffer) {
          res.status(400).json({ error: 'Banner image file is required.' });
          return;
        }
        const variant = req.body?.variant === 'mobile' ? 'mobile' : 'desktop';
        const bytes = new Uint8Array(file.buffer);
        const validation = validateAdImageBytes(
          bytes,
          file.originalname || `ad-${variant}.png`,
          file.mimetype || ''
        );
        if (!validation.valid) {
          res.status(400).json({ error: validation.error });
          return;
        }

        const cleanBase =
          safeBasename(file.originalname || `banner${validation.ext}`)
            .replace(/\.[^.]+$/, '')
            .replace(/[^a-zA-Z0-9_-]/g, '-')
            .slice(0, 48) || 'banner';
        const uploadName = `ad-${variant}-${cleanBase}-${randomHex(4)}${validation.ext}`;

        let uploaded;
        try {
          uploaded = await uploadBufferToImageKit({
            buffer: file.buffer,
            fileName: uploadName,
            mimeType: validation.normalizedMime,
            folder: ADVERTISEMENT_IMAGEKIT_FOLDER,
            isPrivateFile: false,
            tags: ['advertisement', variant],
          });
        } catch (err) {
          res.status(502).json({
            error: `ImageKit upload failed: ${sanitizeImageKitError(err)}`,
          });
          return;
        }

        res.json({
          ok: true,
          provider: 'imagekit',
          folder: ADVERTISEMENT_IMAGEKIT_FOLDER,
          fileId: uploaded.fileId,
          filePath: uploaded.filePath,
          url: uploaded.url,
          size: uploaded.size,
          width: validation.width,
          height: validation.height,
          mimeType: validation.normalizedMime,
        });
      } catch (err) {
        sendSafeError(res, err, 'Unable to upload banner image.');
      }
    }
  );

  // ── ADMIN: OVERVIEW KPIs ───────────────────────────────────────────────────
  app.get('/api/admin/ads/overview', async (req: Request, res: Response) => {
    try {
      const { saToken } = await requireExpressAdminCaller(req);
      const [rawAds, advertisers] = await Promise.all([
        listAllAdvertisements(saToken),
        listAllAdvertisers(saToken),
      ]);
      const nowMs = Date.now();
      const ads = await reconcileDueAdsInExpress(rawAds, saToken, nowMs);

      let activeAds = 0;
      let pendingReview = 0;
      let expiredCampaigns = 0;
      let scheduledAds = 0;
      let totalAgreedMmk = 0;
      let totalRevenueMmk = 0;
      let outstandingMmk = 0;
      let totalImpressions = 0;
      let totalClicks = 0;

      for (const ad of ads) {
        if (ad.status === 'active' && ad.endAtMs > nowMs) activeAds++;
        if (ad.status === 'pending_review') pendingReview++;
        if (ad.status === 'scheduled') scheduledAds++;
        if (
          ad.status === 'expired' ||
          ((ad.status === 'active' || ad.status === 'scheduled') &&
            ad.endAtMs > 0 &&
            ad.endAtMs <= nowMs)
        ) {
          expiredCampaigns++;
        }
        if (ad.status !== 'archived' && ad.status !== 'rejected') {
          totalAgreedMmk += ad.agreedPriceMmk || 0;
          if (ad.paymentStatus !== 'refunded') {
            totalRevenueMmk += ad.amountPaidMmk || 0;
            outstandingMmk += Math.max(0, (ad.agreedPriceMmk || 0) - (ad.amountPaidMmk || 0));
          }
        }
        totalImpressions += ad.impressionsCount || 0;
        totalClicks += ad.clicksCount || 0;
      }

      res.json({
        ok: true,
        overview: {
          totalCampaigns: ads.length,
          activeAds,
          pendingReview,
          scheduledAds,
          expiredCampaigns,
          totalAdvertisers: advertisers.length,
          totalAgreedMmk,
          totalRevenueMmk,
          outstandingMmk,
          totalImpressions,
          totalClicks,
          ctr: calculateCtr(totalImpressions, totalClicks),
        },
        imageKitConfigured: isImageKitConfigured(),
      });
    } catch (err) {
      sendSafeError(res, err, 'Unable to load advertisement overview.');
    }
  });

  // ── ADMIN: ANALYTICS ───────────────────────────────────────────────────────
  app.get('/api/admin/ads/analytics', async (req: Request, res: Response) => {
    try {
      const { saToken } = await requireExpressAdminCaller(req);
      const fromKey = String(req.query.from || '').replace(/-/g, '').trim();
      const toKey = String(req.query.to || '').replace(/-/g, '').trim();
      const filterAdId = String(req.query.adId || '').trim();
      const filterPlacement = String(req.query.placement || '').trim();

      const [ads, stats] = await Promise.all([
        listAllAdvertisements(saToken),
        listAllStats(saToken),
      ]);

      const adMap = new Map(ads.map((a) => [a.id, a]));
      const filteredStats = stats.filter((s) => {
        if (fromKey && /^\d{8}$/.test(fromKey) && s.dateKey < fromKey) return false;
        if (toKey && /^\d{8}$/.test(toKey) && s.dateKey > toKey) return false;
        if (filterAdId && s.adId !== filterAdId) return false;
        if (filterPlacement && AD_PLACEMENT_SET.has(filterPlacement) && s.placement !== filterPlacement) {
          return false;
        }
        return true;
      });

      let totalImpressions = 0;
      let totalClicks = 0;
      const byPlacementMap = new Map<
        AdPlacementValue,
        { placement: AdPlacementValue; impressions: number; clicks: number }
      >();
      for (const p of AD_PLACEMENTS) {
        byPlacementMap.set(p, { placement: p, impressions: 0, clicks: 0 });
      }
      const byCampaignMap = new Map<
        string,
        {
          adId: string;
          title: string;
          advertiserName: string;
          status: AdStatusValue;
          startAt: string;
          endAt: string;
          impressions: number;
          clicks: number;
        }
      >();
      const byDateMap = new Map<string, { dateKey: string; impressions: number; clicks: number }>();

      for (const s of filteredStats) {
        totalImpressions += s.impressions;
        totalClicks += s.clicks;
        const pEntry = byPlacementMap.get(s.placement);
        if (pEntry) {
          pEntry.impressions += s.impressions;
          pEntry.clicks += s.clicks;
        }
        const ad = adMap.get(s.adId);
        const cEntry = byCampaignMap.get(s.adId) || {
          adId: s.adId,
          title: ad?.title || 'Deleted Campaign',
          advertiserName: ad?.advertiserName || '—',
          status: ad?.status || 'archived',
          startAt: ad?.startAt || '',
          endAt: ad?.endAt || '',
          impressions: 0,
          clicks: 0,
        };
        cEntry.impressions += s.impressions;
        cEntry.clicks += s.clicks;
        byCampaignMap.set(s.adId, cEntry);

        const dEntry = byDateMap.get(s.dateKey) || { dateKey: s.dateKey, impressions: 0, clicks: 0 };
        dEntry.impressions += s.impressions;
        dEntry.clicks += s.clicks;
        byDateMap.set(s.dateKey, dEntry);
      }

      res.json({
        ok: true,
        analytics: {
          totalImpressions,
          totalClicks,
          ctr: calculateCtr(totalImpressions, totalClicks),
          byPlacement: Array.from(byPlacementMap.values()).map((row) => ({
            ...row,
            ctr: calculateCtr(row.impressions, row.clicks),
          })),
          byCampaign: Array.from(byCampaignMap.values())
            .map((row) => ({ ...row, ctr: calculateCtr(row.impressions, row.clicks) }))
            .sort((a, b) => b.impressions - a.impressions || b.clicks - a.clicks),
          daily: Array.from(byDateMap.values())
            .map((row) => ({ ...row, ctr: calculateCtr(row.impressions, row.clicks) }))
            .sort((a, b) => a.dateKey.localeCompare(b.dateKey)),
        },
      });
    } catch (err) {
      sendSafeError(res, err, 'Unable to load advertisement analytics.');
    }
  });

  // ── ADMIN: LIST CAMPAIGNS ──────────────────────────────────────────────────
  app.get('/api/admin/ads', async (req: Request, res: Response) => {
    try {
      const { saToken } = await requireExpressAdminCaller(req);
      const statusFilter = String(req.query.status || '').trim();
      const placementFilter = String(req.query.placement || '').trim();
      const advertiserFilter = String(req.query.advertiserId || '').trim();
      const search = String(req.query.q || '').trim().toLowerCase();
      const page = Math.max(1, Number.parseInt(String(req.query.page || '1'), 10) || 1);
      const pageSize = Math.max(
        1,
        Math.min(100, Number.parseInt(String(req.query.pageSize || '12'), 10) || 12)
      );

      const rawAds = await listAllAdvertisements(saToken);
      const nowMs = Date.now();
      const allAds = await reconcileDueAdsInExpress(rawAds, saToken, nowMs);
      const filtered = allAds
        .filter((ad) => {
          if (statusFilter && statusFilter !== 'all') {
            if (statusFilter === 'expired') {
              const isPastEnd =
                (ad.status === 'active' || ad.status === 'scheduled') &&
                ad.endAtMs > 0 &&
                ad.endAtMs <= nowMs;
              if (ad.status !== 'expired' && !isPastEnd) return false;
            } else if (ad.status !== statusFilter) {
              return false;
            }
          }
          if (placementFilter && AD_PLACEMENT_SET.has(placementFilter)) {
            if (!ad.placements.includes(placementFilter as AdPlacementValue)) return false;
          }
          if (advertiserFilter && ad.advertiserId !== advertiserFilter) return false;
          if (search) {
            const haystack = `${ad.title} ${ad.advertiserName} ${ad.description} ${ad.paymentReference}`.toLowerCase();
            if (!haystack.includes(search)) return false;
          }
          return true;
        })
        .sort((a, b) => String(b.updatedAt || b.createdAt).localeCompare(String(a.updatedAt || a.createdAt)));

      const total = filtered.length;
      const start = (page - 1) * pageSize;
      res.json({
        ok: true,
        items: filtered.slice(start, start + pageSize),
        total,
        page,
        pageSize,
        totalPages: Math.max(1, Math.ceil(total / pageSize)),
      });
    } catch (err) {
      sendSafeError(res, err, 'Unable to load advertisements.');
    }
  });

  // ── ADMIN: CREATE CAMPAIGN ─────────────────────────────────────────────────
  app.post('/api/admin/ads', async (req: Request, res: Response) => {
    try {
      const { caller, saToken } = await requireExpressAdminCaller(req);
      const body = (req.body || {}) as Record<string, unknown>;

      const title = sanitizeAdText(body.title, 160);
      if (!title) {
        res.status(400).json({ error: 'Advertisement title is required.' });
        return;
      }

      const advertiserId = typeof body.advertiserId === 'string' ? body.advertiserId.trim() : '';
      if (!isValidFirestoreId(advertiserId)) {
        res.status(400).json({ error: 'Please select a valid advertiser.' });
        return;
      }
      const advertiserRaw = await fsGetDoc<Partial<StoredAdvertiser>>(
        ADVERTISERS_COLLECTION,
        advertiserId,
        saToken
      );
      if (!advertiserRaw) {
        res.status(404).json({ error: 'Selected advertiser was not found.' });
        return;
      }
      const advertiser = normalizeStoredAdvertiser(advertiserId, advertiserRaw);

      const description = sanitizeAdText(body.description, 500, true);
      const adType: AdTypeValue = AD_TYPE_SET.has(String(body.adType || ''))
        ? (body.adType as AdTypeValue)
        : 'banner';
      const ikEnv = getPreviewImageKitEnv();

      const desktopUrlCheck = validateAdBannerUrl(body.desktopBannerUrl, ikEnv, {
        required: true,
        label: 'Desktop banner image',
      });
      if (!desktopUrlCheck.ok) {
        res.status(400).json({ error: desktopUrlCheck.error });
        return;
      }
      const mobileUrlCheck = validateAdBannerUrl(body.mobileBannerUrl, ikEnv, {
        required: false,
        label: 'Mobile banner image',
      });
      if (!mobileUrlCheck.ok) {
        res.status(400).json({ error: mobileUrlCheck.error });
        return;
      }
      const destCheck = validateAdDestinationUrl(body.destinationUrl);
      if (!destCheck.ok) {
        res.status(400).json({ error: destCheck.error });
        return;
      }

      const placements = normalizeAdPlacements(body.placements);
      if (!placements.length) {
        res.status(400).json({ error: 'Select at least one advertisement placement.' });
        return;
      }

      const startAtMs = parseIsoDateToMs(body.startAt);
      const endAtMs = parseIsoDateToMs(body.endAt);
      if (startAtMs === null || endAtMs === null) {
        res.status(400).json({ error: 'Valid start and end dates are required.' });
        return;
      }
      if (endAtMs <= startAtMs) {
        res.status(400).json({ error: 'End date and time must be after the start date and time.' });
        return;
      }

      const initialStatus: AdStatusValue =
        body.initialStatus === 'pending_review' ? 'pending_review' : 'draft';
      const agreedPriceMmk = sanitizeNonNegativeInt(body.agreedPriceMmk, 1_000_000_000);
      const amountPaidMmk = sanitizeNonNegativeInt(body.amountPaidMmk, 1_000_000_000);
      const paymentMethod = AD_PAYMENT_METHOD_SET.has(String(body.paymentMethod || ''))
        ? (body.paymentMethod as AdPaymentMethodValue)
        : '';
      const rawPaymentStatus = String(body.paymentStatus || 'unpaid');
      const paymentStatus: AdPaymentStatusValue = AD_PAYMENT_STATUS_SET.has(rawPaymentStatus)
        ? (rawPaymentStatus as AdPaymentStatusValue)
        : 'unpaid';

      if (paymentStatus === 'paid' && amountPaidMmk < agreedPriceMmk) {
        res.status(400).json({
          error: 'Amount paid must meet or exceed agreed price before marking payment as Paid.',
        });
        return;
      }

      const nowIso = new Date().toISOString();
      const adId = `ad_${Date.now().toString(36)}_${randomHex(5)}`;
      const verifyNow =
        body.verifyPayment === true && paymentStatus === 'paid' && amountPaidMmk >= agreedPriceMmk;

      const record: StoredAdvertisement = {
        id: adId,
        advertiserId,
        advertiserName: advertiser.companyName,
        title,
        description,
        adType,
        desktopBannerUrl: desktopUrlCheck.url,
        desktopBannerFileId: sanitizeAdText(body.desktopBannerFileId, 160),
        desktopBannerFilePath: sanitizeAdText(body.desktopBannerFilePath, 300),
        desktopBannerWidth: sanitizeNonNegativeInt(body.desktopBannerWidth, 5000),
        desktopBannerHeight: sanitizeNonNegativeInt(body.desktopBannerHeight, 5000),
        mobileBannerUrl: mobileUrlCheck.url,
        mobileBannerFileId: sanitizeAdText(body.mobileBannerFileId, 160),
        mobileBannerFilePath: sanitizeAdText(body.mobileBannerFilePath, 300),
        mobileBannerWidth: sanitizeNonNegativeInt(body.mobileBannerWidth, 5000),
        mobileBannerHeight: sanitizeNonNegativeInt(body.mobileBannerHeight, 5000),
        destinationUrl: destCheck.url,
        placements,
        startAt: new Date(startAtMs).toISOString(),
        endAt: new Date(endAtMs).toISOString(),
        startAtMs,
        endAtMs,
        priority: sanitizePriority(body.priority),
        displayOrder: sanitizeDisplayOrder(body.displayOrder),
        status: initialStatus,
        approved: false,
        approvedAt: '',
        approvedByUid: '',
        approvedByEmail: '',
        rejectionReason: '',
        previousStatus: '',
        agreedPriceMmk,
        amountPaidMmk,
        paymentMethod,
        paymentDate: sanitizeAdText(body.paymentDate, 40),
        paymentReference: sanitizeAdText(body.paymentReference, 160),
        paymentStatus,
        paymentVerified: verifyNow,
        paymentVerifiedAt: verifyNow ? nowIso : '',
        paymentVerifiedByUid: verifyNow ? caller.uid : '',
        paymentVerifiedByEmail: verifyNow ? caller.email : '',
        internalNotes: sanitizeAdText(body.internalNotes, 2000, true),
        impressionsCount: 0,
        clicksCount: 0,
        createdAt: nowIso,
        updatedAt: nowIso,
        createdByUid: caller.uid,
        createdByEmail: caller.email,
      };

      const existingAds = await listAllAdvertisements(saToken);
      const conflicts = detectPlacementScheduleOverlaps(record, existingAds);

      await fsCommit(
        [
          {
            collection: ADVERTISEMENTS_COLLECTION,
            docId: adId,
            fields: { ...record },
            mustExist: false,
          },
        ],
        saToken
      );

      res.status(201).json({ ok: true, advertisement: record, conflicts });
    } catch (err) {
      sendSafeError(res, err, 'Unable to create advertisement.');
    }
  });

  // ── ADMIN: GET CAMPAIGN DETAIL ─────────────────────────────────────────────
  app.get('/api/admin/ads/:adId', async (req: Request, res: Response) => {
    try {
      const { saToken } = await requireExpressAdminCaller(req);
      const adId = req.params.adId || '';
      if (!isValidFirestoreId(adId)) {
        res.status(400).json({ error: 'Invalid advertisement ID.' });
        return;
      }

      const rawAd = await fsGetDoc<Partial<StoredAdvertisement>>(
        ADVERTISEMENTS_COLLECTION,
        adId,
        saToken
      );
      if (!rawAd) {
        res.status(404).json({ error: 'Advertisement not found.' });
        return;
      }
      const ad = normalizeStoredAdvertisement(adId, rawAd);
      const [rawAdvertiser, allStats] = await Promise.all([
        ad.advertiserId
          ? fsGetDoc<Partial<StoredAdvertiser>>(
              ADVERTISERS_COLLECTION,
              ad.advertiserId,
              saToken
            ).catch(() => null)
          : Promise.resolve(null),
        listAllStats(saToken),
      ]);

      const adStats = allStats.filter((s) => s.adId === adId);
      const byPlacement = AD_PLACEMENTS.map((placement) => {
        const rows = adStats.filter((s) => s.placement === placement);
        const impressions = rows.reduce((sum, r) => sum + r.impressions, 0);
        const clicks = rows.reduce((sum, r) => sum + r.clicks, 0);
        return { placement, impressions, clicks, ctr: calculateCtr(impressions, clicks) };
      });

      res.json({
        ok: true,
        advertisement: ad,
        advertiser: rawAdvertiser ? normalizeStoredAdvertiser(ad.advertiserId, rawAdvertiser) : null,
        stats: {
          impressions: ad.impressionsCount,
          clicks: ad.clicksCount,
          ctr: calculateCtr(ad.impressionsCount, ad.clicksCount),
          byPlacement,
          daily: adStats.sort((a, b) => a.dateKey.localeCompare(b.dateKey)),
        },
      });
    } catch (err) {
      sendSafeError(res, err, 'Unable to load advertisement details.');
    }
  });

  // ── ADMIN: EDIT CAMPAIGN ───────────────────────────────────────────────────
  app.patch('/api/admin/ads/:adId', async (req: Request, res: Response) => {
    try {
      const { saToken } = await requireExpressAdminCaller(req);
      const adId = req.params.adId || '';
      if (!isValidFirestoreId(adId)) {
        res.status(400).json({ error: 'Invalid advertisement ID.' });
        return;
      }

      const rawExisting = await fsGetDoc<Partial<StoredAdvertisement>>(
        ADVERTISEMENTS_COLLECTION,
        adId,
        saToken
      );
      if (!rawExisting) {
        res.status(404).json({ error: 'Advertisement not found.' });
        return;
      }
      const existing = normalizeStoredAdvertisement(adId, rawExisting);
      const body = (req.body || {}) as Record<string, unknown>;

      let advertiserId = existing.advertiserId;
      let advertiserName = existing.advertiserName;
      if (
        typeof body.advertiserId === 'string' &&
        body.advertiserId.trim() &&
        body.advertiserId.trim() !== existing.advertiserId
      ) {
        const candidateAdvId = body.advertiserId.trim();
        if (!isValidFirestoreId(candidateAdvId)) {
          res.status(400).json({ error: 'Invalid advertiser ID.' });
          return;
        }
        const advRaw = await fsGetDoc<Partial<StoredAdvertiser>>(
          ADVERTISERS_COLLECTION,
          candidateAdvId,
          saToken
        );
        if (!advRaw) {
          res.status(404).json({ error: 'Selected advertiser was not found.' });
          return;
        }
        advertiserId = candidateAdvId;
        advertiserName = normalizeStoredAdvertiser(candidateAdvId, advRaw).companyName;
      }

      const title = body.title !== undefined ? sanitizeAdText(body.title, 160) : existing.title;
      if (!title) {
        res.status(400).json({ error: 'Advertisement title is required.' });
        return;
      }
      const description =
        body.description !== undefined
          ? sanitizeAdText(body.description, 500, true)
          : existing.description;
      const adType: AdTypeValue =
        body.adType !== undefined && AD_TYPE_SET.has(String(body.adType))
          ? (body.adType as AdTypeValue)
          : existing.adType;
      const ikEnv = getPreviewImageKitEnv();

      const desktopUrlCheck =
        body.desktopBannerUrl !== undefined
          ? validateAdBannerUrl(body.desktopBannerUrl, ikEnv, {
              required: true,
              label: 'Desktop banner image',
            })
          : { ok: true as const, url: existing.desktopBannerUrl };
      if (!desktopUrlCheck.ok) {
        res.status(400).json({ error: desktopUrlCheck.error });
        return;
      }
      const mobileUrlCheck =
        body.mobileBannerUrl !== undefined
          ? validateAdBannerUrl(body.mobileBannerUrl, ikEnv, {
              required: false,
              label: 'Mobile banner image',
            })
          : { ok: true as const, url: existing.mobileBannerUrl };
      if (!mobileUrlCheck.ok) {
        res.status(400).json({ error: mobileUrlCheck.error });
        return;
      }
      const destCheck =
        body.destinationUrl !== undefined
          ? validateAdDestinationUrl(body.destinationUrl)
          : { ok: true as const, url: existing.destinationUrl };
      if (!destCheck.ok) {
        res.status(400).json({ error: destCheck.error });
        return;
      }

      const placements =
        body.placements !== undefined ? normalizeAdPlacements(body.placements) : existing.placements;
      if (!placements.length) {
        res.status(400).json({ error: 'Select at least one placement.' });
        return;
      }

      const startAtMs = body.startAt !== undefined ? parseIsoDateToMs(body.startAt) : existing.startAtMs;
      const endAtMs = body.endAt !== undefined ? parseIsoDateToMs(body.endAt) : existing.endAtMs;
      if (startAtMs === null || endAtMs === null || endAtMs <= startAtMs) {
        res.status(400).json({ error: 'End date and time must be after the start date and time.' });
        return;
      }

      const materialChanged = hasMaterialAdChanges(existing, {
        title,
        description,
        adType,
        desktopBannerUrl: desktopUrlCheck.url,
        mobileBannerUrl: mobileUrlCheck.url,
        destinationUrl: destCheck.url,
        placements,
        startAtMs,
        endAtMs,
      });
      const needsReapproval =
        materialChanged && ['approved', 'scheduled', 'active'].includes(existing.status);

      const nowIso = new Date().toISOString();
      const updated: StoredAdvertisement = {
        ...existing,
        advertiserId,
        advertiserName,
        title,
        description,
        adType,
        desktopBannerUrl: desktopUrlCheck.url,
        desktopBannerFileId:
          body.desktopBannerFileId !== undefined
            ? sanitizeAdText(body.desktopBannerFileId, 160)
            : existing.desktopBannerFileId,
        desktopBannerFilePath:
          body.desktopBannerFilePath !== undefined
            ? sanitizeAdText(body.desktopBannerFilePath, 300)
            : existing.desktopBannerFilePath,
        desktopBannerWidth:
          body.desktopBannerWidth !== undefined
            ? sanitizeNonNegativeInt(body.desktopBannerWidth, 5000)
            : existing.desktopBannerWidth,
        desktopBannerHeight:
          body.desktopBannerHeight !== undefined
            ? sanitizeNonNegativeInt(body.desktopBannerHeight, 5000)
            : existing.desktopBannerHeight,
        mobileBannerUrl: mobileUrlCheck.url,
        mobileBannerFileId:
          body.mobileBannerFileId !== undefined
            ? sanitizeAdText(body.mobileBannerFileId, 160)
            : existing.mobileBannerFileId,
        mobileBannerFilePath:
          body.mobileBannerFilePath !== undefined
            ? sanitizeAdText(body.mobileBannerFilePath, 300)
            : existing.mobileBannerFilePath,
        mobileBannerWidth:
          body.mobileBannerWidth !== undefined
            ? sanitizeNonNegativeInt(body.mobileBannerWidth, 5000)
            : existing.mobileBannerWidth,
        mobileBannerHeight:
          body.mobileBannerHeight !== undefined
            ? sanitizeNonNegativeInt(body.mobileBannerHeight, 5000)
            : existing.mobileBannerHeight,
        destinationUrl: destCheck.url,
        placements,
        startAt: new Date(startAtMs).toISOString(),
        endAt: new Date(endAtMs).toISOString(),
        startAtMs,
        endAtMs,
        priority: body.priority !== undefined ? sanitizePriority(body.priority) : existing.priority,
        displayOrder:
          body.displayOrder !== undefined ? sanitizeDisplayOrder(body.displayOrder) : existing.displayOrder,
        internalNotes:
          body.internalNotes !== undefined
            ? sanitizeAdText(body.internalNotes, 2000, true)
            : existing.internalNotes,
        ...(needsReapproval
          ? {
              status: 'pending_review' as AdStatusValue,
              approved: false,
              approvedAt: '',
              approvedByUid: '',
              approvedByEmail: '',
            }
          : {}),
        updatedAt: nowIso,
      };

      const allAds = await listAllAdvertisements(saToken);
      const conflicts = detectPlacementScheduleOverlaps(updated, allAds);

      await fsCommit(
        [
          {
            collection: ADVERTISEMENTS_COLLECTION,
            docId: adId,
            fields: { ...updated },
            mustExist: true,
          },
        ],
        saToken
      );

      res.json({ ok: true, advertisement: updated, approvalReset: needsReapproval, conflicts });
    } catch (err) {
      sendSafeError(res, err, 'Unable to update advertisement.');
    }
  });

  // ── ADMIN: TRANSITION ACTION & DEDICATED ALIASES ───────────────────────────
  async function executeExpressAdTransition(
    req: Request,
    res: Response,
    action: AdTransitionAction,
    rejectionReason = ''
  ) {
    const { caller, saToken } = await requireExpressAdminCaller(req);
    const adId = req.params.adId || '';
    if (!isValidFirestoreId(adId)) {
      res.status(400).json({ error: 'Invalid advertisement ID.' });
      return;
    }

    const rawExisting = await fsGetDoc<Partial<StoredAdvertisement>>(
      ADVERTISEMENTS_COLLECTION,
      adId,
      saToken
    );
    if (!rawExisting) {
      res.status(404).json({ error: 'Advertisement not found.' });
      return;
    }
    const existing = normalizeStoredAdvertisement(adId, rawExisting);

    const nowMs = Date.now();
    const transition = evaluateAdTransition(existing, action, nowMs, { rejectionReason });
    if (!transition.ok) {
      res.status(transition.status).json({ error: transition.error });
      return;
    }

    const nowIso = new Date(nowMs).toISOString();
    const updated: StoredAdvertisement = {
      ...existing,
      ...transition.next,
      ...(action === 'approve'
        ? { approvedByUid: caller.uid, approvedByEmail: caller.email }
        : {}),
      updatedAt: nowIso,
    };

    const allAds = await listAllAdvertisements(saToken);
    const conflicts =
      action === 'publish' || action === 'schedule' || action === 'approve'
        ? detectPlacementScheduleOverlaps(updated, allAds)
        : [];

    await fsCommit(
      [
        {
          collection: ADVERTISEMENTS_COLLECTION,
          docId: adId,
          fields: { ...updated },
          mustExist: true,
        },
      ],
      saToken
    );

    res.json({ ok: true, advertisement: updated, conflicts });
  }

  app.post('/api/admin/ads/:adId/action', async (req: Request, res: Response) => {
    try {
      const body = (req.body || {}) as { action?: unknown; rejectionReason?: unknown };
      const action = typeof body.action === 'string' ? body.action.trim() : '';
      if (!(AD_TRANSITION_ACTIONS as readonly string[]).includes(action)) {
        res.status(400).json({ error: 'Invalid campaign action.' });
        return;
      }
      await executeExpressAdTransition(
        req,
        res,
        action as AdTransitionAction,
        typeof body.rejectionReason === 'string' ? body.rejectionReason : ''
      );
    } catch (err) {
      sendSafeError(res, err, 'Unable to update campaign status.');
    }
  });

  app.post('/api/admin/ads/:adId/approve', async (req: Request, res: Response) => {
    try {
      await executeExpressAdTransition(req, res, 'approve');
    } catch (err) {
      sendSafeError(res, err, 'Unable to approve advertisement.');
    }
  });

  app.post('/api/admin/ads/:adId/publish', async (req: Request, res: Response) => {
    try {
      await executeExpressAdTransition(req, res, 'publish');
    } catch (err) {
      sendSafeError(res, err, 'Unable to publish advertisement.');
    }
  });

  app.post('/api/admin/ads/:adId/pause', async (req: Request, res: Response) => {
    try {
      await executeExpressAdTransition(req, res, 'pause');
    } catch (err) {
      sendSafeError(res, err, 'Unable to pause advertisement.');
    }
  });

  app.post('/api/admin/ads/:adId/reject', async (req: Request, res: Response) => {
    try {
      const body = (req.body || {}) as { rejectionReason?: unknown; reason?: unknown };
      const reason =
        typeof body.rejectionReason === 'string'
          ? body.rejectionReason
          : typeof body.reason === 'string'
            ? body.reason
            : '';
      await executeExpressAdTransition(req, res, 'reject', reason);
    } catch (err) {
      sendSafeError(res, err, 'Unable to reject advertisement.');
    }
  });

  // ── ADMIN: PAYMENT RECORD & VERIFICATION ───────────────────────────────────
  app.post('/api/admin/ads/:adId/payment', async (req: Request, res: Response) => {
    try {
      const { caller, saToken } = await requireExpressAdminCaller(req);
      const adId = req.params.adId || '';
      if (!isValidFirestoreId(adId)) {
        res.status(400).json({ error: 'Invalid advertisement ID.' });
        return;
      }

      const rawExisting = await fsGetDoc<Partial<StoredAdvertisement>>(
        ADVERTISEMENTS_COLLECTION,
        adId,
        saToken
      );
      if (!rawExisting) {
        res.status(404).json({ error: 'Advertisement not found.' });
        return;
      }
      const existing = normalizeStoredAdvertisement(adId, rawExisting);

      const body = (req.body || {}) as Record<string, unknown>;
      const agreedPriceMmk =
        body.agreedPriceMmk !== undefined
          ? sanitizeNonNegativeInt(body.agreedPriceMmk, 1_000_000_000)
          : existing.agreedPriceMmk;
      const amountPaidMmk =
        body.amountPaidMmk !== undefined
          ? sanitizeNonNegativeInt(body.amountPaidMmk, 1_000_000_000)
          : existing.amountPaidMmk;
      const paymentMethod =
        body.paymentMethod !== undefined && AD_PAYMENT_METHOD_SET.has(String(body.paymentMethod))
          ? (body.paymentMethod as AdPaymentMethodValue)
          : existing.paymentMethod;
      const paymentDate =
        body.paymentDate !== undefined ? sanitizeAdText(body.paymentDate, 40) : existing.paymentDate;
      const paymentReference =
        body.paymentReference !== undefined
          ? sanitizeAdText(body.paymentReference, 160)
          : existing.paymentReference;
      const rawPaymentStatus = String(body.paymentStatus ?? existing.paymentStatus);
      if (!AD_PAYMENT_STATUS_SET.has(rawPaymentStatus)) {
        res.status(400).json({ error: 'Invalid payment status.' });
        return;
      }
      const paymentStatus = rawPaymentStatus as AdPaymentStatusValue;
      const verifyPayment = body.verifyPayment === true;

      if (paymentStatus === 'paid' && amountPaidMmk < agreedPriceMmk) {
        res.status(400).json({
          error: 'Amount paid must be at least the agreed campaign price to mark as Paid.',
        });
        return;
      }
      if (paymentStatus === 'paid' && !verifyPayment) {
        res.status(400).json({
          error: 'Explicit admin payment verification is required before marking a campaign as Paid.',
        });
        return;
      }

      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const paymentVerified = paymentStatus === 'paid' && verifyPayment;
      const autoPause =
        !paymentVerified && (existing.status === 'active' || existing.status === 'scheduled');

      const candidateUpdated: StoredAdvertisement = {
        ...existing,
        agreedPriceMmk,
        amountPaidMmk,
        paymentMethod,
        paymentDate,
        paymentReference,
        paymentStatus,
        paymentVerified,
        paymentVerifiedAt: paymentVerified ? nowIso : '',
        paymentVerifiedByUid: paymentVerified ? caller.uid : '',
        paymentVerifiedByEmail: paymentVerified ? caller.email : '',
        ...(autoPause ? { status: 'paused' as AdStatusValue } : {}),
        updatedAt: nowIso,
      };

      const autoTransitionedTo = autoPause
        ? null
        : computeScheduleReconciliation(candidateUpdated, nowMs);
      const updated: StoredAdvertisement =
        autoTransitionedTo && autoTransitionedTo !== candidateUpdated.status
          ? { ...candidateUpdated, status: autoTransitionedTo }
          : candidateUpdated;

      await fsCommit(
        [
          {
            collection: ADVERTISEMENTS_COLLECTION,
            docId: adId,
            fields: { ...updated },
            mustExist: true,
          },
        ],
        saToken
      );

      res.json({
        ok: true,
        advertisement: updated,
        autoPaused: autoPause,
        autoTransitionedTo: autoTransitionedTo || null,
      });
    } catch (err) {
      sendSafeError(res, err, 'Unable to update payment record.');
    }
  });

  // ── ADMIN: DELETE CAMPAIGN ─────────────────────────────────────────────────
  app.delete('/api/admin/ads/:adId', async (req: Request, res: Response) => {
    try {
      const { saToken } = await requireExpressAdminCaller(req);
      const adId = req.params.adId || '';
      if (!isValidFirestoreId(adId)) {
        res.status(400).json({ error: 'Invalid advertisement ID.' });
        return;
      }

      const rawExisting = await fsGetDoc<Partial<StoredAdvertisement>>(
        ADVERTISEMENTS_COLLECTION,
        adId,
        saToken
      );
      if (!rawExisting) {
        res.status(404).json({ error: 'Advertisement not found.' });
        return;
      }
      const existing = normalizeStoredAdvertisement(adId, rawExisting);

      await fsDeleteDoc(ADVERTISEMENTS_COLLECTION, adId, saToken);

      if (isImageKitConfigured()) {
        const remainingAds = await listAllAdvertisements(saToken).catch(() => []);
        const usedFileIds = new Set(
          remainingAds.flatMap((a) => [a.desktopBannerFileId, a.mobileBannerFileId]).filter(Boolean)
        );
        for (const fileId of [existing.desktopBannerFileId, existing.mobileBannerFileId]) {
          if (fileId && !usedFileIds.has(fileId)) {
            await deleteImageKitFile(fileId).catch(() => {});
          }
        }
      }

      res.json({ ok: true, deletedId: adId });
    } catch (err) {
      sendSafeError(res, err, 'Unable to delete advertisement.');
    }
  });

  // ── ADMIN: ADVERTISERS DIRECTORY ───────────────────────────────────────────
  app.get('/api/admin/advertisers', async (req: Request, res: Response) => {
    try {
      const { saToken } = await requireExpressAdminCaller(req);
      const [advertisers, ads] = await Promise.all([
        listAllAdvertisers(saToken),
        listAllAdvertisements(saToken),
      ]);
      const items = advertisers
        .map((adv) => buildAdvertiserSummary(adv, ads))
        .sort((a, b) => a.companyName.localeCompare(b.companyName));
      res.json({ ok: true, items });
    } catch (err) {
      sendSafeError(res, err, 'Unable to load advertisers.');
    }
  });

  app.get('/api/admin/advertisers/:advertiserId', async (req: Request, res: Response) => {
    try {
      const { saToken } = await requireExpressAdminCaller(req);
      const advertiserId = req.params.advertiserId || '';
      if (!isValidFirestoreId(advertiserId)) {
        res.status(400).json({ error: 'Invalid advertiser ID.' });
        return;
      }

      const [rawAdv, ads] = await Promise.all([
        fsGetDoc<Partial<StoredAdvertiser>>(ADVERTISERS_COLLECTION, advertiserId, saToken),
        listAllAdvertisements(saToken),
      ]);
      if (!rawAdv) {
        res.status(404).json({ error: 'Advertiser not found.' });
        return;
      }
      const advertiser = normalizeStoredAdvertiser(advertiserId, rawAdv);
      const campaigns = ads
        .filter((a) => a.advertiserId === advertiserId)
        .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));

      res.json({
        ok: true,
        advertiser: buildAdvertiserSummary(advertiser, ads),
        campaigns,
      });
    } catch (err) {
      sendSafeError(res, err, 'Unable to load advertiser details.');
    }
  });

  app.post('/api/admin/advertisers', async (req: Request, res: Response) => {
    try {
      const { caller, saToken } = await requireExpressAdminCaller(req);
      const body = (req.body || {}) as Record<string, unknown>;

      const companyName = sanitizeAdText(body.companyName, 160);
      if (!companyName) {
        res.status(400).json({ error: 'Business / Company Name is required.' });
        return;
      }

      const email = sanitizeAdText(body.email, 200);
      if (email && !isValidEmailAddress(email)) {
        res.status(400).json({ error: 'Please enter a valid advertiser email address.' });
        return;
      }
      const fbCheck = validateOptionalSocialUrl(body.facebookUrl, 'Facebook / Messenger link');
      if (!fbCheck.ok) {
        res.status(400).json({ error: fbCheck.error });
        return;
      }
      const tgCheck = validateOptionalSocialUrl(body.telegram, 'Telegram link or username');
      if (!tgCheck.ok) {
        res.status(400).json({ error: tgCheck.error });
        return;
      }
      const vbCheck = validateOptionalSocialUrl(body.viber, 'Viber number or link');
      if (!vbCheck.ok) {
        res.status(400).json({ error: vbCheck.error });
        return;
      }

      const nowIso = new Date().toISOString();
      const advertiserId = `adv_${Date.now().toString(36)}_${randomHex(4)}`;
      const record: StoredAdvertiser = {
        id: advertiserId,
        companyName,
        contactPerson: sanitizeAdText(body.contactPerson, 120),
        phone: sanitizeAdText(body.phone, 60),
        email,
        facebookUrl: fbCheck.value,
        telegram: tgCheck.value,
        viber: vbCheck.value,
        internalNotes: sanitizeAdText(body.internalNotes, 2000, true),
        createdAt: nowIso,
        updatedAt: nowIso,
        createdByUid: caller.uid,
        createdByEmail: caller.email,
      };

      await fsCommit(
        [
          {
            collection: ADVERTISERS_COLLECTION,
            docId: advertiserId,
            fields: { ...record },
            mustExist: false,
          },
        ],
        saToken
      );

      res.status(201).json({ ok: true, advertiser: buildAdvertiserSummary(record, []) });
    } catch (err) {
      sendSafeError(res, err, 'Unable to create advertiser.');
    }
  });

  app.patch('/api/admin/advertisers/:advertiserId', async (req: Request, res: Response) => {
    try {
      const { saToken } = await requireExpressAdminCaller(req);
      const advertiserId = req.params.advertiserId || '';
      if (!isValidFirestoreId(advertiserId)) {
        res.status(400).json({ error: 'Invalid advertiser ID.' });
        return;
      }

      const rawExisting = await fsGetDoc<Partial<StoredAdvertiser>>(
        ADVERTISERS_COLLECTION,
        advertiserId,
        saToken
      );
      if (!rawExisting) {
        res.status(404).json({ error: 'Advertiser not found.' });
        return;
      }
      const existing = normalizeStoredAdvertiser(advertiserId, rawExisting);
      const body = (req.body || {}) as Record<string, unknown>;

      const companyName =
        body.companyName !== undefined ? sanitizeAdText(body.companyName, 160) : existing.companyName;
      if (!companyName) {
        res.status(400).json({ error: 'Business / Company Name is required.' });
        return;
      }

      const email = body.email !== undefined ? sanitizeAdText(body.email, 200) : existing.email;
      if (email && !isValidEmailAddress(email)) {
        res.status(400).json({ error: 'Please enter a valid advertiser email address.' });
        return;
      }
      const fbCheck =
        body.facebookUrl !== undefined
          ? validateOptionalSocialUrl(body.facebookUrl, 'Facebook / Messenger link')
          : { ok: true as const, value: existing.facebookUrl };
      if (!fbCheck.ok) {
        res.status(400).json({ error: fbCheck.error });
        return;
      }
      const tgCheck =
        body.telegram !== undefined
          ? validateOptionalSocialUrl(body.telegram, 'Telegram link or username')
          : { ok: true as const, value: existing.telegram };
      if (!tgCheck.ok) {
        res.status(400).json({ error: tgCheck.error });
        return;
      }
      const vbCheck =
        body.viber !== undefined
          ? validateOptionalSocialUrl(body.viber, 'Viber number or link')
          : { ok: true as const, value: existing.viber };
      if (!vbCheck.ok) {
        res.status(400).json({ error: vbCheck.error });
        return;
      }

      const nowIso = new Date().toISOString();
      const updated: StoredAdvertiser = {
        ...existing,
        companyName,
        contactPerson:
          body.contactPerson !== undefined
            ? sanitizeAdText(body.contactPerson, 120)
            : existing.contactPerson,
        phone: body.phone !== undefined ? sanitizeAdText(body.phone, 60) : existing.phone,
        email,
        facebookUrl: fbCheck.value,
        telegram: tgCheck.value,
        viber: vbCheck.value,
        internalNotes:
          body.internalNotes !== undefined
            ? sanitizeAdText(body.internalNotes, 2000, true)
            : existing.internalNotes,
        updatedAt: nowIso,
      };

      const writes: CommitWriteInput[] = [
        {
          collection: ADVERTISERS_COLLECTION,
          docId: advertiserId,
          fields: { ...updated },
          mustExist: true,
        },
      ];

      const ads = await listAllAdvertisements(saToken);
      if (updated.companyName !== existing.companyName) {
        for (const ad of ads.filter((a) => a.advertiserId === advertiserId)) {
          writes.push({
            collection: ADVERTISEMENTS_COLLECTION,
            docId: ad.id,
            fields: { advertiserName: updated.companyName, updatedAt: nowIso },
            updateMaskPaths: ['advertiserName', 'updatedAt'],
            mustExist: true,
          });
        }
      }

      await fsCommit(writes, saToken);
      res.json({ ok: true, advertiser: buildAdvertiserSummary(updated, ads) });
    } catch (err) {
      sendSafeError(res, err, 'Unable to update advertiser.');
    }
  });

  app.delete('/api/admin/advertisers/:advertiserId', async (req: Request, res: Response) => {
    try {
      const { saToken } = await requireExpressAdminCaller(req);
      const advertiserId = req.params.advertiserId || '';
      if (!isValidFirestoreId(advertiserId)) {
        res.status(400).json({ error: 'Invalid advertiser ID.' });
        return;
      }

      const [rawExisting, ads] = await Promise.all([
        fsGetDoc<Partial<StoredAdvertiser>>(ADVERTISERS_COLLECTION, advertiserId, saToken),
        listAllAdvertisements(saToken),
      ]);
      if (!rawExisting) {
        res.status(404).json({ error: 'Advertiser not found.' });
        return;
      }

      const linkedCampaigns = ads.filter((a) => a.advertiserId === advertiserId);
      if (linkedCampaigns.length > 0) {
        res.status(409).json({
          error: `Cannot delete advertiser with ${linkedCampaigns.length} linked campaign${linkedCampaigns.length === 1 ? '' : 's'}. Reassign or delete those campaigns first to preserve payment and audit history.`,
        });
        return;
      }

      await fsDeleteDoc(ADVERTISERS_COLLECTION, advertiserId, saToken);
      res.json({ ok: true, deletedId: advertiserId });
    } catch (err) {
      sendSafeError(res, err, 'Unable to delete advertiser.');
    }
  });
}
