import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

export const GMAIL_START_PATH = '/api/gmail/oauth/start';
export const GMAIL_CALLBACK_PATH = '/api/gmail/oauth/callback';
export const GMAIL_STATE_COOKIE_NAME = 'eclub4u_gmail_oauth_nonce';
export const GMAIL_READONLY_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
export const GMAIL_SEND_SCOPE = 'https://www.googleapis.com/auth/gmail.send';
export const GMAIL_REQUIRED_SCOPES = [GMAIL_READONLY_SCOPE, GMAIL_SEND_SCOPE];

const GOOGLE_AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GMAIL_API_BASE = 'https://gmail.googleapis.com/gmail/v1/users/me';
const GMAIL_UPLOAD_SEND_URL =
  'https://gmail.googleapis.com/upload/gmail/v1/users/me/messages/send?uploadType=media';
const GMAIL_FETCH_TIMEOUT_MS = 15_000;
const GMAIL_SEND_TIMEOUT_MS = 25_000;
const GMAIL_MEDIA_UPLOAD_THRESHOLD_BYTES = 1_500_000; // Use direct RFC 2822 upload above ~1.5MB to avoid JSON base64url double-bloat (HTTP 413)

const PRIVATE_GMAIL_TOKEN_PATH = process.env.VERCEL
  ? path.resolve('/tmp', 'eclub4u-gmail-oauth-tokens.json')
  : path.resolve(process.cwd(), 'uploads', 'private', 'gmail-oauth-tokens.json');

const STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const MAX_PENDING_STATES = 500;
const HANDOFF_TICKET_TTL_MS = 90 * 1000; // 90 seconds
const MAX_PENDING_HANDOFF_TICKETS = 200;
const OAUTH_ERROR_TTL_MS = 5 * 60 * 1000; // 5 minutes
const MAX_TRACKED_OAUTH_ERRORS = 100;

interface PendingGmailOAuthState {
  nonceHash: string;
  codeVerifier: string;
  adminUid: string;
  redirectUri: string;
  expiresAt: number;
}

interface PendingGmailOAuthHandoffTicket {
  adminUid: string;
  uaHash: string;
  hostHash: string;
  expiresAt: number;
}

interface TrackedGmailOAuthError {
  error: string;
  at: string;
  expiresAt: number;
}

interface ServerGmailTokenStore {
  accessToken: string;
  refreshToken?: string;
  expiresAt: number;
  scope?: string;
  connectedEmail?: string;
  connectedByUid?: string;
  connectedAt?: string;
}

const globalGmailStore = globalThis as typeof globalThis & {
  __eclub4uGmailPendingStates?: Map<string, PendingGmailOAuthState>;
  __eclub4uGmailHandoffTickets?: Map<string, PendingGmailOAuthHandoffTicket>;
  __eclub4uGmailOAuthErrors?: Map<string, TrackedGmailOAuthError>;
  __eclub4uGmailTokenStore?: ServerGmailTokenStore | null;
};

const pendingGmailStates = (globalGmailStore.__eclub4uGmailPendingStates ??= new Map());
const pendingGmailHandoffTickets = (globalGmailStore.__eclub4uGmailHandoffTickets ??= new Map());
const trackedGmailOAuthErrors = (globalGmailStore.__eclub4uGmailOAuthErrors ??= new Map());

function readServerTokenFile(): ServerGmailTokenStore | null {
  try {
    if (!fs.existsSync(PRIVATE_GMAIL_TOKEN_PATH)) return null;
    const raw = fs.readFileSync(PRIVATE_GMAIL_TOKEN_PATH, 'utf8');
    const parsed = JSON.parse(raw) as Partial<ServerGmailTokenStore>;
    if (!parsed || (!parsed.refreshToken && !parsed.accessToken)) {
      return null;
    }
    return {
      accessToken: typeof parsed.accessToken === 'string' ? parsed.accessToken : '',
      refreshToken: typeof parsed.refreshToken === 'string' ? parsed.refreshToken : undefined,
      expiresAt: typeof parsed.expiresAt === 'number' ? parsed.expiresAt : 0,
      scope: typeof parsed.scope === 'string' ? parsed.scope : undefined,
      connectedEmail:
        typeof parsed.connectedEmail === 'string' ? parsed.connectedEmail : undefined,
      connectedByUid:
        typeof parsed.connectedByUid === 'string' ? parsed.connectedByUid : undefined,
      connectedAt: typeof parsed.connectedAt === 'string' ? parsed.connectedAt : undefined,
    };
  } catch {
    return null;
  }
}

function getServerTokenStore(): ServerGmailTokenStore | null {
  if (globalGmailStore.__eclub4uGmailTokenStore) {
    return globalGmailStore.__eclub4uGmailTokenStore;
  }
  const fromDisk = readServerTokenFile();
  if (fromDisk) {
    globalGmailStore.__eclub4uGmailTokenStore = fromDisk;
  }
  return fromDisk;
}

function setServerTokenStore(next: ServerGmailTokenStore | null): void {
  globalGmailStore.__eclub4uGmailTokenStore = next;
  try {
    if (!next) {
      if (fs.existsSync(PRIVATE_GMAIL_TOKEN_PATH)) {
        fs.unlinkSync(PRIVATE_GMAIL_TOKEN_PATH);
      }
      return;
    }
    const dir = path.dirname(PRIVATE_GMAIL_TOKEN_PATH);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(PRIVATE_GMAIL_TOKEN_PATH, JSON.stringify(next, null, 2), {
      encoding: 'utf8',
      mode: 0o600,
    });
  } catch {
    // Keep in-memory token store active even if disk write fails in read-only env
  }
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function sha256Base64Url(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('base64url');
}

export function parseCookieHeader(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  const pairs = cookieHeader.split(';');
  for (const part of pairs) {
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
  return (rawHost || '')
    .trim()
    .toLowerCase()
    .replace(/:(80|443)$/, '');
}

export function getAppBaseUrlFromEnv(): string {
  const raw = (process.env['APP_URL'] || '').trim().replace(/\/+$/, '');
  if (raw && raw !== 'MY_APP_URL' && /^https?:\/\//i.test(raw)) {
    return raw;
  }
  return 'http://localhost:3000';
}

export function getGmailRedirectUri(requestOrigin?: string): string {
  const configured = (process.env['GMAIL_REDIRECT_URI'] || '').trim();
  if (configured && /^https?:\/\//i.test(configured)) {
    return configured.replace(/\/+$/, '');
  }
  const envBase = (process.env['APP_URL'] || '').trim().replace(/\/+$/, '');
  if (envBase && envBase !== 'MY_APP_URL' && /^https?:\/\//i.test(envBase)) {
    return `${envBase}${GMAIL_CALLBACK_PATH}`;
  }
  if (requestOrigin && /^https?:\/\//i.test(requestOrigin)) {
    return `${requestOrigin.replace(/\/+$/, '')}${GMAIL_CALLBACK_PATH}`;
  }
  return `${getAppBaseUrlFromEnv()}${GMAIL_CALLBACK_PATH}`;
}

export function recordGmailOAuthError(adminUid: string, error: string): void {
  if (!adminUid) return;
  const now = Date.now();
  for (const [uid, entry] of trackedGmailOAuthErrors.entries()) {
    if (entry.expiresAt <= now) trackedGmailOAuthErrors.delete(uid);
  }
  while (trackedGmailOAuthErrors.size >= MAX_TRACKED_OAUTH_ERRORS) {
    const oldest = trackedGmailOAuthErrors.keys().next().value;
    if (!oldest) break;
    trackedGmailOAuthErrors.delete(oldest);
  }
  trackedGmailOAuthErrors.set(adminUid, {
    error: String(error || 'Gmail authorization failed.').slice(0, 500),
    at: new Date(now).toISOString(),
    expiresAt: now + OAUTH_ERROR_TTL_MS,
  });
}

export function clearGmailOAuthError(adminUid: string): void {
  if (!adminUid) return;
  trackedGmailOAuthErrors.delete(adminUid);
}

export function getGmailOAuthError(adminUid: string): { error: string; at: string } | undefined {
  if (!adminUid) return undefined;
  const entry = trackedGmailOAuthErrors.get(adminUid);
  if (!entry) return undefined;
  if (entry.expiresAt <= Date.now()) {
    trackedGmailOAuthErrors.delete(adminUid);
    return undefined;
  }
  return { error: entry.error, at: entry.at };
}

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
  missingEnvVars: string[];
  setupSteps: string[];
}

function parseGrantedScopes(scopeString: string | undefined): Set<string> {
  if (!scopeString) return new Set();
  return new Set(
    scopeString
      .split(/\s+/)
      .map((s) => s.trim())
      .filter(Boolean)
  );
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

export function getGmailConfigDiagnostics(): GmailConfigDiagnostics {
  const clientId = (process.env['GMAIL_CLIENT_ID'] || '').trim();
  const clientSecret = (process.env['GMAIL_CLIENT_SECRET'] || '').trim();
  const configuredRedirect = (process.env['GMAIL_REDIRECT_URI'] || '').trim();
  const envRefreshToken = (process.env['GMAIL_REFRESH_TOKEN'] || '').trim();
  const tokenStore = getServerTokenStore();

  const clientIdConfigured = Boolean(clientId);
  const clientSecretConfigured = Boolean(clientSecret);
  const credentialsConfigured = clientIdConfigured && clientSecretConfigured;
  const redirectUriConfigured = Boolean(configuredRedirect && /^https?:\/\//i.test(configuredRedirect));
  const refreshTokenEnvConfigured = Boolean(envRefreshToken);
  const refreshTokenSavedServerSide = Boolean(tokenStore?.refreshToken);
  const oauthSessionConnected = Boolean(tokenStore && (tokenStore.refreshToken || tokenStore.accessToken));
  const redirectUri = getGmailRedirectUri();

  const hasAuthToken = refreshTokenEnvConfigured || oauthSessionConnected;
  const readScopeGranted =
    hasAuthToken && hasGmailReadScope(tokenStore?.scope, refreshTokenEnvConfigured);
  const sendScopeGranted =
    hasAuthToken && hasGmailSendScope(tokenStore?.scope, refreshTokenEnvConfigured);

  const readyToRead = credentialsConfigured && hasAuthToken && readScopeGranted;
  const readyToSend = credentialsConfigured && hasAuthToken && sendScopeGranted;
  const reconnectRequired =
    credentialsConfigured && hasAuthToken && (!readScopeGranted || !sendScopeGranted);

  const missingEnvVars: string[] = [];
  if (!clientIdConfigured) missingEnvVars.push('GMAIL_CLIENT_ID');
  if (!clientSecretConfigured) missingEnvVars.push('GMAIL_CLIENT_SECRET');
  if (!hasAuthToken) {
    missingEnvVars.push('GMAIL_REFRESH_TOKEN (or authorize via Connect Gmail)');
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
      'Add GMAIL_CLIENT_ID and GMAIL_CLIENT_SECRET in AI Studio Settings > Secrets and apply them to the environment.'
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
  if (reconnectRequired) {
    setupSteps.push(
      'Your existing Gmail OAuth connection does not include gmail.send permission yet. Click "Reconnect Gmail" in Admin Dashboard -> Integrations to grant both gmail.readonly and gmail.send.'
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
    missingEnvVars,
    setupSteps,
  };
}

export function createGmailOAuthHandoffTicket(params: {
  adminUid: string;
  userAgent?: string;
  host?: string;
  baseOrigin?: string;
  ttlMs?: number;
}): {
  startUrl: string;
  startPath: string;
  ticket: string;
  redirectUri: string;
  expiresInSeconds: number;
} {
  const clientId = (process.env['GMAIL_CLIENT_ID'] || '').trim();
  const clientSecret = (process.env['GMAIL_CLIENT_SECRET'] || '').trim();
  if (!clientId || !clientSecret) {
    throw new Error('GMAIL_CLIENT_ID and GMAIL_CLIENT_SECRET must be configured on the server.');
  }

  const now = Date.now();
  for (const [k, entry] of pendingGmailHandoffTickets.entries()) {
    if (entry.expiresAt <= now) pendingGmailHandoffTickets.delete(k);
  }
  while (pendingGmailHandoffTickets.size >= MAX_PENDING_HANDOFF_TICKETS) {
    const oldest = pendingGmailHandoffTickets.keys().next().value;
    if (!oldest) break;
    pendingGmailHandoffTickets.delete(oldest);
  }

  const ttlMs =
    typeof params.ttlMs === 'number' && Number.isFinite(params.ttlMs) && params.ttlMs > 0
      ? Math.min(params.ttlMs, HANDOFF_TICKET_TTL_MS)
      : HANDOFF_TICKET_TTL_MS;
  const ticket = crypto.randomBytes(32).toString('hex');
  const ticketHash = sha256Hex(ticket);
  const cleanUa = (params.userAgent || '').trim();
  const cleanHost = normalizeRequestHost(params.host);

  pendingGmailHandoffTickets.set(ticketHash, {
    adminUid: params.adminUid,
    uaHash: sha256Hex(cleanUa),
    hostHash: sha256Hex(cleanHost),
    expiresAt: now + ttlMs,
  });

  const cleanOrigin =
    params.baseOrigin && /^https?:\/\//i.test(params.baseOrigin)
      ? params.baseOrigin.replace(/\/+$/, '')
      : getAppBaseUrlFromEnv();
  const startPath = `${GMAIL_START_PATH}?ticket=${encodeURIComponent(ticket)}`;

  return {
    startUrl: `${cleanOrigin}${startPath}`,
    startPath,
    ticket,
    redirectUri: getGmailRedirectUri(cleanOrigin),
    expiresInSeconds: Math.max(1, Math.floor(ttlMs / 1000)),
  };
}

export function consumeGmailOAuthHandoffTicket(params: {
  ticket: string | undefined;
  userAgent?: string;
  host?: string;
}): { ok: true; adminUid: string } | { ok: false; error: string } {
  const rawTicket = (params.ticket || '').trim();
  if (!/^[a-f0-9]{64}$/i.test(rawTicket)) {
    return {
      ok: false,
      error: 'Invalid Gmail OAuth session ticket. Please restart authorization from Admin Dashboard.',
    };
  }

  const ticketHash = sha256Hex(rawTicket);
  const entry = pendingGmailHandoffTickets.get(ticketHash);
  if (!entry) {
    return {
      ok: false,
      error:
        'Invalid or already used Gmail OAuth session ticket. Please click Connect or Reconnect Gmail again.',
    };
  }

  pendingGmailHandoffTickets.delete(ticketHash); // Strictly single-use

  if (entry.expiresAt <= Date.now()) {
    return {
      ok: false,
      error: 'Gmail OAuth session ticket expired. Please click Connect or Reconnect Gmail again.',
    };
  }

  const actualUaBuf = Buffer.from(sha256Hex((params.userAgent || '').trim()), 'utf8');
  const expectedUaBuf = Buffer.from(entry.uaHash, 'utf8');
  const actualHostBuf = Buffer.from(sha256Hex(normalizeRequestHost(params.host)), 'utf8');
  const expectedHostBuf = Buffer.from(entry.hostHash, 'utf8');

  const uaMatch =
    actualUaBuf.length === expectedUaBuf.length &&
    crypto.timingSafeEqual(actualUaBuf, expectedUaBuf);
  const hostMatch =
    actualHostBuf.length === expectedHostBuf.length &&
    crypto.timingSafeEqual(actualHostBuf, expectedHostBuf);

  if (!uaMatch || !hostMatch) {
    return {
      ok: false,
      error:
        'Gmail OAuth session ticket does not match the initiating admin browser session. Please retry from Admin Dashboard.',
    };
  }

  return { ok: true, adminUid: entry.adminUid };
}

export function createGmailOAuthAuthorizationRequest(
  adminUid: string,
  requestOrigin?: string
): {
  url: string;
  nonce: string;
  redirectUri: string;
} {
  const clientId = (process.env['GMAIL_CLIENT_ID'] || '').trim();
  if (!clientId) {
    throw new Error('GMAIL_CLIENT_ID is not configured on the server.');
  }

  const now = Date.now();
  for (const [k, entry] of pendingGmailStates.entries()) {
    if (entry.expiresAt <= now) pendingGmailStates.delete(k);
  }
  while (pendingGmailStates.size >= MAX_PENDING_STATES) {
    const oldest = pendingGmailStates.keys().next().value;
    if (!oldest) break;
    pendingGmailStates.delete(oldest);
  }

  const state = crypto.randomBytes(32).toString('hex');
  const nonce = crypto.randomBytes(32).toString('hex');
  const codeVerifier = crypto.randomBytes(32).toString('base64url');
  const codeChallenge = sha256Base64Url(codeVerifier);
  const redirectUri = getGmailRedirectUri(requestOrigin);

  pendingGmailStates.set(state, {
    nonceHash: sha256Hex(nonce),
    codeVerifier,
    adminUid,
    redirectUri,
    expiresAt: now + STATE_TTL_MS,
  });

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

export function consumeGmailOAuthState(
  incomingState: string | undefined,
  cookieNonce: string | undefined
): PendingGmailOAuthState | null {
  if (!incomingState || !cookieNonce) return null;
  const entry = pendingGmailStates.get(incomingState);
  if (!entry) return null;
  pendingGmailStates.delete(incomingState); // Single-use
  if (entry.expiresAt <= Date.now()) return null;

  const expectedBuf = Buffer.from(entry.nonceHash, 'utf8');
  const actualBuf = Buffer.from(sha256Hex(cookieNonce), 'utf8');
  if (
    expectedBuf.length !== actualBuf.length ||
    !crypto.timingSafeEqual(expectedBuf, actualBuf)
  ) {
    return null;
  }
  return entry;
}

function escapeCallbackHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderGmailOAuthCallbackHtml(success: boolean, errorMessage?: string): string {
  const payload = success
    ? { type: 'OAUTH_AUTH_SUCCESS', provider: 'gmail' }
    : {
        type: 'OAUTH_AUTH_ERROR',
        provider: 'gmail',
        error: errorMessage || 'Gmail authorization failed.',
      };
  const safeJson = JSON.stringify(payload).replace(/</g, '\\u003c');
  const statusHeading = success ? 'Gmail Connected' : 'Gmail Authorization Incomplete';
  const statusText = success
    ? 'Gmail API read and send permissions are now authorized. You can close this window.'
    : errorMessage || 'Gmail API authorization did not complete. Please close this window and retry.';

  const fallbackRedirect = success
    ? '/admin/integrations?gmail=connected'
    : `/admin/integrations?gmail_error=${encodeURIComponent(errorMessage || 'Gmail authorization failed.')}`;
  const safeFallbackUrl = escapeCallbackHtml(fallbackRedirect);

  return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>English Paradise Gmail Authorization</title>
  </head>
  <body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;background:#f8fafc;color:#0f172a;margin:0;padding:24px;display:flex;align-items:center;justify-content:center;min-height:100vh;box-sizing:border-box;">
    <div style="max-width:460px;width:100%;background:#ffffff;border:1px solid #e2e8f0;border-radius:16px;padding:24px;box-shadow:0 10px 25px rgba(15,23,42,0.06);">
      <h1 style="margin:0 0 10px;font-size:18px;color:${success ? '#065f46' : '#9f1239'};">${escapeCallbackHtml(statusHeading)}</h1>
      <p style="margin:0 0 18px;font-size:14px;line-height:1.5;color:#334155;">${escapeCallbackHtml(statusText)}</p>
      <div style="display:flex;flex-wrap:wrap;gap:10px;">
        <button type="button" onclick="window.close()" style="padding:10px 16px;border-radius:10px;border:none;background:#0f2342;color:#ffffff;font-size:13px;font-weight:600;cursor:pointer;">Close Window</button>
        <a href="${safeFallbackUrl}" style="padding:10px 16px;border-radius:10px;border:1px solid #cbd5e1;background:#ffffff;color:#0f172a;font-size:13px;font-weight:600;text-decoration:none;display:inline-block;">Open Admin Integrations</a>
      </div>
    </div>
    <script>
      (function () {
        var msg = ${safeJson};
        try {
          if (typeof BroadcastChannel !== 'undefined') {
            var bc = new BroadcastChannel('eclub4u_gmail_oauth');
            bc.postMessage(msg);
            bc.close();
          }
        } catch (e) {}
        if (window.opener) {
          try {
            window.opener.postMessage(msg, window.location.origin);
          } catch (e) {}
          try {
            window.close();
          } catch (e) {}
        }
      })();
    </script>
  </body>
</html>`;
}

export async function exchangeGmailAuthCode(
  code: string,
  stateRecord: PendingGmailOAuthState
): Promise<{ connectedEmail?: string; scope?: string; hasRefreshToken: boolean }> {
  const clientId = (process.env['GMAIL_CLIENT_ID'] || '').trim();
  const clientSecret = (process.env['GMAIL_CLIENT_SECRET'] || '').trim();
  if (!clientId || !clientSecret) {
    throw new Error('GMAIL_CLIENT_ID and GMAIL_CLIENT_SECRET must be configured on the server.');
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
    throw new Error(
      tokenData.error_description || tokenData.error || `Token exchange failed (${tokenResp.status}).`
    );
  }

  const missingScopes: string[] = [];
  if (!hasGmailReadScope(tokenData.scope, false)) {
    missingScopes.push(GMAIL_READONLY_SCOPE);
  }
  if (!hasGmailSendScope(tokenData.scope, false)) {
    missingScopes.push(GMAIL_SEND_SCOPE);
  }
  if (missingScopes.length > 0) {
    throw new Error(
      `Google OAuth did not grant required Gmail permissions (${missingScopes.join(', ')}). Existing credentials were preserved. Click Reconnect Gmail and make sure all Gmail permissions are selected on the Google consent screen.`
    );
  }

  const existing = getServerTokenStore();
  const existingHasSendScope = hasGmailSendScope(existing?.scope, false);
  const incomingRefreshToken = (tokenData.refresh_token || '').trim();

  if (!incomingRefreshToken) {
    if (existing?.refreshToken && !existingHasSendScope) {
      throw new Error(
        'Google did not issue a new offline refresh token with gmail.send permission while upgrading from a read-only token. Existing credentials were preserved. Revoke English Paradise access at myaccount.google.com/permissions and click Reconnect Gmail again.'
      );
    }
    if (!existing?.refreshToken && !(process.env['GMAIL_REFRESH_TOKEN'] || '').trim()) {
      throw new Error(
        'Google did not return an offline refresh token for Gmail. Remove prior app access at myaccount.google.com/permissions and reconnect with consent.'
      );
    }
  }

  let connectedEmail: string | undefined;
  try {
    const profileResp = await fetch(`${GMAIL_API_BASE}/profile`, {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
    });
    if (profileResp.ok) {
      const profile = (await profileResp.json().catch(() => ({}))) as { emailAddress?: string };
      if (profile.emailAddress) {
        connectedEmail = profile.emailAddress;
      }
    }
  } catch {
    // Non-fatal: email address lookup optional
  }

  const refreshToken = incomingRefreshToken || existing?.refreshToken;
  const expiresInMs = Math.max(60, Number(tokenData.expires_in || 3600)) * 1000;

  setServerTokenStore({
    accessToken: tokenData.access_token,
    refreshToken,
    expiresAt: Date.now() + expiresInMs,
    scope: tokenData.scope,
    connectedEmail: connectedEmail || existing?.connectedEmail,
    connectedByUid: stateRecord.adminUid,
    connectedAt: new Date().toISOString(),
  });

  return {
    connectedEmail,
    scope: tokenData.scope,
    hasRefreshToken: Boolean(refreshToken || (process.env['GMAIL_REFRESH_TOKEN'] || '').trim()),
  };
}

export function disconnectGmailOAuthSession(): void {
  setServerTokenStore(null);
}

async function getValidGmailAccessToken(): Promise<string> {
  const existing = getServerTokenStore();
  if (existing?.accessToken && existing.expiresAt - Date.now() > 60_000) {
    return existing.accessToken;
  }

  const clientId = (process.env['GMAIL_CLIENT_ID'] || '').trim();
  const clientSecret = (process.env['GMAIL_CLIENT_SECRET'] || '').trim();
  const refreshToken =
    (process.env['GMAIL_REFRESH_TOKEN'] || '').trim() || existing?.refreshToken || '';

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
    const rawErr = data.error_description || data.error || `Failed to refresh Gmail access token (${resp.status}).`;
    const isInvalidGrant =
      data.error === 'invalid_grant' ||
      /invalid_grant|expired or revoked|token has been expired or revoked/i.test(rawErr);
    if (isInvalidGrant) {
      const err = new Error(
        'Saved Gmail OAuth refresh token expired or was revoked by Google. Click "Reconnect Gmail" in Admin Dashboard -> Integrations.'
      ) as Error & { reconnectRequired?: boolean; httpStatus?: number };
      err.reconnectRequired = true;
      err.httpStatus = resp.status;
      throw err;
    }
    const err = new Error(rawErr) as Error & { httpStatus?: number };
    err.httpStatus = resp.status;
    throw err;
  }

  const expiresInMs = Math.max(60, Number(data.expires_in || 3600)) * 1000;
  setServerTokenStore({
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
  partId?: string;
  mimeType?: string;
  filename?: string;
  headers?: { name?: string; value?: string }[];
  body?: {
    attachmentId?: string;
    size?: number;
    data?: string;
  };
  parts?: GmailMessagePart[];
}

interface GmailMessageRaw {
  id: string;
  threadId?: string;
  labelIds?: string[];
  snippet?: string;
  internalDate?: string;
  payload?: GmailMessagePart;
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

function getHeaderValue(part: GmailMessagePart | undefined, headerName: string): string {
  const headers = part?.headers || [];
  const lower = headerName.toLowerCase();
  const found = headers.find((h) => (h.name || '').toLowerCase() === lower);
  return found?.value || '';
}

function decodeBase64UrlUtf8(data: string | undefined): string {
  if (!data) return '';
  try {
    return Buffer.from(data, 'base64url').toString('utf8');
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
        filename: path.basename(filename).slice(0, 180),
        mimeType: mime || 'application/octet-stream',
        size: Number(part.body?.size || 0),
      });
    } else if (mime === 'text/plain' && part.body?.data && !plainText) {
      plainText = decodeBase64UrlUtf8(part.body.data);
    } else if (mime === 'text/html' && part.body?.data && !htmlFallback) {
      htmlFallback = decodeBase64UrlUtf8(part.body.data);
    }

    if (Array.isArray(part.parts)) {
      for (const child of part.parts) {
        walk(child);
      }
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

  return {
    plainText: rawText.slice(0, 4000),
    attachments,
  };
}

function extractPaymentHints(text: string): {
  subscriptionId?: string;
  transactionId?: string;
  studentEmail?: string;
} {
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

export async function listPaymentNotificationMessages(options?: {
  query?: string;
  maxResults?: number;
  transactionId?: string;
  studentEmail?: string;
}): Promise<{ messages: GmailPaymentMessageSummary[]; queryUsed: string }> {
  const accessToken = await getValidGmailAccessToken();

  const maxResults = Math.max(1, Math.min(20, Math.floor(Number(options?.maxResults || 10))));
  const parts: string[] = [];

  const customQ = (options?.query || '').replace(/[\r\n\0]+/g, ' ').trim().slice(0, 200);
  if (customQ) {
    parts.push(customQ);
  } else {
    parts.push('subject:("Membership Payment Request" OR "English Paradise" OR "EClub4U" OR "English4U")');
  }

  const txFilter = (options?.transactionId || '').replace(/[\r\n\0"]+/g, '').trim().slice(0, 120);
  if (txFilter) {
    parts.push(`"${txFilter}"`);
  }

  const emailFilter = (options?.studentEmail || '').replace(/[\r\n\0"]+/g, '').trim().slice(0, 160);
  if (emailFilter) {
    parts.push(`"${emailFilter}"`);
  }

  const queryUsed = parts.join(' ');
  const listUrl = new URL(`${GMAIL_API_BASE}/messages`);
  listUrl.searchParams.set('q', queryUsed);
  listUrl.searchParams.set('maxResults', String(maxResults));

  const listResp = await fetch(listUrl.toString(), {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(GMAIL_FETCH_TIMEOUT_MS),
  });
  const listData = (await listResp.json().catch(() => ({}))) as {
    messages?: { id: string; threadId?: string }[];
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
  messageId: string
): Promise<GmailPaymentMessageSummary> {
  if (!/^[a-zA-Z0-9_-]{4,128}$/.test(messageId)) {
    throw new Error('Invalid Gmail message ID.');
  }
  const accessToken = await getValidGmailAccessToken();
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
  messageId: string,
  attachmentId: string
): Promise<{ buffer: Buffer; mimeType: string; filename: string }> {
  if (!/^[a-zA-Z0-9_-]{4,128}$/.test(messageId)) {
    throw new Error('Invalid Gmail message ID.');
  }
  if (!/^[a-zA-Z0-9_-]{4,512}$/.test(attachmentId)) {
    throw new Error('Invalid Gmail attachment ID.');
  }

  const detail = await getGmailPaymentMessageDetail(messageId);
  const meta = detail.attachments.find((a) => a.attachmentId === attachmentId);
  if (!meta) {
    throw new Error('Attachment not found on the requested message.');
  }

  const cleanMime = meta.mimeType.toLowerCase();
  if (!ALLOWED_GMAIL_ATTACHMENT_MIMES.has(cleanMime)) {
    throw new Error('Unsupported attachment type. Only receipt images and PDFs are permitted.');
  }

  const accessToken = await getValidGmailAccessToken();
  const resp = await fetch(
    `${GMAIL_API_BASE}/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(GMAIL_FETCH_TIMEOUT_MS),
    }
  );
  const data = (await resp.json().catch(() => ({}))) as {
    data?: string;
    size?: number;
    error?: { message?: string };
  };

  if (!resp.ok || !data.data) {
    throw new Error(
      data?.error?.message || `Unable to download Gmail attachment (${resp.status}).`
    );
  }

  return {
    buffer: Buffer.from(data.data, 'base64url'),
    mimeType: cleanMime === 'image/jpg' ? 'image/jpeg' : cleanMime,
    filename: meta.filename || 'payment-attachment',
  };
}

const MIME_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function sanitizeMimeHeaderValue(raw: string): string {
  return raw.replace(/[\r\n\0]+/g, ' ').trim();
}

function encodeRfc2047Utf8(raw: string): string {
  const clean = sanitizeMimeHeaderValue(raw);
  return `=?UTF-8?B?${Buffer.from(clean, 'utf8').toString('base64')}?=`;
}

function wrapBase6476(b64: string): string {
  if (!b64) return '';
  const lines: string[] = [];
  for (let i = 0; i < b64.length; i += 76) {
    lines.push(b64.slice(i, i + 76));
  }
  return lines.join('\r\n');
}

export interface GmailMimeBuildInput {
  to: string;
  from?: string;
  replyTo?: string;
  subject: string;
  text: string;
  html: string;
  attachment?: {
    filename: string;
    buffer: Buffer;
    mimeType: string;
  };
}

export function buildGmailMimeMessage(input: GmailMimeBuildInput): string {
  const mixedBoundary = `eclub4u_mix_${crypto.randomBytes(12).toString('hex')}`;
  const altBoundary = `eclub4u_alt_${crypto.randomBytes(12).toString('hex')}`;

  const cleanTo = sanitizeMimeHeaderValue(input.to);
  const cleanFrom = input.from ? sanitizeMimeHeaderValue(input.from) : '';
  const cleanReplyTo = input.replyTo ? sanitizeMimeHeaderValue(input.replyTo) : '';

  const headers: string[] = ['MIME-Version: 1.0'];
  if (cleanFrom && MIME_EMAIL_RE.test(cleanFrom)) {
    headers.push(`From: ${cleanFrom}`);
  }
  headers.push(`To: ${cleanTo}`);
  if (cleanReplyTo && MIME_EMAIL_RE.test(cleanReplyTo)) {
    headers.push(`Reply-To: ${cleanReplyTo}`);
  }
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
    wrapBase6476(Buffer.from(input.text, 'utf8').toString('base64')),
    '',
    `--${altBoundary}`,
    'Content-Type: text/html; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    wrapBase6476(Buffer.from(input.html, 'utf8').toString('base64')),
    '',
    `--${altBoundary}--`,
  ];

  if (input.attachment && input.attachment.buffer.length > 0) {
    const safeFilename =
      path
        .basename(sanitizeMimeHeaderValue(input.attachment.filename))
        .replace(/[^a-zA-Z0-9._-]/g, '_')
        .slice(0, 120) || 'payment-screenshot.png';
    const safeMime = sanitizeMimeHeaderValue(input.attachment.mimeType) || 'application/octet-stream';

    parts.push(
      `--${mixedBoundary}`,
      `Content-Type: ${safeMime}; name="${safeFilename}"`,
      'Content-Transfer-Encoding: base64',
      `Content-Disposition: attachment; filename="${safeFilename}"`,
      '',
      wrapBase6476(input.attachment.buffer.toString('base64'))
    );
  }

  parts.push(`--${mixedBoundary}--`, '');
  return parts.join('\r\n');
}

export async function sendEmailViaGmailApi(params: {
  to: string;
  replyTo?: string;
  subject: string;
  text: string;
  html: string;
  attachment?: {
    filename: string;
    buffer: Buffer;
    mimeType: string;
  };
}): Promise<{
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
  const diag = getGmailConfigDiagnostics();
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
    const accessToken = await getValidGmailAccessToken();
    const store = getServerTokenStore();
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
              setServerTokenStore({
                ...store,
                connectedEmail: profile.emailAddress,
              });
            }
          }
        }
      } catch {
        // Non-fatal fallback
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

    const mimeBytes = Buffer.byteLength(mimeMessage, 'utf8');
    const useMediaUpload = Boolean(params.attachment) || mimeBytes > GMAIL_MEDIA_UPLOAD_THRESHOLD_BYTES;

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
          body: JSON.stringify({
            raw: Buffer.from(mimeMessage, 'utf8').toString('base64url'),
          }),
          signal: AbortSignal.timeout(GMAIL_SEND_TIMEOUT_MS),
        });

    const sendData = (await sendResp.json().catch(() => ({}))) as {
      id?: string;
      threadId?: string;
      error?: {
        code?: number;
        message?: string;
        status?: string;
        errors?: { reason?: string; message?: string }[];
      };
    };

    if (!sendResp.ok || !sendData?.id) {
      const apiMsg = sendData?.error?.message || `Gmail send failed (HTTP ${sendResp.status}).`;
      const reason = sendData?.error?.errors?.[0]?.reason || '';
      const insufficientScope =
        sendResp.status === 401 ||
        (sendResp.status === 403 &&
          /insufficient|scope|permission|ACCESS_TOKEN_SCOPE_INSUFFICIENT/i.test(
            `${apiMsg} ${reason}`
          ));
      const quotaExceeded =
        sendResp.status === 429 ||
        /quota|rateLimitExceeded|userRateLimitExceeded|dailyLimitExceeded/i.test(
          `${apiMsg} ${reason}`
        );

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
    const message =
      typedErr instanceof Error && typedErr.name === 'TimeoutError'
        ? 'Gmail API request timed out. Your payment submission is saved and can be retried.'
        : typedErr instanceof Error
          ? typedErr.message
          : 'Unable to send email via Gmail API.';
    return {
      ok: false,
      recipient: cleanRecipient,
      httpStatus: typedErr?.httpStatus,
      reconnectRequired: Boolean(typedErr?.reconnectRequired),
      error: message,
      ...(typedErr?.reconnectRequired ? { setupSteps: diag.setupSteps } : {}),
    };
  }
}
