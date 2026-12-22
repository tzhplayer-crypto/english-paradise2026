import { getDownloadURL, ref, uploadBytesResumable } from 'firebase/storage';
import { auth, FIREBASE_STORAGE_BUCKET, storage } from '../firebase';
import { resolveApiUrl, resolveMediaUrl } from './apiClient';

export type UploadFolder = 'membership' | 'payment-proofs' | 'media';
export type UploadScope =
  | 'public'
  | 'avatar'
  | 'payment-qr'
  | 'payment-proof'
  | 'lesson-media'
  | 'writing-attachment';

export interface ImageUploadResult {
  url: string;
  mimeType: string;
  sizeBytes: number;
  storageProvider:
    | 'firebase-storage'
    | 'server-uploads'
    | 'cloudflare-r2'
    | 'server-private'
    | 'imagekit';
  firebaseStorageError?: string;
}

const ALLOWED_IMAGE_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/gif',
]);

const ALLOWED_PAYMENT_SCREENSHOT_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
]);

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const MAX_PAYMENT_SCREENSHOT_BYTES = 5 * 1024 * 1024;
const MAX_MEDIA_BYTES = 25 * 1024 * 1024;

export function sanitizeDisplayUrl(url?: string): string {
  if (!url) return '';
  const trimmed = url.trim();
  if (!trimmed) return '';
  if (
    trimmed.startsWith('/uploads/') ||
    trimmed.startsWith('/api/private/') ||
    trimmed.startsWith('/api/media/')
  ) {
    return resolveMediaUrl(trimmed);
  }
  if (
    trimmed.startsWith('https://') ||
    trimmed.startsWith('http://') ||
    trimmed.startsWith('r2://') ||
    trimmed.startsWith('/src/') ||
    trimmed.startsWith('/assets/')
  ) {
    return trimmed;
  }
  return '';
}

export function validateImageFile(file: File): void {
  if (!file || file.size === 0) {
    throw new Error('Please choose a non-empty image file.');
  }
  const type = file.type.toLowerCase();
  const extOk = /\.(jpe?g|png|webp|gif)$/i.test(file.name);
  if ((!type || !ALLOWED_IMAGE_TYPES.has(type)) && !extOk) {
    throw new Error('Unsupported image format. Allowed formats: JPG, PNG, WebP, GIF.');
  }
  if (file.size > MAX_IMAGE_BYTES) {
    throw new Error('Image exceeds the 10 MB upload limit.');
  }
}

export function validatePaymentScreenshotFile(file: File): void {
  if (!file || file.size === 0) {
    throw new Error('Please choose a valid payment screenshot image.');
  }
  const type = file.type.toLowerCase();
  const hasExt = file.name.includes('.');
  const extOk = /\.(jpe?g|png|webp)$/i.test(file.name);
  if ((type && !ALLOWED_PAYMENT_SCREENSHOT_TYPES.has(type)) || (!type && !extOk) || (hasExt && !extOk)) {
    throw new Error('Unsupported screenshot format. Allowed formats: JPG, JPEG, PNG, or WebP.');
  }
  if (file.size > MAX_PAYMENT_SCREENSHOT_BYTES) {
    throw new Error('Payment screenshot exceeds the 5 MB size limit.');
  }
}

async function getBearerHeaders(): Promise<Record<string, string>> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Please sign in before uploading files.');
  }
  const token = await user.getIdToken();
  return { Authorization: `Bearer ${token}` };
}

async function tryFirebaseStorageUpload(
  file: File,
  folder: UploadFolder,
  onProgress?: (pct: number) => void
): Promise<string> {
  if (!FIREBASE_STORAGE_BUCKET) {
    throw new Error('Firebase Storage bucket is not configured in firebase-applet-config.json.');
  }
  const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80);
  const storageRef = ref(storage, `${folder}/${Date.now()}_${safeName}`);

  return new Promise<string>((resolve, reject) => {
    const task = uploadBytesResumable(storageRef, file, {
      contentType: file.type || 'image/jpeg',
    });

    const timer = window.setTimeout(() => {
      try {
        task.cancel();
      } catch {
        // Ignore cancel failure
      }
      reject(
        new Error(
          `Firebase Storage (${FIREBASE_STORAGE_BUCKET}) did not respond within 7 seconds. Ensure Firebase Storage is enabled in Firebase Console and storage.rules are published.`
        )
      );
    }, 7000);

    task.on(
      'state_changed',
      (snap) => {
        if (onProgress && snap.totalBytes > 0) {
          onProgress(Math.round((snap.bytesTransferred / snap.totalBytes) * 100));
        }
      },
      (error) => {
        window.clearTimeout(timer);
        const code = (error as { code?: string })?.code || 'storage/unavailable';
        reject(
          new Error(
            `Firebase Storage (${FIREBASE_STORAGE_BUCKET}) is unavailable [${code}]: ${error.message}`
          )
        );
      },
      async () => {
        window.clearTimeout(timer);
        try {
          const url = await getDownloadURL(task.snapshot.ref);
          resolve(url);
        } catch (err) {
          reject(err);
        }
      }
    );
  });
}

export async function uploadScopedFile(
  file: File,
  scope: UploadScope
): Promise<{
  url: string;
  mimeType: string;
  sizeBytes: number;
  category: 'image' | 'audio' | 'video' | 'document';
  storageProvider: 'server-uploads' | 'cloudflare-r2' | 'server-private' | 'imagekit';
}> {
  if (!file || file.size === 0) {
    throw new Error('Please choose a non-empty file.');
  }
  if (file.size > MAX_MEDIA_BYTES) {
    throw new Error('File exceeds the 25 MB upload limit.');
  }

  const headers = await getBearerHeaders();
  const fd = new FormData();
  fd.append('scope', scope);
  fd.append('file', file);

  const res = await fetch(resolveApiUrl('/api/upload'), {
    method: 'POST',
    headers,
    body: fd,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.url) {
    throw new Error(data?.error || 'Server upload endpoint (/api/upload) returned an error.');
  }
  return {
    url: data.url,
    mimeType: data.mimeType || file.type || 'application/octet-stream',
    sizeBytes: Number(data.sizeBytes || file.size),
    category: data.category || 'document',
    storageProvider:
      data.storageProvider === 'imagekit'
        ? 'imagekit'
        : data.storageProvider === 'cloudflare-r2'
          ? 'cloudflare-r2'
          : data.storageProvider === 'server-private'
            ? 'server-private'
            : 'server-uploads',
  };
}

export async function uploadPaymentQrAsset(file: File): Promise<ImageUploadResult> {
  validateImageFile(file);
  const serverRes = await uploadScopedFile(file, 'payment-qr');
  return {
    url: serverRes.url,
    mimeType: serverRes.mimeType,
    sizeBytes: serverRes.sizeBytes,
    storageProvider: serverRes.storageProvider,
  };
}

export async function uploadImageAsset(
  file: File,
  folder: UploadFolder,
  onProgress?: (pct: number) => void
): Promise<ImageUploadResult> {
  validateImageFile(file);

  // Payment screenshots are processed strictly in memory during payment submission and never stored on disk, Firebase Storage, or R2
  if (folder === 'payment-proofs') {
    throw new Error(
      'Payment screenshots are processed in memory and emailed directly to the Admin Gmail upon payment submission.'
    );
  }

  try {
    const firebaseUrl = await tryFirebaseStorageUpload(file, folder, onProgress);
    return {
      url: firebaseUrl,
      mimeType: file.type || 'image/jpeg',
      sizeBytes: file.size,
      storageProvider: 'firebase-storage',
    };
  } catch (firebaseErr) {
    const fbMsg =
      firebaseErr instanceof Error
        ? firebaseErr.message
        : 'Firebase Storage is not initialized for this project.';

    try {
      const serverRes = await uploadScopedFile(file, 'public');
      if (onProgress) onProgress(100);
      return {
        url: serverRes.url,
        mimeType: serverRes.mimeType,
        sizeBytes: serverRes.sizeBytes,
        storageProvider: serverRes.storageProvider,
        firebaseStorageError: `${fbMsg} Uploaded via authenticated server storage instead. To enable Google Cloud Storage uploads across deployments, open Firebase Console -> Build -> Storage -> Get Started and deploy storage.rules.`,
      };
    } catch (serverErr) {
      const serverMsg = serverErr instanceof Error ? serverErr.message : 'Server upload failed.';
      throw new Error(`${fbMsg} Express fallback (/api/upload) also failed: ${serverMsg}`);
    }
  }
}
