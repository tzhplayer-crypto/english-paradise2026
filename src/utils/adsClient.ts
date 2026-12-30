import {
  apiFetch,
  checkResponseForDeviceRevocation,
  getDeviceSessionHeaders,
  resolveApiUrl,
} from './apiClient';
import type {
  AdAnalyticsReport,
  AdOverlapConflict,
  AdOverviewMetrics,
  AdPaymentMethod,
  AdPaymentStatus,
  AdPlacement,
  AdStatus,
  AdTransitionAction,
  AdType,
  Advertisement,
  Advertiser,
  PublicAdvertisement,
} from '../types';

export const AD_PLACEMENT_OPTIONS: {
  value: AdPlacement;
  label: string;
  hint: string;
  recommendedSize: string;
}[] = [
  {
    value: 'homepage_hero',
    label: 'Homepage Hero',
    hint: 'High-visibility horizontal banner on the homepage.',
    recommendedSize: '1280 × 320 px (4:1)',
  },
  {
    value: 'homepage_promo_card',
    label: 'Homepage Promo Card',
    hint: 'Featured sponsor card within the homepage showcase.',
    recommendedSize: '960 × 540 px (16:9)',
  },
  {
    value: 'learning_dashboard_banner',
    label: 'Learning Dashboard Banner',
    hint: 'Compact banner in the Student Portal overview.',
    recommendedSize: '1200 × 240 px (5:1)',
  },
  {
    value: 'sidebar_ad',
    label: 'Sidebar Ad',
    hint: 'Compact vertical/card placement alongside content.',
    recommendedSize: '600 × 600 px (1:1)',
  },
];

export const AD_TYPE_OPTIONS: { value: AdType; label: string }[] = [
  { value: 'banner', label: 'Banner' },
  { value: 'promotional_card', label: 'Promotional Card' },
  { value: 'sponsored_notice', label: 'Sponsored Notice' },
  { value: 'event', label: 'Event Promotion' },
];

export const AD_STATUS_OPTIONS: { value: AdStatus | 'all'; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'draft', label: 'Draft' },
  { value: 'pending_review', label: 'Pending Review' },
  { value: 'approved', label: 'Approved' },
  { value: 'scheduled', label: 'Scheduled' },
  { value: 'active', label: 'Active' },
  { value: 'paused', label: 'Paused' },
  { value: 'expired', label: 'Expired' },
  { value: 'rejected', label: 'Rejected' },
  { value: 'archived', label: 'Archived' },
];

export const AD_PAYMENT_STATUS_OPTIONS: { value: AdPaymentStatus; label: string }[] = [
  { value: 'unpaid', label: 'Unpaid' },
  { value: 'partially_paid', label: 'Partially Paid' },
  { value: 'paid', label: 'Paid' },
  { value: 'refunded', label: 'Refunded' },
];

export const AD_PAYMENT_METHOD_OPTIONS: { value: AdPaymentMethod; label: string }[] = [
  { value: 'kpay', label: 'KBZPay (KPay)' },
  { value: 'wavepay', label: 'WavePay' },
  { value: 'cbpay', label: 'CB Pay' },
  { value: 'ayapay', label: 'AYA Pay' },
  { value: 'bank_transfer', label: 'Bank Transfer' },
  { value: 'cash', label: 'Cash' },
  { value: 'other', label: 'Other' },
];

/**
 * Prohibited route guard — ads must NEVER appear on login/registration,
 * payment, OTP, exam/level test, active lesson video, admin, or editor views.
 */
const AD_PROHIBITED_ROUTES = new Set<string>([
  'membership',
  'level-test',
  'module',
  'admin',
  'editor',
  'login',
  'register',
  'otp',
  'payment',
]);

export function isAdProhibitedRoute(routeName: string | undefined | null): boolean {
  if (!routeName) return true;
  return AD_PROHIBITED_ROUTES.has(routeName.trim().toLowerCase());
}

export function formatMmk(amount: number): string {
  const safe = Number.isFinite(amount) ? Math.round(amount) : 0;
  return `${safe.toLocaleString('en-US')} MMK`;
}

export const YANGON_OFFSET_MS = 6.5 * 60 * 60 * 1000;

/**
 * Converts a UTC ISO string into a `YYYY-MM-DDTHH:mm` value in `Asia/Yangon` (UTC+06:30).
 * Myanmar Standard Time has no daylight saving time, so the offset is always +06:30.
 */
export function isoToYangonDatetimeInput(iso?: string | null): string {
  if (!iso) return '';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  const shifted = new Date(ms + YANGON_OFFSET_MS);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())}T${pad(shifted.getUTCHours())}:${pad(shifted.getUTCMinutes())}`;
}

/**
 * Parses a `datetime-local` input value explicitly as `Asia/Yangon` (`+06:30`)
 * and returns a UTC ISO-8601 timestamp string.
 */
export function yangonDatetimeInputToIso(value?: string | null): string | null {
  const trimmed = (value || '').trim();
  const match = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (!match) return null;
  const [, y, m, d, hh, mm, ss = '00'] = match;
  const utcMs = Date.UTC(
    Number(y),
    Number(m) - 1,
    Number(d),
    Number(hh),
    Number(mm),
    Number(ss)
  ) - YANGON_OFFSET_MS;
  if (!Number.isFinite(utcMs)) return null;
  return new Date(utcMs).toISOString();
}

export function formatYangonDateTime(iso: string | undefined | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  try {
    return `${new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Yangon',
      year: 'numeric',
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(d)} MMT`;
  } catch {
    return `${isoToYangonDatetimeInput(iso).replace('T', ' ')} MMT`;
  }
}

export function getAdNextTransitionHint(
  ad: Pick<
    Advertisement,
    'status' | 'approved' | 'paymentStatus' | 'paymentVerified' | 'agreedPriceMmk' | 'amountPaidMmk' | 'startAt' | 'endAt' | 'startAtMs' | 'endAtMs'
  >,
  nowMs = Date.now()
): string {
  const paidVerified =
    ad.paymentStatus === 'paid' &&
    ad.paymentVerified === true &&
    Number(ad.amountPaidMmk || 0) >= Number(ad.agreedPriceMmk || 0);
  switch (ad.status) {
    case 'draft':
      return 'Submit for admin review';
    case 'pending_review':
      return 'Approve or reject';
    case 'approved':
      if (!paidVerified) return 'Verify payment to auto-schedule';
      if (ad.endAtMs > 0 && ad.endAtMs <= nowMs) return 'Ended — extend dates';
      if (ad.startAtMs > nowMs) return `Auto-schedules for ${formatYangonDateTime(ad.startAt)}`;
      return 'Ready — auto-activates shortly';
    case 'scheduled':
      if (!paidVerified) return 'Verify payment to keep scheduled';
      return `Auto-starts ${formatYangonDateTime(ad.startAt)}`;
    case 'active':
      return `Auto-expires ${formatYangonDateTime(ad.endAt)}`;
    case 'paused':
      return 'Paused — manual resume required';
    case 'expired':
      return 'Ended — extend dates to relist';
    case 'rejected':
      return 'Revise & resubmit for review';
    case 'archived':
      return 'Restore to manage';
    default:
      return '';
  }
}

export function formatAdPlacementLabel(placement: AdPlacement): string {
  return AD_PLACEMENT_OPTIONS.find((p) => p.value === placement)?.label || placement;
}

export function formatAdStatusLabel(status: AdStatus): string {
  return AD_STATUS_OPTIONS.find((s) => s.value === status)?.label || status;
}

export function formatAdPaymentStatusLabel(status: AdPaymentStatus): string {
  return AD_PAYMENT_STATUS_OPTIONS.find((s) => s.value === status)?.label || status;
}

export function isSafeAdDestinationUrl(raw: string | undefined | null): boolean {
  const trimmed = (raw || '').trim();
  if (!trimmed) return true;
  if (trimmed.startsWith('/')) return !trimmed.startsWith('//') && !trimmed.includes('\\');
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function getAdSessionKey(): string {
  if (typeof window === 'undefined') return 'ssr';
  const storageKey = 'ep_ad_sid_v1';
  try {
    let existing = window.sessionStorage.getItem(storageKey);
    if (!existing) {
      const rand =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID().replace(/-/g, '')
          : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
      existing = rand.slice(0, 24);
      window.sessionStorage.setItem(storageKey, existing);
    }
    return existing;
  } catch {
    return 'anon';
  }
}

// ── Public API ───────────────────────────────────────────────────────────────

export async function fetchPublicAds(placement?: AdPlacement): Promise<PublicAdvertisement[]> {
  const qs = placement ? `?placement=${encodeURIComponent(placement)}` : '';
  const url = resolveApiUrl(`/api/ads/public${qs}`);
  try {
    const res = await fetch(url, { method: 'GET', credentials: 'omit' });
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (!res.ok || !ct.includes('application/json')) return [];
    const data = (await res.json()) as { ads?: PublicAdvertisement[] };
    return Array.isArray(data.ads) ? data.ads : [];
  } catch {
    return [];
  }
}

export function trackPublicAdEvent(params: {
  adId: string;
  placement: AdPlacement;
  eventType: 'impression' | 'click';
}): void {
  const url = resolveApiUrl('/api/ads/events');
  const payload = JSON.stringify({
    adId: params.adId,
    placement: params.placement,
    eventType: params.eventType,
    sessionKey: getAdSessionKey(),
  });
  try {
    if (params.eventType === 'click' && typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
      const blob = new Blob([payload], { type: 'application/json' });
      const sent = navigator.sendBeacon(url, blob);
      if (sent) return;
    }
  } catch {
    // fall through to fetch
  }
  void fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: payload,
    keepalive: params.eventType === 'click',
  }).catch(() => {});
}

// ── Admin API ────────────────────────────────────────────────────────────────

export interface AdminAdsQuery {
  status?: string;
  placement?: string;
  advertiserId?: string;
  q?: string;
  page?: number;
  pageSize?: number;
}

export interface UploadedAdBanner {
  provider: 'imagekit';
  folder: string;
  fileId: string;
  filePath: string;
  url: string;
  size: number;
  width: number;
  height: number;
  mimeType: string;
}

export interface SaveAdvertisementPayload {
  advertiserId: string;
  title: string;
  description: string;
  adType: AdType;
  desktopBannerUrl: string;
  desktopBannerFileId?: string;
  desktopBannerFilePath?: string;
  desktopBannerWidth?: number;
  desktopBannerHeight?: number;
  mobileBannerUrl?: string;
  mobileBannerFileId?: string;
  mobileBannerFilePath?: string;
  mobileBannerWidth?: number;
  mobileBannerHeight?: number;
  destinationUrl?: string;
  placements: AdPlacement[];
  startAt: string;
  endAt: string;
  priority: number;
  displayOrder: number;
  initialStatus?: 'draft' | 'pending_review';
  agreedPriceMmk?: number;
  amountPaidMmk?: number;
  paymentMethod?: AdPaymentMethod | '';
  paymentDate?: string;
  paymentReference?: string;
  paymentStatus?: AdPaymentStatus;
  verifyPayment?: boolean;
  internalNotes?: string;
}

export interface SaveAdvertiserPayload {
  companyName: string;
  contactPerson?: string;
  phone?: string;
  email?: string;
  facebookUrl?: string;
  telegram?: string;
  viber?: string;
  internalNotes?: string;
}

async function getAuthHeaders(includeJsonContentType = true): Promise<Record<string, string>> {
  const { auth } = await import('../firebase');
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Please sign in as an administrator to manage advertisements.');
  }
  const token = await user.getIdToken();
  return {
    Authorization: `Bearer ${token}`,
    ...(includeJsonContentType ? { 'Content-Type': 'application/json' } : {}),
    ...getDeviceSessionHeaders(user.uid),
  };
}

async function safeApiFetch(path: string, init?: RequestInit): Promise<Response> {
  try {
    return await apiFetch(resolveApiUrl(path), init);
  } catch {
    throw new Error(
      'Unable to reach the Advertisement API. Please check your connection and try again.'
    );
  }
}

export async function parseJsonOrThrow<T>(res: Response, fallbackError: string): Promise<T> {
  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  const isJson = contentType.includes('application/json');
  const data = isJson
    ? ((await res.json().catch(() => ({}))) as T & { error?: string; code?: string })
    : ({} as T & { error?: string; code?: string });
  if (!res.ok) {
    checkResponseForDeviceRevocation(res.status, data);
    if (data?.error && typeof data.error === 'string') {
      throw new Error(data.error);
    }
    if (res.status === 401) {
      throw new Error('Your session has expired or requires authentication. Please sign in again.');
    }
    if (res.status === 403) {
      throw new Error('Administrator access is required to manage advertisements.');
    }
    if (res.status === 404) {
      throw new Error('Advertisement API endpoint was not found.');
    }
    if (res.status >= 500) {
      throw new Error(fallbackError || 'Advertisement server encountered an error. Please try again.');
    }
    throw new Error(fallbackError);
  }
  if (!isJson) {
    throw new Error(
      'Advertisement API is not available on this server environment. Deploy the Cloudflare API Worker to manage ads.'
    );
  }
  return data;
}

export async function fetchAdminAdsOverview(): Promise<{
  overview: AdOverviewMetrics;
  imageKitConfigured: boolean;
}> {
  const headers = await getAuthHeaders(false);
  const res = await safeApiFetch('/api/admin/ads/overview', { headers });
  const data = await parseJsonOrThrow<{
    overview?: AdOverviewMetrics;
    imageKitConfigured?: boolean;
  }>(res, 'Unable to load advertisement overview.');
  if (!data.overview) {
    throw new Error('Advertisement API returned an unexpected response.');
  }
  return {
    overview: data.overview,
    imageKitConfigured: Boolean(data.imageKitConfigured),
  };
}

export async function fetchAdminAds(query: AdminAdsQuery = {}): Promise<{
  items: Advertisement[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}> {
  const qs = new URLSearchParams();
  if (query.status && query.status !== 'all') qs.set('status', query.status);
  if (query.placement && query.placement !== 'all') qs.set('placement', query.placement);
  if (query.advertiserId) qs.set('advertiserId', query.advertiserId);
  if (query.q?.trim()) qs.set('q', query.q.trim());
  if (query.page) qs.set('page', String(query.page));
  if (query.pageSize) qs.set('pageSize', String(query.pageSize));
  const headers = await getAuthHeaders(false);
  const res = await safeApiFetch(`/api/admin/ads${qs.toString() ? `?${qs.toString()}` : ''}`, {
    headers,
  });
  const data = await parseJsonOrThrow<{
    items?: Advertisement[];
    total?: number;
    page?: number;
    pageSize?: number;
    totalPages?: number;
  }>(res, 'Unable to load advertisements.');
  return {
    items: Array.isArray(data.items) ? data.items : [],
    total: Number(data.total || 0),
    page: Number(data.page || 1),
    pageSize: Number(data.pageSize || 10),
    totalPages: Math.max(1, Number(data.totalPages || 1)),
  };
}

export async function fetchAdminAdDetail(adId: string): Promise<{
  advertisement: Advertisement;
  advertiser: Advertiser | null;
  stats: {
    impressions: number;
    clicks: number;
    ctr: number;
    byPlacement: { placement: AdPlacement; impressions: number; clicks: number; ctr: number }[];
    daily: { dateKey: string; impressions: number; clicks: number; placement: AdPlacement }[];
  };
}> {
  const headers = await getAuthHeaders(false);
  const res = await safeApiFetch(`/api/admin/ads/${encodeURIComponent(adId)}`, { headers });
  const data = await parseJsonOrThrow<{
    advertisement?: Advertisement;
    advertiser?: Advertiser | null;
    stats?: {
      impressions: number;
      clicks: number;
      ctr: number;
      byPlacement: { placement: AdPlacement; impressions: number; clicks: number; ctr: number }[];
      daily: { dateKey: string; impressions: number; clicks: number; placement: AdPlacement }[];
    };
  }>(res, 'Unable to load campaign details.');
  if (!data.advertisement || !data.stats) {
    throw new Error('Advertisement API returned an unexpected response.');
  }
  return {
    advertisement: data.advertisement,
    advertiser: data.advertiser ?? null,
    stats: data.stats,
  };
}

export async function createAdminAd(payload: SaveAdvertisementPayload): Promise<{
  advertisement: Advertisement;
  conflicts: AdOverlapConflict[];
}> {
  const headers = await getAuthHeaders(true);
  const res = await safeApiFetch('/api/admin/ads', {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
  const data = await parseJsonOrThrow<{
    advertisement?: Advertisement;
    conflicts?: AdOverlapConflict[];
  }>(res, 'Unable to create advertisement.');
  if (!data.advertisement) {
    throw new Error('Advertisement API returned an unexpected response.');
  }
  return {
    advertisement: data.advertisement,
    conflicts: Array.isArray(data.conflicts) ? data.conflicts : [],
  };
}

export async function updateAdminAd(
  adId: string,
  payload: Partial<SaveAdvertisementPayload>
): Promise<{
  advertisement: Advertisement;
  approvalReset: boolean;
  conflicts: AdOverlapConflict[];
}> {
  const headers = await getAuthHeaders(true);
  const res = await safeApiFetch(`/api/admin/ads/${encodeURIComponent(adId)}`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify(payload),
  });
  const data = await parseJsonOrThrow<{
    advertisement?: Advertisement;
    approvalReset?: boolean;
    conflicts?: AdOverlapConflict[];
  }>(res, 'Unable to update advertisement.');
  if (!data.advertisement) {
    throw new Error('Advertisement API returned an unexpected response.');
  }
  return {
    advertisement: data.advertisement,
    approvalReset: Boolean(data.approvalReset),
    conflicts: Array.isArray(data.conflicts) ? data.conflicts : [],
  };
}

export async function transitionAdminAd(
  adId: string,
  action: AdTransitionAction,
  rejectionReason?: string
): Promise<{
  advertisement: Advertisement;
  conflicts: AdOverlapConflict[];
}> {
  const headers = await getAuthHeaders(true);
  const res = await safeApiFetch(`/api/admin/ads/${encodeURIComponent(adId)}/action`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ action, rejectionReason }),
  });
  const data = await parseJsonOrThrow<{
    advertisement?: Advertisement;
    conflicts?: AdOverlapConflict[];
  }>(res, 'Unable to update campaign status.');
  if (!data.advertisement) {
    throw new Error('Advertisement API returned an unexpected response.');
  }
  return {
    advertisement: data.advertisement,
    conflicts: Array.isArray(data.conflicts) ? data.conflicts : [],
  };
}

export async function approveAdminAd(adId: string): Promise<{
  advertisement: Advertisement;
  conflicts: AdOverlapConflict[];
}> {
  const headers = await getAuthHeaders(true);
  const res = await safeApiFetch(`/api/admin/ads/${encodeURIComponent(adId)}/approve`, {
    method: 'POST',
    headers,
  });
  const data = await parseJsonOrThrow<{
    advertisement?: Advertisement;
    conflicts?: AdOverlapConflict[];
  }>(res, 'Unable to approve advertisement.');
  if (!data.advertisement) {
    throw new Error('Advertisement API returned an unexpected response.');
  }
  return {
    advertisement: data.advertisement,
    conflicts: Array.isArray(data.conflicts) ? data.conflicts : [],
  };
}

export async function publishAdminAd(adId: string): Promise<{
  advertisement: Advertisement;
  conflicts: AdOverlapConflict[];
}> {
  const headers = await getAuthHeaders(true);
  const res = await safeApiFetch(`/api/admin/ads/${encodeURIComponent(adId)}/publish`, {
    method: 'POST',
    headers,
  });
  const data = await parseJsonOrThrow<{
    advertisement?: Advertisement;
    conflicts?: AdOverlapConflict[];
  }>(res, 'Unable to publish advertisement.');
  if (!data.advertisement) {
    throw new Error('Advertisement API returned an unexpected response.');
  }
  return {
    advertisement: data.advertisement,
    conflicts: Array.isArray(data.conflicts) ? data.conflicts : [],
  };
}

export async function pauseAdminAd(adId: string): Promise<{
  advertisement: Advertisement;
  conflicts: AdOverlapConflict[];
}> {
  const headers = await getAuthHeaders(true);
  const res = await safeApiFetch(`/api/admin/ads/${encodeURIComponent(adId)}/pause`, {
    method: 'POST',
    headers,
  });
  const data = await parseJsonOrThrow<{
    advertisement?: Advertisement;
    conflicts?: AdOverlapConflict[];
  }>(res, 'Unable to pause advertisement.');
  if (!data.advertisement) {
    throw new Error('Advertisement API returned an unexpected response.');
  }
  return {
    advertisement: data.advertisement,
    conflicts: Array.isArray(data.conflicts) ? data.conflicts : [],
  };
}

export async function rejectAdminAd(
  adId: string,
  rejectionReason = ''
): Promise<{
  advertisement: Advertisement;
  conflicts: AdOverlapConflict[];
}> {
  const headers = await getAuthHeaders(true);
  const res = await safeApiFetch(`/api/admin/ads/${encodeURIComponent(adId)}/reject`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ rejectionReason }),
  });
  const data = await parseJsonOrThrow<{
    advertisement?: Advertisement;
    conflicts?: AdOverlapConflict[];
  }>(res, 'Unable to reject advertisement.');
  if (!data.advertisement) {
    throw new Error('Advertisement API returned an unexpected response.');
  }
  return {
    advertisement: data.advertisement,
    conflicts: Array.isArray(data.conflicts) ? data.conflicts : [],
  };
}

export async function updateAdminAdPayment(
  adId: string,
  payload: {
    agreedPriceMmk: number;
    amountPaidMmk: number;
    paymentMethod: AdPaymentMethod | '';
    paymentDate: string;
    paymentReference: string;
    paymentStatus: AdPaymentStatus;
    verifyPayment: boolean;
  }
): Promise<{
  advertisement: Advertisement;
  autoPaused: boolean;
  autoTransitionedTo: AdStatus | null;
}> {
  const headers = await getAuthHeaders(true);
  const res = await safeApiFetch(`/api/admin/ads/${encodeURIComponent(adId)}/payment`, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
  const data = await parseJsonOrThrow<{
    advertisement?: Advertisement;
    autoPaused?: boolean;
    autoTransitionedTo?: AdStatus | null;
  }>(res, 'Unable to update payment verification.');
  if (!data.advertisement) {
    throw new Error('Advertisement API returned an unexpected response.');
  }
  return {
    advertisement: data.advertisement,
    autoPaused: Boolean(data.autoPaused),
    autoTransitionedTo: data.autoTransitionedTo ?? null,
  };
}

export async function deleteAdminAd(adId: string): Promise<void> {
  const headers = await getAuthHeaders(false);
  const res = await safeApiFetch(`/api/admin/ads/${encodeURIComponent(adId)}`, {
    method: 'DELETE',
    headers,
  });
  await parseJsonOrThrow(res, 'Unable to delete advertisement.');
}

export async function uploadAdBannerImageKit(
  file: File,
  variant: 'desktop' | 'mobile'
): Promise<UploadedAdBanner> {
  const allowed = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'];
  if (!allowed.includes(file.type.toLowerCase()) && !/\.(jpe?g|png|webp)$/i.test(file.name)) {
    throw new Error('Only JPG, JPEG, PNG, and WebP banner images are supported.');
  }
  if (file.size > 5 * 1024 * 1024) {
    throw new Error('Banner image must be 5 MB or smaller.');
  }
  const form = new FormData();
  form.append('file', file);
  form.append('variant', variant);
  // Omit Content-Type so the browser attaches the multipart/form-data boundary automatically
  const headers = await getAuthHeaders(false);
  const res = await safeApiFetch('/api/admin/ads/upload-banner', {
    method: 'POST',
    headers,
    body: form,
  });
  return parseJsonOrThrow<UploadedAdBanner>(res, 'Unable to upload banner image to ImageKit.');
}

export async function fetchAdminAdvertisers(): Promise<Advertiser[]> {
  const headers = await getAuthHeaders(false);
  const res = await safeApiFetch('/api/admin/advertisers', { headers });
  const data = await parseJsonOrThrow<{ items?: Advertiser[] }>(res, 'Unable to load advertisers.');
  return Array.isArray(data.items) ? data.items : [];
}

export async function fetchAdminAdvertiserDetail(advertiserId: string): Promise<{
  advertiser: Advertiser;
  campaigns: Advertisement[];
}> {
  const headers = await getAuthHeaders(false);
  const res = await safeApiFetch(`/api/admin/advertisers/${encodeURIComponent(advertiserId)}`, {
    headers,
  });
  const data = await parseJsonOrThrow<{
    advertiser?: Advertiser;
    campaigns?: Advertisement[];
  }>(res, 'Unable to load advertiser profile.');
  if (!data.advertiser) {
    throw new Error('Advertisement API returned an unexpected response.');
  }
  return {
    advertiser: data.advertiser,
    campaigns: Array.isArray(data.campaigns) ? data.campaigns : [],
  };
}

export async function createAdminAdvertiser(payload: SaveAdvertiserPayload): Promise<Advertiser> {
  const headers = await getAuthHeaders(true);
  const res = await safeApiFetch('/api/admin/advertisers', {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
  const data = await parseJsonOrThrow<{ advertiser?: Advertiser }>(
    res,
    'Unable to create advertiser.'
  );
  if (!data.advertiser) {
    throw new Error('Advertisement API returned an unexpected response.');
  }
  return data.advertiser;
}

export async function updateAdminAdvertiser(
  advertiserId: string,
  payload: Partial<SaveAdvertiserPayload>
): Promise<Advertiser> {
  const headers = await getAuthHeaders(true);
  const res = await safeApiFetch(`/api/admin/advertisers/${encodeURIComponent(advertiserId)}`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify(payload),
  });
  const data = await parseJsonOrThrow<{ advertiser?: Advertiser }>(
    res,
    'Unable to update advertiser.'
  );
  if (!data.advertiser) {
    throw new Error('Advertisement API returned an unexpected response.');
  }
  return data.advertiser;
}

export async function deleteAdminAdvertiser(advertiserId: string): Promise<void> {
  const headers = await getAuthHeaders(false);
  const res = await safeApiFetch(`/api/admin/advertisers/${encodeURIComponent(advertiserId)}`, {
    method: 'DELETE',
    headers,
  });
  await parseJsonOrThrow(res, 'Unable to delete advertiser.');
}

export async function fetchAdminAdsAnalytics(params: {
  from?: string;
  to?: string;
  adId?: string;
  placement?: string;
} = {}): Promise<AdAnalyticsReport> {
  const qs = new URLSearchParams();
  if (params.from) qs.set('from', params.from);
  if (params.to) qs.set('to', params.to);
  if (params.adId) qs.set('adId', params.adId);
  if (params.placement && params.placement !== 'all') qs.set('placement', params.placement);
  const headers = await getAuthHeaders(false);
  const res = await safeApiFetch(
    `/api/admin/ads/analytics${qs.toString() ? `?${qs.toString()}` : ''}`,
    { headers }
  );
  const data = await parseJsonOrThrow<{ analytics?: AdAnalyticsReport }>(
    res,
    'Unable to load advertisement analytics.'
  );
  if (!data.analytics) {
    throw new Error('Advertisement API returned an unexpected response.');
  }
  return data.analytics;
}
