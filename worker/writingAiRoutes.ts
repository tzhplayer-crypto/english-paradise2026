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
  fsGetDoc,
  fsListDocs,
  fsQueryDocsByField,
  resolveCallerMembership,
} from './firestoreClient.ts';
import { enforceDeviceSessionForRequest } from './deviceSessionRoutes.ts';
import {
  cacheWritingAiFeedbackAtomic,
  claimWritingAiJobOne,
  claimWritingAiJobsBatch,
  completeWritingAiJobAtomic,
  enqueueWritingAiJobAtomic,
  failWritingAiJobAtomic,
  getWritingAiJobAtomic,
  getWritingDailyQuotaAtomic,
  hitRateLimit,
  listWritingAiJobsAtomic,
  releaseWritingDailyQuotaAtomic,
  reserveWritingDailyQuotaAtomic,
  retryWritingAiJobAtomic,
  type WritingAiJobRecord,
} from './stateClient.ts';
import {
  evaluateWritingWithGemini,
  MAX_WRITING_AI_INPUT_CHARS,
  REQUIRED_WRITING_GEMINI_MODEL,
  resolveWritingGeminiApiKeys,
  sanitizeWritingAiError,
  type WritingAiFeedback,
} from './writingAiEvaluator.ts';
import { extractPrivateImageKitWritingPath } from '../server/writingTelegram.ts';
import { PROTECTED_LESSON_PREVIEWS } from '../server/protectedLessons.ts';
import { getYangonDateString } from '../src/utils/yangonTime.ts';
import type { WritingSubmission } from '../src/types.ts';

export const DEFAULT_WRITING_DAILY_LIMIT = 2;
export const WRITING_AI_LEASE_MS = 120_000;
export const WRITING_AI_MAX_ATTEMPTS = 6;
export const DEFAULT_WRITING_CRON_MAX_JOBS = 4;
export const DEFAULT_WRITING_CRON_CONCURRENCY = 2;

type WritingAiHonoEnv = {
  Bindings: WorkerEnv;
  Variables: { verifiedCaller: VerifiedFirebaseCaller };
};
type WritingAiContext = Context<WritingAiHonoEnv>;

function getDailyLimit(env: WorkerEnv): number {
  const raw = Number(env.WRITING_AI_DAILY_LIMIT || DEFAULT_WRITING_DAILY_LIMIT);
  if (!Number.isFinite(raw) || raw < 1) return DEFAULT_WRITING_DAILY_LIMIT;
  return Math.min(20, Math.floor(raw));
}

function cleanSingleLine(raw: unknown, maxLen: number): string {
  return typeof raw === 'string' ? raw.replace(/[\r\n\0]+/g, ' ').trim().slice(0, maxLen) : '';
}

function isValidAttachmentProvider(
  raw: unknown
): raw is 'imagekit' | 'cloudflare-r2' | 'server-private' {
  return raw === 'imagekit' || raw === 'cloudflare-r2' || raw === 'server-private';
}

function isLessonFreePreview(lessonId: string): boolean {
  return PROTECTED_LESSON_PREVIEWS.some(
    (l) => l.id === lessonId && l.isPublished && l.isFreePreview === true
  );
}

async function requireAuthenticatedCaller(c: WritingAiContext): Promise<VerifiedFirebaseCaller> {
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
  return caller;
}

async function requireTeacherOrAdminCaller(c: WritingAiContext): Promise<VerifiedFirebaseCaller> {
  const caller = await requireAuthenticatedCaller(c);
  const membership = await resolveCallerMembership(c.env, caller);
  if (!membership.isTeacher && !membership.isAdmin) {
    throw new HttpError(403, 'Instructor or administrator access required.');
  }
  return caller;
}

function toSafeJobSummary(job: WritingAiJobRecord) {
  return {
    jobId: job.jobId,
    submissionId: job.submissionId,
    studentId: job.studentId,
    studentName: job.studentName,
    assignmentTitle: job.assignmentTitle,
    yangonDate: job.yangonDate,
    status: job.status,
    attempts: job.attempts,
    maxAttempts: job.maxAttempts,
    nextRetryAt: job.nextRetryAt ? new Date(job.nextRetryAt).toISOString() : null,
    lastErrorCode: job.lastErrorCode,
    lastErrorCategory: job.lastErrorCategory,
    lastErrorMessage: job.lastErrorMessage,
    lastHttpStatus: job.lastHttpStatus,
    hasCachedFeedback: job.hasCachedFeedback,
    modelUsed: job.modelUsed || REQUIRED_WRITING_GEMINI_MODEL,
    createdAt: new Date(job.createdAt).toISOString(),
    updatedAt: new Date(job.updatedAt).toISOString(),
    completedAt: job.completedAt ? new Date(job.completedAt).toISOString() : null,
  };
}

function isFeedbackShapeValid(raw: unknown): raw is WritingAiFeedback {
  if (!raw || typeof raw !== 'object') return false;
  const obj = raw as Partial<WritingAiFeedback>;
  return (
    typeof obj.feedbackText === 'string' &&
    obj.feedbackText.trim().length >= 20 &&
    typeof obj.correctedVersion === 'string' &&
    obj.correctedVersion.trim().length >= 10 &&
    typeof obj.explanationsBurmese === 'string' &&
    obj.explanationsBurmese.trim().length >= 15
  );
}

async function getServiceTokenOrThrow(env: WorkerEnv): Promise<string> {
  if (!hasServiceAccountSecret(env)) {
    throw new HttpError(
      503,
      'Server database credentials are not configured yet. Please contact the administrator.',
      'SERVICE_ACCOUNT_MISSING'
    );
  }
  const token = await mintServiceAccountFirestoreToken(env).catch(() => null);
  if (!token) {
    throw new HttpError(
      503,
      'Unable to obtain server database credentials right now. Please try again shortly.',
      'SERVICE_ACCOUNT_UNAVAILABLE'
    );
  }
  return token;
}

async function patchSubmissionAiState(
  env: WorkerEnv,
  saToken: string,
  submissionId: string,
  fields: Record<string, unknown>
): Promise<void> {
  const cleanFields: Record<string, unknown> = {};
  const maskPaths: string[] = [];
  for (const [k, v] of Object.entries(fields)) {
    if (v === undefined) continue;
    cleanFields[k] = v;
    maskPaths.push(k);
  }
  if (maskPaths.length === 0) return;

  await fsCommit(
    env,
    [
      {
        collection: 'writingSubmissions',
        docId: submissionId,
        fields: cleanFields,
        updateMaskPaths: maskPaths,
        serverTimestampFields: ['updatedAt'],
        mustExist: true,
      },
    ],
    saToken
  );
}

/**
 * Processes a single claimed writing AI job with strict durability guarantees:
 * 1. If valid Gemini feedback is already cached in DO SQLite, skip Gemini and persist directly to Firestore.
 * 2. Otherwise check Firestore; if already completed with valid feedback, complete the job without calling Gemini.
 * 3. Call Gemini using ONLY `gemini-3.5-flash-lite`.
 * 4. Cache valid feedback in DO SQLite BEFORE attempting Firestore persistence.
 * 5. Mark the job `completed` ONLY AFTER Firestore commit succeeds.
 */
export async function executeClaimedWritingAiJob(
  env: WorkerEnv,
  job: WritingAiJobRecord,
  options: {
    fetchFn?: typeof fetch;
    nowMs?: number;
    saToken?: string | null;
  } = {}
): Promise<{
  submissionId: string;
  outcome: 'completed' | 'pending_retry' | 'needs_attention';
  usedCachedFeedback?: boolean;
  geminiCalled?: boolean;
  errorCode?: string;
}> {
  const nowMs = options.nowMs ?? Date.now();
  const keys = resolveWritingGeminiApiKeys(env);
  const saToken =
    options.saToken ??
    (hasServiceAccountSecret(env) ? await mintServiceAccountFirestoreToken(env).catch(() => null) : null);

  if (!saToken) {
    const failed = await failWritingAiJobAtomic(env, {
      submissionId: job.submissionId,
      errorCode: 'FIRESTORE_AUTH_UNAVAILABLE',
      errorCategory: 'config_error',
      errorMessage: 'Server database credentials unavailable; will retry automatically.',
      retryable: true,
      nowMs,
    });
    return {
      submissionId: job.submissionId,
      outcome: failed.status === 'pending' ? 'pending_retry' : 'needs_attention',
      geminiCalled: false,
      errorCode: 'FIRESTORE_AUTH_UNAVAILABLE',
    };
  }

  let feedback: WritingAiFeedback | null = isFeedbackShapeValid(job.cachedFeedback)
    ? job.cachedFeedback
    : null;
  let usedCachedFeedback = Boolean(feedback);
  let geminiCalled = false;

  // Step 1: Load submission & avoid duplicate Gemini charges if already completed in Firestore
  if (!feedback) {
    const submission = await fsGetDoc<WritingSubmission>(
      env,
      'writingSubmissions',
      job.submissionId,
      saToken
    ).catch(() => null);

    if (!submission) {
      const failed = await failWritingAiJobAtomic(env, {
        submissionId: job.submissionId,
        errorCode: 'SUBMISSION_NOT_FOUND',
        errorCategory: 'invalid_request',
        errorMessage: 'Saved writing submission could not be found in Firestore.',
        retryable: false,
        forceNeedsAttention: true,
        nowMs,
      });
      return {
        submissionId: job.submissionId,
        outcome: failed.status === 'pending' ? 'pending_retry' : 'needs_attention',
        geminiCalled: false,
        errorCode: 'SUBMISSION_NOT_FOUND',
      };
    }

    if (submission.aiStatus === 'completed' && typeof submission.aiFeedback === 'string' && submission.aiFeedback.trim().length >= 20) {
      await completeWritingAiJobAtomic(env, {
        submissionId: job.submissionId,
        modelUsed: submission.aiModel || REQUIRED_WRITING_GEMINI_MODEL,
        nowMs,
      });
      return {
        submissionId: job.submissionId,
        outcome: 'completed',
        geminiCalled: false,
      };
    }

    // Best-effort status reflection in Firestore while DO lease owns execution
    await patchSubmissionAiState(env, saToken, job.submissionId, {
      aiStatus: 'processing',
      aiAttemptCount: job.attempts + 1,
      aiMaxAttempts: job.maxAttempts,
    }).catch(() => {});

    geminiCalled = true;
    const evalRes = await evaluateWritingWithGemini(
      env,
      {
        lessonTitle: submission.lessonTitle || 'Writing Assignment',
        promptTitle: submission.promptTitle || submission.lessonTitle || 'Writing Assignment',
        writingType: submission.writingType || 'essay',
        content: submission.content || '',
      },
      {
        fetchFn: options.fetchFn,
        nowMs,
      }
    );

    if (!evalRes.ok) {
      const failed = await failWritingAiJobAtomic(env, {
        submissionId: job.submissionId,
        errorCode: evalRes.errorCode,
        errorCategory: evalRes.errorCategory,
        errorMessage: evalRes.errorMessage,
        httpStatus: evalRes.httpStatus,
        retryable: evalRes.retryable,
        retryAfterMs: evalRes.retryAfterMs,
        nowMs,
      });

      await patchSubmissionAiState(env, saToken, job.submissionId, {
        aiStatus: failed.status,
        aiAttemptCount: failed.attempts,
        aiMaxAttempts: job.maxAttempts,
        aiErrorCode: evalRes.errorCode.slice(0, 80),
        aiErrorMessage: sanitizeWritingAiError(evalRes.errorMessage, keys).slice(0, 360),
        aiNextRetryAt: failed.nextRetryAt ? new Date(failed.nextRetryAt).toISOString() : '',
      }).catch(() => {});

      return {
        submissionId: job.submissionId,
        outcome: failed.status === 'pending' ? 'pending_retry' : 'needs_attention',
        geminiCalled: true,
        errorCode: evalRes.errorCode,
      };
    }

    feedback = evalRes.feedback;

    // Critical durability barrier: cache valid Gemini output in DO SQLite BEFORE writing Firestore.
    await cacheWritingAiFeedbackAtomic(env, {
      submissionId: job.submissionId,
      feedback,
      modelUsed: feedback.model,
      nowMs,
    }).catch(() => {});
  }

  // Step 2: Persist valid feedback to Firestore; NEVER mark job completed before this succeeds.
  try {
    await patchSubmissionAiState(env, saToken, job.submissionId, {
      aiStatus: 'completed',
      aiFeedback: feedback.feedbackText.slice(0, 16_000),
      aiCorrectedVersion: feedback.correctedVersion.slice(0, 16_000),
      aiExplanationsBurmese: feedback.explanationsBurmese.slice(0, 12_000),
      aiCoherenceComment: (feedback.coherenceComment || '').slice(0, 4_000),
      aiStrengths: feedback.strengths.slice(0, 10),
      aiImprovementPriorities: feedback.improvementPriorities.slice(0, 10),
      aiIsIeltsTask: feedback.isIeltsTask,
      ...(feedback.ieltsNote ? { aiIeltsNote: feedback.ieltsNote.slice(0, 2_000) } : {}),
      aiNeedsClearerSubmission: feedback.needsClearerSubmission,
      aiModel: feedback.model.slice(0, 80),
      aiAttemptCount: job.attempts + 1,
      aiMaxAttempts: job.maxAttempts,
      aiErrorCode: '',
      aiErrorMessage: '',
      aiNextRetryAt: '',
      aiCompletedAt: feedback.evaluatedAt,
    });
  } catch (err) {
    const safeErr = sanitizeWritingAiError(
      err instanceof Error ? err.message : 'Failed to save AI feedback to Firestore.',
      keys
    );
    // Keep cached_feedback_json intact so next retry writes Firestore without calling Gemini again.
    const failed = await failWritingAiJobAtomic(env, {
      submissionId: job.submissionId,
      errorCode: 'FIRESTORE_SAVE_FAILED',
      errorCategory: 'transient_server',
      errorMessage: `Feedback generated and cached; waiting to retry Firestore save (${safeErr.slice(0, 120)}).`,
      retryable: true,
      nowMs,
    });
    return {
      submissionId: job.submissionId,
      outcome: failed.status === 'pending' ? 'pending_retry' : 'needs_attention',
      usedCachedFeedback,
      geminiCalled,
      errorCode: 'FIRESTORE_SAVE_FAILED',
    };
  }

  // Step 3: Only after Firestore commit succeeded, mark DO job completed.
  await completeWritingAiJobAtomic(env, {
    submissionId: job.submissionId,
    modelUsed: feedback.model,
    nowMs,
  });

  return {
    submissionId: job.submissionId,
    outcome: 'completed',
    usedCachedFeedback,
    geminiCalled,
  };
}

/**
 * Attempts immediate execution of a single queued job (used for fast UX via waitUntil
 * or admin manual retry). Protected by atomic DO lease so cron cannot double-process it.
 */
export async function processWritingAiJobById(
  env: WorkerEnv,
  submissionId: string,
  options: { fetchFn?: typeof fetch; nowMs?: number } = {}
): Promise<{
  processed: boolean;
  outcome?: 'completed' | 'pending_retry' | 'needs_attention';
  usedCachedFeedback?: boolean;
  geminiCalled?: boolean;
  errorCode?: string;
}> {
  const claim = await claimWritingAiJobOne(env, {
    submissionId,
    leaseMs: WRITING_AI_LEASE_MS,
    nowMs: options.nowMs,
  });
  if (!claim.claimed || !claim.job) {
    return { processed: false };
  }
  const result = await executeClaimedWritingAiJob(env, claim.job, options);
  return { processed: true, ...result };
}

/**
 * Cron processor with bounded concurrency and automatic stale-lease recovery.
 * Scales safely for 200+ submissions/day without overwhelming Gemini rate limits.
 */
export async function processDueWritingAiJobs(
  env: WorkerEnv,
  options: {
    maxJobs?: number;
    concurrency?: number;
    leaseMs?: number;
    fetchFn?: typeof fetch;
    nowMs?: number;
  } = {}
): Promise<{
  reclaimed: number;
  claimed: number;
  completed: number;
  retried: number;
  needsAttention: number;
  maxObservedConcurrency: number;
}> {
  const maxJobs = Math.max(1, Math.min(20, options.maxJobs ?? DEFAULT_WRITING_CRON_MAX_JOBS));
  const concurrency = Math.max(1, Math.min(5, options.concurrency ?? DEFAULT_WRITING_CRON_CONCURRENCY));
  const leaseMs = options.leaseMs ?? WRITING_AI_LEASE_MS;
  const nowMs = options.nowMs ?? Date.now();

  const batch = await claimWritingAiJobsBatch(env, {
    limit: maxJobs,
    leaseMs,
    nowMs,
  });
  if (batch.items.length === 0) {
    return {
      reclaimed: batch.reclaimedCount,
      claimed: 0,
      completed: 0,
      retried: 0,
      needsAttention: 0,
      maxObservedConcurrency: 0,
    };
  }

  const saToken = hasServiceAccountSecret(env)
    ? await mintServiceAccountFirestoreToken(env).catch(() => null)
    : null;

  let completed = 0;
  let retried = 0;
  let needsAttention = 0;
  let cursor = 0;
  let active = 0;
  let maxObservedConcurrency = 0;

  const worker = async () => {
    while (cursor < batch.items.length) {
      const idx = cursor;
      cursor += 1;
      const job = batch.items[idx];
      active += 1;
      if (active > maxObservedConcurrency) maxObservedConcurrency = active;
      try {
        const res = await executeClaimedWritingAiJob(env, job, {
          fetchFn: options.fetchFn,
          nowMs,
          saToken,
        });
        if (res.outcome === 'completed') completed += 1;
        else if (res.outcome === 'pending_retry') retried += 1;
        else needsAttention += 1;
      } finally {
        active -= 1;
      }
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(concurrency, batch.items.length) }, () => worker())
  );

  return {
    reclaimed: batch.reclaimedCount,
    claimed: batch.items.length,
    completed,
    retried,
    needsAttention,
    maxObservedConcurrency,
  };
}

function hydrateSubmissionWithJob(
  sub: WritingSubmission,
  job?: WritingAiJobRecord | null
): WritingSubmission {
  if (!job) return sub;
  // Never report `completed` unless feedback text is actually saved on the Firestore record.
  const hasSavedFeedback =
    typeof sub.aiFeedback === 'string' && sub.aiFeedback.trim().length >= 20;
  const effectiveStatus =
    sub.aiStatus === 'completed' && hasSavedFeedback
      ? 'completed'
      : job.status === 'completed' && !hasSavedFeedback
        ? 'processing'
        : job.status;
  return {
    ...sub,
    aiStatus: effectiveStatus,
    aiAttemptCount: Math.max(Number(sub.aiAttemptCount || 0), job.attempts),
    aiMaxAttempts: job.maxAttempts,
    aiModel: sub.aiModel || job.modelUsed || REQUIRED_WRITING_GEMINI_MODEL,
    ...(job.lastErrorCode && effectiveStatus !== 'completed' ? { aiErrorCode: job.lastErrorCode } : {}),
    ...(job.lastErrorMessage && effectiveStatus !== 'completed'
      ? { aiErrorMessage: job.lastErrorMessage }
      : {}),
    ...(job.nextRetryAt && effectiveStatus === 'pending'
      ? { aiNextRetryAt: new Date(job.nextRetryAt).toISOString() }
      : {}),
  };
}

export function registerWritingAiRoutes(app: Hono<WritingAiHonoEnv>) {
  // 1. Remaining daily submission quota in Asia/Yangon calendar day (2/day default)
  app.get('/api/writing/quota', async (c) => {
    try {
      const caller = await requireAuthenticatedCaller(c);
      const yangonDate = getYangonDateString();
      const limit = getDailyLimit(c.env);
      const quota = await getWritingDailyQuotaAtomic(c.env, {
        studentId: caller.uid,
        yangonDate,
        maxPerDay: limit,
      });
      return c.json({
        ok: true,
        yangonDate: quota.yangonDate,
        limit: quota.limit,
        used: quota.used,
        remaining: quota.remaining,
        timezone: 'Asia/Yangon',
      });
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      return c.json(
        { error: err instanceof HttpError ? err.message : 'Unable to load daily writing quota.' },
        status as 400 | 401 | 403 | 500 | 503
      );
    }
  });

  // 2. Server-authoritative website writing submission + AI queue enqueue (ZERO Telegram calls)
  app.post('/api/writing/submissions', async (c) => {
    let reservedQuota = false;
    let reservedStudentId = '';
    let reservedYangonDate = '';
    let reservedSubmissionId = '';
    const dailyLimit = getDailyLimit(c.env);

    try {
      const caller = await requireAuthenticatedCaller(c);
      const rl = await hitRateLimit(c.env, {
        bucket: `writing-ai-submit:${caller.uid}`,
        windowMs: 60_000,
        maxCount: 15,
      });
      if (!rl.allowed) {
        return c.json(
          { error: 'Too many requests. Please wait a moment and try again.' },
          429
        );
      }

      const membership = await resolveCallerMembership(c.env, caller);
      const body = (await c.req.json().catch(() => ({}))) as {
        id?: unknown;
        submissionId?: unknown;
        idempotencyKey?: unknown;
        lessonId?: unknown;
        lessonTitle?: unknown;
        writingType?: unknown;
        promptTitle?: unknown;
        content?: unknown;
        attachmentUrl?: unknown;
        attachmentFilename?: unknown;
        attachmentMimeType?: unknown;
        attachmentSizeBytes?: unknown;
        attachmentStorageProvider?: unknown;
      };

      const lessonId = cleanSingleLine(body.lessonId, 128);
      if (!lessonId || !isValidFirestoreId(lessonId)) {
        return c.json({ error: 'A valid lessonId is required.' }, 400);
      }

      const hasAccess =
        membership.hasLessonAccess ||
        membership.isAdmin ||
        membership.isTeacher ||
        isLessonFreePreview(lessonId);
      if (!hasAccess) {
        return c.json(
          {
            error: 'An active membership is required to submit writing assignments for this lesson.',
            code: 'MEMBERSHIP_REQUIRED',
          },
          403
        );
      }

      const rawContent = typeof body.content === 'string' ? body.content.trim() : '';
      if (!rawContent) {
        return c.json({ error: 'Please write your English response before submitting.' }, 400);
      }
      if (rawContent.length > MAX_WRITING_AI_INPUT_CHARS) {
        return c.json(
          {
            error: `Writing response exceeds the ${MAX_WRITING_AI_INPUT_CHARS.toLocaleString()} character limit.`,
          },
          400
        );
      }

      const requestedId = cleanSingleLine(body.submissionId || body.id, 128);
      if (requestedId && !isValidFirestoreId(requestedId)) {
        return c.json({ error: 'Invalid submissionId format.' }, 400);
      }
      const submissionId =
        requestedId ||
        `ws_${caller.uid.slice(0, 8)}_${Date.now()}_${crypto.randomUUID().slice(0, 6)}`;

      const headerIdemKey = cleanSingleLine(c.req.header('X-Idempotency-Key'), 180);
      const bodyIdemKey = cleanSingleLine(body.idempotencyKey, 180);
      const idempotencyKey = headerIdemKey || bodyIdemKey || `ep-ai-writing:${submissionId}`;

      const lessonTitle = cleanSingleLine(body.lessonTitle, 200) || 'Writing Lesson';
      const promptTitle = cleanSingleLine(body.promptTitle, 240) || lessonTitle;
      const writingType = cleanSingleLine(body.writingType, 80) || 'essay';
      const studentName =
        cleanSingleLine(membership.profile?.displayName || caller.name, 120) || 'Student';
      const studentEmail = cleanSingleLine(caller.email || membership.email, 200);
      if (studentEmail.length < 3) {
        return c.json(
          { error: 'Your account is missing a valid email address. Please sign in again.' },
          400
        );
      }

      const attachmentUrl = cleanSingleLine(body.attachmentUrl, 1000);
      const attachmentFields: Record<string, string | number> = {};
      if (attachmentUrl) {
        if (attachmentUrl.includes('/api/private/writing-attachments/ik-')) {
          const check = extractPrivateImageKitWritingPath(attachmentUrl, caller.uid);
          if (!check.ok) {
            return c.json({ error: 'Attachment does not belong to your account.' }, 403);
          }
        } else if (!/^\/api\/private\/writing-attachments\//.test(attachmentUrl) && !/^https:\/\//i.test(attachmentUrl)) {
          return c.json({ error: 'Invalid attachment URL.' }, 400);
        }
        attachmentFields.attachmentUrl = attachmentUrl;
        const attName = cleanSingleLine(body.attachmentFilename, 255);
        const attMime = cleanSingleLine(body.attachmentMimeType, 120);
        if (attName) attachmentFields.attachmentFilename = attName;
        if (attMime) attachmentFields.attachmentMimeType = attMime;
        if (
          typeof body.attachmentSizeBytes === 'number' &&
          Number.isFinite(body.attachmentSizeBytes) &&
          body.attachmentSizeBytes >= 0 &&
          body.attachmentSizeBytes <= 26_214_400
        ) {
          attachmentFields.attachmentSizeBytes = Math.round(body.attachmentSizeBytes);
        }
        if (isValidAttachmentProvider(body.attachmentStorageProvider)) {
          attachmentFields.attachmentStorageProvider = body.attachmentStorageProvider;
        }
      }

      const saToken = await getServiceTokenOrThrow(c.env);
      const nowMs = Date.now();
      const yangonDate = getYangonDateString(nowMs);

      // Idempotency check BEFORE reserving quota or writing Firestore
      const existingDoc = await fsGetDoc<WritingSubmission>(
        c.env,
        'writingSubmissions',
        submissionId,
        saToken
      ).catch(() => null);

      if (existingDoc) {
        if (existingDoc.studentId !== caller.uid) {
          return c.json({ error: 'You cannot modify another student\'s submission.' }, 403);
        }
        if (existingDoc.status === 'submitted' || existingDoc.status === 'reviewed') {
          const enq = await enqueueWritingAiJobAtomic(c.env, {
            submissionId,
            idempotencyKey,
            studentId: caller.uid,
            studentName: existingDoc.studentName || studentName,
            assignmentTitle: `${existingDoc.lessonTitle} — ${existingDoc.promptTitle}`,
            yangonDate: existingDoc.yangonDate || yangonDate,
            maxAttempts: WRITING_AI_MAX_ATTEMPTS,
            nowMs,
          }).catch(() => null);
          const quota = await getWritingDailyQuotaAtomic(c.env, {
            studentId: caller.uid,
            yangonDate,
            maxPerDay: dailyLimit,
          });
          return c.json(
            {
              ok: true,
              deduplicated: true,
              submissionId,
              status: existingDoc.status,
              aiStatus:
                existingDoc.aiStatus || enq?.job.status || 'pending',
              yangonDate: existingDoc.yangonDate || yangonDate,
              quota: {
                yangonDate: quota.yangonDate,
                limit: quota.limit,
                used: quota.used,
                remaining: quota.remaining,
              },
              ...(enq?.job ? { job: toSafeJobSummary(enq.job) } : {}),
            },
            200
          );
        }
      }

      // Check DO job idempotency by idempotencyKey even if a caller reused the key with a new ID
      const existingJobsForStudent = await listWritingAiJobsAtomic(c.env, {
        studentId: caller.uid,
        limit: 50,
      }).catch(() => ({ counts: { pending: 0, processing: 0, completed: 0, needs_attention: 0 }, jobs: [] }));
      const matchedJob = existingJobsForStudent.jobs.find(
        (j) => j.idempotencyKey === idempotencyKey
      );
      if (matchedJob) {
        const quota = await getWritingDailyQuotaAtomic(c.env, {
          studentId: caller.uid,
          yangonDate,
          maxPerDay: dailyLimit,
        });
        return c.json(
          {
            ok: true,
            deduplicated: true,
            submissionId: matchedJob.submissionId,
            status: 'submitted',
            aiStatus: matchedJob.status,
            yangonDate: matchedJob.yangonDate,
            quota: {
              yangonDate: quota.yangonDate,
              limit: quota.limit,
              used: quota.used,
              remaining: quota.remaining,
            },
            job: toSafeJobSummary(matchedJob),
          },
          200
        );
      }

      // Atomic daily quota reservation in single-threaded DO SQLite (2 per Myanmar calendar day)
      const reserve = await reserveWritingDailyQuotaAtomic(c.env, {
        studentId: caller.uid,
        yangonDate,
        submissionId,
        maxPerDay: dailyLimit,
      });
      if (!reserve.ok) {
        return c.json(
          {
            ok: false,
            code: reserve.code,
            error: reserve.error,
            quota: {
              yangonDate: reserve.yangonDate,
              limit: reserve.limit,
              used: reserve.used,
              remaining: reserve.remaining,
            },
          },
          429
        );
      }
      reservedQuota = reserve.reserved;
      reservedStudentId = caller.uid;
      reservedYangonDate = yangonDate;
      reservedSubmissionId = submissionId;

      const wordCount = rawContent.split(/\s+/).filter(Boolean).length;
      const isDraftUpdate = Boolean(
        existingDoc &&
          (existingDoc.status === 'draft' || existingDoc.status === 'needs_revision')
      );

      // Save authoritative submission to Firestore BEFORE accepting & BEFORE Gemini runs.
      try {
        if (isDraftUpdate) {
          const updateFields: Record<string, unknown> = {
            content: rawContent,
            wordCount,
            status: 'submitted',
            source: 'web',
            yangonDate,
            aiStatus: 'pending',
            aiAttemptCount: 0,
            aiMaxAttempts: WRITING_AI_MAX_ATTEMPTS,
            aiModel: REQUIRED_WRITING_GEMINI_MODEL,
            aiErrorCode: '',
            aiErrorMessage: '',
            aiNextRetryAt: '',
            ...attachmentFields,
          };
          await fsCommit(
            c.env,
            [
              {
                collection: 'writingSubmissions',
                docId: submissionId,
                fields: updateFields,
                updateMaskPaths: Object.keys(updateFields),
                serverTimestampFields: ['updatedAt'],
                mustExist: true,
              },
            ],
            saToken
          );
        } else {
          await fsCommit(
            c.env,
            [
              {
                collection: 'writingSubmissions',
                docId: submissionId,
                fields: {
                  id: submissionId,
                  lessonId,
                  lessonTitle,
                  studentId: caller.uid,
                  userId: caller.uid,
                  studentName,
                  studentEmail,
                  writingType,
                  promptTitle,
                  content: rawContent,
                  wordCount,
                  ...attachmentFields,
                  status: 'submitted',
                  source: 'web',
                  yangonDate,
                  aiStatus: 'pending',
                  aiAttemptCount: 0,
                  aiMaxAttempts: WRITING_AI_MAX_ATTEMPTS,
                  aiModel: REQUIRED_WRITING_GEMINI_MODEL,
                },
                serverTimestampFields: ['createdAt', 'updatedAt'],
              },
            ],
            saToken
          );
        }
      } catch (fsErr) {
        // Release the reserved quota slot because Firestore persistence failed.
        if (reservedQuota) {
          await releaseWritingDailyQuotaAtomic(c.env, {
            studentId: reservedStudentId,
            yangonDate: reservedYangonDate,
            submissionId: reservedSubmissionId,
            maxPerDay: dailyLimit,
          }).catch(() => {});
          reservedQuota = false;
        }
        throw new HttpError(
          503,
          `Unable to save your writing submission right now. Your daily allowance was not used. (${sanitizeWritingAiError(fsErr, []).slice(0, 120)})`,
          'FIRESTORE_WRITE_FAILED'
        );
      }

      // Enqueue durable job in CFO_STATE SQLite queue
      let jobSummary: ReturnType<typeof toSafeJobSummary> | undefined;
      let queuePendingRecovery = false;
      try {
        const assignmentTitle =
          promptTitle && promptTitle.toLowerCase() !== lessonTitle.toLowerCase()
            ? `${lessonTitle} — ${promptTitle}`
            : lessonTitle;
        const enq = await enqueueWritingAiJobAtomic(c.env, {
          submissionId,
          idempotencyKey,
          studentId: caller.uid,
          studentName,
          assignmentTitle,
          yangonDate,
          maxAttempts: WRITING_AI_MAX_ATTEMPTS,
          nowMs,
        });
        jobSummary = toSafeJobSummary(enq.job);
      } catch {
        queuePendingRecovery = true;
      }

      // Best-effort non-blocking immediate start for fast UX; cron handles all retries/recovery.
      if (!queuePendingRecovery && c.executionCtx?.waitUntil) {
        c.executionCtx.waitUntil(
          processWritingAiJobById(c.env, submissionId).catch(() => {})
        );
      }

      return c.json(
        {
          ok: true,
          submissionId,
          status: 'submitted',
          aiStatus: 'pending',
          yangonDate,
          quota: {
            yangonDate: reserve.yangonDate,
            limit: reserve.limit,
            used: reserve.used,
            remaining: reserve.remaining,
          },
          ...(queuePendingRecovery ? { queuePendingRecovery: true } : {}),
          ...(jobSummary ? { job: jobSummary } : {}),
        },
        202
      );
    } catch (err) {
      if (reservedQuota && reservedStudentId && reservedYangonDate && reservedSubmissionId) {
        await releaseWritingDailyQuotaAtomic(c.env, {
          studentId: reservedStudentId,
          yangonDate: reservedYangonDate,
          submissionId: reservedSubmissionId,
          maxPerDay: dailyLimit,
        }).catch(() => {});
      }
      const status = err instanceof HttpError ? err.status : 500;
      return c.json(
        {
          ok: false,
          error: err instanceof HttpError ? err.message : 'Unable to submit writing assignment.',
          ...(err instanceof HttpError && err.code ? { code: err.code } : {}),
        },
        status as 400 | 401 | 403 | 409 | 429 | 500 | 503
      );
    }
  });

  // 3. UID-isolated student submission history (or teacher/admin scope=all)
  app.get('/api/writing/submissions', async (c) => {
    try {
      const caller = await requireAuthenticatedCaller(c);
      const scope = (c.req.query('scope') || '').trim();
      const membership = await resolveCallerMembership(c.env, caller);
      const wantAll = scope === 'all' && (membership.isTeacher || membership.isAdmin);
      if (scope === 'all' && !wantAll) {
        return c.json({ error: 'Instructor or administrator access required.' }, 403);
      }

      const token =
        hasServiceAccountSecret(c.env)
          ? (await mintServiceAccountFirestoreToken(c.env).catch(() => null)) || caller.idToken
          : caller.idToken;

      const docs = wantAll
        ? await fsListDocs<WritingSubmission>(c.env, 'writingSubmissions', token, 100)
        : await fsQueryDocsByField<WritingSubmission>(
            c.env,
            'writingSubmissions',
            'studentId',
            caller.uid,
            token,
            50
          );

      const jobList = await listWritingAiJobsAtomic(c.env, {
        ...(wantAll ? {} : { studentId: caller.uid }),
        limit: 100,
      }).catch(() => ({ counts: { pending: 0, processing: 0, completed: 0, needs_attention: 0 }, jobs: [] }));
      const jobMap = new Map(jobList.jobs.map((j) => [j.submissionId, j]));

      const hydrated = docs
        .filter((d) => wantAll || d.studentId === caller.uid)
        .map((d) => hydrateSubmissionWithJob(d, jobMap.get(d.id)));

      const quota = await getWritingDailyQuotaAtomic(c.env, {
        studentId: caller.uid,
        yangonDate: getYangonDateString(),
        maxPerDay: getDailyLimit(c.env),
      }).catch(() => null);

      return c.json({
        ok: true,
        submissions: hydrated,
        ...(quota ? { quota } : {}),
      });
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      return c.json(
        { error: err instanceof HttpError ? err.message : 'Unable to load writing submissions.' },
        status as 400 | 401 | 403 | 500 | 503
      );
    }
  });

  // 4. UID-isolated single submission fetch
  app.get('/api/writing/submissions/:submissionId', async (c) => {
    try {
      const caller = await requireAuthenticatedCaller(c);
      const submissionId = (c.req.param('submissionId') || '').trim();
      if (!submissionId || !isValidFirestoreId(submissionId)) {
        return c.json({ error: 'Invalid submissionId.' }, 400);
      }

      const token =
        hasServiceAccountSecret(c.env)
          ? (await mintServiceAccountFirestoreToken(c.env).catch(() => null)) || caller.idToken
          : caller.idToken;
      const doc = await fsGetDoc<WritingSubmission>(c.env, 'writingSubmissions', submissionId, token);
      if (!doc) {
        return c.json({ error: 'Writing submission not found.' }, 404);
      }
      const membership = await resolveCallerMembership(c.env, caller);
      if (doc.studentId !== caller.uid && !membership.isTeacher && !membership.isAdmin) {
        return c.json({ error: 'You are not authorized to view this submission.' }, 403);
      }

      const job = await getWritingAiJobAtomic(c.env, submissionId, false).catch(() => null);
      return c.json({
        ok: true,
        submission: hydrateSubmissionWithJob({ ...doc, id: doc.id || submissionId }, job),
      });
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      return c.json(
        { error: err instanceof HttpError ? err.message : 'Unable to load writing submission.' },
        status as 400 | 401 | 403 | 404 | 500 | 503
      );
    }
  });

  // 5. Admin safe status (booleans & counts only — never secrets or student essays)
  app.get('/api/admin/writing/ai-status', async (c) => {
    try {
      await requireTeacherOrAdminCaller(c);
      const list = await listWritingAiJobsAtomic(c.env, { limit: 1 });
      return c.json({
        ok: true,
        model: REQUIRED_WRITING_GEMINI_MODEL,
        dailyLimitPerStudent: getDailyLimit(c.env),
        apiKeyConfigured: resolveWritingGeminiApiKeys(c.env).length > 0,
        serviceAccountConfigured: hasServiceAccountSecret(c.env),
        counts: list.counts,
      });
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      return c.json(
        { error: err instanceof HttpError ? err.message : 'Unable to load AI Writing status.' },
        status as 400 | 401 | 403 | 500 | 503
      );
    }
  });

  // 6. Admin AI Writing Queue list (no essays, no student emails, no secrets)
  app.get('/api/admin/writing/ai-jobs', async (c) => {
    try {
      await requireTeacherOrAdminCaller(c);
      const statusFilter = (c.req.query('status') || '').trim();
      const list = await listWritingAiJobsAtomic(c.env, {
        ...(statusFilter ? { status: statusFilter } : {}),
        limit: 100,
      });
      return c.json({
        ok: true,
        model: REQUIRED_WRITING_GEMINI_MODEL,
        counts: list.counts,
        jobs: list.jobs.map(toSafeJobSummary),
      });
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      return c.json(
        { error: err instanceof HttpError ? err.message : 'Unable to load AI Writing queue.' },
        status as 400 | 401 | 403 | 500 | 503
      );
    }
  });

  // 7. Admin manual retry for needs_attention / pending jobs (never re-runs completed submissions)
  app.post('/api/admin/writing/ai-jobs/:submissionId/retry', async (c) => {
    try {
      await requireTeacherOrAdminCaller(c);
      const submissionId = (c.req.param('submissionId') || '').trim();
      if (!submissionId || !isValidFirestoreId(submissionId)) {
        return c.json({ error: 'Invalid submissionId.' }, 400);
      }

      const retryRes = await retryWritingAiJobAtomic(c.env, { submissionId });
      if (!retryRes.ok) {
        return c.json(
          { ok: false, code: retryRes.code, error: retryRes.error },
          (retryRes.status === 404 ? 404 : retryRes.status === 409 ? 409 : 400) as 400 | 404 | 409
        );
      }

      // Sync Firestore state back to pending so student sees accurate status immediately
      if (hasServiceAccountSecret(c.env)) {
        const saToken = await mintServiceAccountFirestoreToken(c.env).catch(() => null);
        if (saToken) {
          await patchSubmissionAiState(c.env, saToken, submissionId, {
            aiStatus: 'pending',
            aiErrorCode: '',
            aiErrorMessage: '',
            aiNextRetryAt: '',
          }).catch(() => {});
        }
      }

      const runNow = c.req.query('runNow') !== 'false';
      if (runNow) {
        const execResult = await processWritingAiJobById(c.env, submissionId);
        const latestJob = await getWritingAiJobAtomic(c.env, submissionId, false).catch(() => retryRes.job);
        return c.json({
          ok: true,
          requeued: true,
          processed: execResult.processed,
          outcome: execResult.outcome || 'pending_retry',
          usedCachedFeedback: Boolean(execResult.usedCachedFeedback),
          geminiCalled: Boolean(execResult.geminiCalled),
          job: latestJob ? toSafeJobSummary(latestJob) : toSafeJobSummary(retryRes.job),
        });
      }

      return c.json({
        ok: true,
        requeued: true,
        processed: false,
        job: toSafeJobSummary(retryRes.job),
      });
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      return c.json(
        { error: err instanceof HttpError ? err.message : 'Unable to retry AI Writing job.' },
        status as 400 | 401 | 403 | 404 | 409 | 500 | 503
      );
    }
  });
}
