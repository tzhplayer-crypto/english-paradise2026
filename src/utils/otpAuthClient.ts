import { apiFetch, resolveApiUrl } from './apiClient';
import { detectDeviceMetadata } from './deviceSessionClient';

export interface OtpServiceStatus {
  provider: 'gmail-api';
  emailDeliveryReady: boolean;
  accountCreationReady: boolean;
}

export type RequestOtpResult =
  | {
      ok: true;
      challengeId: string;
      maskedEmail: string;
      expiresInSeconds: number;
      resendCooldownSeconds: number;
    }
  | {
      ok: false;
      code: string;
      error: string;
      retryAfterSeconds?: number;
      httpStatus: number;
    };

export type VerifyOtpResult =
  | {
      ok: true;
      uid: string;
      email: string;
      displayName: string;
      emailVerified: true;
      deviceSessionId?: string;
      customToken?: string;
    }
  | {
      ok: false;
      code: string;
      error: string;
      attemptsRemaining?: number;
      retryAfterSeconds?: number;
      httpStatus: number;
    };

function generateTempDeviceSessionId(): string {
  const bytes = new Uint8Array(18);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return `ds_${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

export function isGmailAddress(email: string): boolean {
  const trimmed = (email || '').trim().toLowerCase();
  const parts = trimmed.split('@');
  if (parts.length !== 2) return false;
  const [local, domain] = parts;
  if (!local || (domain !== 'gmail.com' && domain !== 'googlemail.com')) return false;
  if (local.includes('..')) return false;
  return /^[a-z0-9](?:[a-z0-9._+-]{0,62}[a-z0-9])?$/.test(local);
}

export async function fetchOtpServiceStatus(): Promise<OtpServiceStatus | null> {
  try {
    const res = await apiFetch(resolveApiUrl('/api/auth/otp/status'));
    if (!res.ok) return null;
    const data = (await res.json().catch(() => null)) as Partial<OtpServiceStatus> | null;
    if (!data) return null;
    return {
      provider: 'gmail-api',
      emailDeliveryReady: Boolean(data.emailDeliveryReady),
      accountCreationReady: Boolean(data.accountCreationReady),
    };
  } catch {
    return null;
  }
}

export async function requestRegistrationOtp(params: {
  email: string;
  language: 'en' | 'my';
}): Promise<RequestOtpResult> {
  const res = await apiFetch(resolveApiUrl('/api/auth/otp/request'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: params.email.trim().toLowerCase(),
      language: params.language,
    }),
  });
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    challengeId?: string;
    maskedEmail?: string;
    expiresInSeconds?: number;
    resendCooldownSeconds?: number;
    code?: string;
    error?: string;
    retryAfterSeconds?: number;
  };

  if (res.ok && data.ok && data.challengeId) {
    return {
      ok: true,
      challengeId: data.challengeId,
      maskedEmail: data.maskedEmail || params.email.trim().toLowerCase(),
      expiresInSeconds: Number(data.expiresInSeconds || 300),
      resendCooldownSeconds: Number(data.resendCooldownSeconds || 60),
    };
  }

  return {
    ok: false,
    code: data.code || `HTTP_${res.status}`,
    error: data.error || 'Unable to send verification code. Please try again.',
    ...(typeof data.retryAfterSeconds === 'number'
      ? { retryAfterSeconds: data.retryAfterSeconds }
      : {}),
    httpStatus: res.status,
  };
}

export async function verifyRegistrationOtpAndCreateAccount(params: {
  challengeId: string;
  email: string;
  otp: string;
  displayName: string;
  password: string;
}): Promise<VerifyOtpResult> {
  const deviceSessionId = generateTempDeviceSessionId();
  const meta = detectDeviceMetadata();

  const res = await apiFetch(resolveApiUrl('/api/auth/otp/verify'), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Device-Session-Id': deviceSessionId,
    },
    body: JSON.stringify({
      challengeId: params.challengeId,
      email: params.email.trim().toLowerCase(),
      otp: params.otp.trim(),
      displayName: params.displayName.trim(),
      password: params.password,
      deviceSessionId,
      ...meta,
    }),
  });

  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    uid?: string;
    email?: string;
    displayName?: string;
    emailVerified?: boolean;
    deviceSessionId?: string;
    customToken?: string;
    code?: string;
    error?: string;
    attemptsRemaining?: number;
    retryAfterSeconds?: number;
  };

  if (
    res.ok &&
    data.ok &&
    data.uid &&
    data.email &&
    data.deviceSessionId &&
    data.customToken
  ) {
    return {
      ok: true,
      uid: data.uid,
      email: data.email,
      displayName: data.displayName || params.displayName.trim(),
      emailVerified: true,
      deviceSessionId: data.deviceSessionId,
      customToken: data.customToken,
    };
  }

  return {
    ok: false,
    code: data.code || (res.ok ? 'INCOMPLETE_REGISTRATION_RESPONSE' : `HTTP_${res.status}`),
    error:
      data.error ||
      (res.ok
        ? 'Account setup returned an incomplete session response. Please try again.'
        : 'Unable to verify code. Please try again.'),
    ...(typeof data.attemptsRemaining === 'number'
      ? { attemptsRemaining: data.attemptsRemaining }
      : {}),
    ...(typeof data.retryAfterSeconds === 'number'
      ? { retryAfterSeconds: data.retryAfterSeconds }
      : {}),
    httpStatus: res.ok ? 502 : res.status,
  };
}
