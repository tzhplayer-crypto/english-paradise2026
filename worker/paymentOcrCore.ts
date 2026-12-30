import {
  PAYMENT_METHOD_META,
  normalizePaymentMethodId,
  type PaymentMethodId,
} from '../src/utils/paymentMethods.ts';

export type PaymentOcrConfidence = 'high' | 'medium' | 'low';
export type PaymentOcrDetectedProvider = PaymentMethodId | 'unknown';
export type PhoneMatchMode = 'full' | 'masked_last4' | 'none';
export type PaymentDateValidationStatus =
  | 'within_24h'
  | 'too_old'
  | 'future'
  | 'missing'
  | 'unreadable'
  | 'ambiguous';

export interface PaymentDateValidation {
  valid: boolean;
  status: PaymentDateValidationStatus;
  parsedIso: string | null;
  reason: string;
}

export interface PaymentOcrResult {
  status: 'completed' | 'manual_review' | 'failed';
  provider: 'gemini';
  model: string;
  selectedPaymentMethod?: PaymentMethodId | null;
  detectedProvider?: PaymentOcrDetectedProvider;
  payerName?: string | null;
  payerPhone?: string | null;
  receiverName: string | null;
  receiverPhone: string | null;
  phoneMatchMode: PhoneMatchMode;
  amount: number | null;
  currency: string | null;
  transactionId: string | null;
  transactionDate: string | null;
  dateValidation: PaymentDateValidation;
  confidence: PaymentOcrConfidence;
  matches: {
    paymentProvider?: boolean;
    receiverName: boolean;
    receiverPhone: boolean;
    amount: boolean;
    currency: boolean;
    paymentDate: boolean;
  };
  approved: boolean;
  reason: string;
  processedAt: string;
  httpStatus?: number | null;
  retryAfterHeader?: string | null;
  providerErrorStatus?: string | null;
  providerErrorMessage?: string | null;
}

export interface GeminiOcrConfig {
  apiKey: string;
  expectedReceiverName: string;
  expectedReceiverPhone: string;
  selectedPaymentMethod?: PaymentMethodId | null;
  model: string;
}

export const DEFAULT_GEMINI_MODEL = 'gemini-helium';
const FALLBACK_GEMINI_MODELS = ['gemini-helium', 'gemini-3.5-flash-lite'];
const GEMINI_ATTEMPT_TIMEOUT_MS = 12_000;
const GEMINI_TOTAL_BUDGET_MS = 28_000;
const RETRYABLE_HTTP_STATUSES = new Set([500, 502, 503, 504]);
const FALLBACK_HTTP_STATUSES = new Set([404, 500, 502, 503, 504]);
// Consistent server timezone for naive Myanmar mobile wallet receipt timestamps (UTC+06:30, no DST).
const DEFAULT_RECEIPT_TZ_OFFSET_MINUTES = 6 * 60 + 30;
const MAX_PAYMENT_AGE_MS = 24 * 60 * 60 * 1000;

function getCandidateGeminiModels(primaryModel: string): string[] {
  const models: string[] = [];
  for (const candidate of [primaryModel, ...FALLBACK_GEMINI_MODELS]) {
    const trimmed = candidate.trim();
    if (trimmed && !models.includes(trimmed)) {
      models.push(trimmed);
    }
  }
  return models;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function bytesToBase64Pure(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export function resolveGeminiOcrModel(rawModel?: string): string {
  const raw = (rawModel || '').trim();
  if (raw && /^[a-zA-Z0-9._-]{3,80}$/.test(raw)) {
    return raw;
  }
  return DEFAULT_GEMINI_MODEL;
}

function normalizeDigits(value: string): string {
  const myanmar = '၀၁၂၃၄၅၆၇၈၉';
  const fullwidth = '０１２３４５６７８９';
  return value
    .replace(/[၀-၉]/g, (digit) => String(myanmar.indexOf(digit)))
    .replace(/[０-９]/g, (digit) => String(fullwidth.indexOf(digit)));
}

export function normalizeReceiverName(value: unknown): string {
  if (typeof value !== 'string') return '';
  const normalized = normalizeDigits(value)
    .normalize('NFKC')
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
  // Remove only a standalone leading honorific "ko " prefix (never remove "ko" inside a name).
  return normalized.replace(/^ko\s+/, '');
}

export function normalizeReceiverPhone(value: unknown): string {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  let phone = normalizeDigits(String(value)).replace(/\D/g, '');
  if (phone.startsWith('0095')) {
    phone = `0${phone.slice(4)}`;
  } else if (phone.startsWith('95')) {
    phone = `0${phone.slice(2)}`;
  }
  return phone;
}

export function matchReceiverPhone(
  extractedPhone: unknown,
  expectedPhone: unknown
): { matched: boolean; mode: PhoneMatchMode } {
  const expectedNormalized = normalizeReceiverPhone(expectedPhone);
  if (!expectedNormalized) {
    return { matched: false, mode: 'none' };
  }
  if (typeof extractedPhone !== 'string' && typeof extractedPhone !== 'number') {
    return { matched: false, mode: 'none' };
  }
  const raw = normalizeDigits(String(extractedPhone)).trim();
  if (!raw) {
    return { matched: false, mode: 'none' };
  }

  // Detect KPay/receipt masking characters (*, x, X, •, ·, ●, ×, ⁎, _)
  const maskPattern = /[*xX•·●×⁎_]/;
  if (maskPattern.test(raw)) {
    // Reject trailing mask chars where final digits are hidden (e.g. "09123****")
    const afterLastMask = raw.split(/[*xX•·●×⁎_]/).pop() || '';
    const trailingVisibleDigits = afterLastMask.replace(/[\s\-.)]/g, '');
    if (!/^\d{4}$/.test(trailingVisibleDigits)) {
      return { matched: false, mode: 'none' };
    }
    if (expectedNormalized.length < 4) {
      return { matched: false, mode: 'none' };
    }
    const expectedLast4 = expectedNormalized.slice(-4);
    return {
      matched: trailingVisibleDigits === expectedLast4,
      mode: 'masked_last4',
    };
  }

  // Reject unmasked fragments that are clearly not a full phone number
  if (!/^[\d\s+\-()]+$/.test(raw)) {
    return { matched: false, mode: 'none' };
  }
  const extractedNormalized = normalizeReceiverPhone(raw);
  if (extractedNormalized.length < 7) {
    return { matched: false, mode: 'none' };
  }
  return {
    matched: extractedNormalized === expectedNormalized,
    mode: 'full',
  };
}

const MONTH_NAME_MAP: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

const MYANMAR_MONTH_MAP: Array<[RegExp, string]> = [
  [/ဇန်နဝါရီလ?/g, 'January'],
  [/ဖေဖော်ဝါရီလ?/g, 'February'],
  [/မတ်လ?/g, 'March'],
  [/ဧပြီလ?/g, 'April'],
  [/မေလ?/g, 'May'],
  [/ဇွန်လ?/g, 'June'],
  [/ဇူလိုင်လ?/g, 'July'],
  [/(?:ဩ|သြ)ဂုတ်လ?/g, 'August'],
  [/စက်တင်ဘာလ?/g, 'September'],
  [/အောက်တိုဘာလ?/g, 'October'],
  [/နိုဝင်ဘာလ?/g, 'November'],
  [/ဒီဇင်ဘာလ?/g, 'December'],
];

function parseExplicitOffsetMinutes(offsetStr: string | undefined): number | null {
  if (!offsetStr) return null;
  const trimmed = offsetStr.trim().toUpperCase();
  if (trimmed === 'Z' || trimmed === 'UTC' || trimmed === 'GMT') return 0;
  const m = trimmed.match(/^([+-])(\d{2}):?(\d{2})$/);
  if (!m) return null;
  const sign = m[1] === '-' ? -1 : 1;
  const hours = Number(m[2]);
  const minutes = Number(m[3]);
  if (hours > 14 || minutes > 59) return null;
  return sign * (hours * 60 + minutes);
}

function buildValidatedUtcMs(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  ampm: string | undefined,
  offsetStr: string | undefined
): number | null {
  if (!Number.isInteger(year) || year < 2000 || year > 2100) return null;
  if (!Number.isInteger(month) || month < 1 || month > 12) return null;
  if (!Number.isInteger(day) || day < 1 || day > 31) return null;
  if (!Number.isInteger(minute) || minute < 0 || minute > 59) return null;
  if (!Number.isInteger(second) || second < 0 || second > 59) return null;

  let resolvedHour = hour;
  if (ampm) {
    const marker = ampm.toUpperCase();
    if (resolvedHour < 1 || resolvedHour > 12) return null;
    if (marker === 'AM') {
      resolvedHour = resolvedHour === 12 ? 0 : resolvedHour;
    } else if (marker === 'PM') {
      resolvedHour = resolvedHour === 12 ? 12 : resolvedHour + 12;
    } else {
      return null;
    }
  } else if (resolvedHour < 0 || resolvedHour > 23) {
    return null;
  }

  // Round-trip calendar check catches invalid dates like 30 Feb or 31 Apr.
  const wallCheck = new Date(Date.UTC(year, month - 1, day, resolvedHour, minute, second));
  if (
    wallCheck.getUTCFullYear() !== year ||
    wallCheck.getUTCMonth() !== month - 1 ||
    wallCheck.getUTCDate() !== day
  ) {
    return null;
  }

  const offsetMinutes = offsetStr
    ? parseExplicitOffsetMinutes(offsetStr)
    : DEFAULT_RECEIPT_TZ_OFFSET_MINUTES;
  if (offsetMinutes === null) return null;

  return wallCheck.getTime() - offsetMinutes * 60 * 1000;
}

function preprocessMyanmarDateText(raw: string): string {
  let text = normalizeDigits(raw).normalize('NFKC').trim();
  for (const [pattern, replacement] of MYANMAR_MONTH_MAP) {
    text = text.replace(pattern, ` ${replacement} `);
  }
  text = text
    .replace(/(?:နံနက်|မနက်)/g, ' AM ')
    .replace(/(?:နေ့လယ်|နေ့လည်|ညနေ|ည)/g, ' PM ')
    .replace(/ခုနှစ်|ခု|ရက်|နာရီ|မိနစ်/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  // Myanmar receipts often place AM/PM before the clock time (e.g., "ညနေ ၃:၀၀" -> "PM 3:00").
  text = text.replace(/\b(AM|PM)\s+(\d{1,2}:\d{2}(?::\d{2})?)\b/gi, '$2 $1');
  return text;
}

export function validatePaymentDate(
  rawDate: unknown,
  now: Date = new Date()
): PaymentDateValidation {
  if (typeof rawDate !== 'string' || !rawDate.trim()) {
    return {
      valid: false,
      status: 'missing',
      parsedIso: null,
      reason: 'Payment date is missing.',
    };
  }

  const text = preprocessMyanmarDateText(rawDate);
  if (!text) {
    return {
      valid: false,
      status: 'missing',
      parsedIso: null,
      reason: 'Payment date is missing.',
    };
  }

  let parsedMs: number | null = null;
  let ambiguous = false;

  // Format 1: ISO / YMD with mandatory time (e.g. 2026-12-23T08:00:00Z, 2026-12-23 14:30:00 +06:30, 2026/12/23 2:30 PM)
  const isoMatch = text.match(
    /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})[T\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(?:\s*(AM|PM))?(?:\s*(Z|UTC|GMT|[+-]\d{2}:?\d{2}))?$/i
  );
  if (isoMatch) {
    parsedMs = buildValidatedUtcMs(
      Number(isoMatch[1]),
      Number(isoMatch[2]),
      Number(isoMatch[3]),
      Number(isoMatch[4]),
      Number(isoMatch[5]),
      isoMatch[6] ? Number(isoMatch[6]) : 0,
      isoMatch[7],
      isoMatch[8]
    );
  }

  // Format 2: DD MMM YYYY[, ]HH:mm(:ss)? (e.g. 23 Dec 2026 14:30:00, 23 December 2026, 2:30 PM)
  if (parsedMs === null && !isoMatch) {
    const dmyNamed = text.match(
      /^(\d{1,2})\s+([A-Za-z]{3,9}),?\s+(\d{4}),?\s+(?:at\s+)?(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*(AM|PM))?(?:\s*(Z|UTC|GMT|[+-]\d{2}:?\d{2}))?$/i
    );
    if (dmyNamed) {
      const monthNum = MONTH_NAME_MAP[dmyNamed[2].toLowerCase()];
      if (monthNum) {
        parsedMs = buildValidatedUtcMs(
          Number(dmyNamed[3]),
          monthNum,
          Number(dmyNamed[1]),
          Number(dmyNamed[4]),
          Number(dmyNamed[5]),
          dmyNamed[6] ? Number(dmyNamed[6]) : 0,
          dmyNamed[7],
          dmyNamed[8]
        );
      }
    }
  }

  // Format 3: MMM DD, YYYY[, ]HH:mm(:ss)? (e.g. Dec 23, 2026 2:30 PM)
  if (parsedMs === null && !isoMatch) {
    const mdyNamed = text.match(
      /^([A-Za-z]{3,9})\s+(\d{1,2}),?\s+(\d{4}),?\s+(?:at\s+)?(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*(AM|PM))?(?:\s*(Z|UTC|GMT|[+-]\d{2}:?\d{2}))?$/i
    );
    if (mdyNamed) {
      const monthNum = MONTH_NAME_MAP[mdyNamed[1].toLowerCase()];
      if (monthNum) {
        parsedMs = buildValidatedUtcMs(
          Number(mdyNamed[3]),
          monthNum,
          Number(mdyNamed[2]),
          Number(mdyNamed[4]),
          Number(mdyNamed[5]),
          mdyNamed[6] ? Number(mdyNamed[6]) : 0,
          mdyNamed[7],
          mdyNamed[8]
        );
      }
    }
  }

  // Format 4: Numeric DD/MM/YYYY or MM/DD/YYYY with mandatory time.
  // Reject ambiguous dates when both parts are <= 12 and unequal (e.g. 05/06/2026).
  if (parsedMs === null && !isoMatch) {
    const numericMatch = text.match(
      /^(\d{1,2})[/-](\d{1,2})[/-](\d{4}),?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*(AM|PM))?(?:\s*(Z|UTC|GMT|[+-]\d{2}:?\d{2}))?$/i
    );
    if (numericMatch) {
      const first = Number(numericMatch[1]);
      const second = Number(numericMatch[2]);
      const year = Number(numericMatch[3]);
      if (first <= 12 && second <= 12 && first !== second) {
        ambiguous = true;
      } else if (first > 12 && second <= 12) {
        parsedMs = buildValidatedUtcMs(
          year,
          second,
          first,
          Number(numericMatch[4]),
          Number(numericMatch[5]),
          numericMatch[6] ? Number(numericMatch[6]) : 0,
          numericMatch[7],
          numericMatch[8]
        );
      } else if (second > 12 && first <= 12) {
        parsedMs = buildValidatedUtcMs(
          year,
          first,
          second,
          Number(numericMatch[4]),
          Number(numericMatch[5]),
          numericMatch[6] ? Number(numericMatch[6]) : 0,
          numericMatch[7],
          numericMatch[8]
        );
      } else if (first === second && first >= 1 && first <= 12) {
        parsedMs = buildValidatedUtcMs(
          year,
          first,
          second,
          Number(numericMatch[4]),
          Number(numericMatch[5]),
          numericMatch[6] ? Number(numericMatch[6]) : 0,
          numericMatch[7],
          numericMatch[8]
        );
      }
    }
  }

  // Date-only strings without time or 2-digit year dates cannot be checked reliably against a 24h window.
  if (parsedMs === null && !ambiguous) {
    const isDateOnly =
      /^\d{4}[/-]\d{1,2}[/-]\d{1,2}$/.test(text) ||
      /^\d{1,2}[/-]\d{1,2}[/-]\d{2,4}$/.test(text) ||
      /^\d{1,2}\s+[A-Za-z]{3,9},?\s+\d{4}$/.test(text) ||
      /^[A-Za-z]{3,9}\s+\d{1,2},?\s+\d{4}$/.test(text) ||
      /^\d{1,2}[/-]\d{1,2}[/-]\d{2}\s+\d{1,2}:\d{2}/.test(text);
    if (isDateOnly) {
      ambiguous = true;
    }
  }

  if (ambiguous) {
    return {
      valid: false,
      status: 'ambiguous',
      parsedIso: null,
      reason: 'Payment date format is ambiguous and requires manual review.',
    };
  }

  if (parsedMs === null) {
    return {
      valid: false,
      status: 'unreadable',
      parsedIso: null,
      reason: 'Payment date could not be reliably parsed.',
    };
  }

  const parsedIso = new Date(parsedMs).toISOString();
  const nowMs = now.getTime();
  if (parsedMs > nowMs) {
    return {
      valid: false,
      status: 'future',
      parsedIso,
      reason: 'Payment date is in the future relative to server time.',
    };
  }
  if (nowMs - parsedMs > MAX_PAYMENT_AGE_MS) {
    return {
      valid: false,
      status: 'too_old',
      parsedIso,
      reason: 'Payment date is older than 24 hours.',
    };
  }

  return {
    valid: true,
    status: 'within_24h',
    parsedIso,
    reason: 'Payment date is valid and within the last 24 hours.',
  };
}

export function parseOcrAmount(value: unknown): number | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const normalized = normalizeDigits(String(value)).trim();
  if (!normalized) return null;
  // Strip currency words/spaces while catching decimals cleanly (e.g., "10,000.00" -> 10000, "10,000.50" -> reject)
  const cleaned = normalized.replace(/[^\d.,]/g, '');
  if (!cleaned) return null;
  const withoutCommas = cleaned.replace(/,/g, '');
  if (!/^\d+(?:\.\d{1,2})?$/.test(withoutCommas)) return null;
  const numeric = Number(withoutCommas);
  if (!Number.isFinite(numeric) || !Number.isInteger(numeric)) return null;
  return Number.isSafeInteger(numeric) ? numeric : null;
}

export function isCurrencyCompatible(
  extractedCurrency: string | null,
  expectedCurrency: string
): boolean {
  const expected = expectedCurrency.trim().toUpperCase();
  if (!expected) return false;
  if (!extractedCurrency || !extractedCurrency.trim()) return false;
  const extracted = extractedCurrency.trim().toUpperCase();
  if (extracted === expected) return true;
  if (
    expected === 'MMK' &&
    (extracted === 'KS' || extracted === 'KYAT' || extracted === 'KYATS' || extracted === 'MMKS')
  ) {
    return true;
  }
  return false;
}

function parseGeminiJson(text: string): Record<string, unknown> | null {
  const cleaned = text
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '');
  try {
    const parsed: unknown = JSON.parse(cleaned);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

export function sanitizeOcrError(rawError: unknown, secrets?: Array<string | undefined>): string {
  let msg = rawError instanceof Error ? rawError.message : String(rawError || 'OCR processing failed.');
  msg = msg.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (Array.isArray(secrets)) {
    for (const secret of secrets) {
      if (secret && secret.length >= 6) {
        msg = msg.split(secret).join('[redacted]');
      }
    }
  }
  return msg.replace(/AIza[0-9A-Za-z_-]{10,}/g, '[redacted-key]').slice(0, 220) || 'OCR processing failed.';
}

function failedResult(
  reason: string,
  model = DEFAULT_GEMINI_MODEL,
  selectedPaymentMethod: PaymentMethodId | null = null
): PaymentOcrResult {
  return {
    status: 'failed',
    provider: 'gemini',
    model,
    ...(selectedPaymentMethod ? { selectedPaymentMethod } : {}),
    detectedProvider: 'unknown',
    payerName: null,
    payerPhone: null,
    receiverName: null,
    receiverPhone: null,
    phoneMatchMode: 'none',
    amount: null,
    currency: null,
    transactionId: null,
    transactionDate: null,
    dateValidation: {
      valid: false,
      status: 'missing',
      parsedIso: null,
      reason: 'Payment date was not extracted.',
    },
    confidence: 'low',
    matches: {
      ...(selectedPaymentMethod ? { paymentProvider: false } : {}),
      receiverName: false,
      receiverPhone: false,
      amount: false,
      currency: false,
      paymentDate: false,
    },
    approved: false,
    reason,
    processedAt: new Date().toISOString(),
  };
}

export function evaluateExtractedOcrFields(input: {
  extracted: Record<string, unknown>;
  expectedName: string;
  expectedPhone: string;
  expectedAmount: number;
  expectedCurrency: string;
  selectedPaymentMethod?: PaymentMethodId | null;
  model: string;
  now?: Date;
}): PaymentOcrResult {
  const nowDate = input.now ?? new Date();
  const selectedPaymentMethod = input.selectedPaymentMethod ?? null;
  const normalizedExpectedName = normalizeReceiverName(input.expectedName);
  const expectedAmount = parseOcrAmount(input.expectedAmount);
  const expectedCurrency = input.expectedCurrency.trim().toUpperCase();

  const rawDetectedProvider =
    typeof input.extracted.detectedProvider === 'string'
      ? input.extracted.detectedProvider
      : typeof input.extracted.paymentProvider === 'string'
        ? input.extracted.paymentProvider
        : '';
  const detectedProvider: PaymentOcrDetectedProvider =
    normalizePaymentMethodId(rawDetectedProvider) || 'unknown';

  const payerName =
    typeof input.extracted.payerName === 'string' && input.extracted.payerName.trim()
      ? input.extracted.payerName.trim().slice(0, 120)
      : null;
  const payerPhone =
    typeof input.extracted.payerPhone === 'string' && input.extracted.payerPhone.trim()
      ? input.extracted.payerPhone.trim().slice(0, 40)
      : null;
  const receiverName =
    typeof input.extracted.receiverName === 'string'
      ? input.extracted.receiverName.trim().slice(0, 120)
      : null;
  const receiverPhone =
    typeof input.extracted.receiverPhone === 'string'
      ? input.extracted.receiverPhone.trim().slice(0, 40)
      : null;
  const amount = parseOcrAmount(input.extracted.amount);
  const currency =
    typeof input.extracted.currency === 'string' && input.extracted.currency.trim()
      ? input.extracted.currency.trim().slice(0, 16).toUpperCase()
      : null;
  const transactionId =
    typeof input.extracted.transactionId === 'string' && input.extracted.transactionId.trim()
      ? input.extracted.transactionId.trim().slice(0, 120)
      : null;
  const transactionDate =
    typeof input.extracted.transactionDate === 'string' && input.extracted.transactionDate.trim()
      ? input.extracted.transactionDate.trim().slice(0, 80)
      : null;

  const confidenceValue = String(input.extracted.confidence || '').toLowerCase();
  const confidence: PaymentOcrConfidence =
    confidenceValue === 'high' || confidenceValue === 'medium' || confidenceValue === 'low'
      ? confidenceValue
      : 'low';

  const phoneMatch = matchReceiverPhone(receiverPhone, input.expectedPhone);
  const dateValidation = validatePaymentDate(transactionDate, nowDate);

  const hasSelectedMethod = selectedPaymentMethod !== null;
  const paymentProviderMatched = hasSelectedMethod
    ? detectedProvider !== 'unknown' && detectedProvider === selectedPaymentMethod
    : true;

  const matches: PaymentOcrResult['matches'] = {
    ...(hasSelectedMethod ? { paymentProvider: paymentProviderMatched } : {}),
    receiverName: Boolean(
      receiverName &&
        normalizedExpectedName &&
        normalizeReceiverName(receiverName) === normalizedExpectedName
    ),
    receiverPhone: phoneMatch.matched,
    amount: expectedAmount !== null && amount !== null && amount === expectedAmount,
    currency: isCurrencyCompatible(currency, expectedCurrency),
    paymentDate: dateValidation.valid,
  };

  const approved =
    confidence === 'high' &&
    paymentProviderMatched &&
    matches.receiverName &&
    matches.receiverPhone &&
    matches.amount &&
    matches.currency &&
    matches.paymentDate;

  let reason =
    phoneMatch.mode === 'masked_last4'
      ? hasSelectedMethod
        ? `${PAYMENT_METHOD_META[selectedPaymentMethod].label} receipt verified: provider, receiver name, masked receiver phone (last 4 digits), payment amount, currency, and payment date matched.`
        : 'Receiver name, masked receiver phone (last 4 digits), payment amount, currency, and payment date matched.'
      : hasSelectedMethod
        ? `${PAYMENT_METHOD_META[selectedPaymentMethod].label} receipt verified: provider, receiver name, receiver phone, payment amount, currency, and payment date matched.`
        : 'Receiver name, receiver phone, payment amount, currency, and payment date matched.';
  if (!approved) {
    const issues: string[] = [];
    if (confidence !== 'high') issues.push(`OCR confidence was ${confidence}`);
    if (hasSelectedMethod && !paymentProviderMatched) {
      if (detectedProvider === 'unknown') {
        issues.push('payment provider could not be reliably identified on the receipt');
      } else {
        issues.push(
          `detected receipt provider (${PAYMENT_METHOD_META[detectedProvider].label}) did not match selected method (${PAYMENT_METHOD_META[selectedPaymentMethod].label})`
        );
      }
    }
    if (!matches.receiverName) issues.push('receiver name did not match');
    if (!matches.receiverPhone) {
      issues.push(
        phoneMatch.mode === 'masked_last4'
          ? 'masked receiver phone last 4 digits did not match'
          : 'receiver phone did not match'
      );
    }
    if (!matches.amount) issues.push('payment amount did not match');
    if (!matches.currency) issues.push('payment currency did not match');
    if (!matches.paymentDate) issues.push(dateValidation.reason.replace(/\.$/, '').toLowerCase());
    reason = `Manual review required: ${issues.join(', ')}.`;
  }

  return {
    status: approved ? 'completed' : 'manual_review',
    provider: 'gemini',
    model: input.model,
    ...(hasSelectedMethod ? { selectedPaymentMethod } : {}),
    detectedProvider,
    payerName,
    payerPhone,
    receiverName,
    receiverPhone,
    phoneMatchMode: phoneMatch.mode,
    amount,
    currency,
    transactionId,
    transactionDate,
    dateValidation,
    confidence,
    matches,
    approved,
    reason,
    processedAt: nowDate.toISOString(),
  };
}

export async function verifyPaymentScreenshotCore(
  config: GeminiOcrConfig,
  input: {
    imageBytes: Uint8Array;
    mimeType: string;
    expectedAmount: number;
    expectedCurrency?: string;
    selectedPaymentMethod?: PaymentMethodId | null;
    now?: Date;
  }
): Promise<PaymentOcrResult> {
  const model = resolveGeminiOcrModel(config.model);
  const apiKey = (config.apiKey || '').trim();
  const expectedName = normalizeReceiverName(config.expectedReceiverName);
  const expectedPhone = normalizeReceiverPhone(config.expectedReceiverPhone);
  const expectedAmount = parseOcrAmount(input.expectedAmount);
  const expectedCurrency = (input.expectedCurrency || 'MMK').trim().toUpperCase();
  const selectedPaymentMethod = input.selectedPaymentMethod ?? config.selectedPaymentMethod ?? null;

  if (!apiKey) return failedResult('Gemini API key is not configured.', model, selectedPaymentMethod);
  if (!expectedName || !expectedPhone) {
    return failedResult('Expected receiving account details are not configured.', model, selectedPaymentMethod);
  }
  if (expectedAmount === null || expectedAmount <= 0) {
    return failedResult('Expected payment amount is invalid.', model, selectedPaymentMethod);
  }
  if (!input.imageBytes || input.imageBytes.byteLength === 0) {
    return failedResult('Payment screenshot bytes are empty.', model, selectedPaymentMethod);
  }

  const candidateModels = getCandidateGeminiModels(model);
  const deadlineMs = Date.now() + GEMINI_TOTAL_BUDGET_MS;

  try {
    const base64 = bytesToBase64Pure(input.imageBytes);
    const contextLine = selectedPaymentMethod
      ? `Verification context: The customer selected ${PAYMENT_METHOD_META[selectedPaymentMethod].label} (${selectedPaymentMethod}). Do NOT assume the receipt matches — detect the actual provider strictly from the image.`
      : 'Identify which Myanmar payment provider issued the receipt strictly from the image.';
    const prompt = [
      'Read this Myanmar mobile wallet payment receipt carefully. Supported providers are KBZPay (KPay), WavePay (Wave Money), and AYA Pay.',
      contextLine,
      'Provider-specific hints:',
      '- KBZPay (KPay): blue branding/logo, "KBZPay", "Transaction No.", "Transfer To".',
      '- WavePay (Wave Money): yellow branding/logo, "WavePay" / "Wave Money", "Transaction ID" / "Ref ID", "Receiver" / "To".',
      '- AYA Pay: red branding/logo, "AYA Pay" / "AYAPay", "Transaction ID" / "Reference No.", "Beneficiary" / "To".',
      'detectedProvider: return "kbzpay", "wavepay", "ayapay", or "unknown" strictly based on clear receipt branding/text. If uncertain, return "unknown".',
      'Extract receiver information carefully and NEVER confuse sender/payer with receiver:',
      'receiverName: the name of the account that RECEIVED the money.',
      'receiverPhone: the exact phone number or account ID text of the account that RECEIVED the money, preserving any mask characters such as * if masked.',
      'payerName: the name of the sender/payer if clearly visible, otherwise null.',
      'payerPhone: the phone number of the sender/payer if clearly visible, otherwise null.',
      'amount: the exact transferred amount as an integer, without commas or currency symbols.',
      'currency: the currency shown on the receipt (for example MMK or Ks).',
      'transactionId: the transaction reference/number if clearly visible, otherwise null.',
      'transactionDate: the full transaction date AND time text exactly as shown (including AM/PM or timezone offset if visible), otherwise null.',
      'confidence: high, medium, or low based on whether detectedProvider, receiverName, receiverPhone, amount, currency, and transactionDate are ALL clearly readable.',
      'If a field is not clearly visible, return null for that field. Never guess or substitute sender details as receiver details.',
      'Return JSON only using exactly these keys:',
      '{"detectedProvider":"kbzpay"|"wavepay"|"ayapay"|"unknown","receiverName":string|null,"receiverPhone":string|null,"payerName":string|null,"payerPhone":string|null,"amount":number|null,"currency":string|null,"transactionId":string|null,"transactionDate":string|null,"confidence":"high"|"medium"|"low"}',
    ].join('\n');

    const requestBody = JSON.stringify({
      contents: [
        {
          parts: [
            { text: prompt },
            {
              inline_data: {
                mime_type: input.mimeType,
                data: base64,
              },
            },
          ],
        },
      ],
      generationConfig: {
        responseMimeType: 'application/json',
        temperature: 0,
      },
    });

    let activeModel = model;
    let lastHttpStatus: number | null = null;
    let lastRetryAfterHeader: string | null = null;
    let lastProviderErrorStatus: string | null = null;
    let lastProviderErrorMessage: string | null = null;
    let lastError: unknown = null;
    let response: Response | null = null;

    const extractProviderErrorMeta = async (
      res: Response
    ): Promise<{ status: string | null; message: string | null; retryAfter: string | null }> => {
      const retryAfter = res.headers.get('retry-after')?.trim() || null;
      let status: string | null = null;
      let message: string | null = null;
      try {
        const body = (await res.json()) as {
          error?: {
            status?: string;
            message?: string;
            details?: Array<{
              reason?: string;
              violations?: Array<{ quotaMetric?: string; quotaId?: string; description?: string }>;
            }>;
          };
        };
        if (typeof body?.error?.status === 'string') {
          status = body.error.status.trim().slice(0, 80);
        }
        const detailParts: string[] = [];
        if (Array.isArray(body?.error?.details)) {
          for (const d of body.error.details) {
            if (typeof d?.reason === 'string' && d.reason.trim()) {
              detailParts.push(d.reason.trim());
            }
            if (Array.isArray(d?.violations)) {
              for (const v of d.violations) {
                if (typeof v?.quotaId === 'string' && v.quotaId.trim()) {
                  detailParts.push(v.quotaId.trim());
                }
                if (typeof v?.quotaMetric === 'string' && v.quotaMetric.trim()) {
                  detailParts.push(v.quotaMetric.trim());
                }
              }
            }
          }
        }
        const rawMsg = [
          typeof body?.error?.message === 'string' ? body.error.message.trim() : '',
          detailParts.length > 0 ? `[${detailParts.slice(0, 4).join(', ')}]` : '',
        ]
          .filter(Boolean)
          .join(' ');
        if (rawMsg) {
          message = sanitizeOcrError(rawMsg, [apiKey]).slice(0, 260);
        }
      } catch {
        // Non-JSON error response body
      }
      return { status, message, retryAfter };
    };

    const withErrorMeta = (
      resObj: PaymentOcrResult,
      meta: {
        httpStatus?: number | null;
        retryAfter?: string | null;
        providerErrorStatus?: string | null;
        providerErrorMessage?: string | null;
      }
    ): PaymentOcrResult => ({
      ...resObj,
      httpStatus: meta.httpStatus ?? null,
      ...(meta.retryAfter ? { retryAfterHeader: meta.retryAfter } : {}),
      ...(meta.providerErrorStatus ? { providerErrorStatus: meta.providerErrorStatus } : {}),
      ...(meta.providerErrorMessage ? { providerErrorMessage: meta.providerErrorMessage } : {}),
    });

    outer: for (let mIdx = 0; mIdx < candidateModels.length; mIdx++) {
      const candidateModel = candidateModels[mIdx];
      const maxAttempts = mIdx === 0 ? 2 : 1;
      const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(candidateModel)}:generateContent`;

      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        const remainingMs = deadlineMs - Date.now();
        if (remainingMs <= 1000) {
          lastError = new Error('Gemini OCR request timed out.');
          break outer;
        }
        if (attempt > 0) {
          const waitMs = Math.min(600, Math.max(0, remainingMs - 1500));
          if (waitMs > 0) {
            await delay(waitMs);
          }
        }

        const attemptTimeoutMs = Math.max(
          1500,
          Math.min(GEMINI_ATTEMPT_TIMEOUT_MS, deadlineMs - Date.now())
        );

        try {
          const res = await fetch(geminiUrl, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'User-Agent': 'aistudio-build',
              'x-goog-api-key': apiKey,
            },
            body: requestBody,
            signal: AbortSignal.timeout(attemptTimeoutMs),
          });

          if (res.ok) {
            activeModel = candidateModel;
            response = res;
            break outer;
          }

          lastHttpStatus = res.status;
          activeModel = candidateModel;
          lastError = null;
          const errMeta = await extractProviderErrorMeta(res);
          lastRetryAfterHeader = errMeta.retryAfter;
          lastProviderErrorStatus = errMeta.status;
          lastProviderErrorMessage = errMeta.message;

          if (res.status === 429) {
            console.warn('[payment-ocr] Gemini request failed', {
              httpStatus: 429,
              model: candidateModel,
            });
            return withErrorMeta(
              failedResult(
                'Gemini API quota exceeded (HTTP 429). Manual review required.',
                candidateModel
              ),
              {
                httpStatus: 429,
                retryAfter: errMeta.retryAfter,
                providerErrorStatus: errMeta.status,
                providerErrorMessage: errMeta.message,
              }
            );
          }

          if (RETRYABLE_HTTP_STATUSES.has(res.status) && attempt + 1 < maxAttempts) {
            continue;
          }
          if (FALLBACK_HTTP_STATUSES.has(res.status) && mIdx + 1 < candidateModels.length) {
            break;
          }

          // Exhausted retries/fallbacks or hit non-retryable client error (e.g. 400, 401, 403)
          console.warn('[payment-ocr] Gemini request failed', {
            httpStatus: res.status,
            model: candidateModel,
            attemptedModels: candidateModels,
          });
          if (res.status === 503) {
            return withErrorMeta(
              failedResult(
                'Gemini API is temporarily unavailable (HTTP 503). Manual review required.',
                candidateModel
              ),
              {
                httpStatus: 503,
                retryAfter: errMeta.retryAfter,
                providerErrorStatus: errMeta.status,
                providerErrorMessage: errMeta.message,
              }
            );
          }
          return withErrorMeta(
            failedResult(`Gemini API returned HTTP ${res.status}.`, candidateModel),
            {
              httpStatus: res.status,
              retryAfter: errMeta.retryAfter,
              providerErrorStatus: errMeta.status,
              providerErrorMessage: errMeta.message,
            }
          );
        } catch (fetchErr) {
          lastError = fetchErr;
          lastHttpStatus = null;
          lastRetryAfterHeader = null;
          lastProviderErrorStatus = null;
          lastProviderErrorMessage = sanitizeOcrError(fetchErr, [apiKey]).slice(0, 220);
          activeModel = candidateModel;
          if (attempt + 1 < maxAttempts && deadlineMs - Date.now() > 2500) {
            continue;
          }
          if (mIdx + 1 < candidateModels.length && deadlineMs - Date.now() > 2500) {
            break;
          }
          break outer;
        }
      }
    }

    if (!response) {
      if (lastHttpStatus !== null) {
        console.warn('[payment-ocr] Gemini request failed', {
          httpStatus: lastHttpStatus,
          model: activeModel,
          attemptedModels: candidateModels,
        });
        if (lastHttpStatus === 503) {
          return withErrorMeta(
            failedResult(
              'Gemini API is temporarily unavailable (HTTP 503). Manual review required.',
              activeModel
            ),
            {
              httpStatus: 503,
              retryAfter: lastRetryAfterHeader,
              providerErrorStatus: lastProviderErrorStatus,
              providerErrorMessage: lastProviderErrorMessage,
            }
          );
        }
        return withErrorMeta(
          failedResult(`Gemini API returned HTTP ${lastHttpStatus}.`, activeModel),
          {
            httpStatus: lastHttpStatus,
            retryAfter: lastRetryAfterHeader,
            providerErrorStatus: lastProviderErrorStatus,
            providerErrorMessage: lastProviderErrorMessage,
          }
        );
      }
      throw lastError ?? new Error('OCR processing failed.');
    }

    const payload = (await response.json()) as {
      candidates?: Array<{
        content?: {
          parts?: Array<{ text?: string }>;
        };
      }>;
    };

    const responseText = payload.candidates?.[0]?.content?.parts
      ?.map((part) => part.text || '')
      .join('')
      .trim();

    if (!responseText) {
      return failedResult('Gemini returned an empty OCR response.', activeModel);
    }

    const extracted = parseGeminiJson(responseText);
    if (!extracted) {
      return failedResult('Gemini returned an unreadable OCR response.', activeModel);
    }

    return evaluateExtractedOcrFields({
      extracted,
      expectedName,
      expectedPhone,
      expectedAmount,
      expectedCurrency,
      selectedPaymentMethod,
      model: activeModel,
      now: input.now,
    });
  } catch (error) {
    const safeMsg = sanitizeOcrError(error, [apiKey]);
    console.warn('[payment-ocr] OCR processing failed', {
      model,
      error: safeMsg,
    });
    const isTimeout = /timed\s*out|timeout|abort/i.test(safeMsg);
    return {
      ...failedResult(
        isTimeout
          ? 'Gemini OCR request timed out. Manual review required.'
          : 'OCR processing failed.',
        model
      ),
      httpStatus: null,
      providerErrorStatus: isTimeout ? 'TIMEOUT' : 'NETWORK_ERROR',
      providerErrorMessage: safeMsg.slice(0, 220),
    };
  }
}
