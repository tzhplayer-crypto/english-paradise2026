import type { WorkerEnv } from './types.ts';
import {
  buildWritingTelegramMessages,
  extractPrivateImageKitWritingPath,
  getPublicWritingTelegramStatus,
  resolveWritingTelegramConfig,
  sanitizeWritingTelegramError,
  sendWritingAttachmentBufferToTelegram,
  sendWritingAttachmentFallbackNoticeToTelegram,
  sendWritingTextMessagesToTelegram,
  type WritingSubmissionForTelegram,
  type WritingTelegramLogRecord,
} from '../server/writingTelegram.ts';
import { downloadPrivateImageKitFile, isImageKitConfigured, sanitizeImageKitError } from './imagekit.ts';
import { MAX_WRITING_ATTACHMENT_BYTES } from './paymentValidation.ts';
import {
  acquireInFlightLock,
  releaseInFlightLock,
  stateKvGet,
  stateKvSet,
} from './stateClient.ts';
import { hasServiceAccountSecret, mintServiceAccountFirestoreToken } from './firebaseAuth.ts';
import { fsCommit, fsGetDoc, fsListDocs } from './firestoreClient.ts';

export const WRITING_TG_LOGS_COLLECTION = 'writingTelegramLogs';
const KV_LOG_PREFIX = 'writing-tg:log:';
const KV_LOG_INDEX_KEY = 'writing-tg:index';
const KV_LOCK_PREFIX = 'writing-tg:lock:';
const MAX_KV_INDEX_ITEMS = 100;

export interface WritingTelegramDeliveryOutcome {
  ok: boolean;
  status: 'sent' | 'partial' | 'failed' | 'already_sent' | 'locked';
  duplicatePrevented?: boolean;
  log: WritingTelegramLogRecord;
  error?: string;
}

export function getWorkerWritingTelegramStatus(env: WorkerEnv) {
  return getPublicWritingTelegramStatus(env.TELEGRAM_BOT_TOKEN, env.TELEGRAM_WRITING_GROUP_ID);
}

async function readExistingLog(
  env: WorkerEnv,
  submissionId: string,
  serviceToken?: string | null
): Promise<WritingTelegramLogRecord | null> {
  if (serviceToken) {
    const fsDoc = await fsGetDoc<WritingTelegramLogRecord>(
      env,
      WRITING_TG_LOGS_COLLECTION,
      submissionId,
      serviceToken
    ).catch(() => null);
    if (fsDoc) return fsDoc;
  }
  return stateKvGet<WritingTelegramLogRecord>(env, `${KV_LOG_PREFIX}${submissionId}`).catch(
    () => null
  );
}

async function persistLog(
  env: WorkerEnv,
  record: WritingTelegramLogRecord,
  serviceToken?: string | null
): Promise<void> {
  // Always persist in Durable Object KV for atomic dedupe & instant readback
  await stateKvSet(env, `${KV_LOG_PREFIX}${record.submissionId}`, record, null).catch(() => {});

  const index = (await stateKvGet<string[]>(env, KV_LOG_INDEX_KEY).catch(() => null)) || [];
  const nextIndex = [record.submissionId, ...index.filter((id) => id !== record.submissionId)].slice(
    0,
    MAX_KV_INDEX_ITEMS
  );
  await stateKvSet(env, KV_LOG_INDEX_KEY, nextIndex, null).catch(() => {});

  // Also persist separately to Firestore writingTelegramLogs/{submissionId} when service account is configured
  if (serviceToken) {
    const fields: Record<string, unknown> = {
      id: record.submissionId,
      submissionId: record.submissionId,
      studentId: record.studentId.slice(0, 128),
      studentName: record.studentName.slice(0, 120),
      lessonTitle: record.lessonTitle.slice(0, 200),
      status: record.status,
      textStatus: record.textStatus,
      attachmentStatus: record.attachmentStatus,
      messageIds: record.messageIds.slice(0, 20),
      attemptCount: record.attemptCount,
    };
    if (record.attachmentFilename) fields.attachmentFilename = record.attachmentFilename.slice(0, 255);
    if (record.attachmentMessageId) fields.attachmentMessageId = record.attachmentMessageId.slice(0, 64);
    if (record.lastError) fields.lastError = record.lastError.slice(0, 400);
    if (record.attachmentError) fields.attachmentError = record.attachmentError.slice(0, 400);
    if (record.sentAt) fields.sentAt = record.sentAt.slice(0, 64);

    await fsCommit(
      env,
      [
        {
          collection: WRITING_TG_LOGS_COLLECTION,
          docId: record.submissionId,
          fields,
          serverTimestampFields: record.createdAt ? ['updatedAt'] : ['createdAt', 'updatedAt'],
        },
      ],
      serviceToken
    ).catch((err) => {
      console.error('[writing-telegram] Failed to write Firestore log', {
        submissionId: record.submissionId,
        reason: err instanceof Error ? err.message.slice(0, 160) : 'Firestore write error',
      });
    });
  }
}

export async function listWritingTelegramLogsWorker(
  env: WorkerEnv,
  adminBearerToken: string,
  maxItems = 50
): Promise<WritingTelegramLogRecord[]> {
  const limit = Math.max(1, Math.min(100, maxItems));
  const merged = new Map<string, WritingTelegramLogRecord>();

  // Load from Firestore (authorized teacher/admin token)
  const fsLogs = await fsListDocs<WritingTelegramLogRecord>(
    env,
    WRITING_TG_LOGS_COLLECTION,
    adminBearerToken,
    limit
  ).catch(() => [] as WritingTelegramLogRecord[]);
  for (const item of fsLogs) {
    if (item?.submissionId) merged.set(item.submissionId, item);
  }

  // Merge Durable Object KV logs so entries are visible even if service account isn't active
  const index = (await stateKvGet<string[]>(env, KV_LOG_INDEX_KEY).catch(() => null)) || [];
  for (const id of index.slice(0, limit)) {
    if (merged.has(id)) continue;
    const rec = await stateKvGet<WritingTelegramLogRecord>(env, `${KV_LOG_PREFIX}${id}`).catch(
      () => null
    );
    if (rec?.submissionId) merged.set(rec.submissionId, rec);
  }

  return Array.from(merged.values())
    .sort((a, b) => Date.parse(b.updatedAt || '') - Date.parse(a.updatedAt || ''))
    .slice(0, limit);
}

/**
 * Safely delivers a submitted writing assignment (text + optional private ImageKit attachment)
 * to the dedicated Writing Assignments Telegram group (`TELEGRAM_WRITING_GROUP_ID`).
 *
 * Guarantees:
 * - Never sends to payment Telegram group (`TELEGRAM_GROUP_ID` / `TELEGRAM_CHAT_ID`).
 * - Prevents duplicate text/attachment delivery via atomic in-flight lock + persistent logs.
 * - Retrying a `partial` delivery sends only the missing attachment.
 */
export async function deliverWritingSubmissionToTelegramWorker(
  env: WorkerEnv,
  submission: WritingSubmissionForTelegram,
  options: {
    forceRetry?: boolean;
    fetchFn?: typeof fetch;
    sleepFn?: (ms: number) => Promise<void>;
  } = {}
): Promise<WritingTelegramDeliveryOutcome> {
  const submissionId = submission.id.trim();
  const lockKey = `${KV_LOCK_PREFIX}${submissionId}`;
  const acquired = await acquireInFlightLock(env, lockKey, 45_000).catch(() => false);

  const nowIso = new Date().toISOString();
  const hasAttachment = Boolean(submission.attachmentUrl && submission.attachmentUrl.trim());
  const serviceToken = hasServiceAccountSecret(env)
    ? await mintServiceAccountFirestoreToken(env).catch(() => null)
    : null;

  if (!acquired) {
    const current =
      (await readExistingLog(env, submissionId, serviceToken)) || {
        id: submissionId,
        submissionId,
        studentId: submission.studentId,
        studentName: submission.studentName,
        lessonTitle: submission.lessonTitle,
        status: 'sending' as const,
        textStatus: 'pending' as const,
        attachmentStatus: hasAttachment ? ('pending' as const) : ('none' as const),
        messageIds: [],
        attemptCount: 1,
        updatedAt: nowIso,
      };
    return {
      ok: false,
      status: 'locked',
      duplicatePrevented: true,
      log: current,
      error: 'A Telegram delivery attempt for this submission is already in progress.',
    };
  }

  try {
    const existing = await readExistingLog(env, submissionId, serviceToken);
    const alreadySentCompletely =
      existing &&
      existing.status === 'sent' &&
      existing.textStatus === 'sent' &&
      (!hasAttachment || existing.attachmentStatus === 'sent');

    if (alreadySentCompletely) {
      return {
        ok: true,
        status: 'already_sent',
        duplicatePrevented: true,
        log: existing,
      };
    }

    const baseLog: WritingTelegramLogRecord = {
      id: submissionId,
      submissionId,
      studentId: submission.studentId,
      studentName: submission.studentName.slice(0, 120),
      lessonTitle: submission.lessonTitle.slice(0, 200),
      status: 'sending',
      textStatus: existing?.textStatus === 'sent' ? 'sent' : 'pending',
      attachmentStatus: !hasAttachment
        ? 'none'
        : existing?.attachmentStatus === 'sent'
          ? 'sent'
          : 'pending',
      ...(submission.attachmentFilename
        ? { attachmentFilename: submission.attachmentFilename.slice(0, 255) }
        : {}),
      messageIds: Array.isArray(existing?.messageIds) ? [...existing.messageIds] : [],
      ...(existing?.attachmentMessageId ? { attachmentMessageId: existing.attachmentMessageId } : {}),
      attemptCount: (existing?.attemptCount || 0) + 1,
      createdAt: existing?.createdAt || nowIso,
      updatedAt: nowIso,
    };

    const cfg = resolveWritingTelegramConfig(
      env.TELEGRAM_BOT_TOKEN,
      env.TELEGRAM_WRITING_GROUP_ID
    );
    if (!cfg.configured) {
      const failedLog: WritingTelegramLogRecord = {
        ...baseLog,
        status: 'failed',
        textStatus: baseLog.textStatus === 'sent' ? 'sent' : 'failed',
        attachmentStatus:
          hasAttachment && baseLog.attachmentStatus !== 'sent' ? 'failed' : baseLog.attachmentStatus,
        lastError: cfg.configError || 'Writing Telegram group is not configured.',
        updatedAt: new Date().toISOString(),
      };
      await persistLog(env, failedLog, serviceToken);
      return {
        ok: false,
        status: 'failed',
        log: failedLog,
        error: failedLog.lastError,
      };
    }

    // Step 1: Send complete written response text (skip if already sent on a previous partial attempt)
    if (baseLog.textStatus !== 'sent') {
      const messages = buildWritingTelegramMessages(submission);
      const textRes = await sendWritingTextMessagesToTelegram({
        botToken: cfg.botToken,
        chatId: cfg.chatId,
        messages,
        fetchFn: options.fetchFn,
        sleepFn: options.sleepFn,
      });

      if (!textRes.ok) {
        const safeErr = sanitizeWritingTelegramError(
          textRes.error || 'Failed to send writing notification.',
          cfg.botToken,
          cfg.chatId
        );
        const failedLog: WritingTelegramLogRecord = {
          ...baseLog,
          status: 'failed',
          textStatus: 'failed',
          messageIds: [...baseLog.messageIds, ...textRes.messageIds],
          lastError: safeErr,
          updatedAt: new Date().toISOString(),
        };
        await persistLog(env, failedLog, serviceToken);
        return {
          ok: false,
          status: 'failed',
          log: failedLog,
          error: safeErr,
        };
      }

      baseLog.textStatus = 'sent';
      baseLog.messageIds = [...baseLog.messageIds, ...textRes.messageIds];
      baseLog.lastError = undefined;
    }

    // Step 2: Securely fetch private ImageKit attachment & send to Telegram (skip if none or already sent)
    if (hasAttachment && baseLog.attachmentStatus !== 'sent') {
      let attachmentFailureReason = '';
      const pathCheck = extractPrivateImageKitWritingPath(
        submission.attachmentUrl,
        submission.studentId
      );

      if (!pathCheck.ok) {
        attachmentFailureReason = pathCheck.error;
      } else if (!isImageKitConfigured(env)) {
        attachmentFailureReason = 'ImageKit storage is not configured on the server.';
      } else {
        try {
          const downloaded = await downloadPrivateImageKitFile(env, pathCheck.normalizedPath, {
            allowedPrefix: '/eclub4u/writing-attachments/',
            maxBytes: MAX_WRITING_ATTACHMENT_BYTES,
            timeoutMs: 25_000,
          });
          const sendAttRes = await sendWritingAttachmentBufferToTelegram({
            botToken: cfg.botToken,
            chatId: cfg.chatId,
            bytes: downloaded.bytes,
            filename: submission.attachmentFilename || pathCheck.baseName,
            mimeType: submission.attachmentMimeType || downloaded.contentType,
            submissionId,
            studentName: submission.studentName,
            fetchFn: options.fetchFn,
            sleepFn: options.sleepFn,
          });
          if (sendAttRes.ok) {
            baseLog.attachmentStatus = 'sent';
            if (sendAttRes.messageId) {
              baseLog.attachmentMessageId = sendAttRes.messageId;
            }
            baseLog.attachmentError = undefined;
          } else {
            attachmentFailureReason = sendAttRes.error || 'Telegram attachment upload failed.';
          }
        } catch (err) {
          attachmentFailureReason = `Could not retrieve private attachment: ${sanitizeImageKitError(
            env,
            err
          )}`;
        }
      }

      if (attachmentFailureReason) {
        const safeAttErr = sanitizeWritingTelegramError(
          attachmentFailureReason,
          cfg.botToken,
          cfg.chatId
        );
        baseLog.attachmentStatus = 'failed';
        baseLog.attachmentError = safeAttErr;
        baseLog.lastError = safeAttErr;

        // Post an authorized fallback note in the private Writing group (never exposes public URL)
        await sendWritingAttachmentFallbackNoticeToTelegram({
          botToken: cfg.botToken,
          chatId: cfg.chatId,
          submissionId,
          studentName: submission.studentName,
          filename: submission.attachmentFilename,
          reason: safeAttErr,
          appUrl: env.APP_URL,
          fetchFn: options.fetchFn,
          sleepFn: options.sleepFn,
        }).catch(() => {});
      }
    }

    const finalStatus: 'sent' | 'partial' =
      hasAttachment && baseLog.attachmentStatus !== 'sent' ? 'partial' : 'sent';
    const finalLog: WritingTelegramLogRecord = {
      ...baseLog,
      status: finalStatus,
      ...(finalStatus === 'sent' ? { sentAt: new Date().toISOString() } : {}),
      updatedAt: new Date().toISOString(),
    };
    await persistLog(env, finalLog, serviceToken);

    return {
      ok: finalStatus === 'sent',
      status: finalStatus,
      log: finalLog,
      ...(finalStatus !== 'sent' && finalLog.attachmentError
        ? { error: finalLog.attachmentError }
        : {}),
    };
  } finally {
    await releaseInFlightLock(env, lockKey).catch(() => {});
  }
}
