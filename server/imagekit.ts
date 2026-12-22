import ImageKit, { toFile } from '@imagekit/nodejs';
import path from 'path';

export type ImageKitTargetFolder = '/eclub4u/payment-qr' | '/eclub4u/lesson-audio';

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

  return {
    fileId: uploaded.fileId || '',
    filePath,
    url,
    size: typeof uploaded.size === 'number' ? uploaded.size : params.buffer.length,
    isPrivateFile: Boolean(uploaded.isPrivateFile ?? params.isPrivateFile),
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
