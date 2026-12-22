import type { WorkerEnv } from './types.ts';

export type PaymentOcrConfidence = 'high' | 'medium' | 'low';

export interface PaymentOcrResult {
  status: 'completed' | 'manual_review' | 'failed';
  provider: 'gemini';
  model: string;
  receiverName: string | null;
  receiverPhone: string | null;
  amount: number | null;
  currency: string | null;
  confidence: PaymentOcrConfidence;
  matches: {
    receiverName: boolean;
    receiverPhone: boolean;
    amount: boolean;
  };
  approved: boolean;
  reason: string;
  processedAt: string;
}

const GEMINI_MODEL = 'gemini-3.5-flash';
const GEMINI_URL =
  `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`;

function normalizeDigits(value: string): string {
  const myanmar = '၀၁၂၃၄၅၆၇၈၉';
  const fullwidth = '０１２３４５６７８９';

  return value
    .replace(/[၀-၉]/g, (digit) => String(myanmar.indexOf(digit)))
    .replace(/[０-９]/g, (digit) => String(fullwidth.indexOf(digit)));
}

function normalizeName(value: unknown): string {
  if (typeof value !== 'string') return '';

  return normalizeDigits(value)
    .normalize('NFKC')
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

function normalizePhone(value: unknown): string {
  if (typeof value !== 'string' && typeof value !== 'number') return '';

  let phone = normalizeDigits(String(value)).replace(/\D/g, '');

  if (phone.startsWith('0095')) {
    phone = `0${phone.slice(4)}`;
  } else if (phone.startsWith('95')) {
    phone = `0${phone.slice(2)}`;
  }

  return phone;
}

function parseAmount(value: unknown): number | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;

  const normalized = normalizeDigits(String(value));
  const digits = normalized.replace(/[^\d]/g, '');

  if (!digits) return null;

  const amount = Number(digits);
  return Number.isSafeInteger(amount) ? amount : null;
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

function failedResult(reason: string): PaymentOcrResult {
  return {
    status: 'failed',
    provider: 'gemini',
    model: GEMINI_MODEL,
    receiverName: null,
    receiverPhone: null,
    amount: null,
    currency: null,
    confidence: 'low',
    matches: {
      receiverName: false,
      receiverPhone: false,
      amount: false,
    },
    approved: false,
    reason,
    processedAt: new Date().toISOString(),
  };
}

export async function verifyPaymentScreenshotWithGemini(
  env: WorkerEnv,
  input: {
    imageBytes: Uint8Array;
    mimeType: string;
    expectedAmount: number;
  }
): Promise<PaymentOcrResult> {
  const apiKey = env.GEMINI_API_KEY?.trim();
  const expectedName = normalizeName(env.CFO_EXPECTED_RECEIVER_NAME);
  const expectedPhone = normalizePhone(env.CFO_EXPECTED_RECEIVER_PHONE);
  const expectedAmount = parseAmount(input.expectedAmount);

  if (!apiKey) return failedResult('Gemini API key is not configured.');
  if (!expectedName || !expectedPhone) {
    return failedResult('Expected receiving account details are not configured.');
  }
  if (expectedAmount === null || expectedAmount <= 0) {
    return failedResult('Expected payment amount is invalid.');
  }

  try {
    const base64 = bytesToBase64Local(input.imageBytes);

    const prompt = [
      'Read this Myanmar KPay payment receipt carefully.',
      'Extract ONLY the RECEIVING account information, not the sender or payer information.',
      'receiverName: the name of the account that RECEIVED the money.',
      'receiverPhone: the phone number of the account that RECEIVED the money.',
      'amount: the exact transferred amount as an integer, without commas or currency symbols.',
      'currency: the currency shown on the receipt.',
      'confidence: high, medium, or low based on whether all three fields are clearly readable.',
      'If a field is not clearly visible, return null for that field.',
      'Never guess, infer, or substitute the sender name or sender phone.',
      'Return JSON only using exactly these keys:',
      '{"receiverName":string|null,"receiverPhone":string|null,"amount":number|null,"currency":string|null,"confidence":"high"|"medium"|"low"}',
    ].join('\n');

    const response = await fetch(GEMINI_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify({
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
      }),
    });

    if (!response.ok) {
      console.warn('[payment-ocr] Gemini request failed', {
        httpStatus: response.status,
      });
      return failedResult(`Gemini API returned HTTP ${response.status}.`);
    }

    const payload = await response.json() as {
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
      return failedResult('Gemini returned an empty OCR response.');
    }

    const extracted = parseGeminiJson(responseText);
    if (!extracted) {
      return failedResult('Gemini returned an unreadable OCR response.');
    }

    const receiverName =
      typeof extracted.receiverName === 'string'
        ? extracted.receiverName.trim().slice(0, 120)
        : null;

    const receiverPhone =
      typeof extracted.receiverPhone === 'string'
        ? extracted.receiverPhone.trim().slice(0, 40)
        : null;

    const amount = parseAmount(extracted.amount);
    const currency =
      typeof extracted.currency === 'string'
        ? extracted.currency.trim().slice(0, 16).toUpperCase()
        : null;

    const confidenceValue = String(extracted.confidence || '').toLowerCase();
    const confidence: PaymentOcrConfidence =
      confidenceValue === 'high' ||
      confidenceValue === 'medium' ||
      confidenceValue === 'low'
        ? confidenceValue
        : 'low';

    const matches = {
      receiverName:
        !!receiverName &&
        normalizeName(receiverName) === expectedName,
      receiverPhone:
        !!receiverPhone &&
        normalizePhone(receiverPhone) === expectedPhone,
      amount: amount !== null && amount === expectedAmount,
    };

    const approved =
      confidence === 'high' &&
      matches.receiverName &&
      matches.receiverPhone &&
      matches.amount;

    return {
      status: approved ? 'completed' : 'manual_review',
      provider: 'gemini',
      model: GEMINI_MODEL,
      receiverName,
      receiverPhone,
      amount,
      currency,
      confidence,
      matches,
      approved,
      reason: approved
        ? 'Receiver name, receiver phone, and payment amount matched.'
        : 'OCR fields did not all match the configured receiving account and selected plan.',
      processedAt: new Date().toISOString(),
    };
  } catch (error) {
    console.warn('[payment-ocr] OCR processing failed', {
      error: error instanceof Error ? error.message.slice(0, 200) : 'Unknown error',
    });
    return failedResult('OCR processing failed.');
  }
}

function bytesToBase64Local(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = '';

  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }

  return btoa(binary);
}


