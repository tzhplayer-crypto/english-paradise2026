import assert from 'node:assert/strict';
import test from 'node:test';
import worker from '../worker/index.ts';
import { base64UrlEncode } from '../worker/webPush.ts';
import {
  applyWritingCoachCallback,
  buildWritingCoachPayload,
  computeWritingCoachSignature,
  dispatchWritingSubmissionToCoach,
  getWritingCoachJob,
  processDueWritingCoachJobs,
  resolveWritingCoachConfig,
  validateWritingCoachEndpointUrl,
  verifyWritingCoachCallbackSignature,
} from '../worker/writingCoachBridge.ts';

const TEST_PROJECT_ID = 'gen-lang-client-0307998828';
const TEST_DB_ID = 'ai-studio-47e56bec-009f-4b38-90d4-91910b935708';
const TEST_ADMIN_EMAIL = 'tzhplayer6@gmail.com';
const API_ORIGIN = 'https://english-paradise-api.tzhplayer6.workers.dev';
const MOCK_COACH_URL = 'https://existing-writing-coach.example.workers.dev/api/website-submissions';
const MOCK_COACH_SECRET = 'coach_shared_secret_test_only_1234567890';
const MOCK_BOT_TOKEN = '123456789:AAFakeTestBotTokenForCoachBridgeOnly';
const MOCK_WRITING_GROUP_ID = '-1003333333333';
const MOCK_IK_PRIVATE_KEY = 'private_ik_coach_test_secret_never_leak';

function arrayBufferToPem(buf, label) {
  const bytes = new Uint8Array(buf);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  const b64 = btoa(binary);
  const lines = b64.match(/.{1,64}/g) || [];
  return `-----BEGIN ${label}-----\n${lines.join('\n')}\n-----END ${label}-----`;
}

let cachedHarnessPromise = null;
function getHarness() {
  if (!cachedHarnessPromise) {
    cachedHarnessPromise = (async () => {
      const kid = 'coach-bridge-test-kid-1';
      const [firebaseRsa, saRsa] = await Promise.all([
        crypto.subtle.generateKey(
          {
            name: 'RSASSA-PKCS1-v1_5',
            modulusLength: 2048,
            publicExponent: new Uint8Array([1, 0, 1]),
            hash: 'SHA-256',
          },
          true,
          ['sign', 'verify']
        ),
        crypto.subtle.generateKey(
          {
            name: 'RSASSA-PKCS1-v1_5',
            modulusLength: 2048,
            publicExponent: new Uint8Array([1, 0, 1]),
            hash: 'SHA-256',
          },
          true,
          ['sign', 'verify']
        ),
      ]);
      const pubJwk = await crypto.subtle.exportKey('jwk', firebaseRsa.publicKey);
      const jwksPayload = { keys: [{ ...pubJwk, kid, alg: 'RS256', use: 'sig' }] };
      const saPrivateKeyPem = arrayBufferToPem(
        await crypto.subtle.exportKey('pkcs8', saRsa.privateKey),
        'PRIVATE KEY'
      );

      async function signJwt(claims) {
        const enc = new TextEncoder();
        const now = Math.floor(Date.now() / 1000);
        const header = base64UrlEncode(enc.encode(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid })));
        const payload = base64UrlEncode(
          enc.encode(
            JSON.stringify({
              iss: `https://securetoken.google.com/${TEST_PROJECT_ID}`,
              aud: TEST_PROJECT_ID,
              iat: now - 5,
              exp: now + 3600,
              auth_time: now - 5,
              sub: claims.user_id,
              firebase: { sign_in_provider: 'google.com' },
              ...claims,
            })
          )
        );
        const signingInput = `${header}.${payload}`;
        const sig = await crypto.subtle.sign(
          'RSASSA-PKCS1-v1_5',
          firebaseRsa.privateKey,
          enc.encode(signingInput)
        );
        return `${signingInput}.${base64UrlEncode(new Uint8Array(sig))}`;
      }

      const serviceAccountJson = JSON.stringify({
        type: 'service_account',
        project_id: TEST_PROJECT_ID,
        private_key_id: 'sa-coach-test-1',
        private_key: saPrivateKeyPem,
        client_email: `coach-test@${TEST_PROJECT_ID}.iam.gserviceaccount.com`,
        token_uri: 'https://oauth2.googleapis.com/token',
      });

      return { jwksPayload, signJwt, serviceAccountJson };
    })();
  }
  return cachedHarnessPromise;
}

function createMockCfoState() {
  const kv = new Map();
  const locks = new Map();
  const devices = new Map();
  const rateCounts = new Map();

  return {
    idFromName: () => ({ toString: () => 'mock-do-id' }),
    get: () => ({
      fetch: async (url, init) => {
        const pathname = new URL(url).pathname;
        const body = init?.body ? JSON.parse(init.body) : {};

        if (pathname === '/ratelimit/hit') {
          const count = (rateCounts.get(body.bucket) || 0) + 1;
          rateCounts.set(body.bucket, count);
          return Response.json({ allowed: count <= (body.maxCount || 100), count });
        }
        if (pathname === '/lock/acquire') {
          const now = Date.now();
          const lockKey = body.lockKey || body.key;
          const exp = locks.get(lockKey) || 0;
          if (exp > now) return Response.json({ acquired: false, locked: true }, { status: 409 });
          locks.set(lockKey, now + (body.ttlMs || 30_000));
          return Response.json({ acquired: true, locked: false });
        }
        if (pathname === '/lock/release') {
          const lockKey = body.lockKey || body.key;
          locks.delete(lockKey);
          return Response.json({ ok: true });
        }
        if (pathname === '/kv/get') {
          const has = kv.has(body.key);
          return Response.json({ found: has, value: has ? kv.get(body.key) : null });
        }
        if (pathname === '/kv/set') {
          kv.set(body.key, body.value);
          return Response.json({ ok: true });
        }
        if (pathname === '/device/check') {
          const d = devices.get(body.sessionId);
          if (!d || d.userId !== body.userId || d.status !== 'active') {
            return Response.json({ allowed: true, hasAnySession: false, status: 'none' });
          }
          return Response.json({ allowed: true, hasAnySession: true, status: 'active' });
        }
        return Response.json({ ok: true });
      },
    }),
  };
}

function toFirestoreFields(obj) {
  const fields = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    if (typeof v === 'string') fields[k] = { stringValue: v };
    else if (typeof v === 'number') fields[k] = { integerValue: String(Math.round(v)) };
    else if (typeof v === 'boolean') fields[k] = { booleanValue: v };
  }
  return fields;
}

function makeEnv(serviceAccountJson, overrides = {}) {
  return {
    CFO_STATE: createMockCfoState(),
    FIREBASE_PROJECT_ID: TEST_PROJECT_ID,
    FIRESTORE_DATABASE_ID: TEST_DB_ID,
    FIREBASE_SERVICE_ACCOUNT_JSON: serviceAccountJson,
    ADMIN_EMAIL: TEST_ADMIN_EMAIL,
    API_PUBLIC_BASE_URL: API_ORIGIN,
    APP_URL: 'https://english-paradise.tzhplayer6.workers.dev',
    TELEGRAM_BOT_TOKEN: MOCK_BOT_TOKEN,
    TELEGRAM_WRITING_GROUP_ID: MOCK_WRITING_GROUP_ID,
    IMAGEKIT_URL_ENDPOINT: 'https://ik.imagekit.io/englishparadise',
    IMAGEKIT_PUBLIC_KEY: 'public_coach_test',
    IMAGEKIT_PRIVATE_KEY: MOCK_IK_PRIVATE_KEY,
    WRITING_COACH_WORKER_URL: MOCK_COACH_URL,
    WRITING_COACH_SHARED_SECRET: MOCK_COACH_SECRET,
    ...overrides,
  };
}

test('validateWritingCoachEndpointUrl enforces HTTPS and blocks SSRF/private/metadata targets', () => {
  assert.equal(validateWritingCoachEndpointUrl(MOCK_COACH_URL).ok, true);
  assert.equal(
    validateWritingCoachEndpointUrl('https://existing-writing-coach.example.workers.dev/api/intake/').url,
    'https://existing-writing-coach.example.workers.dev/api/intake'
  );

  for (const bad of [
    '',
    'http://existing-writing-coach.example.workers.dev/api/intake',
    'https://127.0.0.1/api/intake',
    'https://localhost:8787/api/intake',
    'https://169.254.169.254/latest/meta-data',
    'https://10.0.0.5/api/intake',
    'https://192.168.1.10/api/intake',
    'https://172.16.0.1/api/intake',
    'https://user:pass@coach.example.com/api/intake',
    'https://coach.example.com/api/intake#frag',
    'https://service.internal/api/intake',
  ]) {
    assert.equal(validateWritingCoachEndpointUrl(bad).ok, false, `Should reject ${bad}`);
  }
});

test('End-to-end flow: website submission -> signed server-to-server Coach Worker -> mock WRITING_QUEUE -> mock Gemini eval -> existing Telegram group feedback -> signed callback', async () => {
  const { jwksPayload, signJwt, serviceAccountJson } = await getHarness();
  const env = makeEnv(serviceAccountJson);

  const studentUid = 'student_coach_e2e_01';
  const studentToken = await signJwt({
    user_id: studentUid,
    email: 'learner.privacy@example.com',
    email_verified: true,
    name: 'Mya Thandar',
    deviceSessionId: 'ds_student_e2e_session_01',
  });
  const teacherToken = await signJwt({
    user_id: 'admin_e2e_01',
    email: TEST_ADMIN_EMAIL,
    email_verified: true,
    name: 'Admin Teacher',
    deviceSessionId: 'ds_admin_e2e_session_01',
  });

  const subDoc = {
    id: 'ws_e2e_coach_001',
    lessonId: 'lesson_essay_opinion_1',
    lessonTitle: 'Opinion Essay Writing',
    promptTitle: 'Should students use AI tools to practice English?',
    writingType: 'opinion_essay',
    studentId: studentUid,
    studentName: 'Mya Thandar',
    studentEmail: 'learner.privacy@example.com',
    content:
      'AI tools can help English learners practice daily writing, receive grammar explanations, and expand vocabulary with confidence.',
    wordCount: 17,
    status: 'submitted',
    createdAt: '2026-12-31T10:00:00.000Z',
    updatedAt: '2026-12-31T10:00:00.000Z',
  };

  // Controlled simulation of the EXISTING external Coach Worker stack
  const mockWritingQueue = [];
  const publishedTelegramMessages = [];
  const coachIntakeCalls = [];
  const origFetch = globalThis.fetch;

  globalThis.fetch = async (input, init = {}) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

    if (urlStr.includes('securetoken') || urlStr.includes('googleapis.com/robot/v1/metadata')) {
      return Response.json(jwksPayload);
    }
    if (urlStr === 'https://oauth2.googleapis.com/token') {
      return Response.json({ access_token: 'mock_sa_token', expires_in: 3600 });
    }
    if (urlStr.includes(`/documents/writingSubmissions/${subDoc.id}`)) {
      return Response.json({
        name: `projects/${TEST_PROJECT_ID}/databases/${TEST_DB_ID}/documents/writingSubmissions/${subDoc.id}`,
        fields: toFirestoreFields(subDoc),
      });
    }
    if (urlStr.includes(`/documents/users/${studentUid}`)) {
      return Response.json({ fields: toFirestoreFields({ uid: studentUid, role: 'student' }) });
    }
    if (urlStr.includes(`/documents/teachers/${studentUid}`)) {
      return new Response('{}', { status: 404 });
    }
    if (urlStr === MOCK_COACH_URL) {
      const headers = new Headers(init.headers || {});
      const rawBody = String(init.body || '');
      const check = await verifyWritingCoachCallbackSignature({
        secret: MOCK_COACH_SECRET,
        timestampHeader: headers.get('X-Writing-Coach-Timestamp') || undefined,
        signatureHeader: headers.get('X-Writing-Coach-Signature') || undefined,
        rawBody,
      });
      assert.equal(check.ok, true, 'External Coach Worker must verify HMAC-SHA256 signature');
      assert.equal(headers.get('Authorization'), `Bearer ${MOCK_COACH_SECRET}`);
      assert.equal(headers.get('X-Idempotency-Key'), `ep-writing:${subDoc.id}`);

      const payload = JSON.parse(rawBody);
      // Privacy check: student email must NOT be forwarded to external Coach payload
      assert.equal(JSON.stringify(payload).includes('learner.privacy@example.com'), false);
      assert.equal(JSON.stringify(payload).includes(MOCK_IK_PRIVATE_KEY), false);

      coachIntakeCalls.push(payload);
      // Deduplicate in mock WRITING_QUEUE by idempotencyKey
      if (!mockWritingQueue.some((q) => q.idempotencyKey === payload.idempotencyKey)) {
        mockWritingQueue.push(payload);
      }
      return Response.json({ ok: true, queued: true, queueId: 'wq_job_001' }, { status: 202 });
    }
    if (urlStr.startsWith(`https://api.telegram.org/bot${MOCK_BOT_TOKEN}/sendMessage`)) {
      const tgBody = JSON.parse(String(init.body || '{}'));
      assert.equal(tgBody.chat_id, MOCK_WRITING_GROUP_ID);
      publishedTelegramMessages.push(tgBody.text);
      return Response.json({ ok: true, result: { message_id: 4201 + publishedTelegramMessages.length } });
    }
    throw new Error(`Unexpected fetch in test: ${urlStr}`);
  };

  try {
    // 1. Website student triggers delivery right after saving writingSubmissions/{id}
    const notifyRes = await worker.fetch(
      new Request(`${API_ORIGIN}/api/writing/notify-telegram`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${studentToken}`,
          'Content-Type': 'application/json',
          'X-Device-Session-Id': 'ds_student_e2e_session_01',
        },
        body: JSON.stringify({ submissionId: subDoc.id }),
      }),
      env,
      { waitUntil() {} }
    );
    assert.equal(notifyRes.status, 200);
    const notifyJson = await notifyRes.json();
    assert.equal(notifyJson.ok, true);
    assert.equal(notifyJson.routedTo, 'writing_coach');
    assert.equal(notifyJson.coachStatus, 'queued');
    assert.equal(notifyJson.idempotencyKey, `ep-writing:${subDoc.id}`);
    assert.equal(mockWritingQueue.length, 1);

    // 2. Duplicate trigger must NOT enqueue a second time
    const dupRes = await worker.fetch(
      new Request(`${API_ORIGIN}/api/writing/notify-telegram`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${studentToken}`,
          'Content-Type': 'application/json',
          'X-Device-Session-Id': 'ds_student_e2e_session_01',
        },
        body: JSON.stringify({ submissionId: subDoc.id }),
      }),
      env,
      { waitUntil() {} }
    );
    const dupJson = await dupRes.json();
    assert.equal(dupJson.ok, true);
    assert.equal(dupJson.duplicatePrevented, true);
    assert.equal(dupJson.status, 'already_queued');
    assert.equal(coachIntakeCalls.length, 1);

    // 3. Existing WRITING_QUEUE consumer runs Gemini evaluation and publishes to existing Telegram group
    const queuedItem = mockWritingQueue.shift();
    assert.equal(queuedItem.student.name, 'Mya Thandar');
    assert.equal(queuedItem.assignment.title, `${subDoc.lessonTitle} — ${subDoc.promptTitle}`);
    assert.equal(queuedItem.assignment.writingType, 'opinion_essay');
    assert.equal(queuedItem.writing.content, subDoc.content);

    const mockGeminiFeedback =
      'Overall Score: 82/100\nStrengths: Clear thesis and relevant supporting ideas.\nSuggestions: Add a concrete example sentence to strengthen coherence.';
    const telegramText = [
      `Student: ${queuedItem.student.name}`,
      `Assignment: ${queuedItem.assignment.title}`,
      '',
      'Submission:',
      queuedItem.writing.content,
      '',
      'AI Writing Coach Feedback:',
      mockGeminiFeedback,
    ].join('\n');

    const tgRes = await fetch(`https://api.telegram.org/bot${MOCK_BOT_TOKEN}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: MOCK_WRITING_GROUP_ID, text: telegramText }),
    });
    const tgJson = await tgRes.json();
    assert.equal(tgJson.ok, true);
    const publishedMsgId = String(tgJson.result.message_id);

    // Verify feedback is actually published in the existing Telegram group payload
    assert.equal(publishedTelegramMessages.length, 1);
    assert.ok(publishedTelegramMessages[0].includes('Mya Thandar'));
    assert.ok(publishedTelegramMessages[0].includes(subDoc.promptTitle));
    assert.ok(publishedTelegramMessages[0].includes(subDoc.content));
    assert.ok(publishedTelegramMessages[0].includes('Overall Score: 82/100'));

    // 4. Coach Worker sends signed callback confirming group publication
    const cbRaw = JSON.stringify({
      submissionId: subDoc.id,
      status: 'evaluated',
      queueId: 'wq_job_001',
      telegramPublished: true,
      telegramMessageIds: [publishedMsgId],
    });
    const ts = String(Math.floor(Date.now() / 1000));
    const sig = await computeWritingCoachSignature(MOCK_COACH_SECRET, ts, cbRaw);

    const cbRes = await worker.fetch(
      new Request(`${API_ORIGIN}/api/integrations/writing-coach/callback`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Writing-Coach-Timestamp': ts,
          'X-Writing-Coach-Signature': sig,
        },
        body: cbRaw,
      }),
      env,
      { waitUntil() {} }
    );
    assert.equal(cbRes.status, 200);
    const cbJson = await cbRes.json();
    assert.equal(cbJson.ok, true);
    assert.equal(cbJson.telegramPublished, true);
    assert.deepEqual(cbJson.telegramMessageIds, [publishedMsgId]);

    // 5. Verify admin status & jobs endpoints reflect evaluated + published state without exposing secrets
    const statusRes = await worker.fetch(
      new Request(`${API_ORIGIN}/api/admin/writing/coach-status`, {
        headers: {
          Authorization: `Bearer ${teacherToken}`,
          'X-Device-Session-Id': 'ds_admin_e2e_session_01',
        },
      }),
      env,
      { waitUntil() {} }
    );
    assert.equal(statusRes.status, 200);
    const statusJson = await statusRes.json();
    assert.equal(statusJson.configured, true);
    assert.equal(statusJson.evaluatedCount, 1);
    assert.equal(JSON.stringify(statusJson).includes(MOCK_COACH_SECRET), false);
    assert.equal(JSON.stringify(statusJson).includes(MOCK_COACH_URL), false);

    // Non-admin student must be rejected from admin status endpoint
    const studentStatusRes = await worker.fetch(
      new Request(`${API_ORIGIN}/api/admin/writing/coach-status`, {
        headers: {
          Authorization: `Bearer ${studentToken}`,
          'X-Device-Session-Id': 'ds_student_e2e_session_01',
        },
      }),
      env,
      { waitUntil() {} }
    );
    assert.equal(studentStatusRes.status, 403);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('Retries with exponential backoff recover from transient 503 failure via processDueWritingCoachJobs', async () => {
  const { serviceAccountJson } = await getHarness();
  const env = makeEnv(serviceAccountJson, { FIREBASE_SERVICE_ACCOUNT_JSON: '' });
  const submission = {
    id: 'ws_retry_001',
    lessonId: 'lesson_para_1',
    lessonTitle: 'Paragraph Structure',
    promptTitle: 'Describe your hometown',
    writingType: 'paragraph',
    studentId: 'student_retry_1',
    studentName: 'Aung Ko',
    studentEmail: 'hidden@example.com',
    content: 'My hometown is quiet, welcoming, and surrounded by green hills.',
    wordCount: 10,
    status: 'submitted',
  };

  const t0 = Date.parse('2026-12-31T12:00:00.000Z');
  const firstOutcome = await dispatchWritingSubmissionToCoach(env, submission, {
    nowMs: t0,
    fetchFn: async () => Response.json({ error: 'Coach queue temporarily busy' }, { status: 503 }),
  });
  assert.equal(firstOutcome.ok, false);
  assert.equal(firstOutcome.status, 'pending');
  assert.equal(firstOutcome.job.attemptCount, 1);
  assert.ok(firstOutcome.job.nextRetryAt);

  // Before backoff elapses, cron skips it
  const earlyCron = await processDueWritingCoachJobs(env, {
    nowMs: t0 + 10_000,
    fetchFn: async () => {
      throw new Error('Should not retry before nextRetryAt');
    },
  });
  assert.equal(earlyCron.retried, 0);

  // After backoff elapses, cron retries and succeeds
  const laterCron = await processDueWritingCoachJobs(env, {
    nowMs: t0 + 120_000,
    fetchFn: async () => Response.json({ ok: true, queued: true, queueId: 'wq_retry_ok' }, { status: 202 }),
  });
  assert.equal(laterCron.retried, 1);
  assert.equal(laterCron.succeeded, 1);

  const job = await getWritingCoachJob(env, submission.id);
  assert.equal(job.status, 'queued');
  assert.equal(job.attemptCount, 2);
  assert.equal(job.externalQueueId, 'wq_retry_ok');
  assert.equal(job.retrySnapshot, undefined, 'Cached essay text should be cleared once accepted');
});

test('Unsupported or oversized attachments never silently drop the writing submission', async () => {
  const { serviceAccountJson } = await getHarness();
  const env = makeEnv(serviceAccountJson);
  const captured = [];

  const subWithLargeFile = {
    id: 'ws_large_att_001',
    lessonId: 'lesson_report_1',
    lessonTitle: 'Report Writing',
    promptTitle: 'Annual Club Summary',
    writingType: 'report',
    studentId: 'student_att_1',
    studentName: 'Su Myat',
    studentEmail: 'sumyat@example.com',
    content: 'This report summarizes our English speaking club activities over the past year.',
    wordCount: 12,
    attachmentUrl: '/api/private/writing-attachments/ik-%2Feclub4u%2Fwriting-attachments%2Fstudent_att_1-report.pdf',
    attachmentFilename: 'report.pdf',
    attachmentMimeType: 'application/pdf',
    attachmentSizeBytes: 8 * 1024 * 1024, // 8 MB > 4 MB inline cap
    status: 'submitted',
  };

  const outcome = await dispatchWritingSubmissionToCoach(env, subWithLargeFile, {
    fetchFn: async (_url, init) => {
      captured.push(JSON.parse(String(init.body || '{}')));
      return Response.json({ ok: true, queued: true, queueId: 'wq_att_001' }, { status: 202 });
    },
  });

  assert.equal(outcome.ok, true);
  assert.equal(captured.length, 1);
  assert.equal(captured[0].attachment.present, true);
  assert.equal(captured[0].attachment.processable, false);
  assert.equal(captured[0].attachment.deliveryMode, 'fallback_notice');
  assert.match(captured[0].attachment.reason, /4 MB/i);
  assert.equal(captured[0].writing.content, subWithLargeFile.content);

  // Verify privacy in buildWritingCoachPayload directly
  const p = buildWritingCoachPayload(subWithLargeFile, { present: false, processable: false, deliveryMode: 'none' }, API_ORIGIN);
  assert.equal(JSON.stringify(p).includes('sumyat@example.com'), false);
  assert.equal(p.callbackUrl, `${API_ORIGIN}/api/integrations/writing-coach/callback`);
});

test('Callback rejects missing, invalid, and replayed signatures with HTTP 401', async () => {
  const { serviceAccountJson } = await getHarness();
  const env = makeEnv(serviceAccountJson);
  const raw = JSON.stringify({ submissionId: 'ws_sig_1', status: 'evaluated', telegramPublished: true });
  const nowSec = Math.floor(Date.now() / 1000);

  const missingSig = await applyWritingCoachCallback(env, raw, {}, { nowSec });
  assert.equal(missingSig.status, 401);

  const badSig = await applyWritingCoachCallback(
    env,
    raw,
    { timestamp: String(nowSec), signature: 'sha256=deadbeef' },
    { nowSec }
  );
  assert.equal(badSig.status, 401);

  const staleTs = String(nowSec - 600);
  const staleSig = await computeWritingCoachSignature(MOCK_COACH_SECRET, staleTs, raw);
  const replay = await applyWritingCoachCallback(
    env,
    raw,
    { timestamp: staleTs, signature: staleSig },
    { nowSec }
  );
  assert.equal(replay.status, 401);
});

test('Unconfigured Coach env preserves existing deliverWritingSubmissionToTelegramWorker fallback', async () => {
  const { jwksPayload, signJwt, serviceAccountJson } = await getHarness();
  const env = makeEnv(serviceAccountJson, {
    WRITING_COACH_WORKER_URL: '',
    WRITING_COACH_SHARED_SECRET: '',
  });
  assert.equal(resolveWritingCoachConfig(env).configured, false);

  const studentUid = 'student_fallback_1';
  const studentToken = await signJwt({
    user_id: studentUid,
    email: 'fallback@example.com',
    email_verified: true,
    name: 'Fallback Student',
    deviceSessionId: 'ds_student_fallback_01',
  });
  const subDoc = {
    id: 'ws_fallback_001',
    lessonId: 'lesson_fb_1',
    lessonTitle: 'Letter Writing',
    studentId: studentUid,
    studentName: 'Fallback Student',
    studentEmail: 'fallback@example.com',
    writingType: 'letter',
    promptTitle: 'Formal Letter',
    content: 'Dear Sir or Madam, I am writing to inquire about the course schedule.',
    wordCount: 13,
    status: 'submitted',
  };

  let tgSent = false;
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (urlStr.includes('securetoken') || urlStr.includes('googleapis.com/robot/v1/metadata')) {
      return Response.json(jwksPayload);
    }
    if (urlStr === 'https://oauth2.googleapis.com/token') {
      return Response.json({ access_token: 'mock_sa_token', expires_in: 3600 });
    }
    if (urlStr.includes(`/documents/writingSubmissions/${subDoc.id}`)) {
      return Response.json({ fields: toFirestoreFields(subDoc) });
    }
    if (urlStr.includes(`/documents/users/${studentUid}`)) {
      return Response.json({ fields: toFirestoreFields({ uid: studentUid, role: 'student' }) });
    }
    if (urlStr.includes(`/documents/teachers/${studentUid}`)) {
      return new Response('{}', { status: 404 });
    }
    if (urlStr.includes(':commit')) {
      return Response.json({ writeResults: [{}] });
    }
    if (urlStr.includes('/documents/writingTelegramLogs/')) {
      return new Response('{}', { status: 404 });
    }
    if (urlStr.startsWith(`https://api.telegram.org/bot${MOCK_BOT_TOKEN}/sendMessage`)) {
      tgSent = true;
      return Response.json({ ok: true, result: { message_id: 9001 } });
    }
    throw new Error(`Unexpected fetch: ${urlStr}`);
  };

  try {
    const res = await worker.fetch(
      new Request(`${API_ORIGIN}/api/writing/notify-telegram`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${studentToken}`,
          'Content-Type': 'application/json',
          'X-Device-Session-Id': 'ds_student_fallback_01',
        },
        body: JSON.stringify({ submissionId: subDoc.id }),
      }),
      env,
      { waitUntil() {} }
    );
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.equal(data.routedTo, 'writing_telegram');
    assert.equal(data.coachStatus, 'unconfigured');
    assert.equal(tgSent, true);
  } finally {
    globalThis.fetch = origFetch;
  }
});
