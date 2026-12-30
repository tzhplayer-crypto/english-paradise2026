import ImageKit, { toFile } from '@imagekit/nodejs';
import path from 'path';

export type ImageKitTargetFolder =
  | '/eclub4u/payment-qr'
  | '/eclub4u/lesson-audio'
  | '/eclub4u/payment-proofs'
  | '/eclub4u/writing-attachments'
  | '/eclub4u/advertisements'
  | '/eclub4u/documents'
  | '/eclub4u/public';

export interface ImageKitConfig {
  urlEndpoint: string;
  publicKey: string;
  privateKey: string;
}

export interface ImageKitUploadResult {
  fileId: string;
  filePath: string;
  url: string;
  size: number;
  isPrivateFile: boolean;
}

let cachedClientKey = '';
let cachedClient: ImageKit | null = null;

function readRawImageKitEnv() {
  return {
    urlEndpoint: (process.env.IMAGEKIT_URL_ENDPOINT || '').trim().replace(/\/+$/, ''),
    publicKey: (process.env.IMAGEKIT_PUBLIC_KEY || '').trim(),
    privateKey: (process.env.IMAGEKIT_PRIVATE_KEY || '').trim(),
  };
}

export function getImageKitConfig(): ImageKitConfig | null {
  const { urlEndpoint, publicKey, privateKey } = readRawImageKitEnv();
  if (!urlEndpoint || !publicKey || !privateKey) {
    return null;
  }
  return { urlEndpoint, publicKey, privateKey };
}

export function hasPartialImageKitConfig(): boolean {
  const { urlEndpoint, publicKey, privateKey } = readRawImageKitEnv();
  const count = [urlEndpoint, publicKey, privateKey].filter(Boolean).length;
  return count > 0 && count < 3;
}

export function isImageKitConfigured(): boolean {
  return getImageKitConfig() !== null;
}

export function getImageKitStatus(): {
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
} {
  const { urlEndpoint, publicKey, privateKey } = readRawImageKitEnv();
  return {
    configured: Boolean(urlEndpoint && publicKey && privateKey),
    partialConfig: hasPartialImageKitConfig(),
    urlEndpointConfigured: Boolean(urlEndpoint),
    publicKeyConfigured: Boolean(publicKey),
    privateKeyConfigured: Boolean(privateKey),
    folders: {
      paymentQr: '/eclub4u/payment-qr',
      lessonAudio: '/eclub4u/lesson-audio',
      paymentProofs: '/eclub4u/payment-proofs',
      advertisements: '/eclub4u/advertisements',
    },
  };
}

function getImageKitClient(): { client: ImageKit; config: ImageKitConfig } {
  const config = getImageKitConfig();
  if (!config) {
    throw new Error(
      'ImageKit is not configured. Set IMAGEKIT_URL_ENDPOINT, IMAGEKIT_PUBLIC_KEY, and IMAGEKIT_PRIVATE_KEY (Restricted API Key) on the server.'
    );
  }
  if (!cachedClient || cachedClientKey !== config.privateKey) {
    cachedClient = new ImageKit({
      privateKey: config.privateKey,
    });
    cachedClientKey = config.privateKey;
  }
  return { client: cachedClient, config };
}

export function getImageKitUploadAuthParams(): {
  token: string;
  expire: number;
  signature: string;
  publicKey: string;
  urlEndpoint: string;
} {
  const { client, config } = getImageKitClient();
  const authParams = client.helper.getAuthenticationParameters();
  return {
    token: authParams.token,
    expire: authParams.expire,
    signature: authParams.signature,
    publicKey: config.publicKey,
    urlEndpoint: config.urlEndpoint,
  };
}

export async function uploadBufferToImageKit(params: {
  buffer: Buffer;
  fileName: string;
  mimeType: string;
  folder: ImageKitTargetFolder;
  isPrivateFile: boolean;
  tags?: string[];
}): Promise<ImageKitUploadResult> {
  const { client } = getImageKitClient();
  const safeBaseName = path
    .basename(params.fileName || 'asset')
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .slice(0, 120);

  const uploadable = await toFile(params.buffer, safeBaseName, {
    type: params.mimeType || 'application/octet-stream',
  });

  const uploaded = await client.files.upload({
    file: uploadable,
    fileName: safeBaseName,
    folder: params.folder,
    useUniqueFileName: true,
    isPrivateFile: params.isPrivateFile,
    ...(params.tags && params.tags.length > 0 ? { tags: params.tags } : {}),
  });

  const filePath = typeof uploaded.filePath === 'string' ? uploaded.filePath.trim() : '';
  const url = typeof uploaded.url === 'string' ? uploaded.url.trim() : '';
  if (!filePath || !url) {
    throw new Error('ImageKit upload completed without returning filePath or url.');
  }

  const confirmedPrivate = Boolean(uploaded.isPrivateFile ?? params.isPrivateFile);
  if (params.isPrivateFile && !confirmedPrivate) {
    if (uploaded.fileId) {
      await deleteImageKitFile(uploaded.fileId).catch(() => {});
    }
    throw new Error('ImageKit did not mark the uploaded file as private.');
  }

  return {
    fileId: uploaded.fileId || '',
    filePath,
    url,
    size: typeof uploaded.size === 'number' ? uploaded.size : params.buffer.length,
    isPrivateFile: confirmedPrivate,
  };
}

export function getSignedImageKitUrl(filePath: string, expiresInSeconds = 900): string {
  const { client, config } = getImageKitClient();
  const trimmed = String(filePath || '').trim().replace(/^ik:\/\//, '');
  if (
    !trimmed ||
    trimmed.includes('..') ||
    trimmed.startsWith('http://') ||
    trimmed.startsWith('https://')
  ) {
    throw new Error('Invalid ImageKit media path.');
  }
  const normalizedPath = `/${trimmed.replace(/^\/+/, '')}`;
  const safeExpiresIn = Math.max(60, Math.min(3600, Math.floor(expiresInSeconds)));

  const signedUrl = client.helper.buildSrc({
    src: normalizedPath,
    urlEndpoint: config.urlEndpoint,
    signed: true,
    expiresIn: safeExpiresIn,
  });

  if (!signedUrl) {
    throw new Error('Unable to generate signed ImageKit media URL.');
  }
  return signedUrl;
}

/**
 * Removes sensitive ImageKit credentials, endpoints, query strings, and control
 * characters before logging or returning an error message to clients.
 */
export function sanitizeImageKitError(rawError: unknown): string {
  const raw = rawError instanceof Error ? rawError.message : String(rawError || '');
  let cleaned = raw
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/https?:\/\/[^\s"'<>]+/gi, '[redacted-url]');
  const { urlEndpoint, publicKey, privateKey } = readRawImageKitEnv();
  for (const secret of [privateKey, publicKey, urlEndpoint]) {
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
 * Deletes a private/public ImageKit file by fileId. Treats 404/not-found as already removed.
 */
export async function deleteImageKitFile(fileId: string): Promise<void> {
  const trimmed = String(fileId || '').trim();
  if (!trimmed || !/^[a-zA-Z0-9_-]{6,160}$/.test(trimmed)) {
    return;
  }
  const { client } = getImageKitClient();
  try {
    await client.files.delete(trimmed);
  } catch (err) {
    const status =
      typeof err === 'object' && err !== null && 'status' in err
        ? Number((err as { status?: unknown }).status)
        : 0;
    const msg = err instanceof Error ? err.message.toLowerCase() : '';
    if (status === 404 || msg.includes('not found') || msg.includes('no file')) {
      return;
    }
    throw new Error(`ImageKit file delete failed: ${sanitizeImageKitError(err)}`);
  }
}

/**
 * Retrieves a private ImageKit file strictly from the configured ImageKit endpoint
 * using a short-lived signed URL, enforcing HTTPS, origin match, timeout, and byte limit.
 */
export async function downloadPrivateImageKitFile(
  filePath: string,
  options?: { maxBytes?: number; timeoutMs?: number }
): Promise<{ bytes: Buffer; contentType: string; sizeBytes: number }> {
  const { config } = getImageKitClient();
  const maxBytes = Math.max(1024, Math.min(20 * 1024 * 1024, options?.maxBytes ?? 5 * 1024 * 1024));
  const timeoutMs = Math.max(1000, Math.min(30_000, options?.timeoutMs ?? 15_000));

  const signedUrl = getSignedImageKitUrl(filePath, 120);
  const parsedSigned = new URL(signedUrl);
  const parsedEndpoint = new URL(config.urlEndpoint);
  if (parsedSigned.protocol !== 'https:' || parsedSigned.origin !== parsedEndpoint.origin) {
    throw new Error('Signed ImageKit URL did not match the configured endpoint origin.');
  }

  const response = await fetch(signedUrl, {
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) {
    throw new Error(`ImageKit retrieval returned HTTP ${response.status}.`);
  }

  const declaredLen = Number(response.headers.get('content-length') || '');
  if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
    throw new Error('Retrieved private ImageKit file exceeds allowed size limit.');
  }

  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length === 0) {
    throw new Error('Retrieved private ImageKit file was empty.');
  }
  if (bytes.length > maxBytes) {
    throw new Error('Retrieved private ImageKit file exceeds allowed size limit.');
  }

  const rawCt = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  return {
    bytes,
    contentType: rawCt,
    sizeBytes: bytes.length,
  };
}


