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

// Minimal valid 1x1 PNG (passes magic bytes + extension + MIME checks)
const TINY_PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, // PNG signature
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, // IHDR length + type
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, // 1x1
  0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xde, // RGB + CRC
  0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41, 0x54, // IDAT
  0x08, 0xd7, 0x63, 0xf8, 0xcf, 0xc0, 0x00, 0x00, 0x03, 0x01, 0x01, 0x00,
  0x18, 0xdd, 0x8d, 0xb0,
  0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82, // IEND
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

async function createAuthAndServiceAccountHarness() {
  const kid = 'payment-test-kid-1';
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
  const jwksPayload = {
    keys: [{ ...pubJwk, kid, alg: 'RS256', use: 'sig' }],
  };
  const saPkcs8 = await crypto.subtle.exportKey('pkcs8', saRsa.privateKey);
  const saPrivateKeyPem = arrayBufferToPem(saPkcs8, 'PRIVATE KEY');

  async function signIdToken({
    uid = 'student_pay_1',
    email = 'verified.student@example.com',
    name,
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
      email_verified: emailVerified,
      iat: now - 10,
      exp: now + 3600,
      auth_time: now - 10,
      firebase: { sign_in_provider: signInProvider },
    };
    if (name !== undefined) claims.name = name;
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
}

let cachedHarnessPromise = null;
function getHarness() {
  if (!cachedHarnessPromise) {
    cachedHarnessPromise = createAuthAndServiceAccountHarness();
  }
  return cachedHarnessPromise;
}

function makeMockDurableObject() {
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
        if (url.pathname === '/ratelimit/hit') {
          return Response.json({ allowed: true });
        }
        if (url.pathname === '/lock/acquire') {
          return Response.json({ acquired: true });
        }
        if (url.pathname === '/lock/release') {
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
    CFO_STATE: makeMockDurableObject(),
    ...overrides,
  };
}

function toFirestoreDoc(collection, docId, obj) {
  const fields = {};
  for (const [k, v] of Object.entries(obj)) {
    if (typeof v === 'string') fields[k] = { stringValue: v };
    else if (typeof v === 'boolean') fields[k] = { booleanValue: v };
    else if (typeof v === 'number') {
      fields[k] = Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
    } else if (Array.isArray(v)) {
      fields[k] = {
        arrayValue: {
          values: v.map((item) =>
            typeof item === 'string' ? { stringValue: item } : { nullValue: null }
          ),
        },
      };
    } else if (v === null || v === undefined) {
      fields[k] = { nullValue: null };
    }
  }
  return {
    name: `projects/${TEST_PROJECT_ID}/databases/${TEST_DB_ID}/documents/${collection}/${docId}`,
    fields,
    updateTime: '2026-12-26T00:00:00.000Z',
  };
}

function toEnabledPaymentSiteSettingsDoc() {
  return {
    name: `projects/${TEST_PROJECT_ID}/databases/${TEST_DB_ID}/documents/siteSettings/global`,
    fields: {
      id: { stringValue: 'global' },
      paymentConfig: {
        mapValue: {
          fields: {
            methods: {
              mapValue: {
                fields: {
                  kbzpay: {
                    mapValue: {
                      fields: {
                        enabled: { booleanValue: true },
                        accountName: { stringValue: 'English Paradise' },
                        accountNumber: { stringValue: '09123456789' },
                        qrImageUrl: { stringValue: '' },
                        instructions: { stringValue: '' },
                      },
                    },
                  },
                  wavepay: {
                    mapValue: {
                      fields: {
                        enabled: { booleanValue: false },
                        accountName: { stringValue: '' },
                        accountNumber: { stringValue: '' },
                        qrImageUrl: { stringValue: '' },
                        instructions: { stringValue: '' },
                      },
                    },
                  },
                  ayapay: {
                    mapValue: {
                      fields: {
                        enabled: { booleanValue: false },
                        accountName: { stringValue: '' },
                        accountNumber: { stringValue: '' },
                        qrImageUrl: { stringValue: '' },
                        instructions: { stringValue: '' },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
    updateTime: '2026-12-26T00:00:00.000Z',
  };
}

function makeFormData({
  fullName = 'Spoofed Client Name',
  email = 'spoofed@evil.example',
  planId = 'plan_lifetime',
  paymentMethod = 'kbzpay',
  transactionId = '',
  idempotencyKey = 'idem_test_key_123456',
  includePaymentDate = false,
  paymentDate = '',
} = {}) {
  const fd = new FormData();
  if (fullName !== null) fd.append('fullName', fullName);
  if (email !== null) fd.append('email', email);
  if (planId !== null) fd.append('planId', planId);
  if (paymentMethod !== null) fd.append('paymentMethod', paymentMethod);
  if (transactionId) fd.append('transactionId', transactionId);
  if (idempotencyKey) fd.append('idempotencyKey', idempotencyKey);
  if (includePaymentDate) fd.append('paymentDate', paymentDate);
  fd.append(
    'screenshot',
    new File([TINY_PNG_BYTES], 'receipt.png', { type: 'image/png' })
  );
  return fd;
}

function makeExecCtx() {
  const pending = [];
  return {
    waitUntil(promise) {
      pending.push(Promise.resolve(promise));
    },
    async flush() {
      await Promise.allSettled(pending);
    },
  };
}

test('Contract: PaymentSubmissionModal removes Payment Date & manual Name/Email inputs', () => {
  const modal = readRepoFile('src/components/PaymentSubmissionModal.tsx');
  assert.ok(!modal.includes("useState('')\n") || !modal.includes('setPaymentDate'), 'No paymentDate state setter should remain');
  assert.ok(!/\bpaymentDate\b/.test(modal), 'PaymentSubmissionModal.tsx must not reference paymentDate');
  assert.ok(modal.includes('accountName'), 'Must display automatic accountName');
  assert.ok(modal.includes('accountEmail'), 'Must display automatic accountEmail');
  assert.ok(modal.includes('idempotencyKeyRef'), 'Must preserve idempotency key ref');
  assert.ok(!/autoComplete=["'](?:name|email)["']/i.test(modal), 'Must not include manual name/email inputs');
});

test('Contract: AppContext sends authenticated fullName & email and keeps paymentDate optional', () => {
  const ctx = readRepoFile('src/context/AppContext.tsx');
  assert.ok(ctx.includes('paymentDate?: string'), 'submitLifetimePayment must accept optional paymentDate');
  assert.ok(ctx.includes("fd.append('fullName', authenticatedFullName)"), 'FormData must include fullName');
  assert.ok(ctx.includes("fd.append('email', authenticatedEmail)"), 'FormData must include email');
  assert.ok(ctx.includes('fullName: authenticatedFullName'), 'JSON fallback payload must include fullName');
  assert.ok(ctx.includes('email: authenticatedEmail'), 'JSON fallback payload must include email');
  assert.ok(
    ctx.includes("if (cleanPaymentDate) {\n            fd.append('paymentDate', cleanPaymentDate);") ||
      ctx.includes("fd.append('paymentDate', cleanPaymentDate)"),
    'paymentDate should only be sent when explicitly provided'
  );
});

test('Contract: Express server.ts fixes missing-field error, derives identity server-side, and blocks duplicate OCR approvals', () => {
  const server = readRepoFile('server.ts');
  assert.ok(
    !server.includes('Full name, email, and payment date are required.'),
    'Legacy missing fullName/email/paymentDate error must be removed from server.ts'
  );
  assert.ok(server.includes('authoritativeEmail'), 'server.ts must derive authoritativeEmail');
  assert.ok(server.includes('authoritativeName'), 'server.ts must derive authoritativeName');
  assert.ok(
    server.includes('resolveBusinessPaymentDate(rawPaymentDate, new Date())'),
    'server.ts must generate paymentDate internally in Asia/Yangon timezone when omitted'
  );
  assert.ok(server.includes('paymentIdempotencyCache'), 'server.ts must support idempotent replay in memory');
  assert.ok(
    /fsQueryDocsByField<MembershipSubscription>\(\s*'membershipSubscriptions',\s*'transactionId'/.test(
      server
    ),
    'server.ts must check global duplicate transaction IDs before OCR auto-approval'
  );
  assert.ok(
    server.includes('isTransactionAlreadyProcessed(effectiveTxId, subId)'),
    'server.ts must guard OCR auto-approval with isTransactionAlreadyProcessed'
  );
  assert.ok(
    server.includes("status: 'manual_review'"),
    'Duplicate or ambiguous OCR results must stay in manual_review'
  );
});

test('Worker POST /api/payments/submit: rejects unauthenticated requests with 401', async () => {
  const { saPrivateKeyPem } = await getHarness();
  const env = makeEnv(saPrivateKeyPem);
  const res = await worker.fetch(
    new Request(`${API_ORIGIN}/api/payments/submit`, {
      method: 'POST',
      body: makeFormData(),
    }),
    env,
    makeExecCtx()
  );
  assert.equal(res.status, 401);
});

test('Worker POST /api/payments/submit: succeeds without paymentDate, ignores spoofed identity, replays idempotently', async () => {
  const { jwksPayload, saPrivateKeyPem, signIdToken } = await getHarness();
  // No `name` claim in token -> Worker must prefer Firestore profile `displayName` over email prefix!
  const idToken = await signIdToken({
    uid: 'student_pay_1',
    email: 'verified.student@example.com',
  });
  const env = makeEnv(saPrivateKeyPem);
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
    if (url.includes('/documents/users/student_pay_1')) {
      return Response.json(
        toFirestoreDoc('users', 'student_pay_1', {
          uid: 'student_pay_1',
          email: 'verified.student@example.com',
          displayName: 'Aung Kyaw Real',
          membershipStatus: 'none',
          lifetimeAccess: false,
          role: 'student',
        })
      );
    }
    if (url.includes('/documents/membershipPlans/plan_lifetime')) {
      return Response.json(
        toFirestoreDoc('membershipPlans', 'plan_lifetime', {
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
      return Response.json(toEnabledPaymentSiteSettingsDoc());
    }
    if (url.includes('/documents:runQuery')) {
      return Response.json([]);
    }
    if (url.includes('/documents:commit')) {
      const body = JSON.parse(String(init.body || '{}'));
      commits.push(body);
      return Response.json({ writeResults: (body.writes || []).map(() => ({})) });
    }
    throw new Error(`Unexpected fetch URL in test: ${url}`);
  };

  try {
    const ctx = makeExecCtx();
    const res = await worker.fetch(
      new Request(`${API_ORIGIN}/api/payments/submit`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${idToken}` },
        body: makeFormData({
          fullName: 'Hacker Spoof',
          email: 'hacker@evil.example',
          includePaymentDate: false,
          idempotencyKey: 'idem_submit_success_001',
        }),
      }),
      env,
      ctx
    );
    const data = await res.json();
    assert.equal(res.status, 201, `Expected 201, got ${res.status}: ${JSON.stringify(data)}`);
    assert.equal(data.customerName, 'Aung Kyaw Real');
    assert.equal(data.customerEmail, 'verified.student@example.com');
    assert.match(data.paymentDate, /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(data.membershipStatus, 'pending');
    assert.equal(data.telegramNotificationStatus, 'pending');
    assert.ok(typeof data.subscriptionId === 'string' && data.subscriptionId.startsWith('sub_'));

    // Verify Firestore write stored authoritative server identity & generated paymentDate
    assert.ok(commits.length >= 1, 'Expected Firestore commit');
    const subWrite = commits[0].writes.find((w) =>
      String(w.update?.name || '').includes(`/membershipSubscriptions/${data.subscriptionId}`)
    );
    assert.ok(subWrite, 'Expected membershipSubscriptions write');
    assert.equal(subWrite.update.fields.fullName.stringValue, 'Aung Kyaw Real');
    assert.equal(subWrite.update.fields.userName.stringValue, 'Aung Kyaw Real');
    assert.equal(subWrite.update.fields.userEmail.stringValue, 'verified.student@example.com');
    assert.equal(subWrite.update.fields.paymentDate.stringValue, data.paymentDate);

    // Idempotent replay with the same key returns 200 and same subscriptionId
    const replayRes = await worker.fetch(
      new Request(`${API_ORIGIN}/api/payments/submit`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${idToken}` },
        body: makeFormData({ idempotencyKey: 'idem_submit_success_001' }),
      }),
      env,
      ctx
    );
    const replayData = await replayRes.json();
    assert.equal(replayRes.status, 200);
    assert.equal(replayData.idempotentReplay, true);
    assert.equal(replayData.subscriptionId, data.subscriptionId);

    await ctx.flush();
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Worker POST /api/payments/submit: rejects duplicate submitted transactionId with 409', async () => {
  const { jwksPayload, saPrivateKeyPem, signIdToken } = await getHarness();
  const idToken = await signIdToken({
    uid: 'student_dup_1',
    email: 'dup.student@example.com',
    name: 'Mya Mya',
  });
  const env = makeEnv(saPrivateKeyPem);

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url.includes('robot/v1/metadata/jwk/securetoken@system.gserviceaccount.com')) {
      return Response.json(jwksPayload);
    }
    if (url === 'https://oauth2.googleapis.com/token') {
      return Response.json({ access_token: 'mock-sa-token', expires_in: 3600 });
    }
    if (url.includes('/documents/users/student_dup_1')) {
      return Response.json(
        toFirestoreDoc('users', 'student_dup_1', {
          uid: 'student_dup_1',
          email: 'dup.student@example.com',
          displayName: 'Mya Mya',
          membershipStatus: 'expired',
          lifetimeAccess: false,
          role: 'student',
        })
      );
    }
    if (url.includes('/documents/membershipPlans/plan_lifetime')) {
      return Response.json(
        toFirestoreDoc('membershipPlans', 'plan_lifetime', {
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
      return Response.json(toEnabledPaymentSiteSettingsDoc());
    }
    if (url.includes('/documents:runQuery')) {
      return Response.json([
        {
          document: toFirestoreDoc('membershipSubscriptions', 'sub_existing_001', {
            id: 'sub_existing_001',
            userId: 'student_dup_1',
            status: 'approved',
            transactionId: 'KPAY-DUP-99999',
          }),
        },
      ]);
    }
    throw new Error(`Unexpected fetch URL in duplicate test: ${url}`);
  };

  try {
    const res = await worker.fetch(
      new Request(`${API_ORIGIN}/api/payments/submit`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${idToken}` },
        body: makeFormData({
          transactionId: 'KPAY-DUP-99999',
          idempotencyKey: 'idem_dup_tx_001',
        }),
      }),
      env,
      makeExecCtx()
    );
    const data = await res.json();
    assert.equal(res.status, 409);
    assert.match(String(data.error || ''), /already been submitted/i);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Worker POST /api/payments/submit: duplicate OCR transactionId stays pending/manual_review (never auto-approved)', async () => {
  const { jwksPayload, saPrivateKeyPem, signIdToken } = await getHarness();
  const idToken = await signIdToken({
    uid: 'student_ocr_dup',
    email: 'ocr.dup@example.com',
    name: 'Htet Htet',
  });
  const env = makeEnv(saPrivateKeyPem, {
    GEMINI_API_KEY: 'test-gemini-key',
    GEMINI_OCR_AUTO_APPROVAL_ENABLED: 'true',
    CFO_EXPECTED_RECEIVER_NAME: 'English Paradise',
    CFO_EXPECTED_RECEIVER_PHONE: '09123456789',
  });
  const commits = [];
  let latestSubDoc = null;

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url.includes('robot/v1/metadata/jwk/securetoken@system.gserviceaccount.com')) {
      return Response.json(jwksPayload);
    }
    if (url === 'https://oauth2.googleapis.com/token') {
      return Response.json({ access_token: 'mock-sa-token', expires_in: 3600 });
    }
    if (url.includes('generativelanguage.googleapis.com')) {
      return Response.json({
        candidates: [
          {
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    detectedProvider: 'kbzpay',
                    receiverName: 'English Paradise',
                    receiverPhone: '09123456789',
                    amount: 10000,
                    currency: 'MMK',
                    transactionId: 'TX-GLOBAL-DUP-777',
                    transactionDate: new Date().toISOString(),
                    confidence: 'high',
                  }),
                },
              ],
            },
          },
        ],
      });
    }
    if (url.includes('/documents/users/student_ocr_dup')) {
      return Response.json(
        toFirestoreDoc('users', 'student_ocr_dup', {
          uid: 'student_ocr_dup',
          email: 'ocr.dup@example.com',
          displayName: 'Htet Htet',
          membershipStatus: 'none',
          lifetimeAccess: false,
          role: 'student',
        })
      );
    }
    if (url.includes('/documents/membershipPlans/plan_lifetime')) {
      return Response.json(
        toFirestoreDoc('membershipPlans', 'plan_lifetime', {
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
      return Response.json(toEnabledPaymentSiteSettingsDoc());
    }
    if (url.includes('/documents/membershipSubscriptions/') && (!init.method || init.method === 'GET')) {
      if (latestSubDoc) return Response.json(latestSubDoc);
      return new Response('Not found', { status: 404 });
    }
    if (url.includes('/documents:runQuery')) {
      const body = JSON.parse(String(init.body || '{}'));
      const fieldPath = body?.structuredQuery?.where?.fieldFilter?.field?.fieldPath;
      if (fieldPath === 'transactionId') {
        // Simulate another user's already-approved subscription using the exact same receipt TX ID
        return Response.json([
          {
            document: toFirestoreDoc('membershipSubscriptions', 'sub_other_user_approved', {
              id: 'sub_other_user_approved',
              userId: 'other_user_99',
              status: 'approved',
              transactionId: 'TX-GLOBAL-DUP-777',
            }),
          },
        ]);
      }
      return Response.json([]);
    }
    if (url.includes('/documents:commit')) {
      const body = JSON.parse(String(init.body || '{}'));
      commits.push(body);
      for (const w of body.writes || []) {
        if (String(w.update?.name || '').includes('/membershipSubscriptions/sub_')) {
          latestSubDoc = { name: w.update.name, fields: w.update.fields, updateTime: '2026-12-26T00:01:00.000Z' };
        }
      }
      return Response.json({ writeResults: (body.writes || []).map(() => ({})) });
    }
    throw new Error(`Unexpected fetch URL in OCR duplicate test: ${url}`);
  };

  try {
    const ctx = makeExecCtx();
    const res = await worker.fetch(
      new Request(`${API_ORIGIN}/api/payments/submit`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${idToken}` },
        body: makeFormData({
          transactionId: '',
          idempotencyKey: 'idem_ocr_dup_001',
        }),
      }),
      env,
      ctx
    );
    const data = await res.json();
    assert.equal(res.status, 201);
    assert.equal(data.membershipStatus, 'pending');

    // Wait for background OCR + duplicate check to finish
    await ctx.flush();

    const approvedCommit = commits.find((c) =>
      (c.writes || []).some(
        (w) =>
          String(w.update?.name || '').includes(`/membershipSubscriptions/${data.subscriptionId}`) &&
          w.update?.fields?.status?.stringValue === 'approved'
      )
    );
    assert.equal(approvedCommit, undefined, 'Duplicate OCR transactionId must NEVER be auto-approved');

    const manualReviewCommit = commits.find((c) =>
      (c.writes || []).some(
        (w) =>
          String(w.update?.name || '').includes(`/membershipSubscriptions/${data.subscriptionId}`) &&
          w.update?.fields?.paymentOcrStatus?.stringValue === 'manual_review'
      )
    );
    assert.ok(manualReviewCommit, 'Duplicate OCR transactionId must be flagged as manual_review');
    const mrWrite = manualReviewCommit.writes.find((w) =>
      String(w.update?.name || '').includes(`/membershipSubscriptions/${data.subscriptionId}`)
    );
    const mrReason =
      mrWrite?.update?.fields?.paymentOcrResult?.mapValue?.fields?.reason?.stringValue || '';
    assert.match(mrReason, /duplicate transaction id/i);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Worker POST /api/admin/memberships/:subId/decision (Reject): commits via service-account with currentUpdateTime even when caller token returns 403', async () => {
  const { jwksPayload, saPrivateKeyPem, signIdToken } = await getHarness();
  const adminToken = await signIdToken({
    uid: 'admin_uid_1',
    email: TEST_ADMIN_EMAIL,
    name: 'Admin User',
    emailVerified: true,
    signInProvider: 'google.com',
  });
  const env = makeEnv(saPrivateKeyPem);
  const commitCalls = [];

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    const headers = new Headers(init.headers || {});
    const authHeader = headers.get('Authorization') || '';
    if (url.includes('robot/v1/metadata/jwk/securetoken@system.gserviceaccount.com')) {
      return Response.json(jwksPayload);
    }
    if (url === 'https://oauth2.googleapis.com/token') {
      return Response.json({ access_token: 'mock-sa-token', expires_in: 3600 });
    }
    if (url.includes('/documents/users/admin_uid_1')) {
      return Response.json(
        toFirestoreDoc('users', 'admin_uid_1', {
          uid: 'admin_uid_1',
          email: TEST_ADMIN_EMAIL,
          displayName: 'Admin User',
          role: 'admin',
          membershipStatus: 'approved',
        })
      );
    }
    if (url.includes('/documents/membershipSubscriptions/sub_reject_001')) {
      return Response.json({
        ...toFirestoreDoc('membershipSubscriptions', 'sub_reject_001', {
          id: 'sub_reject_001',
          userId: 'student_reject_1',
          userEmail: 'student.reject@example.com',
          fullName: 'Reject Student',
          planId: 'plan_lifetime',
          planName: 'Lifetime Membership',
          billingType: 'one_time',
          amount: 10000,
          currency: 'MMK',
          paymentVerified: false,
          status: 'pending_verification',
          idempotencyKey: 'idem_modern_worker_sub_001',
          archived: false,
        }),
        updateTime: '2026-12-27T01:23:45.678Z',
      });
    }
    if (url.includes('/documents/users/student_reject_1')) {
      return Response.json(
        toFirestoreDoc('users', 'student_reject_1', {
          uid: 'student_reject_1',
          email: 'student.reject@example.com',
          displayName: 'Reject Student',
          role: 'student',
          membershipTier: 'free',
          membershipStatus: 'pending',
          lifetimeAccess: false,
          pendingSubscriptionId: 'sub_reject_001',
        })
      );
    }
    if (url.includes('/documents:commit')) {
      commitCalls.push({ authHeader, body: JSON.parse(String(init.body || '{}')) });
      if (authHeader !== 'Bearer mock-sa-token') {
        return new Response(
          JSON.stringify({ error: { message: 'Missing or insufficient permissions.' } }),
          { status: 403, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return Response.json({ writeResults: [{}, {}] });
    }
    throw new Error(`Unexpected fetch URL in Reject test: ${url}`);
  };

  try {
    const res = await worker.fetch(
      new Request(`${API_ORIGIN}/api/admin/memberships/sub_reject_001/decision`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${adminToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          approve: false,
          rejectionReason: 'Receipt amount does not match plan.',
        }),
      }),
      env,
      makeExecCtx()
    );
    const data = await res.json();
    assert.equal(res.status, 200, `Expected 200, got ${res.status}: ${JSON.stringify(data)}`);
    assert.equal(data.ok, true);
    assert.equal(data.membershipStatus, 'rejected');
    assert.equal(data.authMode, 'service-account');
    assert.equal(commitCalls.length, 1);
    assert.equal(commitCalls[0].authHeader, 'Bearer mock-sa-token');

    const subWrite = commitCalls[0].body.writes.find((w) =>
      String(w.update?.name || '').includes('/membershipSubscriptions/sub_reject_001')
    );
    assert.ok(subWrite, 'Expected membershipSubscriptions write');
    assert.equal(subWrite.update.fields.status.stringValue, 'rejected');
    assert.equal(
      subWrite.update.fields.rejectionReason.stringValue,
      'Receipt amount does not match plan.'
    );
    assert.equal(subWrite.currentDocument?.updateTime, '2026-12-27T01:23:45.678Z');

    const userWrite = commitCalls[0].body.writes.find((w) =>
      String(w.update?.name || '').includes('/users/student_reject_1')
    );
    assert.ok(userWrite, 'Expected users write');
    assert.equal(userWrite.update.fields.membershipStatus.stringValue, 'rejected');
    assert.equal(userWrite.update.fields.pendingSubscriptionId.stringValue, '');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Worker POST /api/admin/memberships/:subId/decision (Reject): propagates 409 conflict and supports caller-token fallback', async () => {
  const { jwksPayload, saPrivateKeyPem, signIdToken } = await getHarness();
  const adminToken = await signIdToken({
    uid: 'admin_uid_2',
    email: TEST_ADMIN_EMAIL,
    name: 'Admin User',
    emailVerified: true,
    signInProvider: 'google.com',
  });

  const makeMockFetch = (commitHandler) => async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    const headers = new Headers(init.headers || {});
    const authHeader = headers.get('Authorization') || '';
    if (url.includes('robot/v1/metadata/jwk/securetoken@system.gserviceaccount.com')) {
      return Response.json(jwksPayload);
    }
    if (url === 'https://oauth2.googleapis.com/token') {
      return Response.json({ access_token: 'mock-sa-token', expires_in: 3600 });
    }
    if (url.includes('/documents/users/admin_uid_2')) {
      return Response.json(
        toFirestoreDoc('users', 'admin_uid_2', {
          uid: 'admin_uid_2',
          email: TEST_ADMIN_EMAIL,
          role: 'admin',
        })
      );
    }
    if (url.includes('/documents/membershipSubscriptions/sub_reject_002')) {
      return Response.json({
        ...toFirestoreDoc('membershipSubscriptions', 'sub_reject_002', {
          id: 'sub_reject_002',
          userId: 'student_reject_2',
          userEmail: 'student2@example.com',
          planId: 'plan_lifetime',
          planName: 'Lifetime Membership',
          billingType: 'one_time',
          amount: 10000,
          currency: 'MMK',
          paymentVerified: false,
          status: 'pending_verification',
          idempotencyKey: 'idem_modern_worker_sub_002',
        }),
        updateTime: '2026-12-27T02:00:00.000Z',
      });
    }
    if (url.includes('/documents/users/student_reject_2')) {
      return Response.json(
        toFirestoreDoc('users', 'student_reject_2', {
          uid: 'student_reject_2',
          email: 'student2@example.com',
          role: 'student',
          membershipTier: 'free',
          membershipStatus: 'pending',
          lifetimeAccess: false,
        })
      );
    }
    if (url.includes('/documents:commit')) {
      return commitHandler(authHeader);
    }
    throw new Error(`Unexpected fetch URL in Reject conflict/fallback test: ${url}`);
  };

  const originalFetch = globalThis.fetch;
  try {
    // 1. 409 precondition conflict must NOT fall back to caller token
    let conflictAttempts = 0;
    globalThis.fetch = makeMockFetch(() => {
      conflictAttempts += 1;
      return new Response(
        JSON.stringify({
          error: { status: 'FAILED_PRECONDITION', message: 'Document updateTime mismatch' },
        }),
        { status: 400, headers: { 'Content-Type': 'application/json' } }
      );
    });
    const conflictRes = await worker.fetch(
      new Request(`${API_ORIGIN}/api/admin/memberships/sub_reject_002/decision`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${adminToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ approve: false, rejectionReason: 'Duplicate' }),
      }),
      makeEnv(saPrivateKeyPem),
      makeExecCtx()
    );
    assert.equal(conflictRes.status, 409);
    assert.equal(conflictAttempts, 1, '409 conflict must not retry with caller token');

    // 2. When service account is absent, Reject falls back cleanly to caller token
    let fallbackAuth = '';
    globalThis.fetch = makeMockFetch((authHeader) => {
      fallbackAuth = authHeader;
      return Response.json({ writeResults: [{}, {}] });
    });
    const fallbackRes = await worker.fetch(
      new Request(`${API_ORIGIN}/api/admin/memberships/sub_reject_002/decision`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${adminToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ approve: false, rejectionReason: 'Invalid slip' }),
      }),
      makeEnv(saPrivateKeyPem, { FIREBASE_SERVICE_ACCOUNT_JSON: '' }),
      makeExecCtx()
    );
    const fallbackData = await fallbackRes.json();
    assert.equal(fallbackRes.status, 200);
    assert.equal(fallbackData.authMode, 'caller-token');
    assert.equal(fallbackAuth, `Bearer ${adminToken}`);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Contract: firestore.rules, diagnostics, and ModulePage keep Reject fields synced and writing submissions safe', () => {
  const rules = readRepoFile('firestore.rules');
  const diagnostics = readRepoFile('server/decisionRuleDiagnostics.ts');
  const modulePage = readRepoFile('src/pages/ModulePage.tsx');
  const appContext = readRepoFile('src/context/AppContext.tsx');

  const expectedSubFields = [
    'idempotencyKey',
    'archived',
    'archivedAt',
    'archivedBy',
    'archivedByUid',
    'restoredAt',
    'restoredBy',
    'restoredByUid',
    'revocationStatus',
    'revokedAt',
    'revokedBy',
    'revokedByUid',
    'revocationReason',
    'previousStatus',
  ];
  for (const field of expectedSubFields) {
    assert.ok(rules.includes(`'${field}'`), `firestore.rules must allow '${field}'`);
    assert.ok(diagnostics.includes(`'${field}'`), `decisionRuleDiagnostics.ts must allow '${field}'`);
  }

  // Admin-only update guard remains intact on membershipSubscriptions
  assert.match(
    rules,
    /match \/membershipSubscriptions\/\{subId\}[\s\S]*?allow update:[\s\S]*?isAdmin\(\)/
  );

  // Writing submissions: signed-in owner without grading fields; logs teacher-only read
  assert.match(
    rules,
    /match \/writingSubmissions\/\{submissionId\}[\s\S]*?allow create:[\s\S]*?isSignedIn\(\)[\s\S]*?!\('teacherFeedback' in incoming\(\)\)[\s\S]*?!\('overallScore' in incoming\(\)\)[\s\S]*?!\('rubricScores' in incoming\(\)\)[\s\S]*?!\('reviewedBy' in incoming\(\)\)/
  );
  assert.match(
    rules,
    /match \/writingTelegramLogs\/\{logId\}[\s\S]*?allow get: if isValidId\(logId\) && isTeacher\(\);[\s\S]*?allow list: if isTeacher\(\);[\s\S]*?allow create, update, delete: if false;/
  );

  // ModulePage isolates non-fatal recordProgress permission errors after saving writing submission
  assert.match(
    modulePage,
    /await submitWritingAssignment\([\s\S]*?\);\s*try \{\s*await recordProgress\(/
  );
  assert.ok(
    appContext.includes('const safeContent = payload.content.trim().slice(0, 20000);'),
    'AppContext must trim and clamp writing submission content'
  );
});

