import assert from 'node:assert/strict';
import test from 'node:test';
import {
  classifyPaymentAiError,
  computeNextRetryDelayMs,
  DEFAULT_BACKOFF_SCHEDULE_MS,
  DEFAULT_QUOTA_RETRY_MS,
  getRetryJobId,
  isRetryJobDue,
  parseRetryAfterMs,
} from '../worker/paymentAiRetry.ts';

test('Payment AI Retry: HTTP 429 temporary rate limit is retryable with Retry-After respect', () => {
  const classified = classifyPaymentAiError({
    httpStatus: 429,
    retryAfterHeader: '120',
    providerErrorStatus: 'RESOURCE_EXHAUSTED',
    providerErrorMessage: 'Rate limit exceeded per minute',
    reason: 'Gemini API quota exceeded (HTTP 429). Manual review required.',
  });
  assert.equal(classified.category, 'rate_limit');
  assert.equal(classified.retryable, true);
  assert.equal(classified.notifyAdmin, false);
  assert.equal(classified.retryAfterMs, 120_000);

  const delay1 = computeNextRetryDelayMs(classified, 1, {});
  assert.ok(delay1 >= 120_000);
});

test('Payment AI Retry: HTTP 429 daily/monthly quota exhaustion uses controlled long retry interval', () => {
  const classified = classifyPaymentAiError({
    httpStatus: 429,
    providerErrorStatus: 'RESOURCE_EXHAUSTED',
    providerErrorMessage: 'Quota exceeded for quota metric RequestsPerDay free tier',
    reason: 'Gemini API quota exceeded (HTTP 429).',
  });
  assert.equal(classified.category, 'quota_exhausted');
  assert.equal(classified.retryable, true);
  const delay1 = computeNextRetryDelayMs(classified, 1, {});
  assert.ok(delay1 >= DEFAULT_QUOTA_RETRY_MS);
  // Should not spam every minute
  assert.ok(delay1 >= 60 * 60 * 1000);
});

test('Payment AI Retry: HTTP 500/502/503/504 use exponential backoff schedule', () => {
  for (const status of [500, 502, 503, 504]) {
    const classified = classifyPaymentAiError({
      httpStatus: status,
      reason: `Gemini API returned HTTP ${status}.`,
    });
    assert.equal(classified.category, 'transient_server');
    assert.equal(classified.retryable, true);
  }

  const c = classifyPaymentAiError({ httpStatus: 503, reason: 'Service unavailable' });
  assert.equal(computeNextRetryDelayMs(c, 1, {}), DEFAULT_BACKOFF_SCHEDULE_MS[0]); // 1m
  assert.equal(computeNextRetryDelayMs(c, 2, {}), DEFAULT_BACKOFF_SCHEDULE_MS[1]); // 5m
  assert.equal(computeNextRetryDelayMs(c, 3, {}), DEFAULT_BACKOFF_SCHEDULE_MS[2]); // 15m
  assert.equal(computeNextRetryDelayMs(c, 4, {}), DEFAULT_BACKOFF_SCHEDULE_MS[3]); // 1h
});

test('Payment AI Retry: network timeout and connection failures are retryable', () => {
  const timeoutErr = classifyPaymentAiError({
    httpStatus: null,
    providerErrorStatus: 'TIMEOUT',
    providerErrorMessage: 'The operation was aborted due to timeout',
    reason: 'Gemini OCR request timed out.',
  });
  assert.equal(timeoutErr.category, 'network_timeout');
  assert.equal(timeoutErr.retryable, true);

  const netErr = classifyPaymentAiError({
    httpStatus: null,
    providerErrorStatus: 'NETWORK_ERROR',
    providerErrorMessage: 'fetch failed ECONNRESET',
    reason: 'OCR processing failed.',
  });
  assert.equal(netErr.category, 'network_timeout');
  assert.equal(netErr.retryable, true);
});

test('Payment AI Retry: invalid API key / auth failure stops retries, alerts admin, and redacts secrets', () => {
  const secretKey = 'AIzaSyTestSecretKey1234567890';
  const classified = classifyPaymentAiError(
    {
      httpStatus: 401,
      providerErrorStatus: 'UNAUTHENTICATED',
      providerErrorMessage: `API key invalid: ${secretKey}`,
      reason: 'Gemini API returned HTTP 401.',
    },
    [secretKey]
  );
  assert.equal(classified.category, 'auth_error');
  assert.equal(classified.retryable, false);
  assert.equal(classified.notifyAdmin, true);
  assert.ok(!classified.sanitizedMessage.includes(secretKey));
});

test('Payment AI Retry: billing disabled stops retries and notifies admin', () => {
  const classified = classifyPaymentAiError({
    httpStatus: 403,
    providerErrorStatus: 'PERMISSION_DENIED',
    providerErrorMessage: 'BILLING_DISABLED for project',
    reason: 'Gemini API returned HTTP 403.',
  });
  assert.equal(classified.category, 'billing_error');
  assert.equal(classified.retryable, false);
  assert.equal(classified.notifyAdmin, true);
});

test('Payment AI Retry: invalid request / unsupported input routes straight to manual review', () => {
  const classified = classifyPaymentAiError({
    httpStatus: 400,
    providerErrorStatus: 'INVALID_ARGUMENT',
    providerErrorMessage: 'Unsupported image format',
    reason: 'Gemini API returned HTTP 400.',
  });
  assert.equal(classified.category, 'invalid_request');
  assert.equal(classified.retryable, false);
  assert.equal(classified.notifyAdmin, false);
});

test('Payment AI Retry: deterministic job IDs prevent duplicate jobs per payment & recover stuck processing', () => {
  assert.equal(getRetryJobId('sub_abc_123'), 'pair_sub_abc_123');

  const now = Date.parse('2026-12-27T10:00:00.000Z');
  const dueWaiting = {
    id: 'pair_1',
    paymentId: '1',
    status: 'waiting_retry',
    retryCount: 1,
    maxRetries: 5,
    errorCategory: 'rate_limit',
    lastErrorCode: 'HTTP_429_RATE_LIMIT',
    lastErrorMessage: 'temp',
    nextRetryAt: new Date(now - 1000).toISOString(),
    processingStartedAt: null,
    completedAt: null,
    createdAt: new Date(now - 60_000).toISOString(),
    updatedAt: new Date(now - 60_000).toISOString(),
  };
  assert.equal(isRetryJobDue(dueWaiting, now), true);

  const notDueWaiting = {
    ...dueWaiting,
    nextRetryAt: new Date(now + 60_000).toISOString(),
  };
  assert.equal(isRetryJobDue(notDueWaiting, now), false);

  const stuckProcessing = {
    ...dueWaiting,
    status: 'processing',
    processingStartedAt: new Date(now - 5 * 60 * 1000).toISOString(),
  };
  assert.equal(isRetryJobDue(stuckProcessing, now, 3 * 60 * 1000), true);

  const activeProcessing = {
    ...dueWaiting,
    status: 'processing',
    processingStartedAt: new Date(now - 15_000).toISOString(),
  };
  assert.equal(isRetryJobDue(activeProcessing, now, 3 * 60 * 1000), false);
});

test('Payment AI Retry: Retry-After parses both delta seconds and HTTP date headers', () => {
  const now = Date.parse('2026-12-27T10:00:00.000Z');
  assert.equal(parseRetryAfterMs('90', now), 90_000);
  const httpDate = new Date(now + 180_000).toUTCString();
  const parsed = parseRetryAfterMs(httpDate, now);
  assert.ok(parsed >= 179_000 && parsed <= 181_000);
  assert.equal(parseRetryAfterMs('', now), null);
});

test('Payment AI Retry: hasDurablePaymentProof strictly requires valid private ImageKit payment-proof path', async () => {
  const { hasDurablePaymentProof } = await import('../worker/paymentAiRetry.ts');
  assert.equal(hasDurablePaymentProof('/eclub4u/payment-proofs/pay_123.jpg'), true);
  assert.equal(hasDurablePaymentProof('/eclub4u/payment-proofs/'), false);
  assert.equal(hasDurablePaymentProof('/eclub4u/payment-proofs/../secret.jpg'), false);
  assert.equal(hasDurablePaymentProof('/uploads/public/foo.jpg'), false);
  assert.equal(hasDurablePaymentProof(''), false);
  assert.equal(hasDurablePaymentProof(null), false);
});

test('Payment AI Retry: buildUnexpectedOcrFailureResult classifies thrown timeouts, auth errors, and invalid errors accurately', async () => {
  const { buildUnexpectedOcrFailureResult } = await import('../worker/paymentAiRetry.ts');
  const secretKey = 'AIzaSySecretThrownKey999999999';

  const timeoutRes = buildUnexpectedOcrFailureResult(new Error('Request timed out after 12s'), [
    secretKey,
  ]);
  const timeoutCls = classifyPaymentAiError(timeoutRes, [secretKey]);
  assert.equal(timeoutCls.category, 'network_timeout');
  assert.equal(timeoutCls.retryable, true);
  assert.equal(timeoutRes.approved, false);

  const authErr = Object.assign(new Error(`Invalid API key ${secretKey}`), { status: 401 });
  const authRes = buildUnexpectedOcrFailureResult(authErr, [secretKey]);
  const authCls = classifyPaymentAiError(authRes, [secretKey]);
  assert.equal(authCls.category, 'auth_error');
  assert.equal(authCls.retryable, false);
  assert.equal(authCls.notifyAdmin, true);
  assert.ok(!authRes.reason.includes(secretKey));
  assert.ok(!authCls.sanitizedMessage.includes(secretKey));

  const badErr = new Error('Unexpected malformed receipt payload');
  const badRes = buildUnexpectedOcrFailureResult(badErr);
  const badCls = classifyPaymentAiError(badRes);
  assert.equal(badCls.category, 'invalid_request');
  assert.equal(badCls.retryable, false);
  assert.equal(badRes.approved, false);
});

test('Payment AI Retry: recordPaymentAiFailure never enqueues waiting_retry when proof is unavailable', async () => {
  const fs = await import('node:fs');
  const workerSrc = fs.readFileSync(new URL('../worker/index.ts', import.meta.url), 'utf8');
  const retrySrc = fs.readFileSync(new URL('../worker/paymentAiRetry.ts', import.meta.url), 'utf8');

  // Verify ImageKit failure skips OCR and logs IMAGEKIT_UPLOAD_FAILED; missing proof never schedules waiting_retry
  assert.ok(workerSrc.includes("if (imagekitUploadStatus === 'failed')"));
  assert.ok(workerSrc.includes("imagekitUploadStatus === 'stored' && hasDurablePaymentProof(uploadedIkFilePath)"));
  assert.ok(workerSrc.includes('recordPaymentAiProofUnavailable('));
  // Verify outer catch routes stored-proof unexpected exceptions through buildUnexpectedOcrFailureResult + recordPaymentAiFailure
  assert.ok(workerSrc.includes('buildUnexpectedOcrFailureResult(ocrErr, ocrSecrets)'));
  // Verify retry processor guards against missing-proof manual review jobs
  assert.ok(retrySrc.includes("job.lastErrorCode === 'IMAGEKIT_UPLOAD_FAILED'"));
  assert.ok(retrySrc.includes("job.lastErrorCode === 'PROOF_UNAVAILABLE'"));
});

test('Payment AI Retry: permanent AI error alert matches firestore.rules notification schema, admin query, and hourly dedupe', async () => {
  const { recordPaymentAiFailure } = await import('../worker/paymentAiRetry.ts');
  const secretKey = 'AIzaSyPermanentAlertSecretKey12345';
  const locks = new Set();
  const docs = new Map();
  const notificationCommits = [];
  const origFetch = globalThis.fetch;

  const mockEnv = {
    FIREBASE_PROJECT_ID: 'gen-lang-client-0307998828',
    FIRESTORE_DATABASE_ID: 'ai-studio-47e56bec-009f-4b38-90d4-91910b935708',
    ADMIN_EMAIL: 'tzhplayer6@gmail.com',
    GEMINI_API_KEY: secretKey,
    CFO_STATE: {
      idFromName: (name) => name,
      get: () => ({
        fetch: async (req, init) => {
          const url = new URL(typeof req === 'string' ? req : req.url);
          const body = init?.body ? JSON.parse(String(init.body)) : {};
          if (url.pathname === '/lock/acquire') {
            if (locks.has(body.lockKey)) {
              return new Response(JSON.stringify({ acquired: false }), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
              });
            }
            locks.add(body.lockKey);
            return new Response(JSON.stringify({ acquired: true }), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            });
          }
          return new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        },
      }),
    },
  };

  globalThis.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    const method = (init.method || 'GET').toUpperCase();
    if (url.includes(':runQuery') && method === 'POST') {
      // Return duplicate valid admin UID plus an invalid UID to verify filtering and deduplication
      return new Response(
        JSON.stringify([
          {
            document: {
              name: 'projects/p/databases/d/documents/users/admin_uid_1',
              fields: {
                uid: { stringValue: 'admin_uid_1' },
                email: { stringValue: 'tzhplayer6@gmail.com' },
              },
            },
          },
          {
            document: {
              name: 'projects/p/databases/d/documents/users/admin_uid_1',
              fields: {
                uid: { stringValue: 'admin_uid_1' },
                email: { stringValue: 'tzhplayer6@gmail.com' },
              },
            },
          },
          {
            document: {
              name: 'projects/p/databases/d/documents/users/bad',
              fields: {
                uid: { stringValue: 'invalid/uid/with/slashes' },
                email: { stringValue: 'tzhplayer6@gmail.com' },
              },
            },
          },
        ]),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes(':commit') && method === 'POST') {
      const body = JSON.parse(String(init.body || '{}'));
      for (const w of body.writes || []) {
        const name = w.update?.name || '';
        const parts = name.split('/');
        const col = parts[parts.length - 2];
        const id = parts[parts.length - 1];
        docs.set(`${col}/${id}`, w);
        if (col === 'notifications') {
          notificationCommits.push(w);
        }
      }
      return new Response(JSON.stringify({ writeResults: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (method === 'GET') {
      return new Response(JSON.stringify({ error: { status: 'NOT_FOUND' } }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    throw new Error(`Unexpected fetch in AI alert test: ${url}`);
  };

  try {
    const fixedNow = Date.parse('2026-12-28T10:15:00.000Z');
    const permanentFailure = {
      approved: false,
      httpStatus: 401,
      providerErrorStatus: 'UNAUTHENTICATED',
      providerErrorMessage: `API key invalid: ${secretKey}`,
      reason: 'Gemini API returned HTTP 401.',
    };

    const job1 = await recordPaymentAiFailure(mockEnv, {
      paymentId: 'pay_perm_1',
      userId: 'student_1',
      ocrResult: permanentFailure,
      proofAvailable: true,
      screenshotStorageFilePath: '/eclub4u/payment-proofs/pay_perm_1.jpg',
      firestoreToken: 'mock_token',
      nowMs: fixedNow,
    });
    assert.equal(job1?.status, 'permanent_error');
    assert.equal(notificationCommits.length, 1);

    const write = notificationCommits[0];
    const fields = write.update.fields;
    const allowedKeys = new Set([
      'id',
      'type',
      'title',
      'message',
      'targetType',
      'targetUserId',
      'actionRoute',
      'createdBy',
    ]);
    for (const k of Object.keys(fields)) {
      assert.ok(allowedKeys.has(k), `Unexpected notification field: ${k}`);
    }
    assert.equal(fields.type.stringValue, 'announcement');
    assert.equal(fields.targetType.stringValue, 'user');
    assert.equal(fields.targetUserId.stringValue, 'admin_uid_1');
    assert.equal(fields.actionRoute.stringValue, '/admin');
    assert.equal(fields.createdBy.stringValue, 'system:payment-ai');
    assert.ok(fields.title.stringValue.length >= 1 && fields.title.stringValue.length <= 160);
    assert.ok(fields.message.stringValue.length >= 1 && fields.message.stringValue.length <= 2000);
    assert.ok(!fields.message.stringValue.includes(secretKey));
    assert.equal(write.currentDocument?.exists, false);
    const createdAtTransform = (write.updateTransforms || []).find(
      (t) => t.fieldPath === 'createdAt'
    );
    assert.equal(createdAtTransform?.setToServerValue, 'REQUEST_TIME');

    // Matches AppContext.tsx admin query: where('targetUserId', '==', 'admin_uid_1')
    const matchedByQuery = notificationCommits.filter(
      (w) => w.update.fields.targetUserId?.stringValue === 'admin_uid_1'
    );
    assert.equal(matchedByQuery.length, 1);

    // Second failure within the same hour must be deduplicated by the hourly lock
    const job2 = await recordPaymentAiFailure(mockEnv, {
      paymentId: 'pay_perm_2',
      userId: 'student_2',
      ocrResult: permanentFailure,
      proofAvailable: true,
      screenshotStorageFilePath: '/eclub4u/payment-proofs/pay_perm_2.jpg',
      firestoreToken: 'mock_token',
      nowMs: fixedNow + 5 * 60 * 1000,
    });
    assert.equal(job2?.status, 'permanent_error');
    assert.equal(notificationCommits.length, 1);
  } finally {
    globalThis.fetch = origFetch;
  }
});

