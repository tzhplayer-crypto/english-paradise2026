import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {
  evaluateGoogleAdminAuth as evaluateWorkerAdminAuth,
  isAuthorizedGoogleAdmin as isWorkerAuthorizedAdmin,
  getWorkerAdminEmail,
  normalizeAuthEmail as normalizeWorkerEmail,
} from '../worker/types.ts';
import {
  evaluateGoogleAdminAuth as evaluateServerAdminAuth,
  isAuthorizedGoogleAdmin as isServerAuthorizedAdmin,
  normalizeAuthEmail as normalizeServerEmail,
} from '../server/auth.ts';
import { resolveCallerMembership as resolveWorkerMembership } from '../worker/firestoreClient.ts';
import { resolveCallerMembership as resolveServerMembership } from '../server/firestoreRest.ts';

function withMockedFirestoreStudentProfile(profileDoc, fn) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (profileDoc && url.includes('/documents/users/')) {
      return new Response(
        JSON.stringify({
          name: `projects/test/databases/(default)/documents/users/${profileDoc.uid}`,
          fields: {
            uid: { stringValue: profileDoc.uid },
            email: { stringValue: profileDoc.email },
            role: { stringValue: profileDoc.role },
            membershipStatus: { stringValue: 'inactive' },
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response(JSON.stringify({ error: { status: 'NOT_FOUND', message: 'not found' } }), {
      status: 404,
      headers: { 'Content-Type': 'application/json' },
    });
  };
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      globalThis.fetch = originalFetch;
    });
}

test('Exact normalized ADMIN_EMAIL matching handles whitespace and mixed casing in Worker and Express', () => {
  const env = { ADMIN_EMAIL: '  TzhPlayer6@Gmail.COM \n' };
  assert.equal(getWorkerAdminEmail(env), 'tzhplayer6@gmail.com');
  assert.equal(normalizeWorkerEmail('  TzhPlayer6@Gmail.COM '), 'tzhplayer6@gmail.com');
  assert.equal(normalizeServerEmail('  TzhPlayer6@Gmail.COM '), 'tzhplayer6@gmail.com');

  const caller = {
    uid: '7I6Z0U8UgKgkadOa8AqixDbPDH53',
    email: '  TZHPLAYER6@gmail.com ',
    emailVerified: true,
    signInProvider: 'google.com',
    name: 'Admin',
    idToken: 'tok',
  };

  assert.deepEqual(evaluateWorkerAdminAuth(env, caller), { isAdmin: true, emailMatches: true });
  assert.equal(isWorkerAuthorizedAdmin(env, caller), true);
  assert.deepEqual(evaluateServerAdminAuth(caller, '  TzhPlayer6@Gmail.COM \n'), {
    isAdmin: true,
    emailMatches: true,
  });
  assert.equal(isServerAuthorizedAdmin(caller, '  TzhPlayer6@Gmail.COM \n'), true);
});

test('evaluateGoogleAdminAuth distinguishes email_mismatch, email_unverified, and google_provider_required', () => {
  const env = { ADMIN_EMAIL: 'tzhplayer6@gmail.com' };

  const base = {
    uid: '7I6Z0U8UgKgkadOa8AqixDbPDH53',
    email: 'tzhplayer6@gmail.com',
    emailVerified: true,
    signInProvider: 'google.com',
    name: 'Admin',
    idToken: 'tok',
  };

  const cases = [
    {
      label: 'direct Google sign-in succeeds',
      caller: base,
      expected: { isAdmin: true, emailMatches: true },
    },
    {
      label: 'Google-origin device-bound custom token succeeds',
      caller: {
        ...base,
        signInProvider: 'custom',
        deviceAuthProvider: 'google.com',
        deviceSessionId: 'ds_1234567890abcdef',
      },
      expected: { isAdmin: true, emailMatches: true },
    },
    {
      label: 'unverified admin email returns email_unverified',
      caller: { ...base, emailVerified: false },
      expected: { isAdmin: false, emailMatches: true, reason: 'email_unverified' },
    },
    {
      label: 'legacy custom token missing deviceAuthProvider returns google_provider_required',
      caller: {
        ...base,
        signInProvider: 'custom',
        deviceSessionId: 'ds_1234567890abcdef',
      },
      expected: { isAdmin: false, emailMatches: true, reason: 'google_provider_required' },
    },
    {
      label: 'custom token with non-Google provider returns google_provider_required',
      caller: {
        ...base,
        signInProvider: 'custom',
        deviceAuthProvider: 'password',
        deviceSessionId: 'ds_1234567890abcdef',
      },
      expected: { isAdmin: false, emailMatches: true, reason: 'google_provider_required' },
    },
    {
      label: 'custom token with Google origin but missing deviceSessionId returns google_provider_required',
      caller: {
        ...base,
        signInProvider: 'custom',
        deviceAuthProvider: 'google.com',
      },
      expected: { isAdmin: false, emailMatches: true, reason: 'google_provider_required' },
    },
    {
      label: 'password login with admin email returns google_provider_required',
      caller: { ...base, signInProvider: 'password' },
      expected: { isAdmin: false, emailMatches: true, reason: 'google_provider_required' },
    },
    {
      label: 'different email returns email_mismatch',
      caller: { ...base, uid: 'student-1', email: 'student@gmail.com' },
      expected: { isAdmin: false, emailMatches: false, reason: 'email_mismatch' },
    },
  ];

  for (const tc of cases) {
    assert.deepEqual(evaluateWorkerAdminAuth(env, tc.caller), tc.expected, `Worker: ${tc.label}`);
    assert.deepEqual(
      evaluateServerAdminAuth(tc.caller, env.ADMIN_EMAIL),
      tc.expected,
      `Express: ${tc.label}`
    );
  }
});

test('Backend authority ignores stale Firestore role field for both admin and non-admin accounts', async () => {
  const env = { ADMIN_EMAIL: 'tzhplayer6@gmail.com' };

  await withMockedFirestoreStudentProfile(
    { uid: '7I6Z0U8UgKgkadOa8AqixDbPDH53', email: 'tzhplayer6@gmail.com', role: 'student' },
    async () => {
      const adminCaller = {
        uid: '7I6Z0U8UgKgkadOa8AqixDbPDH53',
        email: 'tzhplayer6@gmail.com',
        emailVerified: true,
        signInProvider: 'google.com',
        name: 'Admin',
        idToken: 'tok',
      };
      const w = await resolveWorkerMembership(env, adminCaller);
      const s = await resolveServerMembership(adminCaller);
      assert.equal(w.isAdmin, true, 'Worker grants admin even if Firestore role is student');
      assert.equal(s.isAdmin, true, 'Express grants admin even if Firestore role is student');
    }
  );

  await withMockedFirestoreStudentProfile(
    { uid: 'fake-admin', email: 'attacker@gmail.com', role: 'admin' },
    async () => {
      const attackerCaller = {
        uid: 'fake-admin',
        email: 'attacker@gmail.com',
        emailVerified: true,
        signInProvider: 'google.com',
        name: 'Attacker',
        idToken: 'tok',
      };
      const w = await resolveWorkerMembership(env, attackerCaller);
      const s = await resolveServerMembership(attackerCaller);
      assert.equal(w.isAdmin, false, 'Worker denies mismatched email even if Firestore role is admin');
      assert.equal(s.isAdmin, false, 'Express denies mismatched email even if Firestore role is admin');
    }
  );
});

test('Worker, Express, and Firestore rules keep strict normalized admin authorization consistent', () => {
  const workerIndex = fs.readFileSync('worker/index.ts', 'utf8');
  assert.match(workerIndex, /evaluateGoogleAdminAuth\(c\.env,\s*caller\)/);
  assert.match(workerIndex, /adminAuthReason/);
  assert.match(workerIndex, /adminReauthRequired/);

  const deviceRoutes = fs.readFileSync('worker/deviceSessionRoutes.ts', 'utf8');
  assert.match(deviceRoutes, /evaluateGoogleAdminAuth\(c\.env,\s*caller\)/);
  assert.match(deviceRoutes, /'EMAIL_NOT_VERIFIED'/);
  assert.match(deviceRoutes, /'GOOGLE_REAUTH_REQUIRED'/);

  const serverAuth = fs.readFileSync('server/auth.ts', 'utf8');
  assert.match(serverAuth, /normalizeAuthEmail\(process\.env\.ADMIN_EMAIL/);

  const diagSrc = fs.readFileSync('server/decisionRuleDiagnostics.ts', 'utf8');
  assert.match(diagSrc, /caller\.email\.trim\(\)\.toLowerCase\(\)\s*!==\s*ADMIN_EMAIL/);

  const rules = fs.readFileSync('firestore.rules', 'utf8');
  assert.match(rules, /request\.auth\.token\.email is string/);
  assert.match(rules, /request\.auth\.token\.email\.lower\(\) == 'tzhplayer6@gmail\.com'/);
  assert.match(rules, /request\.auth\.token\.email_verified == true/);
  assert.match(rules, /hasGoogleOriginAuth\(\)/);
});

test('Frontend fixes stale token/emailVerified caching, race conditions, and misleading restricted-access copy', () => {
  const ctxSrc = fs.readFileSync('src/context/AppContext.tsx', 'utf8');
  assert.match(ctxSrc, /syncGenerationRef/);
  assert.match(ctxSrc, /verifiedEmailClaimUid/);
  assert.match(ctxSrc, /user\.reload\(\)/);
  assert.match(ctxSrc, /tokenResult\.claims\.email_verified === true/);
  assert.match(ctxSrc, /statusPayload\.adminAuthReason === 'email_unverified'/);
  assert.match(ctxSrc, /syncAuthUserSession\(result\.user,\s*true\)/);
  assert.match(ctxSrc, /syncAuthUserSession\(redirectUser,\s*true\)/);

  const adminSrc = fs.readFileSync('src/pages/AdminDashboardPage.tsx', 'utf8');
  assert.match(adminSrc, /const hasVerificationError = Boolean\(authStatusError\);/);
  assert.match(adminSrc, /admin\.verificationRequiredTitle/);
  assert.match(adminSrc, /admin\.verificationRequiredDesc/);
  assert.match(adminSrc, /Sign out &amp; sign in with Google/);
});
