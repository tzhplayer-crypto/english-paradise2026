import type { Context, Hono } from 'hono';
import {
  HttpError,
  isValidFirestoreId,
  type VerifiedFirebaseCaller,
  type WorkerEnv,
} from './types.ts';
import {
  hasServiceAccountSecret,
  mintServiceAccountFirestoreToken,
  verifyBearerHeader,
} from './firebaseAuth.ts';
import {
  fsCommit,
  fsDeleteDoc,
  fsGetDoc,
  fsListAllRawDocs,
  fromFirestoreDoc,
  resolveCallerMembership,
} from './firestoreClient.ts';
import type { CommitWriteInput } from '../server/firestoreRest.ts';
import { enforceDeviceSessionForRequest } from './deviceSessionRoutes.ts';
import {
  deleteImageKitFile,
  getImageKitConfig,
  isImageKitConfigured,
  sanitizeImageKitError,
  uploadBufferToImageKit,
} from './imagekit.ts';
import {
  getLowerExt,
  isValidEmailAddress,
  randomHex,
  safeBasename,
  sha256HexBytes,
} from './paymentValidation.ts';
import { hitRateLimit, stateKvGet, stateKvSet } from './stateClient.ts';

export const ADVERTISERS_COLLECTION = 'advertisers';
export const ADVERTISEMENTS_COLLECTION = 'advertisements';
export const ADVERTISEMENT_STATS_COLLECTION = 'advertisementStats';
export const ADVERTISEMENT_IMAGEKIT_FOLDER = '/eclub4u/advertisements';
export const MAX_AD_BANNER_BYTES = 5 * 1024 * 1024; // 5 MB

export const AD_PLACEMENTS = [
  'homepage_hero',
  'homepage_promo_card',
  'learning_dashboard_banner',
  'sidebar_ad',
] as const;
export type AdPlacementValue = (typeof AD_PLACEMENTS)[number];

export const AD_TYPES = [
  'banner',
  'promotional_card',
  'sponsored_notice',
  'event',
] as const;
export type AdTypeValue = (typeof AD_TYPES)[number];

export const AD_STATUSES = [
  'draft',
  'pending_review',
  'approved',
  'scheduled',
  'active',
  'paused',
  'expired',
  'rejected',
  'archived',
] as const;
export type AdStatusValue = (typeof AD_STATUSES)[number];

export const AD_PAYMENT_STATUSES = [
  'unpaid',
  'partially_paid',
  'paid',
  'refunded',
] as const;
export type AdPaymentStatusValue = (typeof AD_PAYMENT_STATUSES)[number];

export const AD_PAYMENT_METHODS = [
  'kpay',
  'wavepay',
  'cbpay',
  'ayapay',
  'bank_transfer',
  'cash',
  'other',
] as const;
export type AdPaymentMethodValue = (typeof AD_PAYMENT_METHODS)[number];

export const AD_TRANSITION_ACTIONS = [
  'submit_review',
  'approve',
  'reject',
  'schedule',
  'publish',
  'pause',
  'archive',
  'restore',
  'expire',
] as const;
export type AdTransitionAction = (typeof AD_TRANSITION_ACTIONS)[number];

const ALLOWED_BANNER_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp']);
const ALLOWED_BANNER_MIMES = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp']);
const AD_PLACEMENT_SET = new Set<string>(AD_PLACEMENTS);
const AD_TYPE_SET = new Set<string>(AD_TYPES);
const AD_STATUS_SET = new Set<string>(AD_STATUSES);
const AD_PAYMENT_STATUS_SET = new Set<string>(AD_PAYMENT_STATUSES);
const AD_PAYMENT_METHOD_SET = new Set<string>(AD_PAYMENT_METHODS);

export interface StoredAdvertiser {
  id: string;
  companyName: string;
  contactPerson: string;
  phone: string;
  email: string;
  facebookUrl: string;
  telegram: string;
  viber: string;
  internalNotes: string;
  createdAt: string;
  updatedAt: string;
  createdByUid: string;
  createdByEmail: string;
}

export interface StoredAdvertisement {
  id: string;
  advertiserId: string;
  advertiserName: string;
  title: string;
  description: string;
  adType: AdTypeValue;
  desktopBannerUrl: string;
  desktopBannerFileId: string;
  desktopBannerFilePath: string;
  desktopBannerWidth: number;
  desktopBannerHeight: number;
  mobileBannerUrl: string;
  mobileBannerFileId: string;
  mobileBannerFilePath: string;
  mobileBannerWidth: number;
  mobileBannerHeight: number;
  destinationUrl: string;
  placements: AdPlacementValue[];
  startAt: string;
  endAt: string;
  startAtMs: number;
  endAtMs: number;
  priority: number;
  displayOrder: number;
  status: AdStatusValue;
  approved: boolean;
  approvedAt: string;
  approvedByUid: string;
  approvedByEmail: string;
  rejectionReason: string;
  previousStatus: AdStatusValue | '';
  agreedPriceMmk: number;
  amountPaidMmk: number;
  paymentMethod: AdPaymentMethodValue | '';
  paymentDate: string;
  paymentReference: string;
  paymentStatus: AdPaymentStatusValue;
  paymentVerified: boolean;
  paymentVerifiedAt: string;
  paymentVerifiedByUid: string;
  paymentVerifiedByEmail: string;
  internalNotes: string;
  impressionsCount: number;
  clicksCount: number;
  createdAt: string;
  updatedAt: string;
  createdByUid: string;
  createdByEmail: string;
}

export interface StoredAdvertisementStat {
  id: string;
  adId: string;
  dateKey: string;
  placement: AdPlacementValue;
  impressions: number;
  clicks: number;
  updatedAt: string;
}

export interface PublicAdvertisementDTO {
  id: string;
  title: string;
  description: string;
  shortDescription: string;
  adType: AdTypeValue;
  sponsorName: string;
  desktopBannerUrl: string;
  mobileBannerUrl: string;
  desktopBannerWidth: number;
  desktopBannerHeight: number;
  mobileBannerWidth: number;
  mobileBannerHeight: number;
  destinationUrl: string;
  placements: AdPlacementValue[];
  priority: number;
  displayOrder: number;
  startAt: string;
  endAt: string;
}

type AdsHonoEnv = {
  Bindings: WorkerEnv;
  Variables: { verifiedCaller: VerifiedFirebaseCaller };
};
type AdsContext = Context<AdsHonoEnv>;

const YANGON_OFFSET_MS = 6.5 * 60 * 60 * 1000;

export function formatYangonDateKey(timestampMs: number): string {
  const shifted = new Date(timestampMs + YANGON_OFFSET_MS);
  const year = shifted.getUTCFullYear();
  const month = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const day = String(shifted.getUTCDate()).padStart(2, '0');
  return `${year}${month}${day}`;
}

export function sanitizeAdText(raw: unknown, maxLen: number, preserveNewlines = false): string {
  if (typeof raw !== 'string') return '';
  // Strip C0 control chars except optionally newline/tab
  const stripped = preserveNewlines
    ? raw.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').replace(/\r\n?/g, '\n')
    : raw.replace(/[\u0000-\u001F\u007F]/g, ' ');
  const normalized = preserveNewlines
    ? stripped.replace(/[ \t]+/g, ' ').replace(/\n{4,}/g, '\n\n\n').trim()
    : stripped.replace(/\s+/g, ' ').trim();
  return normalized.slice(0, maxLen);
}

export function sanitizeNonNegativeInt(raw: unknown, max: number): number {
  const num = Number(raw);
  if (!Number.isFinite(num) || num < 0) return 0;
  return Math.min(max, Math.round(num));
}

export function sanitizePriority(raw: unknown): number {
  const num = Number(raw);
  if (!Number.isFinite(num)) return 50;
  return Math.max(1, Math.min(100, Math.round(num)));
}

export function sanitizeDisplayOrder(raw: unknown): number {
  const num = Number(raw);
  if (!Number.isFinite(num)) return 0;
  return Math.max(0, Math.min(10000, Math.round(num)));
}

export function calculateCtr(impressions: number, clicks: number): number {
  if (!Number.isFinite(impressions) || impressions <= 0) return 0;
  if (!Number.isFinite(clicks) || clicks <= 0) return 0;
  return Math.round((clicks / impressions) * 10000) / 100;
}

export function validateAdDestinationUrl(raw: unknown): { ok: true; url: string } | { ok: false; error: string } {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (!trimmed) return { ok: true, url: '' };
  if (trimmed.length > 1000) {
    return { ok: false, error: 'Destination URL must be 1000 characters or fewer.' };
  }
  if (/[\u0000-\u001F\u007F]/.test(trimmed)) {
    return { ok: false, error: 'Destination URL contains invalid characters.' };
  }
  if (trimmed.startsWith('/')) {
    if (trimmed.startsWith('//') || trimmed.includes('\\')) {
      return { ok: false, error: 'Relative destination URLs must start with a single "/".' };
    }
    return { ok: true, url: trimmed };
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return { ok: false, error: 'Destination URL must use https://, http://, or a relative "/" path.' };
    }
    return { ok: true, url: parsed.toString() };
  } catch {
    return { ok: false, error: 'Please enter a valid http(s) URL or a relative path starting with "/".' };
  }
}

export function validateOptionalSocialUrl(raw: unknown, label: string): { ok: true; value: string } | { ok: false; error: string } {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (!trimmed) return { ok: true, value: '' };
  if (trimmed.length > 300) {
    return { ok: false, error: `${label} must be 300 characters or fewer.` };
  }
  if (/^(javascript|data|vbscript|file):/i.test(trimmed)) {
    return { ok: false, error: `${label} contains an unsupported URL scheme.` };
  }
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        return { ok: false, error: `${label} must use http:// or https://.` };
      }
      return { ok: true, value: parsed.toString() };
    } catch {
      return { ok: false, error: `${label} is not a valid URL.` };
    }
  }
  return { ok: true, value: sanitizeAdText(trimmed, 300) };
}

export function validateAdBannerUrl(
  raw: unknown,
  env: Pick<WorkerEnv, 'IMAGEKIT_URL_ENDPOINT' | 'IMAGEKIT_PUBLIC_KEY' | 'IMAGEKIT_PRIVATE_KEY'>,
  options: { required?: boolean; label?: string } = {}
): { ok: true; url: string } | { ok: false; error: string } {
  const label = options.label || 'Banner image URL';
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (!trimmed) {
    if (options.required) {
      return { ok: false, error: `${label} is required. Upload a banner image using ImageKit.` };
    }
    return { ok: true, url: '' };
  }
  if (trimmed.length > 1000 || /[\u0000-\u001F\u007F]/.test(trimmed)) {
    return { ok: false, error: `${label} is invalid.` };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: `${label} must be a valid https:// ImageKit URL.` };
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { ok: false, error: `${label} must use https://.` };
  }
  const endpointRaw = (env.IMAGEKIT_URL_ENDPOINT || '').trim().replace(/\/+$/, '');
  if (endpointRaw) {
    try {
      const endpointParsed = new URL(endpointRaw);
      const endpointPrefix = endpointParsed.pathname.replace(/\/+$/, '');
      if (parsed.origin.toLowerCase() !== endpointParsed.origin.toLowerCase()) {
        return { ok: false, error: `${label} must be hosted on the configured ImageKit endpoint.` };
      }
      if (endpointPrefix && !parsed.pathname.startsWith(`${endpointPrefix}/`)) {
        return { ok: false, error: `${label} does not belong to the configured ImageKit path.` };
      }
    } catch {
      // ignore malformed env endpoint here; upload route enforces valid config
    }
  }
  return { ok: true, url: parsed.toString() };
}

export function extractImageDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (!bytes || bytes.length < 16) return null;

  // PNG: 8-byte signature + IHDR length + 'IHDR' + 4-byte width + 4-byte height
  if (
    bytes.length >= 24 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const width = view.getUint32(16, false);
    const height = view.getUint32(20, false);
    return width > 0 && height > 0 ? { width, height } : null;
  }

  // WebP: RIFF....WEBP
  if (
    bytes.length >= 30 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const chunk = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
    if (chunk === 'VP8X' && bytes.length >= 30) {
      const width = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16));
      const height = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16));
      return width > 0 && height > 0 ? { width, height } : null;
    }
    if (chunk === 'VP8L' && bytes.length >= 25) {
      const b0 = bytes[21];
      const b1 = bytes[22];
      const b2 = bytes[23];
      const b3 = bytes[24];
      const width = 1 + (((b1 & 0x3f) << 8) | b0);
      const height = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6));
      return width > 0 && height > 0 ? { width, height } : null;
    }
    if (chunk === 'VP8 ' && bytes.length >= 30) {
      const width = view.getUint16(26, true) & 0x3fff;
      const height = view.getUint16(28, true) & 0x3fff;
      return width > 0 && height > 0 ? { width, height } : null;
    }
  }

  // JPEG: scan SOF markers
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < bytes.length) {
      if (bytes[offset] !== 0xff) break;
      const marker = bytes[offset + 1];
      if (marker === 0xd8 || marker === 0xd9) {
        offset += 2;
        continue;
      }
      const segmentLength = (bytes[offset + 2] << 8) | bytes[offset + 3];
      if (segmentLength < 2) break;
      const isSof =
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf);
      if (isSof) {
        const height = (bytes[offset + 5] << 8) | bytes[offset + 6];
        const width = (bytes[offset + 7] << 8) | bytes[offset + 8];
        return width > 0 && height > 0 ? { width, height } : null;
      }
      offset += 2 + segmentLength;
    }
  }

  return null;
}

export function validateAdImageBytes(
  bytes: Uint8Array,
  originalName: string,
  mimeType: string
):
  | { valid: true; ext: string; normalizedMime: string; width: number; height: number }
  | { valid: false; error: string } {
  if (!bytes || bytes.byteLength === 0) {
    return { valid: false, error: 'Banner image file is empty.' };
  }
  if (bytes.byteLength > MAX_AD_BANNER_BYTES) {
    return { valid: false, error: 'Banner image exceeds the 5 MB maximum file size limit.' };
  }
  const ext = getLowerExt(originalName || '');
  const mime = (mimeType || '').toLowerCase();
  if (!ALLOWED_BANNER_EXTENSIONS.has(ext) && !ALLOWED_BANNER_MIMES.has(mime)) {
    return { valid: false, error: 'Unsupported banner image format. Allowed formats: JPG, JPEG, PNG, and WebP.' };
  }
  const isJpeg = bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  const isPng =
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a;
  const isWebp =
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50;

  if (!isJpeg && !isPng && !isWebp) {
    return { valid: false, error: 'Uploaded file does not match a valid JPG, PNG, or WebP image.' };
  }

  const dims = extractImageDimensions(bytes);
  if (!dims || dims.width < 120 || dims.height < 60) {
    return { valid: false, error: 'Banner image dimensions must be at least 120x60 pixels.' };
  }
  if (dims.width > 5000 || dims.height > 5000) {
    return { valid: false, error: 'Banner image dimensions must not exceed 5000x5000 pixels.' };
  }

  return {
    valid: true,
    ext: isPng ? '.png' : isWebp ? '.webp' : '.jpg',
    normalizedMime: isPng ? 'image/png' : isWebp ? 'image/webp' : 'image/jpeg',
    width: dims.width,
    height: dims.height,
  };
}

export function normalizeAdPlacements(raw: unknown): AdPlacementValue[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<AdPlacementValue>();
  for (const item of raw) {
    if (typeof item === 'string' && AD_PLACEMENT_SET.has(item)) {
      seen.add(item as AdPlacementValue);
    }
  }
  return Array.from(seen);
}

export function parseIsoDateToMs(raw: unknown): number | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const ms = Date.parse(raw.trim());
  return Number.isFinite(ms) ? ms : null;
}

export function isAdPaidAndVerified(ad: Pick<StoredAdvertisement, 'paymentStatus' | 'paymentVerified' | 'agreedPriceMmk' | 'amountPaidMmk'>): boolean {
  return (
    ad.paymentStatus === 'paid' &&
    ad.paymentVerified === true &&
    Number(ad.amountPaidMmk || 0) >= Number(ad.agreedPriceMmk || 0)
  );
}

/**
 * Authoritative public-delivery eligibility gate.
 * Expired, paused, draft, pending_review, rejected, archived, unapproved,
 * or unpaid/partially_paid/refunded/unverified campaigns can NEVER pass.
 */
export function isAdPubliclyEligible(
  ad: Partial<StoredAdvertisement>,
  nowMs: number,
  placement?: AdPlacementValue
): boolean {
  if (!ad || !ad.id) return false;
  if (ad.status !== 'active') return false;
  if (ad.approved !== true) return false;
  if (ad.paymentStatus !== 'paid' || ad.paymentVerified !== true) return false;
  if (Number(ad.amountPaidMmk || 0) < Number(ad.agreedPriceMmk || 0)) return false;
  if (!ad.desktopBannerUrl || typeof ad.desktopBannerUrl !== 'string') return false;
  const startAtMs = typeof ad.startAtMs === 'number' ? ad.startAtMs : parseIsoDateToMs(ad.startAt);
  const endAtMs = typeof ad.endAtMs === 'number' ? ad.endAtMs : parseIsoDateToMs(ad.endAt);
  if (startAtMs === null || endAtMs === null || endAtMs <= startAtMs) return false;
  if (nowMs < startAtMs || nowMs >= endAtMs) return false;
  if (placement) {
    if (!Array.isArray(ad.placements) || !ad.placements.includes(placement)) return false;
  }
  return true;
}

export function toPublicAdvertisement(ad: StoredAdvertisement): PublicAdvertisementDTO {
  return {
    id: ad.id,
    title: ad.title,
    description: ad.description,
    shortDescription: ad.description,
    adType: ad.adType,
    sponsorName: ad.advertiserName,
    desktopBannerUrl: ad.desktopBannerUrl,
    mobileBannerUrl: ad.mobileBannerUrl || '',
    desktopBannerWidth: ad.desktopBannerWidth || 0,
    desktopBannerHeight: ad.desktopBannerHeight || 0,
    mobileBannerWidth: ad.mobileBannerWidth || 0,
    mobileBannerHeight: ad.mobileBannerHeight || 0,
    destinationUrl: ad.destinationUrl || '',
    placements: ad.placements,
    priority: ad.priority,
    displayOrder: ad.displayOrder,
    startAt: ad.startAt,
    endAt: ad.endAt,
  };
}

export function sortPublicAds<T extends Pick<StoredAdvertisement, 'priority' | 'displayOrder' | 'updatedAt'>>(
  ads: T[]
): T[] {
  return [...ads].sort((a, b) => {
    if ((b.priority || 0) !== (a.priority || 0)) return (b.priority || 0) - (a.priority || 0);
    if ((a.displayOrder || 0) !== (b.displayOrder || 0)) return (a.displayOrder || 0) - (b.displayOrder || 0);
    return String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));
  });
}

export function hasMaterialAdChanges(
  existing: StoredAdvertisement,
  candidate: {
    title: string;
    description: string;
    adType: AdTypeValue;
    desktopBannerUrl: string;
    mobileBannerUrl: string;
    destinationUrl: string;
    placements: AdPlacementValue[];
    startAtMs: number;
    endAtMs: number;
  }
): boolean {
  if (existing.title !== candidate.title) return true;
  if (existing.description !== candidate.description) return true;
  if (existing.adType !== candidate.adType) return true;
  if (existing.desktopBannerUrl !== candidate.desktopBannerUrl) return true;
  if ((existing.mobileBannerUrl || '') !== (candidate.mobileBannerUrl || '')) return true;
  if ((existing.destinationUrl || '') !== (candidate.destinationUrl || '')) return true;
  if (existing.startAtMs !== candidate.startAtMs || existing.endAtMs !== candidate.endAtMs) return true;
  const a = [...(existing.placements || [])].sort().join(',');
  const b = [...(candidate.placements || [])].sort().join(',');
  if (a !== b) return true;
  return false;
}

export function detectPlacementScheduleOverlaps(
  target: { id?: string; placements: AdPlacementValue[]; startAtMs: number; endAtMs: number },
  allAds: StoredAdvertisement[]
): Array<{ adId: string; title: string; placements: AdPlacementValue[]; startAt: string; endAt: string }> {
  const conflicts: Array<{
    adId: string;
    title: string;
    placements: AdPlacementValue[];
    startAt: string;
    endAt: string;
  }> = [];
  if (!target.placements.length || target.endAtMs <= target.startAtMs) return conflicts;

  for (const other of allAds) {
    if (target.id && other.id === target.id) continue;
    if (!['approved', 'scheduled', 'active'].includes(other.status)) continue;
    if (other.endAtMs <= other.startAtMs) continue;
    const overlappingWindow = target.startAtMs < other.endAtMs && other.startAtMs < target.endAtMs;
    if (!overlappingWindow) continue;
    const sharedPlacements = target.placements.filter((p) => (other.placements || []).includes(p));
    if (sharedPlacements.length > 0) {
      conflicts.push({
        adId: other.id,
        title: other.title,
        placements: sharedPlacements,
        startAt: other.startAt,
        endAt: other.endAt,
      });
    }
  }
  return conflicts;
}

export function evaluateAdTransition(
  existing: StoredAdvertisement,
  action: AdTransitionAction,
  nowMs: number,
  options: { rejectionReason?: string } = {}
): { ok: true; next: Partial<StoredAdvertisement> } | { ok: false; status: number; error: string } {
  const nowIso = new Date(nowMs).toISOString();

  switch (action) {
    case 'submit_review': {
      if (existing.status === 'archived') {
        return { ok: false, status: 400, error: 'Restore this archived campaign before submitting it for review.' };
      }
      if (!existing.desktopBannerUrl) {
        return { ok: false, error: 'Upload a desktop banner image before submitting for review.', status: 400 };
      }
      if (!existing.placements.length) {
        return { ok: false, error: 'Select at least one placement before submitting for review.', status: 400 };
      }
      return {
        ok: true,
        next: {
          status: 'pending_review',
          approved: false,
          approvedAt: '',
          approvedByUid: '',
          approvedByEmail: '',
          rejectionReason: '',
        },
      };
    }

    case 'approve': {
      if (existing.status === 'archived') {
        return { ok: false, status: 400, error: 'Restore this archived campaign before approving it.' };
      }
      if (!existing.desktopBannerUrl || !existing.placements.length) {
        return { ok: false, status: 400, error: 'Desktop banner image and at least one placement are required to approve.' };
      }
      if (existing.endAtMs <= existing.startAtMs) {
        return { ok: false, status: 400, error: 'End date must be after the start date before approving.' };
      }
      if (existing.endAtMs <= nowMs) {
        return { ok: false, status: 400, error: 'Cannot approve a campaign whose end date has already passed.' };
      }
      const nextStatus: AdStatusValue = isAdPaidAndVerified(existing)
        ? existing.startAtMs > nowMs
          ? 'scheduled'
          : 'active'
        : 'approved';
      return {
        ok: true,
        next: {
          status: nextStatus,
          approved: true,
          approvedAt: nowIso,
          rejectionReason: '',
        },
      };
    }

    case 'reject': {
      if (existing.status === 'archived') {
        return { ok: false, status: 400, error: 'Cannot reject an archived campaign.' };
      }
      return {
        ok: true,
        next: {
          status: 'rejected',
          approved: false,
          approvedAt: '',
          approvedByUid: '',
          approvedByEmail: '',
          rejectionReason: sanitizeAdText(options.rejectionReason, 500),
        },
      };
    }

    case 'schedule': {
      if (existing.status === 'archived') {
        return { ok: false, status: 400, error: 'Restore this archived campaign before scheduling it.' };
      }
      if (!existing.approved) {
        return { ok: false, status: 400, error: 'Campaign must be explicitly approved by an admin before scheduling.' };
      }
      if (!isAdPaidAndVerified(existing)) {
        return { ok: false, status: 400, error: 'Full payment must be recorded and verified by an admin before scheduling.' };
      }
      if (existing.endAtMs <= nowMs) {
        return { ok: false, status: 400, error: 'Cannot schedule a campaign whose end date has already passed.' };
      }
      if (existing.startAtMs <= nowMs) {
        return { ok: true, next: { status: 'active' } };
      }
      return { ok: true, next: { status: 'scheduled' } };
    }

    case 'publish': {
      if (existing.status === 'archived') {
        return { ok: false, status: 400, error: 'Restore this archived campaign before publishing it.' };
      }
      if (!existing.approved) {
        return { ok: false, status: 400, error: 'Campaign must be approved by an admin before publishing.' };
      }
      if (!isAdPaidAndVerified(existing)) {
        return {
          ok: false,
          status: 400,
          error: 'Only paid and admin-verified campaigns can be published. Record and verify payment first.',
        };
      }
      if (!existing.desktopBannerUrl || !existing.placements.length) {
        return { ok: false, status: 400, error: 'Desktop banner image and at least one placement are required.' };
      }
      if (existing.endAtMs <= existing.startAtMs) {
        return { ok: false, status: 400, error: 'Campaign end date must be after start date.' };
      }
      if (existing.endAtMs <= nowMs) {
        return { ok: false, status: 400, error: 'Campaign end date has already passed. Extend the schedule to publish.' };
      }
      return {
        ok: true,
        next: {
          status: existing.startAtMs > nowMs ? 'scheduled' : 'active',
        },
      };
    }

    case 'pause': {
      if (existing.status !== 'active' && existing.status !== 'scheduled') {
        return { ok: false, status: 400, error: 'Only active or scheduled campaigns can be paused.' };
      }
      return { ok: true, next: { status: 'paused' } };
    }

    case 'archive': {
      if (existing.status === 'archived') {
        return { ok: false, status: 400, error: 'Campaign is already archived.' };
      }
      return {
        ok: true,
        next: {
          previousStatus: existing.status,
          status: 'archived',
        },
      };
    }

    case 'restore': {
      if (existing.status !== 'archived') {
        return { ok: false, status: 400, error: 'Only archived campaigns can be restored.' };
      }
      const restoredStatus: AdStatusValue =
        existing.endAtMs <= nowMs
          ? 'expired'
          : existing.previousStatus && existing.previousStatus !== 'archived' && existing.previousStatus !== 'active'
            ? existing.previousStatus
            : 'paused';
      return {
        ok: true,
        next: {
          status: restoredStatus,
          previousStatus: '',
        },
      };
    }

    case 'expire': {
      return { ok: true, next: { status: 'expired' } };
    }
  }
}

export function normalizeStoredAdvertiser(id: string, raw: Partial<StoredAdvertiser>): StoredAdvertiser {
  return {
    id,
    companyName: sanitizeAdText(raw.companyName, 160),
    contactPerson: sanitizeAdText(raw.contactPerson, 120),
    phone: sanitizeAdText(raw.phone, 60),
    email: sanitizeAdText(raw.email, 200),
    facebookUrl: sanitizeAdText(raw.facebookUrl, 300),
    telegram: sanitizeAdText(raw.telegram, 160),
    viber: sanitizeAdText(raw.viber, 160),
    internalNotes: sanitizeAdText(raw.internalNotes, 2000, true),
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : '',
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
    createdByUid: typeof raw.createdByUid === 'string' ? raw.createdByUid : '',
    createdByEmail: typeof raw.createdByEmail === 'string' ? raw.createdByEmail : '',
  };
}

export function normalizeStoredAdvertisement(id: string, raw: Partial<StoredAdvertisement>): StoredAdvertisement {
  const startAt = typeof raw.startAt === 'string' ? raw.startAt : '';
  const endAt = typeof raw.endAt === 'string' ? raw.endAt : '';
  const startAtMs = typeof raw.startAtMs === 'number' && Number.isFinite(raw.startAtMs)
    ? raw.startAtMs
    : (parseIsoDateToMs(startAt) ?? 0);
  const endAtMs = typeof raw.endAtMs === 'number' && Number.isFinite(raw.endAtMs)
    ? raw.endAtMs
    : (parseIsoDateToMs(endAt) ?? 0);

  return {
    id,
    advertiserId: typeof raw.advertiserId === 'string' ? raw.advertiserId : '',
    advertiserName: sanitizeAdText(raw.advertiserName, 160),
    title: sanitizeAdText(raw.title, 160),
    description: sanitizeAdText(raw.description, 500, true),
    adType: AD_TYPE_SET.has(String(raw.adType || '')) ? (raw.adType as AdTypeValue) : 'banner',
    desktopBannerUrl: typeof raw.desktopBannerUrl === 'string' ? raw.desktopBannerUrl : '',
    desktopBannerFileId: typeof raw.desktopBannerFileId === 'string' ? raw.desktopBannerFileId : '',
    desktopBannerFilePath: typeof raw.desktopBannerFilePath === 'string' ? raw.desktopBannerFilePath : '',
    desktopBannerWidth: sanitizeNonNegativeInt(raw.desktopBannerWidth, 5000),
    desktopBannerHeight: sanitizeNonNegativeInt(raw.desktopBannerHeight, 5000),
    mobileBannerUrl: typeof raw.mobileBannerUrl === 'string' ? raw.mobileBannerUrl : '',
    mobileBannerFileId: typeof raw.mobileBannerFileId === 'string' ? raw.mobileBannerFileId : '',
    mobileBannerFilePath: typeof raw.mobileBannerFilePath === 'string' ? raw.mobileBannerFilePath : '',
    mobileBannerWidth: sanitizeNonNegativeInt(raw.mobileBannerWidth, 5000),
    mobileBannerHeight: sanitizeNonNegativeInt(raw.mobileBannerHeight, 5000),
    destinationUrl: typeof raw.destinationUrl === 'string' ? raw.destinationUrl : '',
    placements: normalizeAdPlacements(raw.placements),
    startAt,
    endAt,
    startAtMs,
    endAtMs,
    priority: sanitizePriority(raw.priority),
    displayOrder: sanitizeDisplayOrder(raw.displayOrder),
    status: AD_STATUS_SET.has(String(raw.status || '')) ? (raw.status as AdStatusValue) : 'draft',
    approved: raw.approved === true,
    approvedAt: typeof raw.approvedAt === 'string' ? raw.approvedAt : '',
    approvedByUid: typeof raw.approvedByUid === 'string' ? raw.approvedByUid : '',
    approvedByEmail: typeof raw.approvedByEmail === 'string' ? raw.approvedByEmail : '',
    rejectionReason: sanitizeAdText(raw.rejectionReason, 500),
    previousStatus: AD_STATUS_SET.has(String(raw.previousStatus || ''))
      ? (raw.previousStatus as AdStatusValue)
      : '',
    agreedPriceMmk: sanitizeNonNegativeInt(raw.agreedPriceMmk, 1_000_000_000),
    amountPaidMmk: sanitizeNonNegativeInt(raw.amountPaidMmk, 1_000_000_000),
    paymentMethod: AD_PAYMENT_METHOD_SET.has(String(raw.paymentMethod || ''))
      ? (raw.paymentMethod as AdPaymentMethodValue)
      : '',
    paymentDate: typeof raw.paymentDate === 'string' ? raw.paymentDate : '',
    paymentReference: sanitizeAdText(raw.paymentReference, 160),
    paymentStatus: AD_PAYMENT_STATUS_SET.has(String(raw.paymentStatus || ''))
      ? (raw.paymentStatus as AdPaymentStatusValue)
      : 'unpaid',
    paymentVerified: raw.paymentVerified === true,
    paymentVerifiedAt: typeof raw.paymentVerifiedAt === 'string' ? raw.paymentVerifiedAt : '',
    paymentVerifiedByUid: typeof raw.paymentVerifiedByUid === 'string' ? raw.paymentVerifiedByUid : '',
    paymentVerifiedByEmail: typeof raw.paymentVerifiedByEmail === 'string' ? raw.paymentVerifiedByEmail : '',
    internalNotes: sanitizeAdText(raw.internalNotes, 2000, true),
    impressionsCount: sanitizeNonNegativeInt(raw.impressionsCount, 1_000_000_000),
    clicksCount: sanitizeNonNegativeInt(raw.clicksCount, 1_000_000_000),
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : '',
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
    createdByUid: typeof raw.createdByUid === 'string' ? raw.createdByUid : '',
    createdByEmail: typeof raw.createdByEmail === 'string' ? raw.createdByEmail : '',
  };
}

function getClientIp(c: AdsContext): string {
  return (
    c.req.header('cf-connecting-ip') ||
    c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ||
    'unknown'
  );
}

function safeError(c: AdsContext, err: unknown, fallback: string) {
  const status = err instanceof HttpError ? err.status : 500;
  const message = err instanceof HttpError ? err.message : fallback;
  const code = err instanceof HttpError ? err.code : undefined;
  return c.json(
    { error: message, ...(code ? { code } : {}) },
    status as 400 | 401 | 403 | 404 | 409 | 429 | 500 | 503
  );
}

async function requireAdminCaller(c: AdsContext): Promise<{ caller: VerifiedFirebaseCaller; saToken: string }> {
  const caller = await verifyBearerHeader(c.req.header('Authorization'), c.env);
  const check = await enforceDeviceSessionForRequest(
    c.env,
    caller.uid,
    c.req.header('X-Device-Session-Id'),
    caller.deviceSessionId,
    { failClosed: true }
  );
  if (!check.ok) {
    throw new HttpError(check.status, check.error, check.code);
  }
  const membership = await resolveCallerMembership(c.env, caller);
  if (!membership.isAdmin) {
    throw new HttpError(403, 'Administrator access is required for Advertisement Management.');
  }
  if (!hasServiceAccountSecret(c.env)) {
    throw new HttpError(
      503,
      'FIREBASE_SERVICE_ACCOUNT_JSON is not configured on the API Worker. Advertisement records require server-managed persistence.'
    );
  }
  const saToken = await mintServiceAccountFirestoreToken(c.env);
  if (!saToken) {
    throw new HttpError(
      503,
      'Unable to mint a Firestore service-account token. Verify FIREBASE_SERVICE_ACCOUNT_JSON configuration.'
    );
  }
  return { caller, saToken };
}

async function listAllAdvertisements(env: WorkerEnv, saToken: string): Promise<StoredAdvertisement[]> {
  const items = await fsListAllRawDocs(env, ADVERTISEMENTS_COLLECTION, saToken, 200, 10);
  return items.map((item) => {
    const parsed = fromFirestoreDoc<Partial<StoredAdvertisement>>({
      name: `projects/_/databases/_/documents/${ADVERTISEMENTS_COLLECTION}/${item.id}`,
      fields: item.fields,
    });
    return normalizeStoredAdvertisement(item.id, parsed);
  });
}

async function listAllAdvertisers(env: WorkerEnv, saToken: string): Promise<StoredAdvertiser[]> {
  const items = await fsListAllRawDocs(env, ADVERTISERS_COLLECTION, saToken, 200, 10);
  return items.map((item) => {
    const parsed = fromFirestoreDoc<Partial<StoredAdvertiser>>({
      name: `projects/_/databases/_/documents/${ADVERTISERS_COLLECTION}/${item.id}`,
      fields: item.fields,
    });
    return normalizeStoredAdvertiser(item.id, parsed);
  });
}

async function listAllStats(env: WorkerEnv, saToken: string): Promise<StoredAdvertisementStat[]> {
  const items = await fsListAllRawDocs(env, ADVERTISEMENT_STATS_COLLECTION, saToken, 200, 20);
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

export function buildAdvertiserSummary(advertiser: StoredAdvertiser, ads: StoredAdvertisement[]) {
  const campaigns = ads.filter((a) => a.advertiserId === advertiser.id);
  const totalAgreedMmk = campaigns.reduce((sum, a) => sum + (a.agreedPriceMmk || 0), 0);
  const totalPaidMmk = campaigns.reduce((sum, a) => sum + (a.amountPaidMmk || 0), 0);
  const outstandingMmk = Math.max(0, totalAgreedMmk - totalPaidMmk);
  const activeCount = campaigns.filter((a) => a.status === 'active').length;
  return {
    ...advertiser,
    campaignCount: campaigns.length,
    activeCount,
    totalAgreedMmk,
    totalPaidMmk,
    outstandingMmk,
  };
}

/**
 * Pure, idempotent campaign scheduling reconciliation rule.
 * Returns the next status when a transition is due, or `null` if no change is needed.
 *
 * Invariants:
 * - `paused`, `draft`, `pending_review`, `rejected`, `archived`, and `expired` NEVER auto-start or auto-resume.
 * - Unapproved or unpaid/unverified `active`/`scheduled` campaigns are automatically paused.
 * - Approved + verified-paid campaigns automatically become `scheduled` before `startAtMs`,
 *   `active` inside `[startAtMs, endAtMs)`, and `expired` at/after `endAtMs`.
 * - Calling again immediately after applying the returned status always returns `null` (idempotent).
 */
export function computeScheduleReconciliation(
  ad: StoredAdvertisement,
  nowMs: number
): AdStatusValue | null {
  switch (ad.status) {
    case 'paused':
    case 'draft':
    case 'pending_review':
    case 'rejected':
    case 'archived':
    case 'expired':
      return null;

    case 'active': {
      if (!ad.approved || !isAdPaidAndVerified(ad)) {
        return 'paused';
      }
      if (ad.endAtMs > 0 && ad.endAtMs <= nowMs) {
        return 'expired';
      }
      if (ad.startAtMs > nowMs) {
        return 'scheduled';
      }
      return null;
    }

    case 'scheduled': {
      if (!ad.approved || !isAdPaidAndVerified(ad)) {
        return 'paused';
      }
      if (ad.endAtMs > 0 && ad.endAtMs <= nowMs) {
        return 'expired';
      }
      if (
        ad.startAtMs > 0 &&
        ad.startAtMs <= nowMs &&
        ad.endAtMs > nowMs &&
        Boolean(ad.desktopBannerUrl) &&
        ad.placements.length > 0
      ) {
        return 'active';
      }
      return null;
    }

    case 'approved': {
      if (!ad.approved) {
        return null;
      }
      if (ad.endAtMs > 0 && ad.endAtMs <= nowMs) {
        return 'expired';
      }
      if (
        isAdPaidAndVerified(ad) &&
        Boolean(ad.desktopBannerUrl) &&
        ad.placements.length > 0
      ) {
        if (ad.startAtMs > nowMs) {
          return 'scheduled';
        }
        if (ad.startAtMs > 0 && ad.startAtMs <= nowMs && ad.endAtMs > nowMs) {
          return 'active';
        }
      }
      return null;
    }
  }
}

async function reconcileDueAdsInWorker(
  env: WorkerEnv,
  ads: StoredAdvertisement[],
  saToken: string,
  nowMs: number
): Promise<{
  ads: StoredAdvertisement[];
  expired: number;
  activated: number;
  scheduled: number;
  pausedUnpaid: number;
}> {
  const nowIso = new Date(nowMs).toISOString();
  let expired = 0;
  let activated = 0;
  let scheduled = 0;
  let pausedUnpaid = 0;

  const updatedAds: StoredAdvertisement[] = [];
  for (const ad of ads) {
    const nextStatus = computeScheduleReconciliation(ad, nowMs);
    if (!nextStatus || nextStatus === ad.status) {
      updatedAds.push(ad);
      continue;
    }

    try {
      await fsCommit(
        env,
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
      if (nextStatus === 'expired') expired++;
      else if (nextStatus === 'active') activated++;
      else if (nextStatus === 'scheduled') scheduled++;
      else if (nextStatus === 'paused') pausedUnpaid++;
      updatedAds.push({ ...ad, status: nextStatus, updatedAt: nowIso });
    } catch {
      // Transient Firestore write failure: leave current state untouched so next Cron/read retries cleanly.
      updatedAds.push(ad);
    }
  }

  return { ads: updatedAds, expired, activated, scheduled, pausedUnpaid };
}

/**
 * Scheduled cron task to idempotently reconcile due advertisement campaigns:
 * auto-schedule approved+paid future campaigns, auto-activate at start time,
 * auto-expire at end time, and auto-pause unpaid/unapproved active/scheduled campaigns.
 */
export async function handleScheduledAdvertisementExpirations(env: WorkerEnv): Promise<{
  checked: number;
  expired: number;
  activated: number;
  scheduled: number;
  pausedUnpaid: number;
}> {
  if (!hasServiceAccountSecret(env)) {
    return { checked: 0, expired: 0, activated: 0, scheduled: 0, pausedUnpaid: 0 };
  }
  const saToken = await mintServiceAccountFirestoreToken(env);
  if (!saToken) {
    return { checked: 0, expired: 0, activated: 0, scheduled: 0, pausedUnpaid: 0 };
  }
  const ads = await listAllAdvertisements(env, saToken);
  const res = await reconcileDueAdsInWorker(env, ads, saToken, Date.now());
  return {
    checked: ads.length,
    expired: res.expired,
    activated: res.activated,
    scheduled: res.scheduled,
    pausedUnpaid: res.pausedUnpaid,
  };
}

export function registerAdvertisementRoutes(app: Hono<AdsHonoEnv>): void {
  // ── PUBLIC DELIVERY (strictly eligible, sanitized fields only) ─────────────
  app.get('/api/ads/public', async (c) => {
    try {
      const ip = getClientIp(c);
      const rl = await hitRateLimit(c.env, {
        bucket: `ads-public:${ip}`,
        windowMs: 60_000,
        maxCount: 120,
      }).catch(() => ({ allowed: true }));
      if (!rl.allowed) {
        return c.json({ ads: [], error: 'Too many requests.' }, 429);
      }

      const rawPlacement = (c.req.query('placement') || '').trim();
      const placement =
        rawPlacement && AD_PLACEMENT_SET.has(rawPlacement)
          ? (rawPlacement as AdPlacementValue)
          : undefined;
      if (rawPlacement && !placement) {
        return c.json({ error: 'Invalid advertisement placement.' }, 400);
      }

      if (!hasServiceAccountSecret(c.env)) {
        return c.json({ ok: true, ads: [] });
      }

      const saToken = await mintServiceAccountFirestoreToken(c.env);
      if (!saToken) {
        return c.json({ ok: true, ads: [] });
      }
      const rawAds = await listAllAdvertisements(c.env, saToken);
      const nowMs = Date.now();
      const { ads: allAds } = await reconcileDueAdsInWorker(c.env, rawAds, saToken, nowMs);
      const eligible = sortPublicAds(
        allAds.filter((ad) => isAdPubliclyEligible(ad, nowMs, placement))
      ).map(toPublicAdvertisement);

      c.header('Cache-Control', 'public, max-age=30, s-maxage=30');
      return c.json({ ok: true, ads: eligible });
    } catch (err) {
      return safeError(c, err, 'Unable to load advertisements.');
    }
  });

  // ── PUBLIC ANALYTICS TRACKING (deduplicated via DO, minimal Firestore writes) ─
  app.post('/api/ads/events', async (c) => {
    try {
      const ip = getClientIp(c);
      const rl = await hitRateLimit(c.env, {
        bucket: `ads-evt-ip:${ip}`,
        windowMs: 60_000,
        maxCount: 60,
      }).catch(() => ({ allowed: true }));
      if (!rl.allowed) {
        return c.json({ ok: false, recorded: false, reason: 'rate_limited' }, 429);
      }

      const body = (await c.req.json().catch(() => ({}))) as {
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
        return c.json({ error: 'Invalid advertisement ID.' }, 400);
      }
      if (!AD_PLACEMENT_SET.has(placement)) {
        return c.json({ error: 'Invalid advertisement placement.' }, 400);
      }
      if (eventType !== 'impression' && eventType !== 'click') {
        return c.json({ error: 'Invalid event type.' }, 400);
      }

      if (!hasServiceAccountSecret(c.env)) {
        return c.json({ ok: true, recorded: false });
      }

      // Hash IP + session key so no raw IP is stored in KV dedupe keys
      const ua = (c.req.header('user-agent') || '').slice(0, 120);
      const visitorHash = (
        await sha256HexBytes(new TextEncoder().encode(`${ip}|${ua}|${sessionKey}`))
      ).slice(0, 20);
      const dedupeKey = `ad_evt:${eventType}:${adId}:${placement}:${visitorHash}`;
      const existingDedupe = await stateKvGet<{ t: number }>(c.env, dedupeKey).catch(() => null);
      if (existingDedupe) {
        return c.json({ ok: true, recorded: false, deduplicated: true });
      }

      const saToken = await mintServiceAccountFirestoreToken(c.env);
      if (!saToken) {
        return c.json({ ok: true, recorded: false });
      }
      const rawAd = await fsGetDoc<Partial<StoredAdvertisement>>(
        c.env,
        ADVERTISEMENTS_COLLECTION,
        adId,
        saToken
      );
      if (!rawAd) {
        return c.json({ ok: true, recorded: false, reason: 'not_found' }, 404);
      }
      const ad = normalizeStoredAdvertisement(adId, rawAd);
      const nowMs = Date.now();
      if (!isAdPubliclyEligible(ad, nowMs, placement as AdPlacementValue)) {
        return c.json({ ok: true, recorded: false, reason: 'not_eligible' });
      }

      // Set dedupe window (30 min for impressions, 15s for rapid accidental double clicks)
      const ttlMs = eventType === 'impression' ? 30 * 60 * 1000 : 15 * 1000;
      await stateKvSet(c.env, dedupeKey, { t: nowMs }, ttlMs).catch(() => {});

      const dateKey = formatYangonDateKey(nowMs);
      const statDocId = `${adId}_${dateKey}_${placement}`;
      const existingStat = await fsGetDoc<Partial<StoredAdvertisementStat>>(
        c.env,
        ADVERTISEMENT_STATS_COLLECTION,
        statDocId,
        saToken
      ).catch(() => null);

      const nowIso = new Date(nowMs).toISOString();
      const nextImpressions = (existingStat?.impressions || 0) + (eventType === 'impression' ? 1 : 0);
      const nextClicks = (existingStat?.clicks || 0) + (eventType === 'click' ? 1 : 0);

      await fsCommit(
        c.env,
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

      return c.json({ ok: true, recorded: true });
    } catch (err) {
      return safeError(c, err, 'Unable to record advertisement event.');
    }
  });

  // ── ADMIN: IMAGEKIT BANNER UPLOAD (ImageKit ONLY — never Cloudflare R2) ─────
  app.post('/api/admin/ads/upload-banner', async (c) => {
    try {
      const { caller } = await requireAdminCaller(c);
      const rl = await hitRateLimit(c.env, {
        bucket: `ads-upload:${caller.uid}`,
        windowMs: 15 * 60 * 1000,
        maxCount: 30,
      }).catch(() => ({ allowed: true }));
      if (!rl.allowed) {
        return c.json({ error: 'Too many banner uploads. Please wait a few minutes.' }, 429);
      }

      if (!isImageKitConfigured(c.env) || !getImageKitConfig(c.env)) {
        return c.json(
          {
            error:
              'ImageKit is not configured on the API Worker. Configure IMAGEKIT_URL_ENDPOINT, IMAGEKIT_PUBLIC_KEY, and IMAGEKIT_PRIVATE_KEY.',
          },
          503
        );
      }

      const contentType = c.req.header('content-type') || '';
      if (!contentType.toLowerCase().includes('multipart/form-data')) {
        return c.json({ error: 'Upload must use multipart/form-data.' }, 400);
      }

      const form = await c.req.formData();
      const fileEntry = form.get('file');
      if (!fileEntry || typeof fileEntry === 'string') {
        return c.json({ error: 'Banner image file is required.' }, 400);
      }
      const variantRaw = form.get('variant');
      const variant = variantRaw === 'mobile' ? 'mobile' : 'desktop';

      const bytes = new Uint8Array(await fileEntry.arrayBuffer());
      const validation = validateAdImageBytes(bytes, fileEntry.name || `ad-${variant}.png`, fileEntry.type || '');
      if (!validation.valid) {
        return c.json({ error: validation.error }, 400);
      }

      const cleanBase = safeBasename(fileEntry.name || `banner${validation.ext}`)
        .replace(/\.[^.]+$/, '')
        .replace(/[^a-zA-Z0-9_-]/g, '-')
        .slice(0, 48) || 'banner';
      const uploadName = `ad-${variant}-${cleanBase}-${randomHex(4)}${validation.ext}`;

      let uploaded;
      try {
        uploaded = await uploadBufferToImageKit(c.env, {
          bytes,
          fileName: uploadName,
          mimeType: validation.normalizedMime,
          folder: ADVERTISEMENT_IMAGEKIT_FOLDER,
          isPrivateFile: false,
          tags: ['advertisement', variant],
        });
      } catch (err) {
        return c.json(
          { error: `ImageKit upload failed: ${sanitizeImageKitError(c.env, err)}` },
          502
        );
      }

      return c.json({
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
      return safeError(c, err, 'Unable to upload banner image.');
    }
  });

  // ── ADMIN: OVERVIEW KPIs ───────────────────────────────────────────────────
  app.get('/api/admin/ads/overview', async (c) => {
    try {
      const { saToken } = await requireAdminCaller(c);
      const [rawAds, advertisers] = await Promise.all([
        listAllAdvertisements(c.env, saToken),
        listAllAdvertisers(c.env, saToken),
      ]);
      const nowMs = Date.now();
      const { ads } = await reconcileDueAdsInWorker(c.env, rawAds, saToken, nowMs);

      let activeCount = 0;
      let pendingReviewCount = 0;
      let expiredCount = 0;
      let scheduledCount = 0;
      let totalAgreedMmk = 0;
      let totalRevenueMmk = 0;
      let outstandingMmk = 0;
      let totalImpressions = 0;
      let totalClicks = 0;

      for (const ad of ads) {
        if (ad.status === 'active' && ad.endAtMs > nowMs) activeCount++;
        if (ad.status === 'pending_review') pendingReviewCount++;
        if (ad.status === 'scheduled') scheduledCount++;
        if (ad.status === 'expired' || ((ad.status === 'active' || ad.status === 'scheduled') && ad.endAtMs > 0 && ad.endAtMs <= nowMs)) {
          expiredCount++;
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

      return c.json({
        ok: true,
        overview: {
          totalCampaigns: ads.length,
          activeAds: activeCount,
          pendingReview: pendingReviewCount,
          scheduledAds: scheduledCount,
          expiredCampaigns: expiredCount,
          totalAdvertisers: advertisers.length,
          totalAgreedMmk,
          totalRevenueMmk,
          outstandingMmk,
          totalImpressions,
          totalClicks,
          ctr: calculateCtr(totalImpressions, totalClicks),
        },
        imageKitConfigured: isImageKitConfigured(c.env),
      });
    } catch (err) {
      return safeError(c, err, 'Unable to load advertisement overview.');
    }
  });

  // ── ADMIN: ANALYTICS ───────────────────────────────────────────────────────
  app.get('/api/admin/ads/analytics', async (c) => {
    try {
      const { saToken } = await requireAdminCaller(c);
      const fromKey = (c.req.query('from') || '').replace(/-/g, '').trim();
      const toKey = (c.req.query('to') || '').replace(/-/g, '').trim();
      const filterAdId = (c.req.query('adId') || '').trim();
      const filterPlacement = (c.req.query('placement') || '').trim();

      const [ads, stats] = await Promise.all([
        listAllAdvertisements(c.env, saToken),
        listAllStats(c.env, saToken),
      ]);

      const adMap = new Map(ads.map((a) => [a.id, a]));
      const filteredStats = stats.filter((s) => {
        if (fromKey && /^\d{8}$/.test(fromKey) && s.dateKey < fromKey) return false;
        if (toKey && /^\d{8}$/.test(toKey) && s.dateKey > toKey) return false;
        if (filterAdId && s.adId !== filterAdId) return false;
        if (filterPlacement && AD_PLACEMENT_SET.has(filterPlacement) && s.placement !== filterPlacement) return false;
        return true;
      });

      let totalImpressions = 0;
      let totalClicks = 0;
      const byPlacementMap = new Map<AdPlacementValue, { placement: AdPlacementValue; impressions: number; clicks: number }>();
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

      return c.json({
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
      return safeError(c, err, 'Unable to load advertisement analytics.');
    }
  });

  // ── ADMIN: LIST CAMPAIGNS ──────────────────────────────────────────────────
  app.get('/api/admin/ads', async (c) => {
    try {
      const { saToken } = await requireAdminCaller(c);
      const statusFilter = (c.req.query('status') || '').trim();
      const placementFilter = (c.req.query('placement') || '').trim();
      const advertiserFilter = (c.req.query('advertiserId') || '').trim();
      const search = (c.req.query('q') || '').trim().toLowerCase();
      const page = Math.max(1, Number.parseInt(c.req.query('page') || '1', 10) || 1);
      const pageSize = Math.max(1, Math.min(100, Number.parseInt(c.req.query('pageSize') || '12', 10) || 12));

      const rawAds = await listAllAdvertisements(c.env, saToken);
      const nowMs = Date.now();
      const { ads: allAds } = await reconcileDueAdsInWorker(c.env, rawAds, saToken, nowMs);

      const filtered = allAds
        .filter((ad) => {
          if (statusFilter && statusFilter !== 'all') {
            if (statusFilter === 'expired') {
              const isPastEnd = (ad.status === 'active' || ad.status === 'scheduled') && ad.endAtMs > 0 && ad.endAtMs <= nowMs;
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
      const items = filtered.slice(start, start + pageSize);

      return c.json({
        ok: true,
        items,
        total,
        page,
        pageSize,
        totalPages: Math.max(1, Math.ceil(total / pageSize)),
      });
    } catch (err) {
      return safeError(c, err, 'Unable to load advertisements.');
    }
  });

  // ── ADMIN: CREATE CAMPAIGN (never auto-published!) ─────────────────────────
  app.post('/api/admin/ads', async (c) => {
    try {
      const { caller, saToken } = await requireAdminCaller(c);
      const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;

      const title = sanitizeAdText(body.title, 160);
      if (!title) return c.json({ error: 'Advertisement title is required.' }, 400);

      const advertiserId = typeof body.advertiserId === 'string' ? body.advertiserId.trim() : '';
      if (!isValidFirestoreId(advertiserId)) {
        return c.json({ error: 'Please select a valid advertiser.' }, 400);
      }
      const advertiserRaw = await fsGetDoc<Partial<StoredAdvertiser>>(
        c.env,
        ADVERTISERS_COLLECTION,
        advertiserId,
        saToken
      );
      if (!advertiserRaw) {
        return c.json({ error: 'Selected advertiser was not found.' }, 404);
      }
      const advertiser = normalizeStoredAdvertiser(advertiserId, advertiserRaw);

      const description = sanitizeAdText(body.description, 500, true);
      const adType: AdTypeValue = AD_TYPE_SET.has(String(body.adType || ''))
        ? (body.adType as AdTypeValue)
        : 'banner';

      const desktopUrlCheck = validateAdBannerUrl(body.desktopBannerUrl, c.env, {
        required: true,
        label: 'Desktop banner image',
      });
      if (!desktopUrlCheck.ok) return c.json({ error: desktopUrlCheck.error }, 400);

      const mobileUrlCheck = validateAdBannerUrl(body.mobileBannerUrl, c.env, {
        required: false,
        label: 'Mobile banner image',
      });
      if (!mobileUrlCheck.ok) return c.json({ error: mobileUrlCheck.error }, 400);

      const destCheck = validateAdDestinationUrl(body.destinationUrl);
      if (!destCheck.ok) return c.json({ error: destCheck.error }, 400);

      const placements = normalizeAdPlacements(body.placements);
      if (!placements.length) {
        return c.json({ error: 'Select at least one advertisement placement.' }, 400);
      }

      const startAtMs = parseIsoDateToMs(body.startAt);
      const endAtMs = parseIsoDateToMs(body.endAt);
      if (startAtMs === null || endAtMs === null) {
        return c.json({ error: 'Valid start and end dates are required.' }, 400);
      }
      if (endAtMs <= startAtMs) {
        return c.json({ error: 'End date and time must be after the start date and time.' }, 400);
      }

      // Security invariant: creating a campaign NEVER auto-publishes or auto-approves.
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
        return c.json(
          { error: 'Amount paid must meet or exceed agreed price before marking payment as Paid.' },
          400
        );
      }

      const nowIso = new Date().toISOString();
      const adId = `ad_${Date.now().toString(36)}_${randomHex(5)}`;
      const verifyNow = body.verifyPayment === true && paymentStatus === 'paid' && amountPaidMmk >= agreedPriceMmk;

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

      const existingAds = await listAllAdvertisements(c.env, saToken);
      const conflicts = detectPlacementScheduleOverlaps(record, existingAds);

      await fsCommit(
        c.env,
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

      return c.json({ ok: true, advertisement: record, conflicts }, 201);
    } catch (err) {
      return safeError(c, err, 'Unable to create advertisement.');
    }
  });

  // ── ADMIN: GET CAMPAIGN DETAIL ─────────────────────────────────────────────
  app.get('/api/admin/ads/:adId', async (c) => {
    try {
      const { saToken } = await requireAdminCaller(c);
      const adId = c.req.param('adId') || '';
      if (!isValidFirestoreId(adId)) return c.json({ error: 'Invalid advertisement ID.' }, 400);

      const rawAd = await fsGetDoc<Partial<StoredAdvertisement>>(c.env, ADVERTISEMENTS_COLLECTION, adId, saToken);
      if (!rawAd) return c.json({ error: 'Advertisement not found.' }, 404);
      const ad = normalizeStoredAdvertisement(adId, rawAd);

      const [rawAdvertiser, allStats] = await Promise.all([
        ad.advertiserId
          ? fsGetDoc<Partial<StoredAdvertiser>>(c.env, ADVERTISERS_COLLECTION, ad.advertiserId, saToken).catch(() => null)
          : Promise.resolve(null),
        listAllStats(c.env, saToken),
      ]);

      const adStats = allStats.filter((s) => s.adId === adId);
      const byPlacement = AD_PLACEMENTS.map((placement) => {
        const rows = adStats.filter((s) => s.placement === placement);
        const impressions = rows.reduce((sum, r) => sum + r.impressions, 0);
        const clicks = rows.reduce((sum, r) => sum + r.clicks, 0);
        return { placement, impressions, clicks, ctr: calculateCtr(impressions, clicks) };
      });

      return c.json({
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
      return safeError(c, err, 'Unable to load advertisement details.');
    }
  });

  // ── ADMIN: EDIT CAMPAIGN (material edits reset approval!) ──────────────────
  app.patch('/api/admin/ads/:adId', async (c) => {
    try {
      const { saToken } = await requireAdminCaller(c);
      const adId = c.req.param('adId') || '';
      if (!isValidFirestoreId(adId)) return c.json({ error: 'Invalid advertisement ID.' }, 400);

      const rawExisting = await fsGetDoc<Partial<StoredAdvertisement>>(c.env, ADVERTISEMENTS_COLLECTION, adId, saToken);
      if (!rawExisting) return c.json({ error: 'Advertisement not found.' }, 404);
      const existing = normalizeStoredAdvertisement(adId, rawExisting);

      const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;

      let advertiserId = existing.advertiserId;
      let advertiserName = existing.advertiserName;
      if (typeof body.advertiserId === 'string' && body.advertiserId.trim() && body.advertiserId.trim() !== existing.advertiserId) {
        const candidateAdvId = body.advertiserId.trim();
        if (!isValidFirestoreId(candidateAdvId)) return c.json({ error: 'Invalid advertiser ID.' }, 400);
        const advRaw = await fsGetDoc<Partial<StoredAdvertiser>>(c.env, ADVERTISERS_COLLECTION, candidateAdvId, saToken);
        if (!advRaw) return c.json({ error: 'Selected advertiser was not found.' }, 404);
        advertiserId = candidateAdvId;
        advertiserName = normalizeStoredAdvertiser(candidateAdvId, advRaw).companyName;
      }

      const title = body.title !== undefined ? sanitizeAdText(body.title, 160) : existing.title;
      if (!title) return c.json({ error: 'Advertisement title is required.' }, 400);

      const description = body.description !== undefined ? sanitizeAdText(body.description, 500, true) : existing.description;
      const adType: AdTypeValue =
        body.adType !== undefined && AD_TYPE_SET.has(String(body.adType))
          ? (body.adType as AdTypeValue)
          : existing.adType;

      const desktopUrlCheck =
        body.desktopBannerUrl !== undefined
          ? validateAdBannerUrl(body.desktopBannerUrl, c.env, { required: true, label: 'Desktop banner image' })
          : { ok: true as const, url: existing.desktopBannerUrl };
      if (!desktopUrlCheck.ok) return c.json({ error: desktopUrlCheck.error }, 400);

      const mobileUrlCheck =
        body.mobileBannerUrl !== undefined
          ? validateAdBannerUrl(body.mobileBannerUrl, c.env, { required: false, label: 'Mobile banner image' })
          : { ok: true as const, url: existing.mobileBannerUrl };
      if (!mobileUrlCheck.ok) return c.json({ error: mobileUrlCheck.error }, 400);

      const destCheck =
        body.destinationUrl !== undefined
          ? validateAdDestinationUrl(body.destinationUrl)
          : { ok: true as const, url: existing.destinationUrl };
      if (!destCheck.ok) return c.json({ error: destCheck.error }, 400);

      const placements = body.placements !== undefined ? normalizeAdPlacements(body.placements) : existing.placements;
      if (!placements.length) return c.json({ error: 'Select at least one placement.' }, 400);

      const startAtMs = body.startAt !== undefined ? parseIsoDateToMs(body.startAt) : existing.startAtMs;
      const endAtMs = body.endAt !== undefined ? parseIsoDateToMs(body.endAt) : existing.endAtMs;
      if (startAtMs === null || endAtMs === null || endAtMs <= startAtMs) {
        return c.json({ error: 'End date and time must be after the start date and time.' }, 400);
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
          body.desktopBannerFileId !== undefined ? sanitizeAdText(body.desktopBannerFileId, 160) : existing.desktopBannerFileId,
        desktopBannerFilePath:
          body.desktopBannerFilePath !== undefined ? sanitizeAdText(body.desktopBannerFilePath, 300) : existing.desktopBannerFilePath,
        desktopBannerWidth:
          body.desktopBannerWidth !== undefined ? sanitizeNonNegativeInt(body.desktopBannerWidth, 5000) : existing.desktopBannerWidth,
        desktopBannerHeight:
          body.desktopBannerHeight !== undefined ? sanitizeNonNegativeInt(body.desktopBannerHeight, 5000) : existing.desktopBannerHeight,
        mobileBannerUrl: mobileUrlCheck.url,
        mobileBannerFileId:
          body.mobileBannerFileId !== undefined ? sanitizeAdText(body.mobileBannerFileId, 160) : existing.mobileBannerFileId,
        mobileBannerFilePath:
          body.mobileBannerFilePath !== undefined ? sanitizeAdText(body.mobileBannerFilePath, 300) : existing.mobileBannerFilePath,
        mobileBannerWidth:
          body.mobileBannerWidth !== undefined ? sanitizeNonNegativeInt(body.mobileBannerWidth, 5000) : existing.mobileBannerWidth,
        mobileBannerHeight:
          body.mobileBannerHeight !== undefined ? sanitizeNonNegativeInt(body.mobileBannerHeight, 5000) : existing.mobileBannerHeight,
        destinationUrl: destCheck.url,
        placements,
        startAt: new Date(startAtMs).toISOString(),
        endAt: new Date(endAtMs).toISOString(),
        startAtMs,
        endAtMs,
        priority: body.priority !== undefined ? sanitizePriority(body.priority) : existing.priority,
        displayOrder: body.displayOrder !== undefined ? sanitizeDisplayOrder(body.displayOrder) : existing.displayOrder,
        internalNotes:
          body.internalNotes !== undefined ? sanitizeAdText(body.internalNotes, 2000, true) : existing.internalNotes,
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

      const allAds = await listAllAdvertisements(c.env, saToken);
      const conflicts = detectPlacementScheduleOverlaps(updated, allAds);

      await fsCommit(
        c.env,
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

      return c.json({ ok: true, advertisement: updated, approvalReset: needsReapproval, conflicts });
    } catch (err) {
      return safeError(c, err, 'Unable to update advertisement.');
    }
  });

  // ── ADMIN: STATE TRANSITION ACTION & DEDICATED ALIASES ─────────────────────
  async function executeAdTransition(
    c: AdsContext,
    action: AdTransitionAction,
    rejectionReason = ''
  ) {
    const { caller, saToken } = await requireAdminCaller(c);
    const adId = c.req.param('adId') || '';
    if (!isValidFirestoreId(adId)) return c.json({ error: 'Invalid advertisement ID.' }, 400);

    const rawExisting = await fsGetDoc<Partial<StoredAdvertisement>>(c.env, ADVERTISEMENTS_COLLECTION, adId, saToken);
    if (!rawExisting) return c.json({ error: 'Advertisement not found.' }, 404);
    const existing = normalizeStoredAdvertisement(adId, rawExisting);

    const nowMs = Date.now();
    const transition = evaluateAdTransition(existing, action, nowMs, {
      rejectionReason,
    });
    if (!transition.ok) {
      return c.json({ error: transition.error }, transition.status as 400 | 409);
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

    const allAds = await listAllAdvertisements(c.env, saToken);
    const conflicts =
      action === 'publish' || action === 'schedule' || action === 'approve'
        ? detectPlacementScheduleOverlaps(updated, allAds)
        : [];

    await fsCommit(
      c.env,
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

    return c.json({ ok: true, advertisement: updated, conflicts });
  }

  app.post('/api/admin/ads/:adId/action', async (c) => {
    try {
      const body = (await c.req.json().catch(() => ({}))) as {
        action?: unknown;
        rejectionReason?: unknown;
      };
      const action = typeof body.action === 'string' ? body.action.trim() : '';
      if (!(AD_TRANSITION_ACTIONS as readonly string[]).includes(action)) {
        return c.json({ error: 'Invalid campaign action.' }, 400);
      }
      return await executeAdTransition(
        c,
        action as AdTransitionAction,
        typeof body.rejectionReason === 'string' ? body.rejectionReason : ''
      );
    } catch (err) {
      return safeError(c, err, 'Unable to update campaign status.');
    }
  });

  app.post('/api/admin/ads/:adId/approve', async (c) => {
    try {
      return await executeAdTransition(c, 'approve');
    } catch (err) {
      return safeError(c, err, 'Unable to approve advertisement.');
    }
  });

  app.post('/api/admin/ads/:adId/publish', async (c) => {
    try {
      return await executeAdTransition(c, 'publish');
    } catch (err) {
      return safeError(c, err, 'Unable to publish advertisement.');
    }
  });

  app.post('/api/admin/ads/:adId/pause', async (c) => {
    try {
      return await executeAdTransition(c, 'pause');
    } catch (err) {
      return safeError(c, err, 'Unable to pause advertisement.');
    }
  });

  app.post('/api/admin/ads/:adId/reject', async (c) => {
    try {
      const body = (await c.req.json().catch(() => ({}))) as {
        rejectionReason?: unknown;
        reason?: unknown;
      };
      const reason =
        typeof body.rejectionReason === 'string'
          ? body.rejectionReason
          : typeof body.reason === 'string'
            ? body.reason
            : '';
      return await executeAdTransition(c, 'reject', reason);
    } catch (err) {
      return safeError(c, err, 'Unable to reject advertisement.');
    }
  });

  // ── ADMIN: MANUAL PAYMENT RECORD & VERIFICATION ────────────────────────────
  app.post('/api/admin/ads/:adId/payment', async (c) => {
    try {
      const { caller, saToken } = await requireAdminCaller(c);
      const adId = c.req.param('adId') || '';
      if (!isValidFirestoreId(adId)) return c.json({ error: 'Invalid advertisement ID.' }, 400);

      const rawExisting = await fsGetDoc<Partial<StoredAdvertisement>>(c.env, ADVERTISEMENTS_COLLECTION, adId, saToken);
      if (!rawExisting) return c.json({ error: 'Advertisement not found.' }, 404);
      const existing = normalizeStoredAdvertisement(adId, rawExisting);

      const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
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
        return c.json({ error: 'Invalid payment status.' }, 400);
      }
      const paymentStatus = rawPaymentStatus as AdPaymentStatusValue;
      const verifyPayment = body.verifyPayment === true;

      if (paymentStatus === 'paid' && amountPaidMmk < agreedPriceMmk) {
        return c.json(
          { error: 'Amount paid must be at least the agreed campaign price to mark as Paid.' },
          400
        );
      }
      if (paymentStatus === 'paid' && !verifyPayment) {
        return c.json(
          { error: 'Explicit admin payment verification is required before marking a campaign as Paid.' },
          400
        );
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
        c.env,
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

      return c.json({
        ok: true,
        advertisement: updated,
        autoPaused: autoPause,
        autoTransitionedTo: autoTransitionedTo || null,
      });
    } catch (err) {
      return safeError(c, err, 'Unable to update payment record.');
    }
  });

  // ── ADMIN: DELETE CAMPAIGN ─────────────────────────────────────────────────
  app.delete('/api/admin/ads/:adId', async (c) => {
    try {
      const { saToken } = await requireAdminCaller(c);
      const adId = c.req.param('adId') || '';
      if (!isValidFirestoreId(adId)) return c.json({ error: 'Invalid advertisement ID.' }, 400);

      const rawExisting = await fsGetDoc<Partial<StoredAdvertisement>>(c.env, ADVERTISEMENTS_COLLECTION, adId, saToken);
      if (!rawExisting) return c.json({ error: 'Advertisement not found.' }, 404);
      const existing = normalizeStoredAdvertisement(adId, rawExisting);

      await fsDeleteDoc(c.env, ADVERTISEMENTS_COLLECTION, adId, saToken);

      // Best-effort cleanup of ImageKit banners if not reused by another campaign
      if (isImageKitConfigured(c.env)) {
        const remainingAds = await listAllAdvertisements(c.env, saToken).catch(() => []);
        const usedFileIds = new Set(
          remainingAds.flatMap((a) => [a.desktopBannerFileId, a.mobileBannerFileId]).filter(Boolean)
        );
        for (const fileId of [existing.desktopBannerFileId, existing.mobileBannerFileId]) {
          if (fileId && !usedFileIds.has(fileId)) {
            await deleteImageKitFile(c.env, fileId).catch(() => {});
          }
        }
      }

      return c.json({ ok: true, deletedId: adId });
    } catch (err) {
      return safeError(c, err, 'Unable to delete advertisement.');
    }
  });

  // ── ADMIN: ADVERTISERS DIRECTORY ───────────────────────────────────────────
  app.get('/api/admin/advertisers', async (c) => {
    try {
      const { saToken } = await requireAdminCaller(c);
      const [advertisers, ads] = await Promise.all([
        listAllAdvertisers(c.env, saToken),
        listAllAdvertisements(c.env, saToken),
      ]);
      const items = advertisers
        .map((adv) => buildAdvertiserSummary(adv, ads))
        .sort((a, b) => a.companyName.localeCompare(b.companyName));
      return c.json({ ok: true, items });
    } catch (err) {
      return safeError(c, err, 'Unable to load advertisers.');
    }
  });

  app.get('/api/admin/advertisers/:advertiserId', async (c) => {
    try {
      const { saToken } = await requireAdminCaller(c);
      const advertiserId = c.req.param('advertiserId') || '';
      if (!isValidFirestoreId(advertiserId)) return c.json({ error: 'Invalid advertiser ID.' }, 400);

      const [rawAdv, ads] = await Promise.all([
        fsGetDoc<Partial<StoredAdvertiser>>(c.env, ADVERTISERS_COLLECTION, advertiserId, saToken),
        listAllAdvertisements(c.env, saToken),
      ]);
      if (!rawAdv) return c.json({ error: 'Advertiser not found.' }, 404);
      const advertiser = normalizeStoredAdvertiser(advertiserId, rawAdv);
      const campaigns = ads
        .filter((a) => a.advertiserId === advertiserId)
        .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));

      return c.json({
        ok: true,
        advertiser: buildAdvertiserSummary(advertiser, ads),
        campaigns,
      });
    } catch (err) {
      return safeError(c, err, 'Unable to load advertiser details.');
    }
  });

  app.post('/api/admin/advertisers', async (c) => {
    try {
      const { caller, saToken } = await requireAdminCaller(c);
      const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;

      const companyName = sanitizeAdText(body.companyName, 160);
      if (!companyName) return c.json({ error: 'Business / Company Name is required.' }, 400);

      const email = sanitizeAdText(body.email, 200);
      if (email && !isValidEmailAddress(email)) {
        return c.json({ error: 'Please enter a valid advertiser email address.' }, 400);
      }
      const fbCheck = validateOptionalSocialUrl(body.facebookUrl, 'Facebook / Messenger link');
      if (!fbCheck.ok) return c.json({ error: fbCheck.error }, 400);
      const tgCheck = validateOptionalSocialUrl(body.telegram, 'Telegram link or username');
      if (!tgCheck.ok) return c.json({ error: tgCheck.error }, 400);
      const vbCheck = validateOptionalSocialUrl(body.viber, 'Viber number or link');
      if (!vbCheck.ok) return c.json({ error: vbCheck.error }, 400);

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
        c.env,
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

      return c.json({ ok: true, advertiser: buildAdvertiserSummary(record, []) }, 201);
    } catch (err) {
      return safeError(c, err, 'Unable to create advertiser.');
    }
  });

  app.patch('/api/admin/advertisers/:advertiserId', async (c) => {
    try {
      const { saToken } = await requireAdminCaller(c);
      const advertiserId = c.req.param('advertiserId') || '';
      if (!isValidFirestoreId(advertiserId)) return c.json({ error: 'Invalid advertiser ID.' }, 400);

      const rawExisting = await fsGetDoc<Partial<StoredAdvertiser>>(c.env, ADVERTISERS_COLLECTION, advertiserId, saToken);
      if (!rawExisting) return c.json({ error: 'Advertiser not found.' }, 404);
      const existing = normalizeStoredAdvertiser(advertiserId, rawExisting);

      const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
      const companyName = body.companyName !== undefined ? sanitizeAdText(body.companyName, 160) : existing.companyName;
      if (!companyName) return c.json({ error: 'Business / Company Name is required.' }, 400);

      const email = body.email !== undefined ? sanitizeAdText(body.email, 200) : existing.email;
      if (email && !isValidEmailAddress(email)) {
        return c.json({ error: 'Please enter a valid advertiser email address.' }, 400);
      }
      const fbCheck =
        body.facebookUrl !== undefined
          ? validateOptionalSocialUrl(body.facebookUrl, 'Facebook / Messenger link')
          : { ok: true as const, value: existing.facebookUrl };
      if (!fbCheck.ok) return c.json({ error: fbCheck.error }, 400);
      const tgCheck =
        body.telegram !== undefined
          ? validateOptionalSocialUrl(body.telegram, 'Telegram link or username')
          : { ok: true as const, value: existing.telegram };
      if (!tgCheck.ok) return c.json({ error: tgCheck.error }, 400);
      const vbCheck =
        body.viber !== undefined
          ? validateOptionalSocialUrl(body.viber, 'Viber number or link')
          : { ok: true as const, value: existing.viber };
      if (!vbCheck.ok) return c.json({ error: vbCheck.error }, 400);

      const nowIso = new Date().toISOString();
      const updated: StoredAdvertiser = {
        ...existing,
        companyName,
        contactPerson: body.contactPerson !== undefined ? sanitizeAdText(body.contactPerson, 120) : existing.contactPerson,
        phone: body.phone !== undefined ? sanitizeAdText(body.phone, 60) : existing.phone,
        email,
        facebookUrl: fbCheck.value,
        telegram: tgCheck.value,
        viber: vbCheck.value,
        internalNotes: body.internalNotes !== undefined ? sanitizeAdText(body.internalNotes, 2000, true) : existing.internalNotes,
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

      // Keep denormalized advertiserName in sync across campaigns when renamed
      const ads = await listAllAdvertisements(c.env, saToken);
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

      await fsCommit(c.env, writes, saToken);

      return c.json({ ok: true, advertiser: buildAdvertiserSummary(updated, ads) });
    } catch (err) {
      return safeError(c, err, 'Unable to update advertiser.');
    }
  });

  app.delete('/api/admin/advertisers/:advertiserId', async (c) => {
    try {
      const { saToken } = await requireAdminCaller(c);
      const advertiserId = c.req.param('advertiserId') || '';
      if (!isValidFirestoreId(advertiserId)) return c.json({ error: 'Invalid advertiser ID.' }, 400);

      const [rawExisting, ads] = await Promise.all([
        fsGetDoc<Partial<StoredAdvertiser>>(c.env, ADVERTISERS_COLLECTION, advertiserId, saToken),
        listAllAdvertisements(c.env, saToken),
      ]);
      if (!rawExisting) return c.json({ error: 'Advertiser not found.' }, 404);

      const linkedCampaigns = ads.filter((a) => a.advertiserId === advertiserId);
      if (linkedCampaigns.length > 0) {
        return c.json(
          {
            error: `Cannot delete advertiser with ${linkedCampaigns.length} linked campaign${linkedCampaigns.length === 1 ? '' : 's'}. Reassign or delete those campaigns first to preserve payment and audit history.`,
          },
          409
        );
      }

      await fsDeleteDoc(c.env, ADVERTISERS_COLLECTION, advertiserId, saToken);
      return c.json({ ok: true, deletedId: advertiserId });
    } catch (err) {
      return safeError(c, err, 'Unable to delete advertiser.');
    }
  });
}
