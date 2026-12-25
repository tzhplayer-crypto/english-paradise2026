import type { WorkerEnv } from './types.ts';
import { hasServiceAccountSecret } from './firebaseAuth.ts';

export interface VapidConfigStatus {
  configured: boolean;
  vapidPublicKeyConfigured: boolean;
  vapidPrivateKeyConfigured: boolean;
  vapidSubjectConfigured: boolean;
  cronServiceAccountConfigured: boolean;
  missingSecrets: string[];
  invalidConfig: string[];
  reason?: string;
  setupInstructions: string[];
}

export interface PushSubscriptionKeys {
  endpoint: string;
  p256dh: string;
  auth: string;
}

export interface PushMessagePayload {
  title: string;
  body: string;
  url: string;
  category: string;
  campaignId?: string;
  tag?: string;
  icon?: string;
  badge?: string;
  timestamp?: number;
}

export interface WebPushSendResult {
  outcome: 'sent' | 'expired' | 'failed' | 'auth_error';
  httpStatus?: number;
  error?: string;
  attempts: number;
}

const ALLOWED_PUSH_EXACT_HOSTS = new Set([
  'fcm.googleapis.com',
  'android.googleapis.com',
  'updates.push.services.mozilla.com',
]);

const ALLOWED_PUSH_HOST_SUFFIXES = [
  '.push.services.mozilla.com',
  '.push.apple.com',
  '.notify.windows.com',
  '.push.samsung.com',
];

export const VAPID_SETUP_INSTRUCTIONS = [
  'Generate a P-256 VAPID keypair locally: npx web-push generate-vapid-keys',
  'Set Worker public key secret/var: npx wrangler secret put VAPID_PUBLIC_KEY',
  'Set Worker private key secret (NEVER commit or expose to frontend): npx wrangler secret put VAPID_PRIVATE_KEY',
  'Set contact subject (mailto: or https:// origin): npx wrangler secret put VAPID_SUBJECT',
  'For unattended Cron scheduled campaigns, ensure FIREBASE_SERVICE_ACCOUNT_JSON is set in Worker secrets.',
  'Deploy updated firestore.rules when ready to activate push collection security rules.',
];

export function isValidVapidSubject(sub: string): boolean {
  const trimmed = (sub || '').trim();
  if (!trimmed) return false;
  if (trimmed.toLowerCase().startsWith('mailto:')) {
    return /^mailto:[^@\s]+@[^@\s]+\.[^@\s]+$/i.test(trimmed);
  }
  if (trimmed.toLowerCase().startsWith('https://')) {
    try {
      const parsed = new URL(trimmed);
      return parsed.protocol === 'https:' && Boolean(parsed.hostname);
    } catch {
      return false;
    }
  }
  return false;
}

export function getVapidConfigStatus(env: WorkerEnv): VapidConfigStatus {
  const pub = (env.VAPID_PUBLIC_KEY || '').trim();
  const priv = (env.VAPID_PRIVATE_KEY || '').trim();
  const sub = (env.VAPID_SUBJECT || '').trim();
  const cronSa = hasServiceAccountSecret(env);

  const missingSecrets: string[] = [];
  if (!pub) missingSecrets.push('VAPID_PUBLIC_KEY');
  if (!priv) missingSecrets.push('VAPID_PRIVATE_KEY');
  if (!sub) missingSecrets.push('VAPID_SUBJECT');

  const invalidConfig: string[] = [];
  const validSub = isValidVapidSubject(sub);
  if (sub && !validSub) {
    invalidConfig.push(
      'VAPID_SUBJECT must be a valid mailto: email (e.g. mailto:admin@example.com) or https:// URL.'
    );
  }

  let validPubFormat = false;
  if (pub) {
    try {
      const pubBytes = base64UrlDecode(pub);
      validPubFormat = pubBytes.byteLength === 65 && pubBytes[0] === 0x04;
      if (!validPubFormat) {
        invalidConfig.push('VAPID_PUBLIC_KEY must be a base64url-encoded 65-byte uncompressed P-256 key.');
      }
    } catch {
      invalidConfig.push('VAPID_PUBLIC_KEY is not valid base64url.');
    }
  }

  let validPrivFormat = false;
  if (priv) {
    try {
      if (priv.startsWith('{')) {
        const parsed = JSON.parse(priv) as JsonWebKey;
        validPrivFormat = parsed.kty === 'EC' && parsed.crv === 'P-256' && Boolean(parsed.d);
      } else {
        const privBytes = base64UrlDecode(priv);
        validPrivFormat = privBytes.byteLength === 32;
      }
      if (!validPrivFormat) {
        invalidConfig.push('VAPID_PRIVATE_KEY must be a base64url-encoded 32-byte P-256 scalar or EC JWK.');
      }
    } catch {
      invalidConfig.push('VAPID_PRIVATE_KEY is malformed.');
    }
  }

  const configured = Boolean(validPubFormat && validPrivFormat && validSub);
  const reasonParts: string[] = [];
  if (missingSecrets.length > 0) {
    reasonParts.push(`Missing secret(s): ${missingSecrets.join(', ')}.`);
  }
  if (invalidConfig.length > 0) {
    reasonParts.push(invalidConfig.join(' '));
  }

  return {
    configured,
    vapidPublicKeyConfigured: validPubFormat,
    vapidPrivateKeyConfigured: validPrivFormat,
    vapidSubjectConfigured: validSub,
    cronServiceAccountConfigured: cronSa,
    missingSecrets,
    invalidConfig,
    reason: configured ? undefined : `Web Push configuration issue: ${reasonParts.join(' ')}`,
    setupInstructions: VAPID_SETUP_INSTRUCTIONS,
  };
}

export function getVapidPublicKey(env: WorkerEnv): string {
  return (env.VAPID_PUBLIC_KEY || '').trim();
}

export function base64UrlEncode(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function base64UrlDecode(input: string): Uint8Array<ArrayBuffer> {
  const cleaned = (input || '').trim().replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (cleaned.length % 4)) % 4;
  const padded = cleaned + '='.repeat(padLen);
  const binary = atob(padded);
  const buffer = new ArrayBuffer(binary.length);
  const out = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function concatBytes(...chunks: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const total = chunks.reduce((sum, c) => sum + c.byteLength, 0);
  const buffer = new ArrayBuffer(total);
  const out = new Uint8Array(buffer);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  return buffer;
}

function isIpOrPrivateHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  if (!h || h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal')) {
    return true;
  }
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h)) return true;
  if (h.includes(':') || h.startsWith('[')) return true;
  return false;
}

/**
 * Validates Web Push endpoint strictly against HTTPS and known browser push services (SSRF defense).
 */
export function validatePushEndpoint(rawEndpoint: string): {
  valid: boolean;
  origin?: string;
  reason?: string;
} {
  const trimmed = (rawEndpoint || '').trim();
  if (trimmed.length < 12 || trimmed.length > 2048) {
    return { valid: false, reason: 'Invalid push endpoint length.' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, reason: 'Push endpoint is not a valid URL.' };
  }
  if (parsed.protocol !== 'https:') {
    return { valid: false, reason: 'Push endpoint must use HTTPS.' };
  }
  if (parsed.username || parsed.password) {
    return { valid: false, reason: 'Push endpoint must not include credentials.' };
  }
  if (parsed.port && parsed.port !== '443') {
    return { valid: false, reason: 'Push endpoint must use standard HTTPS port 443.' };
  }
  const host = parsed.hostname.toLowerCase();
  if (isIpOrPrivateHost(host)) {
    return { valid: false, reason: 'Push endpoint host is not allowed.' };
  }
  const allowed =
    ALLOWED_PUSH_EXACT_HOSTS.has(host) ||
    ALLOWED_PUSH_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix) && host.length > suffix.length);

  if (!allowed) {
    return { valid: false, reason: 'Unsupported push service domain.' };
  }
  return { valid: true, origin: parsed.origin };
}

export async function sha256Hex(input: string): Promise<string> {
  const encoded = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', encoded);
  const bytes = new Uint8Array(digest);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

async function hmacSha256(keyBytes: Uint8Array, data: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    toArrayBuffer(keyBytes),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', cryptoKey, toArrayBuffer(data));
  return new Uint8Array(sig) as Uint8Array<ArrayBuffer>;
}

/**
 * Single-step HKDF-Expand (RFC 5869) for lengths <= 32 bytes (used throughout RFC 8291).
 */
async function hkdfExpandSingle(
  prk: Uint8Array,
  info: Uint8Array,
  length: number
): Promise<Uint8Array<ArrayBuffer>> {
  if (length <= 0 || length > 32) {
    throw new Error('HKDF-Expand length must be between 1 and 32 bytes.');
  }
  const input = concatBytes(info, new Uint8Array([1]));
  const okm = await hmacSha256(prk, input);
  return okm.slice(0, length) as Uint8Array<ArrayBuffer>;
}

/**
 * Imports a VAPID P-256 signing keypair from raw base64url keys (standard `web-push` format)
 * or JSON JWK private key string.
 */
async function importVapidPrivateKey(
  publicKeyB64: string,
  privateKeyRaw: string
): Promise<{ key: CryptoKey; publicKeyB64: string }> {
  const trimmedPriv = privateKeyRaw.trim();
  const pubBytes = base64UrlDecode(publicKeyB64.trim());
  if (pubBytes.byteLength !== 65 || pubBytes[0] !== 0x04) {
    throw new Error('VAPID_PUBLIC_KEY must be a base64url-encoded 65-byte uncompressed P-256 point.');
  }

  let jwk: JsonWebKey;
  if (trimmedPriv.startsWith('{')) {
    const parsed = JSON.parse(trimmedPriv) as JsonWebKey;
    if (parsed.kty !== 'EC' || parsed.crv !== 'P-256' || !parsed.d) {
      throw new Error('VAPID_PRIVATE_KEY JWK must be an EC P-256 private key.');
    }
    jwk = {
      kty: 'EC',
      crv: 'P-256',
      x: parsed.x || base64UrlEncode(pubBytes.slice(1, 33)),
      y: parsed.y || base64UrlEncode(pubBytes.slice(33, 65)),
      d: parsed.d,
      ext: true,
      key_ops: ['sign'],
    };
  } else {
    const privBytes = base64UrlDecode(trimmedPriv);
    if (privBytes.byteLength !== 32) {
      throw new Error('VAPID_PRIVATE_KEY must be a base64url-encoded 32-byte P-256 scalar or JWK.');
    }
    jwk = {
      kty: 'EC',
      crv: 'P-256',
      x: base64UrlEncode(pubBytes.slice(1, 33)),
      y: base64UrlEncode(pubBytes.slice(33, 65)),
      d: base64UrlEncode(privBytes),
      ext: true,
      key_ops: ['sign'],
    };
  }

  const key = await crypto.subtle.importKey(
    'jwk',
    jwk,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign']
  );

  return {
    key,
    publicKeyB64: base64UrlEncode(pubBytes),
  };
}

/**
 * Verifies that VAPID_PRIVATE_KEY cryptographically matches VAPID_PUBLIC_KEY by signing
 * and verifying a fixed probe message with Web Crypto ECDSA P-256.
 */
export async function verifyVapidKeyPairMatches(
  vapidPublicKey: string,
  vapidPrivateKey: string
): Promise<{ matches: boolean; error?: string }> {
  try {
    const pubBytes = base64UrlDecode(vapidPublicKey.trim());
    if (pubBytes.byteLength !== 65 || pubBytes[0] !== 0x04) {
      return { matches: false, error: 'VAPID_PUBLIC_KEY is not a 65-byte uncompressed P-256 key.' };
    }
    const { key: privKey } = await importVapidPrivateKey(vapidPublicKey, vapidPrivateKey);
    const pubKey = await crypto.subtle.importKey(
      'raw',
      toArrayBuffer(pubBytes),
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify']
    );
    const probe = new TextEncoder().encode('english-paradise-vapid-keypair-check');
    const sig = await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      privKey,
      toArrayBuffer(probe)
    );
    const ok = await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      pubKey,
      sig,
      toArrayBuffer(probe)
    );
    return ok
      ? { matches: true }
      : { matches: false, error: 'VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY do not belong to the same keypair.' };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : 'Unable to validate VAPID keypair.';
    const friendly = /invalid keydata|key does not match|incompatible/i.test(rawMsg)
      ? 'VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY do not belong to the same keypair.'
      : rawMsg;
    return {
      matches: false,
      error: sanitizeErrorText(friendly),
    };
  }
}

/**
 * Generates an RFC 8292 VAPID Authorization header (`vapid t=<jwt>, k=<pub>`).
 */
export async function buildVapidAuthHeader(params: {
  audience: string;
  subject: string;
  vapidPublicKey: string;
  vapidPrivateKey: string;
  ttlSeconds?: number;
  nowSec?: number;
}): Promise<string> {
  const { key, publicKeyB64 } = await importVapidPrivateKey(
    params.vapidPublicKey,
    params.vapidPrivateKey
  );
  const encoder = new TextEncoder();
  const headerB64 = base64UrlEncode(encoder.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const nowSec = params.nowSec ?? Math.floor(Date.now() / 1000);
  const exp = nowSec + Math.min(Math.max(params.ttlSeconds ?? 12 * 3600, 300), 24 * 3600);
  const claimsB64 = base64UrlEncode(
    encoder.encode(
      JSON.stringify({
        aud: params.audience,
        exp,
        sub: params.subject.trim(),
      })
    )
  );
  const signingInput = encoder.encode(`${headerB64}.${claimsB64}`);
  const signature = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    key,
    signingInput
  );
  const sigB64 = base64UrlEncode(new Uint8Array(signature));
  return `vapid t=${headerB64}.${claimsB64}.${sigB64}, k=${publicKeyB64}`;
}

/**
 * Encrypts a UTF-8 Web Push payload using RFC 8291 + RFC 8188 (`aes128gcm`) content encoding.
 * Uses pure Web Crypto API with zero external packages.
 */
export async function encryptWebPushPayload(
  payloadJson: string,
  subscriberP256dhB64: string,
  subscriberAuthB64: string,
  options?: {
    salt?: Uint8Array;
    ephemeralKeyPair?: CryptoKeyPair;
  }
): Promise<Uint8Array<ArrayBuffer>> {
  const uaPublicBytes = base64UrlDecode(subscriberP256dhB64);
  if (uaPublicBytes.byteLength !== 65 || uaPublicBytes[0] !== 0x04) {
    throw new Error('Invalid subscriber p256dh key.');
  }
  const authSecret = base64UrlDecode(subscriberAuthB64);
  if (authSecret.byteLength !== 16) {
    throw new Error('Invalid subscriber auth secret.');
  }

  const uaPublicKey = await crypto.subtle.importKey(
    'raw',
    toArrayBuffer(uaPublicBytes),
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    []
  );

  const asKeyPair =
    options?.ephemeralKeyPair ??
    ((await crypto.subtle.generateKey(
      { name: 'ECDH', namedCurve: 'P-256' },
      true,
      ['deriveBits']
    )) as CryptoKeyPair);

  const asPublicBytes = new Uint8Array(
    await crypto.subtle.exportKey('raw', asKeyPair.publicKey)
  );
  if (asPublicBytes.byteLength !== 65 || asPublicBytes[0] !== 0x04) {
    throw new Error('Failed to generate valid ephemeral P-256 public key.');
  }

  const sharedSecretBits = await crypto.subtle.deriveBits(
    { name: 'ECDH', public: uaPublicKey },
    asKeyPair.privateKey,
    256
  );
  const sharedSecret = new Uint8Array(sharedSecretBits);

  // RFC 8291 Section 3.3 key schedule
  const encoder = new TextEncoder();
  const prkKey = await hmacSha256(authSecret, sharedSecret);
  const keyInfo = concatBytes(
    encoder.encode('WebPush: info\0'),
    uaPublicBytes,
    asPublicBytes
  );
  const ikm = await hkdfExpandSingle(prkKey, keyInfo, 32);

  // RFC 8188 aes128gcm content encryption key & nonce
  const salt = options?.salt
    ? new Uint8Array(toArrayBuffer(options.salt))
    : crypto.getRandomValues(new Uint8Array(16));
  if (salt.byteLength !== 16) {
    throw new Error('Salt must be 16 bytes.');
  }

  const prk = await hmacSha256(salt, ikm);
  const cekInfo = encoder.encode('Content-Encoding: aes128gcm\0');
  const nonceInfo = encoder.encode('Content-Encoding: nonce\0');
  const cek = await hkdfExpandSingle(prk, cekInfo, 16);
  const nonce = await hkdfExpandSingle(prk, nonceInfo, 12);

  // Plaintext + RFC 8188 final record delimiter (0x02)
  const rawPayload = encoder.encode(payloadJson);
  const paddedPlaintext = concatBytes(rawPayload, new Uint8Array([0x02]));

  const aesKey = await crypto.subtle.importKey(
    'raw',
    toArrayBuffer(cek),
    { name: 'AES-GCM', length: 128 },
    false,
    ['encrypt']
  );

  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: toArrayBuffer(nonce), tagLength: 128 },
      aesKey,
      toArrayBuffer(paddedPlaintext)
    )
  );

  // RFC 8188 header: salt(16) || rs(4 BE uint32 = 4096) || idlen(1 = 65) || keyid(65)
  const rsBytes = new Uint8Array(4);
  new DataView(rsBytes.buffer).setUint32(0, 4096, false);
  const idLenBytes = new Uint8Array([asPublicBytes.byteLength]);

  return concatBytes(salt, rsBytes, idLenBytes, asPublicBytes, ciphertext);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sanitizeErrorText(raw: string): string {
  return (raw || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 220);
}

/**
 * Sends a single encrypted Web Push notification with bounded retries for 429/5xx.
 */
export async function sendWebPushNotification(
  env: WorkerEnv,
  subscription: PushSubscriptionKeys,
  payload: PushMessagePayload,
  options?: { ttlSeconds?: number; urgency?: 'very-low' | 'low' | 'normal' | 'high' }
): Promise<WebPushSendResult> {
  const cfg = getVapidConfigStatus(env);
  if (!cfg.configured) {
    return {
      outcome: 'auth_error',
      error: `Missing VAPID configuration: ${cfg.missingSecrets.join(', ')}`,
      attempts: 0,
    };
  }

  const endpointCheck = validatePushEndpoint(subscription.endpoint);
  if (!endpointCheck.valid || !endpointCheck.origin) {
    return {
      outcome: 'expired',
      error: endpointCheck.reason || 'Invalid push endpoint.',
      attempts: 0,
    };
  }

  let bodyBytes: Uint8Array<ArrayBuffer>;
  let authHeader: string;
  try {
    const payloadJson = JSON.stringify({
      title: payload.title,
      body: payload.body,
      url: payload.url,
      category: payload.category,
      campaignId: payload.campaignId || '',
      tag: payload.tag || payload.campaignId || `ep-${Date.now()}`,
      icon: payload.icon || '/icons/icon-192x192.png?v=ep20261225',
      badge: payload.badge || '/icons/icon-192x192.png?v=ep20261225',
      timestamp: payload.timestamp || Date.now(),
    });
    bodyBytes = await encryptWebPushPayload(
      payloadJson,
      subscription.p256dh,
      subscription.auth
    );
    authHeader = await buildVapidAuthHeader({
      audience: endpointCheck.origin,
      subject: (env.VAPID_SUBJECT || '').trim(),
      vapidPublicKey: (env.VAPID_PUBLIC_KEY || '').trim(),
      vapidPrivateKey: (env.VAPID_PRIVATE_KEY || '').trim(),
    });
  } catch (err) {
    return {
      outcome: 'failed',
      error: sanitizeErrorText(err instanceof Error ? err.message : 'Encryption error.'),
      attempts: 0,
    };
  }

  const ttl = Math.min(Math.max(options?.ttlSeconds ?? 86400, 60), 604800);
  const urgency = options?.urgency || 'normal';
  const maxAttempts = 3;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const res = await fetch(subscription.endpoint, {
        method: 'POST',
        headers: {
          Authorization: authHeader,
          'Content-Type': 'application/octet-stream',
          'Content-Encoding': 'aes128gcm',
          TTL: String(ttl),
          Urgency: urgency,
        },
        body: toArrayBuffer(bodyBytes),
      });

      if (res.status >= 200 && res.status < 300) {
        return { outcome: 'sent', httpStatus: res.status, attempts: attempt };
      }

      if (res.status === 404 || res.status === 410) {
        return {
          outcome: 'expired',
          httpStatus: res.status,
          error: 'Subscription expired or unsubscribed.',
          attempts: attempt,
        };
      }

      if (res.status === 401 || res.status === 403) {
        const txt = await res.text().catch(() => '');
        return {
          outcome: 'auth_error',
          httpStatus: res.status,
          error: sanitizeErrorText(txt || `Push service rejected VAPID auth (${res.status}).`),
          attempts: attempt,
        };
      }

      const retryable = res.status === 429 || res.status >= 500;
      const txt = await res.text().catch(() => '');
      if (retryable && attempt < maxAttempts) {
        await sleep(attempt === 1 ? 250 : 600);
        continue;
      }

      return {
        outcome: 'failed',
        httpStatus: res.status,
        error: sanitizeErrorText(txt || `Push service returned HTTP ${res.status}.`),
        attempts: attempt,
      };
    } catch (err) {
      if (attempt < maxAttempts) {
        await sleep(attempt === 1 ? 250 : 600);
        continue;
      }
      return {
        outcome: 'failed',
        error: sanitizeErrorText(err instanceof Error ? err.message : 'Network error sending push.'),
        attempts: attempt,
      };
    }
  }

  return { outcome: 'failed', error: 'Exceeded retry attempts.', attempts: maxAttempts };
}
