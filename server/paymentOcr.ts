import type { PaymentMethodId } from '../src/utils/paymentMethods.ts';
import {
  resolveGeminiOcrModel,
  verifyPaymentScreenshotCore,
  type PaymentOcrResult,
} from '../worker/paymentOcrCore.ts';

export {
  DEFAULT_GEMINI_MODEL,
  evaluateExtractedOcrFields,
  isCurrencyCompatible,
  matchReceiverPhone,
  normalizeReceiverName,
  normalizeReceiverPhone,
  parseOcrAmount,
  resolveGeminiOcrModel,
  sanitizeOcrError,
  validatePaymentDate,
  type GeminiOcrConfig,
  type PaymentDateValidation,
  type PaymentDateValidationStatus,
  type PaymentOcrConfidence,
  type PaymentOcrDetectedProvider,
  type PaymentOcrResult,
  type PhoneMatchMode,
} from '../worker/paymentOcrCore.ts';

export function getGeminiOcrModel(): string {
  return resolveGeminiOcrModel(process.env.GEMINI_OCR_MODEL);
}

export function isGeminiOcrAutoApprovalEnabled(): boolean {
  return (process.env.GEMINI_OCR_AUTO_APPROVAL_ENABLED || '').trim().toLowerCase() === 'true';
}

export function getGeminiOcrConfigStatus() {
  return {
    apiKeyConfigured: Boolean((process.env.GEMINI_API_KEY || '').trim()),
    autoApprovalEnabled: isGeminiOcrAutoApprovalEnabled(),
    expectedReceiverNameConfigured: Boolean((process.env.CFO_EXPECTED_RECEIVER_NAME || '').trim()),
    expectedReceiverPhoneConfigured: Boolean((process.env.CFO_EXPECTED_RECEIVER_PHONE || '').trim()),
    model: getGeminiOcrModel(),
  };
}

export async function verifyPaymentScreenshotWithGemini(input: {
  imageBytes: Uint8Array | Buffer;
  mimeType: string;
  expectedAmount: number;
  expectedCurrency?: string;
  selectedPaymentMethod?: PaymentMethodId | null;
  expectedReceiverName?: string;
  expectedReceiverPhone?: string;
  now?: Date;
}): Promise<PaymentOcrResult> {
  return verifyPaymentScreenshotCore(
    {
      apiKey: (process.env.GEMINI_API_KEY || '').trim(),
      expectedReceiverName:
        (input.expectedReceiverName || '').trim() || process.env.CFO_EXPECTED_RECEIVER_NAME || '',
      expectedReceiverPhone:
        (input.expectedReceiverPhone || '').trim() || process.env.CFO_EXPECTED_RECEIVER_PHONE || '',
      selectedPaymentMethod: input.selectedPaymentMethod ?? null,
      model: getGeminiOcrModel(),
    },
    input
  );
}
