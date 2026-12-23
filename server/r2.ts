import crypto from 'crypto';

interface R2Config {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucketName: string;
}

function getR2Config(): R2Config | null {
  const accountId = (process.env.R2_ACCOUNT_ID || '').trim();
  const accessKeyId = (process.env.R2_ACCESS_KEY_ID || '').trim();
  const secretAccessKey = (process.env.R2_SECRET_ACCESS_KEY || '').trim();
  const bucketName = (process.env.R2_BUCKET_NAME || '').trim();
  if (!accountId || !accessKeyId || !secretAccessKey || !bucketName) {
    return null;
  }
  return { accountId, accessKeyId, secretAccessKey, bucketName };
}

export function isR2Enabled(): boolean {
  return (process.env.R2_ENABLED || '').trim().toLowerCase() === 'true';
}

export function hasR2Credentials(): boolean {
  return getR2Config() !== null;
}

export function isR2Configured(): boolean {
  return isR2Enabled() && hasR2Credentials();
}

export function getR2Status(): {
  temporarilyDisabled: boolean;
  enabled: boolean;
  hasCredentials: boolean;
  active: boolean;
} {
  const enabled = isR2Enabled();
  const hasCredentials = hasR2Credentials();
  return {
    temporarilyDisabled: !enabled,
    enabled,
    hasCredentials,
    active: enabled && hasCredentials,
  };
}

function sha256Hex(data: Buffer | string): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return crypto.createHmac('sha256', key).update(data).digest();
}

function getSignatureKey(secretKey: string, dateStamp: string, region: string, service: string): Buffer {
  const kDate = hmacSha256(`AWS4${secretKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, region);
  const kService = hmacSha256(kRegion, service);
  return hmacSha256(kService, 'aws4_request');
}

function encodeRfc3986(str: string): string {
  return encodeURIComponent(str).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

function encodeKeyPath(key: string): string {
  return key
    .split('/')
    .filter(Boolean)
    .map((segment) => encodeRfc3986(segment))
    .join('/');
}

function formatAmzDate(date: Date): { amzDate: string; dateStamp: string } {
  const iso = date.toISOString().replace(/[:-]|\.\d{3}/g, '');
  return {
    amzDate: iso,
    dateStamp: iso.slice(0, 8),
  };
}

export async function putPrivateR2Object(
  objectKey: string,
  body: Buffer,
  contentType: string
): Promise<void> {
  if (!isR2Enabled()) {
    throw new Error('Cloudflare R2 integration is temporarily disabled.');
  }
  const cfg = getR2Config();
  if (!cfg) {
    throw new Error('Cloudflare R2 is not configured.');
  }

  const host = `${cfg.accountId}.r2.cloudflarestorage.com`;
  const canonicalUri = `/${encodeRfc3986(cfg.bucketName)}/${encodeKeyPath(objectKey)}`;
  const { amzDate, dateStamp } = formatAmzDate(new Date());
  const payloadHash = sha256Hex(body);
  const region = 'auto';
  const service = 's3';

  const canonicalHeaders =
    `content-type:${contentType}\n` +
    `host:${host}\n` +
    `x-amz-content-sha256:${payloadHash}\n` +
    `x-amz-date:${amzDate}\n`;
  const signedHeaders = 'content-type;host;x-amz-content-sha256;x-amz-date';

  const canonicalRequest = [
    'PUT',
    canonicalUri,
    '',
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n');

  const signingKey = getSignatureKey(cfg.secretAccessKey, dateStamp, region, service);
  const signature = hmacSha256(signingKey, stringToSign).toString('hex');
  const authorization =
    `AWS4-HMAC-SHA256 Credential=${cfg.accessKeyId}/${credentialScope}, ` +
    `SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const response = await fetch(`https://${host}${canonicalUri}`, {
    method: 'PUT',
    headers: {
      'Content-Type': contentType,
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': amzDate,
      Authorization: authorization,
    },
    body: new Uint8Array(body),
  });

  if (!response.ok) {
    await response.text().catch(() => '');
    throw new Error(`R2 upload failed (HTTP ${response.status}).`);
  }
}

export function getR2SignedDownloadUrl(objectKey: string, expiresSeconds = 900): string {
  if (!isR2Enabled()) {
    throw new Error('Cloudflare R2 integration is temporarily disabled.');
  }
  const cfg = getR2Config();
  if (!cfg) {
    throw new Error('Cloudflare R2 is not configured.');
  }

  const host = `${cfg.accountId}.r2.cloudflarestorage.com`;
  const canonicalUri = `/${encodeRfc3986(cfg.bucketName)}/${encodeKeyPath(objectKey)}`;
  const { amzDate, dateStamp } = formatAmzDate(new Date());
  const region = 'auto';
  const service = 's3';
  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;

  const queryParams: [string, string][] = [
    ['X-Amz-Algorithm', 'AWS4-HMAC-SHA256'],
    ['X-Amz-Credential', `${cfg.accessKeyId}/${credentialScope}`],
    ['X-Amz-Date', amzDate],
    ['X-Amz-Expires', String(Math.max(60, Math.min(3600, Math.floor(expiresSeconds))))],
    ['X-Amz-SignedHeaders', 'host'],
  ];

  const canonicalQuery = queryParams
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${encodeRfc3986(k)}=${encodeRfc3986(v)}`)
    .join('&');

  const canonicalRequest = [
    'GET',
    canonicalUri,
    canonicalQuery,
    `host:${host}\n`,
    'host',
    'UNSIGNED-PAYLOAD',
  ].join('\n');

  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n');

  const signingKey = getSignatureKey(cfg.secretAccessKey, dateStamp, region, service);
  const signature = hmacSha256(signingKey, stringToSign).toString('hex');

  return `https://${host}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`;
}

/**
 * Removes sensitive R2 account identifiers, credentials, bucket names, URLs, and
 * control characters before logging or returning an error message to clients.
 */
export function sanitizeR2Error(rawError: unknown): string {
  const raw = rawError instanceof Error ? rawError.message : String(rawError || '');
  let cleaned = raw.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  const cfg = getR2Config();
  if (cfg) {
    for (const secret of [cfg.secretAccessKey, cfg.accessKeyId, cfg.accountId, cfg.bucketName]) {
      if (secret && secret.length >= 4) {
        cleaned = cleaned.split(secret).join('[redacted]');
      }
    }
  }
  cleaned = cleaned
    .replace(/https?:\/\/[^\s"'<>]+/gi, '[redacted-url]')
    .replace(/[a-f0-9]{24,}\.r2\.cloudflarestorage\.com/gi, '[redacted-host]')
    .slice(0, 220)
    .trim();
  return cleaned || 'Private storage request failed.';
}

/**
 * Deletes an object from private Cloudflare R2 via SigV4 DELETE. Treats 404 as already removed.
 */
export async function deletePrivateR2Object(objectKey: string): Promise<void> {
  const trimmedKey = String(objectKey || '').trim().replace(/^\/+/, '');
  if (!trimmedKey || trimmedKey.includes('..')) {
    return;
  }
  if (!isR2Enabled()) {
    throw new Error('Cloudflare R2 integration is temporarily disabled.');
  }
  const cfg = getR2Config();
  if (!cfg) {
    throw new Error('Cloudflare R2 is not configured.');
  }

  const host = `${cfg.accountId}.r2.cloudflarestorage.com`;
  const canonicalUri = `/${encodeRfc3986(cfg.bucketName)}/${encodeKeyPath(trimmedKey)}`;
  const { amzDate, dateStamp } = formatAmzDate(new Date());
  const payloadHash = sha256Hex('');
  const region = 'auto';
  const service = 's3';

  const canonicalHeaders =
    `host:${host}\n` +
    `x-amz-content-sha256:${payloadHash}\n` +
    `x-amz-date:${amzDate}\n`;
  const signedHeaders = 'host;x-amz-content-sha256;x-amz-date';
  const canonicalRequest = [
    'DELETE',
    canonicalUri,
    '',
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n');

  const signingKey = getSignatureKey(cfg.secretAccessKey, dateStamp, region, service);
  const signature = hmacSha256(signingKey, stringToSign).toString('hex');
  const authorization =
    `AWS4-HMAC-SHA256 Credential=${cfg.accessKeyId}/${credentialScope}, ` +
    `SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const response = await fetch(`https://${host}${canonicalUri}`, {
    method: 'DELETE',
    headers: {
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': amzDate,
      Authorization: authorization,
    },
    signal: AbortSignal.timeout(15_000),
  });

  if (response.status === 404 || response.status === 204 || response.ok) {
    return;
  }
  throw new Error(`R2 delete failed (HTTP ${response.status}).`);
}

