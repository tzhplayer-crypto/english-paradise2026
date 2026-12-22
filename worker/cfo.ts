import type { WorkerEnv } from './types.ts';
import {
  buildCfoCanonicalString,
  isAllowedAppsScriptUrl,
  sanitizeCfoError,
  type CfoConfigStatus,
  type CfoSendResult,
} from '../server/cfo.ts';
import {
  bytesToBase64,
  hmacSha256Hex,
  randomHex,
} from './paymentValidation.ts';
import {
  acquireInFlightLock,
  checkCfoSentDedupe,
  markCfoSentDedupe,
  releaseInFlightLock,
} from './stateClient.ts';

const CFO_FETCH_TIMEOUT_MS = 20_000;
const CFO_MAX_SCREENSHOT_BYTES = 5 * 1024 * 1024;
const CFO_RETRY_BACKOFF_MS = 800;
const ALLOWED_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);

export interface WorkerSendPaymentToCfoParams {
  subscriptionId: string;
  studentName: string;
  studentEmail: string;
  planId: string;
  planName: string;
  expectedAmount: number;
  currency: string;
  paymentDate: string;
  submittedAt: string;
  screenshotBytes: Uint8Array;
  screenshotFilename: string;
  screenshotMimeType: string;
  screenshotSha256: string;
}

function getRawCfoConfig(env: WorkerEnv): { url: string; secret: string; validUrl: boolean } {
  const url = (env.CFO_APPS_SCRIPT_URL || '').trim();
  const secret = (env.CFO_SHARED_SECRET || '').trim();
  return {
    url,
    secret,
    validUrl: isAllowedAppsScriptUrl(url),
  };
}

export function getCfoStatus(env: WorkerEnv, autoApprovalEnabled: boolean): CfoConfigStatus {
  const cfg = getRawCfoConfig(env);
  return {
    configured: Boolean(cfg.url && cfg.validUrl && cfg.secret),
    appsScriptUrlConfigured: Boolean(cfg.url),
    sharedSecretConfigured: Boolean(cfg.secret),
    validUrl: cfg.validUrl,
    autoApprovalEnabled,
  };
}

function cleanTextField(value: string | undefined, maxLen: number): string {
  if (!value) return '';
  return value.replace(/[\r\n\0]+/g, ' ').trim().slice(0, maxLen);
}

function isTransientStatus(status: number): boolean {
  return status === 502 || status === 503 || status === 504;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function buildSignedRequestBody(
  params: WorkerSendPaymentToCfoParams,
  secret: string
): Promise<string> {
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
  const nonce = randomHex(16);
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
  const signature = await hmacSha256Hex(secret, canonical);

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
    screenshotBase64: bytesToBase64(params.screenshotBytes),
    timestamp,
    nonce,
    signature,
  });
}

export async function sendPaymentToCfo(
  env: WorkerEnv,
  params: WorkerSendPaymentToCfoParams
): Promise<CfoSendResult> {
  const { url, secret, validUrl } = getRawCfoConfig(env);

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
  if (!params.screenshotBytes || params.screenshotBytes.byteLength === 0) {
    return {
      ok: false,
      status: 'failed',
      error: 'Payment screenshot buffer is empty.',
      retryable: false,
    };
  }
  if (params.screenshotBytes.byteLength > CFO_MAX_SCREENSHOT_BYTES) {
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
  const dedupeKeys = [`sub:${subId}`, ...(sha ? [`sha:${sha}`] : [])];

  const isDup = await checkCfoSentDedupe(env, dedupeKeys).catch(() => false);
  if (isDup) {
    return {
      ok: true,
      status: 'skipped',
      skipped: true,
      duplicate: true,
    };
  }

  const lockKey = `cfo-send:${subId}`;
  const acquired = await acquireInFlightLock(env, lockKey, 45_000).catch(() => true);
  if (!acquired) {
    return {
      ok: false,
      status: 'skipped',
      skipped: true,
      duplicate: true,
      error: 'CFO verification request is already in progress for this payment.',
      retryable: false,
    };
  }

  try {
    let lastError = 'CFO Apps Script verification request failed.';
    let lastStatus: number | undefined;
    let lastRetryable = true;

    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt > 0) await sleep(CFO_RETRY_BACKOFF_MS);
      const body = await buildSignedRequestBody(params, secret);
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
          parsed = rawText
            ? (JSON.parse(rawText) as { ok?: boolean; duplicate?: boolean; error?: string })
            : null;
        } catch {
          parsed = null;
        }

        if (response.ok && parsed?.ok === true) {
          await markCfoSentDedupe(env, dedupeKeys).catch(() => {});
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
        if (!lastRetryable) break;
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Network error calling CFO Apps Script.';
        lastError = sanitizeCfoError(msg, secret, url);
        lastStatus = undefined;
        lastRetryable = true;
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
    await releaseInFlightLock(env, lockKey).catch(() => {});
  }
}
