import crypto from 'node:crypto';
import { getEffectiveCfoAutoApprovalState } from './cfoAutoApproval.ts';

export interface CfoConfigStatus {
  configured: boolean;
  appsScriptUrlConfigured: boolean;
  sharedSecretConfigured: boolean;
  validUrl: boolean;
  autoApprovalEnabled: boolean;
}

export interface SendPaymentToCfoParams {
  subscriptionId: string;
  studentName: string;
  studentEmail: string;
  planId: string;
  planName: string;
  expectedAmount: number;
  currency: string;
  paymentDate: string;
  submittedAt: string;
  screenshotBuffer: Buffer;
  screenshotFilename: string;
  screenshotMimeType: string;
  screenshotSha256: string;
}

export interface CfoSendResult {
  ok: boolean;
  status: 'sent' | 'failed' | 'skipped';
  skipped?: boolean;
  duplicate?: boolean;
  httpStatus?: number;
  error?: string;
  retryable?: boolean;
}

const CFO_FETCH_TIMEOUT_MS = 20_000;
const CFO_MAX_SCREENSHOT_BYTES = 5 * 1024 * 1024;
const CFO_RETRY_BACKOFF_MS = 800;
const CFO_DEDUPE_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours (matches Apps Script CacheService max TTL)
const CFO_DEDUPE_MAX_ENTRIES = 2_000;

const ALLOWED_APPS_SCRIPT_HOSTS = new Set([
  'script.google.com',
  'script.googleusercontent.com',
]);

const ALLOWED_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);

const inFlightCfoIds = new Set<string>();
const recentlySentSubIds = new Map<string, number>();
const recentlySentShas = new Map<string, number>();

function pruneDedupeMap(map: Map<string, number>, now: number): void {
  if (map.size < CFO_DEDUPE_MAX_ENTRIES) return;
  for (const [key, expiresAt] of map.entries()) {
    if (expiresAt <= now) {
      map.delete(key);
    }
  }
  while (map.size >= CFO_DEDUPE_MAX_ENTRIES) {
    const oldestKey = map.keys().next().value;
    if (!oldestKey) break;
    map.delete(oldestKey);
  }
}

function getRawCfoConfig(): { url: string; secret: string; validUrl: boolean } {
  const url = (process.env.CFO_APPS_SCRIPT_URL || '').trim();
  const secret = (process.env.CFO_SHARED_SECRET || '').trim();
  return {
    url,
    secret,
    validUrl: isAllowedAppsScriptUrl(url),
  };
}

export function isAllowedAppsScriptUrl(rawUrl: string): boolean {
  if (!rawUrl) return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    return ALLOWED_APPS_SCRIPT_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

export function getCfoStatus(): CfoConfigStatus {
  const cfg = getRawCfoConfig();
  return {
    configured: Boolean(cfg.url && cfg.validUrl && cfg.secret),
    appsScriptUrlConfigured: Boolean(cfg.url),
    sharedSecretConfigured: Boolean(cfg.secret),
    validUrl: cfg.validUrl,
    autoApprovalEnabled: getEffectiveCfoAutoApprovalState().enabled,
  };
}

export function sanitizeCfoError(message: string, secret: string, appsScriptUrl: string): string {
  let clean = String(message || 'CFO verification request failed.');
  if (secret) {
    clean = clean.split(secret).join('[REDACTED]');
  }
  if (appsScriptUrl) {
    clean = clean.split(appsScriptUrl).join('[CFO_ENDPOINT]');
  }
  clean = clean.replace(/AKfycb[A-Za-z0-9_-]+/g, '[DEPLOYMENT_ID]');
  return clean.replace(/[\r\n]+/g, ' ').trim().slice(0, 320);
}

function cleanTextField(value: string | undefined, maxLen: number): string {
  if (!value) return '';
  return value.replace(/[\r\n\0]+/g, ' ').trim().slice(0, maxLen);
}

export function buildCfoCanonicalString(fields: {
  subscriptionId: string;
  studentEmail: string;
  planName: string;
  expectedAmount: number;
  currency: string;
  paymentDate: string;
  screenshotSha256: string;
  timestamp: number;
  nonce: string;
}): string {
  return [
    fields.subscriptionId,
    fields.studentEmail,
    fields.planName,
    String(fields.expectedAmount),
    fields.currency,
    fields.paymentDate,
    fields.screenshotSha256,
    String(fields.timestamp),
    fields.nonce,
  ].join('|');
}

export function signCfoCanonicalString(canonical: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(canonical, 'utf8').digest('hex');
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function buildSignedRequestBody(params: SendPaymentToCfoParams, secret: string): string {
  const subscriptionId = cleanTextField(params.subscriptionId, 128);
  const studentName = cleanTextField(params.studentName, 120);
  const studentEmail = cleanTextField(params.studentEmail, 200);
  const planId = cleanTextField(params.planId, 128);
  const planName = cleanTextField(params.planName, 100);
  const expectedAmount =
    Number.isFinite(params.expectedAmount) && params.expectedAmount >= 0
      ? Math.round(params.expectedAmount)
      : 0;
  const currency = cleanTextField(params.currency, 16) || 'MMK';
  const paymentDate = cleanTextField(params.paymentDate, 40);
  const submittedAt = cleanTextField(params.submittedAt, 64);
  const screenshotSha256 = cleanTextField(params.screenshotSha256, 64).toLowerCase();
  const screenshotFilename =
    cleanTextField(params.screenshotFilename, 180) || 'payment-screenshot.jpg';
  const screenshotMimeType = cleanTextField(params.screenshotMimeType, 80).toLowerCase();

  const timestamp = Date.now();
  const nonce = crypto.randomBytes(16).toString('hex');
  const canonical = buildCfoCanonicalString({
    subscriptionId,
    studentEmail,
    planName,
    expectedAmount,
    currency,
    paymentDate,
    screenshotSha256,
    timestamp,
    nonce,
  });
  const signature = signCfoCanonicalString(canonical, secret);

  return JSON.stringify({
    source: 'web_app',
    subscriptionId,
    studentName,
    studentEmail,
    planId,
    planName,
    expectedAmount,
    currency,
    paymentDate,
    submittedAt,
    screenshotSha256,
    screenshotMimeType,
    screenshotFilename,
    screenshotBase64: params.screenshotBuffer.toString('base64'),
    timestamp,
    nonce,
    signature,
  });
}

function isTransientStatus(status: number): boolean {
  return status === 502 || status === 503 || status === 504;
}

export async function sendPaymentToCfo(params: SendPaymentToCfoParams): Promise<CfoSendResult> {
  const { url, secret, validUrl } = getRawCfoConfig();

  if (!url || !secret) {
    return {
      ok: false,
      status: 'skipped',
      skipped: true,
      error: 'CFO Apps Script integration is not configured.',
      retryable: false,
    };
  }

  if (!validUrl) {
    return {
      ok: false,
      status: 'failed',
      error: 'CFO_APPS_SCRIPT_URL must be a valid HTTPS Google Apps Script URL.',
      retryable: false,
    };
  }

  if (!params.screenshotBuffer || params.screenshotBuffer.length === 0) {
    return {
      ok: false,
      status: 'failed',
      error: 'Payment screenshot buffer is empty.',
      retryable: false,
    };
  }

  if (params.screenshotBuffer.length > CFO_MAX_SCREENSHOT_BYTES) {
    return {
      ok: false,
      status: 'failed',
      error: 'Payment screenshot exceeds the 5 MB limit for CFO verification.',
      retryable: false,
    };
  }

  const normalizedMime = (params.screenshotMimeType || '').toLowerCase();
  if (!ALLOWED_IMAGE_MIMES.has(normalizedMime)) {
    return {
      ok: false,
      status: 'failed',
      error: 'Unsupported image MIME type for CFO verification.',
      retryable: false,
    };
  }

  const subId = cleanTextField(params.subscriptionId, 128);
  const sha = cleanTextField(params.screenshotSha256, 64).toLowerCase();
  const now = Date.now();

  if (inFlightCfoIds.has(subId)) {
    return {
      ok: false,
      status: 'skipped',
      skipped: true,
      duplicate: true,
      error: 'CFO verification request is already in progress for this payment.',
      retryable: false,
    };
  }

  const subExp = recentlySentSubIds.get(subId);
  const shaExp = sha ? recentlySentShas.get(sha) : undefined;
  if ((subExp && subExp > now) || (shaExp && shaExp > now)) {
    return {
      ok: true,
      status: 'skipped',
      skipped: true,
      duplicate: true,
    };
  }

  inFlightCfoIds.add(subId);
  try {
    // At most 2 attempts: initial call + 1 retry only for transient 502/503/504 responses.
    // Reuses the same subscriptionId and screenshotSha256 so Apps Script deduplicates safely.
    let lastError = 'CFO Apps Script verification request failed.';
    let lastStatus: number | undefined;
    let lastRetryable = true;

    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt > 0) {
        await sleep(CFO_RETRY_BACKOFF_MS);
      }

      const body = buildSignedRequestBody(params, secret);
      try {
        const response = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body,
          redirect: 'follow',
          signal: AbortSignal.timeout(CFO_FETCH_TIMEOUT_MS),
        });

        lastStatus = response.status;
        const rawText = await response.text().catch(() => '');
        let parsed: { ok?: boolean; duplicate?: boolean; error?: string } | null = null;
        try {
          parsed = rawText ? (JSON.parse(rawText) as { ok?: boolean; duplicate?: boolean; error?: string }) : null;
        } catch {
          parsed = null;
        }

        if (response.ok && parsed?.ok === true) {
          const expiresAt = Date.now() + CFO_DEDUPE_TTL_MS;
          pruneDedupeMap(recentlySentSubIds, Date.now());
          recentlySentSubIds.set(subId, expiresAt);
          if (sha) {
            pruneDedupeMap(recentlySentShas, Date.now());
            recentlySentShas.set(sha, expiresAt);
          }
          return {
            ok: true,
            status: 'sent',
            duplicate: Boolean(parsed.duplicate),
            httpStatus: response.status,
          };
        }

        const errDetail =
          parsed?.error ||
          (response.ok
            ? 'Apps Script returned an unexpected response (missing ok: true).'
            : `HTTP ${response.status}`);
        lastError = sanitizeCfoError(errDetail, secret, url);
        lastRetryable = isTransientStatus(response.status);

        if (!lastRetryable) {
          break;
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Network error calling CFO Apps Script.';
        lastError = sanitizeCfoError(msg, secret, url);
        lastStatus = undefined;
        lastRetryable = true;
        // Do not auto-retry timeouts/aborts because Apps Script may already be processing the request.
        break;
      }
    }

    return {
      ok: false,
      status: 'failed',
      httpStatus: lastStatus,
      error: lastError,
      retryable: lastRetryable,
    };
  } finally {
    inFlightCfoIds.delete(subId);
  }
}
