import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import worker from '../worker/index.ts';
import { CfoStateDurableObject } from '../worker/cfoStateDO.ts';
import { base64UrlEncode } from '../worker/webPush.ts';
import {
  evaluateWritingWithGemini,
  MAX_WRITING_AI_INPUT_CHARS,
  parseAndValidateWritingAiResponse,
  parseRetryAfterMs,
  REQUIRED_WRITING_GEMINI_MODEL,
  sanitizeWritingAiError,
} from '../worker/writingAiEvaluator.ts';
import {
  processDueWritingAiJobs,
  processWritingAiJobById,
} from '../worker/writingAiRoutes.ts';
import {
  claimWritingAiJobsBatch,
  enqueueWritingAiJobAtomic,
  failWritingAiJobAtomic,
  getWritingAiJobAtomic,
  getWritingDailyQuotaAtomic,
  listWritingAiJobsAtomic,
  reserveWritingDailyQuotaAtomic,
} from '../worker/stateClient.ts';
import { getYangonDateString } from '../src/utils/yangonTime.ts';

const TEST_PROJECT_ID = 'gen-lang-client-0307998828';
const TEST_DB_ID = 'ai-studio-47e56bec-009f-4b38-90d4-91910b935708';
const TEST_ADMIN_EMAIL = 'tzhplayer6@gmail.com';
const API_ORIGIN = 'https://english-paradise-api.tzhplayer6.workers.dev';
const MOCK_GEMINI_KEY = 'AIzaSyFakeTestKeyForWritingAi_9876543210';
const MOCK_GEMINI_KEY_2 = 'AIzaSyFakeSecondTestKeyForRotation_11111';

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
      const kid = 'writing-ai-test-kid-1';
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
        private_key_id: 'sa-writing-ai-test-1',
        private_key: saPrivateKeyPem,
        client_email: `writing-ai-test@${TEST_PROJECT_ID}.iam.gserviceaccount.com`,
        token_uri: 'https://oauth2.googleapis.com/token',
      });

      return { jwksPayload, signJwt, serviceAccountJson };
    })();
  }
  return cachedHarnessPromise;
}

/**
 * Real SQLite adapter wrapping Node 22's DatabaseSync to execute the ACTUAL
 * CfoStateDurableObject SQL schema, queries, unique constraints, and transactions.
 */
function createRealSqliteCfoNamespace() {
  const db = new DatabaseSync(':memory:');
  const storage = {
    sql: {
      exec(sqlText, ...params) {
        const trimmed = sqlText.trim();
        // Multi-statement DDL in ensureSchema()
        if (params.length === 0 && trimmed.includes(';') && /^(CREATE|ALTER|DROP|PRAGMA)/i.test(trimmed)) {
          db.exec(sqlText);
          return { toArray: () => [], one: () => undefined };
        }
        const stmt = db.prepare(sqlText);
        if (/^(SELECT|WITH|PRAGMA)/i.test(trimmed) || /\bRETURNING\b/i.test(trimmed)) {
          const rows = stmt.all(...params);
          return {
            toArray: () => rows,
            one: () => {
              if (rows.length !== 1) throw new Error(`Expected 1 row, got ${rows.length}`);
              return rows[0];
            },
          };
        }
        stmt.run(...params);
        return { toArray: () => [], one: () => undefined };
      },
    },
    transactionSync(fn) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const result = fn();
        db.exec('COMMIT');
        return result;
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },
  };

  const instance = new CfoStateDurableObject({ storage });
  const activeDevices = new Map();

  const namespace = {
    idFromName: () => ({ toString: () => 'real-sqlite-do' }),
    get: () => ({
      fetch: async (input, init) => {
        const req = input instanceof Request ? input : new Request(input, init);
        const url = new URL(req.url);
        // Intercept device-session & rate-limit helpers if needed or forward to real DO
        if (url.pathname === '/devices/register-seed') {
          const body = await req.json();
          activeDevices.set(`${body.userId}:${body.sessionId}`, true);
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        return instance.fetch(req);
      },
    }),
  };

  return { namespace, instance, db };
}

function toFsValue(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') {
    return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  }
  if (typeof v === 'string') return { stringValue: v };
  if (Array.isArray(v)) {
    return { arrayValue: { values: v.map((item) => toFsValue(item)) } };
  }
  if (typeof v === 'object') {
    const fields = {};
    for (const [k, val] of Object.entries(v)) {
      if (val !== undefined) fields[k] = toFsValue(val);
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(v) };
}

function fromFsValue(fv) {
  if (!fv || typeof fv !== 'object') return undefined;
  if ('stringValue' in fv) return fv.stringValue;
  if ('booleanValue' in fv) return fv.booleanValue;
  if ('integerValue' in fv) return Number(fv.integerValue);
  if ('doubleValue' in fv) return Number(fv.doubleValue);
  if ('timestampValue' in fv) return fv.timestampValue;
  if ('nullValue' in fv) return null;
  if ('arrayValue' in fv) {
    return (fv.arrayValue?.values || []).map((x) => fromFsValue(x));
  }
  if ('mapValue' in fv) {
    const out = {};
    for (const [k, v] of Object.entries(fv.mapValue?.fields || {})) out[k] = fromFsValue(v);
    return out;
  }
  return undefined;
}

function encodeFsDoc(name, obj) {
  const fields = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) fields[k] = toFsValue(v);
  }
  return { name, fields };
}

function validGeminiJsonPayload(overrides = {}) {
  return JSON.stringify({
    needsClearerSubmission: false,
    correctedVersion:
      'I go to school every day because I want to improve my English communication skills for my future career.',
    explanationsBurmese:
      '၁။ "go to school everyday" တွင် every day ကို နှစ်လုံးခွဲရေးရပါမည်။ "want improve" အစား "want to improve" ဟု to-infinitive သုံးရပါမည်။',
    coherenceComment:
      'Your sentence connects your daily habit directly to your long-term goal clearly.',
    strengths: ['Clear personal motivation', 'Good basic sentence flow'],
    improvementPriorities: [
      'Review "every day" vs "everyday"',
      'Practice verb + to-infinitive structures',
      'Add one supporting example sentence',
    ],
    isIeltsTask: false,
    ieltsNote: '',
    ...overrides,
  });
}

function geminiOkResponse(text = validGeminiJsonPayload()) {
  return new Response(
    JSON.stringify({
      candidates: [
        {
          content: {
            parts: [{ text }],
          },
        },
      ],
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } }
  );
}

async function seedDeviceSession(env, uid, sessionId) {
  const stub = env.CFO_STATE.get(env.CFO_STATE.idFromName('global'));
  const res = await stub.fetch('https://cfo-state/device/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      userId: uid,
      sessionId,
      deviceName: 'Test Device',
      deviceType: 'desktop',
      browserName: 'TestBrowser',
    }),
  });
  assert.equal(res.status, 200, `device register failed: ${await res.text()}`);
}

function createEnvAndFetch({
  jwksPayload,
  serviceAccountJson,
  firestoreDocs = new Map(),
  onFirestoreCommit,
  onGeminiFetch,
  onForbiddenUrl,
  geminiKeys = MOCK_GEMINI_KEY,
  geminiWritingModel,
  dailyLimit = '2',
}) {
  const { namespace, instance, db } = createRealSqliteCfoNamespace();
  const calls = { gemini: [], firestoreCommits: [], telegram: [], coach: [] };

  const env = {
    FIREBASE_PROJECT_ID: TEST_PROJECT_ID,
    FIRESTORE_DATABASE_ID: TEST_DB_ID,
    FIREBASE_SERVICE_ACCOUNT_JSON: serviceAccountJson,
    GEMINI_API_KEYS: geminiKeys,
    ...(geminiWritingModel ? { GEMINI_WRITING_MODEL: geminiWritingModel } : {}),
    WRITING_AI_DAILY_LIMIT: dailyLimit,
    WRITING_COACH_WORKER_URL: 'https://coach.example.workers.dev/api/website-submissions',
    WRITING_COACH_SHARED_SECRET: 'should_never_be_called',
    TELEGRAM_BOT_TOKEN: '123456:should_never_be_called',
    TELEGRAM_WRITING_GROUP_ID: '-1009999999999',
    ADMIN_EMAILS: TEST_ADMIN_EMAIL,
    ALLOWED_ORIGINS: 'https://english-paradise.tzhplayer6.workers.dev',
    CFO_STATE: namespace,
  };

  const docPrefix = `projects/${TEST_PROJECT_ID}/databases/${TEST_DB_ID}/documents/`;

  const mockFetch = async (input, init) => {
    const urlStr = typeof input === 'string' ? input : input.url;
    const method = (init?.method || (input instanceof Request ? input.method : 'GET')).toUpperCase();

    if (urlStr.includes('api.telegram.org')) {
      calls.telegram.push(urlStr);
      if (onForbiddenUrl) onForbiddenUrl(urlStr);
      throw new Error(`FORBIDDEN Telegram call during website writing flow: ${urlStr}`);
    }
    if (urlStr.includes('coach.example.workers.dev')) {
      calls.coach.push(urlStr);
      if (onForbiddenUrl) onForbiddenUrl(urlStr);
      throw new Error(`FORBIDDEN Writing Coach Worker call during website writing flow: ${urlStr}`);
    }

    if (urlStr.includes('securetoken@system.gserviceaccount.com') || urlStr.includes('googleapis.com/service_accounts/v1/jwk')) {
      return new Response(JSON.stringify(jwksPayload), {
        status: 200,
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=3600' },
      });
    }

    if (urlStr === 'https://oauth2.googleapis.com/token') {
      return new Response(JSON.stringify({ access_token: 'mock-sa-token', expires_in: 3600 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (urlStr.includes('generativelanguage.googleapis.com')) {
      const bodyText = typeof init?.body === 'string' ? init.body : '';
      calls.gemini.push({ url: urlStr, method, body: bodyText });
      if (onGeminiFetch) return onGeminiFetch(urlStr, init, calls.gemini.length);
      return geminiOkResponse();
    }

    if (urlStr.includes('firestore.googleapis.com')) {
      if (urlStr.includes(':commit')) {
        const body = JSON.parse(String(init?.body || '{}'));
        calls.firestoreCommits.push(body);
        if (onFirestoreCommit) {
          const override = await onFirestoreCommit(body, calls.firestoreCommits.length);
          if (override) return override;
        }
        const writeResults = [];
        for (const w of body.writes || []) {
          if (w.update?.name) {
            const rel = w.update.name.replace(docPrefix, '');
            const existing = firestoreDocs.get(rel) || {};
            const next = { ...existing };
            const maskPaths = w.updateMask?.fieldPaths || [];
            if (maskPaths.length > 0) {
              for (const k of maskPaths) {
                if (w.update.fields && k in w.update.fields) {
                  next[k] = fromFsValue(w.update.fields[k]);
                }
              }
            } else {
              for (const [k, v] of Object.entries(w.update.fields || {})) {
                next[k] = fromFsValue(v);
              }
            }
            for (const ft of w.updateTransforms || []) {
              if (ft.setToServerValue === 'REQUEST_TIME') {
                next[ft.fieldPath] = new Date().toISOString();
              }
            }
            firestoreDocs.set(rel, next);
            writeResults.push({ updateTime: new Date().toISOString() });
          }
        }
        return new Response(JSON.stringify({ writeResults }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (urlStr.includes(':runQuery')) {
        const body = JSON.parse(String(init?.body || '{}'));
        const colId = body.structuredQuery?.from?.[0]?.collectionId;
        const filterField = body.structuredQuery?.where?.fieldFilter?.field?.fieldPath;
        const filterVal = fromFsValue(body.structuredQuery?.where?.fieldFilter?.value);
        const results = [];
        for (const [rel, docObj] of firestoreDocs.entries()) {
          if (!rel.startsWith(`${colId}/`)) continue;
          if (filterField && docObj[filterField] !== filterVal) continue;
          results.push({ document: encodeFsDoc(`${docPrefix}${rel}`, docObj) });
        }
        return new Response(JSON.stringify(results), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      // Single GET doc or list collection
      const parsed = new URL(urlStr);
      const marker = '/documents/';
      const mIdx = parsed.pathname.indexOf(marker);
      const rel = mIdx >= 0 ? parsed.pathname.slice(mIdx + marker.length) : '';
      if (!rel.includes('/')) {
        const docs = [];
        for (const [k, v] of firestoreDocs.entries()) {
          if (k.startsWith(`${rel}/`)) docs.push(encodeFsDoc(`${docPrefix}${k}`, v));
        }
        return new Response(JSON.stringify({ documents: docs }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      const found = firestoreDocs.get(rel);
      if (!found) {
        return new Response(JSON.stringify({ error: { status: 'NOT_FOUND' } }), { status: 404 });
      }
      return new Response(JSON.stringify(encodeFsDoc(`${docPrefix}${rel}`, found)), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    throw new Error(`Unexpected fetch URL in test: ${urlStr}`);
  };

  return { env, mockFetch, firestoreDocs, calls, instance, db };
}

async function withMockFetch(mockFetch, fn) {
  const prev = globalThis.fetch;
  globalThis.fetch = mockFetch;
  try {
    return await fn();
  } finally {
    globalThis.fetch = prev;
  }
}

async function submitViaWorker(env, token, sessionId, body, extraHeaders = {}) {
  const req = new Request(`${API_ORIGIN}/api/writing/submissions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      'X-Device-Session-Id': sessionId,
      ...extraHeaders,
    },
    body: JSON.stringify(body),
  });
  return worker.fetch(req, env, { waitUntil: () => {}, passThroughOnException: () => {} });
}

test('1. Two submissions accepted (202) and third rejected (429) for same student on same Myanmar day', async () => {
  const h = await getHarness();
  const uid = 'stu_quota_1';
  const sid = 'sess_quota_0001_valid_id';
  const firestoreDocs = new Map([
    [`users/${uid}`, { uid, displayName: 'Aye Aye', email: 'aye@example.com', membershipStatus: 'approved', role: 'student' }],
  ]);
  const { env, mockFetch, calls } = createEnvAndFetch({
    jwksPayload: h.jwksPayload,
    serviceAccountJson: h.serviceAccountJson,
    firestoreDocs,
  });
  await seedDeviceSession(env, uid, sid);
  const token = await h.signJwt({ user_id: uid, email: 'aye@example.com', email_verified: true, deviceSessionId: sid });

  await withMockFetch(mockFetch, async () => {
    const r1 = await submitViaWorker(env, token, sid, {
      lessonId: 'les-writing-1',
      lessonTitle: 'Paragraph Basics',
      content: 'I want improve my English writing skills every day.',
      idempotencyKey: 'idem-q-1',
    });
    assert.equal(r1.status, 202);
    const j1 = await r1.json();
    assert.equal(j1.quota.used, 1);
    assert.equal(j1.quota.remaining, 1);

    const r2 = await submitViaWorker(env, token, sid, {
      lessonId: 'les-writing-1',
      lessonTitle: 'Paragraph Basics',
      content: 'My favorite hobby is reading English short stories at night.',
      idempotencyKey: 'idem-q-2',
    });
    assert.equal(r2.status, 202);
    const j2 = await r2.json();
    assert.equal(j2.quota.used, 2);
    assert.equal(j2.quota.remaining, 0);

    const r3 = await submitViaWorker(env, token, sid, {
      lessonId: 'les-writing-1',
      lessonTitle: 'Paragraph Basics',
      content: 'This third submission should be blocked by the daily Myanmar limit.',
      idempotencyKey: 'idem-q-3',
    });
    assert.equal(r3.status, 429);
    const j3 = await r3.json();
    assert.equal(j3.code, 'DAILY_LIMIT_REACHED');
    assert.equal(calls.telegram.length, 0);
    assert.equal(calls.coach.length, 0);
  });
});

test('2. Five simultaneous submissions from same student accept strictly 2 and reject 3 (429)', async () => {
  const h = await getHarness();
  const uid = 'stu_race_1';
  const sid = 'sess_race_0001_valid_id';
  const firestoreDocs = new Map([
    [`users/${uid}`, { uid, displayName: 'Kyaw', email: 'kyaw@example.com', membershipStatus: 'approved', role: 'student' }],
  ]);
  const { env, mockFetch } = createEnvAndFetch({
    jwksPayload: h.jwksPayload,
    serviceAccountJson: h.serviceAccountJson,
    firestoreDocs,
  });
  await seedDeviceSession(env, uid, sid);
  const token = await h.signJwt({ user_id: uid, email: 'kyaw@example.com', email_verified: true, deviceSessionId: sid });

  await withMockFetch(mockFetch, async () => {
    const responses = await Promise.all(
      [1, 2, 3, 4, 5].map((n) =>
        submitViaWorker(env, token, sid, {
          lessonId: 'les-writing-1',
          lessonTitle: 'Essay',
          content: `Concurrent writing attempt number ${n} for daily limit testing.`,
          idempotencyKey: `idem-race-${n}`,
        })
      )
    );
    const statuses = responses.map((r) => r.status).sort();
    assert.deepEqual(statuses, [202, 202, 429, 429, 429]);
  });
});

test('3. Myanmar midnight resets quota boundary (17:29:59Z vs 17:30:01Z UTC+06:30)', async () => {
  const beforeMidnightMs = Date.parse('2027-03-10T17:29:59Z'); // 23:59:59 MMT (2027-03-10)
  const afterMidnightMs = Date.parse('2027-03-10T17:30:01Z');  // 00:00:01 MMT (2027-03-11)
  const d1 = getYangonDateString(beforeMidnightMs);
  const d2 = getYangonDateString(afterMidnightMs);
  assert.equal(d1, '2027-03-10');
  assert.equal(d2, '2027-03-11');

  const { namespace } = createRealSqliteCfoNamespace();
  const env = { CFO_STATE: namespace };
  assert.equal((await reserveWritingDailyQuotaAtomic(env, { studentId: 'u1', yangonDate: d1, submissionId: 's1', maxPerDay: 2 })).ok, true);
  assert.equal((await reserveWritingDailyQuotaAtomic(env, { studentId: 'u1', yangonDate: d1, submissionId: 's2', maxPerDay: 2 })).ok, true);
  assert.equal((await reserveWritingDailyQuotaAtomic(env, { studentId: 'u1', yangonDate: d1, submissionId: 's3', maxPerDay: 2 })).ok, false);

  const nextDayQuota = await getWritingDailyQuotaAtomic(env, { studentId: 'u1', yangonDate: d2, maxPerDay: 2 });
  assert.equal(nextDayQuota.used, 0);
  assert.equal(nextDayQuota.remaining, 2);
  assert.equal((await reserveWritingDailyQuotaAtomic(env, { studentId: 'u1', yangonDate: d2, submissionId: 's4', maxPerDay: 2 })).ok, true);
});

test('4. Firestore write failure releases reserved quota slot', async () => {
  const h = await getHarness();
  const uid = 'stu_fsfail_1';
  const sid = 'sess_fsfail_0001_valid_id';
  const firestoreDocs = new Map([
    [`users/${uid}`, { uid, displayName: 'Su', email: 'su@example.com', membershipStatus: 'approved', role: 'student' }],
  ]);
  const { env, mockFetch } = createEnvAndFetch({
    jwksPayload: h.jwksPayload,
    serviceAccountJson: h.serviceAccountJson,
    firestoreDocs,
    onFirestoreCommit: () => new Response('firestore unavailable', { status: 503 }),
  });
  await seedDeviceSession(env, uid, sid);
  const token = await h.signJwt({ user_id: uid, email: 'su@example.com', email_verified: true, deviceSessionId: sid });

  await withMockFetch(mockFetch, async () => {
    const res = await submitViaWorker(env, token, sid, {
      lessonId: 'les-writing-1',
      lessonTitle: 'Draft Fail',
      content: 'This save will fail in Firestore and must refund quota.',
      idempotencyKey: 'idem-fsfail-1',
    });
    assert.equal(res.status, 503);
  });

  const quota = await getWritingDailyQuotaAtomic(env, {
    studentId: uid,
    yangonDate: getYangonDateString(),
    maxPerDay: 2,
  });
  assert.equal(quota.used, 0);
  assert.equal(quota.remaining, 2);
});

test('5. Gemini 429 (Retry-After), 500, 503, timeout, and network error classify as retryable with backoff', async () => {
  assert.equal(parseRetryAfterMs('120'), 120_000);
  const env = { GEMINI_API_KEYS: MOCK_GEMINI_KEY };
  const sampleInput = {
    lessonTitle: 'Test Essay',
    promptTitle: 'Write about your routine',
    writingType: 'essay',
    content: 'Student essay text for error classification test.',
  };

  const r429 = await evaluateWritingWithGemini(env, sampleInput, {
    fetchFn: async () => new Response('rate limit', { status: 429, headers: { 'Retry-After': '90' } }),
  });
  assert.equal(r429.ok, false);
  assert.equal(r429.retryable, true);
  assert.equal(r429.errorCategory, 'rate_limit');
  assert.equal(r429.retryAfterMs, 90_000);

  for (const status of [500, 503]) {
    const r = await evaluateWritingWithGemini(env, sampleInput, {
      fetchFn: async () => new Response('upstream error', { status }),
    });
    assert.equal(r.ok, false);
    assert.equal(r.retryable, true);
    assert.equal(r.errorCategory, 'transient_server');
  }

  const rTimeout = await evaluateWritingWithGemini(env, sampleInput, {
    fetchFn: async () => {
      const err = new Error('aborted');
      err.name = 'AbortError';
      throw err;
    },
  });
  assert.equal(rTimeout.ok, false);
  assert.equal(rTimeout.retryable, true);
  assert.equal(rTimeout.errorCategory, 'network_timeout');

  const rNet = await evaluateWritingWithGemini(env, sampleInput, {
    fetchFn: async () => {
      throw new TypeError('fetch failed');
    },
  });
  assert.equal(rNet.ok, false);
  assert.equal(rNet.retryable, true);
  assert.equal(rNet.errorCategory, 'network_timeout');
  assert.equal(sanitizeWritingAiError(`bad key ${MOCK_GEMINI_KEY}`, [MOCK_GEMINI_KEY]).includes(MOCK_GEMINI_KEY), false);
});

test('6. Stale processing lease is reclaimed and retried cleanly', async () => {
  const { namespace } = createRealSqliteCfoNamespace();
  const env = { CFO_STATE: namespace };
  const t0 = 1_700_000_000_000;

  await enqueueWritingAiJobAtomic(env, {
    submissionId: 'ws_lease_1',
    idempotencyKey: 'idem_lease_1',
    studentId: 'stu1',
    studentName: 'Student 1',
    assignmentTitle: 'Lease Test',
    yangonDate: '2027-01-01',
    maxAttempts: 6,
    nowMs: t0,
  });

  const claimed1 = await claimWritingAiJobsBatch(env, { limit: 1, leaseMs: 60_000, nowMs: t0 });
  assert.equal(claimed1.items.length, 1);
  assert.equal(claimed1.items[0].status, 'processing');

  // Before lease expires: cannot reclaim
  const claimedEarly = await claimWritingAiJobsBatch(env, { limit: 1, leaseMs: 60_000, nowMs: t0 + 30_000 });
  assert.equal(claimedEarly.items.length, 0);

  // After lease expires: reclaimed automatically
  const claimedAfter = await claimWritingAiJobsBatch(env, { limit: 1, leaseMs: 60_000, nowMs: t0 + 61_000 });
  assert.equal(claimedAfter.items.length, 1);
  assert.equal(claimedAfter.reclaimedCount, 1);
  assert.equal(claimedAfter.items[0].submissionId, 'ws_lease_1');

  // Backoff scheduling on retryable failure
  const failed = await failWritingAiJobAtomic(env, {
    submissionId: 'ws_lease_1',
    errorCode: 'HTTP_429',
    errorCategory: 'rate_limit',
    errorMessage: 'rate limited',
    retryable: true,
    retryAfterMs: 120_000,
    nowMs: t0 + 61_000,
  });
  assert.equal(failed.status, 'pending');
  assert.equal(failed.nextRetryAt, t0 + 61_000 + 120_000);
});

test('7. Malformed JSON and empty feedback are rejected and never marked completed', async () => {
  const bad1 = parseAndValidateWritingAiResponse('{not valid json');
  assert.equal(bad1.ok, false);
  const bad2 = parseAndValidateWritingAiResponse(JSON.stringify({ correctedVersion: '', explanationsBurmese: '' }));
  assert.equal(bad2.ok, false);
  const bad3 = parseAndValidateWritingAiResponse('');
  assert.equal(bad3.ok, false);

  const h = await getHarness();
  const uid = 'stu_badjson_1';
  const firestoreDocs = new Map([
    [`writingSubmissions/ws_bad_1`, {
      id: 'ws_bad_1',
      studentId: uid,
      lessonId: 'les-1',
      lessonTitle: 'Essay',
      content: 'My sample essay text for malformed output check.',
      status: 'submitted',
      aiStatus: 'pending',
    }],
  ]);
  const { env, mockFetch } = createEnvAndFetch({
    jwksPayload: h.jwksPayload,
    serviceAccountJson: h.serviceAccountJson,
    firestoreDocs,
    onGeminiFetch: () => geminiOkResponse('{broken'),
  });
  await enqueueWritingAiJobAtomic(env, {
    submissionId: 'ws_bad_1',
    idempotencyKey: 'idem_bad_1',
    studentId: uid,
    studentName: 'Bad Json Tester',
    assignmentTitle: 'Essay',
    yangonDate: '2027-01-01',
    maxAttempts: 6,
  });

  await withMockFetch(mockFetch, async () => {
    const res = await processWritingAiJobById(env, 'ws_bad_1');
    assert.equal(res.outcome, 'pending_retry');
  });

  const job = await getWritingAiJobAtomic(env, 'ws_bad_1');
  assert.equal(job.status, 'pending');
  assert.notEqual(firestoreDocs.get('writingSubmissions/ws_bad_1').aiStatus, 'completed');
});

test('8. Gemini success + Firestore save failure caches feedback and retries with ZERO second Gemini call', async () => {
  const h = await getHarness();
  const uid = 'stu_cache_1';
  const firestoreDocs = new Map([
    [`writingSubmissions/ws_cache_1`, {
      id: 'ws_cache_1',
      studentId: uid,
      lessonId: 'les-1',
      lessonTitle: 'Caching Essay',
      content: 'I go to school everyday and want improve my English.',
      status: 'submitted',
      aiStatus: 'pending',
    }],
  ]);
  let failCompletedWrite = true;
  const { env, mockFetch, calls } = createEnvAndFetch({
    jwksPayload: h.jwksPayload,
    serviceAccountJson: h.serviceAccountJson,
    firestoreDocs,
    onFirestoreCommit: (body) => {
      const writingCompleted = (body.writes || []).some(
        (w) => w.update?.fields?.aiStatus?.stringValue === 'completed'
      );
      if (writingCompleted && failCompletedWrite) {
        return new Response('temporary firestore outage', { status: 503 });
      }
      return null;
    },
  });

  const t0 = 1_700_000_000_000;
  await enqueueWritingAiJobAtomic(env, {
    submissionId: 'ws_cache_1',
    idempotencyKey: 'idem_cache_1',
    studentId: uid,
    studentName: 'Cache Tester',
    assignmentTitle: 'Caching Essay',
    yangonDate: '2027-01-01',
    maxAttempts: 6,
    nowMs: t0,
  });

  await withMockFetch(mockFetch, async () => {
    const first = await processWritingAiJobById(env, 'ws_cache_1', { nowMs: t0 });
    assert.equal(first.outcome, 'pending_retry');
    assert.equal(first.geminiCalled, true);
    assert.equal(calls.gemini.length, 1);
    assert.equal(first.errorCode, 'FIRESTORE_SAVE_FAILED');

    const midJob = await getWritingAiJobAtomic(env, 'ws_cache_1', true);
    assert.equal(Boolean(midJob.hasCachedFeedback && midJob.cachedFeedback), true);

    // Now Firestore recovers
    failCompletedWrite = false;
    const second = await processWritingAiJobById(env, 'ws_cache_1', { nowMs: t0 + 120_000 });
    assert.equal(second.outcome, 'completed');
    assert.equal(second.usedCachedFeedback, true);
    assert.equal(second.geminiCalled, false);
    assert.equal(calls.gemini.length, 1); // ZERO second Gemini call!
  });

  const savedDoc = firestoreDocs.get('writingSubmissions/ws_cache_1');
  assert.equal(savedDoc.aiStatus, 'completed');
  assert.ok(savedDoc.aiFeedback.includes('Corrected Version'));
  assert.equal(savedDoc.aiModel, REQUIRED_WRITING_GEMINI_MODEL);
});

test('9. Duplicate submissions with same idempotencyKey return existing submission without extra job/quota', async () => {
  const h = await getHarness();
  const uid = 'stu_dup_1';
  const sid = 'sess_dup_0001_valid_id';
  const firestoreDocs = new Map([
    [`users/${uid}`, { uid, displayName: 'Dup', email: 'dup@example.com', membershipStatus: 'approved', role: 'student' }],
  ]);
  const { env, mockFetch } = createEnvAndFetch({
    jwksPayload: h.jwksPayload,
    serviceAccountJson: h.serviceAccountJson,
    firestoreDocs,
  });
  await seedDeviceSession(env, uid, sid);
  const token = await h.signJwt({ user_id: uid, email: 'dup@example.com', email_verified: true, deviceSessionId: sid });

  await withMockFetch(mockFetch, async () => {
    const r1 = await submitViaWorker(env, token, sid, {
      submissionId: 'ws_dup_fixed_1',
      lessonId: 'les-writing-1',
      lessonTitle: 'Dup Lesson',
      content: 'First submission content that should be deduplicated.',
      idempotencyKey: 'idem-same-key-99',
    });
    assert.equal(r1.status, 202);

    const r2 = await submitViaWorker(env, token, sid, {
      submissionId: 'ws_dup_fixed_2',
      lessonId: 'les-writing-1',
      lessonTitle: 'Dup Lesson',
      content: 'First submission content that should be deduplicated.',
      idempotencyKey: 'idem-same-key-99',
    });
    assert.equal(r2.status, 200);
    const j2 = await r2.json();
    assert.equal(j2.deduplicated, true);
    assert.equal(j2.submissionId, 'ws_dup_fixed_1');
  });

  const quota = await getWritingDailyQuotaAtomic(env, {
    studentId: uid,
    yangonDate: getYangonDateString(),
    maxPerDay: 2,
  });
  assert.equal(quota.used, 1);
  const list = await listWritingAiJobsAtomic(env, { studentId: uid });
  assert.equal(list.jobs.length, 1);
});

test('10. 200 submissions across 100 students process cleanly with zero dropped jobs', async () => {
  const h = await getHarness();
  const firestoreDocs = new Map();
  const { env, mockFetch, calls } = createEnvAndFetch({
    jwksPayload: h.jwksPayload,
    serviceAccountJson: h.serviceAccountJson,
    firestoreDocs,
  });

  const t0 = 1_700_000_000_000;
  for (let s = 1; s <= 100; s += 1) {
    for (let k = 1; k <= 2; k += 1) {
      const submissionId = `ws_load_${s}_${k}`;
      firestoreDocs.set(`writingSubmissions/${submissionId}`, {
        id: submissionId,
        studentId: `stu_${s}`,
        lessonId: 'les-load',
        lessonTitle: `Load Essay ${k}`,
        content: `Student ${s} writing submission #${k}.`,
        status: 'submitted',
        aiStatus: 'pending',
      });
      await enqueueWritingAiJobAtomic(env, {
        submissionId,
        idempotencyKey: `idem_load_${s}_${k}`,
        studentId: `stu_${s}`,
        studentName: `Student ${s}`,
        assignmentTitle: `Load Essay ${k}`,
        yangonDate: '2027-01-01',
        maxAttempts: 6,
        nowMs: t0,
      });
    }
  }

  let totalProcessed = 0;
  await withMockFetch(mockFetch, async () => {
    for (let round = 0; round < 30; round += 1) {
      const r = await processDueWritingAiJobs(env, { maxJobs: 10, concurrency: 4, nowMs: t0 });
      totalProcessed += r.completed;
      if (r.claimed === 0) break;
    }
  });

  assert.equal(totalProcessed, 200);
  assert.equal(calls.gemini.length, 200);
  const finalList = await listWritingAiJobsAtomic(env, { limit: 1 });
  assert.equal(finalList.counts.completed, 200);
  assert.equal(finalList.counts.pending, 0);
  assert.equal(finalList.counts.processing, 0);
  assert.equal(finalList.counts.needs_attention, 0);
});

test('11. Bounded concurrency strictly caps active Gemini calls at configured limit', async () => {
  const h = await getHarness();
  const firestoreDocs = new Map();
  let inFlight = 0;
  let maxInFlight = 0;
  const { env, mockFetch } = createEnvAndFetch({
    jwksPayload: h.jwksPayload,
    serviceAccountJson: h.serviceAccountJson,
    firestoreDocs,
    onGeminiFetch: async () => {
      inFlight += 1;
      if (inFlight > maxInFlight) maxInFlight = inFlight;
      await new Promise((resolve) => setTimeout(resolve, 25));
      inFlight -= 1;
      return geminiOkResponse();
    },
  });

  const t0 = 1_700_000_000_000;
  for (let i = 1; i <= 8; i += 1) {
    const id = `ws_conc_${i}`;
    firestoreDocs.set(`writingSubmissions/${id}`, {
      id,
      studentId: `stu_c_${i}`,
      lessonId: 'les-c',
      lessonTitle: 'Concurrency',
      content: `Essay ${i}`,
      status: 'submitted',
      aiStatus: 'pending',
    });
    await enqueueWritingAiJobAtomic(env, {
      submissionId: id,
      idempotencyKey: `idem_c_${i}`,
      studentId: `stu_c_${i}`,
      studentName: `Student ${i}`,
      assignmentTitle: 'Concurrency',
      yangonDate: '2027-01-01',
      maxAttempts: 6,
      nowMs: t0,
    });
  }

  await withMockFetch(mockFetch, async () => {
    const r = await processDueWritingAiJobs(env, { maxJobs: 8, concurrency: 2, nowMs: t0 });
    assert.equal(r.completed, 8);
  });
  assert.ok(maxInFlight <= 2, `Expected max concurrency <= 2, got ${maxInFlight}`);
});

test('12. Mandatory model gemini-3.5-flash-lite rejection preserves submission as needs_attention without fallback', async () => {
  const h = await getHarness();
  const firestoreDocs = new Map([
    ['writingSubmissions/ws_model_1', {
      id: 'ws_model_1',
      studentId: 'stu_m1',
      lessonId: 'les-1',
      lessonTitle: 'Model Test',
      content: 'Testing strict model enforcement.',
      status: 'submitted',
      aiStatus: 'pending',
    }],
  ]);
  const { env, mockFetch, calls } = createEnvAndFetch({
    jwksPayload: h.jwksPayload,
    serviceAccountJson: h.serviceAccountJson,
    firestoreDocs,
    geminiKeys: `${MOCK_GEMINI_KEY},${MOCK_GEMINI_KEY_2}`,
    onGeminiFetch: () =>
      new Response(JSON.stringify({ error: { message: 'Model models/gemini-3.5-flash-lite is not found' } }), {
        status: 404,
      }),
  });
  await enqueueWritingAiJobAtomic(env, {
    submissionId: 'ws_model_1',
    idempotencyKey: 'idem_model_1',
    studentId: 'stu_m1',
    studentName: 'Model Tester',
    assignmentTitle: 'Model Test',
    yangonDate: '2027-01-01',
    maxAttempts: 6,
  });

  await withMockFetch(mockFetch, async () => {
    const r = await processWritingAiJobById(env, 'ws_model_1');
    assert.equal(r.outcome, 'needs_attention');
  });

  // Never switches models or tries fallback model names
  assert.equal(calls.gemini.length, 1);
  assert.ok(calls.gemini[0].url.includes(`models/${REQUIRED_WRITING_GEMINI_MODEL}:generateContent`));
  assert.equal(calls.gemini[0].url.includes('2.5-flash'), false);
  assert.equal(firestoreDocs.get('writingSubmissions/ws_model_1').aiStatus, 'needs_attention');

  // Mismatched GEMINI_WRITING_MODEL env is also rejected explicitly
  const mismatchRes = await evaluateWritingWithGemini(
    { GEMINI_API_KEYS: MOCK_GEMINI_KEY, GEMINI_WRITING_MODEL: 'gemini-2.5-flash' },
    { content: 'Sample writing.' }
  );
  assert.equal(mismatchRes.ok, false);
  assert.equal(mismatchRes.errorCode, 'MODEL_MISMATCH');
  assert.equal(mismatchRes.retryable, false);

  // Oversized input rejected strictly
  const tooLongRes = await evaluateWritingWithGemini(
    { GEMINI_API_KEYS: MOCK_GEMINI_KEY },
    { content: 'x'.repeat(MAX_WRITING_AI_INPUT_CHARS + 1) }
  );
  assert.equal(tooLongRes.ok, false);
  assert.equal(tooLongRes.errorCode, 'INPUT_TOO_LONG');
});

test('13. Admin retry re-queues needs_attention job and rejects already completed job with 409', async () => {
  const h = await getHarness();
  const adminUid = 'admin_user_1';
  const adminSid = 'sess_admin_0001_valid_id';
  const firestoreDocs = new Map([
    [`users/${adminUid}`, { uid: adminUid, displayName: 'Admin', email: TEST_ADMIN_EMAIL, role: 'admin', membershipStatus: 'approved' }],
    ['writingSubmissions/ws_admin_retry_1', {
      id: 'ws_admin_retry_1',
      studentId: 'stu_ar_1',
      lessonId: 'les-1',
      lessonTitle: 'Retry Essay',
      content: 'Retry me cleanly please.',
      status: 'submitted',
      aiStatus: 'needs_attention',
    }],
  ]);
  let failOnce = true;
  const { env, mockFetch } = createEnvAndFetch({
    jwksPayload: h.jwksPayload,
    serviceAccountJson: h.serviceAccountJson,
    firestoreDocs,
    onGeminiFetch: () =>
      failOnce
        ? new Response(JSON.stringify({ error: { message: 'model unavailable' } }), { status: 404 })
        : geminiOkResponse(),
  });
  await seedDeviceSession(env, adminUid, adminSid);
  const adminToken = await h.signJwt({
    user_id: adminUid,
    email: TEST_ADMIN_EMAIL,
    email_verified: true,
    deviceSessionId: adminSid,
  });

  await enqueueWritingAiJobAtomic(env, {
    submissionId: 'ws_admin_retry_1',
    idempotencyKey: 'idem_admin_retry_1',
    studentId: 'stu_ar_1',
    studentName: 'Retry Student',
    assignmentTitle: 'Retry Essay',
    yangonDate: '2027-01-01',
    maxAttempts: 6,
  });

  await withMockFetch(mockFetch, async () => {
    const first = await processWritingAiJobById(env, 'ws_admin_retry_1');
    assert.equal(first.outcome, 'needs_attention');

    // Recover upstream and retry via admin API
    failOnce = false;
    const retryRes = await worker.fetch(
      new Request(`${API_ORIGIN}/api/admin/writing/ai-jobs/ws_admin_retry_1/retry`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${adminToken}`,
          'X-Device-Session-Id': adminSid,
        },
      }),
      env,
      { waitUntil: () => {}, passThroughOnException: () => {} }
    );
    assert.equal(retryRes.status, 200);
    const retryJson = await retryRes.json();
    assert.equal(retryJson.outcome, 'completed');

    // Second retry on completed job MUST fail with 409
    const retryAgain = await worker.fetch(
      new Request(`${API_ORIGIN}/api/admin/writing/ai-jobs/ws_admin_retry_1/retry`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${adminToken}`,
          'X-Device-Session-Id': adminSid,
        },
      }),
      env,
      { waitUntil: () => {}, passThroughOnException: () => {} }
    );
    assert.equal(retryAgain.status, 409);

    // Admin status response never leaks secrets or student essays
    const statusRes = await worker.fetch(
      new Request(`${API_ORIGIN}/api/admin/writing/ai-status`, {
        headers: {
          Authorization: `Bearer ${adminToken}`,
          'X-Device-Session-Id': adminSid,
        },
      }),
      env,
      { waitUntil: () => {}, passThroughOnException: () => {} }
    );
    const statusText = await statusRes.text();
    assert.equal(statusRes.status, 200);
    assert.equal(statusText.includes(MOCK_GEMINI_KEY), false);
    assert.equal(statusText.includes('Retry me cleanly'), false);
  });
});

test('14. Student cannot read another student submission (403) and Firestore rules block client writes to AI fields', async () => {
  const h = await getHarness();
  const s1 = 'stu_owner_1';
  const s2 = 'stu_other_2';
  const sid2 = 'sess_other_0002_valid_id';
  const firestoreDocs = new Map([
    [`users/${s2}`, { uid: s2, displayName: 'Other', email: 'other@example.com', membershipStatus: 'approved', role: 'student' }],
    ['writingSubmissions/ws_private_1', {
      id: 'ws_private_1',
      studentId: s1,
      lessonId: 'les-1',
      lessonTitle: 'Private Essay',
      content: 'My secret draft essay.',
      status: 'submitted',
      aiStatus: 'completed',
      aiFeedback: 'Private feedback.',
    }],
  ]);
  const { env, mockFetch } = createEnvAndFetch({
    jwksPayload: h.jwksPayload,
    serviceAccountJson: h.serviceAccountJson,
    firestoreDocs,
  });
  await seedDeviceSession(env, s2, sid2);
  const token2 = await h.signJwt({ user_id: s2, email: 'other@example.com', email_verified: true, deviceSessionId: sid2 });

  await withMockFetch(mockFetch, async () => {
    const res = await worker.fetch(
      new Request(`${API_ORIGIN}/api/writing/submissions/ws_private_1`, {
        headers: {
          Authorization: `Bearer ${token2}`,
          'X-Device-Session-Id': sid2,
        },
      }),
      env,
      { waitUntil: () => {}, passThroughOnException: () => {} }
    );
    assert.equal(res.status, 403);
  });

  // Firestore rules contract checks
  const rules = fs.readFileSync(path.resolve('firestore.rules'), 'utf8');
  const idx = rules.indexOf('match /writingSubmissions/{submissionId}');
  const block = rules.slice(idx, idx + 2500);
  assert.ok(block.includes("!incoming().keys().hasAny(["));
  assert.ok(block.includes("'aiStatus'"));
  assert.ok(block.includes("'aiFeedback'"));
  assert.ok(block.includes("'yangonDate'"));
  assert.ok(block.includes("'source'"));
  // Student update affectedKeys allowlist excludes every AI field
  assert.ok(block.includes("affectedKeys().hasOnly(['content', 'wordCount', 'attachmentUrl', 'attachmentFilename', 'attachmentMimeType', 'attachmentSizeBytes', 'attachmentStorageProvider', 'status', 'updatedAt'])"));
});

test('15. Website writing submission flow makes ZERO Telegram or Writing Coach Worker calls', async () => {
  const h = await getHarness();
  const uid = 'stu_notg_1';
  const sid = 'sess_notg_0001_valid_id';
  const firestoreDocs = new Map([
    [`users/${uid}`, { uid, displayName: 'NoTG', email: 'notg@example.com', membershipStatus: 'approved', role: 'student' }],
  ]);
  const forbiddenHits = [];
  const { env, mockFetch, calls } = createEnvAndFetch({
    jwksPayload: h.jwksPayload,
    serviceAccountJson: h.serviceAccountJson,
    firestoreDocs,
    onForbiddenUrl: (u) => forbiddenHits.push(u),
  });
  await seedDeviceSession(env, uid, sid);
  const token = await h.signJwt({ user_id: uid, email: 'notg@example.com', email_verified: true, deviceSessionId: sid });

  await withMockFetch(mockFetch, async () => {
    const bgPromises = [];
    const req = new Request(`${API_ORIGIN}/api/writing/submissions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'X-Device-Session-Id': sid,
      },
      body: JSON.stringify({
        lessonId: 'les-writing-1',
        lessonTitle: 'Zero Telegram Test',
        content: 'This submission must never touch Telegram or the coach worker.',
        idempotencyKey: 'idem-notg-1',
      }),
    });
    const r = await worker.fetch(req, env, {
      waitUntil: (p) => bgPromises.push(p),
      passThroughOnException: () => {},
    });
    assert.equal(r.status, 202);
    const data = await r.json();
    await Promise.allSettled(bgPromises);
    const saved = firestoreDocs.get(`writingSubmissions/${data.submissionId}`);
    assert.equal(saved.aiStatus, 'completed');
  });

  assert.equal(forbiddenHits.length, 0);
  assert.equal(calls.telegram.length, 0);
  assert.equal(calls.coach.length, 0);
  assert.equal(calls.gemini.length, 1);

  const evaluatorSrc = fs.readFileSync(path.resolve('worker/writingAiEvaluator.ts'), 'utf8');
  const routesSrc = fs.readFileSync(path.resolve('worker/writingAiRoutes.ts'), 'utf8');
  const appCtxSrc = fs.readFileSync(path.resolve('src/context/AppContext.tsx'), 'utf8');
  assert.equal(evaluatorSrc.includes('api.telegram.org'), false);
  assert.equal(routesSrc.includes('api.telegram.org'), false);
  assert.equal(routesSrc.includes('WRITING_COACH_WORKER_URL'), false);
  assert.equal(appCtxSrc.includes('/api/writing/notify-telegram'), false);
});
