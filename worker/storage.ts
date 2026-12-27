import { HttpError, type WorkerEnv } from './types.ts';
import {
  getImageKitStatus,
  hasPartialImageKitConfig,
  isImageKitConfigured,
  sanitizeImageKitError,
  uploadBufferToImageKit,
  type ImageKitStatus,
} from './imagekit.ts';
import {
  getMediaObjectResponse,
  getR2SignedDownloadUrl,
  getR2Status,
  isR2Configured,
  putMediaObject,
} from './r2.ts';
import { safeBasename } from './paymentValidation.ts';

export type StorageProviderId = 'cloudflare-r2' | 'imagekit' | 'none';

export interface StorageSummary {
  r2Active: boolean;
  r2Required: false;
  imagekitActive: boolean;
  activeProvider: StorageProviderId;
  r2Status: ReturnType<typeof getR2Status>;
  imagekitStatus: ImageKitStatus;
}

export class StorageDisabledError extends HttpError {
  constructor(message?: string) {
    super(
      503,
      message ||
        'File upload storage is currently disabled (optional Cloudflare R2 / ImageKit is not configured). Payment screenshots continue working in memory via Telegram and CFO review.',
      'STORAGE_DISABLED'
    );
  }
}

export function getStorageSummary(env: WorkerEnv): StorageSummary {
  const r2Status = getR2Status(env);
  const imagekitStatus = getImageKitStatus(env);
  const activeProvider: StorageProviderId = r2Status.active
    ? 'cloudflare-r2'
    : imagekitStatus.configured
      ? 'imagekit'
      : 'none';
  return {
    r2Active: r2Status.active,
    r2Required: false,
    imagekitActive: imagekitStatus.configured,
    activeProvider,
    r2Status,
    imagekitStatus,
  };
}

export type StoredUploadScope = 'avatar' | 'payment-qr' | 'public' | 'lesson-media' | 'writing-attachment';

export interface StorageUploadResult {
  storageProvider: 'imagekit' | 'cloudflare-r2';
  url?: string;
  objectKey?: string;
  storedName?: string;
  fileId?: string;
  filePath?: string;
}

/**
 * Modular zero-cost-compatible upload dispatcher.
 * - Prefers ImageKit (free tier, no credit card) when configured for images/lesson audio.
 * - Uses Cloudflare R2 seamlessly whenever `MEDIA_BUCKET` binding or `R2_ENABLED=true`
 *   external credentials are provided later — zero code changes required.
 * - Throws structured `StorageDisabledError` (HTTP 503, `code: "STORAGE_DISABLED"`)
 *   when no storage backend is active.
 */
export async function uploadOptionalStorageObject(
  env: WorkerEnv,
  params: {
    scope: StoredUploadScope;
    bytes: Uint8Array;
    uniqueName: string;
    mimeType: string;
    isLessonAudio?: boolean;
  }
): Promise<StorageUploadResult> {
  const { scope, bytes, uniqueName, mimeType, isLessonAudio } = params;

  const canTryImageKit =
    scope === 'avatar' ||
    scope === 'payment-qr' ||
    scope === 'public' ||
    scope === 'writing-attachment' ||
    (scope === 'lesson-media' && Boolean(isLessonAudio));

  if (canTryImageKit) {
    if (hasPartialImageKitConfig(env)) {
      throw new HttpError(
        500,
        'ImageKit configuration is incomplete. Set IMAGEKIT_URL_ENDPOINT, IMAGEKIT_PUBLIC_KEY, and IMAGEKIT_PRIVATE_KEY.',
        'IMAGEKIT_PARTIAL_CONFIG'
      );
    }
    if (isImageKitConfigured(env)) {
      const isPublicPdf = scope === 'public' && mimeType.toLowerCase() === 'application/pdf';
      const isWritingAttachment = scope === 'writing-attachment';
      const folder =
        scope === 'payment-qr'
          ? '/eclub4u/payment-qr'
          : scope === 'avatar'
            ? '/eclub4u/avatars'
            : isWritingAttachment
              ? '/eclub4u/writing-attachments'
              : isPublicPdf
                ? '/eclub4u/documents'
                : scope === 'public'
                  ? '/eclub4u/public'
                  : '/eclub4u/lesson-audio';
      const isPrivateFile = isWritingAttachment || (scope === 'lesson-media' && Boolean(isLessonAudio));
      const tags = isPublicPdf
        ? ['public', 'pdf', 'cms-document']
        : isWritingAttachment
          ? ['writing-attachment']
          : [scope === 'lesson-media' ? 'lesson-audio' : scope];
      try {
        const ikResult = await uploadBufferToImageKit(env, {
          bytes,
          fileName: uniqueName,
          mimeType,
          folder,
          isPrivateFile,
          tags,
        });
        return {
          storageProvider: 'imagekit',
          url: isPrivateFile ? `ik://${ikResult.filePath.replace(/^\/+/, '')}` : ikResult.url,
          storedName: safeBasename(ikResult.filePath),
          fileId: ikResult.fileId,
          filePath: ikResult.filePath,
        };
      } catch (ikErr) {
        const label =
          scope === 'payment-qr'
            ? 'ImageKit payment QR upload failed'
            : scope === 'writing-attachment'
              ? 'ImageKit writing attachment upload failed'
              : scope === 'lesson-media'
                ? 'ImageKit lesson audio upload failed'
                : 'ImageKit upload failed';
        throw new HttpError(
          502,
          `${label}: ${sanitizeImageKitError(env, ikErr)}`,
          'IMAGEKIT_UPLOAD_FAILED'
        );
      }
    }
  }

  // Optional Cloudflare R2 backend (binding or R2_ENABLED=true external S3 credentials)
  if (!isR2Configured(env)) {
    throw new StorageDisabledError(
      scope === 'writing-attachment'
        ? 'Writing file attachment storage is currently disabled. Please configure ImageKit on the server. You can still submit your written response without an attachment.'
        : scope === 'lesson-media'
          ? 'Lesson media upload storage is currently disabled (configure ImageKit for audio or optional Cloudflare R2 for private files, or use YouTube/external HTTPS links).'
          : 'File upload storage is currently disabled (configure optional ImageKit or Cloudflare R2 to enable uploads, or use an existing external HTTPS URL).'
    );
  }

  const r2Folder =
    scope === 'avatar'
      ? 'avatars'
      : scope === 'lesson-media'
        ? 'lessons'
        : scope === 'writing-attachment'
          ? 'writing-attachments'
          : 'public';
  const objectKey = `${r2Folder}/${uniqueName}`;
  await putMediaObject(env, objectKey, bytes, mimeType);
  return {
    storageProvider: 'cloudflare-r2',
    objectKey,
    storedName: uniqueName,
  };
}

export type R2ReadResult =
  | { kind: 'disabled' }
  | { kind: 'response'; response: Response }
  | { kind: 'redirect'; url: string }
  | { kind: 'not_found' };

/**
 * Reads an R2-backed media object while cleanly distinguishing disabled R2
 * storage (`503 STORAGE_DISABLED`) from a missing file (`404`).
 */
export async function readOptionalR2Media(
  env: WorkerEnv,
  objectKey: string,
  cacheControl: string,
  presignSeconds?: number
): Promise<R2ReadResult> {
  if (!isR2Configured(env)) {
    return { kind: 'disabled' };
  }

  if (env.MEDIA_BUCKET) {
    const resp = await getMediaObjectResponse(env, objectKey, cacheControl);
    if (resp) return { kind: 'response', response: resp };
  }

  if (typeof presignSeconds === 'number' && presignSeconds > 0) {
    const signedUrl = await getR2SignedDownloadUrl(env, objectKey, presignSeconds);
    if (signedUrl) return { kind: 'redirect', url: signedUrl };
  }

  return { kind: 'not_found' };
}

export function storageDisabledJsonResponse() {
  return {
    error:
      'Optional object storage (Cloudflare R2) is not enabled in this deployment. Existing r2:// and /uploads/* references are preserved and will resume once R2 is enabled.',
    code: 'STORAGE_DISABLED',
    storageRequired: false,
  };
}
