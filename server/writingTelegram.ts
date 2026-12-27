import { sanitizeTelegramError } from './telegram.ts';
import {
  ALLOWED_WRITING_ATTACHMENT_EXTENSIONS,
  MAX_WRITING_ATTACHMENT_BYTES,
  getLowerExt,
  sanitizeStorageKeySegment,
} from '../worker/paymentValidation.ts';

export const TELEGRAM_MAX_MESSAGE_LENGTH = 4096;
export const TELEGRAM_SAFE_CHUNK_LENGTH = 3900;
export const TELEGRAM_MAX_CAPTION_LENGTH = 1024;
export const TELEGRAM_MAX_PHOTO_BYTES = 10 * 1024 * 1024; // 10 MB Telegram sendPhoto cap
export const TELEGRAM_MAX_DOCUMENT_BYTES = 50 * 1024 * 1024; // 50 MB Telegram sendDocument cap
export const WRITING_IMAGEKIT_PREFIX = '/eclub4u/writing-attachments/';
const TELEGRAM_WRITING_TIMEOUT_MS = 25_000;

export type WritingTelegramOverallStatus = 'pending' | 'sending' | 'sent' | 'partial' | 'failed';
export type WritingTelegramTextStatus = 'pending' | 'sent' | 'failed';
export type WritingTelegramAttachmentStatus = 'none' | 'pending' | 'sent' | 'failed' | 'skipped';

export interface WritingTelegramLogRecord {
  id: string;
  submissionId: string;
  studentId: string;
  studentName: string;
  lessonTitle: string;
  status: WritingTelegramOverallStatus;
  textStatus: WritingTelegramTextStatus;
  attachmentStatus: WritingTelegramAttachmentStatus;
  attachmentFilename?: string;
  messageIds: string[];
  attachmentMessageId?: string;
  attemptCount: number;
  lastError?: string;
  attachmentError?: string;
  sentAt?: string;
  updatedAt: string;
  createdAt?: string;
}

export interface WritingSubmissionForTelegram {
  id: string;
  lessonId?: string;
  lessonTitle: string;
  promptTitle?: string;
  writingType?: string;
  studentId: string;
  studentName: string;
  studentEmail: string;
  content: string;
  wordCount?: number;
  attachmentUrl?: string;
  attachmentFilename?: string;
  attachmentMimeType?: string;
  attachmentSizeBytes?: number;
  status: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface ResolvedWritingTelegramConfig {
  configured: boolean;
  botTokenConfigured: boolean;
  writingGroupIdConfigured: boolean;
  botToken: string;
  chatId: string;
  configError?: string;
}

export interface WritingTelegramStatusResponse {
  configured: boolean;
  botTokenConfigured: boolean;
  writingGroupIdConfigured: boolean;
  groupEnvName: 'TELEGRAM_WRITING_GROUP_ID';
  usesSeparateGroup: true;
  configError?: string;
}

/**
 * Resolves Writing Assignments Telegram configuration strictly using:
 *   - TELEGRAM_BOT_TOKEN (reused shared bot token)
 *   - TELEGRAM_WRITING_GROUP_ID (dedicated group ID ONLY — never falls back to payment group ID!)
 */
export function resolveWritingTelegramConfig(
  botTokenRaw?: string,
  writingGroupIdRaw?: string
): ResolvedWritingTelegramConfig {
  const botToken = (botTokenRaw || '').trim();
  const rawGroupId = (writingGroupIdRaw || '').trim();

  if (!rawGroupId) {
    return {
      configured: false,
      botTokenConfigured: Boolean(botToken),
      writingGroupIdConfigured: false,
      botToken,
      chatId: '',
      configError: botToken
        ? 'Missing TELEGRAM_WRITING_GROUP_ID secret on the server.'
        : 'Missing TELEGRAM_BOT_TOKEN and TELEGRAM_WRITING_GROUP_ID secrets on the server.',
    };
  }

  // Telegram supergroup/channel IDs start with "-100"; safely prepend "-" if omitted.
  const normalized = /^100\d{9,}$/.test(rawGroupId) ? `-${rawGroupId}` : rawGroupId;
  if (!/^-?\d{5,20}$/.test(normalized)) {
    return {
      configured: false,
      botTokenConfigured: Boolean(botToken),
      writingGroupIdConfigured: false,
      botToken,
      chatId: '',
      configError:
        'TELEGRAM_WRITING_GROUP_ID format is invalid. Expected a numeric group ID (e.g. -100xxxxxxxxxx).',
    };
  }

  if (!botToken) {
    return {
      configured: false,
      botTokenConfigured: false,
      writingGroupIdConfigured: true,
      botToken: '',
      chatId: normalized,
      configError: 'Missing TELEGRAM_BOT_TOKEN secret on the server.',
    };
  }

  return {
    configured: true,
    botTokenConfigured: true,
    writingGroupIdConfigured: true,
    botToken,
    chatId: normalized,
  };
}

export function getPublicWritingTelegramStatus(
  botTokenRaw?: string,
  writingGroupIdRaw?: string
): WritingTelegramStatusResponse {
  const cfg = resolveWritingTelegramConfig(botTokenRaw, writingGroupIdRaw);
  return {
    configured: cfg.configured,
    botTokenConfigured: cfg.botTokenConfigured,
    writingGroupIdConfigured: cfg.writingGroupIdConfigured,
    groupEnvName: 'TELEGRAM_WRITING_GROUP_ID',
    usesSeparateGroup: true,
    ...(cfg.configError ? { configError: cfg.configError } : {}),
  };
}

export function sanitizeWritingTelegramError(
  message: string,
  botToken: string,
  chatId?: string
): string {
  let clean = sanitizeTelegramError(message, botToken);
  if (chatId && chatId.length >= 5) {
    clean = clean.split(chatId).join('[GROUP_ID_REDACTED]');
  }
  return clean.slice(0, 360);
}

function cleanSingleLine(raw: string | undefined, maxLen = 200): string {
  if (!raw) return '';
  return raw.replace(/[\r\n\0]+/g, ' ').trim().slice(0, maxLen);
}

function formatBytesHuman(bytes?: number): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatWritingSubmissionTimestamp(raw?: unknown): string {
  let ms = Date.now();
  if (typeof raw === 'string' && raw.trim()) {
    const parsed = Date.parse(raw.trim());
    if (!Number.isNaN(parsed)) ms = parsed;
  } else if (typeof raw === 'number' && Number.isFinite(raw)) {
    ms = raw;
  } else if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    ms = raw.getTime();
  }
  const d = new Date(ms);
  const utc = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(
    d.getUTCDate()
  ).padStart(2, '0')} ${String(d.getUTCHours()).padStart(2, '0')}:${String(
    d.getUTCMinutes()
  ).padStart(2, '0')} UTC`;

  // Myanmar Standard Time (UTC+06:30)
  const mmt = new Date(ms + 390 * 60_000);
  const mmtStr = `${mmt.getUTCFullYear()}-${String(mmt.getUTCMonth() + 1).padStart(
    2,
    '0'
  )}-${String(mmt.getUTCDate()).padStart(2, '0')} ${String(mmt.getUTCHours()).padStart(
    2,
    '0'
  )}:${String(mmt.getUTCMinutes()).padStart(2, '0')} MMT`;

  return `${mmtStr} (${utc})`;
}

/**
 * Splits long text cleanly without dropping characters so the complete student
 * essay always fits within Telegram's 4096-character sendMessage limit.
 */
function splitLongText(text: string, maxLen: number): string[] {
  const normalized = text.replace(/\r\n/g, '\n');
  if (normalized.length <= maxLen) return [normalized];

  const chunks: string[] = [];
  let remaining = normalized;
  while (remaining.length > maxLen) {
    let splitIdx = remaining.lastIndexOf('\n\n', maxLen);
    if (splitIdx < Math.floor(maxLen * 0.4)) {
      splitIdx = remaining.lastIndexOf('\n', maxLen);
    }
    if (splitIdx < Math.floor(maxLen * 0.4)) {
      splitIdx = remaining.lastIndexOf(' ', maxLen);
    }
    if (splitIdx <= 0) {
      splitIdx = maxLen;
    }
    chunks.push(remaining.slice(0, splitIdx).trimEnd());
    remaining = remaining.slice(splitIdx).replace(/^[\n ]+/, '');
  }
  if (remaining.length > 0) chunks.push(remaining);
  return chunks;
}

export function buildWritingTelegramMessages(sub: WritingSubmissionForTelegram): string[] {
  const studentName = cleanSingleLine(sub.studentName, 120) || 'Student';
  const studentEmail = cleanSingleLine(sub.studentEmail, 200) || 'N/A';
  const lessonTitle = cleanSingleLine(sub.lessonTitle, 200) || 'Writing Assignment';
  const promptTitle = cleanSingleLine(sub.promptTitle, 240);
  const assignmentTitle =
    promptTitle && promptTitle.toLowerCase() !== lessonTitle.toLowerCase()
      ? `${lessonTitle} — ${promptTitle}`
      : lessonTitle;
  const submittedAt = formatWritingSubmissionTimestamp(sub.updatedAt || sub.createdAt);
  const submissionId = cleanSingleLine(sub.id, 128);
  const wordCount =
    typeof sub.wordCount === 'number' && Number.isFinite(sub.wordCount)
      ? sub.wordCount
      : sub.content.trim()
        ? sub.content.trim().split(/\s+/).length
        : 0;

  const hasAttachment = Boolean(sub.attachmentUrl && sub.attachmentUrl.trim());
  const attName = cleanSingleLine(sub.attachmentFilename, 255);
  const attSize = formatBytesHuman(sub.attachmentSizeBytes);
  const attachmentLabel = hasAttachment
    ? `${attName || 'Attachment attached'}${attSize ? ` (${attSize})` : ''}`
    : 'None';

  const headerLines = [
    'New Writing Assignment Submitted',
    '',
    `Student Name: ${studentName}`,
    `Student Email: ${studentEmail}`,
    `Assignment Title: ${assignmentTitle}`,
    `Submission Date & Time: ${submittedAt}`,
    `Submission ID: ${submissionId}`,
    `Word Count: ${wordCount}`,
    `Attachment: ${attachmentLabel}`,
    '',
    'Written Response:',
    '',
  ];
  const header = headerLines.join('\n');
  const responseBody = (sub.content || '').trim() || '(No text content)';

  if (header.length + responseBody.length <= TELEGRAM_MAX_MESSAGE_LENGTH) {
    return [`${header}${responseBody}`];
  }

  const firstMax = Math.max(400, TELEGRAM_SAFE_CHUNK_LENGTH - header.length);
  const firstSplit = splitLongText(responseBody, firstMax);
  const firstChunkText = firstSplit[0] || '';
  const tailRaw = responseBody.slice(firstChunkText.length).replace(/^[\n ]+/, '');
  const tailChunks = tailRaw ? splitLongText(tailRaw, TELEGRAM_SAFE_CHUNK_LENGTH - 60) : [];

  const totalParts = 1 + tailChunks.length;
  const messages: string[] = [];
  messages.push(
    `[Part 1/${totalParts}]\n${header}${firstChunkText}`
  );
  for (let i = 0; i < tailChunks.length; i += 1) {
    messages.push(
      `[Part ${i + 2}/${totalParts} — Submission ID: ${submissionId}]\n\n${tailChunks[i]}`
    );
  }
  return messages;
}

export function extractPrivateImageKitWritingPath(
  rawAttachmentUrl: string | undefined,
  studentId: string
):
  | { ok: true; normalizedPath: string; baseName: string }
  | { ok: false; error: string } {
  const trimmed = (rawAttachmentUrl || '').trim();
  if (!trimmed) {
    return { ok: false, error: 'Attachment URL is empty.' };
  }

  let pathname = trimmed;
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      pathname = parsed.pathname;
    } catch {
      return { ok: false, error: 'Attachment URL is malformed.' };
    }
  }

  const marker = '/api/private/writing-attachments/ik-';
  const markerIdx = pathname.indexOf(marker);
  if (markerIdx === -1) {
    return { ok: false, error: 'Attachment is not stored in private ImageKit writing storage.' };
  }

  const encodedSegment = pathname.slice(markerIdx + marker.length);
  if (!encodedSegment) {
    return { ok: false, error: 'Attachment storage key is missing.' };
  }

  let decodedPath = '';
  try {
    decodedPath = decodeURIComponent(encodedSegment);
  } catch {
    return { ok: false, error: 'Attachment storage key encoding is invalid.' };
  }

  if (
    !decodedPath ||
    decodedPath.includes('..') ||
    decodedPath.includes('\\') ||
    decodedPath.includes('\0') ||
    /^https?:\/\//i.test(decodedPath)
  ) {
    return { ok: false, error: 'Attachment storage path is invalid.' };
  }

  const normalizedPath = `/${decodedPath.replace(/^\/+/, '')}`;
  if (!normalizedPath.startsWith(WRITING_IMAGEKIT_PREFIX)) {
    return { ok: false, error: 'Attachment path is outside writing-attachments storage.' };
  }

  const baseName = normalizedPath.slice(WRITING_IMAGEKIT_PREFIX.length);
  if (baseName.includes('/') || !sanitizeStorageKeySegment(baseName)) {
    return { ok: false, error: 'Attachment filename is invalid.' };
  }

  const ownerPrefix = `${studentId.slice(0, 12)}-`;
  if (!studentId || !baseName.startsWith(ownerPrefix)) {
    return {
      ok: false,
      error: 'Attachment ownership check failed for this writing submission.',
    };
  }

  return { ok: true, normalizedPath, baseName };
}

export function selectTelegramAttachmentMethod(
  mimeType: string | undefined,
  filename: string,
  sizeBytes: number
):
  | { ok: true; method: 'sendPhoto' | 'sendDocument'; field: 'photo' | 'document'; safeMime: string }
  | { ok: false; error: string } {
  if (sizeBytes <= 0) {
    return { ok: false, error: 'Attachment file is empty.' };
  }
  if (sizeBytes > TELEGRAM_MAX_DOCUMENT_BYTES || sizeBytes > MAX_WRITING_ATTACHMENT_BYTES) {
    return {
      ok: false,
      error: 'Attachment exceeds the maximum allowed size for Telegram delivery (20 MB).',
    };
  }

  const ext = getLowerExt(filename);
  if (!ALLOWED_WRITING_ATTACHMENT_EXTENSIONS.has(ext)) {
    return { ok: false, error: `Unsupported attachment extension (${ext || 'unknown'}).` };
  }

  const lowerMime = (mimeType || '').split(';')[0].trim().toLowerCase();
  const isImage =
    ext === '.jpg' ||
    ext === '.jpeg' ||
    ext === '.png' ||
    ext === '.webp' ||
    ext === '.gif' ||
    lowerMime.startsWith('image/');

  if (isImage && sizeBytes <= TELEGRAM_MAX_PHOTO_BYTES) {
    return {
      ok: true,
      method: 'sendPhoto',
      field: 'photo',
      safeMime: lowerMime.startsWith('image/') ? lowerMime : 'image/jpeg',
    };
  }

  return {
    ok: true,
    method: 'sendDocument',
    field: 'document',
    safeMime: lowerMime || 'application/octet-stream',
  };
}

interface TelegramApiPayload {
  ok?: boolean;
  description?: string;
  error_code?: number;
  parameters?: { retry_after?: number };
  result?: {
    message_id?: number;
    chat?: { type?: string };
  };
}

export interface TelegramCallResult {
  ok: boolean;
  messageId?: string;
  httpStatus?: number;
  error?: string;
  retryable?: boolean;
  attempts: number;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function callTelegramApiWithRetry(options: {
  botToken: string;
  chatId: string;
  method: 'sendMessage' | 'sendDocument' | 'sendPhoto';
  buildRequestInit: () => RequestInit;
  maxAttempts?: number;
  fetchFn?: typeof fetch;
  sleepFn?: (ms: number) => Promise<void>;
}): Promise<TelegramCallResult> {
  const maxAttempts = Math.max(1, Math.min(4, options.maxAttempts ?? 3));
  const fetchFn = options.fetchFn || globalThis.fetch;
  const sleepFn = options.sleepFn || defaultSleep;
  const url = `https://api.telegram.org/bot${options.botToken}/${options.method}`;

  let lastError = 'Telegram delivery failed.';
  let lastStatus: number | undefined;
  let lastRetryable = true;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const response = await fetchFn(url, {
        ...options.buildRequestInit(),
        signal: AbortSignal.timeout(TELEGRAM_WRITING_TIMEOUT_MS),
      });

      const data = (await response.json().catch(() => null)) as TelegramApiPayload | null;
      if (response.ok && data?.ok) {
        return {
          ok: true,
          messageId: typeof data.result?.message_id === 'number' ? String(data.result.message_id) : '',
          httpStatus: response.status,
          attempts: attempt,
        };
      }

      const status = data?.error_code || response.status;
      lastStatus = status;
      const sanitized = sanitizeWritingTelegramError(
        data?.description || `HTTP ${response.status}`,
        options.botToken,
        options.chatId
      );
      lastError = `Telegram ${options.method} failed (${status}): ${sanitized}`;
      lastRetryable = status >= 500 || status === 429 || status === 408;

      if (!lastRetryable || attempt >= maxAttempts) {
        break;
      }

      const retryAfterSec = data?.parameters?.retry_after;
      const waitMs =
        typeof retryAfterSec === 'number' && retryAfterSec > 0
          ? Math.min(5000, retryAfterSec * 1000)
          : Math.min(2500, 350 * 2 ** (attempt - 1));
      await sleepFn(waitMs);
    } catch (err) {
      const raw = err instanceof Error ? err.message : 'Network error sending to Telegram.';
      lastError = `Telegram ${options.method} error: ${sanitizeWritingTelegramError(
        raw,
        options.botToken,
        options.chatId
      )}`;
      lastRetryable = true;
      if (attempt >= maxAttempts) break;
      await sleepFn(Math.min(2500, 350 * 2 ** (attempt - 1)));
    }
  }

  return {
    ok: false,
    httpStatus: lastStatus,
    error: lastError,
    retryable: lastRetryable,
    attempts: maxAttempts,
  };
}

export async function sendWritingTextMessagesToTelegram(params: {
  botToken: string;
  chatId: string;
  messages: string[];
  fetchFn?: typeof fetch;
  sleepFn?: (ms: number) => Promise<void>;
}): Promise<{
  ok: boolean;
  messageIds: string[];
  error?: string;
  attempts: number;
}> {
  const messageIds: string[] = [];
  let totalAttempts = 0;

  for (const text of params.messages) {
    const res = await callTelegramApiWithRetry({
      botToken: params.botToken,
      chatId: params.chatId,
      method: 'sendMessage',
      fetchFn: params.fetchFn,
      sleepFn: params.sleepFn,
      buildRequestInit: () => ({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: params.chatId,
          text,
          disable_web_page_preview: true,
        }),
      }),
    });
    totalAttempts = Math.max(totalAttempts, res.attempts);
    if (!res.ok) {
      return {
        ok: false,
        messageIds,
        error: res.error,
        attempts: totalAttempts,
      };
    }
    if (res.messageId) messageIds.push(res.messageId);
  }

  return { ok: true, messageIds, attempts: Math.max(1, totalAttempts) };
}

export async function sendWritingAttachmentBufferToTelegram(params: {
  botToken: string;
  chatId: string;
  bytes: Uint8Array;
  filename: string;
  mimeType?: string;
  submissionId: string;
  studentName: string;
  fetchFn?: typeof fetch;
  sleepFn?: (ms: number) => Promise<void>;
}): Promise<{
  ok: boolean;
  messageId?: string;
  methodUsed?: 'sendPhoto' | 'sendDocument';
  error?: string;
  attempts: number;
}> {
  const safeFilename =
    cleanSingleLine(params.filename, 160).replace(/[\\/]/g, '_') || 'writing-attachment';
  const selection = selectTelegramAttachmentMethod(
    params.mimeType,
    safeFilename,
    params.bytes.byteLength
  );
  if (!selection.ok) {
    return { ok: false, error: selection.error, attempts: 0 };
  }

  const captionRaw = [
    `Attachment for Writing Submission`,
    `Student: ${cleanSingleLine(params.studentName, 120)}`,
    `Submission ID: ${cleanSingleLine(params.submissionId, 128)}`,
    `File: ${safeFilename}`,
  ].join('\n');
  const caption =
    captionRaw.length > TELEGRAM_MAX_CAPTION_LENGTH
      ? `${captionRaw.slice(0, TELEGRAM_MAX_CAPTION_LENGTH - 3)}...`
      : captionRaw;

  const res = await callTelegramApiWithRetry({
    botToken: params.botToken,
    chatId: params.chatId,
    method: selection.method,
    fetchFn: params.fetchFn,
    sleepFn: params.sleepFn,
    buildRequestInit: () => {
      const form = new FormData();
      form.append('chat_id', params.chatId);
      form.append('caption', caption);
      const copy = new Uint8Array(params.bytes.byteLength);
      copy.set(params.bytes);
      form.append(selection.field, new Blob([copy], { type: selection.safeMime }), safeFilename);
      return {
        method: 'POST',
        body: form,
      };
    },
  });

  if (!res.ok) {
    return { ok: false, error: res.error, attempts: res.attempts, methodUsed: selection.method };
  }
  return {
    ok: true,
    messageId: res.messageId,
    methodUsed: selection.method,
    attempts: res.attempts,
  };
}

export async function sendWritingAttachmentFallbackNoticeToTelegram(params: {
  botToken: string;
  chatId: string;
  submissionId: string;
  studentName: string;
  filename?: string;
  reason: string;
  appUrl?: string;
  fetchFn?: typeof fetch;
  sleepFn?: (ms: number) => Promise<void>;
}): Promise<void> {
  const safeAppUrl = (params.appUrl || '').trim().replace(/\/+$/, '');
  const adminNote =
    safeAppUrl && /^https?:\/\//i.test(safeAppUrl)
      ? `Authorized teachers/admins can download the private file directly in the Admin Dashboard:\n${safeAppUrl}/admin`
      : 'Authorized teachers/admins can download the private file directly from the English Paradise Admin Dashboard (Writing tab).';

  const note = [
    `Attachment Delivery Notice`,
    `Student: ${cleanSingleLine(params.studentName, 120)}`,
    `Submission ID: ${cleanSingleLine(params.submissionId, 128)}`,
    ...(params.filename ? [`File: ${cleanSingleLine(params.filename, 200)}`] : []),
    `Issue: ${sanitizeWritingTelegramError(params.reason, params.botToken, params.chatId)}`,
    '',
    adminNote,
  ].join('\n');

  await callTelegramApiWithRetry({
    botToken: params.botToken,
    chatId: params.chatId,
    method: 'sendMessage',
    maxAttempts: 2,
    fetchFn: params.fetchFn,
    sleepFn: params.sleepFn,
    buildRequestInit: () => ({
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: params.chatId,
        text: note.slice(0, TELEGRAM_MAX_MESSAGE_LENGTH),
        disable_web_page_preview: true,
      }),
    }),
  });
}
