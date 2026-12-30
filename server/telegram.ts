export interface TelegramDeliveryStatus {
  configured: boolean;
  botTokenConfigured: boolean;
  groupIdConfigured: boolean;
  chatIdSource: 'TELEGRAM_GROUP_ID' | 'TELEGRAM_CHAT_ID' | 'none';
}

export interface SendPaymentScreenshotParams {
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
  screenshotBuffer: Buffer;
  screenshotFilename: string;
  screenshotMimeType: string;
}

export interface TelegramSendResult {
  ok: boolean;
  messageId?: string;
  chatType?: string;
  httpStatus?: number;
  error?: string;
  retryable?: boolean;
}

const TELEGRAM_FETCH_TIMEOUT_MS = 20_000;
const TELEGRAM_MAX_CAPTION_LENGTH = 1024;

function getRawTelegramConfig(): {
  botToken: string;
  chatId: string;
  chatIdSource: 'TELEGRAM_GROUP_ID' | 'TELEGRAM_CHAT_ID' | 'none';
  normalizedFromMissingMinus: boolean;
} {
  const botToken = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
  const groupIdRaw = (process.env.TELEGRAM_GROUP_ID || '').trim();
  const fallbackChatRaw = (process.env.TELEGRAM_CHAT_ID || '').trim();

  const rawTarget = groupIdRaw || fallbackChatRaw;
  const chatIdSource: 'TELEGRAM_GROUP_ID' | 'TELEGRAM_CHAT_ID' | 'none' = groupIdRaw
    ? 'TELEGRAM_GROUP_ID'
    : fallbackChatRaw
      ? 'TELEGRAM_CHAT_ID'
      : 'none';

  // Telegram supergroup/channel IDs are negative (-100xxxxxxxxxx); if stored without the leading '-', normalize safely.
  const normalizedFromMissingMinus = /^100\d{9,}$/.test(rawTarget);
  const chatId = normalizedFromMissingMinus ? `-${rawTarget}` : rawTarget;

  return { botToken, chatId, chatIdSource, normalizedFromMissingMinus };
}

export function getTelegramStatus(): TelegramDeliveryStatus {
  const cfg = getRawTelegramConfig();
  return {
    configured: Boolean(cfg.botToken && cfg.chatId),
    botTokenConfigured: Boolean(cfg.botToken),
    groupIdConfigured: Boolean(cfg.chatId),
    chatIdSource: cfg.chatIdSource,
  };
}

export function sanitizeTelegramError(message: string, botToken: string): string {
  let clean = String(message || 'Telegram delivery failed.');
  if (botToken) {
    clean = clean.split(botToken).join('[REDACTED]');
  }
  clean = clean.replace(/bot\d+:[A-Za-z0-9_-]+/g, 'bot[REDACTED]');
  return clean.replace(/[\r\n]+/g, ' ').trim().slice(0, 360);
}

function cleanCaptionField(value: string | undefined, maxLen = 160): string {
  if (!value) return '';
  return value.replace(/[\r\n\0]+/g, ' ').trim().slice(0, maxLen);
}

function formatSubmissionDate(iso: string): string {
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return cleanCaptionField(iso, 40) || new Date().toISOString().slice(0, 10);
  return new Date(parsed).toISOString().slice(0, 10);
}

export function buildPaymentTelegramCaption(
  params: Omit<
    SendPaymentScreenshotParams,
    'screenshotBuffer' | 'screenshotFilename' | 'screenshotMimeType'
  >
): string {
  const studentName = cleanCaptionField(params.studentName, 120);
  const studentEmail = cleanCaptionField(params.studentEmail, 200);
  const planName = cleanCaptionField(params.planName, 100);
  const paymentDate =
    cleanCaptionField(params.paymentDate, 40) || formatSubmissionDate(params.submittedAt);

  const paymentMethodRaw = cleanCaptionField(params.paymentMethod, 120);
  const paymentMethodDisplay = paymentMethodRaw
    ? ({ kbzpay: 'KBZPay', wavepay: 'WavePay', ayapay: 'AYA Pay' }[
        paymentMethodRaw.toLowerCase()
      ] || paymentMethodRaw)
    : '';

  const lines: string[] = [
    'New Payment Slip! ✅',
    '',
    'Customer:',
    studentName,
    '',
    'Gmail:',
    studentEmail,
    '',
    'Plan:',
    planName,
    ...(paymentMethodDisplay ? ['', 'Payment Method:', paymentMethodDisplay] : []),
    '',
    'Date:',
    paymentDate,
    '',
    '(From Web App)',
  ];

  const full = lines.join('\n');
  return full.length > TELEGRAM_MAX_CAPTION_LENGTH
    ? `${full.slice(0, TELEGRAM_MAX_CAPTION_LENGTH - 3)}...`
    : full;
}

export async function sendPaymentScreenshotToTelegram(
  params: SendPaymentScreenshotParams
): Promise<TelegramSendResult> {
  const { botToken, chatId, normalizedFromMissingMinus, chatIdSource } = getRawTelegramConfig();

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

  if (!params.screenshotBuffer || params.screenshotBuffer.length === 0) {
    return {
      ok: false,
      error: 'Payment screenshot image buffer is empty.',
      retryable: false,
    };
  }

  if (normalizedFromMissingMinus) {
    console.warn('[telegram] Normalized supergroup chat ID by prepending "-"', {
      source: chatIdSource,
    });
  }

  const caption = buildPaymentTelegramCaption(params);
  const safeFilename = cleanCaptionField(params.screenshotFilename, 160) || 'payment-screenshot.jpg';
  const mimeType = params.screenshotMimeType || 'image/jpeg';

  const form = new FormData();
  form.append('chat_id', chatId);
  form.append('caption', caption);
  const uint8 = new Uint8Array(params.screenshotBuffer);
  const blob = new Blob([uint8], { type: mimeType });
  form.append('photo', blob, safeFilename);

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

    const messageId =
      typeof data.result?.message_id === 'number' ? String(data.result.message_id) : '';
    const chatType =
      typeof data.result?.chat?.type === 'string' ? data.result.chat.type.slice(0, 40) : '';

    return {
      ok: true,
      messageId,
      chatType,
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
