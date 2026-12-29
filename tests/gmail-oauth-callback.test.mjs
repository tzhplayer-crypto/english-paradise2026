import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {
  CANONICAL_PRODUCTION_API_URL,
  GMAIL_CALLBACK_PATH,
  GMAIL_READONLY_SCOPE,
  GMAIL_SEND_SCOPE,
  GmailOAuthFlowError,
  buildFrontendGmailIntegrationsRedirectUrl,
  consumeGmailOAuthHandoffTicket,
  consumeGmailOAuthState,
  createGmailOAuthAuthorizationRequest,
  createGmailOAuthHandoffTicket,
  exchangeGmailAuthCode,
  getGmailConfigDiagnostics,
  renderGmailOAuthCallbackHtml,
} from '../worker/gmail.ts';
import { stateKvSet } from '../worker/stateClient.ts';
import frontendProxy from '../worker/frontendProxy.ts';

const API_URL = 'https://english-paradise-api.tzhplayer6.workers.dev';
const FRONTEND_URL = 'https://english-paradise.tzhplayer6.workers.dev';
const CANONICAL_CALLBACK = `${API_URL}${GMAIL_CALLBACK_PATH}`;

function createDoEnv(overrides = {}, options = {}) {
  const kv = new Map();
  const stub = {
    async fetch(url, init) {
      const pathname = new URL(url).pathname;
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      if (pathname === '/kv/get') {
        if (options.simulateEmptyReadback && body.key === 'gmail:oauth_tokens') {
          return Response.json({ ok: true, found: false, value: null });
        }
        if (kv.has(body.key)) {
          return Response.json({ ok: true, found: true, value: kv.get(body.key) });
        }
        return Response.json({ ok: true, found: false, value: null });
      }
      if (pathname === '/kv/set') {
        if (options.failSet) {
          return Response.json({ ok: false, error: 'sqlite_write_failed' }, { status: 500 });
        }
        kv.set(body.key, body.value);
        return Response.json({ ok: true });
      }
      if (pathname === '/kv/take') {
        if (!kv.has(body.key)) {
          return Response.json({ ok: true, found: false, value: null });
        }
        const value = kv.get(body.key);
        kv.delete(body.key);
        return Response.json({ ok: true, found: true, value });
      }
      if (pathname === '/kv/delete') {
        kv.delete(body.key);
        return Response.json({ ok: true });
      }
      return Response.json({ ok: false, error: 'not_found' }, { status: 404 });
    },
  };
  return {
    kv,
    env: {
      CFO_STATE: {
        idFromName: () => 'test-id',
        get: () => stub,
      },
      APP_URL: FRONTEND_URL,
      GMAIL_CLIENT_ID: 'client-id-123.apps.googleusercontent.com',
      GMAIL_CLIENT_SECRET: 'SUPER_SECRET_CLIENT_SECRET_VALUE',
      ...overrides,
    },
  };
}

test('wrangler.jsonc configures canonical API callback URI and frontend proxy excludes /api/*', () => {
  const wranglerApi = fs.readFileSync('wrangler.jsonc', 'utf8');
  assert.match(wranglerApi, /"API_PUBLIC_BASE_URL":\s*"https:\/\/english-paradise-api\.tzhplayer6\.workers\.dev"/);
  assert.match(
    wranglerApi,
    /"GMAIL_REDIRECT_URI":\s*"https:\/\/english-paradise-api\.tzhplayer6\.workers\.dev\/api\/gmail\/oauth\/callback"/
  );
  assert.equal(CANONICAL_PRODUCTION_API_URL, API_URL);

  const wranglerFrontend = fs.readFileSync('wrangler.frontend.jsonc', 'utf8');
  assert.doesNotMatch(wranglerFrontend, /\/api\/\*/);
});

test('frontend Worker does not intercept /api/gmail/oauth/callback', async () => {
  let assetCalled = false;
  const res = await frontendProxy.fetch(
    new Request(`${FRONTEND_URL}/api/gmail/oauth/callback?code=abc&state=xyz`),
    {
      ASSETS: {
        fetch: async () => {
          assetCalled = true;
          return new Response('<html>SPA</html>', {
            headers: { 'Content-Type': 'text/html' },
          });
        },
      },
    }
  );
  assert.equal(assetCalled, true);
  assert.equal(await res.text(), '<html>SPA</html>');
});

test('getGmailConfigDiagnostics and OAuth start/authorize NEVER fall back to frontend APP_URL', async () => {
  // Even without API_PUBLIC_BASE_URL or GMAIL_REDIRECT_URI set, APP_URL (frontend) must NEVER be used.
  const { env } = createDoEnv();
  const diag = await getGmailConfigDiagnostics(env);
  assert.equal(diag.redirectUri, CANONICAL_CALLBACK);
  assert.equal(diag.redirectUri.includes(FRONTEND_URL), false);

  const ticket = await createGmailOAuthHandoffTicket(env, {
    adminUid: 'admin-1',
    userAgent: 'TestBrowser/1.0',
    host: 'english-paradise-api.tzhplayer6.workers.dev',
    baseOrigin: API_URL,
  });
  assert.equal(ticket.redirectUri, CANONICAL_CALLBACK);
  assert.equal(ticket.startUrl.startsWith(`${API_URL}/api/gmail/oauth/start?ticket=`), true);

  const consumedTicket = await consumeGmailOAuthHandoffTicket(env, {
    ticket: ticket.ticket,
    userAgent: 'TestBrowser/1.0',
    host: 'english-paradise-api.tzhplayer6.workers.dev',
  });
  assert.deepEqual(consumedTicket, { ok: true, adminUid: 'admin-1' });

  const authReq = await createGmailOAuthAuthorizationRequest(env, 'admin-1', API_URL);
  assert.equal(authReq.redirectUri, CANONICAL_CALLBACK);

  const parsedAuthUrl = new URL(authReq.url);
  assert.equal(parsedAuthUrl.searchParams.get('redirect_uri'), CANONICAL_CALLBACK);
  assert.equal(parsedAuthUrl.searchParams.get('access_type'), 'offline');
  assert.equal(parsedAuthUrl.searchParams.get('prompt'), 'consent');
  assert.equal(parsedAuthUrl.searchParams.get('response_type'), 'code');
  assert.equal(parsedAuthUrl.searchParams.get('code_challenge_method'), 'S256');
  const scopes = (parsedAuthUrl.searchParams.get('scope') || '').split(/\s+/);
  assert.equal(scopes.includes(GMAIL_READONLY_SCOPE), true);
  assert.equal(scopes.includes(GMAIL_SEND_SCOPE), true);
});

test('full OAuth callback exchanges code with canonical redirect_uri, persists refresh_token, verifies read-back, and diagnostics show connected without leaking secrets', async () => {
  const { env, kv } = createDoEnv({
    API_PUBLIC_BASE_URL: API_URL,
    GMAIL_REDIRECT_URI: CANONICAL_CALLBACK,
  });

  const authReq = await createGmailOAuthAuthorizationRequest(env, 'admin-uid-1', API_URL);
  const state = new URL(authReq.url).searchParams.get('state');
  const stateRecord = await consumeGmailOAuthState(env, state, authReq.nonce);
  assert.ok(stateRecord);
  assert.equal(stateRecord.redirectUri, CANONICAL_CALLBACK);

  // State must be single-use
  const reusedState = await consumeGmailOAuthState(env, state, authReq.nonce);
  assert.equal(reusedState, null);

  let capturedTokenBody = null;
  const originalFetch = globalThis.fetch;
  const fakeAuthCode = 'FAKE_AUTH_CODE_SECRET_123';
  const fakeAccessToken = 'FAKE_ACCESS_TOKEN_SECRET_456';
  const fakeRefreshToken = 'FAKE_REFRESH_TOKEN_SECRET_789';
  const infoLogs = [];
  const originalInfo = console.info;
  console.info = (...args) => infoLogs.push(args.join(' '));

  globalThis.fetch = async (url, init) => {
    const target = String(url);
    if (target === 'https://oauth2.googleapis.com/token') {
      capturedTokenBody = new URLSearchParams(String(init?.body || ''));
      return Response.json({
        access_token: fakeAccessToken,
        refresh_token: fakeRefreshToken,
        expires_in: 3600,
        scope: `${GMAIL_READONLY_SCOPE} ${GMAIL_SEND_SCOPE}`,
      });
    }
    if (target.endsWith('/profile')) {
      return Response.json({ emailAddress: 'englishparadise@gmail.com' });
    }
    throw new Error(`Unexpected fetch: ${target}`);
  };

  try {
    const exchanged = await exchangeGmailAuthCode(env, fakeAuthCode, stateRecord);
    assert.equal(capturedTokenBody.get('grant_type'), 'authorization_code');
    assert.equal(capturedTokenBody.get('client_id'), env.GMAIL_CLIENT_ID);
    assert.equal(capturedTokenBody.get('client_secret'), env.GMAIL_CLIENT_SECRET);
    assert.equal(capturedTokenBody.get('code'), fakeAuthCode);
    assert.equal(capturedTokenBody.get('redirect_uri'), CANONICAL_CALLBACK);
    assert.equal(capturedTokenBody.get('code_verifier'), stateRecord.codeVerifier);

    assert.equal(exchanged.hasRefreshToken, true);
    assert.equal(exchanged.connectedEmail, 'englishparadise@gmail.com');

    // Persisted securely in DO KV
    const stored = kv.get('gmail:oauth_tokens');
    assert.equal(stored.refreshToken, fakeRefreshToken);
    assert.equal(stored.connectedEmail, 'englishparadise@gmail.com');

    // Diagnostics show Connected + both scopes + ZERO secrets
    const diag = await getGmailConfigDiagnostics(env, API_URL);
    assert.equal(diag.status, 'connected');
    assert.equal(diag.readyToRead, true);
    assert.equal(diag.readyToSend, true);
    assert.equal(diag.readScopeGranted, true);
    assert.equal(diag.sendScopeGranted, true);
    assert.equal(diag.refreshTokenSavedServerSide, true);
    assert.equal(diag.connectedEmail, 'englishparadise@gmail.com');
    assert.equal(diag.redirectUri, CANONICAL_CALLBACK);
    assert.equal(diag.tokenExpired, false);

    const serializedDiag = JSON.stringify(diag);
    assert.equal(serializedDiag.includes(fakeRefreshToken), false);
    assert.equal(serializedDiag.includes(fakeAccessToken), false);
    assert.equal(serializedDiag.includes(env.GMAIL_CLIENT_SECRET), false);

    // Logs must never contain secrets, auth code, or tokens
    const joinedLogs = infoLogs.join('\n');
    assert.equal(joinedLogs.includes(fakeAuthCode), false);
    assert.equal(joinedLogs.includes(fakeAccessToken), false);
    assert.equal(joinedLogs.includes(fakeRefreshToken), false);
    assert.equal(joinedLogs.includes(env.GMAIL_CLIENT_SECRET), false);

    // Frontend redirect URL points to frontend Worker with safe success indicator
    assert.equal(
      buildFrontendGmailIntegrationsRedirectUrl(env, { ok: true }),
      `${FRONTEND_URL}/admin/integrations?gmail=connected`
    );
  } finally {
    globalThis.fetch = originalFetch;
    console.info = originalInfo;
  }
});

test('exchangeGmailAuthCode fails closed on missing refresh_token, expired existing token, redirect_uri_mismatch, invalid_grant, missing scopes, and DO persistence failure', async () => {
  const baseState = {
    nonceHash: 'h',
    codeVerifier: 'verifier',
    adminUid: 'admin-1',
    redirectUri: CANONICAL_CALLBACK,
    expiresAt: Date.now() + 60_000,
  };
  const originalFetch = globalThis.fetch;
  const warnLogs = [];
  const originalWarn = console.warn;
  console.warn = (...args) => warnLogs.push(args.join(' '));

  try {
    // 1. Missing refresh_token with no prior stored token
    const e1 = createDoEnv();
    globalThis.fetch = async () =>
      Response.json({
        access_token: 'tok-no-refresh',
        expires_in: 3600,
        scope: `${GMAIL_READONLY_SCOPE} ${GMAIL_SEND_SCOPE}`,
      });
    await assert.rejects(
      () => exchangeGmailAuthCode(e1.env, 'code-1', baseState),
      (err) => err instanceof GmailOAuthFlowError && err.code === 'missing_refresh_token'
    );

    // 2. Missing refresh_token when existing stored token is expired must NOT reuse expired token
    const e2 = createDoEnv();
    e2.kv.set('gmail:oauth_tokens', {
      accessToken: '',
      refreshToken: 'expired-refresh',
      expiresAt: 0,
      scope: `${GMAIL_READONLY_SCOPE} ${GMAIL_SEND_SCOPE}`,
      tokenExpired: true,
    });
    await assert.rejects(
      () => exchangeGmailAuthCode(e2.env, 'code-2', baseState),
      (err) => err instanceof GmailOAuthFlowError && err.code === 'missing_refresh_token'
    );

    // 3. redirect_uri_mismatch
    globalThis.fetch = async () =>
      Response.json(
        { error: 'redirect_uri_mismatch', error_description: 'Bad Request' },
        { status: 400 }
      );
    await assert.rejects(
      () => exchangeGmailAuthCode(e1.env, 'code-3', baseState),
      (err) => err instanceof GmailOAuthFlowError && err.code === 'redirect_uri_mismatch'
    );

    // 4. invalid_grant
    globalThis.fetch = async () =>
      Response.json({ error: 'invalid_grant', error_description: 'Code expired' }, { status: 400 });
    await assert.rejects(
      () => exchangeGmailAuthCode(e1.env, 'code-4', baseState),
      (err) => err instanceof GmailOAuthFlowError && err.code === 'invalid_grant'
    );

    // 5. Missing gmail.send scope
    globalThis.fetch = async () =>
      Response.json({
        access_token: 'tok-partial',
        refresh_token: 'ref-partial',
        expires_in: 3600,
        scope: GMAIL_READONLY_SCOPE,
      });
    await assert.rejects(
      () => exchangeGmailAuthCode(e1.env, 'code-5', baseState),
      (err) => err instanceof GmailOAuthFlowError && err.code === 'missing_scopes'
    );

    // 6. Durable Object write failure must reject (stateKvSet throws)
    const eWriteFail = createDoEnv({}, { failSet: true });
    await assert.rejects(() => stateKvSet(eWriteFail.env, 'test:k', { a: 1 }));
    globalThis.fetch = async () =>
      Response.json({
        access_token: 'tok-ok',
        refresh_token: 'ref-ok',
        expires_in: 3600,
        scope: `${GMAIL_READONLY_SCOPE} ${GMAIL_SEND_SCOPE}`,
      });
    await assert.rejects(
      () => exchangeGmailAuthCode(eWriteFail.env, 'code-6', baseState),
      (err) => err instanceof GmailOAuthFlowError && err.code === 'persistence_failed'
    );

    // 7. Read-back verification failure must reject (never report false success)
    const eEmptyReadback = createDoEnv({}, { simulateEmptyReadback: true });
    await assert.rejects(
      () => exchangeGmailAuthCode(eEmptyReadback.env, 'code-7', baseState),
      (err) => err instanceof GmailOAuthFlowError && err.code === 'persistence_failed'
    );

    // Error logs never leak codes, tokens, or secrets
    const joinedWarn = warnLogs.join('\n');
    for (const secret of [
      'code-1',
      'code-2',
      'code-3',
      'code-4',
      'code-5',
      'code-6',
      'code-7',
      'tok-ok',
      'ref-ok',
      'expired-refresh',
      'SUPER_SECRET_CLIENT_SECRET_VALUE',
    ]) {
      assert.equal(joinedWarn.includes(secret), false, `Log leaked ${secret}`);
    }
  } finally {
    globalThis.fetch = originalFetch;
    console.warn = originalWarn;
  }
});

test('callback HTML targets frontend origin and AdminDashboardPage handles ?gmail=connected and ?gmail_error=*', () => {
  const html = renderGmailOAuthCallbackHtml(false, 'invalid_state', FRONTEND_URL);
  assert.match(html, /https:\/\/english-paradise\.tzhplayer6\.workers\.dev\/admin\/integrations\?gmail_error=invalid_state/);
  assert.match(html, /"https:\/\/english-paradise\.tzhplayer6\.workers\.dev"/);

  const adminSrc = fs.readFileSync('src/pages/AdminDashboardPage.tsx', 'utf8');
  assert.match(adminSrc, /API Callback \(Authorized Redirect URI\)/);
  assert.match(adminSrc, /params\.get\('gmail'\)/);
  assert.match(adminSrc, /params\.get\('gmail_error'\)/);
  assert.match(adminSrc, /window\.history\.replaceState/);
});
