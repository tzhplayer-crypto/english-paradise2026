import crypto from 'crypto';
import { getFirebaseConfig } from './auth.ts';

const GOOGLE_OAUTH_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const FIRESTORE_SCOPE = 'https://www.googleapis.com/auth/datastore';

interface ParsedServiceAccount {
  client_email: string;
  private_key: string;
  project_id?: string;
  token_uri?: string;
}

export interface ServiceAccountConfigInfo {
  configured: boolean;
  validJson: boolean;
  hasClientEmail: boolean;
  hasPrivateKey: boolean;
  projectIdPresent: boolean;
  projectMatchesTarget: boolean | null;
  expectedScope: string;
}

let cachedToken: {
  cacheKey: string;
  accessToken: string;
  expiresAtMs: number;
} | null = null;

function base64UrlEncode(input: string | Buffer): string {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf8') : input;
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

/**
 * Returns strictly zero-secret metadata about `FIREBASE_SERVICE_ACCOUNT_JSON`
 * so Preview health diagnostics can confirm validity and project alignment
 * without ever exposing credentials or PII.
 */
export function inspectServiceAccountConfig(): ServiceAccountConfigInfo {
  const raw = (process.env.FIREBASE_SERVICE_ACCOUNT_JSON || '').trim();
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
    const targetProjectId = (getFirebaseConfig().projectId || '').trim().toLowerCase();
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

export function hasServiceAccountSecret(): boolean {
  const info = inspectServiceAccountConfig();
  return info.configured && info.validJson && info.hasClientEmail && info.hasPrivateKey;
}

/**
 * Mints a short-lived Google OAuth2 access token for server-side Firestore REST
 * calls using an RS256 JWT assertion. Returns `null` when
 * `FIREBASE_SERVICE_ACCOUNT_JSON` is not configured or cannot be exchanged.
 */
export async function mintServiceAccountFirestoreToken(): Promise<string | null> {
  const raw = (process.env.FIREBASE_SERVICE_ACCOUNT_JSON || '').trim();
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
      private_key: parsed.private_key.replace(/\\n/g, '\n'),
      project_id: typeof parsed.project_id === 'string' ? parsed.project_id.trim() : undefined,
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
  if (cachedToken && cachedToken.cacheKey === cacheKey && cachedToken.expiresAtMs - nowMs > 60_000) {
    return cachedToken.accessToken;
  }

  const iat = Math.floor(nowMs / 1000);
  const exp = iat + 3600;
  const headerB64 = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claimB64 = base64UrlEncode(
    JSON.stringify({
      iss: sa.client_email,
      scope: FIRESTORE_SCOPE,
      aud: sa.token_uri || GOOGLE_OAUTH_TOKEN_URL,
      iat,
      exp,
    })
  );
  const signingInput = `${headerB64}.${claimB64}`;

  const signer = crypto.createSign('RSA-SHA256');
  signer.update(signingInput);
  signer.end();
  const signature = signer.sign(sa.private_key);
  const assertion = `${signingInput}.${base64UrlEncode(signature)}`;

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
    console.warn('[firebaseServiceAccount] service account token exchange failed', {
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
  cachedToken = {
    cacheKey,
    accessToken: tokenData.access_token,
    expiresAtMs: nowMs + expiresInMs,
  };
  return tokenData.access_token;
}
