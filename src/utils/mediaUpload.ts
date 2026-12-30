import { getDownloadURL, ref, uploadBytesResumable } from 'firebase/storage';
import { auth, FIREBASE_STORAGE_BUCKET, storage } from '../firebase';
import { apiFetch, resolveApiUrl, resolveMediaUrl } from './apiClient';
import {
  ALLOWED_PAYMENT_QR_MIMES,
  MAX_PAYMENT_QR_BYTES,
  type PaymentMethodId,
} from './paymentMethods';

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
export const MAX_PDF_UPLOAD_BYTES = 20 * 1024 * 1024;
export const MAX_WRITING_ATTACHMENT_BYTES = 20 * 1024 * 1024;
const MAX_MEDIA_BYTES = 25 * 1024 * 1024;

const ALLOWED_PDF_MIMES = new Set(['application/pdf', 'application/x-pdf', 'application/octet-stream']);
export const ALLOWED_WRITING_ATTACHMENT_EXT_RE = /\.(pdf|doc|docx|jpg|jpeg|png|webp|gif|txt)$/i;
const ALLOWED_WRITING_ATTACHMENT_MIMES = new Set([
  'application/pdf',
  'application/x-pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/gif',
  'text/plain',
  'application/octet-stream',
]);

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

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function suggestPdfDisplayLabel(fileName: string): string {
  const withoutExt = String(fileName || '')
    .trim()
    .replace(/\.pdf$/i, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return withoutExt || 'Download PDF';
}

export function validatePdfFile(file: File): void {
  if (!file || file.size === 0) {
    throw new Error('Please choose a non-empty PDF file.');
  }
  const type = (file.type || '').toLowerCase();
  const extOk = /\.pdf$/i.test(file.name || '');
  if (!extOk) {
    throw new Error('Only PDF files (.pdf) are allowed.');
  }
  if (type && !ALLOWED_PDF_MIMES.has(type)) {
    throw new Error('Invalid PDF file type. Please choose a valid .pdf document.');
  }
  if (file.size > MAX_PDF_UPLOAD_BYTES) {
    throw new Error(
      `PDF exceeds the 20 MB upload limit (selected file is ${formatFileSize(file.size)}).`
    );
  }
}

export async function validatePdfMagicBytes(file: File): Promise<void> {
  const slice = file.slice(0, 5);
  const buffer = await slice.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const isPdfHeader =
    bytes.length >= 5 &&
    bytes[0] === 0x25 && // %
    bytes[1] === 0x50 && // P
    bytes[2] === 0x44 && // D
    bytes[3] === 0x46 && // F
    bytes[4] === 0x2d;   // -
  if (!isPdfHeader) {
    throw new Error('The selected file is not a valid PDF document.');
  }
}

function isSafeUploadedPdfUrl(rawUrl: string): boolean {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('/uploads/')) return true;
  if (trimmed.startsWith('https://') || trimmed.startsWith('http://')) {
    try {
      const parsed = new URL(trimmed);
      return (parsed.protocol === 'https:' || parsed.protocol === 'http:') && Boolean(parsed.hostname);
    } catch {
      return false;
    }
  }
  return false;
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

  const res = await apiFetch(resolveApiUrl('/api/upload'), {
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

export interface PaymentQrUploadResult {
  url: string;
  fileId: string;
  filePath?: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  storageProvider: 'imagekit';
}

export function validatePaymentQrFile(file: File): void {
  if (!file || file.size === 0) {
    throw new Error('Please choose a non-empty QR image file.');
  }
  const type = (file.type || '').toLowerCase();
  const hasExt = file.name.includes('.');
  const extOk = /\.(jpe?g|png|webp)$/i.test(file.name);
  if ((type && !ALLOWED_PAYMENT_QR_MIMES.has(type)) || (!type && !extOk) || (hasExt && !extOk)) {
    throw new Error('QR code image must be a JPG, JPEG, PNG, or WebP file.');
  }
  if (file.size > MAX_PAYMENT_QR_BYTES) {
    throw new Error('QR code image must be 5 MB or smaller.');
  }
}

export async function uploadPaymentMethodQrAsset(
  methodId: PaymentMethodId,
  file: File
): Promise<PaymentQrUploadResult> {
  validatePaymentQrFile(file);
  const headers = await getBearerHeaders();
  const fd = new FormData();
  fd.append('file', file);

  const res = await apiFetch(
    resolveApiUrl(`/api/admin/payment-methods/${encodeURIComponent(methodId)}/qr`),
    {
      method: 'POST',
      headers,
      body: fd,
    }
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.url) {
    throw new Error(data?.error || 'Unable to upload QR code image.');
  }
  return {
    url: String(data.url),
    fileId: typeof data.fileId === 'string' ? data.fileId : '',
    filePath: typeof data.filePath === 'string' ? data.filePath : undefined,
    filename: typeof data.filename === 'string' && data.filename ? data.filename : file.name,
    mimeType: typeof data.mimeType === 'string' && data.mimeType ? data.mimeType : file.type,
    sizeBytes: Number(data.sizeBytes || file.size),
    storageProvider: 'imagekit',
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

export interface PdfUploadResult {
  url: string;
  filename: string;
  mimeType: 'application/pdf';
  sizeBytes: number;
  storageProvider: 'imagekit' | 'cloudflare-r2' | 'server-public' | 'server-uploads';
}

export async function uploadPublicPdfAsset(
  file: File,
  onProgress?: (pct: number) => void
): Promise<PdfUploadResult> {
  validatePdfFile(file);
  await validatePdfMagicBytes(file);

  const headers = await getBearerHeaders();
  const fd = new FormData();
  fd.append('scope', 'public');
  fd.append('file', file);

  const targetUrl = resolveApiUrl('/api/upload');

  return new Promise<PdfUploadResult>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', targetUrl, true);
    xhr.timeout = 120_000;

    for (const [key, val] of Object.entries(headers)) {
      xhr.setRequestHeader(key, val);
    }

    if (onProgress) {
      onProgress(1);
      xhr.upload.onprogress = (evt) => {
        if (evt.lengthComputable && evt.total > 0) {
          const pct = Math.max(1, Math.min(99, Math.round((evt.loaded / evt.total) * 100)));
          onProgress(pct);
        }
      };
    }

    xhr.onerror = () => {
      reject(new Error('Network error while uploading PDF. Please check your connection and try again.'));
    };

    xhr.ontimeout = () => {
      reject(new Error('PDF upload timed out. Please try again with a stable connection.'));
    };

    xhr.onload = () => {
      let data: Record<string, unknown> = {};
      try {
        data = JSON.parse(xhr.responseText || '{}');
      } catch {
        data = {};
      }

      if (xhr.status < 200 || xhr.status >= 300) {
        const message =
          typeof data.error === 'string' && data.error.trim()
            ? data.error.trim()
            : `PDF upload failed (HTTP ${xhr.status}).`;
        reject(new Error(message));
        return;
      }

      const uploadedUrl = typeof data.url === 'string' ? data.url.trim() : '';
      if (!isSafeUploadedPdfUrl(uploadedUrl)) {
        reject(new Error('Upload succeeded but returned an invalid or unsafe file URL.'));
        return;
      }

      if (onProgress) onProgress(100);
      const rawProvider = data.storageProvider;
      const storageProvider: PdfUploadResult['storageProvider'] =
        rawProvider === 'imagekit'
          ? 'imagekit'
          : rawProvider === 'cloudflare-r2'
            ? 'cloudflare-r2'
            : rawProvider === 'server-public'
              ? 'server-public'
              : 'server-uploads';

      resolve({
        url: uploadedUrl,
        filename: typeof data.filename === 'string' && data.filename ? data.filename : file.name,
        mimeType: 'application/pdf',
        sizeBytes: Number(data.sizeBytes || file.size),
        storageProvider,
      });
    };

    xhr.send(fd);
  });
}

export interface WritingAttachmentUploadResult {
  url: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  storageProvider: 'imagekit' | 'cloudflare-r2' | 'server-private';
}

export function validateWritingAttachmentFile(file: File): void {
  if (!file || file.size === 0) {
    throw new Error('Please choose a non-empty file to attach.');
  }
  const extOk = ALLOWED_WRITING_ATTACHMENT_EXT_RE.test(file.name || '');
  if (!extOk) {
    throw new Error(
      'Unsupported file format. Allowed: PDF, DOC, DOCX, TXT, JPG, JPEG, PNG, WebP, or GIF.'
    );
  }
  const mime = (file.type || '').split(';')[0].trim().toLowerCase();
  if (mime && !ALLOWED_WRITING_ATTACHMENT_MIMES.has(mime)) {
    throw new Error(
      'Invalid attachment file type. Allowed: PDF, DOC, DOCX, TXT, JPG, JPEG, PNG, WebP, or GIF.'
    );
  }
  if (file.size > MAX_WRITING_ATTACHMENT_BYTES) {
    throw new Error(
      `Attachment exceeds the 20 MB upload limit (selected file is ${formatFileSize(file.size)}).`
    );
  }
}

function isSafeWritingAttachmentUrl(rawUrl: string): boolean {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('/api/private/writing-attachments/')) return true;
  if (trimmed.startsWith('https://')) {
    try {
      const parsed = new URL(trimmed);
      return parsed.protocol === 'https:' && Boolean(parsed.hostname);
    } catch {
      return false;
    }
  }
  return false;
}

export async function uploadWritingAttachmentAsset(
  file: File,
  onProgress?: (pct: number) => void
): Promise<WritingAttachmentUploadResult> {
  validateWritingAttachmentFile(file);
  if (/\.pdf$/i.test(file.name || '')) {
    await validatePdfMagicBytes(file);
  }

  const headers = await getBearerHeaders();
  const fd = new FormData();
  fd.append('scope', 'writing-attachment');
  fd.append('file', file);

  const targetUrl = resolveApiUrl('/api/upload');

  return new Promise<WritingAttachmentUploadResult>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', targetUrl, true);
    xhr.timeout = 120_000;

    for (const [key, val] of Object.entries(headers)) {
      xhr.setRequestHeader(key, val);
    }

    if (onProgress) {
      onProgress(1);
      xhr.upload.onprogress = (evt) => {
        if (evt.lengthComputable && evt.total > 0) {
          const pct = Math.max(1, Math.min(99, Math.round((evt.loaded / evt.total) * 100)));
          onProgress(pct);
        }
      };
    }

    xhr.onerror = () => {
      reject(
        new Error('Network error while uploading attachment. Please check your connection and try again.')
      );
    };

    xhr.ontimeout = () => {
      reject(new Error('Attachment upload timed out. Please try again with a stable connection.'));
    };

    xhr.onload = () => {
      let data: Record<string, unknown> = {};
      try {
        data = JSON.parse(xhr.responseText || '{}');
      } catch {
        data = {};
      }

      if (xhr.status < 200 || xhr.status >= 300) {
        const message =
          typeof data.error === 'string' && data.error.trim()
            ? data.error.trim()
            : `Attachment upload failed (HTTP ${xhr.status}).`;
        reject(new Error(message));
        return;
      }

      const uploadedUrl = typeof data.url === 'string' ? data.url.trim() : '';
      if (!isSafeWritingAttachmentUrl(uploadedUrl)) {
        reject(new Error('Upload succeeded but returned an invalid or unsafe attachment URL.'));
        return;
      }

      if (onProgress) onProgress(100);
      const rawProvider = data.storageProvider;
      const storageProvider: WritingAttachmentUploadResult['storageProvider'] =
        rawProvider === 'imagekit'
          ? 'imagekit'
          : rawProvider === 'cloudflare-r2'
            ? 'cloudflare-r2'
            : 'server-private';

      resolve({
        url: uploadedUrl,
        filename: typeof data.filename === 'string' && data.filename ? data.filename : file.name,
        mimeType:
          typeof data.mimeType === 'string' && data.mimeType
            ? data.mimeType
            : file.type || 'application/octet-stream',
        sizeBytes: Number(data.sizeBytes || file.size),
        storageProvider,
      });
    };

    xhr.send(fd);
  });
}

