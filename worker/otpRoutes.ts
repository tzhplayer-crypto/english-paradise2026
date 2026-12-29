import type { Context, Hono } from 'hono';
import {
  getWorkerAdminEmail,
  HttpError,
  type VerifiedFirebaseCaller,
  type WorkerEnv,
} from './types.ts';
import {
  escapeHtml,
  randomHex,
  sha256HexString,
} from './paymentValidation.ts';
import {
  getGmailConfigDiagnostics,
  sendEmailViaGmailApi,
} from './gmail.ts';
import {
  createFirebaseAuthUserVerified,
  deleteFirebaseAuthUser,
  hasServiceAccountSecret,
  lookupFirebaseUserByEmail,
  mintFirebaseCustomToken,
} from './firebaseAuth.ts';
import {
  issueOtpChallengeAtomic,
  registerDeviceSessionAtomic,
  revokeDeviceSessionAtomic,
  rollbackOtpChallengeAtomic,
  verifyOtpChallengeAtomic,
} from './stateClient.ts';
import {
  sanitizeDeviceMeta,
  sanitizeDeviceSessionId,
  syncDeviceSessionToFirestore,
} from './deviceSessionRoutes.ts';

type OtpHonoApp = Hono<{
  Bindings: WorkerEnv;
  Variables: { verifiedCaller: VerifiedFirebaseCaller };
}>;

type OtpContext = Context<{
  Bindings: WorkerEnv;
  Variables: { verifiedCaller: VerifiedFirebaseCaller };
}>;

export const OTP_PURPOSE_REGISTER = 'register';
export const OTP_TTL_MS = 5 * 60 * 1000;
export const OTP_RESEND_COOLDOWN_MS = 60 * 1000;
export const OTP_MAX_ATTEMPTS = 5;

const GMAIL_DOMAIN_RE = /^(gmail\.com|googlemail\.com)$/;
const LOCAL_PART_RE = /^[a-z0-9](?:[a-z0-9._+-]{0,62}[a-z0-9])?$/;
const OTP_CODE_RE = /^\d{6}$/;

export interface NormalizedGmail {
  deliveryEmail: string;
  canonicalEmail: string;
  maskedEmail: string;
}

/**
 * Normalizes and validates a Gmail address.
 * - Rejects non-Gmail domains, control chars, malformed syntax, and excessive length.
 * - Strips dots and `+tag` aliases and maps `@googlemail.com` -> `@gmail.com` for
 *   canonical rate-limiting, cooldown, challenge invalidation, and duplicate prevention.
 */
export function normalizeAndValidateGmail(raw: unknown): NormalizedGmail | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().toLowerCase();
  if (!cleaned || cleaned.length > 254 || /[\r\n\0\s]/.test(cleaned)) return null;

  const atParts = cleaned.split('@');
  if (atParts.length !== 2) return null;
  const [localPart, domain] = atParts;
  if (!localPart || !domain || !GMAIL_DOMAIN_RE.test(domain)) return null;
  if (!LOCAL_PART_RE.test(localPart) || localPart.includes('..')) return null;

  const plusIdx = localPart.indexOf('+');
  const baseLocal = (plusIdx >= 0 ? localPart.slice(0, plusIdx) : localPart).replace(/\./g, '');
  if (!baseLocal || baseLocal.length > 64) return null;

  const deliveryEmail = cleaned;
  const canonicalEmail = `${baseLocal}@gmail.com`;
  const visiblePrefix =
    baseLocal.length <= 2 ? baseLocal.slice(0, 1) : baseLocal.slice(0, 2);
  const maskedEmail = `${visiblePrefix}${'*'.repeat(Math.max(2, Math.min(6, baseLocal.length - visiblePrefix.length)))}@gmail.com`;

  return { deliveryEmail, canonicalEmail, maskedEmail };
}

/**
 * Generates a cryptographically secure 6-digit numeric OTP using rejection sampling
 * so every value 000000-999999 is strictly uniform (zero modulo bias).
 */
export function generateSecureSixDigitOtp(): string {
  const MAX_UINT32_UNBIASED = 4_294_000_000;
  const buf = new Uint32Array(1);
  while (true) {
    crypto.getRandomValues(buf);
    if (buf[0] < MAX_UINT32_UNBIASED) {
      return String(buf[0] % 1_000_000).padStart(6, '0');
    }
  }
}

export function generateOtpChallengeId(): string {
  return `otpc_${randomHex(16)}`;
}

export function generateOtpSalt(): string {
  return randomHex(16);
}

export async function hashOtpCode(params: {
  salt: string;
  challengeId: string;
  canonicalEmail: string;
  purpose: string;
  otp: string;
}): Promise<string> {
  return sha256HexString(
    `${params.salt}:${params.challengeId}:${params.canonicalEmail}:${params.purpose}:${params.otp}`
  );
}

function getRequestClientIp(c: OtpContext): string {
  const cfIp = (c.req.header('cf-connecting-ip') || '').trim();
  if (cfIp) return cfIp.slice(0, 80);
  const fwd = (c.req.header('x-forwarded-for') || '').split(',')[0]?.trim();
  if (fwd) return fwd.slice(0, 80);
  return 'unknown';
}

function buildOtpEmailContent(params: { otp: string; expiresMinutes: number; language: 'en' | 'my' }) {
  const { otp, expiresMinutes, language } = params;
  const isMy = language === 'my';
  const subject = isMy
    ? 'English Paradise – အီးမေးလ် အတည်ပြုကုဒ် (Verification Code)'
    : 'English Paradise – Your Email Verification Code';

  const text = isMy
    ? [
        'English Paradise အကောင့်အသစ် ဖွင့်လှစ်ရန် အတည်ပြုကုဒ်',
        '',
        `သင်၏ အတည်ပြုကုဒ်မှာ: ${otp}`,
        `ဤကုဒ်သည် ${expiresMinutes} မိနစ်အတွင်း သက်တမ်းကုန်ဆုံးမည် ဖြစ်ပါသည်။`,
        '',
        'လုံခြုံရေးအတွက် ဤကုဒ်ကို အခြားသူများနှင့် မမျှဝေပါနှင့်။ သင်ကိုယ်တိုင် အကောင့်မဖွင့်ထားပါက ဤအီးမေးလ်ကို လျစ်လျူရှုနိုင်ပါသည်။',
      ].join('\n')
    : [
        'English Paradise Email Verification Code',
        '',
        `Your 6-digit verification code is: ${otp}`,
        `This code expires in ${expiresMinutes} minutes and can only be used once.`,
        '',
        'For your security, do not share this code with anyone. If you did not request this, you can safely ignore this email.',
      ].join('\n');

  const html = `
    <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;background:#f8fafc;padding:24px;color:#0f172a;">
      <div style="max-width:480px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:16px;padding:28px;box-shadow:0 8px 24px rgba(15,35,66,0.06);">
        <p style="margin:0 0 8px;font-size:12px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:#1d4ed8;">English Paradise</p>
        <h1 style="margin:0 0 12px;font-size:20px;color:#0f2342;">${escapeHtml(
          isMy ? 'သင်၏ Gmail ကို အတည်ပြုပါ' : 'Verify Your Gmail Address'
        )}</h1>
        <p style="margin:0 0 20px;font-size:14px;line-height:1.6;color:#334155;">${escapeHtml(
          isMy
            ? 'အကောင့်ဖွင့်လှစ်ခြင်း ပြီးမြောက်စေရန် အောက်ပါ ဂဏန်း ၆ လုံး အတည်ပြုကုဒ်ကို ထည့်သွင်းပါ။'
            : 'Enter the 6-digit verification code below to complete your English Paradise account registration.'
        )}</p>
        <div style="margin:0 0 20px;padding:16px;border-radius:12px;background:#f1f5f9;border:1px solid #cbd5e1;text-align:center;">
          <span style="font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:32px;font-weight:700;letter-spacing:0.28em;color:#0f2342;">${escapeHtml(otp)}</span>
        </div>
        <p style="margin:0 0 8px;font-size:13px;color:#475569;">${escapeHtml(
          isMy
            ? `ဤကုဒ်သည် ${expiresMinutes} မိနစ်အတွင်း သက်တမ်းကုန်ဆုံးမည်ဖြစ်ပြီး တစ်ကြိမ်သာ အသုံးပြုနိုင်ပါသည်။`
            : `This code expires in ${expiresMinutes} minutes and can only be used once.`
        )}</p>
        <p style="margin:0;font-size:12px;line-height:1.5;color:#64748b;">${escapeHtml(
          isMy
            ? 'ဤကုဒ်ကို အခြားသူများအား မပေးပါနှင့်။ သင်ကိုယ်တိုင် မတောင်းဆိုထားပါက ဤအီးမေးလ်ကို လျစ်လျူရှုနိုင်ပါသည်။'
            : 'Do not share this code with anyone. If you did not request this verification, you can safely ignore this email.'
        )}</p>
      </div>
    </div>
  `;

  return { subject, text, html };
}

function buildExistingAccountNoticeEmail(language: 'en' | 'my') {
  const isMy = language === 'my';
  const subject = isMy
    ? 'English Paradise – အကောင့်ရှိပြီးသား ဖြစ်ပါသည်'
    : 'English Paradise – Registration Attempt Notice';
  const text = isMy
    ? 'သင်၏ Gmail လိပ်စာဖြင့် English Paradise အကောင့်အသစ် ဖွင့်ရန် ကြိုးစားမှုတစ်ခု ရှိခဲ့ပါသည်။ ဤအီးမေးလ်ဖြင့် အကောင့်ရှိပြီးသားဖြစ်သောကြောင့် ကျေးဇူးပြု၍ Login စာမျက်နှာမှ ဝင်ရောက်ပါ သို့မဟုတ် Google ဖြင့် ဆက်လက်ဝင်ရောက်ပါ။'
    : 'Someone attempted to register a new English Paradise account with this Gmail address. An account using this email is already registered or reserved for Google Sign-In. Please sign in using the Login tab or Continue with Google. If this was not you, no action is needed.';
  const html = `
    <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;background:#f8fafc;padding:24px;color:#0f172a;">
      <div style="max-width:480px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:16px;padding:28px;">
        <p style="margin:0 0 8px;font-size:12px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:#1d4ed8;">English Paradise</p>
        <h1 style="margin:0 0 12px;font-size:18px;color:#0f2342;">${escapeHtml(subject)}</h1>
        <p style="margin:0;font-size:14px;line-height:1.6;color:#334155;">${escapeHtml(text)}</p>
      </div>
    </div>
  `;
  return { subject, text, html };
}

export function registerOtpRoutes(app: OtpHonoApp): void {
  // Public zero-secret status probe for UI messaging
  app.get('/api/auth/otp/status', async (c) => {
    const gmailDiag = await getGmailConfigDiagnostics(c.env).catch(() => null);
    return c.json({
      provider: 'gmail-api',
      emailDeliveryReady: Boolean(gmailDiag?.readyToSend),
      accountCreationReady: hasServiceAccountSecret(c.env),
    });
  });

  // POST /api/auth/otp/request
  // Sends a 6-digit single-use verification OTP via the configured Gmail API provider.
  // Strictly anti-enumeration: returns identical 200 shape for valid Gmail addresses
  // whether or not an account already exists (or matches the reserved admin email).
  app.post('/api/auth/otp/request', async (c) => {
    try {
      const body = (await c.req.json().catch(() => ({}))) as {
        email?: unknown;
        language?: unknown;
      };
      const normalized = normalizeAndValidateGmail(body.email);
      if (!normalized) {
        return c.json(
          {
            ok: false,
            code: 'INVALID_GMAIL_ADDRESS',
            error: 'Please enter a valid Gmail address (example@gmail.com).',
          },
          400
        );
      }

      const language: 'en' | 'my' = body.language === 'my' ? 'my' : 'en';
      const ip = getRequestClientIp(c);

      // Fail honestly before issuing any OTP if Gmail delivery or Firebase SA isn't configured
      const gmailDiag = await getGmailConfigDiagnostics(c.env).catch(() => null);
      if (!gmailDiag?.readyToSend) {
        return c.json(
          {
            ok: false,
            code: 'EMAIL_DELIVERY_UNAVAILABLE',
            error:
              'Email verification is temporarily unavailable because the Gmail delivery service is not connected yet. Please continue with Google Sign-In or contact the administrator.',
          },
          503
        );
      }

      if (!hasServiceAccountSecret(c.env)) {
        return c.json(
          {
            ok: false,
            code: 'REGISTRATION_SERVICE_UNAVAILABLE',
            error:
              'Account verification service is temporarily unavailable. Please continue with Google Sign-In or contact the administrator.',
          },
          503
        );
      }

      const adminEmailNorm = getWorkerAdminEmail(c.env);
      const isReservedAdmin = normalized.canonicalEmail === adminEmailNorm;
      const existingLookup = isReservedAdmin
        ? { exists: true, unavailable: false }
        : await lookupFirebaseUserByEmail(c.env, normalized.deliveryEmail);
      if (!isReservedAdmin && existingLookup.unavailable) {
        return c.json(
          {
            ok: false,
            code: 'REGISTRATION_SERVICE_UNAVAILABLE',
            error:
              'Account verification service is temporarily unavailable. Please try again shortly or continue with Google Sign-In.',
          },
          503
        );
      }

      let isCanonicalExisting = false;
      if (
        !isReservedAdmin &&
        !existingLookup.exists &&
        normalized.canonicalEmail !== normalized.deliveryEmail
      ) {
        const canonicalLookup = await lookupFirebaseUserByEmail(
          c.env,
          normalized.canonicalEmail
        );
        if (canonicalLookup.unavailable) {
          return c.json(
            {
              ok: false,
              code: 'REGISTRATION_SERVICE_UNAVAILABLE',
              error:
                'Account verification service is temporarily unavailable. Please try again shortly or continue with Google Sign-In.',
            },
            503
          );
        }
        isCanonicalExisting = canonicalLookup.exists;
      }

      const shouldSuppressRealOtp =
        isReservedAdmin || existingLookup.exists || isCanonicalExisting;

      const challengeId = generateOtpChallengeId();
      const otpSalt = generateOtpSalt();
      const otp = generateSecureSixDigitOtp();
      const otpHash = await hashOtpCode({
        salt: otpSalt,
        challengeId,
        canonicalEmail: normalized.canonicalEmail,
        purpose: OTP_PURPOSE_REGISTER,
        otp,
      });

      const issued = await issueOtpChallengeAtomic(c.env, {
        canonicalEmail: normalized.canonicalEmail,
        purpose: OTP_PURPOSE_REGISTER,
        ip,
        challengeId,
        otpSalt,
        otpHash,
        isDecoy: shouldSuppressRealOtp,
        ttlMs: OTP_TTL_MS,
        cooldownMs: OTP_RESEND_COOLDOWN_MS,
      });

      if (!issued.ok) {
        return c.json(
          {
            ok: false,
            code: issued.code,
            error: issued.error,
            ...(typeof issued.retryAfterSeconds === 'number'
              ? { retryAfterSeconds: issued.retryAfterSeconds }
              : {}),
          },
          (issued.status === 429 ? 429 : 400) as 400 | 429
        );
      }

      const emailContent = shouldSuppressRealOtp
        ? buildExistingAccountNoticeEmail(language)
        : buildOtpEmailContent({
            otp,
            expiresMinutes: Math.floor(OTP_TTL_MS / 60_000),
            language,
          });

      const sendResult = await sendEmailViaGmailApi(c.env, {
        to: normalized.deliveryEmail,
        subject: emailContent.subject,
        text: emailContent.text,
        html: emailContent.html,
      });

      if (!sendResult.ok) {
        await rollbackOtpChallengeAtomic(c.env, {
          challengeId,
          canonicalEmail: normalized.canonicalEmail,
          purpose: OTP_PURPOSE_REGISTER,
          ip,
        }).catch(() => {});

        return c.json(
          {
            ok: false,
            code: 'EMAIL_DELIVERY_FAILED',
            error:
              'We could not deliver the verification email right now. Please try again in a moment or continue with Google Sign-In.',
          },
          503
        );
      }

      return c.json({
        ok: true,
        challengeId: issued.challengeId,
        maskedEmail: normalized.maskedEmail,
        expiresInSeconds: issued.expiresInSeconds,
        resendCooldownSeconds: issued.resendCooldownSeconds,
      });
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      return c.json(
        {
          ok: false,
          code: 'OTP_REQUEST_ERROR',
          error: 'Unable to send verification code right now. Please try again.',
        },
        status as 400 | 500 | 503
      );
    }
  });

  // POST /api/auth/otp/verify
  // Validates inputs, atomically verifies & consumes the single-use OTP challenge,
  // creates the Firebase Auth user with emailVerified=true, and optionally registers
  // the initial device session and mints a device-bound custom token.
  app.post('/api/auth/otp/verify', async (c) => {
    try {
      const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
      const normalized = normalizeAndValidateGmail(body.email);
      if (!normalized) {
        return c.json(
          { ok: false, code: 'INVALID_GMAIL_ADDRESS', error: 'Please enter a valid Gmail address.' },
          400
        );
      }

      const challengeId = typeof body.challengeId === 'string' ? body.challengeId.trim() : '';
      const otp = typeof body.otp === 'string' ? body.otp.trim() : '';
      const displayName =
        typeof body.displayName === 'string'
          ? body.displayName.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 120)
          : '';
      const password = typeof body.password === 'string' ? body.password : '';

      // Validate account details BEFORE consuming the single-use OTP so typos don't burn a valid code
      if (!displayName || displayName.length < 2) {
        return c.json(
          { ok: false, code: 'INVALID_DISPLAY_NAME', error: 'Please enter your full name.' },
          400
        );
      }
      if (password.length < 6 || password.length > 128) {
        return c.json(
          {
            ok: false,
            code: 'INVALID_PASSWORD',
            error: 'Password must be between 6 and 128 characters.',
          },
          400
        );
      }
      if (!challengeId || !OTP_CODE_RE.test(otp)) {
        return c.json(
          {
            ok: false,
            code: 'OTP_INVALID',
            error: 'Please enter the 6-digit verification code sent to your Gmail.',
          },
          400
        );
      }

      const rawBodySessionId =
        typeof body.deviceSessionId === 'string' ? body.deviceSessionId.trim() : '';
      const rawHeaderSessionId = (c.req.header('x-device-session-id') || '').trim();
      if (rawBodySessionId && rawHeaderSessionId && rawBodySessionId !== rawHeaderSessionId) {
        return c.json(
          {
            ok: false,
            code: 'DEVICE_SESSION_MISMATCH',
            error: 'Device session header and request body do not match.',
          },
          403
        );
      }
      const rawSessionId =
        sanitizeDeviceSessionId(rawBodySessionId) ||
        sanitizeDeviceSessionId(rawHeaderSessionId);
      if (!rawSessionId) {
        return c.json(
          {
            ok: false,
            code: 'DEVICE_SESSION_REQUIRED',
            error: 'A valid device session identifier is required to complete registration.',
          },
          400
        );
      }

      if (!hasServiceAccountSecret(c.env) || !c.env.CFO_STATE) {
        return c.json(
          {
            ok: false,
            code: 'REGISTRATION_SERVICE_UNAVAILABLE',
            error: 'Account creation service is not configured yet.',
          },
          503
        );
      }

      const ip = getRequestClientIp(c);
      const verified = await verifyOtpChallengeAtomic(c.env, {
        challengeId,
        canonicalEmail: normalized.canonicalEmail,
        purpose: OTP_PURPOSE_REGISTER,
        otp,
        ip,
      });

      if (!verified.ok) {
        return c.json(
          {
            ok: false,
            code: verified.code,
            error: verified.error,
            ...(typeof verified.attemptsRemaining === 'number'
              ? { attemptsRemaining: verified.attemptsRemaining }
              : {}),
            ...(typeof verified.retryAfterSeconds === 'number'
              ? { retryAfterSeconds: verified.retryAfterSeconds }
              : {}),
          },
          (verified.status === 429
            ? 429
            : verified.status === 410
              ? 410
              : verified.status === 409
                ? 409
                : 400) as 400 | 409 | 410 | 429
        );
      }

      // Defense in depth: never permit creating the reserved admin email via password OTP
      if (normalized.canonicalEmail === getWorkerAdminEmail(c.env)) {
        return c.json(
          {
            ok: false,
            code: 'ADMIN_GOOGLE_ONLY',
            error: 'Administrator access requires Google Sign-In.',
          },
          403
        );
      }

      // Check canonical duplicates (dot/+tag variants) before creating the account — fail closed
      if (normalized.canonicalEmail !== normalized.deliveryEmail) {
        const canonicalExisting = await lookupFirebaseUserByEmail(
          c.env,
          normalized.canonicalEmail
        );
        if (canonicalExisting.unavailable) {
          return c.json(
            {
              ok: false,
              code: 'REGISTRATION_SERVICE_UNAVAILABLE',
              error:
                'Account verification service is temporarily unavailable. Please request a new code and try again.',
            },
            503
          );
        }
        if (canonicalExisting.exists) {
          return c.json(
            {
              ok: false,
              code: 'EMAIL_EXISTS',
              error: 'An account with this Gmail address already exists. Please sign in instead.',
            },
            409
          );
        }
      }

      const created = await createFirebaseAuthUserVerified(c.env, {
        email: normalized.deliveryEmail,
        password,
        displayName,
      });

      if (!created.ok) {
        return c.json(
          { ok: false, code: created.code, error: created.error },
          (created.httpStatus === 409
            ? 409
            : created.httpStatus === 503
              ? 503
              : created.httpStatus === 502
                ? 502
                : 400) as 400 | 409 | 502 | 503
        );
      }

      // Cleanup helper ONLY ever operates on the brand-new `created.uid` produced above.
      const rollbackNewRegistration = async (opts: {
        revokeDoSessionId?: string;
        syncRevokedToFirestore?: boolean;
      }) => {
        if (opts.revokeDoSessionId) {
          const rev = await revokeDeviceSessionAtomic(c.env, {
            userId: created.uid,
            targetSessionId: opts.revokeDoSessionId,
          }).catch(() => null);
          if (opts.syncRevokedToFirestore && rev?.session) {
            await syncDeviceSessionToFirestore(c.env, rev.session).catch(() => false);
          }
        }
        const del = await deleteFirebaseAuthUser(c.env, created.uid).catch(() => ({ ok: false }));
        return { authDeleted: del.ok };
      };

      // Mandatory Step 1: Register the initial device session atomically in Durable Object
      const meta = sanitizeDeviceMeta(body);
      const reg = await registerDeviceSessionAtomic(c.env, {
        userId: created.uid,
        sessionId: rawSessionId,
        ...meta,
      }).catch(() => null);

      if (!reg || !reg.ok) {
        const cleanup = await rollbackNewRegistration({});
        return c.json(
          {
            ok: false,
            code: 'DEVICE_REGISTRATION_FAILED',
            error: cleanup.authDeleted
              ? 'Could not register this device session. Please request a new verification code and try again.'
              : 'Account setup did not finish registering this device. Please sign in or contact support.',
          },
          503
        );
      }

      // Mandatory Step 2: Synchronize the active device session to Firestore for Security Rules
      const synced = await syncDeviceSessionToFirestore(c.env, reg.session).catch(() => false);
      if (!synced) {
        const cleanup = await rollbackNewRegistration({
          revokeDoSessionId: reg.session.deviceSessionId,
          syncRevokedToFirestore: false,
        });
        return c.json(
          {
            ok: false,
            code: 'DEVICE_SYNC_FAILED',
            error: cleanup.authDeleted
              ? 'Could not synchronize your device session. Please request a new verification code and try again.'
              : 'Account setup could not finish syncing your device session. Please sign in or contact support.',
          },
          502
        );
      }

      // Mandatory Step 3: Mint device-bound Firebase Custom Token with deviceAuthProvider: 'password'
      const customToken = await mintFirebaseCustomToken(c.env, created.uid, {
        deviceSessionId: reg.session.deviceSessionId,
        deviceAuthProvider: 'password',
      }).catch(() => null);

      if (!customToken) {
        const cleanup = await rollbackNewRegistration({
          revokeDoSessionId: reg.session.deviceSessionId,
          syncRevokedToFirestore: true,
        });
        return c.json(
          {
            ok: false,
            code: 'CUSTOM_TOKEN_FAILED',
            error: cleanup.authDeleted
              ? 'Could not complete secure sign-in setup. Please request a new verification code and try again.'
              : 'Account setup could not finish issuing your session token. Please sign in or contact support.',
          },
          502
        );
      }

      return c.json({
        ok: true,
        uid: created.uid,
        email: created.email,
        displayName,
        emailVerified: true,
        deviceSessionId: reg.session.deviceSessionId,
        customToken,
      });
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      return c.json(
        {
          ok: false,
          code: 'OTP_VERIFY_ERROR',
          error: 'Unable to complete verification right now. Please try again.',
        },
        status as 400 | 500 | 503
      );
    }
  });
}
