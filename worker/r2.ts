import type { WorkerEnv } from './types.ts';
import {
  bytesToHex,
  hmacSha256Bytes,
  sha256HexBytes,
  sha256HexString,
} from './paymentValidation.ts';

interface ExternalR2Config {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucketName: string;
}

function getExternalR2Config(env: WorkerEnv): ExternalR2Config | null {
  const accountId = (env.R2_ACCOUNT_ID || '').trim();
  const accessKeyId = (env.R2_ACCESS_KEY_ID || '').trim();
  const secretAccessKey = (env.R2_SECRET_ACCESS_KEY || '').trim();
  const bucketName = (env.R2_BUCKET_NAME || '').trim();
  if (!accountId || !accessKeyId || !secretAccessKey || !bucketName) {
    return null;
  }
  return { accountId, accessKeyId, secretAccessKey, bucketName };
}

export function isR2Enabled(env: WorkerEnv): boolean {
  return (env.R2_ENABLED || '').trim().toLowerCase() === 'true';
}

export function hasR2Credentials(env: WorkerEnv): boolean {
  return Boolean(env.MEDIA_BUCKET) || getExternalR2Config(env) !== null;
}

export function isR2Configured(env: WorkerEnv): boolean {
  return Boolean(env.MEDIA_BUCKET) || (isR2Enabled(env) && getExternalR2Config(env) !== null);
}

export function getR2Status(env: WorkerEnv): {
  temporarilyDisabled: boolean;
  enabled: boolean;
  hasCredentials: boolean;
  active: boolean;
  bindingConfigured: boolean;
} {
  const bindingConfigured = Boolean(env.MEDIA_BUCKET);
  const enabled = bindingConfigured || isR2Enabled(env);
  const hasCredentials = hasR2Credentials(env);
  return {
    temporarilyDisabled: !enabled,
    enabled,
    hasCredentials,
    active: bindingConfigured || (isR2Enabled(env) && getExternalR2Config(env) !== null),
    bindingConfigured,
  };
}

function encodeRfc3986(str: string): string {
  return encodeURIComponent(str).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
  );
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

async function getAwsSigningKey(
  secretKey: string,
  dateStamp: string,
  region: string,
  service: string
): Promise<Uint8Array> {
  const kDate = await hmacSha256Bytes(`AWS4${secretKey}`, dateStamp);
  const kRegion = await hmacSha256Bytes(kDate, region);
  const kService = await hmacSha256Bytes(kRegion, service);
  return hmacSha256Bytes(kService, 'aws4_request');
}

export async function putMediaObject(
  env: WorkerEnv,
  objectKey: string,
  bytes: Uint8Array,
  contentType: string
): Promise<'r2-binding' | 'r2-s3'> {
  if (env.MEDIA_BUCKET) {
    await env.MEDIA_BUCKET.put(objectKey, bytes, {
      httpMetadata: {
        contentType: contentType || 'application/octet-stream',
      },
    });
    return 'r2-binding';
  }

  if (!isR2Enabled(env)) {
    throw new Error('Cloudflare R2 binding is not attached and external R2 is disabled.');
  }
  const cfg = getExternalR2Config(env);
  if (!cfg) {
    throw new Error('Cloudflare R2 is not configured.');
  }

  const host = `${cfg.accountId}.r2.cloudflarestorage.com`;
  const canonicalUri = `/${encodeRfc3986(cfg.bucketName)}/${encodeKeyPath(objectKey)}`;
  const { amzDate, dateStamp } = formatAmzDate(new Date());
  const payloadHash = await sha256HexBytes(bytes);
  const region = 'auto';
  const service = 's3';

  const canonicalHeaders =
    `content-type:${contentType}\n` +
    `host:${host}\n` +
    `x-amz-content-sha256:${payloadHash}\n` +
    `x-amz-date:${amzDate}\n`;
  const signedHeaders = 'content-type;host;x-amz-content-sha256;x-amz-date';
  const canonicalRequest = ['PUT', canonicalUri, '', canonicalHeaders, signedHeaders, payloadHash].join('\n');
  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    await sha256HexString(canonicalRequest),
  ].join('\n');

  const signingKey = await getAwsSigningKey(cfg.secretAccessKey, dateStamp, region, service);
  const signature = bytesToHex(await hmacSha256Bytes(signingKey, stringToSign));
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
    body: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
  });

  if (!response.ok) {
    await response.text().catch(() => '');
    throw new Error(`R2 upload failed (HTTP ${response.status}).`);
  }
  return 'r2-s3';
}

export async function getR2SignedDownloadUrl(
  env: WorkerEnv,
  objectKey: string,
  expiresSeconds = 900
): Promise<string | null> {
  if (!isR2Enabled(env)) return null;
  const cfg = getExternalR2Config(env);
  if (!cfg) return null;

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
    await sha256HexString(canonicalRequest),
  ].join('\n');
  const signingKey = await getAwsSigningKey(cfg.secretAccessKey, dateStamp, region, service);
  const signature = bytesToHex(await hmacSha256Bytes(signingKey, stringToSign));

  return `https://${host}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`;
}

export async function getMediaObjectResponse(
  env: WorkerEnv,
  objectKey: string,
  cacheControl: string
): Promise<Response | null> {
  if (!env.MEDIA_BUCKET) return null;
  const obj = await env.MEDIA_BUCKET.get(objectKey);
  if (!obj) return null;

  const headers = new Headers();
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Cache-Control', cacheControl);
  if (obj.httpMetadata?.contentType) {
    headers.set('Content-Type', obj.httpMetadata.contentType);
  }
  if (obj.httpEtag) {
    headers.set('ETag', obj.httpEtag);
  }
  return new Response(obj.body as unknown as BodyInit, {
    status: 200,
    headers,
  });
}

/**
 * Removes sensitive R2 account identifiers, credentials, bucket names, URLs, and
 * control characters before logging or returning an error message to clients.
 */
export function sanitizeR2Error(env: WorkerEnv, rawError: unknown): string {
  const raw = rawError instanceof Error ? rawError.message : String(rawError || '');
  let cleaned = raw.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  const cfg = getExternalR2Config(env);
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
 * Deletes an object from R2 binding or external SigV4 R2. Treats 404 as already removed.
 */
export async function deleteMediaObject(env: WorkerEnv, objectKey: string): Promise<void> {
  const trimmedKey = String(objectKey || '').trim().replace(/^\/+/, '');
  if (!trimmedKey || trimmedKey.includes('..')) {
    return;
  }

  if (env.MEDIA_BUCKET) {
    await env.MEDIA_BUCKET.delete(trimmedKey);
    return;
  }

  if (!isR2Enabled(env)) {
    throw new Error('Cloudflare R2 binding is not attached and external R2 is disabled.');
  }
  const cfg = getExternalR2Config(env);
  if (!cfg) {
    throw new Error('Cloudflare R2 is not configured.');
  }

  const host = `${cfg.accountId}.r2.cloudflarestorage.com`;
  const canonicalUri = `/${encodeRfc3986(cfg.bucketName)}/${encodeKeyPath(trimmedKey)}`;
  const { amzDate, dateStamp } = formatAmzDate(new Date());
  const payloadHash = await sha256HexString('');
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
    await sha256HexString(canonicalRequest),
  ].join('\n');

  const signingKey = await getAwsSigningKey(cfg.secretAccessKey, dateStamp, region, service);
  const signature = bytesToHex(await hmacSha256Bytes(signingKey, stringToSign));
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

