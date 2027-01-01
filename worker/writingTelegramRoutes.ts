import type { Context, Hono } from 'hono';
import {
  HttpError,
  isValidFirestoreId,
  type VerifiedFirebaseCaller,
  type WorkerEnv,
} from './types.ts';
import { verifyBearerHeader } from './firebaseAuth.ts';
import { fsGetDoc, resolveCallerMembership } from './firestoreClient.ts';
import { hitRateLimit } from './stateClient.ts';
import {
  deliverWritingSubmissionToTelegramWorker,
  getWorkerWritingTelegramStatus,
  listWritingTelegramLogsWorker,
} from './writingTelegram.ts';
import {
  dispatchWritingSubmissionToCoach,
  resolveWritingCoachConfig,
} from './writingCoachBridge.ts';
import type { WritingSubmissionForTelegram } from '../server/writingTelegram.ts';

import { enforceDeviceSessionForRequest } from './deviceSessionRoutes.ts';

type WritingTgHonoEnv = {
  Bindings: WorkerEnv;
  Variables: { verifiedCaller: VerifiedFirebaseCaller };
};
type WritingTgContext = Context<WritingTgHonoEnv>;

async function requireCaller(c: WritingTgContext): Promise<VerifiedFirebaseCaller> {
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

function safeError(c: WritingTgContext, err: unknown, fallback: string) {
  const status = err instanceof HttpError ? err.status : 500;
  const message = err instanceof HttpError ? err.message : fallback;
  const code = err instanceof HttpError ? err.code : undefined;
  return c.json(
    { error: message, ...(code ? { code } : {}) },
    status as 400 | 401 | 403 | 404 | 429 | 500 | 503
  );
}

export function registerWritingTelegramRoutes(app: Hono<WritingTgHonoEnv>) {
  // Student (owner) or Teacher/Admin triggers notification AFTER submission is saved in Firestore
  app.post('/api/writing/notify-telegram', async (c) => {
    try {
      const caller = await requireCaller(c);
      const rl = await hitRateLimit(c.env, {
        bucket: `writing-tg-notify:${caller.uid}`,
        windowMs: 60_000,
        maxCount: 15,
      });
      if (!rl.allowed) {
        return c.json(
          { error: 'Too many notification attempts. Please wait a moment and try again.' },
          429
        );
      }

      const body = (await c.req.json().catch(() => ({}))) as { submissionId?: unknown };
      const submissionId = typeof body.submissionId === 'string' ? body.submissionId.trim() : '';
      if (!submissionId || !isValidFirestoreId(submissionId)) {
        return c.json({ error: 'A valid submissionId is required.' }, 400);
      }

      // Always read the authoritative saved document from Firestore (never trust client text/email/URLs)
      const submission = await fsGetDoc<WritingSubmissionForTelegram>(
        c.env,
        'writingSubmissions',
        submissionId,
        caller.idToken
      );
      if (!submission) {
        return c.json({ error: 'Writing submission not found.' }, 404);
      }

      const membership = await resolveCallerMembership(c.env, caller);
      const isOwner = submission.studentId === caller.uid;
      if (!isOwner && !membership.isTeacher && !membership.isAdmin) {
        return c.json({ error: 'You are not authorized to notify for this submission.' }, 403);
      }

      if (submission.status !== 'submitted') {
        return c.json(
          { ok: false, skipped: true, reason: 'Only submitted assignments trigger Telegram notifications.' },
          200
        );
      }

      const normalizedSubmission = {
        ...submission,
        id: submission.id || submissionId,
      };

      // When the existing external Telegram AI Writing Coach Worker is configured,
      // route through the authenticated Coach bridge (it evaluates via WRITING_QUEUE + Gemini
      // and publishes writing + feedback to the existing Coach group without duplicating messages).
      const coachCfg = resolveWritingCoachConfig(c.env);
      if (coachCfg.configured) {
        const coachOutcome = await dispatchWritingSubmissionToCoach(c.env, normalizedSubmission);
        return c.json(
          {
            ok: coachOutcome.ok,
            status: coachOutcome.status,
            coachStatus: coachOutcome.job.status,
            routedTo: 'writing_coach',
            idempotencyKey: coachOutcome.job.idempotencyKey,
            duplicatePrevented: Boolean(coachOutcome.duplicatePrevented),
            attachmentPresent: coachOutcome.job.attachmentPresent,
            attachmentProcessable: coachOutcome.job.attachmentProcessable,
            ...(coachOutcome.job.attachmentReason
              ? { attachmentReason: coachOutcome.job.attachmentReason }
              : {}),
            telegramPublished: coachOutcome.job.telegramPublished,
            ...(coachOutcome.job.nextRetryAt ? { nextRetryAt: coachOutcome.job.nextRetryAt } : {}),
            ...(coachOutcome.error ? { error: coachOutcome.error } : {}),
          },
          coachOutcome.status === 'locked' ? 409 : 200
        );
      }

      // Preserve existing direct Writing Telegram delivery when Coach Worker env vars are not yet set.
      const outcome = await deliverWritingSubmissionToTelegramWorker(c.env, normalizedSubmission);

      return c.json(
        {
          ok: outcome.ok,
          status: outcome.status,
          coachStatus: 'unconfigured',
          routedTo: 'writing_telegram',
          duplicatePrevented: Boolean(outcome.duplicatePrevented),
          textStatus: outcome.log.textStatus,
          attachmentStatus: outcome.log.attachmentStatus,
          ...(outcome.error ? { error: outcome.error } : {}),
        },
        outcome.status === 'locked' ? 409 : 200
      );
    } catch (err) {
      return safeError(c, err, 'Unable to send writing Telegram notification.');
    }
  });

  // Teacher / Admin configuration status (safe booleans only — never exposes token or group ID)
  app.get('/api/admin/writing/telegram-status', async (c) => {
    try {
      const caller = await requireCaller(c);
      const membership = await resolveCallerMembership(c.env, caller);
      if (!membership.isTeacher && !membership.isAdmin) {
        return c.json({ error: 'Instructor or administrator access required.' }, 403);
      }
      return c.json(getWorkerWritingTelegramStatus(c.env));
    } catch (err) {
      return safeError(c, err, 'Unable to load Writing Telegram status.');
    }
  });

  // Teacher / Admin delivery logs list (separate from payment logs)
  app.get('/api/admin/writing/telegram-logs', async (c) => {
    try {
      const caller = await requireCaller(c);
      const membership = await resolveCallerMembership(c.env, caller);
      if (!membership.isTeacher && !membership.isAdmin) {
        return c.json({ error: 'Instructor or administrator access required.' }, 403);
      }
      const logs = await listWritingTelegramLogsWorker(c.env, caller.idToken, 50);
      return c.json({ logs });
    } catch (err) {
      return safeError(c, err, 'Unable to load Writing Telegram logs.');
    }
  });

  // Teacher / Admin manual retry for failed or partial deliveries
  app.post('/api/admin/writing/telegram-retry', async (c) => {
    try {
      const caller = await requireCaller(c);
      const membership = await resolveCallerMembership(c.env, caller);
      if (!membership.isTeacher && !membership.isAdmin) {
        return c.json({ error: 'Instructor or administrator access required.' }, 403);
      }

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

      const outcome = await deliverWritingSubmissionToTelegramWorker(
        c.env,
        { ...submission, id: submission.id || submissionId },
        { forceRetry: true }
      );

      return c.json(
        {
          ok: outcome.ok,
          status: outcome.status,
          duplicatePrevented: Boolean(outcome.duplicatePrevented),
          log: outcome.log,
          ...(outcome.error ? { error: outcome.error } : {}),
        },
        outcome.status === 'locked' ? 409 : 200
      );
    } catch (err) {
      return safeError(c, err, 'Unable to retry Writing Telegram notification.');
    }
  });
}
