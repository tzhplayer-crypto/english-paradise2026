import type { WorkerEnv } from './types.ts';
import {
  buildPaymentTelegramCaption,
  sanitizeTelegramError,
  type TelegramDeliveryStatus,
  type TelegramSendResult,
} from '../server/telegram.ts';

const TELEGRAM_FETCH_TIMEOUT_MS = 20_000;

export interface WorkerSendPaymentScreenshotParams {
  subscriptionId: string;
  studentName: string;
  studentUid: string;
  studentEmail?: string;
  planName: string;
  durationLabel?: string;
  amount: number;
  currency: string;
  paymentMethod?: string;
  paymentDate?: string;
  submittedAt: string;
  screenshotBytes: Uint8Array;
  screenshotFilename: string;
  screenshotMimeType: string;
}

function getRawTelegramConfig(env: WorkerEnv): {
  botToken: string;
  chatId: string;
  chatIdSource: 'TELEGRAM_GROUP_ID' | 'TELEGRAM_CHAT_ID' | 'none';
} {
  const botToken = (env.TELEGRAM_BOT_TOKEN || '').trim();
  const groupIdRaw = (env.TELEGRAM_GROUP_ID || '').trim();
  const fallbackChatRaw = (env.TELEGRAM_CHAT_ID || '').trim();

  const rawTarget = groupIdRaw || fallbackChatRaw;
  const chatIdSource: 'TELEGRAM_GROUP_ID' | 'TELEGRAM_CHAT_ID' | 'none' = groupIdRaw
    ? 'TELEGRAM_GROUP_ID'
    : fallbackChatRaw
      ? 'TELEGRAM_CHAT_ID'
      : 'none';

  const normalizedFromMissingMinus = /^100\d{9,}$/.test(rawTarget);
  const chatId = normalizedFromMissingMinus ? `-${rawTarget}` : rawTarget;
  return { botToken, chatId, chatIdSource };
}

export function getTelegramStatus(env: WorkerEnv): TelegramDeliveryStatus {
  const cfg = getRawTelegramConfig(env);
  return {
    configured: Boolean(cfg.botToken && cfg.chatId),
    botTokenConfigured: Boolean(cfg.botToken),
    groupIdConfigured: Boolean(cfg.chatId),
    chatIdSource: cfg.chatIdSource,
  };
}

export async function sendPaymentScreenshotToTelegram(
  env: WorkerEnv,
  params: WorkerSendPaymentScreenshotParams
): Promise<TelegramSendResult> {
  const { botToken, chatId } = getRawTelegramConfig(env);

  if (!botToken || !chatId) {
    const missing: string[] = [];
    if (!botToken) missing.push('TELEGRAM_BOT_TOKEN');
    if (!chatId) missing.push('TELEGRAM_GROUP_ID');
    return {
      ok: false,
      error: `Telegram delivery is not configured (missing ${missing.join(', ')}).`,
      retryable: true,
    };
  }

  if (!params.screenshotBytes || params.screenshotBytes.byteLength === 0) {
    return {
      ok: false,
      error: 'Payment screenshot image buffer is empty.',
      retryable: false,
    };
  }

  // Reuses the exact existing Burmese/English caption builder from server/telegram.ts
  const caption = buildPaymentTelegramCaption({
    subscriptionId: params.subscriptionId,
    studentName: params.studentName,
    studentUid: params.studentUid,
    studentEmail: params.studentEmail,
    planName: params.planName,
    durationLabel: params.durationLabel,
    amount: params.amount,
    currency: params.currency,
    paymentMethod: params.paymentMethod,
    paymentDate: params.paymentDate,
    submittedAt: params.submittedAt,
  });

  const safeFilename =
    (params.screenshotFilename || 'payment-screenshot.jpg').replace(/[\r\n\0]+/g, ' ').trim().slice(0, 160) ||
    'payment-screenshot.jpg';
  const mimeType = params.screenshotMimeType || 'image/jpeg';

  const form = new FormData();
  form.append('chat_id', chatId);
  form.append('caption', caption);
  form.append('photo', new Blob([new Uint8Array(params.screenshotBytes)], { type: mimeType }), safeFilename);

  const url = `https://api.telegram.org/bot${botToken}/sendPhoto`;

  try {
    const response = await fetch(url, {
      method: 'POST',
      body: form,
      signal: AbortSignal.timeout(TELEGRAM_FETCH_TIMEOUT_MS),
    });

    const data = (await response.json().catch(() => null)) as {
      ok?: boolean;
      description?: string;
      error_code?: number;
      result?: {
        message_id?: number;
        chat?: { type?: string };
      };
    } | null;

    if (!response.ok || !data?.ok) {
      const apiDesc = data?.description || `HTTP ${response.status}`;
      const sanitized = sanitizeTelegramError(apiDesc, botToken);
      const status = data?.error_code || response.status;
      return {
        ok: false,
        httpStatus: status,
        error: `Telegram sendPhoto failed (${status}): ${sanitized}`,
        retryable: status >= 500 || status === 429 || status === 408,
      };
    }

    return {
      ok: true,
      messageId: typeof data.result?.message_id === 'number' ? String(data.result.message_id) : '',
      chatType: typeof data.result?.chat?.type === 'string' ? data.result.chat.type.slice(0, 40) : '',
      httpStatus: response.status,
    };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : 'Network error sending to Telegram.';
    return {
      ok: false,
      error: `Telegram delivery error: ${sanitizeTelegramError(rawMsg, botToken)}`,
      retryable: true,
    };
  }
}
