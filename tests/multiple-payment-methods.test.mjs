import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import worker from '../worker/index.ts';
import { base64UrlEncode } from '../worker/webPush.ts';
import {
  getEnabledPaymentMethods,
  getPaymentMethodLabel,
  normalizePaymentMethodId,
  parseSubmittedPaymentMethodId,
  resolvePaymentMethodsMap,
  stripPrivatePaymentConfigFields,
  validateAdminPaymentMethodPatch,
} from '../src/utils/paymentMethods.ts';
import { verifyPaymentScreenshotWithGemini } from '../worker/paymentOcr.ts';
import { buildPaymentTelegramCaption } from '../server/telegram.ts';

const TEST_PROJECT_ID = 'gen-lang-client-0307998828';
const TEST_DB_ID = 'ai-studio-47e56bec-009f-4b38-90d4-91910b935708';
const TEST_ADMIN_EMAIL = 'tzhplayer6@gmail.com';
const API_ORIGIN = 'https://english-paradise-api.tzhplayer6.workers.dev';
const APP_ORIGIN = 'https://english-paradise.tzhplayer6.workers.dev';

const TINY_PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xde,
  0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41, 0x54,
  0x08, 0xd7, 0x63, 0xf8, 0xcf, 0xc0, 0x00, 0x00, 0x03, 0x01, 0x01, 0x00,
  0x18, 0xdd, 0x8d, 0xb0,
  0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
]);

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

let cachedHarnessPromise = null;
function getHarness() {
  if (!cachedHarnessPromise) {
    cachedHarnessPromise = (async () => {
      const kid = 'multi-pay-kid-1';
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
      const saPkcs8 = await crypto.subtle.exportKey('pkcs8', saRsa.privateKey);
      const saPrivateKeyPem = arrayBufferToPem(saPkcs8, 'PRIVATE KEY');

      async function signIdToken({
        uid = 'student_1',
        email = 'student@example.com',
        name = 'Student One',
        emailVerified = true,
        signInProvider = 'password',
      } = {}) {
        const enc = new TextEncoder();
        const now = Math.floor(Date.now() / 1000);
        const header = base64UrlEncode(enc.encode(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid })));
        const claims = {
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
        };
        const payload = base64UrlEncode(enc.encode(JSON.stringify(claims)));
        const sig = new Uint8Array(
          await crypto.subtle.sign(
            'RSASSA-PKCS1-v1_5',
            firebaseRsa.privateKey,
            enc.encode(`${header}.${payload}`)
          )
        );
        return `${header}.${payload}.${base64UrlEncode(sig)}`;
      }
      return { jwksPayload, saPrivateKeyPem, signIdToken };
    })();
  }
  return cachedHarnessPromise;
}

function makeMockDO() {
  const kv = new Map();
  const txClaims = new Map();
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
        if (url.pathname === '/lock/acquire') return Response.json({ acquired: true });
        if (url.pathname === '/lock/release') return Response.json({ ok: true });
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
        if (url.pathname === '/tx/reserve') {
          const existing = txClaims.get(body.txId);
          if (existing) {
            return Response.json({
              ok: false,
              duplicate: true,
              alreadyCommitted: existing.committed === true,
            });
          }
          txClaims.set(body.txId, { subId: body.subId, committed: false });
          return Response.json({ ok: true, duplicate: false, alreadyCommitted: false });
        }
        if (url.pathname === '/tx/commit') {
          txClaims.set(body.txId, { subId: body.subId, committed: true });
          return Response.json({ ok: true });
        }
        if (url.pathname === '/tx/release') {
          txClaims.delete(body.txId);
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

function makeEnv(saPrivateKeyPem, overrides = {}) {
  return {
    FIREBASE_PROJECT_ID: TEST_PROJECT_ID,
    FIREBASE_FIRESTORE_DATABASE_ID: TEST_DB_ID,
    ADMIN_EMAIL: TEST_ADMIN_EMAIL,
    ALLOWED_ORIGINS: APP_ORIGIN,
    APP_URL: APP_ORIGIN,
    FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify({
      client_email: `firebase-admin@${TEST_PROJECT_ID}.iam.gserviceaccount.com`,
      private_key: saPrivateKeyPem,
      token_uri: 'https://oauth2.googleapis.com/token',
    }),
    CFO_STATE: makeMockDO(),
    ...overrides,
  };
}

function toFsValue(v) {
  if (typeof v === 'string') return { stringValue: v };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') {
    return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  }
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    const fields = {};
    for (const [k, val] of Object.entries(v)) {
      if (val !== undefined) fields[k] = toFsValue(val);
    }
    return { mapValue: { fields } };
  }
  return { nullValue: null };
}

function toFsDoc(collection, docId, obj) {
  const fields = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) fields[k] = toFsValue(v);
  }
  return {
    name: `projects/${TEST_PROJECT_ID}/databases/${TEST_DB_ID}/documents/${collection}/${docId}`,
    fields,
    updateTime: '2026-12-29T00:00:00.000Z',
  };
}

function makeExecCtx() {
  const pending = [];
  return {
    waitUntil(p) {
      pending.push(Promise.resolve(p));
    },
    async flush() {
      await Promise.allSettled(pending);
    },
  };
}

function makeSubmitFd(paymentMethod, idempotencyKey = 'idem_mp_test_001') {
  const fd = new FormData();
  fd.append('planId', 'plan_lifetime');
  if (paymentMethod !== undefined && paymentMethod !== null) {
    fd.append('paymentMethod', paymentMethod);
  }
  fd.append('idempotencyKey', idempotencyKey);
  fd.append('screenshot', new File([TINY_PNG_BYTES], 'receipt.png', { type: 'image/png' }));
  return fd;
}

const SAMPLE_METHODS = {
  kbzpay: {
    enabled: true,
    qrImageUrl: 'https://ik.imagekit.io/demo/qr-kbz.png',
    qrImageFileId: 'ik_secret_file_kbz_1',
    accountName: 'KBZ Owner',
    accountNumber: '09111111111',
    instructions: 'Transfer via KBZPay',
  },
  wavepay: {
    enabled: false,
    qrImageUrl: 'https://ik.imagekit.io/demo/qr-wave.png',
    qrImageFileId: 'ik_secret_file_wave_1',
    accountName: 'Wave Owner',
    accountNumber: '09222222222',
    instructions: 'Hidden disabled WavePay',
  },
  ayapay: {
    enabled: true,
    qrImageUrl: '',
    accountName: 'AYA Owner',
    accountNumber: '09333333333',
    instructions: 'Transfer via AYA Pay',
  },
};

test('Helpers: normalization, strict submission parsing, readable labels, and legacy fallback', () => {
  assert.equal(normalizePaymentMethodId('KBZPay'), 'kbzpay');
  assert.equal(normalizePaymentMethodId('KPay'), 'kbzpay');
  assert.equal(normalizePaymentMethodId('Wave Money'), 'wavepay');
  assert.equal(normalizePaymentMethodId('AYA Pay'), 'ayapay');
  assert.equal(normalizePaymentMethodId('Cash'), null);

  assert.equal(parseSubmittedPaymentMethodId(' kbzpay '), 'kbzpay');
  assert.equal(parseSubmittedPaymentMethodId('WAVEPAY'), 'wavepay');
  assert.equal(parseSubmittedPaymentMethodId('ayapay'), 'ayapay');
  assert.equal(parseSubmittedPaymentMethodId('kpay'), null);
  assert.equal(parseSubmittedPaymentMethodId('Wave Money'), null);
  assert.equal(parseSubmittedPaymentMethodId(''), null);

  assert.equal(getPaymentMethodLabel('kbzpay'), 'KBZPay');
  assert.equal(getPaymentMethodLabel('wavepay'), 'WavePay');
  assert.equal(getPaymentMethodLabel('ayapay'), 'AYA Pay');
  assert.equal(getPaymentMethodLabel('Legacy Bank Transfer'), 'Legacy Bank Transfer');

  // Legacy fallback never invents data and maps only recognizable provider name
  const legacyMap = resolvePaymentMethodsMap({
    methodName: 'KPay',
    accountHolderName: 'Legacy Owner',
    accountNumber: '09999999999',
    qrImageUrl: 'https://ik.imagekit.io/demo/legacy.png',
    instructions: 'Legacy steps',
  });
  assert.equal(legacyMap.kbzpay.enabled, true);
  assert.equal(legacyMap.kbzpay.accountName, 'Legacy Owner');
  assert.equal(legacyMap.wavepay.enabled, false);
  assert.equal(legacyMap.wavepay.accountNumber, '');
  assert.equal(legacyMap.ayapay.enabled, false);

  const emptyMap = resolvePaymentMethodsMap({});
  assert.equal(getEnabledPaymentMethods({ methods: emptyMap }).length, 0);

  const pub = stripPrivatePaymentConfigFields({ methods: SAMPLE_METHODS });
  assert.deepEqual(
    pub.methods.map((m) => m.id),
    ['kbzpay', 'ayapay']
  );
  assert.equal('qrImageFileId' in pub.methods[0], false);

  const invalidPatch = validateAdminPaymentMethodPatch({ enabled: 'yes' });
  assert.equal(invalidPatch.ok, false);
  const badUrlPatch = validateAdminPaymentMethodPatch({
    enabled: true,
    qrImageUrl: 'javascript:alert(1)',
    accountName: 'Test',
    accountNumber: '091234',
    instructions: '',
  });
  assert.equal(badUrlPatch.ok, false);
});

test('Worker GET /api/payments/methods: returns only enabled providers without private fields', async () => {
  const { saPrivateKeyPem } = await getHarness();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url === 'https://oauth2.googleapis.com/token') {
      return Response.json({ access_token: 'mock-sa-token', expires_in: 3600 });
    }
    if (url.includes('/documents/siteSettings/global')) {
      return Response.json(
        toFsDoc('siteSettings', 'global', {
          id: 'global',
          paymentConfig: { methods: SAMPLE_METHODS },
        })
      );
    }
    throw new Error(`Unexpected fetch URL: ${url}`);
  };
  try {
    const res = await worker.fetch(
      new Request(`${API_ORIGIN}/api/payments/methods`, { method: 'GET' }),
      makeEnv(saPrivateKeyPem),
      makeExecCtx()
    );
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('Cache-Control'), 'no-store');
    const data = await res.json();
    assert.deepEqual(
      data.methods.map((m) => m.id),
      ['kbzpay', 'ayapay']
    );
    assert.equal(data.methods.some((m) => m.id === 'wavepay'), false);
    assert.equal(JSON.stringify(data).includes('ik_secret_file_'), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Worker Admin payment method endpoints: enforce 401/403, validate inputs, and update providers independently', async () => {
  const { jwksPayload, saPrivateKeyPem, signIdToken } = await getHarness();
  const studentToken = await signIdToken({ uid: 'student_x', email: 'student@example.com' });
  const adminToken = await signIdToken({
    uid: 'admin_x',
    email: TEST_ADMIN_EMAIL,
    signInProvider: 'google.com',
  });

  const unauthRes = await worker.fetch(
    new Request(`${API_ORIGIN}/api/admin/payment-methods`, { method: 'GET' }),
    makeEnv(saPrivateKeyPem),
    makeExecCtx()
  );
  assert.equal(unauthRes.status, 401);

  const commits = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url.includes('robot/v1/metadata/jwk/securetoken@system.gserviceaccount.com')) {
      return Response.json(jwksPayload);
    }
    if (url === 'https://oauth2.googleapis.com/token') {
      return Response.json({ access_token: 'mock-sa-token', expires_in: 3600 });
    }
    if (url.includes('/documents/users/student_x')) {
      return Response.json(toFsDoc('users', 'student_x', { uid: 'student_x', role: 'student' }));
    }
    if (url.includes('/documents/users/admin_x')) {
      return Response.json(
        toFsDoc('users', 'admin_x', { uid: 'admin_x', email: TEST_ADMIN_EMAIL, role: 'admin' })
      );
    }
    if (url.includes('/documents/siteSettings/global')) {
      return Response.json(
        toFsDoc('siteSettings', 'global', {
          id: 'global',
          paymentConfig: {
            methodName: 'Legacy KPay',
            methods: SAMPLE_METHODS,
          },
        })
      );
    }
    if (url.includes('/documents:commit')) {
      const body = JSON.parse(String(init.body || '{}'));
      commits.push(body);
      return Response.json({ writeResults: [{ }] });
    }
    throw new Error(`Unexpected fetch URL: ${url}`);
  };
  try {
    // Student forbidden
    const forbiddenRes = await worker.fetch(
      new Request(`${API_ORIGIN}/api/admin/payment-methods`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${studentToken}` },
      }),
      makeEnv(saPrivateKeyPem),
      makeExecCtx()
    );
    assert.equal(forbiddenRes.status, 403);

    // Invalid methodId
    const badIdRes = await worker.fetch(
      new Request(`${API_ORIGIN}/api/admin/payment-methods/bitcoin`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          enabled: true,
          qrImageUrl: '',
          accountName: 'Test',
          accountNumber: '123',
          instructions: '',
        }),
      }),
      makeEnv(saPrivateKeyPem),
      makeExecCtx()
    );
    assert.equal(badIdRes.status, 400);

    // Updating wavepay leaves kbzpay and ayapay untouched via atomic updateMaskPaths
    const putRes = await worker.fetch(
      new Request(`${API_ORIGIN}/api/admin/payment-methods/wavepay`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          enabled: true,
          qrImageUrl: 'https://ik.imagekit.io/demo/qr-wave.png',
          qrImageFileId: 'ik_secret_file_wave_1',
          accountName: 'Updated Wave Owner',
          accountNumber: '09888888888',
          instructions: 'Send via WavePay',
        }),
      }),
      makeEnv(saPrivateKeyPem),
      makeExecCtx()
    );
    assert.equal(putRes.status, 200);
    const putData = await putRes.json();
    assert.equal(putData.methods.wavepay.enabled, true);
    assert.equal(putData.methods.wavepay.accountName, 'Updated Wave Owner');
    assert.equal(putData.methods.kbzpay.accountName, 'KBZ Owner');
    assert.equal(putData.methods.ayapay.accountName, 'AYA Owner');
    assert.deepEqual(commits[0].writes[0].updateMask.fieldPaths, ['paymentConfig.methods.wavepay']);

    // QR upload returns 503 when ImageKit is not configured
    const fdNoIk = new FormData();
    fdNoIk.append('file', new File([TINY_PNG_BYTES], 'qr.png', { type: 'image/png' }));
    const noIkRes = await worker.fetch(
      new Request(`${API_ORIGIN}/api/admin/payment-methods/kbzpay/qr`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}` },
        body: fdNoIk,
      }),
      makeEnv(saPrivateKeyPem),
      makeExecCtx()
    );
    assert.equal(noIkRes.status, 503);

    // QR upload rejects invalid file type (text file disguised as png)
    const fdBad = new FormData();
    fdBad.append('file', new File(['not an image'], 'fake.png', { type: 'image/png' }));
    const badFileRes = await worker.fetch(
      new Request(`${API_ORIGIN}/api/admin/payment-methods/kbzpay/qr`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}` },
        body: fdBad,
      }),
      makeEnv(saPrivateKeyPem),
      makeExecCtx()
    );
    assert.equal(badFileRes.status, 400);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Worker POST /api/payments/submit: strictly validates paymentMethod and rejects disabled or zero-enabled configs', async () => {
  const { jwksPayload, saPrivateKeyPem, signIdToken } = await getHarness();
  const studentToken = await signIdToken({ uid: 'student_mp', email: 'mp@example.com' });
  let currentMethods = SAMPLE_METHODS;
  const commits = [];

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url.includes('robot/v1/metadata/jwk/securetoken@system.gserviceaccount.com')) {
      return Response.json(jwksPayload);
    }
    if (url === 'https://oauth2.googleapis.com/token') {
      return Response.json({ access_token: 'mock-sa-token', expires_in: 3600 });
    }
    if (url.includes('/documents/users/student_mp')) {
      return Response.json(
        toFsDoc('users', 'student_mp', {
          uid: 'student_mp',
          email: 'mp@example.com',
          displayName: 'Multi Pay Student',
          membershipStatus: 'none',
          lifetimeAccess: false,
          role: 'student',
        })
      );
    }
    if (url.includes('/documents/membershipPlans/plan_lifetime')) {
      return Response.json(
        toFsDoc('membershipPlans', 'plan_lifetime', {
          id: 'plan_lifetime',
          name: 'Lifetime Membership',
          priceAmount: 10000,
          currency: 'MMK',
          durationDays: 0,
          isPublished: true,
        })
      );
    }
    if (url.includes('/documents/siteSettings/global')) {
      return Response.json(
        toFsDoc('siteSettings', 'global', {
          id: 'global',
          paymentConfig: { methods: currentMethods },
        })
      );
    }
    if (url.includes('/documents:runQuery')) {
      return Response.json([]);
    }
    if (url.includes('/documents:commit')) {
      const body = JSON.parse(String(init.body || '{}'));
      commits.push(body);
      return Response.json({ writeResults: (body.writes || []).map(() => ({})) });
    }
    throw new Error(`Unexpected fetch URL: ${url}`);
  };

  try {
    // Missing paymentMethod -> 400
    const missingRes = await worker.fetch(
      new Request(`${API_ORIGIN}/api/payments/submit`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${studentToken}` },
        body: makeSubmitFd(undefined, 'idem_missing_001'),
      }),
      makeEnv(saPrivateKeyPem),
      makeExecCtx()
    );
    assert.equal(missingRes.status, 400);

    // Invalid alias/free-text -> 400
    const aliasRes = await worker.fetch(
      new Request(`${API_ORIGIN}/api/payments/submit`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${studentToken}` },
        body: makeSubmitFd('kpay', 'idem_alias_001'),
      }),
      makeEnv(saPrivateKeyPem),
      makeExecCtx()
    );
    assert.equal(aliasRes.status, 400);

    // Disabled method (wavepay is disabled in SAMPLE_METHODS) -> 400
    const disabledRes = await worker.fetch(
      new Request(`${API_ORIGIN}/api/payments/submit`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${studentToken}` },
        body: makeSubmitFd('wavepay', 'idem_disabled_001'),
      }),
      makeEnv(saPrivateKeyPem),
      makeExecCtx()
    );
    assert.equal(disabledRes.status, 400);

    // Zero methods enabled -> 400
    currentMethods = {
      kbzpay: { ...SAMPLE_METHODS.kbzpay, enabled: false },
      wavepay: { ...SAMPLE_METHODS.wavepay, enabled: false },
      ayapay: { ...SAMPLE_METHODS.ayapay, enabled: false },
    };
    const zeroRes = await worker.fetch(
      new Request(`${API_ORIGIN}/api/payments/submit`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${studentToken}` },
        body: makeSubmitFd('kbzpay', 'idem_zero_001'),
      }),
      makeEnv(saPrivateKeyPem),
      makeExecCtx()
    );
    assert.equal(zeroRes.status, 400);

    // Valid enabled method with mixed case & whitespace -> normalized 'kbzpay'
    currentMethods = SAMPLE_METHODS;
    const okRes = await worker.fetch(
      new Request(`${API_ORIGIN}/api/payments/submit`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${studentToken}` },
        body: makeSubmitFd(' KBZPay ', 'idem_ok_001'),
      }),
      makeEnv(saPrivateKeyPem),
      makeExecCtx()
    );
    const okData = await okRes.json();
    assert.equal(okRes.status, 201);
    assert.equal(okData.paymentMethod, 'kbzpay');
    const subWrite = commits[0].writes.find((w) =>
      String(w.update?.name || '').includes(`/membershipSubscriptions/${okData.subscriptionId}`)
    );
    assert.equal(subWrite.update.fields.paymentMethod.stringValue, 'kbzpay');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Multi-provider OCR fails safe to manual_review on unknown or mismatched detectedProvider', async () => {
  const originalFetch = globalThis.fetch;
  let mockOcrResponse = {};
  globalThis.fetch = async (input) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url.includes('generativelanguage.googleapis.com')) {
      return Response.json({
        candidates: [{ content: { parts: [{ text: JSON.stringify(mockOcrResponse) }] } }],
      });
    }
    throw new Error(`Unexpected fetch URL: ${url}`);
  };
  try {
    const baseEnv = {
      GEMINI_API_KEY: 'fake-key',
      GEMINI_OCR_AUTO_APPROVAL_ENABLED: 'true',
      CFO_EXPECTED_RECEIVER_NAME: 'English Paradise',
      CFO_EXPECTED_RECEIVER_PHONE: '09123456789',
    };

    // 1. Mismatched provider: selected kbzpay, receipt detected wavepay
    mockOcrResponse = {
      detectedProvider: 'wavepay',
      receiverName: 'English Paradise',
      receiverPhone: '09123456789',
      amount: 10000,
      currency: 'MMK',
      transactionId: 'TX-MISMATCH-1',
      transactionDate: new Date().toISOString(),
      confidence: 'high',
    };
    const mismatchRes = await verifyPaymentScreenshotWithGemini(baseEnv, {
      imageBytes: TINY_PNG_BYTES,
      mimeType: 'image/png',
      expectedAmount: 10000,
      expectedCurrency: 'MMK',
      selectedPaymentMethod: 'kbzpay',
    });
    assert.equal(mismatchRes.approved, false);
    assert.equal(mismatchRes.status, 'manual_review');
    assert.equal(mismatchRes.detectedProvider, 'wavepay');
    assert.equal(mismatchRes.matches.paymentProvider, false);

    // 2. Unknown provider fails safe
    mockOcrResponse = {
      detectedProvider: 'unknown',
      receiverName: 'English Paradise',
      receiverPhone: '09123456789',
      amount: 10000,
      currency: 'MMK',
      transactionId: 'TX-UNK-1',
      transactionDate: new Date().toISOString(),
      confidence: 'high',
    };
    const unknownRes = await verifyPaymentScreenshotWithGemini(baseEnv, {
      imageBytes: TINY_PNG_BYTES,
      mimeType: 'image/png',
      expectedAmount: 10000,
      expectedCurrency: 'MMK',
      selectedPaymentMethod: 'ayapay',
    });
    assert.equal(unknownRes.approved, false);
    assert.equal(unknownRes.status, 'manual_review');
    assert.equal(unknownRes.detectedProvider, 'unknown');
    assert.equal(unknownRes.matches.paymentProvider, false);

    // 3. Matching provider passes provider check
    mockOcrResponse = {
      detectedProvider: 'kbzpay',
      receiverName: 'English Paradise',
      receiverPhone: '09123456789',
      amount: 10000,
      currency: 'MMK',
      transactionId: 'TX-MATCH-1',
      transactionDate: new Date().toISOString(),
      confidence: 'high',
    };
    const matchRes = await verifyPaymentScreenshotWithGemini(baseEnv, {
      imageBytes: TINY_PNG_BYTES,
      mimeType: 'image/png',
      expectedAmount: 10000,
      expectedCurrency: 'MMK',
      selectedPaymentMethod: 'kbzpay',
    });
    assert.equal(matchRes.detectedProvider, 'kbzpay');
    assert.equal(matchRes.matches.paymentProvider, true);
    assert.equal(matchRes.approved, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Telegram caption formats normalized payment method IDs into readable labels and preserves legacy strings', () => {
  const base = {
    subscriptionId: 'sub_1',
    fullName: 'Test Student',
    email: 'test@example.com',
    planName: 'Lifetime Membership',
    amount: 10000,
    currency: 'MMK',
    durationLabel: 'Lifetime',
    paymentDate: '2026-12-29',
    submittedAtIso: '2026-12-29T00:00:00.000Z',
  };
  assert.match(buildPaymentTelegramCaption({ ...base, paymentMethod: 'kbzpay' }), /Payment Method:\s*KBZPay/);
  assert.match(buildPaymentTelegramCaption({ ...base, paymentMethod: 'wavepay' }), /Payment Method:\s*WavePay/);
  assert.match(buildPaymentTelegramCaption({ ...base, paymentMethod: 'ayapay' }), /Payment Method:\s*AYA Pay/);
  assert.match(
    buildPaymentTelegramCaption({ ...base, paymentMethod: 'KBZ Bank' }),
    /Payment Method:\s*KBZ Bank/
  );
});

test('Contract: server.ts, AppContext.tsx, PaymentSubmissionModal.tsx, AdminDashboardPage.tsx, and firestore.rules stay synced', () => {
  const server = readRepoFile('server.ts');
  const appCtx = readRepoFile('src/context/AppContext.tsx');
  const modal = readRepoFile('src/components/PaymentSubmissionModal.tsx');
  const admin = readRepoFile('src/pages/AdminDashboardPage.tsx');
  const rules = readRepoFile('firestore.rules');

  assert.equal(
    server.includes("upload.single('file')"),
    false,
    'server.ts must not reference undefined upload.single'
  );
  assert.ok(server.includes("paymentScreenshotUpload.single('file')"));
  assert.ok(appCtx.includes('methods: resolvePaymentMethodsMap(settings.paymentConfig)'));
  assert.ok(modal.includes('getEnabledPaymentMethods'));
  assert.ok(modal.includes('payment-method-selector'));
  assert.ok(modal.includes('payment-no-methods-notice'));
  assert.ok(admin.includes('SinglePaymentMethodCard'));
  assert.ok(admin.includes('getPaymentMethodLabel(s.paymentMethod)'));
  assert.ok(admin.includes('detectedProviderLabel'));
  assert.ok(rules.includes('isValidPaymentMethodsMap'));
  assert.ok(rules.includes('isValidPaymentMethodConfig'));
});
