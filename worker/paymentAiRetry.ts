import {
  getWorkerAdminEmail,
  HttpError,
  isValidFirestoreId,
  type WorkerEnv,
} from './types.ts';
import {
  hasServiceAccountSecret,
  mintServiceAccountFirestoreToken,
} from './firebaseAuth.ts';
import {
  fromFirestoreDoc,
  fsCommit,
  fsGetDoc,
  fsGetRawDocWithMeta,
  fsListAllRawDocs,
  fsQueryDocsByField,
} from './firestoreClient.ts';
import {
  downloadPrivateImageKitFile,
  isImageKitConfigured,
  sanitizeImageKitError,
} from './imagekit.ts';
import {
  acquireInFlightLock,
  commitProcessedTxAtomic,
  releaseInFlightLock,
  releaseProcessedTxAtomic,
  reserveProcessedTxAtomic,
} from './stateClient.ts';
import {
  isGeminiOcrAutoApprovalEnabled,
  sanitizeOcrError,
  verifyPaymentScreenshotWithGemini,
  type PaymentOcrResult,
} from './paymentOcr.ts';
import { buildMembershipDecisionWrites } from '../server/membershipDecision.ts';
import { DEFAULT_MEMBERSHIP_PLANS } from '../src/data/defaultSeed.ts';
import type {
  MembershipPlan,
  MembershipSubscription,
  SiteSettings,
  UserProfile,
} from '../src/types.ts';
import {
  normalizePaymentMethodId,
  resolvePaymentMethodsMap,
} from '../src/utils/paymentMethods.ts';

export type PaymentAiRetryStatus =
  | 'waiting_retry'
  | 'processing'
  | 'succeeded'
  | 'manual_review_required'
  | 'permanent_error';

export type PaymentAiErrorCategory =
  | 'rate_limit'
  | 'quota_exhausted'
  | 'transient_server'
  | 'network_timeout'
  | 'auth_error'
  | 'billing_error'
  | 'invalid_request';

export interface PaymentAiRetryJob {
  id: string;
  paymentId: string;
  userId?: string;
  status: PaymentAiRetryStatus;
  retryCount: number;
  maxRetries: number;
  errorCategory: PaymentAiErrorCategory;
  lastHttpStatus?: number | null;
  lastErrorCode: string;
  lastErrorMessage: string;
  nextRetryAt: string | null;
  processingStartedAt: string | null;
  completedAt: string | null;
  alertedAdmin?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ClassifiedPaymentAiError {
  category: PaymentAiErrorCategory;
  code: string;
  sanitizedMessage: string;
  httpStatus: number | null;
  retryable: boolean;
  notifyAdmin: boolean;
  retryAfterMs: number | null;
}

export const DEFAULT_BACKOFF_SCHEDULE_MS = [
  60 * 1000, // Retry 1: 1 minute
  5 * 60 * 1000, // Retry 2: 5 minutes
  15 * 60 * 1000, // Retry 3: 15 minutes
  60 * 60 * 1000, // Retry 4: 1 hour
  2 * 60 * 60 * 1000, // Retry 5+: 2 hours
];
export const DEFAULT_QUOTA_RETRY_MS = 6 * 60 * 60 * 1000; // 6 hours for daily/monthly quota exhaustion
export const DEFAULT_MAX_TEMP_RETRIES = 5;
export const DEFAULT_MAX_QUOTA_RETRIES = 8;
export const DEFAULT_STUCK_LEASE_MS = 3 * 60 * 1000; // 3 minutes
const MIN_RETRY_AFTER_MS = 30 * 1000;
const MAX_RETRY_AFTER_MS = 24 * 60 * 60 * 1000;
const CRON_MAX_JOBS_PER_TICK = 5;

export function getRetryJobId(paymentId: string): string {
  const safe = String(paymentId || '').trim().replace(/[^a-zA-Z0-9_-]/g, '_');
  return `pair_${safe}`.slice(0, 120);
}

/**
 * Returns true only when the payment proof is durably stored in private ImageKit
 * so a background retry can safely download it later (no Cloudflare R2 used).
 */
export function hasDurablePaymentProof(storageFilePath?: string | null): boolean {
  const trimmed = String(storageFilePath || '').trim();
  return (
    trimmed.startsWith('/eclub4u/payment-proofs/') &&
    !trimmed.includes('..') &&
    trimmed.length > '/eclub4u/payment-proofs/'.length
  );
}

/**
 * Converts an unexpected thrown OCR exception into a structured `PaymentOcrResult`
 * so it flows through the exact same error classifier (permanent vs retryable).
 */
export function buildUnexpectedOcrFailureResult(
  err: unknown,
  secrets: Array<string | undefined> = [],
  model = 'gemini-helium'
): PaymentOcrResult {
  const rawMsg = err instanceof Error ? err.message : String(err || 'Unexpected OCR error.');
  const safeMsg = sanitizeOcrError(rawMsg, secrets)
    .replace(/\bAIza[0-9A-Za-z_-]{10,}\b/g, '[redacted-key]')
    .slice(0, 260);
  const statusMatch =
    (err as { status?: unknown; httpStatus?: unknown } | null)?.status ??
    (err as { status?: unknown; httpStatus?: unknown } | null)?.httpStatus ??
    null;
  const httpStatus =
    typeof statusMatch === 'number' && Number.isFinite(statusMatch) && statusMatch >= 100
      ? Math.floor(statusMatch)
      : (() => {
          const m = safeMsg.match(/\bHTTP\s+(\d{3})\b/i);
          return m ? Number(m[1]) : null;
        })();
  const isTimeout = /timed?\s*out|timeout|abort/i.test(safeMsg);
  const isNetwork = /network|fetch failed|econnreset|socket|dns|connection/i.test(safeMsg);

  return {
    status: 'failed',
    provider: 'gemini',
    model,
    receiverName: null,
    receiverPhone: null,
    phoneMatchMode: 'none',
    amount: null,
    currency: null,
    transactionId: null,
    transactionDate: null,
    dateValidation: {
      valid: false,
      status: 'missing',
      parsedIso: null,
      reason: 'Payment date was not extracted.',
    },
    confidence: 'low',
    matches: {
      receiverName: false,
      receiverPhone: false,
      amount: false,
      currency: false,
      paymentDate: false,
    },
    approved: false,
    reason: safeMsg || 'Unexpected Gemini OCR error. Manual review required.',
    processedAt: new Date().toISOString(),
    httpStatus,
    providerErrorStatus: isTimeout ? 'TIMEOUT' : isNetwork ? 'NETWORK_ERROR' : 'UNEXPECTED_ERROR',
    providerErrorMessage: safeMsg,
  };
}

export function getRetryConfig(env: WorkerEnv) {
  let backoffScheduleMs = DEFAULT_BACKOFF_SCHEDULE_MS;
  const rawBackoff = (env.PAYMENT_AI_RETRY_BACKOFF_MS || '').trim();
  if (rawBackoff) {
    const parsed = rawBackoff
      .split(',')
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isFinite(n) && n >= 1000);
    if (parsed.length > 0) backoffScheduleMs = parsed;
  }

  const rawQuotaMs = Number(env.PAYMENT_AI_QUOTA_RETRY_MS || '');
  const quotaRetryMs =
    Number.isFinite(rawQuotaMs) && rawQuotaMs >= 60_000
      ? rawQuotaMs
      : DEFAULT_QUOTA_RETRY_MS;

  const rawMaxRetries = Number(env.PAYMENT_AI_MAX_RETRIES || '');
  const maxTempRetries =
    Number.isFinite(rawMaxRetries) && rawMaxRetries >= 1 && rawMaxRetries <= 20
      ? Math.floor(rawMaxRetries)
      : DEFAULT_MAX_TEMP_RETRIES;

  const rawLeaseMs = Number(env.PAYMENT_AI_STUCK_LEASE_MS || '');
  const stuckLeaseMs =
    Number.isFinite(rawLeaseMs) && rawLeaseMs >= 30_000
      ? Math.floor(rawLeaseMs)
      : DEFAULT_STUCK_LEASE_MS;

  return {
    backoffScheduleMs,
    quotaRetryMs,
    maxTempRetries,
    maxQuotaRetries: Math.max(DEFAULT_MAX_QUOTA_RETRIES, maxTempRetries),
    stuckLeaseMs,
  };
}

/**
 * Parses an HTTP Retry-After header (either delta-seconds or HTTP-date).
 */
export function parseRetryAfterMs(
  headerValue: string | null | undefined,
  nowMs = Date.now()
): number | null {
  if (!headerValue) return null;
  const trimmed = headerValue.trim();
  if (!trimmed) return null;
  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed);
    if (!Number.isFinite(seconds) || seconds <= 0) return null;
    return Math.min(MAX_RETRY_AFTER_MS, Math.max(MIN_RETRY_AFTER_MS, Math.ceil(seconds * 1000)));
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    const delta = dateMs - nowMs;
    if (delta <= 0) return MIN_RETRY_AFTER_MS;
    return Math.min(MAX_RETRY_AFTER_MS, Math.max(MIN_RETRY_AFTER_MS, delta));
  }
  return null;
}

/**
 * Classifies Gemini OCR / payment AI failures into retryable vs permanent categories.
 * Never exposes secrets or raw credentials in sanitizedMessage.
 */
export function classifyPaymentAiError(
  ocrResult: Pick<
    PaymentOcrResult,
    'reason' | 'httpStatus' | 'retryAfterHeader' | 'providerErrorStatus' | 'providerErrorMessage'
  >,
  secrets: Array<string | undefined> = [],
  nowMs = Date.now()
): ClassifiedPaymentAiError {
  const httpStatus =
    typeof ocrResult.httpStatus === 'number' && Number.isFinite(ocrResult.httpStatus)
      ? ocrResult.httpStatus
      : null;
  const providerStatus = (ocrResult.providerErrorStatus || '').trim().toUpperCase();
  const providerMsg = (ocrResult.providerErrorMessage || '').trim();
  const reason = (ocrResult.reason || '').trim();
  const combined = `${providerStatus} ${providerMsg} ${reason}`.toLowerCase();
  const retryAfterMs = parseRetryAfterMs(ocrResult.retryAfterHeader, nowMs);

  const sanitize = (msg: string) =>
    sanitizeOcrError(msg, secrets)
      .replace(/\bAIza[0-9A-Za-z_-]{10,}\b/g, '[redacted-key]')
      .slice(0, 320);

  // 1. Billing disabled / spending limit reached
  if (
    httpStatus === 402 ||
    /billing[_\s-]?(disabled|not[_\s-]?enabled|required|limit)|spending[_\s-]?limit|account[_\s-]?delinquent|prepayment/i.test(
      combined
    )
  ) {
    return {
      category: 'billing_error',
      code: httpStatus ? `HTTP_${httpStatus}_BILLING` : 'BILLING_DISABLED',
      sanitizedMessage: sanitize(
        providerMsg || 'AI provider billing is disabled or spending limit reached. Admin action required.'
      ),
      httpStatus,
      retryable: false,
      notifyAdmin: true,
      retryAfterMs: null,
    };
  }

  // 2. Invalid API key / authentication / permission failure
  if (
    httpStatus === 401 ||
    httpStatus === 403 ||
    /api[_\s-]?key[_\s-]?(invalid|expired|missing|not[_\s-]?valid)|unauthenticated|permission[_\s-]?denied/i.test(
      combined
    )
  ) {
    return {
      category: 'auth_error',
      code: httpStatus ? `HTTP_${httpStatus}_AUTH` : 'API_KEY_INVALID',
      sanitizedMessage: sanitize(
        'AI provider authentication failed. Check server API key configuration.'
      ),
      httpStatus,
      retryable: false,
      notifyAdmin: true,
      retryAfterMs: null,
    };
  }

  // 3. HTTP 429 — distinguish daily/monthly quota exhaustion from temporary rate limit
  if (httpStatus === 429 || /resource_exhausted|quota exceeded|rate limit/i.test(combined)) {
    const isLongQuota =
      /per[_\s-]?day|daily|per[_\s-]?month|monthly|free[_\s-]?tier[_\s-]?requests[_\s-]?per[_\s-]?day|requestsperday|tokensperday|quota[_\s-]?exceeded.*day/i.test(
        combined
      );
    if (isLongQuota) {
      return {
        category: 'quota_exhausted',
        code: 'HTTP_429_QUOTA_EXHAUSTED',
        sanitizedMessage: sanitize(
          providerMsg || 'AI daily/monthly quota exhausted. Scheduled for controlled retry.'
        ),
        httpStatus: httpStatus ?? 429,
        retryable: true,
        notifyAdmin: false,
        retryAfterMs,
      };
    }
    return {
      category: 'rate_limit',
      code: 'HTTP_429_RATE_LIMIT',
      sanitizedMessage: sanitize(
        providerMsg || 'Temporary AI rate limit (HTTP 429). Scheduled for automatic retry.'
      ),
      httpStatus: httpStatus ?? 429,
      retryable: true,
      notifyAdmin: false,
      retryAfterMs,
    };
  }

  // 4. Transient upstream server errors (500, 502, 503, 504)
  if (httpStatus !== null && [500, 502, 503, 504].includes(httpStatus)) {
    return {
      category: 'transient_server',
      code: `HTTP_${httpStatus}`,
      sanitizedMessage: sanitize(
        providerMsg || `AI provider temporarily unavailable (HTTP ${httpStatus}).`
      ),
      httpStatus,
      retryable: true,
      notifyAdmin: false,
      retryAfterMs,
    };
  }

  // 5. Network timeout / temporary connection failure
  if (
    httpStatus === null &&
    (providerStatus === 'TIMEOUT' ||
      providerStatus === 'NETWORK_ERROR' ||
      /timed?\s*out|timeout|abort|network|econnreset|socket|fetch failed|dns|connection/i.test(
        combined
      ))
  ) {
    return {
      category: 'network_timeout',
      code: providerStatus === 'TIMEOUT' ? 'REQUEST_TIMEOUT' : 'NETWORK_FAILURE',
      sanitizedMessage: sanitize(
        providerMsg || reason || 'Network timeout contacting AI verification service.'
      ),
      httpStatus: null,
      retryable: true,
      notifyAdmin: false,
      retryAfterMs: null,
    };
  }

  // 6. Invalid request / unsupported input / non-retryable client errors (400, 404, 413, 415, 422, unreadable JSON)
  return {
    category: 'invalid_request',
    code: httpStatus ? `HTTP_${httpStatus}_INVALID` : 'INVALID_INPUT',
    sanitizedMessage: sanitize(
      providerMsg || reason || 'AI request could not be processed automatically. Manual review required.'
    ),
    httpStatus,
    retryable: false,
    notifyAdmin: false,
    retryAfterMs: null,
  };
}

/**
 * Computes the next retry delay in milliseconds.
 * `attemptNumber` is 1-based (1 = first scheduled retry after initial failure).
 */
export function computeNextRetryDelayMs(
  classified: ClassifiedPaymentAiError,
  attemptNumber: number,
  env: WorkerEnv
): number {
  const cfg = getRetryConfig(env);
  if (classified.category === 'quota_exhausted') {
    const baseQuotaMs = cfg.quotaRetryMs;
    const scale = attemptNumber <= 2 ? 1 : 2;
    const computed = Math.min(MAX_RETRY_AFTER_MS, baseQuotaMs * scale);
    return classified.retryAfterMs !== null
      ? Math.max(computed, classified.retryAfterMs)
      : computed;
  }

  const idx = Math.max(0, Math.min(cfg.backoffScheduleMs.length - 1, attemptNumber - 1));
  const scheduleDelay = cfg.backoffScheduleMs[idx] ?? DEFAULT_BACKOFF_SCHEDULE_MS[0];
  if (classified.retryAfterMs !== null) {
    return Math.max(scheduleDelay, classified.retryAfterMs);
  }
  return scheduleDelay;
}

/**
 * Writes an admin alert notification for permanent AI auth/billing failures.
 * Never throws; deduplicated by job flag / deterministic notification ID.
 */
async function sendPermanentAiErrorAdminAlert(
  env: WorkerEnv,
  token: string,
  job: PaymentAiRetryJob,
  classified: ClassifiedPaymentAiError
): Promise<void> {
  try {
    const alertLock = `ai_alert:${classified.category}:${new Date().toISOString().slice(0, 13)}`; // At most 1 alert per hour per category
    if (!(await acquireInFlightLock(env, alertLock, 60 * 60 * 1000).catch(() => false))) {
      return;
    }

    const adminEmail = getWorkerAdminEmail(env);
    const adminUsers = await fsQueryDocsByField<UserProfile>(
      env,
      'users',
      'email',
      adminEmail,
      token,
      3
    ).catch(() => []);

    const title =
      classified.category === 'billing_error'
        ? 'Payment AI Alert: Billing Limit or Disabled'
        : 'Payment AI Alert: API Authentication Failed';
    const message = `Automatic payment verification paused (${classified.code}) for payment ${job.paymentId}. ${classified.sanitizedMessage} Payments remain safely in Pending / Manual Review.`;

    const seenAdminUids = new Set<string>();
    const uniqueAdmins = adminUsers.filter((admin) => {
      if (!admin?.uid || !isValidFirestoreId(admin.uid) || seenAdminUids.has(admin.uid)) {
        return false;
      }
      seenAdminUids.add(admin.uid);
      return true;
    });

    const writes = uniqueAdmins.map((admin) => {
      const docId = `ai_err_${classified.category}_${job.paymentId}_${admin.uid.slice(0, 8)}`.slice(0, 120);
      return {
        collection: 'notifications',
        docId,
        fields: {
          id: docId,
          type: 'announcement',
          title: title.slice(0, 160),
          message: message.slice(0, 2000),
          targetType: 'user',
          targetUserId: admin.uid,
          actionRoute: '/admin',
          createdBy: 'system:payment-ai',
        },
        serverTimestampFields: ['createdAt'],
        mustExist: false,
      };
    });

    if (writes.length > 0) {
      await fsCommit(env, writes, token).catch(() => {});
    }
  } catch {
    // Non-fatal alert failure
  }
}

async function resolveRetryFirestoreToken(
  env: WorkerEnv,
  fallbackToken?: string
): Promise<string | null> {
  if (hasServiceAccountSecret(env)) {
    return mintServiceAccountFirestoreToken(env).catch(() => fallbackToken || null);
  }
  return fallbackToken || null;
}

/**
 * Records a non-retryable `manual_review_required` entry when the payment screenshot
 * could not be stored in private ImageKit. NEVER schedules an automatic retry.
 */
export async function recordPaymentAiProofUnavailable(
  env: WorkerEnv,
  params: {
    paymentId: string;
    userId?: string;
    reason?: string;
    errorCode?: 'IMAGEKIT_UPLOAD_FAILED' | 'PROOF_UNAVAILABLE';
    firestoreToken?: string;
    nowMs?: number;
  }
): Promise<PaymentAiRetryJob | null> {
  const token = await resolveRetryFirestoreToken(env, params.firestoreToken);
  if (!token || !isValidFirestoreId(params.paymentId)) return null;

  const nowMs = params.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const jobId = getRetryJobId(params.paymentId);
  const secrets = [
    env.GEMINI_API_KEY,
    env.IMAGEKIT_PRIVATE_KEY,
    env.IMAGEKIT_PUBLIC_KEY,
    env.IMAGEKIT_URL_ENDPOINT,
  ];
  const safeReason = sanitizeOcrError(
    params.reason ||
      'Payment screenshot could not be stored in private ImageKit. Review via Telegram notification or request resubmission.',
    secrets
  ).slice(0, 320);

  const job: PaymentAiRetryJob = {
    id: jobId,
    paymentId: params.paymentId,
    ...(params.userId ? { userId: params.userId } : {}),
    status: 'manual_review_required',
    retryCount: 0,
    maxRetries: 0,
    errorCategory: 'invalid_request',
    lastHttpStatus: null,
    lastErrorCode: params.errorCode || 'IMAGEKIT_UPLOAD_FAILED',
    lastErrorMessage: safeReason,
    nextRetryAt: null,
    processingStartedAt: null,
    completedAt: nowIso,
    alertedAdmin: false,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  await fsCommit(
    env,
    [
      {
        collection: 'paymentAiRetryJobs',
        docId: jobId,
        fields: { ...job },
      },
    ],
    token
  );
  return job;
}

/**
 * Enqueues or updates a durable retry job in `paymentAiRetryJobs` after a failed Gemini OCR attempt.
 * Keeps payments in Pending / Manual Review — NEVER auto-approves or auto-rejects on errors,
 * and NEVER schedules a retry if the payment proof is not durably available in private ImageKit.
 */
export async function recordPaymentAiFailure(
  env: WorkerEnv,
  params: {
    paymentId: string;
    userId?: string;
    ocrResult: PaymentOcrResult;
    proofAvailable?: boolean;
    screenshotStorageFilePath?: string | null;
    firestoreToken?: string;
    nowMs?: number;
  }
): Promise<PaymentAiRetryJob | null> {
  const token = await resolveRetryFirestoreToken(env, params.firestoreToken);
  if (!token || !isValidFirestoreId(params.paymentId)) return null;

  // Hard guard: never enqueue a background OCR retry without a durable private ImageKit proof.
  const proofExplicitlyUnavailable = params.proofAvailable === false;
  const pathProvidedAndInvalid =
    params.screenshotStorageFilePath !== undefined &&
    !hasDurablePaymentProof(params.screenshotStorageFilePath);
  if (proofExplicitlyUnavailable || pathProvidedAndInvalid) {
    return recordPaymentAiProofUnavailable(env, {
      paymentId: params.paymentId,
      userId: params.userId,
      errorCode: 'PROOF_UNAVAILABLE',
      reason:
        'Payment proof is not available in private ImageKit, so automatic AI retry was skipped. Manual review required.',
      firestoreToken: token,
      nowMs: params.nowMs,
    });
  }

  const nowMs = params.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const cfg = getRetryConfig(env);
  const secrets = [
    env.GEMINI_API_KEY,
    env.IMAGEKIT_PRIVATE_KEY,
    env.IMAGEKIT_PUBLIC_KEY,
    env.IMAGEKIT_URL_ENDPOINT,
  ];
  const classified = classifyPaymentAiError(params.ocrResult, secrets, nowMs);
  const jobId = getRetryJobId(params.paymentId);

  const existing = await fsGetDoc<PaymentAiRetryJob>(
    env,
    'paymentAiRetryJobs',
    jobId,
    token
  ).catch(() => null);

  const prevCount = existing ? Math.max(0, Number(existing.retryCount || 0)) : 0;
  const maxRetries =
    classified.category === 'quota_exhausted' ? cfg.maxQuotaRetries : cfg.maxTempRetries;

  let status: PaymentAiRetryStatus;
  let nextRetryAt: string | null = null;
  let completedAt: string | null = null;

  if (!classified.retryable) {
    status = classified.notifyAdmin ? 'permanent_error' : 'manual_review_required';
    completedAt = nowIso;
  } else if (prevCount >= maxRetries) {
    status = 'manual_review_required';
    completedAt = nowIso;
  } else {
    status = 'waiting_retry';
    const delayMs = computeNextRetryDelayMs(classified, prevCount + 1, env);
    nextRetryAt = new Date(nowMs + delayMs).toISOString();
  }

  const job: PaymentAiRetryJob = {
    id: jobId,
    paymentId: params.paymentId,
    ...(params.userId || existing?.userId ? { userId: params.userId || existing?.userId } : {}),
    status,
    retryCount: prevCount,
    maxRetries,
    errorCategory: classified.category,
    lastHttpStatus: classified.httpStatus,
    lastErrorCode: classified.code,
    lastErrorMessage: classified.sanitizedMessage,
    nextRetryAt,
    processingStartedAt: null,
    completedAt,
    alertedAdmin: Boolean(existing?.alertedAdmin || classified.notifyAdmin),
    createdAt: existing?.createdAt || nowIso,
    updatedAt: nowIso,
  };

  await fsCommit(
    env,
    [
      {
        collection: 'paymentAiRetryJobs',
        docId: jobId,
        fields: { ...job },
      },
    ],
    token
  );

  if (classified.notifyAdmin && !existing?.alertedAdmin) {
    await sendPermanentAiErrorAdminAlert(env, token, job, classified);
  }

  return job;
}

/**
 * Checks whether a job is currently eligible for processing, including stuck `processing` recovery.
 */
export function isRetryJobDue(
  job: PaymentAiRetryJob,
  nowMs: number,
  stuckLeaseMs = DEFAULT_STUCK_LEASE_MS
): boolean {
  if (job.status === 'waiting_retry') {
    if (!job.nextRetryAt) return true;
    const dueMs = Date.parse(job.nextRetryAt);
    return !Number.isFinite(dueMs) || dueMs <= nowMs;
  }
  if (job.status === 'processing') {
    if (!job.processingStartedAt) return true;
    const startedMs = Date.parse(job.processingStartedAt);
    return !Number.isFinite(startedMs) || nowMs - startedMs >= stuckLeaseMs;
  }
  return false;
}

export interface ProcessRetryJobOutcome {
  jobId: string;
  paymentId: string;
  status: PaymentAiRetryStatus;
  autoApproved: boolean;
  reason: string;
}

/**
 * Executes a single retry job safely using:
 *  - Per-job Durable Object lock (prevents concurrent processing)
 *  - Authoritative Firestore payment record (no duplicate payment creation)
 *  - Private ImageKit screenshot retrieval (no Cloudflare R2)
 *  - Duplicate TX ID protection & optimistic concurrency commit on auto-approval
 */
export async function processPaymentAiRetryJob(
  env: WorkerEnv,
  jobId: string,
  options?: { forceManual?: boolean; nowMs?: number }
): Promise<ProcessRetryJobOutcome> {
  const token = await resolveRetryFirestoreToken(env);
  if (!token) {
    throw new HttpError(
      503,
      'Server Firestore service account is not configured for background payment retries.'
    );
  }

  const lockKey = `pair_lock:${jobId}`;
  const locked = await acquireInFlightLock(env, lockKey, 120_000).catch(() => false);
  if (!locked) {
    return {
      jobId,
      paymentId: jobId.replace(/^pair_/, ''),
      status: 'processing',
      autoApproved: false,
      reason: 'Job is already being processed.',
    };
  }

  const nowMs = options?.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const cfg = getRetryConfig(env);
  const secrets = [
    env.GEMINI_API_KEY,
    env.IMAGEKIT_PRIVATE_KEY,
    env.IMAGEKIT_PUBLIC_KEY,
    env.IMAGEKIT_URL_ENDPOINT,
  ];

  try {
    const job = await fsGetDoc<PaymentAiRetryJob>(env, 'paymentAiRetryJobs', jobId, token);
    if (!job) {
      throw new HttpError(404, 'Payment AI retry job not found.');
    }

    if (job.status === 'succeeded') {
      return {
        jobId,
        paymentId: job.paymentId,
        status: 'succeeded',
        autoApproved: false,
        reason: 'Job already completed successfully.',
      };
    }

    if (
      job.lastErrorCode === 'IMAGEKIT_UPLOAD_FAILED' ||
      job.lastErrorCode === 'PROOF_UNAVAILABLE'
    ) {
      return {
        jobId,
        paymentId: job.paymentId,
        status: 'manual_review_required',
        autoApproved: false,
        reason:
          'Payment screenshot is not available in private ImageKit. Review via Telegram or ask the student to re-upload.',
      };
    }

    if (!options?.forceManual && !isRetryJobDue(job, nowMs, cfg.stuckLeaseMs)) {
      return {
        jobId,
        paymentId: job.paymentId,
        status: job.status,
        autoApproved: false,
        reason: 'Job is not due yet.',
      };
    }

    if (!isGeminiOcrAutoApprovalEnabled(env)) {
      await fsCommit(
        env,
        [
          {
            collection: 'paymentAiRetryJobs',
            docId: jobId,
            fields: {
              status: 'manual_review_required',
              lastErrorCode: 'OCR_DISABLED',
              lastErrorMessage: 'Gemini OCR auto-approval is currently disabled. Review manually.',
              nextRetryAt: null,
              processingStartedAt: null,
              completedAt: nowIso,
              updatedAt: nowIso,
            },
            updateMaskPaths: [
              'status',
              'lastErrorCode',
              'lastErrorMessage',
              'nextRetryAt',
              'processingStartedAt',
              'completedAt',
              'updatedAt',
            ],
            mustExist: true,
          },
        ],
        token
      );
      return {
        jobId,
        paymentId: job.paymentId,
        status: 'manual_review_required',
        autoApproved: false,
        reason: 'OCR auto-approval is disabled.',
      };
    }

    const nextRetryCount = (Number(job.retryCount) || 0) + 1;
    // Mark job as processing before external calls (crash-recoverable via processingStartedAt)
    await fsCommit(
      env,
      [
        {
          collection: 'paymentAiRetryJobs',
          docId: jobId,
          fields: {
            status: 'processing',
            retryCount: nextRetryCount,
            processingStartedAt: nowIso,
            updatedAt: nowIso,
          },
          updateMaskPaths: ['status', 'retryCount', 'processingStartedAt', 'updatedAt'],
          mustExist: true,
        },
      ],
      token
    );

    // Load authoritative payment submission
    const subMeta = await fsGetRawDocWithMeta(
      env,
      'membershipSubscriptions',
      job.paymentId,
      token
    ).catch(() => null);
    if (!subMeta) {
      await fsCommit(
        env,
        [
          {
            collection: 'paymentAiRetryJobs',
            docId: jobId,
            fields: {
              status: 'manual_review_required',
              lastErrorCode: 'PAYMENT_NOT_FOUND',
              lastErrorMessage: 'Original payment record was not found.',
              nextRetryAt: null,
              processingStartedAt: null,
              completedAt: nowIso,
              updatedAt: nowIso,
            },
            updateMaskPaths: [
              'status',
              'lastErrorCode',
              'lastErrorMessage',
              'nextRetryAt',
              'processingStartedAt',
              'completedAt',
              'updatedAt',
            ],
            mustExist: true,
          },
        ],
        token
      );
      return {
        jobId,
        paymentId: job.paymentId,
        status: 'manual_review_required',
        autoApproved: false,
        reason: 'Original payment record not found.',
      };
    }

    const subDoc = fromFirestoreDoc<MembershipSubscription>({
      name: `membershipSubscriptions/${job.paymentId}`,
      fields: subMeta.fields,
    });

    if (subDoc.status !== 'pending_verification' || subDoc.archived === true) {
      await fsCommit(
        env,
        [
          {
            collection: 'paymentAiRetryJobs',
            docId: jobId,
            fields: {
              status: 'succeeded',
              lastErrorCode: 'ALREADY_DECIDED',
              lastErrorMessage: `Payment is already ${subDoc.status}${subDoc.archived ? ' (archived)' : ''}. No AI action needed.`,
              nextRetryAt: null,
              processingStartedAt: null,
              completedAt: nowIso,
              updatedAt: nowIso,
            },
            updateMaskPaths: [
              'status',
              'lastErrorCode',
              'lastErrorMessage',
              'nextRetryAt',
              'processingStartedAt',
              'completedAt',
              'updatedAt',
            ],
            mustExist: true,
          },
        ],
        token
      );
      return {
        jobId,
        paymentId: job.paymentId,
        status: 'succeeded',
        autoApproved: false,
        reason: 'Payment already decided manually or previously.',
      };
    }

    const ikPath = String(subDoc.screenshotStorageFilePath || '').trim();
    if (!ikPath || !ikPath.startsWith('/eclub4u/payment-proofs/') || !isImageKitConfigured(env)) {
      await fsCommit(
        env,
        [
          {
            collection: 'paymentAiRetryJobs',
            docId: jobId,
            fields: {
              status: 'manual_review_required',
              lastErrorCode: 'SCREENSHOT_UNAVAILABLE',
              lastErrorMessage: 'Private payment screenshot is unavailable in ImageKit. Review manually.',
              nextRetryAt: null,
              processingStartedAt: null,
              completedAt: nowIso,
              updatedAt: nowIso,
            },
            updateMaskPaths: [
              'status',
              'lastErrorCode',
              'lastErrorMessage',
              'nextRetryAt',
              'processingStartedAt',
              'completedAt',
              'updatedAt',
            ],
            mustExist: true,
          },
        ],
        token
      );
      return {
        jobId,
        paymentId: job.paymentId,
        status: 'manual_review_required',
        autoApproved: false,
        reason: 'Private screenshot unavailable in ImageKit.',
      };
    }

    let downloaded: { bytes: Uint8Array; contentType: string; sizeBytes: number };
    try {
      downloaded = await downloadPrivateImageKitFile(env, ikPath, {
        allowedPrefix: '/eclub4u/payment-proofs/',
        maxBytes: 5 * 1024 * 1024,
        timeoutMs: 15_000,
      });
    } catch (dlErr) {
      const safeDlMsg = sanitizeImageKitError(env, dlErr);
      const isTransientDl = /timeout|abort|500|502|503|504|network/i.test(safeDlMsg);
      const maxRetries = Math.max(cfg.maxTempRetries, Number(job.maxRetries || 0));
      const willRetry = isTransientDl && nextRetryCount < maxRetries;
      const delayMs = willRetry
        ? computeNextRetryDelayMs(
            {
              category: 'network_timeout',
              code: 'IMAGEKIT_DOWNLOAD_FAILED',
              sanitizedMessage: safeDlMsg,
              httpStatus: null,
              retryable: true,
              notifyAdmin: false,
              retryAfterMs: null,
            },
            nextRetryCount,
            env
          )
        : 0;
      const nextStatus: PaymentAiRetryStatus = willRetry
        ? 'waiting_retry'
        : 'manual_review_required';
      await fsCommit(
        env,
        [
          {
            collection: 'paymentAiRetryJobs',
            docId: jobId,
            fields: {
              status: nextStatus,
              errorCategory: isTransientDl ? 'network_timeout' : 'invalid_request',
              lastErrorCode: 'IMAGEKIT_DOWNLOAD_FAILED',
              lastErrorMessage: `Unable to load payment screenshot: ${safeDlMsg}`.slice(0, 320),
              nextRetryAt: willRetry ? new Date(nowMs + delayMs).toISOString() : null,
              processingStartedAt: null,
              completedAt: willRetry ? null : nowIso,
              updatedAt: nowIso,
            },
            updateMaskPaths: [
              'status',
              'errorCategory',
              'lastErrorCode',
              'lastErrorMessage',
              'nextRetryAt',
              'processingStartedAt',
              'completedAt',
              'updatedAt',
            ],
            mustExist: true,
          },
        ],
        token
      );
      return {
        jobId,
        paymentId: job.paymentId,
        status: nextStatus,
        autoApproved: false,
        reason: safeDlMsg,
      };
    }

    const mimeType =
      subDoc.screenshotMimeType ||
      (downloaded.contentType.startsWith('image/') ? downloaded.contentType : 'image/jpeg');

    let ocrResult: PaymentOcrResult;
    try {
      const selectedMethodId = normalizePaymentMethodId(subDoc.paymentMethod);
      const retrySiteSettings = selectedMethodId
        ? await fsGetDoc<SiteSettings>(env, 'siteSettings', 'global', token).catch(() => null)
        : null;
      const providerCfg = selectedMethodId
        ? resolvePaymentMethodsMap(retrySiteSettings?.paymentConfig)[selectedMethodId]
        : null;
      ocrResult = await verifyPaymentScreenshotWithGemini(env, {
        imageBytes: downloaded.bytes,
        mimeType,
        expectedAmount: Number(subDoc.amount || 0),
        expectedCurrency: subDoc.currency || 'MMK',
        selectedPaymentMethod: selectedMethodId,
        expectedReceiverName: providerCfg?.accountName || undefined,
        expectedReceiverPhone: providerCfg?.accountNumber || undefined,
      });
    } catch (unexpectedErr) {
      ocrResult = buildUnexpectedOcrFailureResult(unexpectedErr, secrets);
    }

    // If OCR failed again, classify and reschedule or route to manual review / permanent error
    if (ocrResult.status === 'failed') {
      const classified = classifyPaymentAiError(ocrResult, secrets, nowMs);
      const maxRetries =
        classified.category === 'quota_exhausted' ? cfg.maxQuotaRetries : cfg.maxTempRetries;

      let nextStatus: PaymentAiRetryStatus;
      let nextRetryAt: string | null = null;
      let completedAt: string | null = null;

      if (!classified.retryable) {
        nextStatus = classified.notifyAdmin ? 'permanent_error' : 'manual_review_required';
        completedAt = nowIso;
      } else if (nextRetryCount >= maxRetries) {
        nextStatus = 'manual_review_required';
        completedAt = nowIso;
      } else {
        nextStatus = 'waiting_retry';
        const delayMs = computeNextRetryDelayMs(classified, nextRetryCount, env);
        nextRetryAt = new Date(nowMs + delayMs).toISOString();
      }

      await fsCommit(
        env,
        [
          {
            collection: 'paymentAiRetryJobs',
            docId: jobId,
            fields: {
              status: nextStatus,
              maxRetries,
              errorCategory: classified.category,
              lastHttpStatus: classified.httpStatus,
              lastErrorCode: classified.code,
              lastErrorMessage: classified.sanitizedMessage,
              nextRetryAt,
              processingStartedAt: null,
              completedAt,
              alertedAdmin: Boolean(job.alertedAdmin || classified.notifyAdmin),
              updatedAt: nowIso,
            },
            updateMaskPaths: [
              'status',
              'maxRetries',
              'errorCategory',
              'lastHttpStatus',
              'lastErrorCode',
              'lastErrorMessage',
              'nextRetryAt',
              'processingStartedAt',
              'completedAt',
              'alertedAdmin',
              'updatedAt',
            ],
            mustExist: true,
          },
          {
            collection: 'membershipSubscriptions',
            docId: job.paymentId,
            fields: {
              paymentOcrStatus: 'failed',
              paymentOcrProvider: ocrResult.provider,
              paymentOcrModel: ocrResult.model,
              paymentOcrError: ocrResult.reason.slice(0, 400),
              paymentOcrProcessedAt: ocrResult.processedAt,
            },
            updateMaskPaths: [
              'paymentOcrStatus',
              'paymentOcrProvider',
              'paymentOcrModel',
              'paymentOcrError',
              'paymentOcrProcessedAt',
            ],
            serverTimestampFields: ['updatedAt'],
            mustExist: true,
          },
        ],
        token
      );

      if (classified.notifyAdmin && !job.alertedAdmin) {
        await sendPermanentAiErrorAdminAlert(env, token, job, classified);
      }

      return {
        jobId,
        paymentId: job.paymentId,
        status: nextStatus,
        autoApproved: false,
        reason: classified.sanitizedMessage,
      };
    }

    // OCR succeeded (either approved or manual_review). Follow the exact same safety rules as live submit.
    let autoApproved = false;
    let persistedResult = ocrResult;

    if (ocrResult.status === 'completed' && ocrResult.approved) {
      let reservedTxId = '';
      try {
        const effectiveTxId = (
          ocrResult.transactionId ||
          subDoc.transactionId ||
          subDoc.paymentReference ||
          ''
        ).trim();

        // Duplicate transaction ID protection (student-level & global)
        if (ocrResult.transactionId && ocrResult.transactionId.trim().length >= 4) {
          const ocrTxLower = ocrResult.transactionId.trim().toLowerCase();
          const studentSubs = await fsQueryDocsByField<MembershipSubscription>(
            env,
            'membershipSubscriptions',
            'userId',
            subDoc.userId,
            token,
            50
          ).catch(() => null);
          if (studentSubs === null) {
            throw new Error('Duplicate transaction check unavailable. Manual review required.');
          }
          if (
            studentSubs.some(
              (item) =>
                item.id !== job.paymentId &&
                item.status !== 'rejected' &&
                String(item.transactionId || item.paymentReference || '')
                  .trim()
                  .toLowerCase() === ocrTxLower
            )
          ) {
            throw new Error(
              'Duplicate transaction ID detected from receipt OCR. Manual review required.'
            );
          }

          const globalMatches = await fsQueryDocsByField<MembershipSubscription>(
            env,
            'membershipSubscriptions',
            'transactionId',
            ocrResult.transactionId.trim(),
            token,
            5
          ).catch(() => null);
          if (globalMatches === null) {
            throw new Error(
              'Global duplicate transaction check unavailable. Manual review required.'
            );
          }
          if (
            globalMatches.some(
              (item) => item.id !== job.paymentId && item.status !== 'rejected'
            )
          ) {
            throw new Error(
              'Duplicate transaction ID detected from receipt OCR. Manual review required.'
            );
          }
        }

        if (effectiveTxId && effectiveTxId.length >= 4) {
          const reservation = await reserveProcessedTxAtomic(env, effectiveTxId, job.paymentId);
          if (!reservation.ok || reservation.duplicate || reservation.alreadyCommitted) {
            throw new Error(
              'This transaction ID has already been processed or is currently being verified. Manual review required.'
            );
          }
          reservedTxId = effectiveTxId;
        }

        const [latestSubMeta, userMeta, planDoc] = await Promise.all([
          fsGetRawDocWithMeta(env, 'membershipSubscriptions', job.paymentId, token).catch(
            () => null
          ),
          fsGetRawDocWithMeta(env, 'users', subDoc.userId, token).catch(() => null),
          subDoc.planId
            ? fsGetDoc<MembershipPlan>(env, 'membershipPlans', subDoc.planId, token).catch(
                () => null
              )
            : Promise.resolve(null),
        ]);

        if (!latestSubMeta || !userMeta) {
          throw new Error('Payment or user profile unavailable for automatic approval.');
        }

        const latestSub = fromFirestoreDoc<MembershipSubscription>({
          name: `membershipSubscriptions/${job.paymentId}`,
          fields: latestSubMeta.fields,
        });
        if (latestSub.status !== 'pending_verification' || latestSub.archived === true) {
          throw new Error('Payment request is no longer pending verification.');
        }

        const targetUser = fromFirestoreDoc<UserProfile>({
          name: `users/${subDoc.userId}`,
          fields: userMeta.fields,
        });
        const planFallback =
          planDoc ||
          DEFAULT_MEMBERSHIP_PLANS.find((p) => p.id === subDoc.planId) ||
          DEFAULT_MEMBERSHIP_PLANS[0];

        const decision = buildMembershipDecisionWrites({
          subId: job.paymentId,
          subDoc: latestSub,
          targetUser,
          planFallback,
          approve: true,
          actorEmailOrId: 'Gemini OCR Auto Approval (Retry)',
          actorUid: 'gemini-ocr-auto',
          now: new Date(),
        });

        const approvalWrites = decision.writes.map((write) => ({ ...write }));
        const subscriptionWrite = approvalWrites.find(
          (w) => w.collection === 'membershipSubscriptions' && w.docId === job.paymentId
        );
        const userWrite = approvalWrites.find(
          (w) => w.collection === 'users' && w.docId === subDoc.userId
        );

        if (decision.alreadyProcessed || !subscriptionWrite || !userWrite) {
          throw new Error('Automatic approval writes could not be prepared.');
        }

        if (latestSubMeta.updateTime) {
          subscriptionWrite.currentUpdateTime = latestSubMeta.updateTime;
        }

        const ocrFields: Record<string, unknown> = {
          paymentOcrStatus: 'completed',
          paymentOcrProvider: ocrResult.provider,
          paymentOcrModel: ocrResult.model,
          paymentOcrResult: { ...ocrResult },
          paymentOcrProcessedAt: ocrResult.processedAt,
          paymentOcrError: '',
        };
        Object.assign(subscriptionWrite.fields, ocrFields);
        subscriptionWrite.updateMaskPaths = Array.from(
          new Set([...(subscriptionWrite.updateMaskPaths || []), ...Object.keys(ocrFields)])
        );

        userWrite.fields.pendingSubscriptionId = '';
        userWrite.updateMaskPaths = Array.from(
          new Set([...(userWrite.updateMaskPaths || []), 'pendingSubscriptionId'])
        );

        approvalWrites.push({
          collection: 'paymentAiRetryJobs',
          docId: jobId,
          fields: {
            status: 'succeeded',
            lastErrorCode: '',
            lastErrorMessage: 'Retry succeeded and payment was verified & approved.',
            nextRetryAt: null,
            processingStartedAt: null,
            completedAt: nowIso,
            updatedAt: nowIso,
          },
          updateMaskPaths: [
            'status',
            'lastErrorCode',
            'lastErrorMessage',
            'nextRetryAt',
            'processingStartedAt',
            'completedAt',
            'updatedAt',
          ],
          mustExist: true,
        });

        await fsCommit(env, approvalWrites, token);
        autoApproved = true;
        if (reservedTxId) {
          await commitProcessedTxAtomic(env, reservedTxId, job.paymentId).catch(() => {});
        }
      } catch (approvalErr) {
        if (reservedTxId) {
          await releaseProcessedTxAtomic(env, reservedTxId, job.paymentId).catch(() => {});
        }
        const safeReason = sanitizeOcrError(approvalErr, secrets);
        persistedResult = {
          ...ocrResult,
          status: 'manual_review',
          approved: false,
          reason: safeReason.toLowerCase().includes('manual review')
            ? safeReason
            : 'OCR matched on retry, but automatic approval could not be completed. Manual review required.',
        };
      }
    }

    if (!autoApproved) {
      await fsCommit(
        env,
        [
          {
            collection: 'membershipSubscriptions',
            docId: job.paymentId,
            fields: {
              paymentOcrStatus: persistedResult.status,
              paymentOcrProvider: persistedResult.provider,
              paymentOcrModel: persistedResult.model,
              paymentOcrResult: { ...persistedResult },
              paymentOcrProcessedAt: persistedResult.processedAt,
              paymentOcrError: '',
            },
            updateMaskPaths: [
              'paymentOcrStatus',
              'paymentOcrProvider',
              'paymentOcrModel',
              'paymentOcrResult',
              'paymentOcrProcessedAt',
              'paymentOcrError',
            ],
            serverTimestampFields: ['updatedAt'],
            mustExist: true,
          },
          {
            collection: 'paymentAiRetryJobs',
            docId: jobId,
            fields: {
              status: persistedResult.status === 'manual_review' ? 'manual_review_required' : 'succeeded',
              lastErrorCode: '',
              lastErrorMessage: persistedResult.reason.slice(0, 320),
              nextRetryAt: null,
              processingStartedAt: null,
              completedAt: nowIso,
              updatedAt: nowIso,
            },
            updateMaskPaths: [
              'status',
              'lastErrorCode',
              'lastErrorMessage',
              'nextRetryAt',
              'processingStartedAt',
              'completedAt',
              'updatedAt',
            ],
            mustExist: true,
          },
        ],
        token
      );
    }

    return {
      jobId,
      paymentId: job.paymentId,
      status: autoApproved ? 'succeeded' : 'manual_review_required',
      autoApproved,
      reason: autoApproved
        ? 'Retry succeeded and payment approved.'
        : persistedResult.reason,
    };
  } finally {
    await releaseInFlightLock(env, lockKey).catch(() => {});
  }
}

/**
 * Scheduled Cloudflare Cron processor for due Payment AI retry jobs.
 * Uses a global DO lock to prevent overlapping executions.
 */
export async function handleScheduledPaymentAiRetries(env: WorkerEnv): Promise<void> {
  if (!isGeminiOcrAutoApprovalEnabled(env)) return;
  if (!hasServiceAccountSecret(env)) return;

  const cronLock = await acquireInFlightLock(env, 'payment_ai_retry_cron', 55_000).catch(
    () => false
  );
  if (!cronLock) return;

  try {
    const token = await mintServiceAccountFirestoreToken(env).catch(() => null);
    if (!token) return;

    const rawDocs = await fsListAllRawDocs(env, 'paymentAiRetryJobs', token, 100).catch(() => []);
    const nowMs = Date.now();
    const cfg = getRetryConfig(env);

    const dueJobs = rawDocs
      .map((raw) =>
        fromFirestoreDoc<PaymentAiRetryJob>({
          name: `paymentAiRetryJobs/${raw.id}`,
          fields: raw.fields,
        })
      )
      .filter((job) => job.id && job.paymentId && isRetryJobDue(job, nowMs, cfg.stuckLeaseMs))
      .sort((a, b) => {
        const aMs = a.nextRetryAt ? Date.parse(a.nextRetryAt) : 0;
        const bMs = b.nextRetryAt ? Date.parse(b.nextRetryAt) : 0;
        return aMs - bMs;
      })
      .slice(0, CRON_MAX_JOBS_PER_TICK);

    for (const job of dueJobs) {
      await processPaymentAiRetryJob(env, job.id, { nowMs: Date.now() }).catch((err) => {
        console.warn('[payment-ai-retry] Cron job processing failed', {
          jobId: job.id,
          reason: sanitizeOcrError(err, [env.GEMINI_API_KEY]),
        });
      });
    }
  } finally {
    await releaseInFlightLock(env, 'payment_ai_retry_cron').catch(() => {});
  }
}

export async function listPaymentAiRetryJobs(
  env: WorkerEnv,
  token: string
): Promise<{
  jobs: PaymentAiRetryJob[];
  counts: Record<PaymentAiRetryStatus, number>;
}> {
  const rawDocs = await fsListAllRawDocs(env, 'paymentAiRetryJobs', token, 100);
  const jobs = rawDocs
    .map((raw) =>
      fromFirestoreDoc<PaymentAiRetryJob>({
        name: `paymentAiRetryJobs/${raw.id}`,
        fields: raw.fields,
      })
    )
    .filter((j) => j.id && j.paymentId)
    .sort((a, b) => Date.parse(b.updatedAt || '') - Date.parse(a.updatedAt || ''));

  const counts: Record<PaymentAiRetryStatus, number> = {
    waiting_retry: 0,
    processing: 0,
    succeeded: 0,
    manual_review_required: 0,
    permanent_error: 0,
  };
  for (const job of jobs) {
    if (job.status in counts) counts[job.status] += 1;
  }
  return { jobs, counts };
}
