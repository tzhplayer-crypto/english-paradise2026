import assert from 'node:assert/strict';
import test from 'node:test';
import worker from '../worker/index.ts';
import {
  ALLOWED_PUSH_CATEGORIES,
  registerPushRoutes,
  sanitizePushDestinationUrl,
} from '../worker/pushRoutes.ts';
import {
  base64UrlDecode,
  base64UrlEncode,
  buildVapidAuthHeader,
  encryptWebPushPayload,
  getVapidConfigStatus,
  isValidVapidSubject,
  sendWebPushNotification,
  validatePushEndpoint,
  verifyVapidKeyPairMatches,
} from '../worker/webPush.ts';
import { Hono } from 'hono';

const TEST_PROJECT_ID = 'gen-lang-client-0307998828';
const TEST_ADMIN_EMAIL = 'tzhplayer6@gmail.com';

async function generateVapidKeyPair() {
  const kp = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify']
  );
  const rawPub = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey));
  const jwk = await crypto.subtle.exportKey('jwk', kp.privateKey);
  return {
    publicKeyB64: base64UrlEncode(rawPub),
    privateKeyB64: jwk.d,
    publicKey: kp.publicKey,
  };
}

async function generateSubscriberKeys() {
  const kp = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits']
  );
  const rawPub = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey));
  const authBytes = crypto.getRandomValues(new Uint8Array(16));
  return {
    p256dh: base64UrlEncode(rawPub),
    auth: base64UrlEncode(authBytes),
  };
}

async function generateMockFirebaseAuthHarness() {
  const kid = 'test-firebase-kid-1';
  const rsa = await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify']
  );
  const pubJwk = await crypto.subtle.exportKey('jwk', rsa.publicKey);
  const jwksPayload = {
    keys: [
      {
        ...pubJwk,
        kid,
        alg: 'RS256',
        use: 'sig',
      },
    ],
  };

  async function signIdToken({
    uid = 'user_123',
    email = 'student@example.com',
    emailVerified = true,
    signInProvider = 'google.com',
  } = {}) {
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
          email_verified: emailVerified,
          iat: now - 10,
          exp: now + 3600,
          auth_time: now - 10,
          firebase: {
            sign_in_provider: signInProvider,
          },
        })
      )
    );
    const sig = new Uint8Array(
      await crypto.subtle.sign(
        'RSASSA-PKCS1-v1_5',
        rsa.privateKey,
        enc.encode(`${header}.${payload}`)
      )
    );
    return `${header}.${payload}.${base64UrlEncode(sig)}`;
  }

  return { jwksPayload, signIdToken };
}

let cachedAuthHarnessPromise = null;
function getMockFirebaseAuthHarness() {
  if (!cachedAuthHarnessPromise) {
    cachedAuthHarnessPromise = generateMockFirebaseAuthHarness();
  }
  return cachedAuthHarnessPromise;
}

function makeMockDurableObject() {
  const kv = new Map();
  return {
    idFromName: (name) => name,
    get: () => ({
      fetch: async (req) => {
        const url = new URL(typeof req === 'string' ? req : req.url);
        const body = req instanceof Request && req.method === 'POST' ? await req.json().catch(() => ({})) : {};
        if (url.pathname === '/ratelimit/hit') {
          return new Response(JSON.stringify({ allowed: true }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.pathname === '/device/check') {
          return new Response(JSON.stringify({ ok: true, allowed: true, hasAnySession: false, status: 'unenrolled' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.pathname === '/lock/acquire') {
          return new Response(JSON.stringify({ acquired: true }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.pathname === '/lock/release') {
          return new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.pathname === '/kv/get') {
          const val = kv.has(body.key) ? kv.get(body.key) : null;
          return new Response(JSON.stringify({ value: val }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.pathname === '/kv/set') {
          kv.set(body.key, body.value);
          return new Response(JSON.stringify({ ok: true }), {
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
  };
}

function makeEnv(overrides = {}) {
  return {
    FIREBASE_PROJECT_ID: TEST_PROJECT_ID,
    FIREBASE_FIRESTORE_DATABASE_ID: 'ai-studio-47e56bec-009f-4b38-90d4-91910b935708',
    ADMIN_EMAIL: TEST_ADMIN_EMAIL,
    ALLOWED_ORIGINS: 'https://english-paradise.tzhplayer6.workers.dev',
    APP_URL: 'https://english-paradise.tzhplayer6.workers.dev',
    CFO_STATE: makeMockDurableObject(),
    ...overrides,
  };
}

function makeReq(path, init = {}) {
  return new Request(`https://english-paradise-api.tzhplayer6.workers.dev${path}`, init);
}

test('Route registration: all Push API routes are registered on worker/index.ts (no 404)', async () => {
  const routes = [
    ['GET', '/api/push/config'],
    ['POST', '/api/push/subscribe'],
    ['POST', '/api/push/unsubscribe'],
    ['GET', '/api/push/preferences'],
    ['PUT', '/api/push/preferences'],
    ['GET', '/api/admin/push/status'],
    ['GET', '/api/admin/push/campaigns'],
    ['POST', '/api/admin/push/campaigns'],
    ['PUT', '/api/admin/push/campaigns/pc_test123'],
    ['POST', '/api/admin/push/campaigns/pc_test123/send'],
    ['POST', '/api/admin/push/campaigns/pc_test123/cancel'],
    ['DELETE', '/api/admin/push/campaigns/pc_test123'],
    ['POST', '/api/admin/push/test-self'],
  ];

  const env = makeEnv();
  for (const [method, path] of routes) {
    const res = await worker.fetch(makeReq(path, { method }), env, { waitUntil() {} });
    assert.notEqual(
      res.status,
      404,
      `Expected ${method} ${path} to be registered (got 404)`
    );
  }
});

test('GET /api/push/config & /api/health: VAPID validation and never expose private key', async () => {
  const kp = await generateVapidKeyPair();

  // 1. Missing secrets
  const missingRes = await worker.fetch(makeReq('/api/push/config'), makeEnv(), { waitUntil() {} });
  assert.equal(missingRes.status, 200);
  const missingJson = await missingRes.json();
  assert.equal(missingJson.configured, false);
  assert.equal(missingJson.vapidPublicKey, '');
  assert.deepEqual(missingJson.missingSecrets, [
    'VAPID_PUBLIC_KEY',
    'VAPID_PRIVATE_KEY',
    'VAPID_SUBJECT',
  ]);

  // 2. Invalid VAPID_SUBJECT (missing mailto: or https://)
  const badSubEnv = makeEnv({
    VAPID_PUBLIC_KEY: kp.publicKeyB64,
    VAPID_PRIVATE_KEY: kp.privateKeyB64,
    VAPID_SUBJECT: 'tzhplayer6@gmail.com',
  });
  const badSubRes = await worker.fetch(makeReq('/api/push/config'), badSubEnv, { waitUntil() {} });
  assert.equal(badSubRes.status, 200);
  const badSubText = await badSubRes.text();
  assert.ok(!badSubText.includes(kp.privateKeyB64), 'Response MUST NEVER expose VAPID_PRIVATE_KEY');
  const badSubJson = JSON.parse(badSubText);
  assert.equal(badSubJson.configured, false);
  assert.equal(badSubJson.vapidPublicKey, '');
  assert.equal(badSubJson.vapidSubjectConfigured, false);
  assert.deepEqual(badSubJson.missingSecrets, []);
  assert.ok(badSubJson.invalidConfig.length >= 1);
  assert.match(badSubJson.reason, /VAPID_SUBJECT/);

  // 3. Valid config returns public key only
  const goodEnv = makeEnv({
    VAPID_PUBLIC_KEY: kp.publicKeyB64,
    VAPID_PRIVATE_KEY: kp.privateKeyB64,
    VAPID_SUBJECT: 'mailto:tzhplayer6@gmail.com',
  });
  const goodRes = await worker.fetch(makeReq('/api/push/config'), goodEnv, { waitUntil() {} });
  assert.equal(goodRes.status, 200);
  const goodText = await goodRes.text();
  assert.ok(!goodText.includes(kp.privateKeyB64), 'Response MUST NEVER expose VAPID_PRIVATE_KEY');
  const goodJson = JSON.parse(goodText);
  assert.equal(goodJson.configured, true);
  assert.equal(goodJson.vapidPublicKey, kp.publicKeyB64);
  assert.equal(goodJson.vapidPrivateKeyConfigured, true);
  assert.equal(goodJson.vapidSubjectConfigured, true);

  // 4. Health endpoint includes webPush status flags without secrets
  const healthRes = await worker.fetch(makeReq('/api/health'), goodEnv, { waitUntil() {} });
  assert.equal(healthRes.status, 200);
  const healthText = await healthRes.text();
  assert.ok(!healthText.includes(kp.privateKeyB64), 'Health MUST NEVER expose VAPID_PRIVATE_KEY');
  const healthJson = JSON.parse(healthText);
  assert.equal(healthJson.webPush?.configured, true);
  assert.equal(healthJson.webPush?.vapidSubjectConfigured, true);
});

test('Authentication & admin authorization: 401 unauthenticated, 403 non-admin or non-Google', async () => {
  const kp = await generateVapidKeyPair();
  const harness = await getMockFirebaseAuthHarness();
  const origFetch = globalThis.fetch;

  globalThis.fetch = async (input) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url.includes('robot/v1/metadata/jwk/securetoken@system.gserviceaccount.com')) {
      return new Response(JSON.stringify(harness.jwksPayload), {
        status: 200,
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=3600' },
      });
    }
    throw new Error(`Unexpected fetch in auth test: ${url}`);
  };

  try {
    const env = makeEnv({
      VAPID_PUBLIC_KEY: kp.publicKeyB64,
      VAPID_PRIVATE_KEY: kp.privateKeyB64,
      VAPID_SUBJECT: 'mailto:tzhplayer6@gmail.com',
    });

    // Unauthenticated -> 401
    for (const [method, path] of [
      ['POST', '/api/push/subscribe'],
      ['POST', '/api/push/unsubscribe'],
      ['GET', '/api/push/preferences'],
      ['PUT', '/api/push/preferences'],
      ['GET', '/api/admin/push/status'],
      ['GET', '/api/admin/push/campaigns'],
      ['POST', '/api/admin/push/campaigns'],
      ['POST', '/api/admin/push/test-self'],
    ]) {
      const res = await worker.fetch(makeReq(path, { method }), env, { waitUntil() {} });
      assert.equal(res.status, 401, `Expected 401 for unauthenticated ${method} ${path}`);
    }

    // Verified non-admin user -> 403 on admin routes
    const studentToken = await harness.signIdToken({
      uid: 'student_01',
      email: 'student@example.com',
      emailVerified: true,
      signInProvider: 'google.com',
    });
    for (const [method, path] of [
      ['GET', '/api/admin/push/status'],
      ['GET', '/api/admin/push/campaigns'],
      ['POST', '/api/admin/push/campaigns'],
      ['POST', '/api/admin/push/campaigns/pc_1/send'],
      ['POST', '/api/admin/push/test-self'],
    ]) {
      const res = await worker.fetch(
        makeReq(path, {
          method,
          headers: { Authorization: `Bearer ${studentToken}` },
        }),
        env,
        { waitUntil() {} }
      );
      assert.equal(res.status, 403, `Expected 403 for student ${method} ${path}`);
    }

    // Admin email using password provider instead of google.com -> 403
    const nonGoogleAdminToken = await harness.signIdToken({
      uid: 'admin_pw',
      email: TEST_ADMIN_EMAIL,
      emailVerified: true,
      signInProvider: 'password',
    });
    const nonGoogleRes = await worker.fetch(
      makeReq('/api/admin/push/status', {
        headers: { Authorization: `Bearer ${nonGoogleAdminToken}` },
      }),
      env,
      { waitUntil() {} }
    );
    assert.equal(nonGoogleRes.status, 403);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('VAPID validation helpers, keypair mismatch detection, ES256 JWT, and RFC 8291 encryption', async () => {
  const kp1 = await generateVapidKeyPair();
  const kp2 = await generateVapidKeyPair();

  assert.equal(isValidVapidSubject('mailto:tzhplayer6@gmail.com'), true);
  assert.equal(isValidVapidSubject('https://english-paradise.tzhplayer6.workers.dev'), true);
  assert.equal(isValidVapidSubject('tzhplayer6@gmail.com'), false);
  assert.equal(isValidVapidSubject('http://english-paradise.tzhplayer6.workers.dev'), false);
  assert.equal(isValidVapidSubject('mailto:invalid'), false);
  assert.equal(isValidVapidSubject(''), false);

  const badPub = getVapidConfigStatus(
    makeEnv({
      VAPID_PUBLIC_KEY: 'not-a-65-byte-key',
      VAPID_PRIVATE_KEY: kp1.privateKeyB64,
      VAPID_SUBJECT: 'mailto:tzhplayer6@gmail.com',
    })
  );
  assert.equal(badPub.configured, false);
  assert.equal(badPub.vapidPublicKeyConfigured, false);
  assert.ok(badPub.invalidConfig.some((m) => m.includes('VAPID_PUBLIC_KEY')));

  const badPriv = getVapidConfigStatus(
    makeEnv({
      VAPID_PUBLIC_KEY: kp1.publicKeyB64,
      VAPID_PRIVATE_KEY: 'short',
      VAPID_SUBJECT: 'mailto:tzhplayer6@gmail.com',
    })
  );
  assert.equal(badPriv.configured, false);
  assert.equal(badPriv.vapidPrivateKeyConfigured, false);
  assert.ok(badPriv.invalidConfig.some((m) => m.includes('VAPID_PRIVATE_KEY')));

  const matchOk = await verifyVapidKeyPairMatches(kp1.publicKeyB64, kp1.privateKeyB64);
  assert.equal(matchOk.matches, true);

  const matchBad = await verifyVapidKeyPairMatches(kp1.publicKeyB64, kp2.privateKeyB64);
  assert.equal(matchBad.matches, false);
  assert.match(matchBad.error || '', /same keypair/i);

  const header = await buildVapidAuthHeader({
    audience: 'https://fcm.googleapis.com',
    subject: 'mailto:tzhplayer6@gmail.com',
    vapidPublicKey: kp1.publicKeyB64,
    vapidPrivateKey: kp1.privateKeyB64,
  });
  const m = header.match(/^vapid t=([^,]+), k=(.+)$/);
  assert.ok(m && m[2] === kp1.publicKeyB64);
  const [h, c, s] = m[1].split('.');
  const verified = await crypto.subtle.verify(
    { name: 'ECDSA', hash: 'SHA-256' },
    kp1.publicKey,
    base64UrlDecode(s),
    new TextEncoder().encode(`${h}.${c}`)
  );
  assert.equal(verified, true);

  const subKeys = await generateSubscriberKeys();
  const encrypted = await encryptWebPushPayload(
    JSON.stringify({ title: 'English Paradise', body: 'New lesson available' }),
    subKeys.p256dh,
    subKeys.auth
  );
  assert.ok(encrypted.byteLength > 86);
  assert.equal(encrypted[20], 65);
});

test('Delivery outcomes & failure handling: sent, 404/410 expired, 401/403 auth_error, 429 retry, 5xx fail, SSRF block', async () => {
  const kp = await generateVapidKeyPair();
  const subKeys = await generateSubscriberKeys();
  const env = makeEnv({
    VAPID_PUBLIC_KEY: kp.publicKeyB64,
    VAPID_PRIVATE_KEY: kp.privateKeyB64,
    VAPID_SUBJECT: 'mailto:tzhplayer6@gmail.com',
  });
  const validSub = {
    endpoint: 'https://fcm.googleapis.com/fcm/send/test-device-1',
    p256dh: subKeys.p256dh,
    auth: subKeys.auth,
  };
  const payload = {
    title: 'Test',
    body: 'Hello world',
    url: '/listening/lesson-1',
    category: 'new_lesson',
  };

  // Endpoint allowlist & SSRF checks
  assert.equal(validatePushEndpoint('https://fcm.googleapis.com/fcm/send/abc').valid, true);
  assert.equal(validatePushEndpoint('https://updates.push.services.mozilla.com/wpush/v2/abc').valid, true);
  assert.equal(validatePushEndpoint('https://web.push.apple.com/abc').valid, true);
  assert.equal(validatePushEndpoint('https://wns2-par02p.notify.windows.com/w/?token=abc').valid, true);
  assert.equal(validatePushEndpoint('http://fcm.googleapis.com/fcm/send/abc').valid, false);
  assert.equal(validatePushEndpoint('https://127.0.0.1/push').valid, false);
  assert.equal(validatePushEndpoint('https://evil.example.com/push').valid, false);

  // Destination URL sanitization
  assert.equal(sanitizePushDestinationUrl('/listening/lesson-123'), '/listening/lesson-123');
  assert.equal(sanitizePushDestinationUrl('/portal/notifications'), '/portal/notifications');
  assert.equal(sanitizePushDestinationUrl('//evil.com'), null);
  assert.equal(sanitizePushDestinationUrl('https://evil.com'), null);

  // 5 categories preserved
  assert.deepEqual([...ALLOWED_PUSH_CATEGORIES], [
    'new_lesson',
    'daily_reminder',
    'membership_update',
    'admin_announcement',
    'platform_update',
  ]);

  const origFetch = globalThis.fetch;
  try {
    // 1. SSRF endpoint blocked without calling fetch
    let fetchCalls = 0;
    globalThis.fetch = async () => {
      fetchCalls += 1;
      return new Response('', { status: 201 });
    };
    const ssrfRes = await sendWebPushNotification(
      env,
      { ...validSub, endpoint: 'https://127.0.0.1/push' },
      payload
    );
    assert.equal(ssrfRes.outcome, 'expired');
    assert.equal(ssrfRes.attempts, 0);
    assert.equal(fetchCalls, 0);

    // 2. Missing VAPID config
    const noConfigRes = await sendWebPushNotification(makeEnv(), validSub, payload);
    assert.equal(noConfigRes.outcome, 'auth_error');
    assert.equal(noConfigRes.attempts, 0);

    // 3. 201 sent
    globalThis.fetch = async () => new Response('', { status: 201 });
    const sentRes = await sendWebPushNotification(env, validSub, payload);
    assert.equal(sentRes.outcome, 'sent');
    assert.equal(sentRes.httpStatus, 201);
    assert.equal(sentRes.attempts, 1);

    // 4. 404 & 410 expired
    globalThis.fetch = async () => new Response('', { status: 404 });
    assert.equal((await sendWebPushNotification(env, validSub, payload)).outcome, 'expired');
    globalThis.fetch = async () => new Response('', { status: 410 });
    assert.equal((await sendWebPushNotification(env, validSub, payload)).outcome, 'expired');

    // 5. 401 & 403 auth_error
    globalThis.fetch = async () => new Response('VapidPkHashMismatch', { status: 403 });
    const authErr = await sendWebPushNotification(env, validSub, payload);
    assert.equal(authErr.outcome, 'auth_error');
    assert.equal(authErr.httpStatus, 403);

    // 6. 429 retry -> 201 sent
    let attemptCount = 0;
    globalThis.fetch = async () => {
      attemptCount += 1;
      return new Response('', { status: attemptCount === 1 ? 429 : 201 });
    };
    const retryOk = await sendWebPushNotification(env, validSub, payload);
    assert.equal(retryOk.outcome, 'sent');
    assert.equal(retryOk.attempts, 2);

    // 7. 500 x3 -> failed
    let failCount = 0;
    globalThis.fetch = async () => {
      failCount += 1;
      return new Response('server error', { status: 500 });
    };
    const failRes = await sendWebPushNotification(env, validSub, payload);
    assert.equal(failRes.outcome, 'failed');
    assert.equal(failRes.httpStatus, 500);
    assert.equal(failRes.attempts, 3);
    assert.equal(failCount, 3);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('Subscription, per-device removal, and admin test-self invalid keypair guard', async () => {
  const kp1 = await generateVapidKeyPair();
  const kp2 = await generateVapidKeyPair();
  const subKeys = await generateSubscriberKeys();
  const harness = await getMockFirebaseAuthHarness();
  const docs = new Map();
  const origFetch = globalThis.fetch;

  globalThis.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url.includes('robot/v1/metadata/jwk/securetoken@system.gserviceaccount.com')) {
      return new Response(JSON.stringify(harness.jwksPayload), {
        status: 200,
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=3600' },
      });
    }
    if (url.includes('firestore.googleapis.com/v1/')) {
      const method = (init.method || 'GET').toUpperCase();
      if (url.includes(':commit') && method === 'POST') {
        const body = JSON.parse(String(init.body || '{}'));
        for (const w of body.writes || []) {
          const name = w.update?.name || '';
          const parts = name.split('/');
          const col = parts[parts.length - 2];
          const id = parts[parts.length - 1];
          docs.set(`${col}/${id}`, w.update?.fields || {});
        }
        return new Response(JSON.stringify({ writeResults: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (method === 'DELETE') {
        const match = url.match(/\/documents\/([^/]+\/[^/?]+)/);
        if (match) docs.delete(match[1]);
        return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (method === 'GET') {
        const match = url.match(/\/documents\/([^/]+\/[^/?]+)/);
        if (match && docs.has(match[1])) {
          return new Response(
            JSON.stringify({
              name: `projects/${TEST_PROJECT_ID}/databases/db/documents/${match[1]}`,
              fields: docs.get(match[1]),
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(JSON.stringify({ error: { status: 'NOT_FOUND' } }), {
          status: 404,
          headers: { 'Content-Type': 'application/json' },
        });
      }
    }
    throw new Error(`Unexpected fetch in subscription test: ${url}`);
  };

  try {
    const app = new Hono();
    registerPushRoutes(app);

    const studentToken = await harness.signIdToken({
      uid: 'user_abc',
      email: 'student@example.com',
      emailVerified: true,
      signInProvider: 'google.com',
    });
    const otherUserToken = await harness.signIdToken({
      uid: 'user_xyz',
      email: 'other@example.com',
      emailVerified: true,
      signInProvider: 'google.com',
    });
    const adminToken = await harness.signIdToken({
      uid: 'admin_01',
      email: TEST_ADMIN_EMAIL,
      emailVerified: true,
      signInProvider: 'google.com',
    });

    const validEnv = makeEnv({
      VAPID_PUBLIC_KEY: kp1.publicKeyB64,
      VAPID_PRIVATE_KEY: kp1.privateKeyB64,
      VAPID_SUBJECT: 'mailto:tzhplayer6@gmail.com',
    });

    // Reject invalid endpoint
    const badEpRes = await app.fetch(
      makeReq('/api/push/subscribe', {
        method: 'POST',
        headers: { Authorization: `Bearer ${studentToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          subscription: { endpoint: 'https://evil.example.com/push', keys: subKeys },
        }),
      }),
      validEnv
    );
    assert.equal(badEpRes.status, 400);

    // Accept valid subscription (stores pushSubscriptions + initializes pushPreferences)
    const subRes = await app.fetch(
      makeReq('/api/push/subscribe', {
        method: 'POST',
        headers: { Authorization: `Bearer ${studentToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          subscription: {
            endpoint: 'https://fcm.googleapis.com/fcm/send/device-a',
            keys: subKeys,
          },
          platform: 'android',
          browser: 'Chrome',
          deviceLabel: 'Android · Chrome',
        }),
      }),
      validEnv
    );
    assert.equal(subRes.status, 200);
    const subJson = await subRes.json();
    assert.equal(subJson.ok, true);
    assert.ok(subJson.subscriptionId.startsWith('ps_'));
    assert.ok(docs.has(`pushSubscriptions/${subJson.subscriptionId}`));
    assert.ok(docs.has('pushPreferences/user_abc'));

    // Another user cannot remove user_abc's device by subscriptionId
    const otherRemoveRes = await app.fetch(
      makeReq('/api/push/unsubscribe', {
        method: 'POST',
        headers: { Authorization: `Bearer ${otherUserToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ subscriptionId: subJson.subscriptionId }),
      }),
      validEnv
    );
    assert.equal(otherRemoveRes.status, 200);
    assert.equal((await otherRemoveRes.json()).removed, false);
    assert.ok(docs.has(`pushSubscriptions/${subJson.subscriptionId}`));

    // Owner CAN remove their own device by subscriptionId
    const ownerRemoveRes = await app.fetch(
      makeReq('/api/push/unsubscribe', {
        method: 'POST',
        headers: { Authorization: `Bearer ${studentToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ subscriptionId: subJson.subscriptionId }),
      }),
      validEnv
    );
    assert.equal(ownerRemoveRes.status, 200);
    assert.equal((await ownerRemoveRes.json()).removed, true);
    assert.ok(!docs.has(`pushSubscriptions/${subJson.subscriptionId}`));

    // Admin /test-self detects mismatched VAPID keypair and returns 503 with clear reason
    const mismatchedEnv = makeEnv({
      VAPID_PUBLIC_KEY: kp1.publicKeyB64,
      VAPID_PRIVATE_KEY: kp2.privateKeyB64,
      VAPID_SUBJECT: 'mailto:tzhplayer6@gmail.com',
    });
    const testSelfRes = await app.fetch(
      makeReq('/api/admin/push/test-self', {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}` },
      }),
      mismatchedEnv
    );
    assert.equal(testSelfRes.status, 503);
    const testSelfJson = await testSelfRes.json();
    assert.equal(testSelfJson.ok, false);
    assert.match(testSelfJson.error, /same keypair/i);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('Push subscription ownership, fail-closed reads, revoked reactivation, and cross-device isolation', async () => {
  const kp = await generateVapidKeyPair();
  const subKeysA = await generateSubscriberKeys();
  const subKeysB = await generateSubscriberKeys();
  const harness = await getMockFirebaseAuthHarness();
  const docs = new Map();
  const commits = [];
  const origFetch = globalThis.fetch;

  // Build a real RSA PKCS8 key for mocking FIREBASE_SERVICE_ACCOUNT_JSON token minting
  const saRsa = await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify']
  );
  const pkcs8Buf = new Uint8Array(await crypto.subtle.exportKey('pkcs8', saRsa.privateKey));
  const pkcs8B64 = Buffer.from(pkcs8Buf).toString('base64').match(/.{1,64}/g).join('\n');
  const serviceAccountJson = JSON.stringify({
    type: 'service_account',
    project_id: TEST_PROJECT_ID,
    private_key: `-----BEGIN PRIVATE KEY-----\n${pkcs8B64}\n-----END PRIVATE KEY-----\n`,
    client_email: `firebase-adminsdk@${TEST_PROJECT_ID}.iam.gserviceaccount.com`,
    token_uri: 'https://oauth2.googleapis.com/token',
  });

  const DS_A1 = 'ds_test_device_a1_0001';
  const DS_A2 = 'ds_test_device_a2_0002';
  const DS_REVOKED = 'ds_test_revoked_0003';
  const DS_B1 = 'ds_test_device_b1_0004';

  // Track active/revoked device sessions in the mock DO
  const sessionStates = new Map([
    [`user_a:${DS_A1}`, { allowed: true, hasAnySession: true, status: 'active' }],
    [`user_a:${DS_A2}`, { allowed: true, hasAnySession: true, status: 'active' }],
    [`user_a:${DS_REVOKED}`, { allowed: false, hasAnySession: true, status: 'revoked', code: 'DEVICE_SESSION_REVOKED' }],
    [`user_b:${DS_B1}`, { allowed: true, hasAnySession: true, status: 'active' }],
  ]);

  const makeDeviceAwareDo = () => ({
    idFromName: (name) => name,
    get: () => ({
      fetch: async (req, init) => {
        const url = new URL(typeof req === 'string' ? req : req.url);
        const body =
          req instanceof Request && req.method === 'POST'
            ? await req.json().catch(() => ({}))
            : init?.body
              ? JSON.parse(String(init.body))
              : {};
        if (url.pathname === '/device/check') {
          const state = sessionStates.get(`${body.userId}:${body.sessionId}`) || {
            allowed: true,
            hasAnySession: false,
            status: 'unenrolled',
          };
          return new Response(JSON.stringify({ ok: true, ...state }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({ ok: true, allowed: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      },
    }),
  });

  let forceGetStatus = null;
  globalThis.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url.includes('robot/v1/metadata/jwk/securetoken@system.gserviceaccount.com')) {
      return new Response(JSON.stringify(harness.jwksPayload), {
        status: 200,
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=3600' },
      });
    }
    if (url === 'https://oauth2.googleapis.com/token') {
      return new Response(
        JSON.stringify({ access_token: 'mock_sa_access_token', expires_in: 3600 }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('firestore.googleapis.com/v1/')) {
      const method = (init.method || 'GET').toUpperCase();
      if (url.includes(':commit') && method === 'POST') {
        const body = JSON.parse(String(init.body || '{}'));
        commits.push(body);
        for (const w of body.writes || []) {
          const name = w.update?.name || '';
          const parts = name.split('/');
          const col = parts[parts.length - 2];
          const id = parts[parts.length - 1];
          const key = `${col}/${id}`;
          if (w.updateMask?.fieldPaths && docs.has(key)) {
            const existing = { ...docs.get(key) };
            for (const fp of w.updateMask.fieldPaths) {
              if (w.update?.fields && fp in w.update.fields) {
                existing[fp] = w.update.fields[fp];
              }
            }
            docs.set(key, existing);
          } else {
            docs.set(key, { ...(w.update?.fields || {}) });
          }
        }
        return new Response(JSON.stringify({ writeResults: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (method === 'GET') {
        if (forceGetStatus !== null && url.includes('/pushSubscriptions/')) {
          return new Response(JSON.stringify({ error: { status: 'FORCED_ERROR' } }), {
            status: forceGetStatus,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        const match = url.match(/\/documents\/([^/]+\/[^/?]+)/);
        if (match && docs.has(match[1])) {
          return new Response(
            JSON.stringify({
              name: `projects/${TEST_PROJECT_ID}/databases/db/documents/${match[1]}`,
              fields: docs.get(match[1]),
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(JSON.stringify({ error: { status: 'NOT_FOUND' } }), {
          status: 404,
          headers: { 'Content-Type': 'application/json' },
        });
      }
    }
    throw new Error(`Unexpected fetch in ownership test: ${url}`);
  };

  try {
    const app = new Hono();
    registerPushRoutes(app);

    const tokenA = await harness.signIdToken({
      uid: 'user_a',
      email: 'a@example.com',
      emailVerified: true,
      signInProvider: 'google.com',
    });
    const tokenB = await harness.signIdToken({
      uid: 'user_b',
      email: 'b@example.com',
      emailVerified: true,
      signInProvider: 'google.com',
    });

    const baseEnv = {
      ...makeEnv({
        VAPID_PUBLIC_KEY: kp.publicKeyB64,
        VAPID_PRIVATE_KEY: kp.privateKeyB64,
        VAPID_SUBJECT: 'mailto:tzhplayer6@gmail.com',
      }),
      CFO_STATE: makeDeviceAwareDo(),
    };
    const saEnv = {
      ...baseEnv,
      FIREBASE_SERVICE_ACCOUNT_JSON: serviceAccountJson,
    };

    const endpoint = 'https://fcm.googleapis.com/fcm/send/shared-browser-endpoint';

    // 1. User A subscribes on device DS_A1 (create write uses mustExist: false)
    const createRes = await app.fetch(
      makeReq('/api/push/subscribe', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tokenA}`,
          'Content-Type': 'application/json',
          'X-Device-Session-Id': DS_A1,
        },
        body: JSON.stringify({
          subscription: { endpoint, keys: subKeysA },
          platform: 'android',
          browser: 'Chrome',
          deviceLabel: 'Device A1',
        }),
      }),
      saEnv
    );
    assert.equal(createRes.status, 200);
    const { subscriptionId } = await createRes.json();
    assert.equal(commits[0].writes[0].currentDocument?.exists, false);
    assert.equal(docs.get(`pushSubscriptions/${subscriptionId}`).userId.stringValue, 'user_a');
    assert.equal(docs.get(`pushSubscriptions/${subscriptionId}`).revokedByDeviceSession.booleanValue, false);
    assert.equal(docs.get(`pushSubscriptions/${subscriptionId}`).deviceSessionId.stringValue, DS_A1);

    // 2. Shared-browser account switch: User B tries to claim User A's endpoint WITH service account -> 409
    const commitCountBeforeB = commits.length;
    const crossSaRes = await app.fetch(
      makeReq('/api/push/subscribe', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tokenB}`,
          'Content-Type': 'application/json',
          'X-Device-Session-Id': DS_B1,
        },
        body: JSON.stringify({
          subscription: { endpoint, keys: subKeysB },
          platform: 'android',
        }),
      }),
      saEnv
    );
    assert.equal(crossSaRes.status, 409);
    const crossSaJson = await crossSaRes.json();
    assert.equal(crossSaJson.code, 'PUSH_SUBSCRIPTION_OWNED_BY_ANOTHER_ACCOUNT');
    assert.equal(commits.length, commitCountBeforeB);
    assert.equal(docs.get(`pushSubscriptions/${subscriptionId}`).userId.stringValue, 'user_a');
    assert.equal(
      docs.get(`pushSubscriptions/${subscriptionId}`).keys.mapValue.fields.p256dh.stringValue,
      subKeysA.p256dh
    );

    // 3. Cross-account conflict WITHOUT service account -> 409 (and non-404 read error fails closed)
    const crossNoSaRes = await app.fetch(
      makeReq('/api/push/subscribe', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tokenB}`,
          'Content-Type': 'application/json',
          'X-Device-Session-Id': DS_B1,
        },
        body: JSON.stringify({
          subscription: { endpoint, keys: subKeysB },
          platform: 'android',
        }),
      }),
      baseEnv
    );
    assert.equal(crossNoSaRes.status, 409);
    assert.equal(commits.length, commitCountBeforeB);

    forceGetStatus = 403;
    const failClosed403 = await app.fetch(
      makeReq('/api/push/subscribe', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tokenB}`,
          'Content-Type': 'application/json',
          'X-Device-Session-Id': DS_B1,
        },
        body: JSON.stringify({
          subscription: { endpoint, keys: subKeysB },
          platform: 'android',
        }),
      }),
      baseEnv
    );
    assert.equal(failClosed403.status, 403);
    assert.equal(commits.length, commitCountBeforeB);
    forceGetStatus = 500;
    const failClosed500 = await app.fetch(
      makeReq('/api/push/subscribe', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tokenA}`,
          'Content-Type': 'application/json',
          'X-Device-Session-Id': DS_A1,
        },
        body: JSON.stringify({
          subscription: { endpoint, keys: subKeysA },
          platform: 'android',
        }),
      }),
      baseEnv
    );
    assert.equal(failClosed500.status, 500);
    assert.equal(commits.length, commitCountBeforeB);
    forceGetStatus = null;

    // 4. Active cross-device conflict: User A's second active device (DS_A2) cannot overwrite DS_A1's active sub
    const crossDeviceRes = await app.fetch(
      makeReq('/api/push/subscribe', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tokenA}`,
          'Content-Type': 'application/json',
          'X-Device-Session-Id': DS_A2,
        },
        body: JSON.stringify({
          subscription: { endpoint, keys: subKeysB },
          platform: 'android',
        }),
      }),
      saEnv
    );
    assert.equal(crossDeviceRes.status, 409);
    assert.equal((await crossDeviceRes.json()).code, 'DEVICE_SUBSCRIPTION_CONFLICT');
    assert.equal(docs.get(`pushSubscriptions/${subscriptionId}`).deviceSessionId.stringValue, DS_A1);

    // 5. Same-account same-device re-subscription succeeds and keeps userId immutable (not in updateMask)
    const sameResub = await app.fetch(
      makeReq('/api/push/subscribe', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tokenA}`,
          'Content-Type': 'application/json',
          'X-Device-Session-Id': DS_A1,
        },
        body: JSON.stringify({
          subscription: { endpoint, keys: subKeysA },
          platform: 'android',
          deviceLabel: 'Device A1 Updated',
        }),
      }),
      saEnv
    );
    assert.equal(sameResub.status, 200);
    const updateWrite = commits[commits.length - 1].writes[0];
    assert.ok(!updateWrite.updateMask.fieldPaths.includes('userId'));
    assert.ok(updateWrite.updateMask.fieldPaths.includes('revokedByDeviceSession'));
    assert.equal(docs.get(`pushSubscriptions/${subscriptionId}`).userId.stringValue, 'user_a');
    assert.equal(docs.get(`pushSubscriptions/${subscriptionId}`).deviceLabel.stringValue, 'Device A1 Updated');

    // 6. Revoked device session cannot reactivate or subscribe
    const currentDoc = docs.get(`pushSubscriptions/${subscriptionId}`);
    docs.set(`pushSubscriptions/${subscriptionId}`, {
      ...currentDoc,
      enabled: { booleanValue: false },
      revokedByDeviceSession: { booleanValue: true },
    });
    const revokedCallerRes = await app.fetch(
      makeReq('/api/push/subscribe', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tokenA}`,
          'Content-Type': 'application/json',
          'X-Device-Session-Id': DS_REVOKED,
        },
        body: JSON.stringify({
          subscription: { endpoint, keys: subKeysA },
          platform: 'android',
        }),
      }),
      saEnv
    );
    assert.equal(revokedCallerRes.status, 401);
    assert.equal((await revokedCallerRes.json()).code, 'DEVICE_SESSION_REVOKED');
    assert.equal(docs.get(`pushSubscriptions/${subscriptionId}`).enabled.booleanValue, false);
    assert.equal(docs.get(`pushSubscriptions/${subscriptionId}`).revokedByDeviceSession.booleanValue, true);

    // 7. Legitimate new active device session (DS_A2) CAN reactivate the revoked subscription and clear revokedByDeviceSession
    const reactivateRes = await app.fetch(
      makeReq('/api/push/subscribe', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tokenA}`,
          'Content-Type': 'application/json',
          'X-Device-Session-Id': DS_A2,
        },
        body: JSON.stringify({
          subscription: { endpoint, keys: subKeysB },
          platform: 'android',
          deviceLabel: 'Device A2',
        }),
      }),
      saEnv
    );
    assert.equal(reactivateRes.status, 200);
    const reactivated = docs.get(`pushSubscriptions/${subscriptionId}`);
    assert.equal(reactivated.userId.stringValue, 'user_a');
    assert.equal(reactivated.enabled.booleanValue, true);
    assert.equal(reactivated.revokedByDeviceSession.booleanValue, false);
    assert.equal(reactivated.deviceSessionId.stringValue, DS_A2);
  } finally {
    globalThis.fetch = origFetch;
  }
});
