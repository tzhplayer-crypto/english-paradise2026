import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { Hono } from 'hono';
import { generateKeyPair, exportPKCS8 } from 'jose';
import { CfoStateDurableObject } from '../worker/cfoStateDO.ts';
import {
  generateOtpChallengeId,
  generateOtpSalt,
  generateSecureSixDigitOtp,
  hashOtpCode,
  normalizeAndValidateGmail,
  registerOtpRoutes,
} from '../worker/otpRoutes.ts';

function createOtpMockDurableObject() {
  const rateLimits = new Map();
  const challenges = new Map();
  const deviceSessions = new Map();

  const sql = {
    exec(query, ...params) {
      const q = query.trim();
      if (q.startsWith('CREATE TABLE') || q.startsWith('CREATE INDEX')) {
        return { toArray: () => [] };
      }
      if (
        q.startsWith('DELETE FROM nonces') ||
        q.startsWith('DELETE FROM processed_txs') ||
        q.startsWith('DELETE FROM cfo_sent') ||
        q.startsWith('DELETE FROM kv_state') ||
        q.startsWith('DELETE FROM inflight_locks')
      ) {
        return { toArray: () => [] };
      }
      if (q.startsWith('DELETE FROM rate_limits WHERE reset_at <=')) {
        const [now] = params;
        for (const [k, v] of rateLimits.entries()) {
          if (v.reset_at <= now) rateLimits.delete(k);
        }
        return { toArray: () => [] };
      }
      if (q.startsWith('DELETE FROM otp_challenges WHERE expires_at <=')) {
        const [now] = params;
        for (const [k, v] of challenges.entries()) {
          if (v.expires_at <= now) challenges.delete(k);
        }
        return { toArray: () => [] };
      }
      if (q.startsWith('SELECT count, reset_at, last_at FROM rate_limits WHERE bucket = ?')) {
        const [bucket] = params;
        const r = rateLimits.get(bucket);
        return { toArray: () => (r ? [{ ...r }] : []) };
      }
      if (q.startsWith('INSERT OR REPLACE INTO rate_limits')) {
        const [bucket, count, reset_at, last_at] = params;
        rateLimits.set(bucket, { bucket, count, reset_at, last_at });
        return { toArray: () => [] };
      }
      if (q.startsWith('UPDATE rate_limits SET count = ?, last_at = ? WHERE bucket = ?')) {
        const [count, last_at, bucket] = params;
        const r = rateLimits.get(bucket);
        if (r) Object.assign(r, { count, last_at });
        return { toArray: () => [] };
      }
      if (q.startsWith('DELETE FROM rate_limits WHERE bucket = ?')) {
        rateLimits.delete(params[0]);
        return { toArray: () => [] };
      }
      if (q.startsWith('UPDATE otp_challenges SET status = ? WHERE canonical_email = ? AND purpose = ? AND status = ?')) {
        const [nextStatus, canonicalEmail, purpose, whereStatus] = params;
        for (const r of challenges.values()) {
          if (r.canonical_email === canonicalEmail && r.purpose === purpose && r.status === whereStatus) {
            r.status = nextStatus;
          }
        }
        return { toArray: () => [] };
      }
      if (q.startsWith('INSERT INTO otp_challenges')) {
        const [challenge_id, canonical_email, purpose, otp_salt, otp_hash, max_attempts, status, is_decoy, created_at, expires_at] = params;
        challenges.set(challenge_id, {
          challenge_id,
          canonical_email,
          purpose,
          otp_salt,
          otp_hash,
          attempts: 0,
          max_attempts,
          status,
          is_decoy,
          created_at,
          expires_at,
          consumed_at: null,
        });
        return { toArray: () => [] };
      }
      if (q.startsWith('SELECT status FROM otp_challenges WHERE challenge_id = ? AND canonical_email = ? AND purpose = ?')) {
        const [cid, email, purpose] = params;
        const r = challenges.get(cid);
        return {
          toArray: () =>
            r && r.canonical_email === email && r.purpose === purpose ? [{ status: r.status }] : [],
        };
      }
      if (q.startsWith('DELETE FROM otp_challenges WHERE challenge_id = ? AND canonical_email = ? AND purpose = ? AND status = ?')) {
        const [cid, email, purpose, status] = params;
        const r = challenges.get(cid);
        if (r && r.canonical_email === email && r.purpose === purpose && r.status === status) {
          challenges.delete(cid);
        }
        return { toArray: () => [] };
      }
      if (q.startsWith('SELECT challenge_id, canonical_email, purpose, otp_salt, otp_hash, attempts, max_attempts, status, is_decoy, expires_at FROM otp_challenges')) {
        const [cid, email, purpose] = params;
        const r = challenges.get(cid);
        return {
          toArray: () =>
            r && r.canonical_email === email && r.purpose === purpose ? [{ ...r }] : [],
        };
      }
      if (q.startsWith('SELECT attempts, max_attempts, status, expires_at FROM otp_challenges')) {
        const [cid, email, purpose] = params;
        const r = challenges.get(cid);
        return {
          toArray: () =>
            r && r.canonical_email === email && r.purpose === purpose
              ? [{ attempts: r.attempts, max_attempts: r.max_attempts, status: r.status, expires_at: r.expires_at }]
              : [],
        };
      }
      if (q.startsWith('UPDATE otp_challenges SET status = ? WHERE challenge_id = ? AND status = ?')) {
        const [nextStatus, cid, whereStatus] = params;
        const r = challenges.get(cid);
        if (r && r.status === whereStatus) r.status = nextStatus;
        return { toArray: () => [] };
      }
      if (q.startsWith('UPDATE otp_challenges SET attempts = ?, status = ? WHERE challenge_id = ? AND status = ?')) {
        const [attempts, nextStatus, cid, whereStatus] = params;
        const r = challenges.get(cid);
        if (r && r.status === whereStatus) {
          r.attempts = attempts;
          r.status = nextStatus;
        }
        return { toArray: () => [] };
      }
      if (q.startsWith('UPDATE otp_challenges SET status = ?, consumed_at = ? WHERE challenge_id = ? AND status = ?')) {
        const [nextStatus, consumed_at, cid, whereStatus] = params;
        const r = challenges.get(cid);
        if (r && r.status === whereStatus) {
          r.status = nextStatus;
          r.consumed_at = consumed_at;
        }
        return { toArray: () => [] };
      }
      // Minimal device_sessions support for /api/auth/otp/verify device binding
      if (q.startsWith('SELECT session_id, user_id, device_name')) {
        if (q.includes('WHERE session_id = ?')) {
          const r = deviceSessions.get(params[0]);
          return { toArray: () => (r ? [{ ...r }] : []) };
        }
        if (q.includes('WHERE user_id = ? AND status = ?')) {
          const [uid, status] = params;
          return {
            toArray: () =>
              Array.from(deviceSessions.values()).filter(
                (r) => r.user_id === uid && r.status === status
              ),
          };
        }
      }
      if (q.startsWith('INSERT INTO device_sessions')) {
        const [session_id, user_id, device_name, device_type, browser_name, status, push_subscription_id, created_at, last_active_at] = params;
        deviceSessions.set(session_id, {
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
      if (q.startsWith('UPDATE device_sessions SET status = ?, revoked_at = ?, revoked_by_session_id = ?')) {
        const [status, revoked_at, revoked_by_session_id, sid, uid] = params;
        const r = deviceSessions.get(sid);
        if (r && r.user_id === uid) {
          Object.assign(r, { status, revoked_at, revoked_by_session_id });
        }
        return { toArray: () => [] };
      }
      if (q.startsWith('SELECT COUNT(*) AS cnt FROM device_sessions WHERE user_id = ?')) {
        const [uid] = params;
        const cnt = Array.from(deviceSessions.values()).filter((r) => r.user_id === uid).length;
        return { toArray: () => [{ cnt }] };
      }
      // Generic KV store support (for Gmail token store)
      if (q.startsWith('SELECT value_json, expires_at FROM kv_state')) {
        return { toArray: () => [] };
      }
      if (q.startsWith('INSERT OR REPLACE INTO kv_state') || q.startsWith('DELETE FROM kv_state')) {
        return { toArray: () => [] };
      }
      throw new Error(`Unhandled SQL in OTP mock DO: ${q}`);
    },
  };

  return {
    doObj: new CfoStateDurableObject({ storage: { sql } }),
    challenges,
    rateLimits,
    deviceSessions,
  };
}

async function createTestServiceAccountJson() {
  const { privateKey } = await generateKeyPair('RS256', { extractable: true });
  const pem = await exportPKCS8(privateKey);
  return JSON.stringify({
    client_email: 'firebase-adminsdk-test@gen-lang-client-0307998828.iam.gserviceaccount.com',
    private_key: pem,
    project_id: 'gen-lang-client-0307998828',
  });
}

function makeEnv(doObj, saJson, overrides = {}) {
  return {
    CFO_STATE: {
      idFromName: () => 'global',
      get: () => ({ fetch: (url, init) => doObj.fetch(new Request(url, init)) }),
    },
    FIREBASE_PROJECT_ID: 'gen-lang-client-0307998828',
    FIREBASE_FIRESTORE_DATABASE_ID: 'ai-studio-47e56bec-009f-4b38-90d4-91910b935708',
    FIREBASE_SERVICE_ACCOUNT_JSON: saJson,
    ADMIN_EMAIL: 'tzhplayer6@gmail.com',
    GMAIL_CLIENT_ID: 'test-client-id',
    GMAIL_CLIENT_SECRET: 'test-client-secret',
    GMAIL_REFRESH_TOKEN: 'test-refresh-token',
    ...overrides,
  };
}

function extractOtpFromGmailBody(bodyJson) {
  const raw = bodyJson?.raw;
  if (!raw) return null;
  const b64 = raw.replace(/-/g, '+').replace(/_/g, '/');
  const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
  const decodedMime = Buffer.from(padded, 'base64').toString('utf8');
  // Decode base64 text/plain section
  const match = decodedMime.match(/Content-Type: text\/plain; charset="UTF-8"\r\nContent-Transfer-Encoding: base64\r\n\r\n([\s\S]*?)\r\n\r\n--/);
  if (!match) return null;
  const plainText = Buffer.from(match[1].replace(/\r\n/g, ''), 'base64').toString('utf8');
  const codeMatch = plainText.match(/\b(\d{6})\b/);
  return codeMatch ? codeMatch[1] : null;
}

test('Gmail normalization canonicalizes dot/+tag/googlemail aliases and rejects invalid domains', () => {
  const a = normalizeAndValidateGmail('  John.Doe+signup@GoogleMail.COM ');
  const b = normalizeAndValidateGmail('johndoe@gmail.com');
  assert.ok(a && b);
  assert.equal(a.canonicalEmail, 'johndoe@gmail.com');
  assert.equal(b.canonicalEmail, 'johndoe@gmail.com');
  assert.equal(a.deliveryEmail, 'john.doe+signup@googlemail.com');
  assert.ok(a.maskedEmail.includes('***'));

  assert.equal(normalizeAndValidateGmail('user@yahoo.com'), null);
  assert.equal(normalizeAndValidateGmail('user@outlook.com'), null);
  assert.equal(normalizeAndValidateGmail('bad..dots@gmail.com'), null);
  assert.equal(normalizeAndValidateGmail('bad\r\nemail@gmail.com'), null);
  assert.equal(normalizeAndValidateGmail('not-an-email'), null);
});

test('OTP generation is 6-digit numeric and salted hash never matches plaintext OTP', async () => {
  const seen = new Set();
  for (let i = 0; i < 40; i += 1) {
    const code = generateSecureSixDigitOtp();
    assert.match(code, /^\d{6}$/);
    seen.add(code);
  }
  assert.ok(seen.size >= 35);

  const cid = generateOtpChallengeId();
  const salt = generateOtpSalt();
  const h1 = await hashOtpCode({
    salt,
    challengeId: cid,
    canonicalEmail: 'alice@gmail.com',
    purpose: 'register',
    otp: '123456',
  });
  const h2 = await hashOtpCode({
    salt,
    challengeId: cid,
    canonicalEmail: 'alice@gmail.com',
    purpose: 'register',
    otp: '123456',
  });
  const h3 = await hashOtpCode({
    salt: generateOtpSalt(),
    challengeId: cid,
    canonicalEmail: 'alice@gmail.com',
    purpose: 'register',
    otp: '123456',
  });
  assert.equal(h1, h2);
  assert.notEqual(h1, h3);
  assert.notEqual(h1, '123456');
  assert.match(h1, /^[a-f0-9]{64}$/);
});

test('End-to-end Gmail OTP flow: send, anti-enumeration, verify, device binding, reuse, concurrent verify, expiry, lockout, cooldown, rate limit, and delivery rollback', async () => {
  const { doObj, challenges, deviceSessions } = createOtpMockDurableObject();
  const saJson = await createTestServiceAccountJson();
  const env = makeEnv(doObj, saJson);

  const app = new Hono();
  registerOtpRoutes(app);

  const prevFetch = globalThis.fetch;
  let existingUsers = new Set(['existing@gmail.com']);
  let sentEmails = [];
  let failGmailSend = false;
  let identityCreateCalls = [];
  let firestoreCommitCalls = [];
  let nextCreateStatus = 200;
  let nextCreateError = '';

  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    if (url.includes('oauth2.googleapis.com/token')) {
      return new Response(JSON.stringify({ access_token: 'mock_google_tok', expires_in: 3600 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('gmail.googleapis.com/gmail/v1/users/me/profile')) {
      return new Response(JSON.stringify({ emailAddress: 'tzhplayer6@gmail.com' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('gmail.googleapis.com/gmail/v1/users/me/messages/send')) {
      if (failGmailSend) {
        return new Response(JSON.stringify({ error: { message: 'Temporary Gmail outage' } }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      const parsed = JSON.parse(String(init.body || '{}'));
      sentEmails.push({
        raw: parsed.raw,
        otp: extractOtpFromGmailBody(parsed),
      });
      return new Response(JSON.stringify({ id: `gmail_msg_${sentEmails.length}` }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('identitytoolkit.googleapis.com') && url.endsWith('/accounts:lookup')) {
      const parsed = JSON.parse(String(init.body || '{}'));
      const queried = parsed.email?.[0] || '';
      if (existingUsers.has(queried)) {
        return new Response(
          JSON.stringify({ users: [{ localId: 'uid_existing', emailVerified: true }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ users: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('identitytoolkit.googleapis.com') && url.endsWith('/accounts')) {
      const parsed = JSON.parse(String(init.body || '{}'));
      identityCreateCalls.push(parsed);
      if (nextCreateStatus !== 200) {
        return new Response(
          JSON.stringify({ error: { message: nextCreateError || 'EMAIL_EXISTS' } }),
          { status: nextCreateStatus, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          localId: `uid_new_${identityCreateCalls.length}`,
          email: parsed.email,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('firestore.googleapis.com') && url.includes(':commit')) {
      firestoreCommitCalls.push(JSON.parse(String(init.body || '{}')));
      return new Response(JSON.stringify({ writeResults: [{}] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response('{}', { status: 404 });
  };

  try {
    // 1. Unconfigured Gmail fails honestly with 503 EMAIL_DELIVERY_UNAVAILABLE
    const unconfRes = await app.fetch(
      new Request('http://localhost/api/auth/otp/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '1.1.1.1' },
        body: JSON.stringify({ email: 'student1@gmail.com', language: 'en' }),
      }),
      makeEnv(doObj, saJson, { GMAIL_REFRESH_TOKEN: '' })
    );
    assert.equal(unconfRes.status, 503);
    assert.equal((await unconfRes.json()).code, 'EMAIL_DELIVERY_UNAVAILABLE');

    // 2. Gmail delivery failure rolls back challenge & cooldown cleanly
    failGmailSend = true;
    const failRes = await app.fetch(
      new Request('http://localhost/api/auth/otp/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '1.1.1.2' },
        body: JSON.stringify({ email: 'retryuser@gmail.com', language: 'en' }),
      }),
      env
    );
    assert.equal(failRes.status, 503);
    assert.equal((await failRes.json()).code, 'EMAIL_DELIVERY_FAILED');
    assert.equal(challenges.size, 0);
    failGmailSend = false;

    // 3. Immediately retrying after rollback succeeds (cooldown was cleared)
    const req1 = await app.fetch(
      new Request('http://localhost/api/auth/otp/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '1.1.1.2' },
        body: JSON.stringify({ email: 'retryuser@gmail.com', language: 'en' }),
      }),
      env
    );
    assert.equal(req1.status, 200);
    const req1Json = await req1.json();
    assert.equal(req1Json.ok, true);
    assert.equal(req1Json.expiresInSeconds, 300);
    assert.equal(req1Json.resendCooldownSeconds, 60);
    assert.equal('otp' in req1Json, false);
    const otp1 = sentEmails[0].otp;
    assert.match(otp1, /^\d{6}$/);
    // Stored hash must NEVER equal plaintext OTP
    const stored1 = challenges.get(req1Json.challengeId);
    assert.ok(stored1);
    assert.notEqual(stored1.otp_hash, otp1);
    assert.equal(JSON.stringify(stored1).includes(otp1), false);

    // 4. Resend cooldown enforced for canonical dot/+tag alias
    const cdRes = await app.fetch(
      new Request('http://localhost/api/auth/otp/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '1.1.1.3' },
        body: JSON.stringify({ email: 'retry.user+alias@gmail.com', language: 'en' }),
      }),
      env
    );
    assert.equal(cdRes.status, 429);
    assert.equal((await cdRes.json()).code, 'OTP_RESEND_COOLDOWN');

    // 5. Anti-enumeration: existing email & admin email return identical 200 shape with NO OTP code emailed
    const prevSentCount = sentEmails.length;
    const existRes = await app.fetch(
      new Request('http://localhost/api/auth/otp/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '2.2.2.1' },
        body: JSON.stringify({ email: 'existing@gmail.com', language: 'en' }),
      }),
      env
    );
    assert.equal(existRes.status, 200);
    const existJson = await existRes.json();
    assert.equal(existJson.ok, true);
    assert.equal(sentEmails.length, prevSentCount + 1);
    assert.equal(sentEmails[sentEmails.length - 1].otp, null);
    assert.equal(challenges.get(existJson.challengeId).is_decoy, 1);

    const adminAttemptRes = await app.fetch(
      new Request('http://localhost/api/auth/otp/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '2.2.2.2' },
        body: JSON.stringify({ email: 'tzhplayer6@gmail.com', language: 'en' }),
      }),
      env
    );
    assert.equal(adminAttemptRes.status, 200);
    const adminAttemptJson = await adminAttemptRes.json();
    assert.equal(challenges.get(adminAttemptJson.challengeId).is_decoy, 1);

    // 6. Direct API bypass without valid challenge never calls Firebase create user
    const bypassRes = await app.fetch(
      new Request('http://localhost/api/auth/otp/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '3.3.3.1' },
        body: JSON.stringify({
          challengeId: 'otpc_00000000000000000000000000000000',
          email: 'attacker@gmail.com',
          otp: '123456',
          displayName: 'Attacker',
          password: 'password123',
        }),
      }),
      env
    );
    assert.equal(bypassRes.status, 400);
    assert.equal(identityCreateCalls.length, 0);

    // 7. Concurrent verify requests with the exact same correct OTP -> strictly 1 succeeds, 1 gets OTP_ALREADY_USED
    const sid = 'ds_otp_device_session_0123456789';
    const sidB = 'ds_otp_device_session_9876543210';
    const [vA, vB] = await Promise.all([
      app.fetch(
        new Request('http://localhost/api/auth/otp/verify', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'cf-connecting-ip': '4.4.4.1',
            'X-Device-Session-Id': sid,
          },
          body: JSON.stringify({
            challengeId: req1Json.challengeId,
            email: 'retryuser@gmail.com',
            otp: otp1,
            displayName: 'Retry Student',
            password: 'strongpassword',
            deviceSessionId: sid,
            deviceName: 'Mac · Chrome',
            deviceType: 'desktop',
            browserName: 'Chrome',
          }),
        }),
        env
      ),
      app.fetch(
        new Request('http://localhost/api/auth/otp/verify', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'cf-connecting-ip': '4.4.4.2',
            'X-Device-Session-Id': sidB,
          },
          body: JSON.stringify({
            challengeId: req1Json.challengeId,
            email: 'retryuser@gmail.com',
            otp: otp1,
            displayName: 'Retry Student',
            password: 'strongpassword',
            deviceSessionId: sidB,
            deviceName: 'Phone · Safari',
            deviceType: 'mobile',
            browserName: 'Safari',
          }),
        }),
        env
      ),
    ]);
    const statuses = [vA.status, vB.status].sort();
    assert.deepEqual(statuses, [200, 409]);
    const successRes = vA.status === 200 ? vA : vB;
    const reuseRes = vA.status === 409 ? vA : vB;
    const successJson = await successRes.json();
    assert.equal(successJson.emailVerified, true);
    assert.equal(identityCreateCalls.length, 1);
    assert.equal(identityCreateCalls[0].emailVerified, true);
    assert.ok(successJson.deviceSessionId);
    assert.ok(successJson.customToken);
    assert.ok(deviceSessions.has(successJson.deviceSessionId));
    assert.ok(firestoreCommitCalls.length >= 1);
    assert.equal((await reuseRes.json()).code, 'OTP_ALREADY_USED');

    // 8. Max 5 wrong attempts locks the challenge
    const reqLock = await (
      await app.fetch(
        new Request('http://localhost/api/auth/otp/request', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '5.5.5.1' },
          body: JSON.stringify({ email: 'locktest@gmail.com', language: 'en' }),
        }),
        env
      )
    ).json();
    const lockOtp = sentEmails[sentEmails.length - 1].otp;
    const wrongOtp = lockOtp === '000000' ? '999999' : '000000';
    for (let i = 1; i <= 4; i += 1) {
      const wRes = await app.fetch(
        new Request('http://localhost/api/auth/otp/verify', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '5.5.5.2' },
          body: JSON.stringify({
            challengeId: reqLock.challengeId,
            email: 'locktest@gmail.com',
            otp: wrongOtp,
            displayName: 'Lock Test',
            password: 'password123',
            deviceSessionId: 'ds_lock_test_000011112222',
          }),
        }),
        env
      );
      assert.equal(wRes.status, 400);
      assert.equal((await wRes.json()).attemptsRemaining, 5 - i);
    }
    const fifthRes = await app.fetch(
      new Request('http://localhost/api/auth/otp/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '5.5.5.2' },
        body: JSON.stringify({
          challengeId: reqLock.challengeId,
          email: 'locktest@gmail.com',
          otp: wrongOtp,
          displayName: 'Lock Test',
          password: 'password123',
          deviceSessionId: 'ds_lock_test_000011112222',
        }),
      }),
      env
    );
    assert.equal(fifthRes.status, 429);
    assert.equal((await fifthRes.json()).code, 'OTP_MAX_ATTEMPTS');

    // Even correct OTP is now rejected once locked
    const afterLockRes = await app.fetch(
      new Request('http://localhost/api/auth/otp/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '5.5.5.2' },
        body: JSON.stringify({
          challengeId: reqLock.challengeId,
          email: 'locktest@gmail.com',
          otp: lockOtp,
          displayName: 'Lock Test',
          password: 'password123',
          deviceSessionId: 'ds_lock_test_000011112222',
        }),
      }),
      env
    );
    assert.equal(afterLockRes.status, 429);
    assert.equal((await afterLockRes.json()).code, 'OTP_MAX_ATTEMPTS');

    // 9. Expired OTP rejected with 410 OTP_EXPIRED
    const reqExp = await (
      await app.fetch(
        new Request('http://localhost/api/auth/otp/request', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '6.6.6.1' },
          body: JSON.stringify({ email: 'exptest@gmail.com', language: 'my' }),
        }),
        env
      )
    ).json();
    const expOtp = sentEmails[sentEmails.length - 1].otp;
    challenges.get(reqExp.challengeId).expires_at = Date.now() - 1000;
    const expRes = await app.fetch(
      new Request('http://localhost/api/auth/otp/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '6.6.6.2' },
        body: JSON.stringify({
          challengeId: reqExp.challengeId,
          email: 'exptest@gmail.com',
          otp: expOtp,
          displayName: 'Exp Test',
          password: 'password123',
          deviceSessionId: 'ds_exp_test_000011112222',
        }),
      }),
      env
    );
    assert.equal(expRes.status, 410);
    assert.equal((await expRes.json()).code, 'OTP_EXPIRED');

    // 10. Duplicate account race on Firebase create returns 409 EMAIL_EXISTS
    const reqDup = await (
      await app.fetch(
        new Request('http://localhost/api/auth/otp/request', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '7.7.7.1' },
          body: JSON.stringify({ email: 'duprace@gmail.com', language: 'en' }),
        }),
        env
      )
    ).json();
    const dupOtp = sentEmails[sentEmails.length - 1].otp;
    nextCreateStatus = 400;
    nextCreateError = 'EMAIL_EXISTS';
    const dupRes = await app.fetch(
      new Request('http://localhost/api/auth/otp/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '7.7.7.2' },
        body: JSON.stringify({
          challengeId: reqDup.challengeId,
          email: 'duprace@gmail.com',
          otp: dupOtp,
          displayName: 'Dup User',
          password: 'password123',
          deviceSessionId: 'ds_dup_test_000011112222',
        }),
      }),
      env
    );
    assert.equal(dupRes.status, 409);
    assert.equal((await dupRes.json()).code, 'EMAIL_EXISTS');
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test('OTP fail-closed & rollback: lookup unavailable, missing deviceSessionId, create failure, DO failure, Firestore sync failure, and custom token failure', async () => {
  const { doObj, challenges, deviceSessions } = createOtpMockDurableObject();
  const saJson = await createTestServiceAccountJson();
  const app = new Hono();
  registerOtpRoutes(app);

  const prevFetch = globalThis.fetch;
  let lookupStatus = 200;
  let createStatus = 200;
  let createError = '';
  let firestoreCommitOk = true;
  let sentCount = 0;
  let lastOtp = '';
  let deletedUids = [];
  let createdCount = 0;
  let firestoreCommits = 0;

  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    if (url.includes('oauth2.googleapis.com/token')) {
      return Response.json({ access_token: 'mock_tok', expires_in: 3600 });
    }
    if (url.includes('gmail.googleapis.com/gmail/v1/users/me/profile')) {
      return Response.json({ emailAddress: 'tzhplayer6@gmail.com' });
    }
    if (url.includes('gmail.googleapis.com/gmail/v1/users/me/messages/send')) {
      sentCount += 1;
      const parsed = JSON.parse(String(init.body || '{}'));
      lastOtp = extractOtpFromGmailBody(parsed);
      return Response.json({ id: `msg_${sentCount}` });
    }
    if (url.includes('identitytoolkit.googleapis.com') && url.endsWith('/accounts:lookup')) {
      if (lookupStatus !== 200) {
        return Response.json({ error: { message: 'PERMISSION_DENIED' } }, { status: lookupStatus });
      }
      return Response.json({ users: [] });
    }
    if (url.includes('identitytoolkit.googleapis.com') && url.endsWith('/accounts:delete')) {
      const parsed = JSON.parse(String(init.body || '{}'));
      deletedUids.push(parsed.localId);
      return Response.json({});
    }
    if (url.includes('identitytoolkit.googleapis.com') && url.endsWith('/accounts')) {
      createdCount += 1;
      if (createStatus !== 200) {
        return Response.json({ error: { message: createError || 'INTERNAL_ERROR' } }, { status: createStatus });
      }
      const parsed = JSON.parse(String(init.body || '{}'));
      return Response.json({ localId: `uid_rb_${createdCount}`, email: parsed.email });
    }
    if (url.includes('firestore.googleapis.com') && url.includes(':commit')) {
      firestoreCommits += 1;
      if (!firestoreCommitOk) {
        return Response.json({ error: { message: 'Firestore unavailable' } }, { status: 503 });
      }
      return Response.json({ writeResults: [{}] });
    }
    return new Response('{}', { status: 404 });
  };

  try {
    const env = makeEnv(doObj, saJson);

    // 1. Firebase lookup unavailable -> 503 REGISTRATION_SERVICE_UNAVAILABLE, no challenge issued, no email sent
    lookupStatus = 403;
    const unavailRes = await app.fetch(
      new Request('http://localhost/api/auth/otp/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '10.0.0.1' },
        body: JSON.stringify({ email: 'lookupdown@gmail.com', language: 'en' }),
      }),
      env
    );
    assert.equal(unavailRes.status, 503);
    assert.equal((await unavailRes.json()).code, 'REGISTRATION_SERVICE_UNAVAILABLE');
    assert.equal(challenges.size, 0);
    assert.equal(sentCount, 0);
    lookupStatus = 200;

    // 2. Canonical dot-variant lookup unavailable on /request -> also fails closed 503
    let lookupCalls = 0;
    const baseFetch = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      const url = String(input);
      if (url.includes('accounts:lookup')) {
        lookupCalls += 1;
        if (lookupCalls === 2) {
          return Response.json({ error: { message: 'BACKEND_ERROR' } }, { status: 503 });
        }
        return Response.json({ users: [] });
      }
      return baseFetch(input, init);
    };
    const canonUnavailRes = await app.fetch(
      new Request('http://localhost/api/auth/otp/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '10.0.0.2' },
        body: JSON.stringify({ email: 'can.on+tag@gmail.com', language: 'en' }),
      }),
      env
    );
    assert.equal(canonUnavailRes.status, 503);
    assert.equal((await canonUnavailRes.json()).code, 'REGISTRATION_SERVICE_UNAVAILABLE');
    assert.equal(sentCount, 0);
    globalThis.fetch = baseFetch;

    // Helper to issue a fresh OTP challenge
    const issueFor = async (email, ip) => {
      const res = await app.fetch(
        new Request('http://localhost/api/auth/otp/request', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': ip },
          body: JSON.stringify({ email, language: 'en' }),
        }),
        env
      );
      assert.equal(res.status, 200);
      const data = await res.json();
      return { challengeId: data.challengeId, otp: lastOtp };
    };

    // 3. Missing / mismatched deviceSessionId rejected BEFORE consuming OTP
    const cMiss = await issueFor('missingds@gmail.com', '10.0.1.1');
    const missRes = await app.fetch(
      new Request('http://localhost/api/auth/otp/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '10.0.1.2' },
        body: JSON.stringify({
          challengeId: cMiss.challengeId,
          email: 'missingds@gmail.com',
          otp: cMiss.otp,
          displayName: 'Missing DS',
          password: 'password123',
        }),
      }),
      env
    );
    assert.equal(missRes.status, 400);
    assert.equal((await missRes.json()).code, 'DEVICE_SESSION_REQUIRED');
    assert.equal(challenges.get(cMiss.challengeId).status, 'pending');

    const mismatchRes = await app.fetch(
      new Request('http://localhost/api/auth/otp/verify', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'cf-connecting-ip': '10.0.1.2',
          'X-Device-Session-Id': 'ds_header_aaa_111122223333',
        },
        body: JSON.stringify({
          challengeId: cMiss.challengeId,
          email: 'missingds@gmail.com',
          otp: cMiss.otp,
          displayName: 'Missing DS',
          password: 'password123',
          deviceSessionId: 'ds_body_bbb_444455556666',
        }),
      }),
      env
    );
    assert.equal(mismatchRes.status, 403);
    assert.equal((await mismatchRes.json()).code, 'DEVICE_SESSION_MISMATCH');
    assert.equal(challenges.get(cMiss.challengeId).status, 'pending');

    // 4. Firebase account creation failure returns 502 and OTP cannot be reused
    const cCreateFail = await issueFor('createfail@gmail.com', '10.0.2.1');
    createStatus = 500;
    createError = 'INTERNAL_ERROR';
    const cfRes = await app.fetch(
      new Request('http://localhost/api/auth/otp/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '10.0.2.2' },
        body: JSON.stringify({
          challengeId: cCreateFail.challengeId,
          email: 'createfail@gmail.com',
          otp: cCreateFail.otp,
          displayName: 'Create Fail',
          password: 'password123',
          deviceSessionId: 'ds_create_fail_11112222',
        }),
      }),
      env
    );
    assert.equal(cfRes.status, 502);
    assert.equal((await cfRes.json()).code, 'ACCOUNT_CREATION_FAILED');
    assert.equal(challenges.get(cCreateFail.challengeId).status, 'consumed');
    createStatus = 200;

    // 5. Device DO registration failure deletes ONLY newly created UID and returns 503 DEVICE_REGISTRATION_FAILED
    const cDoFail = await issueFor('dofail@gmail.com', '10.0.3.1');
    const doFailEnv = makeEnv(
      {
        fetch: (req) => {
          if (new URL(req.url).pathname === '/device/register') {
            return Promise.resolve(Response.json({ ok: false, error: 'DO write failed' }, { status: 500 }));
          }
          return doObj.fetch(req);
        },
      },
      saJson
    );
    deletedUids = [];
    const doFailRes = await app.fetch(
      new Request('http://localhost/api/auth/otp/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '10.0.3.2' },
        body: JSON.stringify({
          challengeId: cDoFail.challengeId,
          email: 'dofail@gmail.com',
          otp: cDoFail.otp,
          displayName: 'DO Fail',
          password: 'password123',
          deviceSessionId: 'ds_do_fail_111122223333',
        }),
      }),
      doFailEnv
    );
    assert.equal(doFailRes.status, 503);
    assert.equal((await doFailRes.json()).code, 'DEVICE_REGISTRATION_FAILED');
    assert.equal(deletedUids.length, 1);

    // 6. Firestore device-session sync failure revokes DO session, deletes newly created UID, returns 502 DEVICE_SYNC_FAILED
    const cSyncFail = await issueFor('syncfail@gmail.com', '10.0.4.1');
    firestoreCommitOk = false;
    deletedUids = [];
    const syncSid = 'ds_sync_fail_111122223333';
    const syncFailRes = await app.fetch(
      new Request('http://localhost/api/auth/otp/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '10.0.4.2' },
        body: JSON.stringify({
          challengeId: cSyncFail.challengeId,
          email: 'syncfail@gmail.com',
          otp: cSyncFail.otp,
          displayName: 'Sync Fail',
          password: 'password123',
          deviceSessionId: syncSid,
        }),
      }),
      env
    );
    assert.equal(syncFailRes.status, 502);
    assert.equal((await syncFailRes.json()).code, 'DEVICE_SYNC_FAILED');
    assert.equal(deviceSessions.get(syncSid)?.status, 'revoked');
    assert.equal(deletedUids.length, 1);
    firestoreCommitOk = true;

    // 7. Custom token minting failure revokes DO session, syncs revoked doc to Firestore, deletes newly created UID, returns 502 CUSTOM_TOKEN_FAILED
    const cTokFail = await issueFor('tokfail@gmail.com', '10.0.5.1');
    deletedUids = [];
    firestoreCommits = 0;
    const tokSid = 'ds_tok_fail_111122223333';
    const origImportKey = crypto.subtle.importKey.bind(crypto.subtle);
    let importCalls = 0;
    crypto.subtle.importKey = async (...args) => {
      importCalls += 1;
      // Service account access tokens are cached; the next importKey call inside mintFirebaseCustomToken fails
      if (importCalls >= 1) {
        throw new Error('Simulated signing key failure');
      }
      return origImportKey(...args);
    };
    try {
      const tokFailRes = await app.fetch(
        new Request('http://localhost/api/auth/otp/verify', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '10.0.5.2' },
          body: JSON.stringify({
            challengeId: cTokFail.challengeId,
            email: 'tokfail@gmail.com',
            otp: cTokFail.otp,
            displayName: 'Token Fail',
            password: 'password123',
            deviceSessionId: tokSid,
          }),
        }),
        env
      );
      assert.equal(tokFailRes.status, 502);
      assert.equal((await tokFailRes.json()).code, 'CUSTOM_TOKEN_FAILED');
      assert.equal(deviceSessions.get(tokSid)?.status, 'revoked');
      assert.ok(firestoreCommits >= 2);
      assert.equal(deletedUids.length, 1);
    } finally {
      crypto.subtle.importKey = origImportKey;
    }
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test('AuthModal, AppContext, and PushPromptModal preserve Google Sign-In, block direct unverified signup, and cover all push opt-in states', () => {
  const authModalSrc = fs.readFileSync(new URL('../src/components/AuthModal.tsx', import.meta.url), 'utf8');
  const appCtxSrc = fs.readFileSync(new URL('../src/context/AppContext.tsx', import.meta.url), 'utf8');
  const pushModalSrc = fs.readFileSync(new URL('../src/components/PushPromptModal.tsx', import.meta.url), 'utf8');
  const pushRoutesSrc = fs.readFileSync(new URL('../worker/pushRoutes.ts', import.meta.url), 'utf8');
  const enSrc = fs.readFileSync(new URL('../src/i18n/en.ts', import.meta.url), 'utf8');
  const mySrc = fs.readFileSync(new URL('../src/i18n/my.ts', import.meta.url), 'utf8');

  // Direct client-side unverified signup removed; Google Sign-In preserved
  assert.ok(!appCtxSrc.includes('createUserWithEmailAndPassword'));
  assert.ok(!authModalSrc.includes('createUserWithEmailAndPassword'));
  assert.ok(appCtxSrc.includes('signInWithGoogle'));
  assert.ok(authModalSrc.includes('handleGoogleSignIn'));
  assert.ok(authModalSrc.includes('requestRegistrationOtp'));
  assert.ok(authModalSrc.includes('verifyRegistrationOtpAndCreateAccount'));
  assert.ok(authModalSrc.includes('formatCountdownMMSS'));
  assert.ok(appCtxSrc.includes('completeOtpRegistration'));
  assert.ok(appCtxSrc.includes('newlyRegisteredUid'));
  const completeStart = appCtxSrc.indexOf('const completeOtpRegistration = useCallback(');
  const completeBody = appCtxSrc.slice(completeStart, completeStart + 800);
  assert.ok(!completeBody.includes('signInWithEmailAndPassword'), 'completeOtpRegistration must never fall back to unbound password login');
  const otpClientSrc = fs.readFileSync(new URL('../src/utils/otpAuthClient.ts', import.meta.url), 'utf8');
  assert.ok(otpClientSrc.includes('INCOMPLETE_REGISTRATION_RESPONSE'));

  // Push opt-in covers unsupported, default, granted, denied, existing sub, post-save verification, and cross-account ownership
  assert.ok(pushModalSrc.includes("view === 'unsupported'"));
  assert.ok(pushModalSrc.includes('pushPrompt.benefitLessons'));
  assert.ok(pushModalSrc.includes('pushPrompt.benefitFeedback'));
  assert.ok(pushModalSrc.includes('pushPrompt.benefitMembership'));
  assert.ok(pushModalSrc.includes('pushPrompt.deniedAccountSafe'));
  assert.ok(pushModalSrc.includes('fetchUserPushPreferences'));
  assert.ok(pushModalSrc.includes('subResult.subscriptionId'));
  assert.ok(pushModalSrc.includes("env.permission === 'granted'"));
  assert.ok(pushModalSrc.includes("env.permission === 'denied'"));
  assert.ok(pushModalSrc.includes('localSub && syncedOnBackend'));
  assert.ok(pushRoutesSrc.includes('PUSH_SUBSCRIPTION_OWNED_BY_ANOTHER_ACCOUNT'));

  // EN & MY translations exist for both OTP and new push states
  for (const key of [
    'auth.sendOtpBtn',
    'auth.otpTitle',
    'auth.verifyOtpBtn',
    'auth.resendCountdown',
    'auth.otpExpiresIn',
    'pushPrompt.unsupportedTitle',
    'pushPrompt.benefitLessons',
    'pushPrompt.deniedAccountSafe',
  ]) {
    assert.ok(enSrc.includes(`'${key}':`), `Missing EN key: ${key}`);
    assert.ok(mySrc.includes(`'${key}':`), `Missing MY key: ${key}`);
  }
});
