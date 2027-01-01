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
import { fsGetDoc, resolveCallerMembership } from './firestoreClient.ts';
import { enforceDeviceSessionForRequest } from './deviceSessionRoutes.ts';
import {
  acquireInFlightLock,
  hitRateLimit,
  releaseInFlightLock,
  stateKvGet,
  stateKvSet,
} from './stateClient.ts';
import {
  extractPrivateImageKitWritingPath,
  formatWritingSubmissionTimestamp,
  sanitizeWritingTelegramError,
  type WritingSubmissionForTelegram,
} from '../server/writingTelegram.ts';
import {
  downloadPrivateImageKitFile,
  isImageKitConfigured,
  sanitizeImageKitError,
} from './imagekit.ts';
import { ALLOWED_WRITING_ATTACHMENT_EXTENSIONS, getLowerExt } from './paymentValidation.ts';

export const WRITING_COACH_JOB_PREFIX = 'writing-coach:job:';
export const WRITING_COACH_INDEX_KEY = 'writing-coach:index';
export const WRITING_COACH_LOCK_PREFIX = 'writing-coach:lock:';
export const WRITING_COACH_MAX_ATTEMPTS = 6;
export const WRITING_COACH_MAX_INDEX_ITEMS = 100;
export const MAX_COACH_INLINE_ATTACHMENT_BYTES = 4 * 1024 * 1024; // 4 MB JSON-safe inline cap
const COACH_DISPATCH_TIMEOUT_MS = 20_000;
const COACH_CALLBACK_MAX_SKEW_SEC = 300;
const RETRY_BACKOFF_MS = [60_000, 120_000, 300_000, 900_000, 1_800_000];

export type WritingCoachJobStatus =
  | 'pending'
  | 'sending'
  | 'queued'
  | 'evaluated'
  | 'failed'
  | 'unconfigured';

export interface WritingCoachAttachmentPayload {
  present: boolean;
  processable: boolean;
  filename?: string;
  mimeType?: string;
  sizeBytes?: number;
  storageProvider?: string;
  deliveryMode: 'none' | 'inline_base64' | 'fallback_notice';
  contentBase64?: string;
  reason?: string;
}

export interface WritingCoachPayload {
  source: 'english_paradise_web';
  submissionId: string;
  idempotencyKey: string;
  student: {
    id: string;
    name: string;
  };
  assignment: {
    lessonId: string;
    lessonTitle: string;
    promptTitle: string;
    title: string;
    writingType: string;
  };
  writing: {
    content: string;
    wordCount: number;
  };
  submittedAt: string;
  attachment: WritingCoachAttachmentPayload;
  callbackUrl?: string;
}

export interface WritingCoachJobRecord {
  id: string;
  submissionId: string;
  idempotencyKey: string;
  studentId: string;
  studentName: string;
  assignmentTitle: string;
  writingType: string;
  status: WritingCoachJobStatus;
  attemptCount: number;
  maxAttempts: number;
  nextRetryAt?: string | null;
  lastError?: string;
  lastHttpStatus?: number;
  externalQueueId?: string;
  attachmentPresent: boolean;
  attachmentProcessable: boolean;
  attachmentReason?: string;
  telegramPublished: boolean;
  telegramMessageIds: string[];
  queuedAt?: string;
  evaluatedAt?: string;
  createdAt: string;
  updatedAt: string;
  /** Compact cached payload used only for unattended cron retries if Firestore SA read is unavailable */
  retrySnapshot?: Omit<WritingSubmissionForTelegram, 'studentEmail'>;
}

export interface WritingCoachPublicJobSummary {
  submissionId: string;
  idempotencyKey: string;
  studentName: string;
  assignmentTitle: string;
  writingType: string;
  status: WritingCoachJobStatus;
  attemptCount: number;
  maxAttempts: number;
  nextRetryAt?: string | null;
  lastError?: string;
  lastHttpStatus?: number;
  externalQueueId?: string;
  attachmentPresent: boolean;
  attachmentProcessable: boolean;
  attachmentReason?: string;
  telegramPublished: boolean;
  telegramMessageIds: string[];
  queuedAt?: string;
  evaluatedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ResolvedWritingCoachConfig {
  configured: boolean;
  urlConfigured: boolean;
  secretConfigured: boolean;
  endpointUrl: string;
  sharedSecret: string;
  configError?: string;
}

export interface WritingCoachStatusResponse {
  configured: boolean;
  urlConfigured: boolean;
  secretConfigured: boolean;
  urlEnvName: 'WRITING_COACH_WORKER_URL';
  secretEnvName: 'WRITING_COACH_SHARED_SECRET';
  pendingCount: number;
  queuedCount: number;
  evaluatedCount: number;
  failedCount: number;
  configError?: string;
}

export interface WritingCoachDispatchOutcome {
  ok: boolean;
  status: WritingCoachJobStatus | 'locked' | 'already_queued' | 'already_evaluated';
  duplicatePrevented?: boolean;
  job: WritingCoachJobRecord;
  error?: string;
}

type WritingCoachHonoEnv = {
  Bindings: WorkerEnv;
  Variables: { verifiedCaller: VerifiedFirebaseCaller };
};
type WritingCoachContext = Context<WritingCoachHonoEnv>;

function cleanSingleLine(raw: string | undefined, maxLen = 200): string {
  if (!raw) return '';
  return raw.replace(/[\r\n\0]+/g, ' ').trim().slice(0, maxLen);
}

function isBlockedPrivateHostname(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return true;
  }
  if (
    host === '::1' ||
    host === '::' ||
    (host.includes(':') && (host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80:')))
  ) {
    return true;
  }
  const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const octets = ipv4Match.slice(1).map((n) => Number(n));
    if (octets.some((o) => o < 0 || o > 255)) return true;
    const [a, b] = octets;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  return false;
}

/**
 * Validates that the external Telegram AI Writing Coach endpoint uses HTTPS
 * and does not target loopback, private, or link-local metadata addresses.
 */
export function validateWritingCoachEndpointUrl(rawUrl?: string):
  | { ok: true; url: string }
  | { ok: false; error: string } {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) {
    return { ok: false, error: 'Missing WRITING_COACH_WORKER_URL secret/variable.' };
  }
  if (/[\r\n\0\s]/.test(trimmed)) {
    return { ok: false, error: 'WRITING_COACH_WORKER_URL contains invalid characters.' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'WRITING_COACH_WORKER_URL is not a valid URL.' };
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, error: 'WRITING_COACH_WORKER_URL must use HTTPS.' };
  }
  if (parsed.username || parsed.password || parsed.hash) {
    return {
      ok: false,
      error: 'WRITING_COACH_WORKER_URL must not contain embedded credentials or URL fragments.',
    };
  }
  if (isBlockedPrivateHostname(parsed.hostname)) {
    return {
      ok: false,
      error: 'WRITING_COACH_WORKER_URL cannot point to a private, loopback, or metadata host.',
    };
  }
  const normalizedPath = parsed.pathname.replace(/\/+$/, '');
  return { ok: true, url: `${parsed.origin}${normalizedPath}${parsed.search}` };
}

export function resolveWritingCoachConfig(env: WorkerEnv): ResolvedWritingCoachConfig {
  const urlCheck = validateWritingCoachEndpointUrl(env.WRITING_COACH_WORKER_URL);
  const sharedSecret = (env.WRITING_COACH_SHARED_SECRET || '').trim();
  const secretConfigured = sharedSecret.length >= 16;

  if (!urlCheck.ok && !sharedSecret) {
    return {
      configured: false,
      urlConfigured: false,
      secretConfigured: false,
      endpointUrl: '',
      sharedSecret: '',
      configError:
        'Missing WRITING_COACH_WORKER_URL and WRITING_COACH_SHARED_SECRET for the existing Telegram AI Writing Coach.',
    };
  }
  if (!urlCheck.ok) {
    return {
      configured: false,
      urlConfigured: false,
      secretConfigured,
      endpointUrl: '',
      sharedSecret: '',
      configError: urlCheck.error,
    };
  }
  if (!secretConfigured) {
    return {
      configured: false,
      urlConfigured: true,
      secretConfigured: false,
      endpointUrl: urlCheck.url,
      sharedSecret: '',
      configError:
        'Missing or too-short WRITING_COACH_SHARED_SECRET (minimum 16 characters required).',
    };
  }

  return {
    configured: true,
    urlConfigured: true,
    secretConfigured: true,
    endpointUrl: urlCheck.url,
    sharedSecret,
  };
}

function sanitizeCoachError(raw: string, secret?: string, endpointUrl?: string): string {
  let clean = sanitizeWritingTelegramError(raw, secret || '', undefined);
  if (secret && secret.length >= 8) {
    clean = clean.split(secret).join('[SECRET_REDACTED]');
  }
  if (endpointUrl && endpointUrl.length >= 12) {
    clean = clean.split(endpointUrl).join('[COACH_URL_REDACTED]');
  }
  return clean.slice(0, 360);
}

function bytesToHex(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function timingSafeEqualString(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export async function computeWritingCoachSignature(
  secret: string,
  timestampSec: string,
  rawBody: string
): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(`${timestampSec}.${rawBody}`));
  return `sha256=${bytesToHex(sig)}`;
}

export async function verifyWritingCoachCallbackSignature(params: {
  secret: string;
  timestampHeader: string | undefined;
  signatureHeader: string | undefined;
  rawBody: string;
  nowSec?: number;
}): Promise<{ ok: boolean; error?: string }> {
  const tsRaw = (params.timestampHeader || '').trim();
  const sigRaw = (params.signatureHeader || '').trim();
  if (!tsRaw || !sigRaw || !/^\d{9,12}$/.test(tsRaw)) {
    return { ok: false, error: 'Missing or invalid webhook signature headers.' };
  }
  const tsNum = Number(tsRaw);
  const nowSec = params.nowSec ?? Math.floor(Date.now() / 1000);
  if (Math.abs(nowSec - tsNum) > COACH_CALLBACK_MAX_SKEW_SEC) {
    return { ok: false, error: 'Webhook timestamp is expired or outside allowed clock skew.' };
  }
  const expected = await computeWritingCoachSignature(params.secret, tsRaw, params.rawBody);
  if (!timingSafeEqualString(expected, sigRaw)) {
    return { ok: false, error: 'Invalid webhook signature.' };
  }
  return { ok: true };
}

function buildAssignmentTitle(sub: Pick<WritingSubmissionForTelegram, 'lessonTitle' | 'promptTitle'>): string {
  const lessonTitle = cleanSingleLine(sub.lessonTitle, 200) || 'Writing Assignment';
  const promptTitle = cleanSingleLine(sub.promptTitle, 240);
  return promptTitle && promptTitle.toLowerCase() !== lessonTitle.toLowerCase()
    ? `${lessonTitle} — ${promptTitle}`
    : lessonTitle;
}

export function buildIdempotencyKey(submissionId: string): string {
  return `ep-writing:${submissionId.trim()}`;
}

export async function prepareCoachAttachment(
  env: WorkerEnv,
  submission: WritingSubmissionForTelegram
): Promise<WritingCoachAttachmentPayload> {
  const hasAttachment = Boolean(submission.attachmentUrl && submission.attachmentUrl.trim());
  if (!hasAttachment) {
    return { present: false, processable: false, deliveryMode: 'none' };
  }

  const filename = cleanSingleLine(submission.attachmentFilename, 255) || 'writing-attachment';
  const mimeType = cleanSingleLine(submission.attachmentMimeType, 120) || 'application/octet-stream';
  const sizeBytes =
    typeof submission.attachmentSizeBytes === 'number' && Number.isFinite(submission.attachmentSizeBytes)
      ? Math.max(0, Math.round(submission.attachmentSizeBytes))
      : undefined;
  const storageProvider = cleanSingleLine(
    (submission as { attachmentStorageProvider?: string }).attachmentStorageProvider,
    40
  ) || 'imagekit';

  const ext = getLowerExt(filename);
  if (!ALLOWED_WRITING_ATTACHMENT_EXTENSIONS.has(ext)) {
    return {
      present: true,
      processable: false,
      filename,
      mimeType,
      sizeBytes,
      storageProvider,
      deliveryMode: 'fallback_notice',
      reason: `Unsupported attachment file type (${ext || 'unknown'}). Text submission will still be evaluated.`,
    };
  }

  if (typeof sizeBytes === 'number' && sizeBytes > MAX_COACH_INLINE_ATTACHMENT_BYTES) {
    return {
      present: true,
      processable: false,
      filename,
      mimeType,
      sizeBytes,
      storageProvider,
      deliveryMode: 'fallback_notice',
      reason: `Attachment exceeds 4 MB inline AI Coach limit. Please review the file in Admin Dashboard.`,
    };
  }

  const pathCheck = extractPrivateImageKitWritingPath(submission.attachmentUrl, submission.studentId);
  if (!pathCheck.ok) {
    return {
      present: true,
      processable: false,
      filename,
      mimeType,
      sizeBytes,
      storageProvider,
      deliveryMode: 'fallback_notice',
      reason: pathCheck.error,
    };
  }

  if (!isImageKitConfigured(env)) {
    return {
      present: true,
      processable: false,
      filename,
      mimeType,
      sizeBytes,
      storageProvider,
      deliveryMode: 'fallback_notice',
      reason: 'Private attachment storage is not configured on the server.',
    };
  }

  try {
    const downloaded = await downloadPrivateImageKitFile(env, pathCheck.normalizedPath, {
      allowedPrefix: '/eclub4u/writing-attachments/',
      maxBytes: MAX_COACH_INLINE_ATTACHMENT_BYTES,
      timeoutMs: 15_000,
    });
    if (downloaded.bytes.byteLength > MAX_COACH_INLINE_ATTACHMENT_BYTES) {
      return {
        present: true,
        processable: false,
        filename,
        mimeType: downloaded.contentType || mimeType,
        sizeBytes: downloaded.bytes.byteLength,
        storageProvider,
        deliveryMode: 'fallback_notice',
        reason: 'Attachment exceeds 4 MB inline AI Coach limit. Please review the file in Admin Dashboard.',
      };
    }
    return {
      present: true,
      processable: true,
      filename: cleanSingleLine(submission.attachmentFilename || pathCheck.baseName, 255),
      mimeType: cleanSingleLine(submission.attachmentMimeType || downloaded.contentType, 120),
      sizeBytes: downloaded.bytes.byteLength,
      storageProvider,
      deliveryMode: 'inline_base64',
      contentBase64: bytesToBase64(downloaded.bytes),
    };
  } catch (err) {
    return {
      present: true,
      processable: false,
      filename,
      mimeType,
      sizeBytes,
      storageProvider,
      deliveryMode: 'fallback_notice',
      reason: `Attachment could not be loaded for automatic evaluation: ${sanitizeImageKitError(env, err)}`,
    };
  }
}

/**
 * Adapts an English Paradise website writing submission into a privacy-safe
 * canonical payload for the existing external Telegram AI Writing Coach Worker.
 * Intentionally omits student email, signed URLs, and server credentials.
 */
export function buildWritingCoachPayload(
  submission: WritingSubmissionForTelegram,
  attachment: WritingCoachAttachmentPayload,
  apiPublicBaseUrl?: string
): WritingCoachPayload {
  const submissionId = cleanSingleLine(submission.id, 128);
  const content = (submission.content || '').trim();
  const wordCount =
    typeof submission.wordCount === 'number' && Number.isFinite(submission.wordCount) && submission.wordCount >= 0
      ? Math.round(submission.wordCount)
      : content
        ? content.split(/\s+/).length
        : 0;

  const base = (apiPublicBaseUrl || '').trim().replace(/\/+$/, '');
  const callbackUrl =
    base && /^https:\/\//i.test(base)
      ? `${base}/api/integrations/writing-coach/callback`
      : undefined;

  return {
    source: 'english_paradise_web',
    submissionId,
    idempotencyKey: buildIdempotencyKey(submissionId),
    student: {
      id: cleanSingleLine(submission.studentId, 128),
      name: cleanSingleLine(submission.studentName, 120) || 'Student',
    },
    assignment: {
      lessonId: cleanSingleLine(submission.lessonId, 128),
      lessonTitle: cleanSingleLine(submission.lessonTitle, 200) || 'Writing Assignment',
      promptTitle: cleanSingleLine(submission.promptTitle, 240) || cleanSingleLine(submission.lessonTitle, 200) || 'Writing Assignment',
      title: buildAssignmentTitle(submission),
      writingType: cleanSingleLine(submission.writingType, 80) || 'essay',
    },
    writing: {
      content,
      wordCount,
    },
    submittedAt: formatWritingSubmissionTimestamp(submission.updatedAt || submission.createdAt),
    attachment,
    ...(callbackUrl ? { callbackUrl } : {}),
  };
}

function toPublicSummary(job: WritingCoachJobRecord): WritingCoachPublicJobSummary {
  return {
    submissionId: job.submissionId,
    idempotencyKey: job.idempotencyKey,
    studentName: job.studentName,
    assignmentTitle: job.assignmentTitle,
    writingType: job.writingType,
    status: job.status,
    attemptCount: job.attemptCount,
    maxAttempts: job.maxAttempts,
    nextRetryAt: job.nextRetryAt ?? null,
    ...(job.lastError ? { lastError: job.lastError } : {}),
    ...(typeof job.lastHttpStatus === 'number' ? { lastHttpStatus: job.lastHttpStatus } : {}),
    ...(job.externalQueueId ? { externalQueueId: job.externalQueueId } : {}),
    attachmentPresent: job.attachmentPresent,
    attachmentProcessable: job.attachmentProcessable,
    ...(job.attachmentReason ? { attachmentReason: job.attachmentReason } : {}),
    telegramPublished: job.telegramPublished,
    telegramMessageIds: job.telegramMessageIds,
    ...(job.queuedAt ? { queuedAt: job.queuedAt } : {}),
    ...(job.evaluatedAt ? { evaluatedAt: job.evaluatedAt } : {}),
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
  };
}

async function saveJob(env: WorkerEnv, job: WritingCoachJobRecord): Promise<void> {
  await stateKvSet(env, `${WRITING_COACH_JOB_PREFIX}${job.submissionId}`, job, null);
  const index = (await stateKvGet<string[]>(env, WRITING_COACH_INDEX_KEY).catch(() => null)) || [];
  const nextIndex = [job.submissionId, ...index.filter((id) => id !== job.submissionId)].slice(
    0,
    WRITING_COACH_MAX_INDEX_ITEMS
  );
  await stateKvSet(env, WRITING_COACH_INDEX_KEY, nextIndex, null);
}

export async function getWritingCoachJob(
  env: WorkerEnv,
  submissionId: string
): Promise<WritingCoachJobRecord | null> {
  return stateKvGet<WritingCoachJobRecord>(env, `${WRITING_COACH_JOB_PREFIX}${submissionId}`).catch(
    () => null
  );
}

export async function listWritingCoachJobs(
  env: WorkerEnv,
  maxItems = 50
): Promise<WritingCoachPublicJobSummary[]> {
  const limit = Math.max(1, Math.min(WRITING_COACH_MAX_INDEX_ITEMS, maxItems));
  const index = (await stateKvGet<string[]>(env, WRITING_COACH_INDEX_KEY).catch(() => null)) || [];
  const out: WritingCoachPublicJobSummary[] = [];
  for (const id of index.slice(0, limit)) {
    const job = await getWritingCoachJob(env, id);
    if (job) out.push(toPublicSummary(job));
  }
  return out.sort((a, b) => Date.parse(b.updatedAt || '') - Date.parse(a.updatedAt || ''));
}

export async function getWritingCoachStatus(env: WorkerEnv): Promise<WritingCoachStatusResponse> {
  const cfg = resolveWritingCoachConfig(env);
  const jobs = await listWritingCoachJobs(env, WRITING_COACH_MAX_INDEX_ITEMS);
  let pendingCount = 0;
  let queuedCount = 0;
  let evaluatedCount = 0;
  let failedCount = 0;
  for (const j of jobs) {
    if (j.status === 'pending' || j.status === 'sending') pendingCount += 1;
    else if (j.status === 'queued') queuedCount += 1;
    else if (j.status === 'evaluated') evaluatedCount += 1;
    else if (j.status === 'failed' || j.status === 'unconfigured') failedCount += 1;
  }
  return {
    configured: cfg.configured,
    urlConfigured: cfg.urlConfigured,
    secretConfigured: cfg.secretConfigured,
    urlEnvName: 'WRITING_COACH_WORKER_URL',
    secretEnvName: 'WRITING_COACH_SHARED_SECRET',
    pendingCount,
    queuedCount,
    evaluatedCount,
    failedCount,
    ...(cfg.configError ? { configError: cfg.configError } : {}),
  };
}

function computeNextRetryIso(attemptCount: number, nowMs = Date.now()): string | null {
  if (attemptCount >= WRITING_COACH_MAX_ATTEMPTS) return null;
  const idx = Math.min(RETRY_BACKOFF_MS.length - 1, Math.max(0, attemptCount - 1));
  return new Date(nowMs + RETRY_BACKOFF_MS[idx]).toISOString();
}

function buildSafeSnapshot(
  submission: WritingSubmissionForTelegram
): Omit<WritingSubmissionForTelegram, 'studentEmail'> {
  return {
    id: submission.id,
    ...(submission.lessonId ? { lessonId: submission.lessonId } : {}),
    lessonTitle: submission.lessonTitle,
    ...(submission.promptTitle ? { promptTitle: submission.promptTitle } : {}),
    ...(submission.writingType ? { writingType: submission.writingType } : {}),
    studentId: submission.studentId,
    studentName: submission.studentName,
    content: submission.content,
    ...(typeof submission.wordCount === 'number' ? { wordCount: submission.wordCount } : {}),
    ...(submission.attachmentUrl ? { attachmentUrl: submission.attachmentUrl } : {}),
    ...(submission.attachmentFilename ? { attachmentFilename: submission.attachmentFilename } : {}),
    ...(submission.attachmentMimeType ? { attachmentMimeType: submission.attachmentMimeType } : {}),
    ...(typeof submission.attachmentSizeBytes === 'number'
      ? { attachmentSizeBytes: submission.attachmentSizeBytes }
      : {}),
    status: submission.status,
    ...(submission.createdAt ? { createdAt: submission.createdAt } : {}),
    ...(submission.updatedAt ? { updatedAt: submission.updatedAt } : {}),
  };
}

/**
 * Atomically dispatches an English Paradise writing submission to the existing
 * external Telegram AI Writing Coach Worker with HMAC-SHA256 authentication,
 * idempotency key deduplication, safe attachment adaptation, and durable retries.
 */
export async function dispatchWritingSubmissionToCoach(
  env: WorkerEnv,
  submission: WritingSubmissionForTelegram,
  options: {
    forceRetry?: boolean;
    fetchFn?: typeof fetch;
    nowMs?: number;
  } = {}
): Promise<WritingCoachDispatchOutcome> {
  const submissionId = submission.id.trim();
  const lockKey = `${WRITING_COACH_LOCK_PREFIX}${submissionId}`;
  const acquired = await acquireInFlightLock(env, lockKey, 45_000).catch(() => false);
  const nowMs = options.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const idempotencyKey = buildIdempotencyKey(submissionId);
  const assignmentTitle = buildAssignmentTitle(submission);
  const writingType = cleanSingleLine(submission.writingType, 80) || 'essay';

  if (!acquired) {
    const existing = await getWritingCoachJob(env, submissionId);
    const placeholder: WritingCoachJobRecord = existing || {
      id: submissionId,
      submissionId,
      idempotencyKey,
      studentId: submission.studentId,
      studentName: cleanSingleLine(submission.studentName, 120) || 'Student',
      assignmentTitle,
      writingType,
      status: 'sending',
      attemptCount: 1,
      maxAttempts: WRITING_COACH_MAX_ATTEMPTS,
      attachmentPresent: Boolean(submission.attachmentUrl?.trim()),
      attachmentProcessable: false,
      telegramPublished: false,
      telegramMessageIds: [],
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    return {
      ok: false,
      status: 'locked',
      duplicatePrevented: true,
      job: placeholder,
      error: 'A Writing Coach dispatch for this submission is already in progress.',
    };
  }

  try {
    const existing = await getWritingCoachJob(env, submissionId);
    if (existing?.status === 'evaluated' && existing.telegramPublished) {
      return {
        ok: true,
        status: 'already_evaluated',
        duplicatePrevented: true,
        job: existing,
      };
    }
    if (existing?.status === 'queued' && !options.forceRetry) {
      return {
        ok: true,
        status: 'already_queued',
        duplicatePrevented: true,
        job: existing,
      };
    }

    const cfg = resolveWritingCoachConfig(env);
    const attemptCount = (existing?.attemptCount || 0) + 1;
    const baseJob: WritingCoachJobRecord = {
      id: submissionId,
      submissionId,
      idempotencyKey,
      studentId: submission.studentId,
      studentName: cleanSingleLine(submission.studentName, 120) || 'Student',
      assignmentTitle,
      writingType,
      status: 'sending',
      attemptCount,
      maxAttempts: WRITING_COACH_MAX_ATTEMPTS,
      nextRetryAt: null,
      externalQueueId: existing?.externalQueueId,
      attachmentPresent: Boolean(submission.attachmentUrl?.trim()),
      attachmentProcessable: existing?.attachmentProcessable ?? false,
      attachmentReason: existing?.attachmentReason,
      telegramPublished: existing?.telegramPublished ?? false,
      telegramMessageIds: Array.isArray(existing?.telegramMessageIds)
        ? [...existing.telegramMessageIds]
        : [],
      queuedAt: existing?.queuedAt,
      evaluatedAt: existing?.evaluatedAt,
      createdAt: existing?.createdAt || nowIso,
      updatedAt: nowIso,
      retrySnapshot: buildSafeSnapshot(submission),
    };

    if (!cfg.configured) {
      const unconfiguredJob: WritingCoachJobRecord = {
        ...baseJob,
        status: 'unconfigured',
        lastError: cfg.configError || 'External Telegram AI Writing Coach is not configured.',
        nextRetryAt: null,
        updatedAt: new Date(nowMs).toISOString(),
      };
      await saveJob(env, unconfiguredJob);
      return {
        ok: false,
        status: 'unconfigured',
        job: unconfiguredJob,
        error: unconfiguredJob.lastError,
      };
    }

    const attachment = await prepareCoachAttachment(env, submission);
    baseJob.attachmentPresent = attachment.present;
    baseJob.attachmentProcessable = attachment.processable;
    baseJob.attachmentReason = attachment.reason;

    const payload = buildWritingCoachPayload(submission, attachment, env.API_PUBLIC_BASE_URL);
    const rawBody = JSON.stringify(payload);
    const timestampSec = String(Math.floor(nowMs / 1000));
    const signature = await computeWritingCoachSignature(cfg.sharedSecret, timestampSec, rawBody);
    const fetchFn = options.fetchFn || globalThis.fetch;

    try {
      const response = await fetchFn(cfg.endpointUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${cfg.sharedSecret}`,
          'X-Idempotency-Key': idempotencyKey,
          'X-Writing-Coach-Timestamp': timestampSec,
          'X-Writing-Coach-Signature': signature,
        },
        body: rawBody,
        signal: AbortSignal.timeout(COACH_DISPATCH_TIMEOUT_MS),
      });

      const body = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        queued?: boolean;
        evaluated?: boolean;
        telegramPublished?: boolean;
        queueId?: string;
        jobId?: string;
        messageIds?: unknown[];
        telegramMessageIds?: unknown[];
        error?: string;
      };

      if (response.ok && body.ok !== false) {
        const msgIdsRaw = Array.isArray(body.telegramMessageIds)
          ? body.telegramMessageIds
          : Array.isArray(body.messageIds)
            ? body.messageIds
            : [];
        const msgIds = msgIdsRaw
          .map((m) => String(m || '').trim())
          .filter(Boolean)
          .slice(0, 20);
        const alreadyEvaluated = Boolean(body.evaluated && body.telegramPublished);
        const nextStatus: WritingCoachJobStatus = alreadyEvaluated ? 'evaluated' : 'queued';
        const doneAt = new Date(nowMs).toISOString();

        const completedJob: WritingCoachJobRecord = {
          ...baseJob,
          status: nextStatus,
          lastHttpStatus: response.status,
          lastError: undefined,
          nextRetryAt: null,
          externalQueueId: cleanSingleLine(body.queueId || body.jobId, 128) || baseJob.externalQueueId,
          telegramPublished: alreadyEvaluated || baseJob.telegramPublished,
          telegramMessageIds: msgIds.length > 0 ? msgIds : baseJob.telegramMessageIds,
          queuedAt: baseJob.queuedAt || doneAt,
          ...(alreadyEvaluated ? { evaluatedAt: doneAt } : {}),
          updatedAt: doneAt,
          // Drop cached essay body once accepted by external Coach queue to minimize retention
          retrySnapshot: undefined,
        };
        await saveJob(env, completedJob);
        return { ok: true, status: nextStatus, job: completedJob };
      }

      const retryable =
        response.status >= 500 || response.status === 429 || response.status === 408;
      const safeErr = sanitizeCoachError(
        body.error || `AI Writing Coach Worker returned HTTP ${response.status}.`,
        cfg.sharedSecret,
        cfg.endpointUrl
      );
      const nextRetryAt = retryable ? computeNextRetryIso(attemptCount, nowMs) : null;
      const failedJob: WritingCoachJobRecord = {
        ...baseJob,
        status: nextRetryAt ? 'pending' : 'failed',
        lastHttpStatus: response.status,
        lastError: safeErr,
        nextRetryAt,
        updatedAt: new Date(nowMs).toISOString(),
      };
      await saveJob(env, failedJob);
      return { ok: false, status: failedJob.status, job: failedJob, error: safeErr };
    } catch (err) {
      const safeErr = sanitizeCoachError(
        err instanceof Error ? err.message : 'Network error contacting AI Writing Coach Worker.',
        cfg.sharedSecret,
        cfg.endpointUrl
      );
      const nextRetryAt = computeNextRetryIso(attemptCount, nowMs);
      const failedJob: WritingCoachJobRecord = {
        ...baseJob,
        status: nextRetryAt ? 'pending' : 'failed',
        lastError: safeErr,
        nextRetryAt,
        updatedAt: new Date(nowMs).toISOString(),
      };
      await saveJob(env, failedJob);
      return { ok: false, status: failedJob.status, job: failedJob, error: safeErr };
    }
  } finally {
    await releaseInFlightLock(env, lockKey).catch(() => {});
  }
}

/**
 * Processes due retry jobs from the durable outbox. Called safely by the
 * 1-minute Worker cron trigger; no-ops immediately when unconfigured.
 */
export async function processDueWritingCoachJobs(
  env: WorkerEnv,
  options: { limit?: number; nowMs?: number; fetchFn?: typeof fetch } = {}
): Promise<{ checked: number; retried: number; succeeded: number; skippedReason?: string }> {
  const cfg = resolveWritingCoachConfig(env);
  if (!cfg.configured) {
    return { checked: 0, retried: 0, succeeded: 0, skippedReason: 'unconfigured' };
  }

  const limit = Math.max(1, Math.min(25, options.limit ?? 10));
  const nowMs = options.nowMs ?? Date.now();
  const index = (await stateKvGet<string[]>(env, WRITING_COACH_INDEX_KEY).catch(() => null)) || [];
  let checked = 0;
  let retried = 0;
  let succeeded = 0;

  for (const id of index) {
    if (retried >= limit) break;
    const job = await getWritingCoachJob(env, id);
    if (!job || job.status !== 'pending' || !job.nextRetryAt) continue;
    checked += 1;
    const dueMs = Date.parse(job.nextRetryAt);
    if (!Number.isFinite(dueMs) || dueMs > nowMs) continue;

    let submission: WritingSubmissionForTelegram | null = null;
    if (hasServiceAccountSecret(env)) {
      const saToken = await mintServiceAccountFirestoreToken(env).catch(() => null);
      if (saToken) {
        submission = await fsGetDoc<WritingSubmissionForTelegram>(
          env,
          'writingSubmissions',
          id,
          saToken
        ).catch(() => null);
      }
    }
    if (!submission && job.retrySnapshot) {
      submission = { ...job.retrySnapshot, studentEmail: '' };
    }
    if (!submission) {
      await saveJob(env, {
        ...job,
        status: 'failed',
        nextRetryAt: null,
        lastError: 'Unable to reload writing submission for scheduled retry.',
        updatedAt: new Date(nowMs).toISOString(),
      });
      continue;
    }

    retried += 1;
    const outcome = await dispatchWritingSubmissionToCoach(env, submission, {
      fetchFn: options.fetchFn,
      nowMs,
    });
    if (outcome.ok) succeeded += 1;
  }

  return { checked, retried, succeeded };
}

/**
 * Handles signed completion/failure callbacks from the existing external
 * Telegram AI Writing Coach Worker once Gemini evaluation and Telegram group
 * publishing have actually finished.
 */
export async function applyWritingCoachCallback(
  env: WorkerEnv,
  rawBody: string,
  headers: {
    timestamp?: string;
    signature?: string;
  },
  options: { nowSec?: number } = {}
): Promise<{ status: number; body: Record<string, unknown> }> {
  const cfg = resolveWritingCoachConfig(env);
  if (!cfg.secretConfigured || !env.WRITING_COACH_SHARED_SECRET?.trim()) {
    return { status: 503, body: { error: 'Writing Coach callback secret is not configured.' } };
  }
  const secret = env.WRITING_COACH_SHARED_SECRET.trim();

  const sigCheck = await verifyWritingCoachCallbackSignature({
    secret,
    timestampHeader: headers.timestamp,
    signatureHeader: headers.signature,
    rawBody,
    nowSec: options.nowSec,
  });
  if (!sigCheck.ok) {
    return { status: 401, body: { error: sigCheck.error || 'Unauthorized callback.' } };
  }

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(rawBody) as Record<string, unknown>;
  } catch {
    return { status: 400, body: { error: 'Invalid JSON payload.' } };
  }

  const submissionId = typeof parsed.submissionId === 'string' ? parsed.submissionId.trim() : '';
  if (!submissionId || !isValidFirestoreId(submissionId)) {
    return { status: 400, body: { error: 'A valid submissionId is required.' } };
  }

  const statusRaw = typeof parsed.status === 'string' ? parsed.status.trim() : '';
  if (statusRaw !== 'queued' && statusRaw !== 'evaluated' && statusRaw !== 'failed') {
    return { status: 400, body: { error: 'status must be queued, evaluated, or failed.' } };
  }

  const existing = await getWritingCoachJob(env, submissionId);
  if (!existing) {
    return { status: 404, body: { error: 'Writing Coach job not found for submissionId.' } };
  }

  const nowIso = new Date((options.nowSec ?? Math.floor(Date.now() / 1000)) * 1000).toISOString();
  const rawMsgIds = Array.isArray(parsed.telegramMessageIds)
    ? parsed.telegramMessageIds
    : Array.isArray(parsed.messageIds)
      ? parsed.messageIds
      : [];
  const telegramMessageIds = rawMsgIds
    .map((m) => cleanSingleLine(String(m || ''), 64))
    .filter(Boolean)
    .slice(0, 20);
  const telegramPublished =
    typeof parsed.telegramPublished === 'boolean'
      ? parsed.telegramPublished
      : statusRaw === 'evaluated' && telegramMessageIds.length > 0;

  const safeError =
    typeof parsed.error === 'string' && parsed.error.trim()
      ? sanitizeCoachError(parsed.error, secret, cfg.endpointUrl)
      : undefined;

  const updated: WritingCoachJobRecord = {
    ...existing,
    status: statusRaw,
    externalQueueId:
      typeof parsed.queueId === 'string' && parsed.queueId.trim()
        ? cleanSingleLine(parsed.queueId, 128)
        : existing.externalQueueId,
    telegramPublished: existing.telegramPublished || telegramPublished,
    telegramMessageIds:
      telegramMessageIds.length > 0 ? telegramMessageIds : existing.telegramMessageIds,
    nextRetryAt: statusRaw === 'failed' ? null : existing.nextRetryAt,
    lastError: statusRaw === 'failed' ? safeError || 'Evaluation failed in Coach Worker.' : undefined,
    ...(statusRaw === 'queued' && !existing.queuedAt ? { queuedAt: nowIso } : {}),
    ...(statusRaw === 'evaluated' ? { evaluatedAt: nowIso, retrySnapshot: undefined } : {}),
    updatedAt: nowIso,
  };
  await saveJob(env, updated);

  return {
    status: 200,
    body: {
      ok: true,
      submissionId,
      status: updated.status,
      telegramPublished: updated.telegramPublished,
      telegramMessageIds: updated.telegramMessageIds,
    },
  };
}

async function requireTeacherOrAdminCaller(c: WritingCoachContext): Promise<VerifiedFirebaseCaller> {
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
  if (!membership.isTeacher && !membership.isAdmin) {
    throw new HttpError(403, 'Instructor or administrator access required.');
  }
  return caller;
}

export function registerWritingCoachRoutes(app: Hono<WritingCoachHonoEnv>) {
  // Server-to-server callback from the existing external Telegram AI Writing Coach Worker
  app.post('/api/integrations/writing-coach/callback', async (c) => {
    try {
      const rl = await hitRateLimit(c.env, {
        bucket: 'writing-coach-callback',
        windowMs: 60_000,
        maxCount: 120,
      }).catch(() => ({ allowed: true }));
      if (!rl.allowed) {
        return c.json({ error: 'Too many callback requests.' }, 429);
      }

      const rawBody = await c.req.text();
      if (rawBody.length > 64_000) {
        return c.json({ error: 'Callback payload is too large.' }, 413);
      }
      const result = await applyWritingCoachCallback(c.env, rawBody, {
        timestamp: c.req.header('X-Writing-Coach-Timestamp'),
        signature: c.req.header('X-Writing-Coach-Signature'),
      });
      return c.json(result.body, result.status as 200 | 400 | 401 | 404 | 503);
    } catch {
      return c.json({ error: 'Unable to process Writing Coach callback.' }, 500);
    }
  });

  // Safe configuration & queue status (never exposes URL or shared secret)
  app.get('/api/admin/writing/coach-status', async (c) => {
    try {
      await requireTeacherOrAdminCaller(c);
      const status = await getWritingCoachStatus(c.env);
      return c.json(status);
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      return c.json(
        { error: err instanceof HttpError ? err.message : 'Unable to load AI Writing Coach status.' },
        status as 400 | 401 | 403 | 500 | 503
      );
    }
  });

  // Recent Coach delivery jobs (summary only — no student email or essay body)
  app.get('/api/admin/writing/coach-jobs', async (c) => {
    try {
      await requireTeacherOrAdminCaller(c);
      const jobs = await listWritingCoachJobs(c.env, 50);
      return c.json({ jobs });
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      return c.json(
        { error: err instanceof HttpError ? err.message : 'Unable to load AI Writing Coach jobs.' },
        status as 400 | 401 | 403 | 500 | 503
      );
    }
  });

  // Manual teacher/admin retry for failed/pending/unconfigured submissions
  app.post('/api/admin/writing/coach-retry', async (c) => {
    try {
      const caller = await requireTeacherOrAdminCaller(c);
      const body = (await c.req.json().catch(() => ({}))) as { submissionId?: unknown };
      const submissionId = typeof body.submissionId === 'string' ? body.submissionId.trim() : '';
      if (!submissionId || !isValidFirestoreId(submissionId)) {
        return c.json({ error: 'A valid submissionId is required.' }, 400);
      }

      const submission = await fsGetDoc<WritingSubmissionForTelegram>(
        c.env,
        'writingSubmissions',
        submissionId,
        caller.idToken
      );
      if (!submission) {
        return c.json({ error: 'Writing submission not found.' }, 404);
      }
      if (submission.status !== 'submitted') {
        return c.json(
          { ok: false, error: 'Only submitted writing assignments can be sent to the AI Writing Coach.' },
          400
        );
      }

      const outcome = await dispatchWritingSubmissionToCoach(
        c.env,
        { ...submission, id: submission.id || submissionId },
        { forceRetry: true }
      );
      return c.json(
        {
          ok: outcome.ok,
          status: outcome.status,
          duplicatePrevented: Boolean(outcome.duplicatePrevented),
          job: toPublicSummary(outcome.job),
          ...(outcome.error ? { error: outcome.error } : {}),
        },
        outcome.status === 'locked' ? 409 : outcome.status === 'unconfigured' ? 503 : 200
      );
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      return c.json(
        { error: err instanceof HttpError ? err.message : 'Unable to retry AI Writing Coach dispatch.' },
        status as 400 | 401 | 403 | 500 | 503
      );
    }
  });
}
