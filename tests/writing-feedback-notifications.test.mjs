import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import worker from '../worker/index.ts';
import { base64UrlEncode } from '../worker/webPush.ts';

const TEST_PROJECT_ID = 'gen-lang-client-0307998828';
const TEST_DB_ID = 'ai-studio-47e56bec-009f-4b38-90d4-91910b935708';
const TEST_ADMIN_EMAIL = 'tzhplayer6@gmail.com';
const API_ORIGIN = 'https://english-paradise-api.tzhplayer6.workers.dev';
const APP_ORIGIN = 'https://english-paradise.tzhplayer6.workers.dev';

function readRepoFile(relPath) {
  return fs.readFileSync(path.join(process.cwd(), relPath), 'utf8');
}

function arrayBufferToPem(buf, label) {
  const bytes = new Uint8Array(buf);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  const b64 = btoa(binary);
  const lines = b64.match(/.{1,64}/g) || [];
  return `-----BEGIN ${label}-----\n${lines.join('\n')}\n-----END ${label}-----`;
}

async function generateVapidKeys() {
  const kp = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify']
  );
  const rawPub = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey));
  const jwkPriv = await crypto.subtle.exportKey('jwk', kp.privateKey);
  return {
    publicKey: base64UrlEncode(rawPub),
    privateKey: jwkPriv.d,
  };
}

async function generateClientSubKeys() {
  const kp = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits']
  );
  const rawPub = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey));
  const auth = crypto.getRandomValues(new Uint8Array(16));
  return {
    p256dh: base64UrlEncode(rawPub),
    auth: base64UrlEncode(auth),
  };
}

async function createAuthHarness() {
  const kid = 'wfb-test-kid-1';
  const [firebaseRsa, saRsa, vapid] = await Promise.all([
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
    generateVapidKeys(),
  ]);

  const pubJwk = await crypto.subtle.exportKey('jwk', firebaseRsa.publicKey);
  const jwksPayload = {
    keys: [{ ...pubJwk, kid, alg: 'RS256', use: 'sig' }],
  };
  const saPkcs8 = await crypto.subtle.exportKey('pkcs8', saRsa.privateKey);
  const saPrivateKeyPem = arrayBufferToPem(saPkcs8, 'PRIVATE KEY');

  async function signIdToken({
    uid,
    email,
    name = 'Test User',
    emailVerified = true,
    signInProvider = 'google.com',
  }) {
    const enc = new TextEncoder();
    const now = Math.floor(Date.now() / 1000);
    const header = base64UrlEncode(enc.encode(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid })));
    const payload = base64UrlEncode(
      enc.encode(
        JSON.stringify({
          iss: `https://securetoken.google.com/${TEST_PROJECT_ID}`,
          aud: TEST_PROJECT_ID,
          sub: uid,
          user_id: uid,
          email,
          name,
          email_verified: emailVerified,
          iat: now - 10,
          exp: now + 3600,
          auth_time: now - 10,
          firebase: { sign_in_provider: signInProvider },
        })
      )
    );
    const sig = new Uint8Array(
      await crypto.subtle.sign(
        'RSASSA-PKCS1-v1_5',
        firebaseRsa.privateKey,
        enc.encode(`${header}.${payload}`)
      )
    );
    return `${header}.${payload}.${base64UrlEncode(sig)}`;
  }

  return { jwksPayload, saPrivateKeyPem, vapid, signIdToken };
}

let harnessPromise = null;
function getHarness() {
  if (!harnessPromise) harnessPromise = createAuthHarness();
  return harnessPromise;
}

function makeMockDurableObject() {
  const kv = new Map();
  const locks = new Set();
  return {
    idFromName: (name) => name,
    get: () => ({
      fetch: async (req, init = {}) => {
        const url = new URL(typeof req === 'string' ? req : req.url);
        let body = {};
        if (req instanceof Request && req.method === 'POST') {
          body = await req.json().catch(() => ({}));
        } else if (init && typeof init.body === 'string') {
          body = JSON.parse(init.body || '{}');
        }
        if (url.pathname === '/ratelimit/hit') return Response.json({ allowed: true });
        if (url.pathname === '/lock/acquire') {
          if (locks.has(body.key)) return Response.json({ acquired: false });
          locks.add(body.key);
          return Response.json({ acquired: true });
        }
        if (url.pathname === '/lock/release') {
          locks.delete(body.key);
          return Response.json({ ok: true });
        }
        if (url.pathname === '/kv/get') {
          return Response.json({
            found: kv.has(body.key),
            value: kv.has(body.key) ? kv.get(body.key) : null,
          });
        }
        if (url.pathname === '/kv/set') {
          kv.set(body.key, body.value);
          return Response.json({ ok: true });
        }
        if (url.pathname === '/device/check') {
          return Response.json({ ok: true, allowed: true, hasAnySession: false, status: 'unenrolled' });
        }
        return Response.json({ ok: true });
      },
    }),
  };
}

function makeEnv(harness, overrides = {}) {
  return {
    FIREBASE_PROJECT_ID: TEST_PROJECT_ID,
    FIREBASE_FIRESTORE_DATABASE_ID: TEST_DB_ID,
    ADMIN_EMAIL: TEST_ADMIN_EMAIL,
    ALLOWED_ORIGINS: APP_ORIGIN,
    APP_URL: APP_ORIGIN,
    VAPID_PUBLIC_KEY: harness.vapid.publicKey,
    VAPID_PRIVATE_KEY: harness.vapid.privateKey,
    VAPID_SUBJECT: 'mailto:admin@englishparadise.test',
    FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify({
      client_email: `firebase-admin@${TEST_PROJECT_ID}.iam.gserviceaccount.com`,
      private_key: harness.saPrivateKeyPem,
      token_uri: 'https://oauth2.googleapis.com/token',
    }),
    CFO_STATE: makeMockDurableObject(),
    ...overrides,
  };
}

function toFsValue(v) {
  if (typeof v === 'string') return { stringValue: v };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') {
    return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  }
  if (Array.isArray(v)) {
    return { arrayValue: { values: v.map(toFsValue) } };
  }
  if (v && typeof v === 'object') {
    const fields = {};
    for (const [k, val] of Object.entries(v)) {
      fields[k] = toFsValue(val);
    }
    return { mapValue: { fields } };
  }
  return { nullValue: null };
}

function toFsDoc(collection, docId, obj) {
  const fields = {};
  for (const [k, v] of Object.entries(obj)) {
    fields[k] = toFsValue(v);
  }
  return {
    name: `projects/${TEST_PROJECT_ID}/databases/${TEST_DB_ID}/documents/${collection}/${docId}`,
    fields,
    updateTime: '2026-12-27T05:00:00.000Z',
  };
}

function fromFsValue(v) {
  if (!v) return undefined;
  if ('stringValue' in v) return v.stringValue;
  if ('booleanValue' in v) return v.booleanValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return v.doubleValue;
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(fromFsValue);
  if ('mapValue' in v) {
    const out = {};
    for (const [k, val] of Object.entries(v.mapValue.fields || {})) out[k] = fromFsValue(val);
    return out;
  }
  return null;
}

function makeMockFirestoreAndPush({
  harness,
  docs,
  pushHandler = async () => new Response('', { status: 201 }),
  failNotificationWrite = false,
}) {
  const pushRequests = [];
  const originalFetch = globalThis.fetch;

  const mockFetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    const method = (init.method || (input instanceof Request ? input.method : 'GET')).toUpperCase();

    if (url.includes('robot/v1/metadata/jwk/securetoken@system.gserviceaccount.com')) {
      return Response.json(harness.jwksPayload);
    }
    if (url === 'https://oauth2.googleapis.com/token') {
      return Response.json({ access_token: 'mock-sa-token', expires_in: 3600 });
    }
    if (url.includes('fcm.googleapis.com') || url.includes('web.push.apple.com')) {
      pushRequests.push({ url, method, headers: init.headers });
      return pushHandler(url, init);
    }

    const docMatch = url.match(/\/documents\/([^/:?]+)\/([^/?]+)(?:\?.*)?$/);
    if (docMatch && method === 'GET') {
      const key = `${docMatch[1]}/${docMatch[2]}`;
      if (!docs.has(key)) return new Response('Not Found', { status: 404 });
      return Response.json(toFsDoc(docMatch[1], docMatch[2], docs.get(key)));
    }
    if (docMatch && method === 'DELETE') {
      const key = `${docMatch[1]}/${docMatch[2]}`;
      docs.delete(key);
      return Response.json({});
    }
    if (url.includes('/documents:runQuery')) {
      const body = JSON.parse(String(init.body || '{}'));
      const coll = body?.structuredQuery?.from?.[0]?.collectionId;
      const fieldPath = body?.structuredQuery?.where?.fieldFilter?.field?.fieldPath;
      const expected = fromFsValue(body?.structuredQuery?.where?.fieldFilter?.value);
      const matches = [];
      for (const [k, v] of docs.entries()) {
        if (!k.startsWith(`${coll}/`)) continue;
        if (!fieldPath || v[fieldPath] === expected) {
          const docId = k.slice(coll.length + 1);
          matches.push({ document: toFsDoc(coll, docId, v) });
        }
      }
      return Response.json(matches);
    }
    if (url.includes('/documents:commit')) {
      const body = JSON.parse(String(init.body || '{}'));
      for (const w of body.writes || []) {
        const name = String(w.update?.name || '');
        const m = name.match(/\/documents\/([^/]+)\/([^/]+)$/);
        if (!m) continue;
        if (failNotificationWrite && m[1] === 'notifications') {
          return new Response(
            JSON.stringify({ error: { message: 'Simulated notifications write failure' } }),
            { status: 500, headers: { 'Content-Type': 'application/json' } }
          );
        }
        const obj = {};
        for (const [fk, fv] of Object.entries(w.update?.fields || {})) {
          obj[fk] = fromFsValue(fv);
        }
        docs.set(`${m[1]}/${m[2]}`, obj);
      }
      return Response.json({ writeResults: (body.writes || []).map(() => ({})) });
    }
    throw new Error(`Unexpected fetch URL in writing-feedback test: ${method} ${url}`);
  };

  return {
    pushRequests,
    install: () => {
      globalThis.fetch = mockFetch;
    },
    restore: () => {
      globalThis.fetch = originalFetch;
    },
  };
}

function makeSubKeys(uid, keys, endpoint, hashChar = 'a') {
  const hash = hashChar.repeat(64);
  return {
    id: `ps_${hash.slice(0, 24)}`,
    userId: uid,
    endpoint,
    endpointHash: hash,
    keys,
    platform: 'ios',
    browser: 'Safari',
    isStandalone: true,
    enabled: true,
    failureCount: 0,
  };
}

test('Teacher feedback creates student in-app notification + Web Push + audit logs without duplicates or leaking private feedback', async () => {
  const harness = await getHarness();
  const teacherToken = await harness.signIdToken({
    uid: 'teacher_1',
    email: 'teacher@englishparadise.test',
    name: 'Teacher Moe',
  });
  const studentKeys = await generateClientSubKeys();
  const teacherKeys = await generateClientSubKeys();
  const docs = new Map([
    ['teachers/teacher_1', { uid: 'teacher_1', email: 'teacher@englishparadise.test' }],
    ['users/teacher_1', { uid: 'teacher_1', role: 'teacher' }],
    [
      'writingSubmissions/ws_student1_001',
      {
        id: 'ws_student1_001',
        studentId: 'student_target_1',
        lessonId: 'lesson_essay_42',
        lessonTitle: 'Opinion Essay: Remote Work',
        status: 'reviewed',
        overallScore: 88,
        teacherFeedback: 'PRIVATE_SECRET_TEACHER_COMMENT_DO_NOT_LEAK_TO_PUSH',
      },
    ],
    [
      'pushPreferences/student_target_1',
      {
        userId: 'student_target_1',
        enabled: true,
        categories: {
          new_lesson: true,
          daily_reminder: true,
          membership_update: true,
          admin_announcement: true,
          platform_update: true,
        },
      },
    ],
    [
      `pushSubscriptions/ps_${'a'.repeat(24)}`,
      makeSubKeys(
        'student_target_1',
        studentKeys,
        'https://fcm.googleapis.com/fcm/send/student-device-1',
        'a'
      ),
    ],
    [
      `pushSubscriptions/ps_${'b'.repeat(24)}`,
      makeSubKeys(
        'teacher_1',
        teacherKeys,
        'https://fcm.googleapis.com/fcm/send/teacher-device-1',
        'b'
      ),
    ],
  ]);

  const env = makeEnv(harness);
  const mock = makeMockFirestoreAndPush({ harness, docs });
  mock.install();

  try {
    // 1. First save notifies student (NOT teacher)
    const res1 = await worker.fetch(
      new Request(`${API_ORIGIN}/api/writing/notify-feedback`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${teacherToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          submissionId: 'ws_student1_001',
          // Spoofed client fields must be ignored in favor of authoritative Firestore doc
          studentId: 'evil_spoof_uid',
          lessonTitle: 'Spoof Title',
        }),
      }),
      env
    );
    const data1 = await res1.json();
    assert.equal(res1.status, 200, JSON.stringify(data1));
    assert.equal(data1.ok, true);
    assert.equal(data1.alreadySent, false);
    assert.equal(data1.inAppCreated, true);
    assert.equal(data1.pushSentCount, 1);
    assert.equal(data1.pushTargetedCount, 1);
    assert.equal(data1.pushCampaignRecorded, true);

    // Strictly targeted to student_target_1, never teacher or spoofed UID
    const notif = docs.get(`notifications/${data1.inAppNotificationId}`);
    assert.ok(notif, 'In-app notification doc must exist');
    assert.equal(notif.targetType, 'user');
    assert.equal(notif.targetUserId, 'student_target_1');
    assert.equal(notif.actionRoute, '/writing/lesson_essay_42');
    assert.match(notif.message, /Opinion Essay: Remote Work/);

    // Only student's device was pushed, never teacher's
    assert.equal(mock.pushRequests.length, 1);
    assert.ok(mock.pushRequests[0].url.includes('student-device-1'));

    // pushNotifications audit doc & pushDeliveryLogs created without leaking private feedback
    const campaign = docs.get(`pushNotifications/${data1.pushCampaignId}`);
    assert.ok(campaign, 'pushNotifications history record must exist');
    assert.equal(campaign.status, 'sent');
    assert.deepEqual(campaign.targetUserIds, ['student_target_1']);
    assert.equal(
      JSON.stringify(campaign).includes('PRIVATE_SECRET_TEACHER_COMMENT'),
      false,
      'Private teacher feedback must NOT be stored in pushNotifications'
    );
    const deliveryLog = docs.get(
      `pushDeliveryLogs/${data1.pushCampaignId}_${'a'.repeat(20)}`
    );
    assert.ok(deliveryLog, 'pushDeliveryLogs record must exist');
    assert.equal(deliveryLog.status, 'sent');
    assert.equal(deliveryLog.userId, 'student_target_1');

    // 2. Repeated save of the SAME reviewed feedback does NOT duplicate notifications
    const res2 = await worker.fetch(
      new Request(`${API_ORIGIN}/api/writing/notify-feedback`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${teacherToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ submissionId: 'ws_student1_001' }),
      }),
      env
    );
    const data2 = await res2.json();
    assert.equal(res2.status, 200);
    assert.equal(data2.alreadySent, true);
    assert.equal(data2.inAppCreated, false);
    assert.equal(data2.pushSentCount, 0);
    assert.equal(mock.pushRequests.length, 1, 'Duplicate save must NOT resend push');
  } finally {
    mock.restore();
  }
});

test('Unauthorized callers and unreviewed/draft submissions cannot trigger feedback notifications', async () => {
  const harness = await getHarness();
  const studentToken = await harness.signIdToken({
    uid: 'student_target_2',
    email: 'student2@englishparadise.test',
    signInProvider: 'password',
  });
  const adminToken = await harness.signIdToken({
    uid: 'admin_1',
    email: TEST_ADMIN_EMAIL,
  });
  const docs = new Map([
    [
      'writingSubmissions/ws_draft_1',
      {
        id: 'ws_draft_1',
        studentId: 'student_target_2',
        lessonId: 'lesson_1',
        lessonTitle: 'Draft Essay',
        status: 'submitted',
      },
    ],
  ]);

  const env = makeEnv(harness);
  const mock = makeMockFirestoreAndPush({ harness, docs });
  mock.install();

  try {
    // Unauthenticated -> 401
    const unauth = await worker.fetch(
      new Request(`${API_ORIGIN}/api/writing/notify-feedback`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ submissionId: 'ws_draft_1' }),
      }),
      env
    );
    assert.equal(unauth.status, 401);

    // Student cannot trigger feedback notification -> 403
    const forbidden = await worker.fetch(
      new Request(`${API_ORIGIN}/api/writing/notify-feedback`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${studentToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ submissionId: 'ws_draft_1' }),
      }),
      env
    );
    assert.equal(forbidden.status, 403);

    // Admin calling for unreviewed/submitted doc -> skipped, no notification created
    const skipped = await worker.fetch(
      new Request(`${API_ORIGIN}/api/writing/notify-feedback`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${adminToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ submissionId: 'ws_draft_1' }),
      }),
      env
    );
    const skipData = await skipped.json();
    assert.equal(skipped.status, 200);
    assert.equal(skipData.skipped, true);
    assert.equal([...docs.keys()].some((k) => k.startsWith('notifications/')), false);
    assert.equal(mock.pushRequests.length, 0);
  } finally {
    mock.restore();
  }
});

test('Push preferences are respected while keeping in-app notification created', async () => {
  const harness = await getHarness();
  const adminToken = await harness.signIdToken({
    uid: 'admin_1',
    email: TEST_ADMIN_EMAIL,
  });
  const studentKeys = await generateClientSubKeys();
  const docs = new Map([
    [
      'writingSubmissions/ws_pref_off',
      {
        id: 'ws_pref_off',
        studentId: 'student_pref_1',
        lessonId: 'lesson_2',
        lessonTitle: 'Task 2 Essay',
        status: 'needs_revision',
      },
    ],
    [
      'pushPreferences/student_pref_1',
      {
        userId: 'student_pref_1',
        enabled: true,
        categories: {
          new_lesson: true,
          daily_reminder: true,
          membership_update: true,
          admin_announcement: false,
          platform_update: true,
        },
      },
    ],
    [
      `pushSubscriptions/ps_${'c'.repeat(24)}`,
      makeSubKeys(
        'student_pref_1',
        studentKeys,
        'https://web.push.apple.com/ios-sub-1',
        'c'
      ),
    ],
  ]);

  const env = makeEnv(harness);
  const mock = makeMockFirestoreAndPush({ harness, docs });
  mock.install();

  try {
    const res = await worker.fetch(
      new Request(`${API_ORIGIN}/api/writing/notify-feedback`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${adminToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ submissionId: 'ws_pref_off' }),
      }),
      env
    );
    const data = await res.json();
    assert.equal(res.status, 200);
    assert.equal(data.inAppCreated, true);
    assert.equal(data.pushSentCount, 0);
    assert.equal(data.pushSkippedReason, 'category_disabled_by_user');
    assert.equal(mock.pushRequests.length, 0);
    const campaign = docs.get(`pushNotifications/${data.pushCampaignId}`);
    assert.equal(campaign?.deliveryStats?.skippedPreferenceCount, 1);
  } finally {
    mock.restore();
  }
});

test('In-app notification failure and Web Push delivery failure are handled independently', async () => {
  const harness = await getHarness();
  const adminToken = await harness.signIdToken({
    uid: 'admin_1',
    email: TEST_ADMIN_EMAIL,
  });
  const studentKeys = await generateClientSubKeys();

  // Case A: in-app Firestore write fails -> Web Push still succeeds
  const docsA = new Map([
    [
      'writingSubmissions/ws_indep_a',
      {
        id: 'ws_indep_a',
        studentId: 'student_indep_1',
        lessonId: 'lesson_3',
        lessonTitle: 'Summary Writing',
        status: 'reviewed',
      },
    ],
    [
      `pushSubscriptions/ps_${'d'.repeat(24)}`,
      makeSubKeys(
        'student_indep_1',
        studentKeys,
        'https://fcm.googleapis.com/fcm/send/indep-a',
        'd'
      ),
    ],
  ]);
  const mockA = makeMockFirestoreAndPush({
    harness,
    docs: docsA,
    failNotificationWrite: true,
  });
  mockA.install();
  try {
    const res = await worker.fetch(
      new Request(`${API_ORIGIN}/api/writing/notify-feedback`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${adminToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ submissionId: 'ws_indep_a' }),
      }),
      makeEnv(harness)
    );
    const data = await res.json();
    assert.equal(res.status, 200);
    assert.equal(data.inAppCreated, false);
    assert.equal(data.pushSentCount, 1);
    assert.equal(data.ok, true);
  } finally {
    mockA.restore();
  }

  // Case B: Web Push returns 500 -> in-app notification still succeeds
  const docsB = new Map([
    [
      'writingSubmissions/ws_indep_b',
      {
        id: 'ws_indep_b',
        studentId: 'student_indep_2',
        lessonId: 'lesson_4',
        lessonTitle: 'Letter Writing',
        status: 'reviewed',
      },
    ],
    [
      `pushSubscriptions/ps_${'e'.repeat(24)}`,
      makeSubKeys(
        'student_indep_2',
        studentKeys,
        'https://fcm.googleapis.com/fcm/send/indep-b',
        'e'
      ),
    ],
  ]);
  const mockB = makeMockFirestoreAndPush({
    harness,
    docs: docsB,
    pushHandler: async () => new Response('Server Error', { status: 500 }),
  });
  mockB.install();
  try {
    const res = await worker.fetch(
      new Request(`${API_ORIGIN}/api/writing/notify-feedback`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${adminToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ submissionId: 'ws_indep_b' }),
      }),
      makeEnv(harness)
    );
    const data = await res.json();
    assert.equal(res.status, 200);
    assert.equal(data.inAppCreated, true);
    assert.equal(data.pushSentCount, 0);
    assert.equal(data.pushFailedCount, 1);
    assert.equal(data.ok, true);
  } finally {
    mockB.restore();
  }
});

test('Contract: AppContext only notifies after updateDoc succeeds and AdminDashboard surfaces outcome safely', () => {
  const ctx = readRepoFile('src/context/AppContext.tsx');
  const adminPage = readRepoFile('src/pages/AdminDashboardPage.tsx');

  const fnStart = ctx.indexOf('const reviewWritingSubmission = useCallback(');
  assert.ok(fnStart >= 0, 'reviewWritingSubmission must exist');
  const fnBody = ctx.slice(fnStart, fnStart + 1800);
  const updateIdx = fnBody.indexOf("updateDoc(doc(db, 'writingSubmissions', id)");
  const catchIdx = fnBody.indexOf('handleFirestoreError(error, OperationType.UPDATE');
  const notifyIdx = fnBody.indexOf('/api/writing/notify-feedback');

  assert.ok(updateIdx >= 0 && catchIdx > updateIdx && notifyIdx > catchIdx, 'notify-feedback must run strictly after updateDoc try/catch completes successfully');
  assert.ok(adminPage.includes('await reviewWritingSubmission(activeSub.id,'));
  assert.ok(adminPage.includes('Feedback published. Student notified (in-app + push).'));
});
