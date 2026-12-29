import type {
  PendingGmailOAuthHandoffTicket,
  PendingGmailOAuthState,
  ServerGmailTokenStore,
  TrackedGmailOAuthError,
  WorkerEnv,
} from './types.ts';
import {
  base64UrlToBytes,
  bytesToBase64,
  bytesToBase64Url,
  constantTimeStringEquals,
  escapeHtml,
  randomHex,
  safeBasename,
  sha256HexString,
} from './paymentValidation.ts';
import {
  stateKvDelete,
  stateKvGet,
  stateKvSet,
  stateKvTake,
} from './stateClient.ts';

export const CANONICAL_PRODUCTION_API_URL = 'https://english-paradise-api.tzhplayer6.workers.dev';
export const GMAIL_START_PATH = '/api/gmail/oauth/start';
export const GMAIL_CALLBACK_PATH = '/api/gmail/oauth/callback';
export const GMAIL_STATE_COOKIE_NAME = 'eclub4u_gmail_oauth_nonce';
export const GMAIL_READONLY_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
export const GMAIL_SEND_SCOPE = 'https://www.googleapis.com/auth/gmail.send';
export const GMAIL_REQUIRED_SCOPES = [GMAIL_READONLY_SCOPE, GMAIL_SEND_SCOPE];

export type GmailOAuthErrorCode =
  | 'oauth_error'
  | 'missing_code_or_state'
  | 'invalid_state'
  | 'missing_credentials'
  | 'redirect_uri_mismatch'
  | 'invalid_grant'
  | 'missing_scopes'
  | 'missing_refresh_token'
  | 'persistence_failed'
  | 'token_exchange_failed';

export class GmailOAuthFlowError extends Error {
  code: GmailOAuthErrorCode;
  constructor(code: GmailOAuthErrorCode, message: string) {
    super(message);
    this.name = 'GmailOAuthFlowError';
    this.code = code;
  }
}

const GOOGLE_AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GMAIL_API_BASE = 'https://gmail.googleapis.com/gmail/v1/users/me';
const GMAIL_UPLOAD_SEND_URL =
  'https://gmail.googleapis.com/upload/gmail/v1/users/me/messages/send?uploadType=media';
const GMAIL_FETCH_TIMEOUT_MS = 15_000;
const GMAIL_SEND_TIMEOUT_MS = 25_000;
const GMAIL_MEDIA_UPLOAD_THRESHOLD_BYTES = 1_500_000;

const STATE_TTL_MS = 10 * 60 * 1000;
const HANDOFF_TICKET_TTL_MS = 90 * 1000;
const OAUTH_ERROR_TTL_MS = 5 * 60 * 1000;

const GMAIL_TOKEN_KV_KEY = 'gmail:oauth_tokens';
const GMAIL_TICKET_PREFIX = 'gmail:ticket:';
const GMAIL_STATE_PREFIX = 'gmail:state:';
const GMAIL_ERROR_PREFIX = 'gmail:error:';

export interface GmailConfigDiagnostics {
  status: 'connected' | 'ready_to_authorize' | 'not_configured';
  credentialsConfigured: boolean;
  clientIdConfigured: boolean;
  clientSecretConfigured: boolean;
  redirectUriConfigured: boolean;
  redirectUri: string;
  scope: string;
  requiredScopes: string[];
  grantedScope?: string;
  readScopeGranted: boolean;
  sendScopeGranted: boolean;
  refreshTokenEnvConfigured: boolean;
  refreshTokenSavedServerSide: boolean;
  oauthSessionConnected: boolean;
  connectedEmail?: string;
  connectedAt?: string;
  readyToRead: boolean;
  readyToSend: boolean;
  reconnectRequired: boolean;
  tokenExpired: boolean;
  lastRefreshError?: string;
  lastRefreshErrorAt?: string;
  missingEnvVars: string[];
  setupSteps: string[];
}

export interface GmailPaymentAttachmentSummary {
  attachmentId: string;
  filename: string;
  mimeType: string;
  size: number;
}

export interface GmailPaymentMessageSummary {
  id: string;
  threadId?: string;
  subject: string;
  from: string;
  to: string;
  date: string;
  receivedAtIso?: string;
  snippet: string;
  plainTextPreview: string;
  extractedHints: {
    subscriptionId?: string;
    transactionId?: string;
    studentEmail?: string;
  };
  attachments: GmailPaymentAttachmentSummary[];
}

export function parseCookieHeader(cookieHeader: string | undefined | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const rawVal = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(rawVal);
    } catch {
      out[key] = rawVal;
    }
  }
  return out;
}

export function normalizeRequestHost(rawHost: string | undefined): string {
  return (rawHost || '').trim().toLowerCase().replace(/:(80|443)$/, '');
}

export function getAppBaseUrlFromEnv(env: WorkerEnv): string {
  const raw = (env.APP_URL || '').trim().replace(/\/+$/, '');
  if (raw && raw !== 'MY_APP_URL' && /^https?:\/\//i.test(raw)) {
    return raw;
  }
  return 'http://localhost:3000';
}

function extractOrigin(rawUrl: string | undefined): string {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed || trimmed === 'MY_APP_URL' || !/^https?:\/\//i.test(trimmed)) return '';
  try {
    return new URL(trimmed).origin;
  } catch {
    return '';
  }
}

export function getCanonicalApiBaseUrlFromEnv(env: WorkerEnv, requestOrigin?: string): string {
  const configuredApi = extractOrigin(env.API_PUBLIC_BASE_URL);
  if (configuredApi) return configuredApi;
  const reqOrigin = extractOrigin(requestOrigin);
  if (reqOrigin) return reqOrigin;
  return CANONICAL_PRODUCTION_API_URL;
}

export function getGmailRedirectUri(env: WorkerEnv, requestOrigin?: string): string {
  const configured = (env.GMAIL_REDIRECT_URI || '').trim();
  if (configured && /^https?:\/\//i.test(configured)) {
    return configured.replace(/\/+$/, '');
  }
  const apiBase = getCanonicalApiBaseUrlFromEnv(env, requestOrigin);
  return `${apiBase}${GMAIL_CALLBACK_PATH}`;
}

export function buildFrontendGmailIntegrationsRedirectUrl(
  env: WorkerEnv,
  result: { ok: true } | { ok: false; errorCode: GmailOAuthErrorCode }
): string {
  const frontendBase = getAppBaseUrlFromEnv(env);
  const query = result.ok
    ? 'gmail=connected'
    : `gmail_error=${encodeURIComponent(result.errorCode)}`;
  return `${frontendBase}/admin/integrations?${query}`;
}

export function logGmailOAuthEvent(
  level: 'info' | 'warn',
  event: string,
  meta: Record<string, string | number | boolean | undefined>
): void {
  const payload = JSON.stringify({
    scope: 'gmail_oauth',
    event,
    at: new Date().toISOString(),
    ...meta,
  });
  if (level === 'warn') {
    console.warn('[GMAIL_OAUTH]', payload);
  } else {
    console.info('[GMAIL_OAUTH]', payload);
  }
}

export async function recordGmailOAuthError(
  env: WorkerEnv,
  adminUid: string,
  error: string
): Promise<void> {
  if (!adminUid) return;
  const now = Date.now();
  const entry: TrackedGmailOAuthError = {
    error: String(error || 'Gmail authorization failed.').slice(0, 500),
    at: new Date(now).toISOString(),
    expiresAt: now + OAUTH_ERROR_TTL_MS,
  };
  await stateKvSet(env, `${GMAIL_ERROR_PREFIX}${adminUid}`, entry, OAUTH_ERROR_TTL_MS).catch(() => {});
}

export async function clearGmailOAuthError(env: WorkerEnv, adminUid: string): Promise<void> {
  if (!adminUid) return;
  await stateKvDelete(env, `${GMAIL_ERROR_PREFIX}${adminUid}`).catch(() => {});
}

export async function getGmailOAuthError(
  env: WorkerEnv,
  adminUid: string
): Promise<{ error: string; at: string } | undefined> {
  if (!adminUid) return undefined;
  const entry = await stateKvGet<TrackedGmailOAuthError>(
    env,
    `${GMAIL_ERROR_PREFIX}${adminUid}`
  ).catch(() => null);
  if (!entry || entry.expiresAt <= Date.now()) return undefined;
  return { error: entry.error, at: entry.at };
}

async function getServerTokenStore(env: WorkerEnv): Promise<ServerGmailTokenStore | null> {
  const store = await stateKvGet<ServerGmailTokenStore>(env, GMAIL_TOKEN_KV_KEY).catch(() => null);
  if (!store || (!store.refreshToken && !store.accessToken)) return null;
  return store;
}

async function setServerTokenStore(
  env: WorkerEnv,
  next: ServerGmailTokenStore | null
): Promise<void> {
  if (!next) {
    await stateKvDelete(env, GMAIL_TOKEN_KV_KEY);
    return;
  }
  await stateKvSet(env, GMAIL_TOKEN_KV_KEY, next);
}

function parseGrantedScopes(scopeString: string | undefined): Set<string> {
  if (!scopeString) return new Set();
  return new Set(scopeString.split(/\s+/).map((s) => s.trim()).filter(Boolean));
}

function hasGmailReadScope(grantedScope: string | undefined, envRefreshToken: boolean): boolean {
  const scopes = parseGrantedScopes(grantedScope);
  if (scopes.size === 0) return envRefreshToken;
  return (
    scopes.has(GMAIL_READONLY_SCOPE) ||
    scopes.has('https://www.googleapis.com/auth/gmail.modify') ||
    scopes.has('https://mail.google.com/')
  );
}

function hasGmailSendScope(grantedScope: string | undefined, envRefreshToken: boolean): boolean {
  const scopes = parseGrantedScopes(grantedScope);
  if (scopes.size === 0) return envRefreshToken;
  return (
    scopes.has(GMAIL_SEND_SCOPE) ||
    scopes.has('https://www.googleapis.com/auth/gmail.compose') ||
    scopes.has('https://www.googleapis.com/auth/gmail.modify') ||
    scopes.has('https://mail.google.com/')
  );
}

export async function getGmailConfigDiagnostics(
  env: WorkerEnv,
  requestOrigin?: string
): Promise<GmailConfigDiagnostics> {
  const clientId = (env.GMAIL_CLIENT_ID || '').trim();
  const clientSecret = (env.GMAIL_CLIENT_SECRET || '').trim();
  const configuredRedirect = (env.GMAIL_REDIRECT_URI || '').trim();
  const envRefreshToken = (env.GMAIL_REFRESH_TOKEN || '').trim();
  const tokenStore = await getServerTokenStore(env);

  const clientIdConfigured = Boolean(clientId);
  const clientSecretConfigured = Boolean(clientSecret);
  const credentialsConfigured = clientIdConfigured && clientSecretConfigured;
  const redirectUriConfigured = Boolean(
    configuredRedirect && /^https?:\/\//i.test(configuredRedirect)
  );
  const refreshTokenEnvConfigured = Boolean(envRefreshToken);
  const refreshTokenSavedServerSide = Boolean(tokenStore?.refreshToken);
  const oauthSessionConnected = Boolean(
    tokenStore && (tokenStore.refreshToken || tokenStore.accessToken)
  );
  const redirectUri = getGmailRedirectUri(env, requestOrigin);
  const frontendOrigin = extractOrigin(env.APP_URL);
  const apiOrigin = getCanonicalApiBaseUrlFromEnv(env, requestOrigin);
  const redirectOrigin = extractOrigin(redirectUri);
  const redirectTargetsFrontend = Boolean(
    frontendOrigin && apiOrigin && frontendOrigin !== apiOrigin && redirectOrigin === frontendOrigin
  );

  const hasAuthToken = refreshTokenEnvConfigured || oauthSessionConnected;
  const readScopeGranted =
    hasAuthToken && hasGmailReadScope(tokenStore?.scope, refreshTokenEnvConfigured);
  const sendScopeGranted =
    hasAuthToken && hasGmailSendScope(tokenStore?.scope, refreshTokenEnvConfigured);

  const tokenExpired = Boolean(tokenStore?.tokenExpired);
  const readyToRead = credentialsConfigured && hasAuthToken && readScopeGranted && !tokenExpired;
  const readyToSend = credentialsConfigured && hasAuthToken && sendScopeGranted && !tokenExpired;
  const reconnectRequired =
    credentialsConfigured &&
    hasAuthToken &&
    (tokenExpired || !readScopeGranted || !sendScopeGranted);

  const missingEnvVars: string[] = [];
  if (!clientIdConfigured) missingEnvVars.push('GMAIL_CLIENT_ID');
  if (!clientSecretConfigured) missingEnvVars.push('GMAIL_CLIENT_SECRET');
  if (!hasAuthToken) {
    missingEnvVars.push('GMAIL_REFRESH_TOKEN (or authorize via Connect Gmail)');
  } else if (tokenExpired) {
    missingEnvVars.push('Gmail OAuth refresh token expired/revoked (Click Reconnect Gmail)');
  } else if (reconnectRequired) {
    missingEnvVars.push('Gmail OAuth scope: gmail.send (Click Reconnect Gmail)');
  }

  const status: GmailConfigDiagnostics['status'] =
    credentialsConfigured && hasAuthToken
      ? 'connected'
      : credentialsConfigured
        ? 'ready_to_authorize'
        : 'not_configured';

  const setupSteps: string[] = [];
  if (!clientIdConfigured || !clientSecretConfigured) {
    setupSteps.push(
      'Provision GMAIL_CLIENT_ID and GMAIL_CLIENT_SECRET using wrangler secret put.'
    );
  }
  if (!hasAuthToken) {
    setupSteps.push(
      `Ensure ${redirectUri} is listed under Authorized Redirect URIs in your Google Cloud OAuth 2.0 Web Client.`
    );
  }
  if (credentialsConfigured && !hasAuthToken) {
    setupSteps.push(
      'Click "Connect Gmail" in Admin Dashboard -> Integrations to authorize gmail.readonly and gmail.send and store the server-side refresh token.'
    );
  }
  if (tokenExpired) {
    setupSteps.push(
      'Your saved Gmail OAuth refresh token expired or was revoked. Click "Reconnect Gmail" to re-authorize gmail.readonly and gmail.send.'
    );
  } else if (reconnectRequired) {
    setupSteps.push(
      'Click "Reconnect Gmail" in Admin Dashboard -> Integrations to grant both gmail.readonly and gmail.send.'
    );
  }

  if (redirectTargetsFrontend) {
    setupSteps.push(
      `GMAIL_REDIRECT_URI currently points to the frontend origin (${frontendOrigin}). Update it to the API Worker callback URI: ${apiOrigin}${GMAIL_CALLBACK_PATH}.`
    );
  }

  return {
    status,
    credentialsConfigured,
    clientIdConfigured,
    clientSecretConfigured,
    redirectUriConfigured,
    redirectUri,
    scope: GMAIL_REQUIRED_SCOPES.join(' '),
    requiredScopes: [...GMAIL_REQUIRED_SCOPES],
    grantedScope: tokenStore?.scope,
    readScopeGranted,
    sendScopeGranted,
    refreshTokenEnvConfigured,
    refreshTokenSavedServerSide,
    oauthSessionConnected,
    connectedEmail: tokenStore?.connectedEmail,
    connectedAt: tokenStore?.connectedAt,
    readyToRead,
    readyToSend,
    reconnectRequired,
    tokenExpired,
    ...(tokenStore?.lastRefreshError ? { lastRefreshError: tokenStore.lastRefreshError } : {}),
    ...(tokenStore?.lastRefreshErrorAt
      ? { lastRefreshErrorAt: tokenStore.lastRefreshErrorAt }
      : {}),
    missingEnvVars,
    setupSteps,
  };
}

export async function createGmailOAuthHandoffTicket(
  env: WorkerEnv,
  params: {
    adminUid: string;
    userAgent?: string;
    host?: string;
    baseOrigin?: string;
    ttlMs?: number;
  }
): Promise<{
  startUrl: string;
  startPath: string;
  ticket: string;
  redirectUri: string;
  expiresInSeconds: number;
}> {
  const clientId = (env.GMAIL_CLIENT_ID || '').trim();
  const clientSecret = (env.GMAIL_CLIENT_SECRET || '').trim();
  if (!clientId || !clientSecret) {
    throw new Error('GMAIL_CLIENT_ID and GMAIL_CLIENT_SECRET must be configured on the Worker.');
  }

  const now = Date.now();
  const ttlMs =
    typeof params.ttlMs === 'number' && Number.isFinite(params.ttlMs) && params.ttlMs > 0
      ? Math.min(params.ttlMs, HANDOFF_TICKET_TTL_MS)
      : HANDOFF_TICKET_TTL_MS;
  const ticket = randomHex(32);
  const ticketHash = await sha256HexString(ticket);
  const record: PendingGmailOAuthHandoffTicket = {
    adminUid: params.adminUid,
    uaHash: await sha256HexString((params.userAgent || '').trim()),
    hostHash: await sha256HexString(normalizeRequestHost(params.host)),
    expiresAt: now + ttlMs,
  };
  await stateKvSet(env, `${GMAIL_TICKET_PREFIX}${ticketHash}`, record, ttlMs);

  const cleanOrigin =
    params.baseOrigin && /^https?:\/\//i.test(params.baseOrigin)
      ? params.baseOrigin.replace(/\/+$/, '')
      : getCanonicalApiBaseUrlFromEnv(env);
  const startPath = `${GMAIL_START_PATH}?ticket=${encodeURIComponent(ticket)}`;

  return {
    startUrl: `${cleanOrigin}${startPath}`,
    startPath,
    ticket,
    redirectUri: getGmailRedirectUri(env, cleanOrigin),
    expiresInSeconds: Math.max(1, Math.floor(ttlMs / 1000)),
  };
}

export async function consumeGmailOAuthHandoffTicket(
  env: WorkerEnv,
  params: { ticket: string | undefined; userAgent?: string; host?: string }
): Promise<{ ok: true; adminUid: string } | { ok: false; error: string }> {
  const rawTicket = (params.ticket || '').trim();
  if (!/^[a-f0-9]{64}$/i.test(rawTicket)) {
    return {
      ok: false,
      error: 'Invalid Gmail OAuth session ticket. Please restart authorization from Admin Dashboard.',
    };
  }
  const ticketHash = await sha256HexString(rawTicket);
  const entry = await stateKvTake<PendingGmailOAuthHandoffTicket>(
    env,
    `${GMAIL_TICKET_PREFIX}${ticketHash}`
  );
  if (!entry) {
    return {
      ok: false,
      error:
        'Invalid or already used Gmail OAuth session ticket. Please click Connect or Reconnect Gmail again.',
    };
  }
  if (entry.expiresAt <= Date.now()) {
    return {
      ok: false,
      error: 'Gmail OAuth session ticket expired. Please click Connect or Reconnect Gmail again.',
    };
  }

  const actualUaHash = await sha256HexString((params.userAgent || '').trim());
  const actualHostHash = await sha256HexString(normalizeRequestHost(params.host));
  if (
    !constantTimeStringEquals(actualUaHash, entry.uaHash) ||
    !constantTimeStringEquals(actualHostHash, entry.hostHash)
  ) {
    return {
      ok: false,
      error:
        'Gmail OAuth session ticket does not match the initiating admin browser session. Please retry from Admin Dashboard.',
    };
  }
  return { ok: true, adminUid: entry.adminUid };
}

export async function createGmailOAuthAuthorizationRequest(
  env: WorkerEnv,
  adminUid: string,
  requestOrigin?: string
): Promise<{ url: string; nonce: string; redirectUri: string }> {
  const clientId = (env.GMAIL_CLIENT_ID || '').trim();
  if (!clientId) {
    throw new Error('GMAIL_CLIENT_ID is not configured on the Worker.');
  }

  const state = randomHex(32);
  const nonce = randomHex(32);
  const verifierBytes = new Uint8Array(32);
  crypto.getRandomValues(verifierBytes);
  const codeVerifier = bytesToBase64Url(verifierBytes);
  const challengeBuf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(codeVerifier));
  const codeChallenge = bytesToBase64Url(new Uint8Array(challengeBuf));
  const redirectUri = getGmailRedirectUri(env, requestOrigin);

  const record: PendingGmailOAuthState = {
    nonceHash: await sha256HexString(nonce),
    codeVerifier,
    adminUid,
    redirectUri,
    expiresAt: Date.now() + STATE_TTL_MS,
  };
  await stateKvSet(env, `${GMAIL_STATE_PREFIX}${state}`, record, STATE_TTL_MS);

  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: GMAIL_REQUIRED_SCOPES.join(' '),
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'true',
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
    state,
  });

  return {
    url: `${GOOGLE_AUTHORIZE_URL}?${params.toString()}`,
    nonce,
    redirectUri,
  };
}

export async function consumeGmailOAuthState(
  env: WorkerEnv,
  incomingState: string | undefined,
  cookieNonce: string | undefined
): Promise<PendingGmailOAuthState | null> {
  if (!incomingState || !cookieNonce) return null;
  const entry = await stateKvTake<PendingGmailOAuthState>(env, `${GMAIL_STATE_PREFIX}${incomingState}`);
  if (!entry || entry.expiresAt <= Date.now()) return null;
  const actualNonceHash = await sha256HexString(cookieNonce);
  if (!constantTimeStringEquals(entry.nonceHash, actualNonceHash)) return null;
  return entry;
}

export function renderGmailOAuthCallbackHtml(
  success: boolean,
  errorMessage?: string,
  frontendOrigin?: string
): string {
  const safeFrontendOrigin = extractOrigin(frontendOrigin) || '';
  const payload = success
    ? { type: 'OAUTH_AUTH_SUCCESS', provider: 'gmail' }
    : {
        type: 'OAUTH_AUTH_ERROR',
        provider: 'gmail',
        error: errorMessage || 'Gmail authorization failed.',
      };
  const safeJson = JSON.stringify(payload).replace(/</g, '\\u003c');
  const safeTargetOriginJson = JSON.stringify(safeFrontendOrigin).replace(/</g, '\\u003c');
  const statusHeading = success ? 'Gmail Connected' : 'Gmail Authorization Incomplete';
  const statusText = success
    ? 'Gmail API read and send permissions are now authorized. You can return to Admin Integrations.'
    : errorMessage || 'Gmail API authorization did not complete. Please close this window and retry.';

  const fallbackPath = success
    ? '/admin/integrations?gmail=connected'
    : `/admin/integrations?gmail_error=${encodeURIComponent(errorMessage || 'oauth_error')}`;
  const fallbackRedirect = safeFrontendOrigin ? `${safeFrontendOrigin}${fallbackPath}` : fallbackPath;
  const safeFallbackUrl = escapeHtml(fallbackRedirect);

  return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>English Paradise Gmail Authorization</title>
  </head>
  <body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;background:#f8fafc;color:#0f172a;margin:0;padding:24px;display:flex;align-items:center;justify-content:center;min-height:100vh;box-sizing:border-box;">
    <div style="max-width:460px;width:100%;background:#ffffff;border:1px solid #e2e8f0;border-radius:16px;padding:24px;box-shadow:0 10px 25px rgba(15,23,42,0.06);">
      <h1 style="margin:0 0 10px;font-size:18px;color:${success ? '#065f46' : '#9f1239'};">${escapeHtml(statusHeading)}</h1>
      <p style="margin:0 0 18px;font-size:14px;line-height:1.5;color:#334155;">${escapeHtml(statusText)}</p>
      <div style="display:flex;flex-wrap:wrap;gap:10px;">
        <button type="button" onclick="window.close()" style="padding:10px 16px;border-radius:10px;border:none;background:#0f2342;color:#ffffff;font-size:13px;font-weight:600;cursor:pointer;">Close Window</button>
        <a href="${safeFallbackUrl}" style="padding:10px 16px;border-radius:10px;border:1px solid #cbd5e1;background:#ffffff;color:#0f172a;font-size:13px;font-weight:600;text-decoration:none;display:inline-block;">Open Admin Integrations</a>
      </div>
    </div>
    <script>
      (function () {
        var msg = ${safeJson};
        var targetOrigin = ${safeTargetOriginJson} || window.location.origin;
        try {
          if (typeof BroadcastChannel !== 'undefined') {
            var bc = new BroadcastChannel('eclub4u_gmail_oauth');
            bc.postMessage(msg);
            bc.close();
          }
        } catch (e) {}
        if (window.opener && targetOrigin) {
          try { window.opener.postMessage(msg, targetOrigin); } catch (e) {}
          try { window.close(); } catch (e) {}
        }
      })();
    </script>
  </body>
</html>`;
}

export async function exchangeGmailAuthCode(
  env: WorkerEnv,
  code: string,
  stateRecord: PendingGmailOAuthState
): Promise<{ connectedEmail?: string; scope?: string; hasRefreshToken: boolean }> {
  const clientId = (env.GMAIL_CLIENT_ID || '').trim();
  const clientSecret = (env.GMAIL_CLIENT_SECRET || '').trim();
  if (!clientId || !clientSecret) {
    throw new GmailOAuthFlowError(
      'missing_credentials',
      'GMAIL_CLIENT_ID and GMAIL_CLIENT_SECRET must be configured on the API Worker.'
    );
  }

  const tokenResp = await fetch(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: clientId,
      client_secret: clientSecret,
      code,
      redirect_uri: stateRecord.redirectUri,
      code_verifier: stateRecord.codeVerifier,
    }),
    signal: AbortSignal.timeout(GMAIL_FETCH_TIMEOUT_MS),
  });

  const tokenData = (await tokenResp.json().catch(() => ({}))) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    scope?: string;
    error?: string;
    error_description?: string;
  };

  if (!tokenResp.ok || !tokenData.access_token) {
    const providerError = (tokenData.error || '').trim().toLowerCase();
    const providerDesc = (tokenData.error_description || '').trim();
    const combined = `${providerError} ${providerDesc}`;
    if (providerError === 'redirect_uri_mismatch' || /redirect_uri_mismatch/i.test(combined)) {
      logGmailOAuthEvent('warn', 'redirect_uri_mismatch', {
        httpStatus: tokenResp.status,
        redirectUri: stateRecord.redirectUri,
      });
      throw new GmailOAuthFlowError(
        'redirect_uri_mismatch',
        `Google rejected the OAuth callback URI (${stateRecord.redirectUri}). Verify it matches Authorized Redirect URIs in Google Cloud Console exactly.`
      );
    }
    if (providerError === 'invalid_grant' || /invalid_grant/i.test(combined)) {
      logGmailOAuthEvent('warn', 'invalid_grant', {
        httpStatus: tokenResp.status,
        redirectUri: stateRecord.redirectUri,
      });
      throw new GmailOAuthFlowError(
        'invalid_grant',
        'Google rejected the authorization code (expired, already used, or redirect/client mismatch). Click Reconnect Gmail to retry.'
      );
    }
    logGmailOAuthEvent('warn', 'token_exchange_failed', {
      httpStatus: tokenResp.status,
      providerError: providerError || 'unknown',
      redirectUri: stateRecord.redirectUri,
    });
    throw new GmailOAuthFlowError(
      'token_exchange_failed',
      providerDesc || providerError || `Gmail token exchange failed (HTTP ${tokenResp.status}).`
    );
  }

  const missingScopes: string[] = [];
  if (!hasGmailReadScope(tokenData.scope, false)) missingScopes.push(GMAIL_READONLY_SCOPE);
  if (!hasGmailSendScope(tokenData.scope, false)) missingScopes.push(GMAIL_SEND_SCOPE);
  if (missingScopes.length > 0) {
    logGmailOAuthEvent('warn', 'missing_scopes', {
      missingCount: missingScopes.length,
      readScopeGranted: hasGmailReadScope(tokenData.scope, false),
      sendScopeGranted: hasGmailSendScope(tokenData.scope, false),
    });
    throw new GmailOAuthFlowError(
      'missing_scopes',
      `Google OAuth did not grant required Gmail permissions (${missingScopes.join(', ')}).`
    );
  }

  const existing = await getServerTokenStore(env);
  const existingHasSendScope = hasGmailSendScope(existing?.scope, false);
  const existingUsableRefreshToken =
    existing?.refreshToken && !existing.tokenExpired && existingHasSendScope
      ? existing.refreshToken
      : '';
  const incomingRefreshToken = (tokenData.refresh_token || '').trim();
  const envRefreshToken = (env.GMAIL_REFRESH_TOKEN || '').trim();

  if (!incomingRefreshToken && !existingUsableRefreshToken && !envRefreshToken) {
    logGmailOAuthEvent('warn', 'missing_refresh_token', {
      hadExistingToken: Boolean(existing?.refreshToken),
      existingTokenExpired: Boolean(existing?.tokenExpired),
      existingHadSendScope: existingHasSendScope,
      redirectUri: stateRecord.redirectUri,
    });
    throw new GmailOAuthFlowError(
      'missing_refresh_token',
      'Google did not return an offline refresh token with gmail.send and gmail.readonly permissions. Remove prior app access at myaccount.google.com/permissions and reconnect with consent.'
    );
  }

  let connectedEmail: string | undefined;
  try {
    const profileResp = await fetch(`${GMAIL_API_BASE}/profile`, {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
      signal: AbortSignal.timeout(GMAIL_FETCH_TIMEOUT_MS),
    });
    if (profileResp.ok) {
      const profile = (await profileResp.json().catch(() => ({}))) as { emailAddress?: string };
      if (profile.emailAddress) connectedEmail = profile.emailAddress;
    }
  } catch {
    // Optional lookup
  }

  const refreshToken = incomingRefreshToken || existingUsableRefreshToken || undefined;
  const expiresInMs = Math.max(60, Number(tokenData.expires_in || 3600)) * 1000;
  const recordToPersist: ServerGmailTokenStore = {
    accessToken: tokenData.access_token,
    ...(refreshToken ? { refreshToken } : {}),
    expiresAt: Date.now() + expiresInMs,
    scope: tokenData.scope,
    connectedEmail: connectedEmail || existing?.connectedEmail,
    connectedByUid: stateRecord.adminUid,
    connectedAt: new Date().toISOString(),
  };

  try {
    await setServerTokenStore(env, recordToPersist);
  } catch (err) {
    logGmailOAuthEvent('warn', 'persistence_write_failed', {
      reason: err instanceof Error ? err.message.slice(0, 120) : 'write_error',
    });
    throw new GmailOAuthFlowError(
      'persistence_failed',
      'Failed to persist Gmail OAuth tokens in Durable Object storage. Please retry.'
    );
  }

  // Read-back confirmation: never report success unless persistence is confirmed.
  const persisted = await getServerTokenStore(env);
  const persistedHasRefreshToken = Boolean(persisted?.refreshToken || envRefreshToken);
  const persistedReadOk = hasGmailReadScope(persisted?.scope, Boolean(envRefreshToken));
  const persistedSendOk = hasGmailSendScope(persisted?.scope, Boolean(envRefreshToken));
  if (!persisted || persisted.tokenExpired || !persistedHasRefreshToken || !persistedReadOk || !persistedSendOk) {
    logGmailOAuthEvent('warn', 'persistence_verification_failed', {
      found: Boolean(persisted),
      hasRefreshToken: persistedHasRefreshToken,
      readScopeGranted: persistedReadOk,
      sendScopeGranted: persistedSendOk,
      tokenExpired: Boolean(persisted?.tokenExpired),
    });
    throw new GmailOAuthFlowError(
      'persistence_failed',
      'Gmail OAuth tokens could not be confirmed after saving. Please reconnect Gmail.'
    );
  }

  logGmailOAuthEvent('info', 'callback_succeeded', {
    connectedEmail: persisted.connectedEmail || 'unknown',
    hasRefreshToken: persistedHasRefreshToken,
    readScopeGranted: persistedReadOk,
    sendScopeGranted: persistedSendOk,
    redirectUri: stateRecord.redirectUri,
  });

  return {
    connectedEmail: persisted.connectedEmail,
    scope: persisted.scope,
    hasRefreshToken: persistedHasRefreshToken,
  };
}

export async function disconnectGmailOAuthSession(env: WorkerEnv): Promise<void> {
  await setServerTokenStore(env, null);
}

async function getValidGmailAccessToken(env: WorkerEnv): Promise<string> {
  const existing = await getServerTokenStore(env);
  if (existing?.accessToken && existing.expiresAt - Date.now() > 60_000) {
    return existing.accessToken;
  }

  const clientId = (env.GMAIL_CLIENT_ID || '').trim();
  const clientSecret = (env.GMAIL_CLIENT_SECRET || '').trim();
  const refreshToken = (env.GMAIL_REFRESH_TOKEN || '').trim() || existing?.refreshToken || '';

  if (!clientId || !clientSecret || !refreshToken) {
    throw new Error(
      'Gmail API is not authorized yet. Configure GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, and GMAIL_REFRESH_TOKEN (or connect via Admin Gmail OAuth).'
    );
  }

  const resp = await fetch(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
    }),
    signal: AbortSignal.timeout(GMAIL_FETCH_TIMEOUT_MS),
  });

  const data = (await resp.json().catch(() => ({}))) as {
    access_token?: string;
    expires_in?: number;
    scope?: string;
    error?: string;
    error_description?: string;
  };

  if (!resp.ok || !data.access_token) {
    const rawErr =
      data.error_description ||
      data.error ||
      `Failed to refresh Gmail access token (${resp.status}).`;
    const isInvalidGrant =
      data.error === 'invalid_grant' ||
      /invalid_grant|expired or revoked|token has been expired or revoked/i.test(rawErr);
    if (isInvalidGrant && existing) {
      await setServerTokenStore(env, {
        ...existing,
        accessToken: '',
        expiresAt: 0,
        tokenExpired: true,
        lastRefreshError:
          'Saved Gmail OAuth refresh token expired or was revoked by Google. Click "Reconnect Gmail" to re-authorize.',
        lastRefreshErrorAt: new Date().toISOString(),
      });
    }
    const err = new Error(
      isInvalidGrant
        ? 'Saved Gmail OAuth refresh token expired or was revoked by Google. Click "Reconnect Gmail" in Admin Dashboard -> Integrations.'
        : rawErr
    ) as Error & { reconnectRequired?: boolean; httpStatus?: number };
    err.reconnectRequired = isInvalidGrant;
    err.httpStatus = resp.status;
    throw err;
  }

  const expiresInMs = Math.max(60, Number(data.expires_in || 3600)) * 1000;
  await setServerTokenStore(env, {
    accessToken: data.access_token,
    refreshToken,
    expiresAt: Date.now() + expiresInMs,
    scope: data.scope || existing?.scope,
    connectedEmail: existing?.connectedEmail,
    connectedByUid: existing?.connectedByUid,
    connectedAt: existing?.connectedAt,
  });

  return data.access_token;
}

interface GmailMessagePart {
  mimeType?: string;
  filename?: string;
  headers?: { name?: string; value?: string }[];
  body?: { attachmentId?: string; size?: number; data?: string };
  parts?: GmailMessagePart[];
}

interface GmailMessageRaw {
  id: string;
  threadId?: string;
  snippet?: string;
  internalDate?: string;
  payload?: GmailMessagePart;
}

function getHeaderValue(part: GmailMessagePart | undefined, headerName: string): string {
  const headers = part?.headers || [];
  const lower = headerName.toLowerCase();
  return headers.find((h) => (h.name || '').toLowerCase() === lower)?.value || '';
}

function decodeBase64UrlUtf8(data: string | undefined): string {
  if (!data) return '';
  try {
    return new TextDecoder().decode(base64UrlToBytes(data));
  } catch {
    return '';
  }
}

function extractPlainTextAndAttachments(root: GmailMessagePart | undefined): {
  plainText: string;
  attachments: GmailPaymentAttachmentSummary[];
} {
  let plainText = '';
  let htmlFallback = '';
  const attachments: GmailPaymentAttachmentSummary[] = [];

  const walk = (part: GmailMessagePart | undefined) => {
    if (!part) return;
    const mime = (part.mimeType || '').toLowerCase();
    const attachmentId = part.body?.attachmentId;
    const filename = (part.filename || '').trim();

    if (attachmentId && filename) {
      attachments.push({
        attachmentId,
        filename: safeBasename(filename).slice(0, 180) || 'attachment',
        mimeType: mime || 'application/octet-stream',
        size: Number(part.body?.size || 0),
      });
    } else if (mime === 'text/plain' && part.body?.data && !plainText) {
      plainText = decodeBase64UrlUtf8(part.body.data);
    } else if (mime === 'text/html' && part.body?.data && !htmlFallback) {
      htmlFallback = decodeBase64UrlUtf8(part.body.data);
    }

    if (Array.isArray(part.parts)) {
      for (const child of part.parts) walk(child);
    }
  };
  walk(root);

  const rawText =
    plainText ||
    htmlFallback
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

  return { plainText: rawText.slice(0, 4000), attachments };
}

function extractPaymentHints(text: string) {
  const subMatch = text.match(/Payment Request ID:\s*([a-zA-Z0-9_-]{4,120})/i);
  const txMatch = text.match(/Transaction ID(?:\s*\/\s*Reference)?:\s*([^\r\n]{2,120})/i);
  const emailMatch = text.match(/Student Email:\s*([^\s\r\n]+@[^\s\r\n]+)/i);
  return {
    subscriptionId: subMatch?.[1]?.trim(),
    transactionId: txMatch?.[1]?.trim(),
    studentEmail: emailMatch?.[1]?.trim(),
  };
}

function toPaymentMessageSummary(raw: GmailMessageRaw): GmailPaymentMessageSummary {
  const { plainText, attachments } = extractPlainTextAndAttachments(raw.payload);
  const internalMs = Number(raw.internalDate || 0);
  return {
    id: raw.id,
    threadId: raw.threadId,
    subject: getHeaderValue(raw.payload, 'Subject') || '(No Subject)',
    from: getHeaderValue(raw.payload, 'From'),
    to: getHeaderValue(raw.payload, 'To'),
    date: getHeaderValue(raw.payload, 'Date'),
    receivedAtIso:
      Number.isFinite(internalMs) && internalMs > 0 ? new Date(internalMs).toISOString() : undefined,
    snippet: raw.snippet || '',
    plainTextPreview: plainText,
    extractedHints: extractPaymentHints(plainText || raw.snippet || ''),
    attachments,
  };
}

export async function listPaymentNotificationMessages(
  env: WorkerEnv,
  options?: {
    query?: string;
    maxResults?: number;
    transactionId?: string;
    studentEmail?: string;
  }
): Promise<{ messages: GmailPaymentMessageSummary[]; queryUsed: string }> {
  const accessToken = await getValidGmailAccessToken(env);
  const maxResults = Math.max(1, Math.min(20, Math.floor(Number(options?.maxResults || 10))));
  const parts: string[] = [];

  const customQ = (options?.query || '').replace(/[\r\n\0]+/g, ' ').trim().slice(0, 200);
  parts.push(customQ || 'subject:("Membership Payment Request" OR "English Paradise" OR "EClub4U" OR "English4U")');

  const txFilter = (options?.transactionId || '').replace(/[\r\n\0"]+/g, '').trim().slice(0, 120);
  if (txFilter) parts.push(`"${txFilter}"`);

  const emailFilter = (options?.studentEmail || '').replace(/[\r\n\0"]+/g, '').trim().slice(0, 160);
  if (emailFilter) parts.push(`"${emailFilter}"`);

  const queryUsed = parts.join(' ');
  const listUrl = new URL(`${GMAIL_API_BASE}/messages`);
  listUrl.searchParams.set('q', queryUsed);
  listUrl.searchParams.set('maxResults', String(maxResults));

  const listResp = await fetch(listUrl.toString(), {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(GMAIL_FETCH_TIMEOUT_MS),
  });
  const listData = (await listResp.json().catch(() => ({}))) as {
    messages?: { id: string }[];
    error?: { message?: string };
  };
  if (!listResp.ok) {
    throw new Error(
      listData?.error?.message || `Gmail API messages.list failed (${listResp.status}).`
    );
  }

  const refs = Array.isArray(listData.messages) ? listData.messages.slice(0, maxResults) : [];
  const details = await Promise.all(
    refs.map(async (ref) => {
      if (!/^[a-zA-Z0-9_-]{4,128}$/.test(ref.id)) return null;
      const msgResp = await fetch(
        `${GMAIL_API_BASE}/messages/${encodeURIComponent(ref.id)}?format=full`,
        {
          headers: { Authorization: `Bearer ${accessToken}` },
          signal: AbortSignal.timeout(GMAIL_FETCH_TIMEOUT_MS),
        }
      );
      if (!msgResp.ok) return null;
      const raw = (await msgResp.json().catch(() => null)) as GmailMessageRaw | null;
      return raw ? toPaymentMessageSummary(raw) : null;
    })
  );

  return {
    messages: details.filter((m): m is GmailPaymentMessageSummary => m !== null),
    queryUsed,
  };
}

export async function getGmailPaymentMessageDetail(
  env: WorkerEnv,
  messageId: string
): Promise<GmailPaymentMessageSummary> {
  if (!/^[a-zA-Z0-9_-]{4,128}$/.test(messageId)) {
    throw new Error('Invalid Gmail message ID.');
  }
  const accessToken = await getValidGmailAccessToken(env);
  const resp = await fetch(
    `${GMAIL_API_BASE}/messages/${encodeURIComponent(messageId)}?format=full`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(GMAIL_FETCH_TIMEOUT_MS),
    }
  );
  const raw = (await resp.json().catch(() => ({}))) as GmailMessageRaw & {
    error?: { message?: string };
  };
  if (!resp.ok || !raw?.id) {
    throw new Error(raw?.error?.message || `Unable to retrieve Gmail message (${resp.status}).`);
  }
  return toPaymentMessageSummary(raw);
}

const ALLOWED_GMAIL_ATTACHMENT_MIMES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/gif',
  'application/pdf',
]);

export async function getGmailAttachmentBinary(
  env: WorkerEnv,
  messageId: string,
  attachmentId: string
): Promise<{ bytes: Uint8Array; mimeType: string; filename: string }> {
  if (!/^[a-zA-Z0-9_-]{4,128}$/.test(messageId)) {
    throw new Error('Invalid Gmail message ID.');
  }
  if (!/^[a-zA-Z0-9_-]{4,512}$/.test(attachmentId)) {
    throw new Error('Invalid Gmail attachment ID.');
  }

  const detail = await getGmailPaymentMessageDetail(env, messageId);
  const meta = detail.attachments.find((a) => a.attachmentId === attachmentId);
  if (!meta) {
    throw new Error('Attachment not found on the requested message.');
  }

  const cleanMime = meta.mimeType.toLowerCase();
  if (!ALLOWED_GMAIL_ATTACHMENT_MIMES.has(cleanMime)) {
    throw new Error('Unsupported attachment type. Only receipt images and PDFs are permitted.');
  }

  const accessToken = await getValidGmailAccessToken(env);
  const resp = await fetch(
    `${GMAIL_API_BASE}/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(GMAIL_FETCH_TIMEOUT_MS),
    }
  );
  const data = (await resp.json().catch(() => ({}))) as {
    data?: string;
    error?: { message?: string };
  };

  if (!resp.ok || !data.data) {
    throw new Error(data?.error?.message || `Unable to download Gmail attachment (${resp.status}).`);
  }

  return {
    bytes: base64UrlToBytes(data.data),
    mimeType: cleanMime === 'image/jpg' ? 'image/jpeg' : cleanMime,
    filename: meta.filename || 'payment-attachment',
  };
}

const MIME_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function sanitizeMimeHeaderValue(raw: string): string {
  return raw.replace(/[\r\n\0]+/g, ' ').trim();
}

function encodeRfc2047Utf8(raw: string): string {
  const bytes = new TextEncoder().encode(sanitizeMimeHeaderValue(raw));
  return `=?UTF-8?B?${bytesToBase64(bytes)}?=`;
}

function wrapBase6476(b64: string): string {
  if (!b64) return '';
  const lines: string[] = [];
  for (let i = 0; i < b64.length; i += 76) {
    lines.push(b64.slice(i, i + 76));
  }
  return lines.join('\r\n');
}

export function buildGmailMimeMessage(input: {
  to: string;
  from?: string;
  replyTo?: string;
  subject: string;
  text: string;
  html: string;
  attachment?: { filename: string; bytes: Uint8Array; mimeType: string };
}): string {
  const mixedBoundary = `eclub4u_mix_${randomHex(12)}`;
  const altBoundary = `eclub4u_alt_${randomHex(12)}`;
  const enc = new TextEncoder();

  const cleanTo = sanitizeMimeHeaderValue(input.to);
  const cleanFrom = input.from ? sanitizeMimeHeaderValue(input.from) : '';
  const cleanReplyTo = input.replyTo ? sanitizeMimeHeaderValue(input.replyTo) : '';

  const headers: string[] = ['MIME-Version: 1.0'];
  if (cleanFrom && MIME_EMAIL_RE.test(cleanFrom)) headers.push(`From: ${cleanFrom}`);
  headers.push(`To: ${cleanTo}`);
  if (cleanReplyTo && MIME_EMAIL_RE.test(cleanReplyTo)) headers.push(`Reply-To: ${cleanReplyTo}`);
  headers.push(`Subject: ${encodeRfc2047Utf8(input.subject)}`);
  headers.push(`Date: ${new Date().toUTCString()}`);
  headers.push(`Content-Type: multipart/mixed; boundary="${mixedBoundary}"`);

  const parts: string[] = [
    headers.join('\r\n'),
    '',
    `--${mixedBoundary}`,
    `Content-Type: multipart/alternative; boundary="${altBoundary}"`,
    '',
    `--${altBoundary}`,
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    wrapBase6476(bytesToBase64(enc.encode(input.text))),
    '',
    `--${altBoundary}`,
    'Content-Type: text/html; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    wrapBase6476(bytesToBase64(enc.encode(input.html))),
    '',
    `--${altBoundary}--`,
  ];

  if (input.attachment && input.attachment.bytes.byteLength > 0) {
    const safeFilename =
      safeBasename(sanitizeMimeHeaderValue(input.attachment.filename))
        .replace(/[^a-zA-Z0-9._-]/g, '_')
        .slice(0, 120) || 'payment-screenshot.png';
    const safeMime = sanitizeMimeHeaderValue(input.attachment.mimeType) || 'application/octet-stream';

    parts.push(
      `--${mixedBoundary}`,
      `Content-Type: ${safeMime}; name="${safeFilename}"`,
      'Content-Transfer-Encoding: base64',
      `Content-Disposition: attachment; filename="${safeFilename}"`,
      '',
      wrapBase6476(bytesToBase64(input.attachment.bytes))
    );
  }

  parts.push(`--${mixedBoundary}--`, '');
  return parts.join('\r\n');
}

export async function sendEmailViaGmailApi(
  env: WorkerEnv,
  params: {
    to: string;
    replyTo?: string;
    subject: string;
    text: string;
    html: string;
    attachment?: { filename: string; bytes: Uint8Array; mimeType: string };
  }
): Promise<{
  ok: boolean;
  emailId?: string;
  recipient: string;
  fromEmail?: string;
  httpStatus?: number;
  error?: string;
  reconnectRequired?: boolean;
  missingEnvVars?: string[];
  setupSteps?: string[];
}> {
  const diag = await getGmailConfigDiagnostics(env);
  let cleanRecipient = sanitizeMimeHeaderValue(params.to || diag.connectedEmail || '');

  if (!diag.credentialsConfigured || (!diag.oauthSessionConnected && !diag.refreshTokenEnvConfigured)) {
    return {
      ok: false,
      recipient: cleanRecipient,
      error:
        'Admin Gmail API is not connected yet. Connect Gmail in Admin Dashboard -> Integrations to send payment screenshots.',
      reconnectRequired: false,
      missingEnvVars: diag.missingEnvVars,
      setupSteps: diag.setupSteps,
    };
  }

  if (diag.reconnectRequired || !diag.sendScopeGranted) {
    return {
      ok: false,
      recipient: cleanRecipient,
      httpStatus: 403,
      error:
        'Gmail OAuth session is missing send permission (gmail.send). Click "Reconnect Gmail" in Admin Dashboard -> Integrations.',
      reconnectRequired: true,
      missingEnvVars: diag.missingEnvVars,
      setupSteps: diag.setupSteps,
    };
  }

  try {
    const accessToken = await getValidGmailAccessToken(env);
    const store = await getServerTokenStore(env);
    let senderEmail = store?.connectedEmail;

    if (!senderEmail || !MIME_EMAIL_RE.test(cleanRecipient)) {
      try {
        const profileResp = await fetch(`${GMAIL_API_BASE}/profile`, {
          headers: { Authorization: `Bearer ${accessToken}` },
          signal: AbortSignal.timeout(GMAIL_FETCH_TIMEOUT_MS),
        });
        if (profileResp.ok) {
          const profile = (await profileResp.json().catch(() => ({}))) as { emailAddress?: string };
          if (profile.emailAddress && MIME_EMAIL_RE.test(profile.emailAddress)) {
            senderEmail = profile.emailAddress;
            if (store) {
              await setServerTokenStore(env, { ...store, connectedEmail: profile.emailAddress });
            }
          }
        }
      } catch {
        // Optional lookup
      }
    }

    if (!MIME_EMAIL_RE.test(cleanRecipient) && senderEmail && MIME_EMAIL_RE.test(senderEmail)) {
      cleanRecipient = senderEmail;
    }

    if (!MIME_EMAIL_RE.test(cleanRecipient)) {
      return {
        ok: false,
        recipient: cleanRecipient,
        error: 'Configured Admin notification Gmail address is invalid.',
      };
    }

    const mimeMessage = buildGmailMimeMessage({
      to: cleanRecipient,
      from: senderEmail,
      replyTo: params.replyTo,
      subject: params.subject,
      text: params.text,
      html: params.html,
      attachment: params.attachment,
    });
    const mimeBytes = new TextEncoder().encode(mimeMessage);
    const useMediaUpload =
      Boolean(params.attachment) || mimeBytes.byteLength > GMAIL_MEDIA_UPLOAD_THRESHOLD_BYTES;

    const sendResp = useMediaUpload
      ? await fetch(GMAIL_UPLOAD_SEND_URL, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'message/rfc822',
          },
          body: mimeMessage,
          signal: AbortSignal.timeout(GMAIL_SEND_TIMEOUT_MS),
        })
      : await fetch(`${GMAIL_API_BASE}/messages/send`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ raw: bytesToBase64Url(mimeBytes) }),
          signal: AbortSignal.timeout(GMAIL_SEND_TIMEOUT_MS),
        });

    const sendData = (await sendResp.json().catch(() => ({}))) as {
      id?: string;
      error?: {
        message?: string;
        errors?: { reason?: string }[];
      };
    };

    if (!sendResp.ok || !sendData?.id) {
      const apiMsg = sendData?.error?.message || `Gmail send failed (HTTP ${sendResp.status}).`;
      const reason = sendData?.error?.errors?.[0]?.reason || '';
      const insufficientScope =
        sendResp.status === 401 ||
        (sendResp.status === 403 &&
          /insufficient|scope|permission|ACCESS_TOKEN_SCOPE_INSUFFICIENT/i.test(`${apiMsg} ${reason}`));
      const quotaExceeded =
        sendResp.status === 429 ||
        /quota|rateLimitExceeded|userRateLimitExceeded|dailyLimitExceeded/i.test(`${apiMsg} ${reason}`);

      return {
        ok: false,
        recipient: cleanRecipient,
        fromEmail: senderEmail,
        httpStatus: sendResp.status,
        reconnectRequired: insufficientScope,
        error: insufficientScope
          ? `Gmail OAuth permission gmail.send is not granted or authorization expired (HTTP ${sendResp.status}). Click "Reconnect Gmail" in Admin Integrations.`
          : quotaExceeded
            ? `Gmail sending quota was temporarily reached (HTTP ${sendResp.status}). Payment submission is saved and can be retried shortly.`
            : apiMsg,
        ...(insufficientScope ? { setupSteps: diag.setupSteps } : {}),
      };
    }

    return {
      ok: true,
      emailId: sendData.id,
      recipient: cleanRecipient,
      fromEmail: senderEmail,
      httpStatus: sendResp.status,
    };
  } catch (err) {
    const typedErr = err as Error & { reconnectRequired?: boolean; httpStatus?: number };
    return {
      ok: false,
      recipient: cleanRecipient,
      httpStatus: typedErr?.httpStatus,
      reconnectRequired: Boolean(typedErr?.reconnectRequired),
      error: typedErr instanceof Error ? typedErr.message : 'Unable to send email via Gmail API.',
      ...(typedErr?.reconnectRequired ? { setupSteps: diag.setupSteps } : {}),
    };
  }
}
