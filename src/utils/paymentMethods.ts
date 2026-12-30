export const PAYMENT_METHOD_IDS = ['kbzpay', 'wavepay', 'ayapay'] as const;

export type PaymentMethodId = (typeof PAYMENT_METHOD_IDS)[number];

export interface PaymentMethodMeta {
  id: PaymentMethodId;
  label: string;
  shortLabel: string;
  accentColor: string;
  badgeBgClass: string;
  badgeTextClass: string;
  selectedBorderClass: string;
  selectedBgClass: string;
}

export const PAYMENT_METHOD_META: Record<PaymentMethodId, PaymentMethodMeta> = {
  kbzpay: {
    id: 'kbzpay',
    label: 'KBZPay',
    shortLabel: 'KPay',
    accentColor: '#0056A3',
    badgeBgClass: 'bg-blue-100 dark:bg-blue-950/60',
    badgeTextClass: 'text-blue-800 dark:text-blue-200',
    selectedBorderClass: 'border-blue-600 dark:border-blue-400 ring-2 ring-blue-500/25',
    selectedBgClass: 'bg-blue-50/70 dark:bg-blue-950/35',
  },
  wavepay: {
    id: 'wavepay',
    label: 'WavePay',
    shortLabel: 'Wave',
    accentColor: '#D4A017',
    badgeBgClass: 'bg-amber-100 dark:bg-amber-950/60',
    badgeTextClass: 'text-amber-800 dark:text-amber-200',
    selectedBorderClass: 'border-amber-500 dark:border-amber-400 ring-2 ring-amber-500/25',
    selectedBgClass: 'bg-amber-50/70 dark:bg-amber-950/35',
  },
  ayapay: {
    id: 'ayapay',
    label: 'AYA Pay',
    shortLabel: 'AYA',
    accentColor: '#C8102E',
    badgeBgClass: 'bg-rose-100 dark:bg-rose-950/60',
    badgeTextClass: 'text-rose-800 dark:text-rose-200',
    selectedBorderClass: 'border-rose-600 dark:border-rose-400 ring-2 ring-rose-500/25',
    selectedBgClass: 'bg-rose-50/70 dark:bg-rose-950/35',
  },
};

export interface PaymentMethodConfig {
  enabled: boolean;
  qrImageUrl: string;
  qrImageFileId?: string;
  accountName: string;
  accountNumber: string;
  instructions: string;
}

export type PaymentMethodsMap = Record<PaymentMethodId, PaymentMethodConfig>;

export interface PublicPaymentMethodItem {
  id: PaymentMethodId;
  label: string;
  qrImageUrl: string;
  accountName: string;
  accountNumber: string;
  instructions: string;
}

export interface PaymentConfigLike {
  methodName?: string;
  accountNumber?: string;
  accountHolderName?: string;
  qrImageUrl?: string;
  instructions?: string;
  methods?: Partial<Record<PaymentMethodId, Partial<PaymentMethodConfig>>>;
}

export const PAYMENT_METHOD_LIMITS = {
  qrImageUrl: 600,
  qrImageFileId: 160,
  accountName: 120,
  accountNumber: 120,
  instructions: 1500,
} as const;

export const MAX_PAYMENT_QR_BYTES = 5 * 1024 * 1024;
export const ALLOWED_PAYMENT_QR_MIMES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
]);

export function createEmptyPaymentMethodConfig(enabled = false): PaymentMethodConfig {
  return {
    enabled,
    qrImageUrl: '',
    accountName: '',
    accountNumber: '',
    instructions: '',
  };
}

export function createEmptyPaymentMethodsMap(): PaymentMethodsMap {
  return {
    kbzpay: createEmptyPaymentMethodConfig(false),
    wavepay: createEmptyPaymentMethodConfig(false),
    ayapay: createEmptyPaymentMethodConfig(false),
  };
}

export function isValidPaymentMethodId(value: unknown): value is PaymentMethodId {
  return (
    typeof value === 'string' &&
    (PAYMENT_METHOD_IDS as readonly string[]).includes(value)
  );
}

/**
 * Normalizes provider names/aliases to a canonical PaymentMethodId, or null if unrecognized.
 * Intended for OCR output normalization and legacy migration — NOT for bypassing strict
 * server-side enum validation on new payment submissions.
 */
export function normalizePaymentMethodId(value: unknown): PaymentMethodId | null {
  if (typeof value !== 'string') return null;
  const compact = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');
  if (!compact) return null;
  if (compact === 'kbzpay' || compact === 'kpay' || compact === 'kbz') {
    return 'kbzpay';
  }
  if (compact === 'wavepay' || compact === 'wave' || compact === 'wavemoney') {
    return 'wavepay';
  }
  if (compact === 'ayapay' || compact === 'aya') {
    return 'ayapay';
  }
  return null;
}

/**
 * Strict submission validator: accepts only canonical provider IDs (case-insensitive trimmed).
 * Rejects free text, aliases, or unknown providers.
 */
export function parseSubmittedPaymentMethodId(value: unknown): PaymentMethodId | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().toLowerCase();
  return isValidPaymentMethodId(trimmed) ? trimmed : null;
}

/**
 * Returns human-readable display label for a normalized payment method ID,
 * while preserving historical free-text labels unchanged.
 */
export function getPaymentMethodLabel(value: unknown): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed) return '';
  const lower = trimmed.toLowerCase();
  if (isValidPaymentMethodId(lower)) {
    return PAYMENT_METHOD_META[lower].label;
  }
  return trimmed;
}

export function sanitizePaymentQrUrl(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.length > PAYMENT_METHOD_LIMITS.qrImageUrl) return '';
  if (trimmed.startsWith('/uploads/')) return trimmed;
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        return trimmed;
      }
    } catch {
      return '';
    }
  }
  return '';
}

function sanitizeSingleMethod(raw: unknown): PaymentMethodConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return createEmptyPaymentMethodConfig(false);
  }
  const obj = raw as Record<string, unknown>;
  const fileId =
    typeof obj.qrImageFileId === 'string'
      ? obj.qrImageFileId.trim().slice(0, PAYMENT_METHOD_LIMITS.qrImageFileId)
      : '';
  const result: PaymentMethodConfig = {
    enabled: obj.enabled === true,
    qrImageUrl: sanitizePaymentQrUrl(obj.qrImageUrl),
    accountName:
      typeof obj.accountName === 'string'
        ? obj.accountName.trim().slice(0, PAYMENT_METHOD_LIMITS.accountName)
        : '',
    accountNumber:
      typeof obj.accountNumber === 'string'
        ? obj.accountNumber.trim().slice(0, PAYMENT_METHOD_LIMITS.accountNumber)
        : '',
    instructions:
      typeof obj.instructions === 'string'
        ? obj.instructions.trim().slice(0, PAYMENT_METHOD_LIMITS.instructions)
        : '',
  };
  if (fileId && result.qrImageUrl) {
    result.qrImageFileId = fileId;
  }
  return result;
}

/**
 * Resolves a PaymentConfig (legacy or multi-method) into a normalized PaymentMethodsMap
 * without inventing any fake account details or QR codes.
 * If `raw.methods` is absent, legacy single-method config is mapped ONLY to the matching
 * provider if `methodName` clearly identifies KBZPay, WavePay, or AYA Pay.
 */
export function resolvePaymentMethodsMap(
  raw?: PaymentConfigLike | null
): PaymentMethodsMap {
  const map = createEmptyPaymentMethodsMap();
  if (!raw || typeof raw !== 'object') {
    return map;
  }

  if (raw.methods && typeof raw.methods === 'object' && !Array.isArray(raw.methods)) {
    for (const id of PAYMENT_METHOD_IDS) {
      map[id] = sanitizeSingleMethod(raw.methods[id]);
    }
    return map;
  }

  // Backward-compatible read fallback for legacy single-method siteSettings documents.
  const legacyName = typeof raw.methodName === 'string' ? raw.methodName.trim() : '';
  const legacyAccountName =
    typeof raw.accountHolderName === 'string' ? raw.accountHolderName.trim() : '';
  const legacyAccountNumber =
    typeof raw.accountNumber === 'string' ? raw.accountNumber.trim() : '';
  const legacyQr = sanitizePaymentQrUrl(raw.qrImageUrl);
  const legacyInstructions =
    typeof raw.instructions === 'string' ? raw.instructions.trim() : '';
  const hasAnyLegacy = Boolean(
    legacyName || legacyAccountName || legacyAccountNumber || legacyQr || legacyInstructions
  );
  if (hasAnyLegacy) {
    const matched = normalizePaymentMethodId(legacyName);
    if (matched) {
      map[matched] = {
        enabled: true,
        qrImageUrl: legacyQr,
        accountName: legacyAccountName.slice(0, PAYMENT_METHOD_LIMITS.accountName),
        accountNumber: legacyAccountNumber.slice(0, PAYMENT_METHOD_LIMITS.accountNumber),
        instructions: legacyInstructions.slice(0, PAYMENT_METHOD_LIMITS.instructions),
      };
    }
  }
  return map;
}

export function getEnabledPaymentMethods(
  raw?: PaymentConfigLike | null
): PublicPaymentMethodItem[] {
  const map = resolvePaymentMethodsMap(raw);
  const enabled: PublicPaymentMethodItem[] = [];
  for (const id of PAYMENT_METHOD_IDS) {
    const cfg = map[id];
    if (cfg.enabled) {
      enabled.push({
        id,
        label: PAYMENT_METHOD_META[id].label,
        qrImageUrl: cfg.qrImageUrl,
        accountName: cfg.accountName,
        accountNumber: cfg.accountNumber,
        instructions: cfg.instructions,
      });
    }
  }
  return enabled;
}

/**
 * Strict validator for admin PUT /api/admin/payment-methods/:methodId payloads.
 */
export function validateAdminPaymentMethodPatch(
  raw: unknown
): { ok: true; value: PaymentMethodConfig } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'Payment method configuration must be an object.' };
  }
  const obj = raw as Record<string, unknown>;
  if (typeof obj.enabled !== 'boolean') {
    return { ok: false, error: 'Field "enabled" must be a boolean.' };
  }

  const rawQr = obj.qrImageUrl === undefined || obj.qrImageUrl === null ? '' : obj.qrImageUrl;
  if (typeof rawQr !== 'string') {
    return { ok: false, error: 'Field "qrImageUrl" must be a string.' };
  }
  const qrTrimmed = rawQr.trim();
  if (qrTrimmed.length > PAYMENT_METHOD_LIMITS.qrImageUrl) {
    return {
      ok: false,
      error: `QR image URL exceeds maximum length of ${PAYMENT_METHOD_LIMITS.qrImageUrl} characters.`,
    };
  }
  const safeQr = qrTrimmed ? sanitizePaymentQrUrl(qrTrimmed) : '';
  if (qrTrimmed && !safeQr) {
    return { ok: false, error: 'QR image URL must be a valid HTTP(S) or /uploads/ URL.' };
  }

  const rawAccountName =
    obj.accountName === undefined || obj.accountName === null ? '' : obj.accountName;
  if (typeof rawAccountName !== 'string') {
    return { ok: false, error: 'Field "accountName" must be a string.' };
  }
  const accountName = rawAccountName.trim();
  if (accountName.length > PAYMENT_METHOD_LIMITS.accountName) {
    return {
      ok: false,
      error: `Account holder name exceeds maximum length of ${PAYMENT_METHOD_LIMITS.accountName} characters.`,
    };
  }

  const rawAccountNumber =
    obj.accountNumber === undefined || obj.accountNumber === null ? '' : obj.accountNumber;
  if (typeof rawAccountNumber !== 'string') {
    return { ok: false, error: 'Field "accountNumber" must be a string.' };
  }
  const accountNumber = rawAccountNumber.trim();
  if (accountNumber.length > PAYMENT_METHOD_LIMITS.accountNumber) {
    return {
      ok: false,
      error: `Account number exceeds maximum length of ${PAYMENT_METHOD_LIMITS.accountNumber} characters.`,
    };
  }

  const rawInstructions =
    obj.instructions === undefined || obj.instructions === null ? '' : obj.instructions;
  if (typeof rawInstructions !== 'string') {
    return { ok: false, error: 'Field "instructions" must be a string.' };
  }
  const instructions = rawInstructions.trim();
  if (instructions.length > PAYMENT_METHOD_LIMITS.instructions) {
    return {
      ok: false,
      error: `Payment instructions exceed maximum length of ${PAYMENT_METHOD_LIMITS.instructions} characters.`,
    };
  }

  const rawFileId =
    obj.qrImageFileId === undefined || obj.qrImageFileId === null ? '' : obj.qrImageFileId;
  if (typeof rawFileId !== 'string') {
    return { ok: false, error: 'Field "qrImageFileId" must be a string.' };
  }
  const qrImageFileId = rawFileId.trim();
  if (qrImageFileId && !/^[a-zA-Z0-9_-]{1,160}$/.test(qrImageFileId)) {
    return { ok: false, error: 'Invalid QR image file identifier.' };
  }

  const value: PaymentMethodConfig = {
    enabled: obj.enabled,
    qrImageUrl: safeQr,
    accountName,
    accountNumber,
    instructions,
  };
  if (safeQr && qrImageFileId) {
    value.qrImageFileId = qrImageFileId;
  }

  return { ok: true, value };
}

/**
 * Strips internal metadata (such as ImageKit file IDs) before exposing payment methods publicly.
 */
export function stripPrivatePaymentConfigFields(
  raw?: PaymentConfigLike | null
): {
  methods: PublicPaymentMethodItem[];
} {
  return {
    methods: getEnabledPaymentMethods(raw),
  };
}
