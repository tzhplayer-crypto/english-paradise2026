export const MAX_PAYMENT_SCREENSHOT_BYTES = 5 * 1024 * 1024; // 5 MB

export const ALLOWED_PAYMENT_IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp']);
export const ALLOWED_PAYMENT_IMAGE_MIMES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
]);

export const ALLOWED_UPLOAD_EXTENSIONS = new Set([
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
  '.gif',
  '.mp3',
  '.wav',
  '.ogg',
  '.m4a',
  '.mp4',
  '.webm',
  '.pdf',
  '.txt',
  '.doc',
  '.docx',
]);

export const ALLOWED_IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif']);
export const ALLOWED_LESSON_AUDIO_EXTENSIONS = new Set(['.mp3', '.wav', '.ogg', '.m4a']);

const ALLOWED_MIME_PREFIXES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'audio/',
  'video/mp4',
  'video/webm',
  'application/pdf',
  'text/plain',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
];

const SIMPLE_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isValidEmailAddress(email: string): boolean {
  const clean = email.trim();
  return clean.length >= 3 && clean.length <= 200 && SIMPLE_EMAIL_RE.test(clean);
}

export function isAllowedMime(mime: string): boolean {
  const lower = (mime || '').toLowerCase();
  return ALLOWED_MIME_PREFIXES.some((prefix) =>
    prefix.endsWith('/') ? lower.startsWith(prefix) : lower === prefix
  );
}

export function safeBasename(rawName: string): string {
  const normalized = String(rawName || '').replace(/\\/g, '/');
  const last = normalized.split('/').pop() || '';
  if (!last || last === '.' || last === '..') return '';
  return last;
}

export function getLowerExt(filename: string): string {
  const base = safeBasename(filename);
  const idx = base.lastIndexOf('.');
  if (idx <= 0) return '';
  return base.slice(idx).toLowerCase();
}

export function sanitizeStorageKeySegment(raw: string): string | null {
  const base = safeBasename(raw);
  if (!base || base.includes('..') || /[\0\r\n/\\]/.test(base)) return null;
  if (!/^[a-zA-Z0-9._-]+$/.test(base)) return null;
  return base;
}

export function inferUploadCategory(mime: string): 'image' | 'audio' | 'video' | 'document' {
  const lower = (mime || '').toLowerCase();
  if (lower.startsWith('image/')) return 'image';
  if (lower.startsWith('audio/')) return 'audio';
  if (lower.startsWith('video/')) return 'video';
  return 'document';
}

export function validatePaymentScreenshotBytes(
  bytes: Uint8Array,
  originalName: string,
  mimeType: string
): { valid: true; ext: string; normalizedMime: string } | { valid: false; error: string } {
  if (!bytes || bytes.byteLength === 0) {
    return { valid: false, error: 'Payment screenshot file is empty.' };
  }
  if (bytes.byteLength > MAX_PAYMENT_SCREENSHOT_BYTES) {
    return {
      valid: false,
      error: 'Payment screenshot exceeds the 5 MB maximum file size limit.',
    };
  }

  const ext = getLowerExt(originalName || '');
  const mime = (mimeType || '').toLowerCase();
  if (!ALLOWED_PAYMENT_IMAGE_EXTENSIONS.has(ext) && !ALLOWED_PAYMENT_IMAGE_MIMES.has(mime)) {
    return {
      valid: false,
      error: 'Unsupported image format. Allowed formats: JPG, JPEG, PNG, and WebP.',
    };
  }

  const isJpeg =
    bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  const isPng =
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a;
  const isWebp =
    bytes.length >= 12 &&
    bytes[0] === 0x52 && // R
    bytes[1] === 0x49 && // I
    bytes[2] === 0x46 && // F
    bytes[3] === 0x46 && // F
    bytes[8] === 0x57 && // W
    bytes[9] === 0x45 && // E
    bytes[10] === 0x42 && // B
    bytes[11] === 0x50; // P

  if (isJpeg) {
    return { valid: true, ext: ext === '.jpeg' ? '.jpeg' : '.jpg', normalizedMime: 'image/jpeg' };
  }
  if (isPng) {
    return { valid: true, ext: '.png', normalizedMime: 'image/png' };
  }
  if (isWebp) {
    return { valid: true, ext: '.webp', normalizedMime: 'image/webp' };
  }

  return {
    valid: false,
    error: 'The uploaded file is not a valid JPG, PNG, or WebP image.',
  };
}

export const MAX_PDF_BYTES = 20 * 1024 * 1024; // 20 MB

export function validatePdfBytes(
  bytes: Uint8Array,
  originalName: string,
  mimeType: string
): { valid: true; normalizedMime: 'application/pdf' } | { valid: false; error: string } {
  if (!bytes || bytes.byteLength === 0) {
    return { valid: false, error: 'The selected PDF file is empty.' };
  }
  if (bytes.byteLength > MAX_PDF_BYTES) {
    return { valid: false, error: 'PDF file exceeds the 20 MB maximum upload size limit.' };
  }

  const ext = getLowerExt(originalName || '');
  const mime = (mimeType || '').toLowerCase();
  if (ext !== '.pdf') {
    return { valid: false, error: 'Only PDF files (.pdf) are allowed.' };
  }
  if (mime && mime !== 'application/pdf' && mime !== 'application/x-pdf' && mime !== 'application/octet-stream') {
    return { valid: false, error: 'Invalid PDF MIME type. Please select a valid PDF document.' };
  }

  // Standard PDF header signature: %PDF-
  const isPdfHeader =
    bytes.length >= 5 &&
    bytes[0] === 0x25 && // %
    bytes[1] === 0x50 && // P
    bytes[2] === 0x44 && // D
    bytes[3] === 0x46 && // F
    bytes[4] === 0x2d;   // -
  if (!isPdfHeader) {
    return { valid: false, error: 'The uploaded file is not a valid PDF document.' };
  }

  return { valid: true, normalizedMime: 'application/pdf' };
}

export const MAX_WRITING_ATTACHMENT_BYTES = 20 * 1024 * 1024; // 20 MB

export const ALLOWED_WRITING_ATTACHMENT_EXTENSIONS = new Set([
  '.pdf',
  '.doc',
  '.docx',
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
  '.gif',
  '.txt',
]);

const EXT_TO_CANONICAL_MIME: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.txt': 'text/plain',
};

const ALLOWED_WRITING_MIMES = new Set([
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

export function validateWritingAttachmentBytes(
  bytes: Uint8Array,
  originalName: string,
  mimeType: string
): { valid: true; ext: string; normalizedMime: string } | { valid: false; error: string } {
  if (!bytes || bytes.byteLength === 0) {
    return { valid: false, error: 'The selected attachment file is empty.' };
  }
  if (bytes.byteLength > MAX_WRITING_ATTACHMENT_BYTES) {
    return {
      valid: false,
      error: 'Attachment exceeds the 20 MB maximum file size limit.',
    };
  }

  const ext = getLowerExt(originalName || '');
  if (!ALLOWED_WRITING_ATTACHMENT_EXTENSIONS.has(ext)) {
    return {
      valid: false,
      error: 'Unsupported attachment format. Allowed: PDF, DOC, DOCX, TXT, JPG, PNG, WebP, or GIF.',
    };
  }

  const rawMime = (mimeType || '').split(';')[0].trim().toLowerCase();
  if (rawMime && !ALLOWED_WRITING_MIMES.has(rawMime)) {
    return {
      valid: false,
      error: 'Invalid attachment file type. Allowed: PDF, DOC, DOCX, TXT, JPG, PNG, WebP, or GIF.',
    };
  }

  if (ext === '.pdf') {
    const pdfCheck = validatePdfBytes(bytes, originalName, rawMime);
    if (!pdfCheck.valid) return pdfCheck;
    return { valid: true, ext, normalizedMime: 'application/pdf' };
  }

  if (ext === '.docx') {
    // OOXML (.docx) is a ZIP archive starting with PK\x03\x04
    const isZip =
      bytes.length >= 4 &&
      bytes[0] === 0x50 &&
      bytes[1] === 0x4b &&
      bytes[2] === 0x03 &&
      bytes[3] === 0x04;
    if (!isZip) {
      return { valid: false, error: 'The uploaded file is not a valid DOCX document.' };
    }
    return { valid: true, ext, normalizedMime: EXT_TO_CANONICAL_MIME[ext] };
  }

  if (ext === '.doc') {
    // Legacy Word (.doc) is an OLE Compound Document starting with D0 CF 11 E0
    const isOle =
      bytes.length >= 4 &&
      bytes[0] === 0xd0 &&
      bytes[1] === 0xcf &&
      bytes[2] === 0x11 &&
      bytes[3] === 0xe0;
    if (!isOle) {
      return { valid: false, error: 'The uploaded file is not a valid DOC document.' };
    }
    return { valid: true, ext, normalizedMime: EXT_TO_CANONICAL_MIME[ext] };
  }

  if (ext === '.jpg' || ext === '.jpeg') {
    const isJpeg = bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    if (!isJpeg) return { valid: false, error: 'The uploaded file is not a valid JPG image.' };
    return { valid: true, ext, normalizedMime: 'image/jpeg' };
  }

  if (ext === '.png') {
    const isPng =
      bytes.length >= 8 &&
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47 &&
      bytes[4] === 0x0d &&
      bytes[5] === 0x0a &&
      bytes[6] === 0x1a &&
      bytes[7] === 0x0a;
    if (!isPng) return { valid: false, error: 'The uploaded file is not a valid PNG image.' };
    return { valid: true, ext, normalizedMime: 'image/png' };
  }

  if (ext === '.webp') {
    const isWebp =
      bytes.length >= 12 &&
      bytes[0] === 0x52 &&
      bytes[1] === 0x49 &&
      bytes[2] === 0x46 &&
      bytes[3] === 0x46 &&
      bytes[8] === 0x57 &&
      bytes[9] === 0x45 &&
      bytes[10] === 0x42 &&
      bytes[11] === 0x50;
    if (!isWebp) return { valid: false, error: 'The uploaded file is not a valid WebP image.' };
    return { valid: true, ext, normalizedMime: 'image/webp' };
  }

  if (ext === '.gif') {
    const isGif =
      bytes.length >= 6 &&
      bytes[0] === 0x47 &&
      bytes[1] === 0x49 &&
      bytes[2] === 0x46 &&
      bytes[3] === 0x38 &&
      (bytes[4] === 0x37 || bytes[4] === 0x39) &&
      bytes[5] === 0x61;
    if (!isGif) return { valid: false, error: 'The uploaded file is not a valid GIF image.' };
    return { valid: true, ext, normalizedMime: 'image/gif' };
  }

  // .txt — reject binary payloads containing NUL bytes
  const scanLen = Math.min(bytes.length, 4096);
  for (let i = 0; i < scanLen; i += 1) {
    if (bytes[i] === 0x00) {
      return { valid: false, error: 'The uploaded text file contains invalid binary data.' };
    }
  }
  return { valid: true, ext: '.txt', normalizedMime: 'text/plain' };
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

export function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function base64UrlToBytes(input: string): Uint8Array {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  const binary = atob(padded + '='.repeat(padLen));
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export async function sha256HexBytes(bytes: Uint8Array): Promise<string> {
  const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const digest = await crypto.subtle.digest('SHA-256', buf);
  return bytesToHex(new Uint8Array(digest));
}

export async function sha256HexString(text: string): Promise<string> {
  return sha256HexBytes(new TextEncoder().encode(text));
}

export async function hmacSha256Bytes(keyRaw: Uint8Array | string, message: string): Promise<Uint8Array> {
  const keyBytes =
    typeof keyRaw === 'string' ? new TextEncoder().encode(keyRaw) : keyRaw;
  const keyBuf = keyBytes.buffer.slice(
    keyBytes.byteOffset,
    keyBytes.byteOffset + keyBytes.byteLength
  ) as ArrayBuffer;
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    keyBuf,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', cryptoKey, new TextEncoder().encode(message));
  return new Uint8Array(sig);
}

export async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  return bytesToHex(await hmacSha256Bytes(secret, message));
}

export async function hmacSha1Hex(secret: string, message: string): Promise<string> {
  const keyBytes = new TextEncoder().encode(secret);
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    keyBytes,
    { name: 'HMAC', hash: 'SHA-1' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', cryptoKey, new TextEncoder().encode(message));
  return bytesToHex(new Uint8Array(sig));
}

export function randomHex(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

export function constantTimeStringEquals(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
