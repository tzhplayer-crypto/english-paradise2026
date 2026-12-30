import type { WorkerEnv } from './types.ts';
import type { PaymentMethodId } from '../src/utils/paymentMethods.ts';
import {
  resolveGeminiOcrModel,
  verifyPaymentScreenshotCore,
  type PaymentOcrResult,
} from './paymentOcrCore.ts';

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
} from './paymentOcrCore.ts';

export function getGeminiOcrModel(env: WorkerEnv): string {
  return resolveGeminiOcrModel(env.GEMINI_OCR_MODEL);
}

export function isGeminiOcrAutoApprovalEnabled(env: WorkerEnv): boolean {
  return (env.GEMINI_OCR_AUTO_APPROVAL_ENABLED || '').trim().toLowerCase() === 'true';
}

export function getGeminiOcrConfigStatus(env: WorkerEnv) {
  return {
    apiKeyConfigured: Boolean((env.GEMINI_API_KEY || '').trim()),
    autoApprovalEnabled: isGeminiOcrAutoApprovalEnabled(env),
    expectedReceiverNameConfigured: Boolean((env.CFO_EXPECTED_RECEIVER_NAME || '').trim()),
    expectedReceiverPhoneConfigured: Boolean((env.CFO_EXPECTED_RECEIVER_PHONE || '').trim()),
    model: getGeminiOcrModel(env),
  };
}

export async function verifyPaymentScreenshotWithGemini(
  env: WorkerEnv,
  input: {
    imageBytes: Uint8Array;
    mimeType: string;
    expectedAmount: number;
    expectedCurrency?: string;
    selectedPaymentMethod?: PaymentMethodId | null;
    expectedReceiverName?: string;
    expectedReceiverPhone?: string;
    now?: Date;
  }
): Promise<PaymentOcrResult> {
  return verifyPaymentScreenshotCore(
    {
      apiKey: (env.GEMINI_API_KEY || '').trim(),
      expectedReceiverName:
        (input.expectedReceiverName || '').trim() || env.CFO_EXPECTED_RECEIVER_NAME || '',
      expectedReceiverPhone:
        (input.expectedReceiverPhone || '').trim() || env.CFO_EXPECTED_RECEIVER_PHONE || '',
      selectedPaymentMethod: input.selectedPaymentMethod ?? null,
      model: getGeminiOcrModel(env),
    },
    input
  );
}
