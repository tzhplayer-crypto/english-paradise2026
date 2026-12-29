import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { resolveCallerMembership as resolveWorkerMembership } from '../worker/firestoreClient.ts';
import { resolveCallerMembership as resolveServerMembership } from '../server/firestoreRest.ts';
import {
  GMAIL_READONLY_SCOPE,
  GMAIL_SEND_SCOPE,
  getGmailConfigDiagnostics,
} from '../worker/gmail.ts';

function createMemoryDoEnv(overrides = {}) {
  const kv = new Map();
  const stub = {
    async fetch(url, init) {
      const pathname = new URL(url).pathname;
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      if (pathname === '/kv/get') {
        const entry = kv.get(body.key);
        return Response.json({ found: Boolean(entry), value: entry ?? null });
      }
      if (pathname === '/kv/set') {
        kv.set(body.key, body.value);
        return Response.json({ ok: true });
      }
      if (pathname === '/kv/delete') {
        kv.delete(body.key);
        return Response.json({ ok: true });
      }
      return Response.json({ error: 'Not handled' }, { status: 404 });
    },
  };
  return {
    env: {
      CFO_STATE: {
        idFromName: () => 'test-id',
        get: () => stub,
      },
      ADMIN_EMAIL: 'tzhplayer6@gmail.com',
      APP_URL: 'https://english-paradise-api.tzhplayer6.workers.dev',
      ...overrides,
    },
    kv,
  };
}

function withMockedFirestoreFetch(fn) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ error: { status: 'NOT_FOUND', message: 'not found' } }), {
      status: 404,
      headers: { 'Content-Type': 'application/json' },
    });
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      globalThis.fetch = originalFetch;
    });
}

test('Admin authorization matches strictly across Worker and Express resolvers', async () => {
  const { env } = createMemoryDoEnv();

  const cases = [
    {
      label: 'verified google.com admin succeeds',
      caller: {
        uid: 'admin-1',
        email: 'tzhplayer6@gmail.com',
        emailVerified: true,
        signInProvider: 'google.com',
        name: 'Admin',
        idToken: 'tok',
      },
      expectedAdmin: true,
    },
    {
      label: 'verified device-bound custom token with google.com origin succeeds',
      caller: {
        uid: 'admin-1',
        email: 'tzhplayer6@gmail.com',
        emailVerified: true,
        signInProvider: 'custom',
        deviceAuthProvider: 'google.com',
        deviceSessionId: 'sess-abc-123',
        name: 'Admin',
        idToken: 'tok',
      },
      expectedAdmin: true,
    },
    {
      label: 'custom token missing deviceSessionId is rejected',
      caller: {
        uid: 'admin-1',
        email: 'tzhplayer6@gmail.com',
        emailVerified: true,
        signInProvider: 'custom',
        deviceAuthProvider: 'google.com',
        name: 'Admin',
        idToken: 'tok',
      },
      expectedAdmin: false,
    },
    {
      label: 'custom token with password origin is rejected',
      caller: {
        uid: 'admin-1',
        email: 'tzhplayer6@gmail.com',
        emailVerified: true,
        signInProvider: 'custom',
        deviceAuthProvider: 'password',
        deviceSessionId: 'sess-abc-123',
        name: 'Admin',
        idToken: 'tok',
      },
      expectedAdmin: false,
    },
    {
      label: 'direct password provider is rejected',
      caller: {
        uid: 'admin-1',
        email: 'tzhplayer6@gmail.com',
        emailVerified: true,
        signInProvider: 'password',
        name: 'Admin',
        idToken: 'tok',
      },
      expectedAdmin: false,
    },
    {
      label: 'unverified admin email is rejected',
      caller: {
        uid: 'admin-1',
        email: 'tzhplayer6@gmail.com',
        emailVerified: false,
        signInProvider: 'google.com',
        name: 'Admin',
        idToken: 'tok',
      },
      expectedAdmin: false,
    },
    {
      label: 'different Gmail account is rejected',
      caller: {
        uid: 'student-1',
        email: 'other@gmail.com',
        emailVerified: true,
        signInProvider: 'google.com',
        name: 'Student',
        idToken: 'tok',
      },
      expectedAdmin: false,
    },
  ];

  await withMockedFirestoreFetch(async () => {
    for (const tc of cases) {
      const workerResult = await resolveWorkerMembership(env, tc.caller);
      const serverResult = await resolveServerMembership(tc.caller);
      assert.equal(workerResult.isAdmin, tc.expectedAdmin, `Worker: ${tc.label}`);
      assert.equal(serverResult.isAdmin, tc.expectedAdmin, `Express: ${tc.label}`);
    }
  });
});

test('Express auth verifier extracts deviceSessionId/deviceAuthProvider and emits adminReauthRequired', () => {
  const serverAuthSrc = fs.readFileSync('server/auth.ts', 'utf8');
  assert.match(serverAuthSrc, /deviceSessionId\?: string;/);
  assert.match(serverAuthSrc, /deviceAuthProvider\?: string;/);
  assert.match(serverAuthSrc, /decoded\.deviceSessionId/);
  assert.match(serverAuthSrc, /decoded\.deviceAuthProvider/);

  const serverSrc = fs.readFileSync('server.ts', 'utf8');
  assert.match(serverSrc, /adminReauthRequired/);
  assert.match(serverSrc, /caller\.email\.trim\(\)\.toLowerCase\(\) === ADMIN_EMAIL/);
});

test('AppContext preserves already-verified same-UID admin grant only on transient failures', () => {
  const ctxSrc = fs.readFileSync('src/context/AppContext.tsx', 'utf8');
  assert.match(ctxSrc, /const verifiedAdminUidRef = useRef<string>\(''\);/);
  assert.match(ctxSrc, /isTransientStatusFailure/);
  assert.match(ctxSrc, /verifiedAdminUidRef\.current === user\.uid/);
  assert.match(ctxSrc, /if \(verifiedAdminUidRef\.current && verifiedAdminUidRef\.current !== user\.uid\)/);
  assert.match(ctxSrc, /verifiedAdminUidRef\.current = '';/);
});

test('Gmail diagnostics accurately distinguish missing secrets, ready, missing send scope, expired token, and connected states without leaking secrets', async () => {
  const secretToken = 'SUPER_SECRET_REFRESH_TOKEN_DO_NOT_EXPOSE';
  const clientSecret = 'SUPER_SECRET_CLIENT_SECRET_DO_NOT_EXPOSE';

  // 1. Not configured
  const env1 = createMemoryDoEnv();
  const d1 = await getGmailConfigDiagnostics(env1.env);
  assert.equal(d1.status, 'not_configured');
  assert.equal(d1.readyToSend, false);
  assert.equal(d1.reconnectRequired, false);
  assert.equal(d1.tokenExpired, false);
  assert.deepEqual(d1.missingEnvVars.slice(0, 2), ['GMAIL_CLIENT_ID', 'GMAIL_CLIENT_SECRET']);

  // 2. Credentials ready, awaiting OAuth
  const env2 = createMemoryDoEnv({
    GMAIL_CLIENT_ID: 'client-id.apps.googleusercontent.com',
    GMAIL_CLIENT_SECRET: clientSecret,
  });
  const d2 = await getGmailConfigDiagnostics(env2.env);
  assert.equal(d2.status, 'ready_to_authorize');
  assert.equal(d2.readyToSend, false);
  assert.equal(d2.reconnectRequired, false);
  assert.equal(JSON.stringify(d2).includes(clientSecret), false);

  // 3. Connected but missing gmail.send
  env2.kv.set('gmail:oauth_tokens', {
    accessToken: 'ACCESS_SECRET_DO_NOT_EXPOSE',
    refreshToken: secretToken,
    expiresAt: Date.now() + 3600_000,
    scope: GMAIL_READONLY_SCOPE,
    connectedEmail: 'sender@gmail.com',
  });
  const d3 = await getGmailConfigDiagnostics(env2.env);
  assert.equal(d3.status, 'connected');
  assert.equal(d3.readScopeGranted, true);
  assert.equal(d3.sendScopeGranted, false);
  assert.equal(d3.readyToSend, false);
  assert.equal(d3.reconnectRequired, true);
  assert.equal(JSON.stringify(d3).includes(secretToken), false);
  assert.equal(JSON.stringify(d3).includes('ACCESS_SECRET_DO_NOT_EXPOSE'), false);

  // 4. Token expired/revoked
  env2.kv.set('gmail:oauth_tokens', {
    accessToken: '',
    refreshToken: secretToken,
    expiresAt: 0,
    scope: `${GMAIL_READONLY_SCOPE} ${GMAIL_SEND_SCOPE}`,
    connectedEmail: 'sender@gmail.com',
    tokenExpired: true,
    lastRefreshError: 'Saved Gmail OAuth refresh token expired or was revoked by Google.',
  });
  const d4 = await getGmailConfigDiagnostics(env2.env);
  assert.equal(d4.tokenExpired, true);
  assert.equal(d4.readyToSend, false);
  assert.equal(d4.readyToRead, false);
  assert.equal(d4.reconnectRequired, true);
  assert.equal(JSON.stringify(d4).includes(secretToken), false);

  // 5. Healthy connected with both scopes
  env2.kv.set('gmail:oauth_tokens', {
    accessToken: 'ACCESS_SECRET_DO_NOT_EXPOSE',
    refreshToken: secretToken,
    expiresAt: Date.now() + 3600_000,
    scope: `${GMAIL_READONLY_SCOPE} ${GMAIL_SEND_SCOPE}`,
    connectedEmail: 'sender@gmail.com',
  });
  const d5 = await getGmailConfigDiagnostics(env2.env);
  assert.equal(d5.status, 'connected');
  assert.equal(d5.readyToRead, true);
  assert.equal(d5.readyToSend, true);
  assert.equal(d5.reconnectRequired, false);
  assert.equal(d5.tokenExpired, false);
  assert.equal(JSON.stringify(d5).includes(secretToken), false);
});

test('AdminDashboardPage wires Gmail API status/connect/reconnect/disconnect UI safely', () => {
  const adminSrc = fs.readFileSync('src/pages/AdminDashboardPage.tsx', 'utf8');
  assert.match(adminSrc, /\/api\/admin\/gmail\/status/);
  assert.match(adminSrc, /\/api\/admin\/gmail\/oauth\/url/);
  assert.match(adminSrc, /\/api\/admin\/gmail\/oauth\/disconnect/);
  assert.match(adminSrc, /Connect Gmail/);
  assert.match(adminSrc, /Reconnect Gmail/);
  assert.match(adminSrc, /Disconnect/);
  assert.match(adminSrc, /eclub4u_gmail_oauth/);
  assert.doesNotMatch(adminSrc, /gmail\.(refreshToken|accessToken|clientSecret)\b/);
});

test('src/firebase.ts preserves single Firestore initialization with long polling and clean offline handling', () => {
  const firebaseSrc = fs.readFileSync('src/firebase.ts', 'utf8');
  const initMatches = firebaseSrc.match(/\binitializeFirestore\s*\(/g) || [];
  const getMatches = firebaseSrc.match(/\bgetFirestore\s*\(/g) || [];
  assert.equal(initMatches.length, 1, 'Expected exactly one initializeFirestore call');
  assert.equal(getMatches.length, 0, 'Expected zero getFirestore calls');
  assert.match(firebaseSrc, /experimentalAutoDetectLongPolling:\s*true/);
  assert.match(firebaseSrc, /bundledFirebaseConfig|firebase-applet-config\.json/);
  assert.match(firebaseSrc, /firestoreDatabaseId/);
  assert.doesNotMatch(firebaseSrc, /Please check your Firebase configuration\./);
  assert.match(firebaseSrc, /console\.warn\(/);

  const configJson = JSON.parse(fs.readFileSync('firebase-applet-config.json', 'utf8'));
  assert.equal(configJson.projectId, 'gen-lang-client-0307998828');
  assert.equal(
    configJson.firestoreDatabaseId,
    'ai-studio-47e56bec-009f-4b38-90d4-91910b935708'
  );
});
