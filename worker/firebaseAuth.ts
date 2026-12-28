import { createRemoteJWKSet, jwtVerify } from 'jose';
import {
  getWorkerFirebaseConfig,
  HttpError,
  type VerifiedFirebaseCaller,
  type WorkerEnv,
} from './types.ts';

const FIREBASE_JWKS_URL = new URL(
  'https://www.googleapis.com/robot/v1/metadata/jwk/securetoken@system.gserviceaccount.com'
);
const GOOGLE_OAUTH_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const FIRESTORE_SCOPE = 'https://www.googleapis.com/auth/datastore';

const remoteJwks = createRemoteJWKSet(FIREBASE_JWKS_URL, {
  cacheMaxAge: 60 * 60 * 1000, // 1 hour
  cooldownDuration: 30_000,
});

export function extractBearerTokenFromHeader(authHeader: string | undefined | null): string | null {
  if (!authHeader || typeof authHeader !== 'string') return null;
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}

/**
 * Verifies a Firebase Auth ID token using Web Crypto + Google's public Secure Token JWKS.
 * Zero firebase-admin / Node filesystem dependency — fully Cloudflare Workers native.
 */
export async function verifyFirebaseIdToken(
  token: string,
  env: WorkerEnv
): Promise<VerifiedFirebaseCaller> {
  if (!token) {
    throw new HttpError(401, 'Authentication required. Please log in to continue.');
  }

  const { projectId } = getWorkerFirebaseConfig(env);
  if (!projectId) {
    throw new HttpError(500, 'FIREBASE_PROJECT_ID is not configured on the Worker.');
  }

  try {
    const { payload } = await jwtVerify(token, remoteJwks, {
      algorithms: ['RS256'],
      issuer: `https://securetoken.google.com/${projectId}`,
      audience: projectId,
    });

    const uid = typeof payload.sub === 'string' && payload.sub.trim() ? payload.sub.trim() : '';
    if (!uid) {
      throw new Error('Missing sub claim.');
    }

    const email = typeof payload.email === 'string' ? payload.email : '';
    const emailVerified = payload.email_verified === true;
    const firebaseClaim =
      payload.firebase && typeof payload.firebase === 'object'
        ? (payload.firebase as { sign_in_provider?: unknown })
        : undefined;
    const signInProvider =
      typeof firebaseClaim?.sign_in_provider === 'string' ? firebaseClaim.sign_in_provider : '';
    const deviceSessionId =
      typeof payload.deviceSessionId === 'string' && payload.deviceSessionId.trim()
        ? payload.deviceSessionId.trim()
        : undefined;
    const deviceAuthProvider =
      typeof payload.deviceAuthProvider === 'string' && payload.deviceAuthProvider.trim()
        ? payload.deviceAuthProvider.trim()
        : undefined;
    const rawName = typeof payload.name === 'string' ? payload.name.trim() : '';

    return {
      uid,
      email,
      emailVerified,
      signInProvider,
      ...(deviceSessionId ? { deviceSessionId } : {}),
      ...(deviceAuthProvider ? { deviceAuthProvider } : {}),
      name: rawName || (email ? email.split('@')[0] : 'Student'),
      idToken: token,
    };
  } catch {
    throw new HttpError(401, 'Invalid or expired authentication token. Please sign in again.');
  }
}

export async function verifyBearerHeader(
  authHeader: string | undefined | null,
  env: WorkerEnv
): Promise<VerifiedFirebaseCaller> {
  const token = extractBearerTokenFromHeader(authHeader);
  if (!token) {
    throw new HttpError(401, 'Authentication required. Please log in to continue.');
  }
  return verifyFirebaseIdToken(token, env);
}

interface ParsedServiceAccount {
  client_email: string;
  private_key: string;
  project_id?: string;
  token_uri?: string;
}

let cachedServiceAccountToken: {
  cacheKey: string;
  accessToken: string;
  expiresAtMs: number;
} | null = null;

function base64UrlEncodeBytes(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlEncodeString(value: string): string {
  return base64UrlEncodeBytes(new TextEncoder().encode(value));
}

function pemToArrayBuffer(pem: string): ArrayBuffer {
  const cleaned = pem
    .replace(/-----BEGIN PRIVATE KEY-----/g, '')
    .replace(/-----END PRIVATE KEY-----/g, '')
    .replace(/\\n/g, '')
    .replace(/\s+/g, '');
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

/**
 * Checks whether a least-privilege Firebase service account credential is
 * configured via the Worker secret `FIREBASE_SERVICE_ACCOUNT_JSON`.
 * Note: Presence alone does NOT guarantee IAM write permission — Firebase
 * Starter Tier projects without Cloud Billing/IAM will still return 403/7.
 */
export interface ServiceAccountConfigInfo {
  configured: boolean;
  validJson: boolean;
  hasClientEmail: boolean;
  hasPrivateKey: boolean;
  projectIdPresent: boolean;
  projectMatchesTarget: boolean | null;
  expectedScope: string;
}

/**
 * Returns strictly zero-secret metadata about `FIREBASE_SERVICE_ACCOUNT_JSON`
 * so diagnostics can flag wrong-project keys without exposing credentials or PII.
 */
export function inspectServiceAccountConfig(env: WorkerEnv): ServiceAccountConfigInfo {
  const raw = (env.FIREBASE_SERVICE_ACCOUNT_JSON || '').trim();
  if (!raw) {
    return {
      configured: false,
      validJson: false,
      hasClientEmail: false,
      hasPrivateKey: false,
      projectIdPresent: false,
      projectMatchesTarget: null,
      expectedScope: FIRESTORE_SCOPE,
    };
  }

  try {
    const parsed = JSON.parse(raw) as Partial<ParsedServiceAccount>;
    const hasClientEmail =
      typeof parsed.client_email === 'string' && parsed.client_email.includes('@');
    const hasPrivateKey =
      typeof parsed.private_key === 'string' && parsed.private_key.includes('PRIVATE KEY');
    const saProjectId =
      typeof parsed.project_id === 'string' ? parsed.project_id.trim().toLowerCase() : '';
    const targetProjectId = getWorkerFirebaseConfig(env).projectId.trim().toLowerCase();
    const projectIdPresent = Boolean(saProjectId);
    const projectMatchesTarget =
      projectIdPresent && targetProjectId ? saProjectId === targetProjectId : null;

    return {
      configured: true,
      validJson: true,
      hasClientEmail,
      hasPrivateKey,
      projectIdPresent,
      projectMatchesTarget,
      expectedScope: FIRESTORE_SCOPE,
    };
  } catch {
    return {
      configured: true,
      validJson: false,
      hasClientEmail: false,
      hasPrivateKey: false,
      projectIdPresent: false,
      projectMatchesTarget: null,
      expectedScope: FIRESTORE_SCOPE,
    };
  }
}

export function hasServiceAccountSecret(env: WorkerEnv): boolean {
  const info = inspectServiceAccountConfig(env);
  return info.configured && info.validJson && info.hasClientEmail && info.hasPrivateKey;
}

/**
 * Mints a short-lived Google OAuth2 access token for unattended Firestore REST
 * calls using Web Crypto RS256 JWT assertion. Returns `null` when
 * `FIREBASE_SERVICE_ACCOUNT_JSON` is not configured.
 */
export async function mintServiceAccountFirestoreToken(
  env: WorkerEnv
): Promise<string | null> {
  const raw = (env.FIREBASE_SERVICE_ACCOUNT_JSON || '').trim();
  if (!raw) return null;

  let sa: ParsedServiceAccount;
  try {
    const parsed = JSON.parse(raw) as Partial<ParsedServiceAccount>;
    if (
      typeof parsed.client_email !== 'string' ||
      !parsed.client_email.includes('@') ||
      typeof parsed.private_key !== 'string' ||
      !parsed.private_key.includes('PRIVATE KEY')
    ) {
      return null;
    }
    sa = {
      client_email: parsed.client_email.trim(),
      private_key: parsed.private_key,
      token_uri:
        typeof parsed.token_uri === 'string' &&
        /^https:\/\/oauth2\.googleapis\.com\//i.test(parsed.token_uri)
          ? parsed.token_uri
          : GOOGLE_OAUTH_TOKEN_URL,
    };
  } catch {
    return null;
  }

  const nowMs = Date.now();
  const cacheKey = `${sa.client_email}:${sa.token_uri}`;
  if (
    cachedServiceAccountToken &&
    cachedServiceAccountToken.cacheKey === cacheKey &&
    cachedServiceAccountToken.expiresAtMs - nowMs > 60_000
  ) {
    return cachedServiceAccountToken.accessToken;
  }

  const iat = Math.floor(nowMs / 1000);
  const exp = iat + 3600;
  const headerB64 = base64UrlEncodeString(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claimB64 = base64UrlEncodeString(
    JSON.stringify({
      iss: sa.client_email,
      scope: FIRESTORE_SCOPE,
      aud: sa.token_uri || GOOGLE_OAUTH_TOKEN_URL,
      iat,
      exp,
    })
  );
  const signingInput = `${headerB64}.${claimB64}`;

  const cryptoKey = await crypto.subtle.importKey(
    'pkcs8',
    pemToArrayBuffer(sa.private_key),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const signatureBuf = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    cryptoKey,
    new TextEncoder().encode(signingInput)
  );
  const assertion = `${signingInput}.${base64UrlEncodeBytes(new Uint8Array(signatureBuf))}`;

  const tokenResp = await fetch(sa.token_uri || GOOGLE_OAUTH_TOKEN_URL, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }),
    signal: AbortSignal.timeout(10_000),
  });

  if (!tokenResp.ok) {
    console.warn('[firebaseAuth] service account token exchange failed', {
      stage: 'service_account_token_exchange',
      httpStatus: tokenResp.status,
    });
    return null;
  }
  const tokenData = (await tokenResp.json().catch(() => ({}))) as {
    access_token?: string;
    expires_in?: number;
  };
  if (!tokenData.access_token) return null;

  const expiresInMs = Math.max(60, Number(tokenData.expires_in || 3600)) * 1000;
  cachedServiceAccountToken = {
    cacheKey,
    accessToken: tokenData.access_token,
    expiresAtMs: nowMs + expiresInMs,
  };
  return tokenData.access_token;
}

const FIREBASE_CUSTOM_TOKEN_AUD =
  'https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit';

const RESERVED_CUSTOM_CLAIMS = new Set([
  'acr',
  'amr',
  'at_hash',
  'aud',
  'auth_time',
  'azp',
  'cnf',
  'c_hash',
  'exp',
  'iat',
  'iss',
  'jti',
  'nbf',
  'nonce',
  'sub',
  'firebase',
  'email',
  'email_verified',
  'phone_number',
]);

/**
 * Mints a signed Firebase Custom Authentication Token (RS256 JWT) using the
 * existing `FIREBASE_SERVICE_ACCOUNT_JSON` secret — zero firebase-admin dependency.
 * Used to bind an active per-device `deviceSessionId` claim into the user's
 * Firebase ID token so Firestore Security Rules can block revoked devices directly.
 */
export async function mintFirebaseCustomToken(
  env: WorkerEnv,
  uid: string,
  claims: Record<string, string | number | boolean>
): Promise<string | null> {
  const safeUid = String(uid || '').trim();
  if (!safeUid || safeUid.length > 128) return null;

  const raw = (env.FIREBASE_SERVICE_ACCOUNT_JSON || '').trim();
  if (!raw) return null;

  let sa: ParsedServiceAccount;
  try {
    const parsed = JSON.parse(raw) as Partial<ParsedServiceAccount>;
    if (
      typeof parsed.client_email !== 'string' ||
      !parsed.client_email.includes('@') ||
      typeof parsed.private_key !== 'string' ||
      !parsed.private_key.includes('PRIVATE KEY')
    ) {
      return null;
    }
    sa = {
      client_email: parsed.client_email.trim(),
      private_key: parsed.private_key,
    };
  } catch {
    return null;
  }

  const filteredClaims: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(claims || {})) {
    if (!k || RESERVED_CUSTOM_CLAIMS.has(k)) continue;
    filteredClaims[k] = v;
  }

  const iat = Math.floor(Date.now() / 1000);
  const exp = iat + 3600;
  const headerB64 = base64UrlEncodeString(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const payloadB64 = base64UrlEncodeString(
    JSON.stringify({
      iss: sa.client_email,
      sub: sa.client_email,
      aud: FIREBASE_CUSTOM_TOKEN_AUD,
      iat,
      exp,
      uid: safeUid,
      ...(Object.keys(filteredClaims).length > 0 ? { claims: filteredClaims } : {}),
    })
  );
  const signingInput = `${headerB64}.${payloadB64}`;

  const cryptoKey = await crypto.subtle.importKey(
    'pkcs8',
    pemToArrayBuffer(sa.private_key),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const signatureBuf = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    cryptoKey,
    new TextEncoder().encode(signingInput)
  );
  return `${signingInput}.${base64UrlEncodeBytes(new Uint8Array(signatureBuf))}`;
}

