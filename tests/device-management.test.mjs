import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { CfoStateDurableObject } from '../worker/cfoStateDO.ts';

/**
 * Lightweight in-memory SQLite mock implementing the exact subset of DurableObjectState.storage.sql
 * used by CfoStateDurableObject device_sessions endpoints.
 */
function createMockDurableObject() {
  const rows = new Map();
  const nonces = new Map();
  const kv = new Map();
  const locks = new Map();

  const sql = {
    exec(query, ...params) {
      const q = query.trim();
      if (q.startsWith('CREATE TABLE') || q.startsWith('CREATE INDEX')) {
        return { toArray: () => [] };
      }
      if (q.startsWith('DELETE FROM nonces') || q.startsWith('DELETE FROM processed_txs') || q.startsWith('DELETE FROM cfo_sent') || q.startsWith('DELETE FROM kv_state') || q.startsWith('DELETE FROM rate_limits') || q.startsWith('DELETE FROM inflight_locks') || q.startsWith('DELETE FROM otp_challenges')) {
        return { toArray: () => [] };
      }
      if (q.startsWith('SELECT session_id, user_id, device_name')) {
        if (q.includes('WHERE session_id = ? AND user_id = ?')) {
          const [sid, uid] = params;
          const r = rows.get(sid);
          return { toArray: () => (r && r.user_id === uid ? [{ ...r }] : []) };
        }
        if (q.includes('WHERE session_id = ?')) {
          const [sid] = params;
          const r = rows.get(sid);
          return { toArray: () => (r ? [{ ...r }] : []) };
        }
        if (q.includes('WHERE user_id = ? AND status = ?')) {
          const [uid, status] = params;
          const matched = Array.from(rows.values())
            .filter((r) => r.user_id === uid && r.status === status)
            .sort((a, b) => b.last_active_at - a.last_active_at);
          return { toArray: () => matched.map((r) => ({ ...r })) };
        }
        if (q.includes('WHERE user_id = ? ORDER BY last_active_at DESC')) {
          const [uid] = params;
          const matched = Array.from(rows.values())
            .filter((r) => r.user_id === uid)
            .sort((a, b) => b.last_active_at - a.last_active_at);
          return { toArray: () => matched.map((r) => ({ ...r })) };
        }
      }
      if (q.startsWith('SELECT COUNT(*) AS cnt FROM device_sessions WHERE user_id = ?')) {
        const [uid] = params;
        const cnt = Array.from(rows.values()).filter((r) => r.user_id === uid).length;
        return { toArray: () => [{ cnt }] };
      }
      if (q.startsWith('SELECT user_id, status FROM device_sessions WHERE session_id = ?')) {
        const [sid] = params;
        const r = rows.get(sid);
        return { toArray: () => (r ? [{ user_id: r.user_id, status: r.status }] : []) };
      }
      if (q.startsWith('INSERT INTO device_sessions')) {
        const [session_id, user_id, device_name, device_type, browser_name, status, push_subscription_id, created_at, last_active_at] = params;
        rows.set(session_id, {
          session_id,
          user_id,
          device_name,
          device_type,
          browser_name,
          status,
          push_subscription_id,
          created_at,
          last_active_at,
          revoked_at: null,
          revoked_by_session_id: null,
        });
        return { toArray: () => [] };
      }
      if (q.startsWith('UPDATE device_sessions SET device_name = ?, device_type = ?, browser_name = ?, push_subscription_id = ?, last_active_at = ?')) {
        const [device_name, device_type, browser_name, push_subscription_id, last_active_at, sid] = params;
        const r = rows.get(sid);
        if (r) Object.assign(r, { device_name, device_type, browser_name, push_subscription_id, last_active_at });
        return { toArray: () => [] };
      }
      if (q.startsWith('UPDATE device_sessions SET device_name = ?, device_type = ?, browser_name = ?, status = ?, push_subscription_id = ?, last_active_at = ?')) {
        const [device_name, device_type, browser_name, status, push_subscription_id, last_active_at, sid] = params;
        const r = rows.get(sid);
        if (r) Object.assign(r, { device_name, device_type, browser_name, status, push_subscription_id, last_active_at });
        return { toArray: () => [] };
      }
      if (q.startsWith('UPDATE device_sessions SET last_active_at = ?, push_subscription_id = ?')) {
        const [last_active_at, push_subscription_id, sid] = params;
        const r = rows.get(sid);
        if (r) Object.assign(r, { last_active_at, push_subscription_id });
        return { toArray: () => [] };
      }
      if (q.startsWith('UPDATE device_sessions SET status = ?, revoked_at = ?, revoked_by_session_id = ?')) {
        const [status, revoked_at, revoked_by_session_id, sid, uid] = params;
        const r = rows.get(sid);
        if (r && r.user_id === uid) Object.assign(r, { status, revoked_at, revoked_by_session_id });
        return { toArray: () => [] };
      }
      if (q.startsWith('UPDATE device_sessions SET status = ?, last_active_at = ? WHERE session_id = ? AND user_id = ? AND status != ?')) {
        const [status, last_active_at, sid, uid, notStatus] = params;
        const r = rows.get(sid);
        if (r && r.user_id === uid && r.status !== notStatus) {
          Object.assign(r, { status, last_active_at });
        }
        return { toArray: () => [] };
      }
      throw new Error(`Unhandled SQL in mock DO: ${q}`);
    },
  };

  void nonces;
  void kv;
  void locks;

  return new CfoStateDurableObject({ storage: { sql } });
}

async function callDo(doObj, path, body) {
  const res = await doObj.fetch(
    new Request(`https://cfo-state.internal${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  );
  return { status: res.status, data: await res.json() };
}

test('Device Management: allows 2 active devices and denies 3rd without auto-evicting', async () => {
  const doObj = createMockDurableObject();

  const d1 = await callDo(doObj, '/device/register', {
    userId: 'uid_student_1',
    sessionId: 'ds_device_one_aaaaaaaa1111',
    deviceName: 'iPhone · Safari',
    deviceType: 'mobile',
    browserName: 'Safari',
  });
  assert.equal(d1.status, 200);
  assert.equal(d1.data.ok, true);

  const d2 = await callDo(doObj, '/device/register', {
    userId: 'uid_student_1',
    sessionId: 'ds_device_two_bbbbbbbb2222',
    deviceName: 'Windows PC · Chrome',
    deviceType: 'desktop',
    browserName: 'Chrome',
  });
  assert.equal(d2.status, 200);
  assert.equal(d2.data.ok, true);

  // Refreshing device 1 must NOT create a duplicate or fail
  const d1Refresh = await callDo(doObj, '/device/register', {
    userId: 'uid_student_1',
    sessionId: 'ds_device_one_aaaaaaaa1111',
    deviceName: 'iPhone · Safari',
    deviceType: 'mobile',
    browserName: 'Safari',
  });
  assert.equal(d1Refresh.status, 200);
  assert.equal(d1Refresh.data.reused, true);

  // 3rd device MUST be denied with 409 DEVICE_LIMIT_EXCEEDED
  const d3 = await callDo(doObj, '/device/register', {
    userId: 'uid_student_1',
    sessionId: 'ds_device_three_cccccc3333',
    deviceName: 'Android Phone · Chrome',
    deviceType: 'mobile',
    browserName: 'Chrome',
  });
  assert.equal(d3.status, 409);
  assert.equal(d3.data.code, 'DEVICE_LIMIT_EXCEEDED');
  assert.equal(d3.data.activeDevices.length, 2);

  // Original 2 devices must remain active (never auto-evicted)
  const list = await callDo(doObj, '/device/list', { userId: 'uid_student_1' });
  assert.equal(list.data.sessions.length, 2);
});

test('Device Management: remote sign-out revokes target permanently and keeps other device active', async () => {
  const doObj = createMockDurableObject();
  const sid1 = 'ds_device_one_111111111111';
  const sid2 = 'ds_device_two_222222222222';
  const sid3 = 'ds_device_thr_333333333333';

  await callDo(doObj, '/device/register', {
    userId: 'uid_student_2',
    sessionId: sid1,
    deviceName: 'Mac · Chrome',
    deviceType: 'desktop',
    browserName: 'Chrome',
    pushSubscriptionId: 'ps_mac_sub_1',
  });
  await callDo(doObj, '/device/register', {
    userId: 'uid_student_2',
    sessionId: sid2,
    deviceName: 'iPad · Safari',
    deviceType: 'tablet',
    browserName: 'Safari',
    pushSubscriptionId: 'ps_ipad_sub_2',
  });

  // Device 1 remotely signs out Device 2
  const revoke = await callDo(doObj, '/device/revoke', {
    userId: 'uid_student_2',
    targetSessionId: sid2,
    actorSessionId: sid1,
  });
  assert.equal(revoke.status, 200);
  assert.equal(revoke.data.session.status, 'revoked');
  assert.equal(revoke.data.session.pushSubscriptionId, 'ps_ipad_sub_2');

  // Revoked device check fails with DEVICE_SESSION_REVOKED
  const check2 = await callDo(doObj, '/device/check', { userId: 'uid_student_2', sessionId: sid2 });
  assert.equal(check2.data.allowed, false);
  assert.equal(check2.data.code, 'DEVICE_SESSION_REVOKED');

  // Revoked device CANNOT reuse its revoked session ID to re-register
  const reuseRevoked = await callDo(doObj, '/device/register', {
    userId: 'uid_student_2',
    sessionId: sid2,
    deviceName: 'iPad · Safari',
    deviceType: 'tablet',
    browserName: 'Safari',
  });
  assert.equal(reuseRevoked.status, 403);
  assert.equal(reuseRevoked.data.code, 'DEVICE_SESSION_REVOKED');

  // Revoked device CANNOT overwrite status back to logged_out
  await callDo(doObj, '/device/logout', { userId: 'uid_student_2', sessionId: sid2 });
  const recheck2 = await callDo(doObj, '/device/check', { userId: 'uid_student_2', sessionId: sid2 });
  assert.equal(recheck2.data.code, 'DEVICE_SESSION_REVOKED');

  // Stripping session header after enrollment MUST be rejected
  const stripped = await callDo(doObj, '/device/check', { userId: 'uid_student_2', sessionId: '' });
  assert.equal(stripped.data.allowed, false);
  assert.equal(stripped.data.code, 'DEVICE_SESSION_REQUIRED');

  // Device 1 remains completely active
  const check1 = await callDo(doObj, '/device/check', { userId: 'uid_student_2', sessionId: sid1 });
  assert.equal(check1.data.allowed, true);

  // Device 3 can now sign in cleanly because a slot opened
  const d3 = await callDo(doObj, '/device/register', {
    userId: 'uid_student_2',
    sessionId: sid3,
    deviceName: 'Windows PC · Edge',
    deviceType: 'desktop',
    browserName: 'Edge',
  });
  assert.equal(d3.status, 200);
  assert.equal(d3.data.ok, true);
});

test('Device Management: different accounts do not collide and cannot hijack session IDs', async () => {
  const doObj = createMockDurableObject();
  const sidA = 'ds_shared_browser_aaaaaaaa';

  const regA = await callDo(doObj, '/device/register', {
    userId: 'uid_alpha',
    sessionId: sidA,
    deviceName: 'Windows · Chrome',
    deviceType: 'desktop',
    browserName: 'Chrome',
  });
  assert.equal(regA.status, 200);

  // Different user trying to claim Alpha's session ID is denied
  const hijack = await callDo(doObj, '/device/register', {
    userId: 'uid_beta',
    sessionId: sidA,
    deviceName: 'Windows · Chrome',
    deviceType: 'desktop',
    browserName: 'Chrome',
  });
  assert.equal(hijack.status, 403);
  assert.equal(hijack.data.code, 'DEVICE_SESSION_MISMATCH');

  // Unenrolled user without header remains backward-compatible
  const unenrolled = await callDo(doObj, '/device/check', { userId: 'uid_legacy', sessionId: '' });
  assert.equal(unenrolled.data.allowed, true);
  assert.equal(unenrolled.data.hasAnySession, false);
});

test('Device Management: firestore.rules enforces server-only writes on deviceSessions and paymentAiRetryJobs', () => {
  const rules = fs.readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8');
  assert.ok(rules.includes('match /paymentAiRetryJobs/{jobId}'));
  assert.ok(rules.includes('match /deviceSessions/{sessionId}'));
  assert.ok(rules.includes('allow create, update, delete: if false;'));
});

test('Device Management: installDeviceSessionFetchInterceptor handles getter-only window.fetch without throwing and apiFetch attaches session headers', async () => {
  const prevWindow = globalThis.window;
  const dispatched = [];
  const seenHeaders = [];
  const store = new Map([['ep_device_session_id:uid_getter_test', 'ds_getter_test_session_123456']]);

  const getterOnlyWindow = {
    location: { origin: 'https://ais-dev-test.run.app', hostname: 'ais-dev-test.run.app' },
    localStorage: {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => store.set(k, v),
      removeItem: (k) => store.delete(k),
    },
    dispatchEvent: (ev) => {
      dispatched.push(ev);
      return true;
    },
  };
  Object.defineProperty(getterOnlyWindow, 'fetch', {
    configurable: false,
    enumerable: true,
    get() {
      return async (_url, init) => {
        const h = new Headers(init?.headers);
        seenHeaders.push({
          auth: h.get('Authorization'),
          session: h.get('X-Device-Session-Id'),
        });
        return new Response(
          JSON.stringify({ code: 'DEVICE_SESSION_REVOKED', error: 'Signed out remotely.' }),
          { status: 403, headers: { 'Content-Type': 'application/json' } }
        );
      };
    },
  });

  try {
    globalThis.window = getterOnlyWindow;
    const {
      apiFetch,
      installDeviceSessionFetchInterceptor,
      setActiveDeviceSessionUidProvider,
    } = await import(`../src/utils/apiClient.ts?t=${Date.now()}`);
    setActiveDeviceSessionUidProvider(() => 'uid_getter_test');

    assert.doesNotThrow(() => installDeviceSessionFetchInterceptor());

    const res = await apiFetch('/api/membership/status', {
      headers: { Authorization: 'Bearer fake-token' },
    });
    assert.equal(res.status, 403);
    assert.equal(seenHeaders.length, 1);
    assert.equal(seenHeaders[0].session, 'ds_getter_test_session_123456');

    await new Promise((r) => setTimeout(r, 10));
    assert.equal(dispatched.length, 1);
    assert.equal(dispatched[0].type, 'ep:device-session-revoked');
  } finally {
    globalThis.window = prevWindow;
  }
});

test('Device Management: concurrent registration of 3 devices atomically allows exactly 2 and denies 1', async () => {
  const doObj = createMockDurableObject();
  const results = await Promise.all([
    callDo(doObj, '/device/register', {
      userId: 'uid_race_user',
      sessionId: 'ds_race_device_one_aaaa1111',
      deviceName: 'Device 1',
      deviceType: 'mobile',
      browserName: 'Safari',
    }),
    callDo(doObj, '/device/register', {
      userId: 'uid_race_user',
      sessionId: 'ds_race_device_two_bbbb2222',
      deviceName: 'Device 2',
      deviceType: 'desktop',
      browserName: 'Chrome',
    }),
    callDo(doObj, '/device/register', {
      userId: 'uid_race_user',
      sessionId: 'ds_race_device_thr_cccc3333',
      deviceName: 'Device 3',
      deviceType: 'tablet',
      browserName: 'Edge',
    }),
  ]);
  const allowed = results.filter((r) => r.status === 200);
  const denied = results.filter((r) => r.status === 409 && r.data.code === 'DEVICE_LIMIT_EXCEEDED');
  assert.equal(allowed.length, 2);
  assert.equal(denied.length, 1);
});

test('Device Management: mintFirebaseCustomToken emits valid RS256 Firebase custom token without leaking private keys or reserved claims', async () => {
  const { mintFirebaseCustomToken } = await import('../worker/firebaseAuth.ts');
  const keyPair = await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify']
  );
  const pkcs8 = await crypto.subtle.exportKey('pkcs8', keyPair.privateKey);
  const b64 = Buffer.from(pkcs8).toString('base64');
  const pem = `-----BEGIN PRIVATE KEY-----\n${b64.match(/.{1,64}/g).join('\n')}\n-----END PRIVATE KEY-----`;
  const env = {
    FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify({
      client_email: 'worker@gen-lang-client-0307998828.iam.gserviceaccount.com',
      private_key: pem,
    }),
  };

  const token = await mintFirebaseCustomToken(env, 'uid_student_99', {
    deviceSessionId: 'ds_bound_session_99999999',
    deviceAuthProvider: 'google.com',
    email: 'spoofed@evil.com', // reserved claim MUST be stripped
    email_verified: true, // reserved claim MUST be stripped
  });
  assert.ok(token && token.split('.').length === 3);

  const [hB64, pB64, sB64] = token.split('.');
  const payload = JSON.parse(Buffer.from(pB64, 'base64url').toString('utf8'));
  assert.equal(payload.uid, 'uid_student_99');
  assert.equal(
    payload.aud,
    'https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit'
  );
  assert.equal(payload.claims.deviceSessionId, 'ds_bound_session_99999999');
  assert.equal(payload.claims.deviceAuthProvider, 'google.com');
  assert.equal(payload.claims.email, undefined);
  assert.equal(payload.claims.email_verified, undefined);

  const verified = await crypto.subtle.verify(
    'RSASSA-PKCS1-v1_5',
    keyPair.publicKey,
    Buffer.from(sB64, 'base64url'),
    Buffer.from(`${hB64}.${pB64}`)
  );
  assert.equal(verified, true);
  assert.ok(!token.includes('PRIVATE KEY'));
});

test('Device Management: enforceDeviceSessionForRequest blocks header spoofing and revoked JWT claims', async () => {
  const { enforceDeviceSessionForRequest } = await import('../worker/deviceSessionRoutes.ts');
  const doObj = createMockDurableObject();
  const sid1 = 'ds_active_one_aaaaaaaa1111';
  const sid2 = 'ds_revoked_two_bbbbbbb2222';

  await callDo(doObj, '/device/register', {
    userId: 'uid_spoof',
    sessionId: sid1,
    deviceName: 'Phone',
    deviceType: 'mobile',
    browserName: 'Safari',
  });
  await callDo(doObj, '/device/register', {
    userId: 'uid_spoof',
    sessionId: sid2,
    deviceName: 'Laptop',
    deviceType: 'desktop',
    browserName: 'Chrome',
  });
  await callDo(doObj, '/device/revoke', {
    userId: 'uid_spoof',
    targetSessionId: sid2,
    actorSessionId: sid1,
  });

  const env = {
    CFO_STATE: {
      idFromName: () => 'id',
      get: () => ({ fetch: (url, init) => doObj.fetch(new Request(url, init)) }),
    },
  };

  // Revoked JWT claim trying to spoof Device 1's active header MUST be rejected
  const spoofAttempt = await enforceDeviceSessionForRequest(env, 'uid_spoof', sid1, sid2);
  assert.equal(spoofAttempt.ok, false);
  assert.equal(spoofAttempt.status, 403);
  assert.equal(spoofAttempt.code, 'DEVICE_SESSION_MISMATCH');

  // Revoked JWT claim with its own header (or no header) MUST be rejected with 401
  const revokedClaim = await enforceDeviceSessionForRequest(env, 'uid_spoof', sid2, sid2);
  assert.equal(revokedClaim.ok, false);
  assert.equal(revokedClaim.status, 401);
  assert.equal(revokedClaim.code, 'DEVICE_SESSION_REVOKED');

  // Active Device 1 remains completely functional
  const activeOk = await enforceDeviceSessionForRequest(env, 'uid_spoof', sid1, sid1);
  assert.equal(activeOk.ok, true);

  // Legacy/unenrolled user without claim or header remains compatible
  const legacyOk = await enforceDeviceSessionForRequest(env, 'uid_unenrolled_legacy', '', undefined);
  assert.equal(legacyOk.ok, true);
});

test('Device Management: firestore.rules blocks direct access without active deviceSessionId claim while permitting own deviceSessions get', () => {
  const rules = fs.readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8');
  assert.ok(rules.includes('function hasActiveDeviceSession()'));
  assert.ok(rules.includes("('deviceSessionId' in request.auth.token)"));
  assert.ok(rules.includes("data.status == 'active'"));
  assert.ok(rules.includes('return request.auth != null && hasActiveDeviceSession();'));
  assert.ok(rules.includes('&& hasActiveDeviceSession();'));
  assert.ok(
    rules.includes(
      'allow get: if isValidId(sessionId) && request.auth != null && (existing().userId == request.auth.uid || isAdmin());'
    )
  );
  assert.ok(rules.includes('allow list: if isSignedIn() && (existing().userId == request.auth.uid || isAdmin());'));
  // Ensure worker preserves Google-origin admin access on device-bound custom tokens only via shared helper
  const fcSrc = fs.readFileSync(new URL('../worker/firestoreClient.ts', import.meta.url), 'utf8');
  const typesSrc = fs.readFileSync(new URL('../worker/types.ts', import.meta.url), 'utf8');
  assert.ok(fcSrc.includes('isAuthorizedGoogleAdmin(env, caller)'));
  assert.ok(typesSrc.includes("deviceProvider === 'google.com'"));
  assert.ok(typesSrc.includes('Boolean(caller.deviceSessionId && caller.deviceSessionId.trim())'));
  // Ensure Firestore Rules isAdmin() enforces Google-origin auth consistently
  assert.ok(rules.includes('function hasGoogleOriginAuth()'));
  assert.ok(rules.includes("request.auth.token.firebase.sign_in_provider == 'google.com'"));
  assert.ok(rules.includes("request.auth.token.get('deviceAuthProvider', '') == 'google.com'"));
  assert.ok(rules.includes('&& hasGoogleOriginAuth()'));
});

let cachedRouteHarnessPromise = null;

async function createRouteTestHarness() {
  if (!cachedRouteHarnessPromise) {
    cachedRouteHarnessPromise = (async () => {
      const { Hono } = await import('hono');
      const { registerDeviceSessionRoutes } = await import('../worker/deviceSessionRoutes.ts');
      const { generateKeyPair, exportJWK, SignJWT } = await import('jose');

      const { publicKey, privateKey } = await generateKeyPair('RS256', { extractable: true });
      const pubJwk = await exportJWK(publicKey);
      pubJwk.kid = 'test-kid-sec';
      pubJwk.alg = 'RS256';
      pubJwk.use = 'sig';

      const saPair = await crypto.subtle.generateKey(
        {
          name: 'RSASSA-PKCS1-v1_5',
          modulusLength: 2048,
          publicExponent: new Uint8Array([1, 0, 1]),
          hash: 'SHA-256',
        },
        true,
        ['sign', 'verify']
      );
      const pkcs8 = await crypto.subtle.exportKey('pkcs8', saPair.privateKey);
      const b64 = Buffer.from(pkcs8).toString('base64');
      const saPem = `-----BEGIN PRIVATE KEY-----\n${b64.match(/.{1,64}/g).join('\n')}\n-----END PRIVATE KEY-----`;

      const signToken = async ({
        uid,
        email = 'student@example.com',
        emailVerified = true,
        signInProvider = 'google.com',
        deviceSessionId,
        deviceAuthProvider,
      }) => {
        const claims = {
          email,
          email_verified: emailVerified,
          name: 'Test Student',
          firebase: { sign_in_provider: signInProvider },
          ...(deviceSessionId ? { deviceSessionId } : {}),
          ...(deviceAuthProvider ? { deviceAuthProvider } : {}),
        };
        return new SignJWT(claims)
          .setProtectedHeader({ alg: 'RS256', kid: 'test-kid-sec' })
          .setIssuedAt()
          .setExpirationTime('1h')
          .setIssuer('https://securetoken.google.com/gen-lang-client-0307998828')
          .setAudience('gen-lang-client-0307998828')
          .setSubject(uid)
          .sign(privateKey);
      };

      const app = new Hono();
      registerDeviceSessionRoutes(app);

      return { app, jwks: { keys: [pubJwk] }, saPem, signToken };
    })();
  }
  return cachedRouteHarnessPromise;
}

function makeDoEnv(doObj, saPem) {
  return {
    FIREBASE_PROJECT_ID: 'gen-lang-client-0307998828',
    FIREBASE_FIRESTORE_DATABASE_ID: 'ai-studio-47e56bec-009f-4b38-90d4-91910b935708',
    FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify({
      client_email: 'worker@gen-lang-client-0307998828.iam.gserviceaccount.com',
      private_key: saPem,
    }),
    CFO_STATE: {
      idFromName: () => 'id',
      get: () => ({
        fetch: (url, init) => {
          const u = new URL(typeof url === 'string' ? url : url.url);
          if (u.pathname === '/ratelimit/hit') {
            return Promise.resolve(Response.json({ allowed: true }));
          }
          return doObj.fetch(new Request(url, init));
        },
      }),
    },
  };
}

test('Security Fix A: revoked custom token cannot register a new device session; two distinct devices get distinct claims', async () => {
  const { app, jwks, saPem, signToken } = await createRouteTestHarness();
  const doObj = createMockDurableObject();
  const env = makeDoEnv(doObj, saPem);
  const origFetch = globalThis.fetch;

  globalThis.fetch = async (input) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url.includes('robot/v1/metadata/jwk/securetoken@system.gserviceaccount.com')) {
      return Response.json(jwks);
    }
    if (url === 'https://oauth2.googleapis.com/token') {
      return Response.json({ access_token: 'mock-sa-token', expires_in: 3600 });
    }
    if (url.includes('/documents:commit')) {
      return Response.json({ writeResults: [{}] });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };

  try {
    const freshGoogleToken = await signToken({ uid: 'uid_two_dev', signInProvider: 'google.com' });
    const sid1 = 'ds_device_alpha_11111111';
    const sid2 = 'ds_device_bravo_22222222';
    const sid3 = 'ds_device_charlie_333333';

    // Device 1 registers and receives custom token carrying sid1
    const r1 = await app.fetch(
      new Request('https://api.test/api/auth/devices/register', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${freshGoogleToken}`,
          'Content-Type': 'application/json',
          'X-Device-Session-Id': sid1,
        },
        body: JSON.stringify({ deviceSessionId: sid1, deviceName: 'Phone' }),
      }),
      env
    );
    assert.equal(r1.status, 200);
    const d1 = await r1.json();
    assert.ok(d1.customToken);
    const p1 = JSON.parse(Buffer.from(d1.customToken.split('.')[1], 'base64url').toString('utf8'));
    assert.equal(p1.claims.deviceSessionId, sid1);
    assert.equal(p1.claims.deviceAuthProvider, 'google.com');

    // Device 2 registers with fresh Google auth and receives distinct custom token carrying sid2
    const r2 = await app.fetch(
      new Request('https://api.test/api/auth/devices/register', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${freshGoogleToken}`,
          'Content-Type': 'application/json',
          'X-Device-Session-Id': sid2,
        },
        body: JSON.stringify({ deviceSessionId: sid2, deviceName: 'Laptop' }),
      }),
      env
    );
    assert.equal(r2.status, 200);
    const d2 = await r2.json();
    assert.ok(d2.customToken);
    const p2 = JSON.parse(Buffer.from(d2.customToken.split('.')[1], 'base64url').toString('utf8'));
    assert.equal(p2.claims.deviceSessionId, sid2);
    assert.notEqual(p1.claims.deviceSessionId, p2.claims.deviceSessionId);

    // Active custom token for sid1 CANNOT mint a new slot sid3
    const boundActiveToken1 = await signToken({
      uid: 'uid_two_dev',
      signInProvider: 'custom',
      deviceSessionId: sid1,
      deviceAuthProvider: 'google.com',
    });
    const mintAttempt = await app.fetch(
      new Request('https://api.test/api/auth/devices/register', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${boundActiveToken1}`,
          'Content-Type': 'application/json',
          'X-Device-Session-Id': sid3,
        },
        body: JSON.stringify({ deviceSessionId: sid3, deviceName: 'Sneaky Tab' }),
      }),
      env
    );
    assert.equal(mintAttempt.status, 403);
    assert.equal((await mintAttempt.json()).code, 'DEVICE_SESSION_MISMATCH');

    // Device 1 revokes Device 2 (freeing a slot under the 2-device limit)
    const rev = await app.fetch(
      new Request(`https://api.test/api/auth/devices/${sid2}/revoke`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${boundActiveToken1}`,
          'X-Device-Session-Id': sid1,
        },
      }),
      env
    );
    assert.equal(rev.status, 200);
    assert.equal((await rev.json()).firestoreSynced, true);

    // Revoked Device 2 custom token CANNOT register a new slot sid3 even though a slot is open
    const revokedCustomToken2 = await signToken({
      uid: 'uid_two_dev',
      signInProvider: 'custom',
      deviceSessionId: sid2,
      deviceAuthProvider: 'google.com',
    });
    const bypassAttempt = await app.fetch(
      new Request('https://api.test/api/auth/devices/register', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${revokedCustomToken2}`,
          'Content-Type': 'application/json',
          'X-Device-Session-Id': sid3,
        },
        body: JSON.stringify({ deviceSessionId: sid3, deviceName: 'Bypass Device' }),
      }),
      env
    );
    assert.equal(bypassAttempt.status, 401);
    assert.equal((await bypassAttempt.json()).code, 'DEVICE_SESSION_REVOKED');
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('Security Fix C: heartbeat blocks revoked tokens and mismatched header/body session IDs', async () => {
  const { app, jwks, saPem, signToken } = await createRouteTestHarness();
  const doObj = createMockDurableObject();
  const env = makeDoEnv(doObj, saPem);
  const origFetch = globalThis.fetch;

  globalThis.fetch = async (input) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url.includes('robot/v1/metadata/jwk/securetoken@system.gserviceaccount.com')) {
      return Response.json(jwks);
    }
    return Response.json({ writeResults: [{}] });
  };

  try {
    const sid1 = 'ds_hb_active_1111111111';
    const sid2 = 'ds_hb_revoked_222222222';
    await callDo(doObj, '/device/register', {
      userId: 'uid_hb',
      sessionId: sid1,
      deviceName: 'Phone',
      deviceType: 'mobile',
      browserName: 'Safari',
    });
    await callDo(doObj, '/device/register', {
      userId: 'uid_hb',
      sessionId: sid2,
      deviceName: 'Laptop',
      deviceType: 'desktop',
      browserName: 'Chrome',
    });
    await callDo(doObj, '/device/revoke', {
      userId: 'uid_hb',
      targetSessionId: sid2,
      actorSessionId: sid1,
    });

    const revokedToken = await signToken({
      uid: 'uid_hb',
      signInProvider: 'custom',
      deviceSessionId: sid2,
      deviceAuthProvider: 'google.com',
    });
    const activeToken = await signToken({
      uid: 'uid_hb',
      signInProvider: 'custom',
      deviceSessionId: sid1,
      deviceAuthProvider: 'google.com',
    });

    // Revoked token trying to heartbeat Device 1 via header
    const spoofHeader = await app.fetch(
      new Request('https://api.test/api/auth/devices/heartbeat', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${revokedToken}`,
          'Content-Type': 'application/json',
          'X-Device-Session-Id': sid1,
        },
        body: JSON.stringify({ deviceSessionId: sid1 }),
      }),
      env
    );
    assert.equal(spoofHeader.status, 403);
    assert.equal((await spoofHeader.json()).code, 'DEVICE_SESSION_MISMATCH');

    // Revoked token sending its own revoked session ID
    const revokedSelf = await app.fetch(
      new Request('https://api.test/api/auth/devices/heartbeat', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${revokedToken}`,
          'Content-Type': 'application/json',
          'X-Device-Session-Id': sid2,
        },
        body: JSON.stringify({ deviceSessionId: sid2 }),
      }),
      env
    );
    assert.equal(revokedSelf.status, 401);
    assert.equal((await revokedSelf.json()).code, 'DEVICE_SESSION_REVOKED');

    // Active token sending mismatched body session ID
    const bodyMismatch = await app.fetch(
      new Request('https://api.test/api/auth/devices/heartbeat', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${activeToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ deviceSessionId: sid2 }),
      }),
      env
    );
    assert.equal(bodyMismatch.status, 403);
    assert.equal((await bodyMismatch.json()).code, 'DEVICE_SESSION_MISMATCH');
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('Security Fix D: revoke returns retryable 502 when Firestore sync fails and keeps other device active', async () => {
  const { app, jwks, saPem, signToken } = await createRouteTestHarness();
  const doObj = createMockDurableObject();
  const env = makeDoEnv(doObj, saPem);
  const origFetch = globalThis.fetch;
  let commitAttempts = 0;

  globalThis.fetch = async (input) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url.includes('robot/v1/metadata/jwk/securetoken@system.gserviceaccount.com')) {
      return Response.json(jwks);
    }
    if (url === 'https://oauth2.googleapis.com/token') {
      return Response.json({ access_token: 'mock-sa-token', expires_in: 3600 });
    }
    if (url.includes('/documents:commit')) {
      commitAttempts += 1;
      return new Response('Firestore unavailable', { status: 503 });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };

  try {
    const sid1 = 'ds_sync_active_11111111';
    const sid2 = 'ds_sync_target_22222222';
    await callDo(doObj, '/device/register', {
      userId: 'uid_sync',
      sessionId: sid1,
      deviceName: 'Phone',
      deviceType: 'mobile',
      browserName: 'Safari',
    });
    await callDo(doObj, '/device/register', {
      userId: 'uid_sync',
      sessionId: sid2,
      deviceName: 'Tablet',
      deviceType: 'tablet',
      browserName: 'Safari',
    });

    const activeToken1 = await signToken({
      uid: 'uid_sync',
      signInProvider: 'custom',
      deviceSessionId: sid1,
      deviceAuthProvider: 'google.com',
    });

    const revRes = await app.fetch(
      new Request(`https://api.test/api/auth/devices/${sid2}/revoke`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${activeToken1}`,
          'X-Device-Session-Id': sid1,
        },
      }),
      env
    );
    assert.equal(revRes.status, 502);
    const revData = await revRes.json();
    assert.equal(revData.ok, false);
    assert.equal(revData.code, 'DEVICE_REVOKE_SYNC_FAILED');
    assert.equal(revData.retryable, true);
    assert.equal(revData.revokedInAuthState, true);
    assert.equal(revData.firestoreSynced, false);
    assert.equal(commitAttempts, 3, 'Should retry Firestore revoke sync up to 3 attempts');

    // Device 1 remains active in Durable Object
    const check1 = await callDo(doObj, '/device/check', { userId: 'uid_sync', sessionId: sid1 });
    assert.equal(check1.data.allowed, true);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('Security Fix E: failClosed returns 503 on DO outage while non-sensitive callers and public routes remain unaffected', async () => {
  const { enforceDeviceSessionForRequest } = await import('../worker/deviceSessionRoutes.ts');
  const failingEnv = {
    CFO_STATE: {
      idFromName: () => 'id',
      get: () => ({
        fetch: async () => {
          throw new Error('DO unreachable');
        },
      }),
    },
  };

  const closedRes = await enforceDeviceSessionForRequest(
    failingEnv,
    'uid_outage',
    'ds_active_session_123456',
    'ds_active_session_123456',
    { failClosed: true }
  );
  assert.equal(closedRes.ok, false);
  assert.equal(closedRes.status, 503);
  assert.equal(closedRes.code, 'DEVICE_SESSION_CHECK_UNAVAILABLE');

  const missingBindingClosed = await enforceDeviceSessionForRequest(
    {},
    'uid_outage',
    'ds_active_session_123456',
    'ds_active_session_123456',
    { failClosed: true }
  );
  assert.equal(missingBindingClosed.ok, false);
  assert.equal(missingBindingClosed.status, 503);

  const openRes = await enforceDeviceSessionForRequest(
    failingEnv,
    'uid_outage',
    'ds_active_session_123456',
    'ds_active_session_123456'
  );
  assert.equal(openRes.ok, true);

  const do500Env = {
    CFO_STATE: {
      idFromName: () => 'id',
      get: () => ({
        fetch: async () => Response.json({ ok: false, error: 'do_error' }, { status: 500 }),
      }),
    },
  };
  const do500Res = await enforceDeviceSessionForRequest(
    do500Env,
    'uid_outage',
    'ds_active_session_123456',
    'ds_active_session_123456',
    { failClosed: true }
  );
  assert.equal(do500Res.ok, false);
  assert.equal(do500Res.status, 503);
  assert.equal(do500Res.code, 'DEVICE_SESSION_CHECK_UNAVAILABLE');

  const do404Env = {
    CFO_STATE: {
      idFromName: () => 'id',
      get: () => ({
        fetch: async () => Response.json({ ok: false, error: 'not_found' }, { status: 404 }),
      }),
    },
  };
  const do404Res = await enforceDeviceSessionForRequest(
    do404Env,
    'uid_outage',
    'ds_active_session_123456',
    'ds_active_session_123456',
    { failClosed: true }
  );
  assert.equal(do404Res.ok, false);
  assert.equal(do404Res.status, 503);
  assert.equal(do404Res.code, 'DEVICE_SESSION_CHECK_UNAVAILABLE');

  // Static route contracts: sensitive middleware uses failClosed, notify-feedback uses requireUser, push subscribe rejects mismatched body
  const workerIdx = fs.readFileSync(new URL('../worker/index.ts', import.meta.url), 'utf8');
  const pushSrc = fs.readFileSync(new URL('../worker/pushRoutes.ts', import.meta.url), 'utf8');
  const wtSrc = fs.readFileSync(new URL('../worker/writingTelegramRoutes.ts', import.meta.url), 'utf8');
  assert.ok(workerIdx.includes('{ failClosed: true }'));
  assert.ok(wtSrc.includes('{ failClosed: true }'));
  assert.ok(pushSrc.includes('{ failClosed: true }'));
  assert.ok(pushSrc.includes("app.post('/api/writing/notify-feedback'"));
  const fbBlock = pushSrc.slice(pushSrc.indexOf("app.post('/api/writing/notify-feedback'"));
  assert.ok(fbBlock.slice(0, 200).includes('await requireUser(c)'));
  assert.ok(pushSrc.includes("'DEVICE_SESSION_MISMATCH'"));

  // Public routes remain outside requireAuth
  assert.ok(workerIdx.includes("app.get('/api/health', async (c) =>"));
  assert.ok(workerIdx.includes("app.get('/api/lessons-catalog', (c) =>"));
  assert.ok(workerIdx.includes("app.get('/uploads/public/:filename', async (c) =>"));
  assert.ok(workerIdx.includes("app.get('/api/media/access', async (c) =>"));
  assert.ok(pushSrc.includes("app.get('/api/push/config', (c) =>"));
});

test('Security Fix B: Google re-login attempt key and deferred email-registration profile write contracts', () => {
  const appCtx = fs.readFileSync(new URL('../src/context/AppContext.tsx', import.meta.url), 'utf8');
  assert.ok(appCtx.includes('upgradedCustomTokenAttemptRef'));
  assert.ok(appCtx.includes('tokenResult.issuedAtTime || tokenResult.authTime'));
  assert.ok(appCtx.includes('tokenResult.claims.deviceSessionId === reg.sessionId'));
  assert.ok(appCtx.includes('pendingSignupDisplayNameRef'));

  const regStart = appCtx.indexOf('const registerWithEmail = useCallback(');
  const regEnd = appCtx.indexOf('const signOut = useCallback(', regStart);
  assert.ok(regStart > 0 && regEnd > regStart);
  const regBody = appCtx.slice(regStart, regEnd);
  assert.ok(!regBody.includes('setDoc('), 'registerWithEmail must not write users/{uid} before device-bound token upgrade');
});

test('Admin Student Device Management: strict auth, view all devices, revoke single device, protect admin session, and sync failure handling', async () => {
  const { app, jwks, saPem, signToken } = await createRouteTestHarness();
  const doObj = createMockDurableObject();
  const env = makeDoEnv(doObj, saPem);
  const origFetch = globalThis.fetch;

  const firestoreCommits = [];
  const pushDocs = new Map([
    [
      'ps_student_phone_111111',
      {
        fields: {
          id: { stringValue: 'ps_student_phone_111111' },
          userId: { stringValue: 'uid_student_mgmt' },
          enabled: { booleanValue: true },
        },
      },
    ],
    [
      'ps_student_laptop_222222',
      {
        fields: {
          id: { stringValue: 'ps_student_laptop_222222' },
          userId: { stringValue: 'uid_student_mgmt' },
          enabled: { booleanValue: true },
        },
      },
    ],
  ]);
  let failDeviceSessionSync = false;

  globalThis.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url.includes('robot/v1/metadata/jwk/')) {
      return Response.json(jwks, { headers: { 'Cache-Control': 'public, max-age=3600' } });
    }
    if (url === 'https://oauth2.googleapis.com/token') {
      return Response.json({ access_token: 'mock_sa_token', expires_in: 3600 });
    }
    if (url.includes('firestore.googleapis.com/v1/') && url.includes(':commit')) {
      const body = JSON.parse(String(init.body || '{}'));
      const touchesDeviceSessions = (body.writes || []).some((w) =>
        String(w.update?.name || '').includes('/deviceSessions/')
      );
      if (failDeviceSessionSync && touchesDeviceSessions) {
        return Response.json({ error: { message: 'simulated outage' } }, { status: 500 });
      }
      firestoreCommits.push(body);
      for (const w of body.writes || []) {
        const name = String(w.update?.name || '');
        const match = name.match(/\/pushSubscriptions\/([^/?]+)$/);
        if (match && pushDocs.has(match[1])) {
          const prev = pushDocs.get(match[1]).fields;
          pushDocs.set(match[1], { fields: { ...prev, ...(w.update?.fields || {}) } });
        }
      }
      return Response.json({ writeResults: [] });
    }
    if (url.includes('firestore.googleapis.com/v1/') && (init.method || 'GET').toUpperCase() === 'GET') {
      const match = url.match(/\/pushSubscriptions\/([^/?]+)$/);
      if (match && pushDocs.has(match[1])) {
        return Response.json({
          name: `projects/p/databases/d/documents/pushSubscriptions/${match[1]}`,
          fields: pushDocs.get(match[1]).fields,
        });
      }
      return Response.json({ error: { status: 'NOT_FOUND' } }, { status: 404 });
    }
    throw new Error(`Unexpected fetch in admin device management test: ${url}`);
  };

  try {
    const adminSessionId = 'ds_admin_active_session_01';
    const studentSid1 = 'ds_student_phone_session_01';
    const studentSid2 = 'ds_student_laptop_session_02';
    const studentSid3 = 'ds_student_tablet_session_03';
    const studentSidOld = 'ds_student_loggedout_04';

    // Register admin active session and 3 student sessions (2 active + 1 logged out)
    await callDo(doObj, '/device/register', {
      userId: 'uid_admin_01',
      sessionId: adminSessionId,
      deviceName: 'Mac · Chrome',
      deviceType: 'desktop',
      browserName: 'Chrome',
    });
    await callDo(doObj, '/device/register', {
      userId: 'uid_student_mgmt',
      sessionId: studentSidOld,
      deviceName: 'Old Phone · Safari',
      deviceType: 'mobile',
      browserName: 'Safari',
    });
    await callDo(doObj, '/device/logout', {
      userId: 'uid_student_mgmt',
      sessionId: studentSidOld,
    });
    await callDo(doObj, '/device/register', {
      userId: 'uid_student_mgmt',
      sessionId: studentSid1,
      deviceName: 'iPhone · Safari',
      deviceType: 'mobile',
      browserName: 'Safari',
      pushSubscriptionId: 'ps_student_phone_111111',
    });
    await callDo(doObj, '/device/register', {
      userId: 'uid_student_mgmt',
      sessionId: studentSid2,
      deviceName: 'Windows PC · Chrome',
      deviceType: 'desktop',
      browserName: 'Chrome',
      pushSubscriptionId: 'ps_student_laptop_222222',
    });

    const adminToken = await signToken({
      uid: 'uid_admin_01',
      email: 'tzhplayer6@gmail.com',
      emailVerified: true,
      signInProvider: 'custom',
      deviceSessionId: adminSessionId,
      deviceAuthProvider: 'google.com',
    });
    const studentToken1 = await signToken({
      uid: 'uid_student_mgmt',
      email: 'student@example.com',
      emailVerified: true,
      signInProvider: 'google.com',
      deviceSessionId: studentSid1,
    });
    const studentToken2 = await signToken({
      uid: 'uid_student_mgmt',
      email: 'student@example.com',
      emailVerified: true,
      signInProvider: 'google.com',
      deviceSessionId: studentSid2,
    });
    const unverifiedAdminToken = await signToken({
      uid: 'uid_admin_01',
      email: 'tzhplayer6@gmail.com',
      emailVerified: false,
      signInProvider: 'google.com',
    });
    const passwordAdminToken = await signToken({
      uid: 'uid_admin_01',
      email: 'tzhplayer6@gmail.com',
      emailVerified: true,
      signInProvider: 'password',
    });

    // 1. Unauthenticated / non-admin / unverified / password-provider rejected
    const unauthRes = await app.fetch(
      new Request('http://localhost/api/admin/users/uid_student_mgmt/devices'),
      env
    );
    assert.equal(unauthRes.status, 401);

    for (const [label, tok, sid] of [
      ['student list', studentToken1, studentSid1],
      ['unverified admin list', unverifiedAdminToken, adminSessionId],
      ['password admin list', passwordAdminToken, adminSessionId],
    ]) {
      const res = await app.fetch(
        new Request('http://localhost/api/admin/users/uid_student_mgmt/devices', {
          headers: { Authorization: `Bearer ${tok}`, 'X-Device-Session-Id': sid },
        }),
        env
      );
      assert.equal(res.status, 403, `Expected 403 for ${label}`);
    }

    const studentRevokeRes = await app.fetch(
      new Request(
        `http://localhost/api/admin/users/uid_student_mgmt/devices/${studentSid2}/revoke`,
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${studentToken1}`, 'X-Device-Session-Id': studentSid1 },
        }
      ),
      env
    );
    assert.equal(studentRevokeRes.status, 403);

    // 2. Admin can inspect all devices (active + logged_out) without exposing internal pushSubscriptionId
    const listRes = await app.fetch(
      new Request('http://localhost/api/admin/users/uid_student_mgmt/devices', {
        headers: { Authorization: `Bearer ${adminToken}`, 'X-Device-Session-Id': adminSessionId },
      }),
      env
    );
    assert.equal(listRes.status, 200);
    const listJson = await listRes.json();
    assert.equal(listJson.ok, true);
    assert.equal(listJson.maxDevices, 2);
    assert.equal(listJson.totalDevices, 3);
    assert.equal(listJson.activeCount, 2);
    assert.equal(listJson.revokedCount, 0);
    assert.equal(listJson.devices[0].status, 'active');
    assert.equal(listJson.devices[1].status, 'active');
    assert.equal(listJson.devices[2].status, 'logged_out');
    for (const d of listJson.devices) {
      assert.equal('pushSubscriptionId' in d, false);
      assert.ok(d.createdAt);
      assert.ok(d.lastActiveAt);
      assert.ok(d.deviceName);
      assert.ok(d.deviceType);
      assert.ok(d.browserName);
    }

    // 3. Admin inspecting own devices sees isCurrentAdminSession=true and cannot revoke own active session
    const selfListRes = await app.fetch(
      new Request('http://localhost/api/admin/users/uid_admin_01/devices', {
        headers: { Authorization: `Bearer ${adminToken}`, 'X-Device-Session-Id': adminSessionId },
      }),
      env
    );
    assert.equal(selfListRes.status, 200);
    const selfListJson = await selfListRes.json();
    assert.equal(selfListJson.devices[0].isCurrentAdminSession, true);

    const selfRevokeRes = await app.fetch(
      new Request(
        `http://localhost/api/admin/users/uid_admin_01/devices/${adminSessionId}/revoke`,
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${adminToken}`, 'X-Device-Session-Id': adminSessionId },
        }
      ),
      env
    );
    assert.equal(selfRevokeRes.status, 400);
    assert.equal((await selfRevokeRes.json()).code, 'CANNOT_REVOKE_CURRENT_ADMIN_SESSION');

    // 4. Admin revokes student's phone (studentSid1) -> Firestore syncs & only phone push sub is disabled
    const revokeRes = await app.fetch(
      new Request(
        `http://localhost/api/admin/users/uid_student_mgmt/devices/${studentSid1}/revoke`,
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${adminToken}`, 'X-Device-Session-Id': adminSessionId },
        }
      ),
      env
    );
    assert.equal(revokeRes.status, 200);
    const revokeJson = await revokeRes.json();
    assert.equal(revokeJson.ok, true);
    assert.equal(revokeJson.firestoreSynced, true);
    assert.equal(revokeJson.session.status, 'revoked');
    assert.ok(revokeJson.session.revokedAt);

    // Push subscription for revoked phone disabled; laptop subscription remains enabled
    assert.equal(pushDocs.get('ps_student_phone_111111').fields.enabled.booleanValue, false);
    assert.equal(
      pushDocs.get('ps_student_phone_111111').fields.revokedByDeviceSession.booleanValue,
      true
    );
    assert.equal(pushDocs.get('ps_student_laptop_222222').fields.enabled.booleanValue, true);

    // Firestore deviceSessions mirror received status='revoked'
    const deviceSyncCommit = firestoreCommits.find((c) =>
      (c.writes || []).some((w) =>
        String(w.update?.name || '').endsWith(`/deviceSessions/${studentSid1}`)
      )
    );
    assert.ok(deviceSyncCommit);
    assert.equal(
      deviceSyncCommit.writes[0].update.fields.status.stringValue,
      'revoked'
    );

    // 5. Revoked device cannot access protected routes; other active device remains unaffected
    const revokedAccess = await app.fetch(
      new Request('http://localhost/api/auth/devices', {
        headers: { Authorization: `Bearer ${studentToken1}`, 'X-Device-Session-Id': studentSid1 },
      }),
      env
    );
    assert.equal(revokedAccess.status, 401);
    assert.equal((await revokedAccess.json()).code, 'DEVICE_SESSION_REVOKED');

    const activeLaptopAccess = await app.fetch(
      new Request('http://localhost/api/auth/devices', {
        headers: { Authorization: `Bearer ${studentToken2}`, 'X-Device-Session-Id': studentSid2 },
      }),
      env
    );
    assert.equal(activeLaptopAccess.status, 200);
    const laptopJson = await activeLaptopAccess.json();
    assert.equal(laptopJson.devices.length, 1);
    assert.equal(laptopJson.devices[0].deviceSessionId, studentSid2);

    // Admin list now shows 1 active, 1 revoked, 1 logged_out
    const listAfter = await (
      await app.fetch(
        new Request('http://localhost/api/admin/users/uid_student_mgmt/devices', {
          headers: { Authorization: `Bearer ${adminToken}`, 'X-Device-Session-Id': adminSessionId },
        }),
        env
      )
    ).json();
    assert.equal(listAfter.totalDevices, 3);
    assert.equal(listAfter.activeCount, 1);
    assert.equal(listAfter.revokedCount, 1);

    // Max 2 active device limit still enforced: 3rd device can register now (1 active -> 2 active)
    const reg3 = await callDo(doObj, '/device/register', {
      userId: 'uid_student_mgmt',
      sessionId: studentSid3,
      deviceName: 'iPad · Safari',
      deviceType: 'tablet',
      browserName: 'Safari',
    });
    assert.equal(reg3.status, 200);

    // 6. Firestore sync failure during admin revoke surfaces retryable 502 instead of false success
    failDeviceSessionSync = true;
    const syncFailRes = await app.fetch(
      new Request(
        `http://localhost/api/admin/users/uid_student_mgmt/devices/${studentSid3}/revoke`,
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${adminToken}`, 'X-Device-Session-Id': adminSessionId },
        }
      ),
      env
    );
    assert.equal(syncFailRes.status, 502);
    const syncFailJson = await syncFailRes.json();
    assert.equal(syncFailJson.code, 'DEVICE_REVOKE_SYNC_FAILED');
    assert.equal(syncFailJson.retryable, true);
    failDeviceSessionSync = false;

    // 7. Revoked admin token cannot call admin device endpoints
    await callDo(doObj, '/device/revoke', {
      userId: 'uid_admin_01',
      targetSessionId: adminSessionId,
    });
    const revokedAdminRes = await app.fetch(
      new Request('http://localhost/api/admin/users/uid_student_mgmt/devices', {
        headers: { Authorization: `Bearer ${adminToken}`, 'X-Device-Session-Id': adminSessionId },
      }),
      env
    );
    assert.equal(revokedAdminRes.status, 401);
    assert.equal((await revokedAdminRes.json()).code, 'DEVICE_SESSION_REVOKED');
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('Admin Dashboard contract: preserves Membership & Role management and adds Devices modal safely', () => {
  const adminSrc = fs.readFileSync(
    new URL('../src/pages/AdminDashboardPage.tsx', import.meta.url),
    'utf8'
  );
  const modalSrc = fs.readFileSync(
    new URL('../src/components/admin/AdminStudentDevicesModal.tsx', import.meta.url),
    'utf8'
  );

  // Membership & Role controls preserved
  assert.ok(adminSrc.includes('handleUserPlanChange'));
  assert.ok(adminSrc.includes('updateUserRoleAndTier('));
  assert.ok(adminSrc.includes('Membership Plan'));
  assert.ok(adminSrc.includes('Primary Admin'));
  assert.ok(adminSrc.includes('Teacher (Reviewer)'));

  // Devices action & modal wired inside admin-only students tab
  const studentsBlock = adminSrc.slice(adminSrc.indexOf("tab === 'students' && isAdmin"));
  assert.ok(studentsBlock.includes('setSelectedDevicesUser(u)'));
  assert.ok(studentsBlock.includes('<AdminStudentDevicesModal'));

  // Confirmation & self-revocation protection present in modal
  assert.ok(modalSrc.includes('confirmTarget'));
  assert.ok(modalSrc.includes('isCurrentAdminSession'));
  assert.ok(modalSrc.includes('Confirm sign out'));
  assert.ok(modalSrc.includes('First registered:'));
  assert.ok(modalSrc.includes('Last active:'));
});

test('registerDeviceSessionForUser prefers boundClaimSessionId, heals localStorage, returns httpStatus, and clears revoked ID', async () => {
  const prevWindow = globalThis.window;
  const prevNavigator = globalThis.navigator;
  const prevLocalStorage = globalThis.localStorage;
  const prevFetch = globalThis.fetch;

  const store = new Map();
  const mockLocalStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => {
      store.set(String(k), String(v));
    },
    removeItem: (k) => {
      store.delete(String(k));
    },
    clear: () => store.clear(),
  };

  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      location: { origin: 'https://ais-dev-test.run.app', hostname: 'ais-dev-test.run.app' },
      localStorage: mockLocalStorage,
      matchMedia: () => ({ matches: false }),
      dispatchEvent: () => true,
    },
  });
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) Chrome/130.0.0.0 Safari/537.36' },
  });
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: mockLocalStorage,
  });

  const captured = [];
  let nextResponse = { status: 200, body: { ok: true, maxDevices: 2, activeCount: 1 } };

  globalThis.fetch = async (input, init = {}) => {
    const headers = new Headers(init.headers || {});
    captured.push({
      url: String(input),
      headerSessionId: headers.get('X-Device-Session-Id'),
      body: init.body ? JSON.parse(String(init.body)) : null,
    });
    return new Response(JSON.stringify(nextResponse.body), {
      status: nextResponse.status,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  try {
    const cacheBust = `?t=${Date.now()}`;
    const { registerDeviceSessionForUser } = await import(
      `../src/utils/deviceSessionClient.ts${cacheBust}`
    );
    const { getStoredDeviceSessionId, setStoredDeviceSessionId } = await import(
      `../src/utils/apiClient.ts${cacheBust}`
    );

    const uid = 'uid_admin_bound_01';
    const boundClaim = 'ds_bound_claim_abcdef123456';

    // 1. Cleared/empty localStorage + bound ID-token claim -> uses bound claim & heals localStorage
    store.clear();
    const okRes = await registerDeviceSessionForUser(uid, 'tok_bound_1', boundClaim);
    assert.equal(okRes.ok, true);
    assert.equal(okRes.sessionId, boundClaim);
    assert.equal(captured[0].headerSessionId, boundClaim);
    assert.equal(captured[0].body.deviceSessionId, boundClaim);
    assert.equal(getStoredDeviceSessionId(uid), boundClaim);

    // 2. Stale mismatched localStorage + bound claim -> still prefers authoritative claim
    setStoredDeviceSessionId(uid, 'ds_stale_mismatched_999999');
    const okHeal = await registerDeviceSessionForUser(uid, 'tok_bound_2', boundClaim);
    assert.equal(okHeal.ok, true);
    assert.equal(okHeal.sessionId, boundClaim);
    assert.equal(captured[1].headerSessionId, boundClaim);
    assert.equal(getStoredDeviceSessionId(uid), boundClaim);

    // 3. Non-OK failure returns httpStatus and code cleanly
    nextResponse = {
      status: 403,
      body: { code: 'DEVICE_SESSION_MISMATCH', error: 'Device session mismatch.' },
    };
    const errRes = await registerDeviceSessionForUser(uid, 'tok_bound_3', boundClaim);
    assert.equal(errRes.ok, false);
    assert.equal(errRes.code, 'DEVICE_SESSION_MISMATCH');
    assert.equal(errRes.httpStatus, 403);

    // 4. Revoked session clears stored ID and returns httpStatus 401
    nextResponse = {
      status: 401,
      body: { code: 'DEVICE_SESSION_REVOKED', error: 'Device revoked.' },
    };
    const revRes = await registerDeviceSessionForUser(uid, 'tok_bound_4', boundClaim);
    assert.equal(revRes.ok, false);
    assert.equal(revRes.code, 'DEVICE_SESSION_REVOKED');
    assert.equal(revRes.httpStatus, 401);
    assert.equal(getStoredDeviceSessionId(uid), '');
  } finally {
    globalThis.fetch = prevFetch;
    if (prevWindow === undefined) delete globalThis.window;
    else Object.defineProperty(globalThis, 'window', { configurable: true, value: prevWindow });
    if (prevNavigator === undefined) delete globalThis.navigator;
    else Object.defineProperty(globalThis, 'navigator', { configurable: true, value: prevNavigator });
    if (prevLocalStorage === undefined) delete globalThis.localStorage;
    else Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: prevLocalStorage });
  }
});

test('resolveCallerMembership normalizes admin email and enforces Google-origin custom token; /api/membership/status scopes adminReauthRequired strictly to verified admin email', async () => {
  const { resolveCallerMembership } = await import('../worker/firestoreClient.ts');
  const prevFetch = globalThis.fetch;

  const env = {
    ADMIN_EMAIL: 'tzhplayer6@gmail.com',
    FIREBASE_PROJECT_ID: 'gen-lang-client-0307998828',
    FIRESTORE_DATABASE_ID: 'ai-studio-47e56bec-009f-4b38-90d4-91910b935708',
    FIREBASE_SERVICE_ACCOUNT_JSON: '',
  };

  globalThis.fetch = async () =>
    new Response(JSON.stringify({ error: { status: 'NOT_FOUND', message: 'Not found' } }), {
      status: 404,
      headers: { 'Content-Type': 'application/json' },
    });

  try {
    // 1. Google-origin device-bound custom token with whitespace/uppercase email -> isAdmin true
    const googleBoundAdmin = await resolveCallerMembership(env, {
      uid: 'uid_admin_01',
      email: '  TZHPLAYER6@GMAIL.COM  ',
      emailVerified: true,
      idToken: 'tok_admin',
      signInProvider: 'custom',
      deviceSessionId: 'ds_admin_session_01',
      deviceAuthProvider: 'google.com',
    });
    assert.equal(googleBoundAdmin.isAdmin, true);
    assert.equal(googleBoundAdmin.isTeacher, true);

    // 2. Legacy/unbound custom token missing deviceAuthProvider -> isAdmin false
    const legacyCustomAdmin = await resolveCallerMembership(env, {
      uid: 'uid_admin_01',
      email: 'tzhplayer6@gmail.com',
      emailVerified: true,
      idToken: 'tok_admin_legacy',
      signInProvider: 'custom',
      deviceSessionId: 'ds_admin_session_01',
      deviceAuthProvider: '',
    });
    assert.equal(legacyCustomAdmin.isAdmin, false);

    // 3. Password/unverified admin email -> isAdmin false
    const unverifiedAdmin = await resolveCallerMembership(env, {
      uid: 'uid_admin_01',
      email: 'tzhplayer6@gmail.com',
      emailVerified: false,
      idToken: 'tok_admin_unverified',
      signInProvider: 'google.com',
      deviceSessionId: '',
      deviceAuthProvider: '',
    });
    assert.equal(unverifiedAdmin.isAdmin, false);

    // 4. Non-admin student -> isAdmin false
    const student = await resolveCallerMembership(env, {
      uid: 'uid_student_01',
      email: 'student@example.com',
      emailVerified: true,
      idToken: 'tok_student',
      signInProvider: 'custom',
      deviceSessionId: 'ds_student_session_01',
      deviceAuthProvider: 'google.com',
    });
    assert.equal(student.isAdmin, false);
  } finally {
    globalThis.fetch = prevFetch;
  }

  // Verify /api/membership/status only returns adminReauthRequired when verified admin email lacks isAdmin
  const workerIdx = fs.readFileSync(new URL('../worker/index.ts', import.meta.url), 'utf8');
  const statusStart = workerIdx.indexOf("app.get('/api/membership/status'");
  const statusBlock = workerIdx.slice(statusStart, workerIdx.indexOf("app.post('/api/upload'", statusStart));
  assert.ok(statusBlock.includes('evaluateGoogleAdminAuth(c.env, caller)'));
  assert.ok(statusBlock.includes("adminEval.reason === 'google_provider_required'"));
  assert.ok(statusBlock.includes('!membership.isAdmin'));
  assert.ok(statusBlock.includes('...(adminReauthRequired ? { adminReauthRequired: true } : {})'));
  assert.ok(statusBlock.includes('...(adminAuthReason ? { adminAuthReason } : {})'));
});

test('AppContext and AdminDashboardPage surface diagnosable auth/admin errors without weakening access gates', () => {
  const appCtx = fs.readFileSync(new URL('../src/context/AppContext.tsx', import.meta.url), 'utf8');
  const adminSrc = fs.readFileSync(new URL('../src/pages/AdminDashboardPage.tsx', import.meta.url), 'utf8');

  // AppContext error state & authoritative session propagation
  assert.ok(appCtx.includes('export interface AuthStatusErrorState'));
  assert.ok(appCtx.includes('authStatusError'));
  assert.ok(appCtx.includes('adminDataError'));
  assert.ok(appCtx.includes('retryAuthStatusSync'));
  assert.ok(appCtx.includes('boundClaimSessionId'));
  assert.ok(appCtx.includes("DEVICE_SESSION_INACTIVE"));
  assert.ok(appCtx.includes('GOOGLE_REAUTH_REQUIRED'));
  assert.ok(appCtx.includes('EMAIL_NOT_VERIFIED'));
  assert.ok(appCtx.includes('INVALID_STATUS_RESPONSE'));
  assert.ok(appCtx.includes("'X-Device-Session-Id': effectiveSessionId"));
  // Admin check must never be weakened to bypass emailVerified or server isAdmin
  assert.ok(appCtx.includes('Boolean(effectiveEmailVerified && statusPayload?.isAdmin)'));

  // AdminDashboardPage renders diagnosable alert banners for both authStatusError and adminDataError
  assert.ok(adminSrc.includes('authStatusError'));
  assert.ok(adminSrc.includes('adminDataError'));
  assert.ok(adminSrc.includes('Retry verification'));
  assert.ok(adminSrc.includes('Sign out &amp; sign in with Google'));
  assert.ok(adminSrc.includes('refreshUserAndAdminData'));
  assert.ok(adminSrc.includes('role="alert"'));
});



