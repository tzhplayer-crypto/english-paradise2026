import type { WorkerEnv } from './types.ts';
import {
  bytesToBase64,
  hmacSha1Hex,
  safeBasename,
} from './paymentValidation.ts';

export interface ImageKitConfig {
  urlEndpoint: string;
  publicKey: string;
  privateKey: string;
}

export interface ImageKitStatus {
  configured: boolean;
  partialConfig: boolean;
  urlEndpointConfigured: boolean;
  publicKeyConfigured: boolean;
  privateKeyConfigured: boolean;
  folders: {
    paymentQr: '/eclub4u/payment-qr';
    lessonAudio: '/eclub4u/lesson-audio';
    paymentProofs: '/eclub4u/payment-proofs';
    advertisements: '/eclub4u/advertisements';
  };
}

export interface ImageKitUploadResult {
  fileId: string;
  name: string;
  filePath: string;
  url: string;
  size: number;
  isPrivateFile: boolean;
}

function getRawImageKitConfig(env: WorkerEnv) {
  const urlEndpoint = (env.IMAGEKIT_URL_ENDPOINT || '').trim().replace(/\/+$/, '');
  const publicKey = (env.IMAGEKIT_PUBLIC_KEY || '').trim();
  const privateKey = (env.IMAGEKIT_PRIVATE_KEY || '').trim();
  return { urlEndpoint, publicKey, privateKey };
}

export function getImageKitConfig(env: WorkerEnv): ImageKitConfig | null {
  const cfg = getRawImageKitConfig(env);
  if (!cfg.urlEndpoint || !cfg.publicKey || !cfg.privateKey) return null;
  try {
    const parsed = new URL(cfg.urlEndpoint);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  } catch {
    return null;
  }
  return cfg;
}

export function isImageKitConfigured(env: WorkerEnv): boolean {
  return getImageKitConfig(env) !== null;
}

export function hasPartialImageKitConfig(env: WorkerEnv): boolean {
  const cfg = getRawImageKitConfig(env);
  const count =
    (cfg.urlEndpoint ? 1 : 0) + (cfg.publicKey ? 1 : 0) + (cfg.privateKey ? 1 : 0);
  return count > 0 && count < 3;
}

export function getImageKitStatus(env: WorkerEnv): ImageKitStatus {
  const cfg = getRawImageKitConfig(env);
  return {
    configured: getImageKitConfig(env) !== null,
    partialConfig: hasPartialImageKitConfig(env),
    urlEndpointConfigured: Boolean(cfg.urlEndpoint),
    publicKeyConfigured: Boolean(cfg.publicKey),
    privateKeyConfigured: Boolean(cfg.privateKey),
    folders: {
      paymentQr: '/eclub4u/payment-qr',
      lessonAudio: '/eclub4u/lesson-audio',
      paymentProofs: '/eclub4u/payment-proofs',
      advertisements: '/eclub4u/advertisements',
    },
  };
}

export async function getImageKitUploadAuthParams(
  env: WorkerEnv,
  expireSeconds = 600
): Promise<{
  token: string;
  expire: number;
  signature: string;
  publicKey: string;
  urlEndpoint: string;
}> {
  const cfg = getImageKitConfig(env);
  if (!cfg) {
    throw new Error('ImageKit is not configured on this server.');
  }
  const token = crypto.randomUUID();
  const expire = Math.floor(Date.now() / 1000) + Math.max(60, Math.min(3500, expireSeconds));
  const signature = await hmacSha1Hex(cfg.privateKey, `${token}${expire}`);
  return {
    token,
    expire,
    signature,
    publicKey: cfg.publicKey,
    urlEndpoint: cfg.urlEndpoint,
  };
}

export async function uploadBufferToImageKit(
  env: WorkerEnv,
  params: {
    bytes: Uint8Array;
    fileName: string;
    mimeType: string;
    folder: string;
    isPrivateFile: boolean;
    tags?: string[];
  }
): Promise<ImageKitUploadResult> {
  const cfg = getImageKitConfig(env);
  if (!cfg) {
    throw new Error('ImageKit is not configured on this server.');
  }

  const safeName = safeBasename(params.fileName).replace(/[^a-zA-Z0-9._-]/g, '_') || 'upload.bin';
  const normalizedFolder = `/${params.folder.replace(/^\/+|\/+$/g, '')}`;

  const form = new FormData();
  const copy = new Uint8Array(params.bytes);
  form.append('file', new Blob([copy], { type: params.mimeType || 'application/octet-stream' }), safeName);
  form.append('fileName', safeName);
  form.append('folder', normalizedFolder);
  form.append('useUniqueFileName', 'true');
  form.append('isPrivateFile', params.isPrivateFile ? 'true' : 'false');
  if (params.tags && params.tags.length > 0) {
    form.append('tags', params.tags.join(','));
  }

  const authHeader = `Basic ${bytesToBase64(new TextEncoder().encode(`${cfg.privateKey}:`))}`;
  const resp = await fetch('https://upload.imagekit.io/api/v1/files/upload', {
    method: 'POST',
    headers: {
      Authorization: authHeader,
    },
    body: form,
    signal: AbortSignal.timeout(25_000),
  });

  const data = (await resp.json().catch(() => ({}))) as {
    fileId?: string;
    name?: string;
    filePath?: string;
    url?: string;
    size?: number;
    isPrivateFile?: boolean;
    message?: string;
  };

  if (!resp.ok || !data.url || !data.filePath) {
    throw new Error(data.message || `ImageKit upload failed (${resp.status}).`);
  }

  const confirmedPrivate = Boolean(data.isPrivateFile ?? params.isPrivateFile);
  if (params.isPrivateFile && !confirmedPrivate) {
    if (data.fileId) {
      await deleteImageKitFile(env, data.fileId).catch(() => {});
    }
    throw new Error('ImageKit did not mark the uploaded file as private.');
  }

  return {
    fileId: data.fileId || '',
    name: data.name || safeName,
    filePath: data.filePath,
    url: data.url,
    size: Number(data.size ?? params.bytes.byteLength),
    isPrivateFile: confirmedPrivate,
  };
}

/**
 * Generates a short-lived signed ImageKit private URL matching ImageKit's official
 * URL signing spec (@imagekit/nodejs): HMAC-SHA1(privateKey, relativePathWithoutLeadingSlash + expireTimestamp).
 */
export async function getSignedImageKitUrl(
  env: WorkerEnv,
  rawFilePath: string,
  expiresInSeconds = 900
): Promise<string> {
  const cfg = getImageKitConfig(env);
  if (!cfg) {
    throw new Error('ImageKit is not configured on this server.');
  }

  const endpoint = cfg.urlEndpoint.replace(/\/+$/, '');
  const endpointPath = new URL(endpoint).pathname.replace(/^\/+|\/+$/g, '');
  let cleanPath = rawFilePath.trim();
  if (/^https?:\/\//i.test(cleanPath)) {
    const parsed = new URL(cleanPath);
    cleanPath = parsed.pathname;
  }
  cleanPath = `/${cleanPath.replace(/^\/+/, '')}`;
  if (endpointPath && cleanPath.startsWith(`/${endpointPath}/`)) {
    cleanPath = cleanPath.slice(endpointPath.length + 1);
  }

  const expire = Math.floor(Date.now() / 1000) + Math.max(60, Math.min(3600, Math.floor(expiresInSeconds)));
  const encodedPath = encodeURI(cleanPath);
  const relativeForSigning = `${encodedPath.replace(/^\/+/, '')}${expire}`;
  const signature = await hmacSha1Hex(cfg.privateKey, relativeForSigning);
  return `${endpoint}${encodedPath}?ik-t=${expire}&ik-s=${signature}`;
}

/**
 * Removes sensitive ImageKit credentials, endpoints, query strings, and control
 * characters before logging or returning an error message to clients.
 */
export function sanitizeImageKitError(env: WorkerEnv, rawError: unknown): string {
  const raw = rawError instanceof Error ? rawError.message : String(rawError || '');
  let cleaned = raw
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/https?:\/\/[^\s"'<>]+/gi, '[redacted-url]');
  const cfg = getRawImageKitConfig(env);
  for (const secret of [cfg.privateKey, cfg.publicKey, cfg.urlEndpoint]) {
    if (secret && secret.length >= 4) {
      cleaned = cleaned.split(secret).join('[redacted]');
    }
  }
  cleaned = cleaned
    .replace(/\b(private_|public_)[A-Za-z0-9+/=_-]{6,}/g, '[redacted-key]')
    .slice(0, 220)
    .trim();
  return cleaned || 'Storage provider request failed.';
}

/**
 * Deletes an ImageKit file by fileId via the ImageKit REST API. Treats 404 as already removed.
 */
export async function deleteImageKitFile(env: WorkerEnv, fileId: string): Promise<void> {
  const trimmed = String(fileId || '').trim();
  if (!trimmed || !/^[a-zA-Z0-9_-]{6,160}$/.test(trimmed)) {
    return;
  }
  const cfg = getImageKitConfig(env);
  if (!cfg) {
    throw new Error('ImageKit is not configured on this server.');
  }
  const authHeader = `Basic ${bytesToBase64(new TextEncoder().encode(`${cfg.privateKey}:`))}`;
  const resp = await fetch(`https://api.imagekit.io/v1/files/${encodeURIComponent(trimmed)}`, {
    method: 'DELETE',
    headers: {
      Authorization: authHeader,
    },
    signal: AbortSignal.timeout(15_000),
  });
  if (resp.status === 404) {
    return;
  }
  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    throw new Error(
      `ImageKit file delete failed (${resp.status}): ${sanitizeImageKitError(env, errText)}`
    );
  }
}

/**
 * Retrieves a private ImageKit payment screenshot strictly from `/eclub4u/payment-proofs/`
 * on the configured ImageKit endpoint using a short-lived signed URL.
 * Enforces HTTPS, exact origin match, no redirects, timeout, non-empty body, and byte limit.
 */
export async function downloadPrivateImageKitFile(
  env: WorkerEnv,
  rawFilePath: string,
  options?: {
    maxBytes?: number;
    timeoutMs?: number;
    allowedPrefix?: '/eclub4u/payment-proofs/' | '/eclub4u/writing-attachments/';
  }
): Promise<{ bytes: Uint8Array; contentType: string; sizeBytes: number }> {
  const cfg = getImageKitConfig(env);
  if (!cfg) {
    throw new Error('ImageKit is not configured on this server.');
  }

  const allowedPrefix = options?.allowedPrefix || '/eclub4u/payment-proofs/';
  const trimmed = String(rawFilePath || '').trim().replace(/^ik:\/\//, '');
  if (
    !trimmed ||
    trimmed.includes('..') ||
    /^https?:\/\//i.test(trimmed) ||
    trimmed.includes('\\')
  ) {
    throw new Error('Invalid private ImageKit file path.');
  }
  const normalizedPath = `/${trimmed.replace(/^\/+/, '')}`;
  if (!normalizedPath.startsWith(allowedPrefix)) {
    throw new Error(`Private ImageKit path must reside inside ${allowedPrefix}.`);
  }

  const maxBytes = Math.max(1024, Math.min(20 * 1024 * 1024, options?.maxBytes ?? 5 * 1024 * 1024));
  const timeoutMs = Math.max(1000, Math.min(30_000, options?.timeoutMs ?? 15_000));

  const signedUrl = await getSignedImageKitUrl(env, normalizedPath, 120);
  const parsedSigned = new URL(signedUrl);
  const parsedEndpoint = new URL(cfg.urlEndpoint);
  if (parsedSigned.protocol !== 'https:' || parsedSigned.origin !== parsedEndpoint.origin) {
    throw new Error('Signed ImageKit URL did not match the configured endpoint origin.');
  }

  const response = await fetch(signedUrl, {
    redirect: 'manual',
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (response.status >= 300 && response.status < 400) {
    throw new Error('ImageKit retrieval returned an unexpected redirect.');
  }
  if (!response.ok) {
    throw new Error(`ImageKit retrieval returned HTTP ${response.status}.`);
  }

  const declaredLen = Number(response.headers.get('content-length') || '');
  if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
    throw new Error('Retrieved private ImageKit file exceeds allowed size limit.');
  }

  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength === 0) {
    throw new Error('Retrieved private ImageKit file was empty.');
  }
  if (bytes.byteLength > maxBytes) {
    throw new Error('Retrieved private ImageKit file exceeds allowed size limit.');
  }

  const rawCt = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  return {
    bytes,
    contentType: rawCt,
    sizeBytes: bytes.byteLength,
  };
}


