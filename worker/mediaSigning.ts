import type { Lesson } from '../src/types.ts';
import { formatBackendMediaUrl, type WorkerEnv } from './types.ts';
import {
  base64UrlToBytes,
  bytesToBase64Url,
  constantTimeStringEquals,
  hmacSha256Bytes,
  randomHex,
  safeBasename,
} from './paymentValidation.ts';

export interface SignedMediaPayload {
  provider: 'local' | 'r2' | 'imagekit';
  key: string;
  uid: string;
  exp: number;
}

// Per-isolate CSPRNG fallback used only when MEDIA_SIGNING_SECRET is not set (never persisted/logged).
// Initialized lazily inside request scope to satisfy Cloudflare Workers global-scope restrictions (error 10021).
let ephemeralFallbackSecret: string | null = null;

function getMediaSigningSecret(env: WorkerEnv): string {
  const configured = (env.MEDIA_SIGNING_SECRET || '').trim();
  if (configured) return configured;
  if (!ephemeralFallbackSecret) {
    ephemeralFallbackSecret = randomHex(32);
  }
  return ephemeralFallbackSecret;
}

export async function createSignedMediaToken(
  env: WorkerEnv,
  provider: 'local' | 'r2' | 'imagekit',
  key: string,
  uid: string,
  ttlMs = 15 * 60 * 1000
): Promise<string> {
  const payload: SignedMediaPayload = {
    provider,
    key,
    uid,
    exp: Date.now() + ttlMs,
  };
  const encoded = bytesToBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
  const sigBytes = await hmacSha256Bytes(getMediaSigningSecret(env), encoded);
  const sig = bytesToBase64Url(sigBytes);
  return `${encoded}.${sig}`;
}

export async function verifySignedMediaToken(
  env: WorkerEnv,
  token: string
): Promise<SignedMediaPayload | null> {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, providedSig] = parts;
  if (!encoded || !providedSig) return null;

  const expectedSigBytes = await hmacSha256Bytes(getMediaSigningSecret(env), encoded);
  const expectedSig = bytesToBase64Url(expectedSigBytes);

  if (!constantTimeStringEquals(providedSig, expectedSig)) {
    return null;
  }

  try {
    const jsonStr = new TextDecoder().decode(base64UrlToBytes(encoded));
    const parsed = JSON.parse(jsonStr) as SignedMediaPayload;
    if (
      !parsed ||
      (parsed.provider !== 'local' && parsed.provider !== 'r2' && parsed.provider !== 'imagekit') ||
      typeof parsed.key !== 'string' ||
      typeof parsed.exp !== 'number' ||
      parsed.exp <= Date.now()
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export async function signLessonAssetUrl(
  env: WorkerEnv,
  rawUrl: string | undefined,
  uid: string,
  publicOrigin?: string
): Promise<string> {
  if (!rawUrl) return '';
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.startsWith('#')) return trimmed;

  if (trimmed.startsWith('ik://')) {
    const filePath = trimmed.slice('ik://'.length);
    const token = await createSignedMediaToken(env, 'imagekit', filePath, uid);
    return formatBackendMediaUrl(`/api/media/access?token=${encodeURIComponent(token)}`, publicOrigin);
  }

  if (trimmed.startsWith('r2://')) {
    const key = trimmed.slice('r2://'.length);
    const token = await createSignedMediaToken(env, 'r2', key, uid);
    return formatBackendMediaUrl(`/api/media/access?token=${encodeURIComponent(token)}`, publicOrigin);
  }

  if (trimmed.startsWith('/api/private/lessons/')) {
    const filename = safeBasename(trimmed);
    const token = await createSignedMediaToken(env, 'local', `lessons/${filename}`, uid);
    return formatBackendMediaUrl(`/api/media/access?token=${encodeURIComponent(token)}`, publicOrigin);
  }

  if (
    trimmed.startsWith('/api/media/') ||
    trimmed.startsWith('/api/private/') ||
    trimmed.startsWith('/uploads/')
  ) {
    return formatBackendMediaUrl(trimmed, publicOrigin);
  }

  return trimmed;
}

export async function signLessonForApprovedCaller(
  env: WorkerEnv,
  lesson: Lesson,
  uid: string,
  publicOrigin?: string
): Promise<Lesson> {
  const [thumbnailUrl, audioUrl, videoUrl, downloadableDocs] = await Promise.all([
    lesson.thumbnailUrl
      ? signLessonAssetUrl(env, lesson.thumbnailUrl, uid, publicOrigin)
      : Promise.resolve(lesson.thumbnailUrl),
    lesson.audioUrl
      ? signLessonAssetUrl(env, lesson.audioUrl, uid, publicOrigin)
      : Promise.resolve(lesson.audioUrl),
    lesson.videoUrl
      ? signLessonAssetUrl(env, lesson.videoUrl, uid, publicOrigin)
      : Promise.resolve(lesson.videoUrl),
    Promise.all(
      (lesson.downloadableDocs || []).map(async (doc) => ({
        ...doc,
        url: await signLessonAssetUrl(env, doc.url, uid, publicOrigin),
      }))
    ),
  ]);

  return {
    ...lesson,
    thumbnailUrl,
    audioUrl,
    videoUrl,
    downloadableDocs,
  };
}
