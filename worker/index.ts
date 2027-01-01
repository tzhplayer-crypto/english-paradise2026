import { Hono, type Context } from 'hono';
import type { ExecutionContext, ScheduledController } from '@cloudflare/workers-types';
import {
  handleScheduledPush,
  registerPushRoutes,
  sendMembershipRenewalNotification,
  setSavedUserLanguage,
} from './pushRoutes.ts';
import { registerWritingTelegramRoutes } from './writingTelegramRoutes.ts';
import {
  processDueWritingCoachJobs,
  registerWritingCoachRoutes,
} from './writingCoachBridge.ts';
import {
  processDueWritingAiJobs,
  registerWritingAiRoutes,
} from './writingAiRoutes.ts';
import {
  enforceDeviceSessionForRequest,
  registerDeviceSessionRoutes,
} from './deviceSessionRoutes.ts';
import { registerOtpRoutes } from './otpRoutes.ts';
import {
  handleScheduledAdvertisementExpirations,
  registerAdvertisementRoutes,
} from './advertisements.ts';
import { registerGoogleSheetsRoutes } from './sheetsRoutes.ts';
import { registerProfileRoutes } from './profileRoutes.ts';
import {
  enqueueSheetsSubscriptionSync,
  processDueSheetsOutbox,
} from './sheetsOutbox.ts';
import {
  findNormalizedDuplicateSubscriptions,
  normalizeTransactionIdCanonical,
} from '../src/utils/membershipRecalc.ts';
import { resolveAuthoritativeCustomerName } from '../src/utils/profileName.ts';
import { resolveBusinessPaymentDate } from '../src/utils/yangonTime.ts';
import {
  buildUnexpectedOcrFailureResult,
  handleScheduledPaymentAiRetries,
  hasDurablePaymentProof,
  listPaymentAiRetryJobs,
  processPaymentAiRetryJob,
  recordPaymentAiFailure,
  recordPaymentAiProofUnavailable,
} from './paymentAiRetry.ts';
import { getVapidConfigStatus } from './webPush.ts';
import {
  evaluateGoogleAdminAuth,
  formatBackendMediaUrl,
  HttpError,
  isValidFirestoreId,
  type VerifiedFirebaseCaller,
  type WorkerEnv,
} from './types.ts';
import { CfoStateDurableObject } from './cfoStateDO.ts';
import {
  hasServiceAccountSecret,
  inspectServiceAccountConfig,
  mintServiceAccountFirestoreToken,
  verifyBearerHeader,
} from './firebaseAuth.ts';
import {
  FirestoreError,
  fromFirestoreDoc,
  fsCommit,
  fsDeleteDoc,
  fsGetDoc,
  fsGetRawDoc,
  fsGetRawDocWithMeta,
  fsListAllRawDocs,
  fsListDocs,
  fsQueryDocsByField,
  resolveCallerMembership,
} from './firestoreClient.ts';
import {
  deleteImageKitFile,
  downloadPrivateImageKitFile,
  getImageKitUploadAuthParams,
  getSignedImageKitUrl,
  hasPartialImageKitConfig,
  isImageKitConfigured,
  sanitizeImageKitError,
  uploadBufferToImageKit,
} from './imagekit.ts';
import {
  deleteMediaObject,
  getR2Status,
  isR2Configured,
  putMediaObject,
  sanitizeR2Error,
} from './r2.ts';
import {
  getStorageSummary,
  readOptionalR2Media,
  storageDisabledJsonResponse,
  StorageDisabledError,
  uploadOptionalStorageObject,
} from './storage.ts';
import {
  signLessonForApprovedCaller,
  verifySignedMediaToken,
} from './mediaSigning.ts';
import {
  ALLOWED_IMAGE_EXTENSIONS,
  bytesToBase64,
  ALLOWED_LESSON_AUDIO_EXTENSIONS,
  ALLOWED_UPLOAD_EXTENSIONS,
  MAX_PAYMENT_SCREENSHOT_BYTES,
  MAX_WRITING_ATTACHMENT_BYTES,
  ALLOWED_WRITING_ATTACHMENT_EXTENSIONS,
  getLowerExt,
  inferUploadCategory,
  isAllowedMime,
  isValidEmailAddress,
  randomHex,
  safeBasename,
  sanitizeStorageKeySegment,
  sha256HexBytes,
  validatePaymentScreenshotBytes,
  validatePdfBytes,
  validateWritingAttachmentBytes,
} from './paymentValidation.ts';
import {
  getTelegramStatus,
  sendPaymentScreenshotToTelegram,
} from './telegram.ts';
import {
  getCfoStatus,
  sendPaymentToCfo,
} from './cfo.ts';
import {
  GMAIL_CALLBACK_PATH,
  GMAIL_START_PATH,
  GMAIL_STATE_COOKIE_NAME,
  GmailOAuthFlowError,
  buildFrontendGmailIntegrationsRedirectUrl,
  clearGmailOAuthError,
  consumeGmailOAuthHandoffTicket,
  consumeGmailOAuthState,
  createGmailOAuthAuthorizationRequest,
  createGmailOAuthHandoffTicket,
  disconnectGmailOAuthSession,
  exchangeGmailAuthCode,
  getAppBaseUrlFromEnv,
  getGmailAttachmentBinary,
  getGmailConfigDiagnostics,
  getGmailOAuthError,
  getGmailPaymentMessageDetail,
  listPaymentNotificationMessages,
  logGmailOAuthEvent,
  normalizeRequestHost,
  parseCookieHeader,
  recordGmailOAuthError,
  renderGmailOAuthCallbackHtml,
} from './gmail.ts';
import {
  getEmailSetupDiagnostics,
  readAdminEmailConfig,
  sendTestNotificationEmail,
  writeAdminEmailConfig,
} from './email.ts';
import {
  acquireInFlightLock,
  commitProcessedTxAtomic,
  consumeCfoNonceAtomic,
  getEffectiveAutoApprovalStateFromStore,
  hitRateLimit,
  releaseInFlightLock,
  releaseProcessedTxAtomic,
  reserveProcessedTxAtomic,
  saveSyncedAutoApprovalStateToStore,
  stateKvGet,
  stateKvSet,
} from './stateClient.ts';
import {
  buildMembershipArchiveWrites,
  buildMembershipDecisionWrites,
  buildMembershipRestoreWrites,
  buildMembershipRevokeWrites,
} from '../server/membershipDecision.ts';
import {
  cleanDecisionField,
  evaluateCfoAutoApprovalEligibility,
  normalizeTransactionId,
  processCfoAutoDecision,
  verifyCfoDecisionSignature,
  type CfoAutoDecisionPayload,
} from '../server/cfoAutoApproval.ts';
import {
  PROTECTED_DEFAULT_LESSONS,
  PROTECTED_LESSON_PREVIEWS,
} from '../server/protectedLessons.ts';
import {
  ALL_SKILL_MODULES,
  DEFAULT_MEMBERSHIP_PLANS,
  DEFAULT_SITE_SETTINGS,
} from '../src/data/defaultSeed.ts';
import { planExpiryTimestampMigration } from '../src/utils/membershipExpiry.ts';
import {
  MAX_PAYMENT_QR_BYTES,
  PAYMENT_METHOD_IDS,
  isValidPaymentMethodId,
  parseSubmittedPaymentMethodId,
  resolvePaymentMethodsMap,
  stripPrivatePaymentConfigFields,
  validateAdminPaymentMethodPatch,
} from '../src/utils/paymentMethods.ts';
import {
  getGeminiOcrConfigStatus,
  isGeminiOcrAutoApprovalEnabled,
  sanitizeOcrError,
  verifyPaymentScreenshotWithGemini,
} from './paymentOcr.ts';
import type { CommitWriteInput } from '../server/firestoreRest.ts';
import type {
  Lesson,
  MembershipPlan,
  MembershipSubscription,
  SiteSettings,
  SkillModule,
  UserProfile,
} from '../src/types.ts';

export { CfoStateDurableObject };

type AppVariables = {
  verifiedCaller: VerifiedFirebaseCaller;
};

type AppContext = Context<{ Bindings: WorkerEnv; Variables: AppVariables }>;

const DEFAULT_ALLOWED_ORIGINS = [
  'https://english-paradise.tzhplayer6.workers.dev',
  'http://localhost:3000',
  'http://localhost:5173',
];

const CFO_AUTO_APPROVAL_DOC_ID = 'cfo_auto_approval';
const CFO_AUTO_APPROVAL_SETTING_EMAIL = 'cfo-auto-approval@settings.local';
const UPLOAD_RATE_WINDOW_MS = 15 * 60 * 1000;
const PAYMENT_RATE_WINDOW_MS = 15 * 60 * 1000;
const PAYMENT_COOLDOWN_MS = 10 * 1000;

function getAllowedOrigins(env: WorkerEnv): Set<string> {
  const allowed = new Set<string>(DEFAULT_ALLOWED_ORIGINS);
  const raw = (env.ALLOWED_ORIGINS || '').trim();
  if (raw) {
    for (const part of raw.split(',')) {
      const clean = part.trim().replace(/\/+$/, '');
      if (clean && /^https?:\/\//i.test(clean)) {
        allowed.add(clean);
      }
    }
  }
  const appUrl = (env.APP_URL || '').trim().replace(/\/+$/, '');
  if (appUrl && /^https?:\/\//i.test(appUrl)) {
    allowed.add(appUrl);
  }
  return allowed;
}

function getClientIp(c: AppContext): string {
  return (
    c.req.header('cf-connecting-ip') ||
    c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ||
    'unknown'
  );
}

const LOCAL_HOST_RE = /^(localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/i;
const VALID_HOST_RE =
  /^(?:\[[a-f0-9:]+\]|[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*)(?::\d{1,5})?$/i;

function isValidHostHeader(rawHost: string): boolean {
  const normalized = normalizeRequestHost(rawHost);
  if (!normalized || normalized.length > 255) return false;
  if (!VALID_HOST_RE.test(normalized)) return false;
  const portMatch = normalized.match(/:(\d+)$/);
  if (portMatch) {
    const port = Number(portMatch[1]);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return false;
  }
  return true;
}

function parseHttpOrigin(rawUrl: string | undefined): string {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed || trimmed === 'MY_APP_URL' || !/^https?:\/\//i.test(trimmed)) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
    return parsed.origin;
  } catch {
    return '';
  }
}

function getValidatedForwardedHost(c: AppContext): string {
  const rawForwarded = c.req.header('x-forwarded-host')?.split(',')[0]?.trim() || '';
  if (!rawForwarded) return '';
  const forwardedHost = normalizeRequestHost(rawForwarded);
  if (!isValidHostHeader(forwardedHost)) return '';

  const requestHost = normalizeRequestHost(new URL(c.req.url).host);
  if (forwardedHost === requestHost) return forwardedHost;

  // Never let a forwarded host switch between local and non-local origins.
  if (LOCAL_HOST_RE.test(forwardedHost) !== LOCAL_HOST_RE.test(requestHost)) {
    return '';
  }

  // Only trust x-forwarded-host when it matches an explicitly configured origin/host.
  const allowedHosts = new Set<string>();
  for (const origin of getAllowedOrigins(c.env)) {
    try {
      allowedHosts.add(normalizeRequestHost(new URL(origin).host));
    } catch {
      // Ignore malformed origin entries
    }
  }
  const configuredApiOrigin = parseHttpOrigin(c.env.API_PUBLIC_BASE_URL);
  if (configuredApiOrigin) {
    try {
      allowedHosts.add(normalizeRequestHost(new URL(configuredApiOrigin).host));
    } catch {
      // Ignore malformed API_PUBLIC_BASE_URL
    }
  }

  return allowedHosts.has(forwardedHost) ? forwardedHost : '';
}

function getRequestHost(c: AppContext): string {
  const forwarded = getValidatedForwardedHost(c);
  if (forwarded) return forwarded;
  const headerHost = normalizeRequestHost(c.req.header('host') || '');
  if (headerHost && isValidHostHeader(headerHost)) return headerHost;
  return normalizeRequestHost(new URL(c.req.url).host);
}

function isHttpsRequest(c: AppContext): boolean {
  const forwardedProto = c.req.header('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase() || '';
  if (forwardedProto) return forwardedProto === 'https';
  return c.req.url.startsWith('https://');
}

function resolveAppBaseUrl(c: AppContext): string {
  const envUrl = (c.env.APP_URL || '').trim().replace(/\/+$/, '');
  if (envUrl && envUrl !== 'MY_APP_URL' && /^https?:\/\//i.test(envUrl)) {
    return envUrl;
  }
  const host = getRequestHost(c);
  if (host) {
    return `${isHttpsRequest(c) ? 'https' : 'http'}://${host}`;
  }
  return 'http://localhost:3000';
}

function resolveApiPublicOrigin(c: AppContext): string {
  const configured = (c.env.API_PUBLIC_BASE_URL || '').trim().replace(/\/+$/, '');
  if (configured && /^https?:\/\//i.test(configured)) {
    return configured;
  }
  const host = getRequestHost(c);
  if (host) {
    return `${isHttpsRequest(c) ? 'https' : 'http'}://${host}`;
  }
  return '';
}

function resolveGmailHandoffOrigin(c: AppContext): string {
  const requestHost = normalizeRequestHost(new URL(c.req.url).host);
  const configuredApiOrigin = parseHttpOrigin(c.env.API_PUBLIC_BASE_URL);
  if (configuredApiOrigin) {
    try {
      const apiHost = normalizeRequestHost(new URL(configuredApiOrigin).host);
      if (LOCAL_HOST_RE.test(apiHost) === LOCAL_HOST_RE.test(requestHost)) {
        return configuredApiOrigin;
      }
    } catch {
      // Fall through to validated request host
    }
  }

  const protocol = c.req.url.startsWith('https://') || isHttpsRequest(c) ? 'https' : 'http';
  const forwardedHost = getValidatedForwardedHost(c);
  if (forwardedHost) {
    return `${protocol}://${forwardedHost}`;
  }

  const host = getRequestHost(c);
  if (host) {
    return `${protocol}://${host}`;
  }

  return getAppBaseUrlFromEnv(c.env);
}

function mergeLessonsById(defaults: Lesson[], remote: Lesson[]): Lesson[] {
  const map = new Map<string, Lesson>();
  for (const item of defaults) map.set(item.id, item);
  for (const item of remote) map.set(item.id, item);
  return Array.from(map.values()).sort((a, b) => a.order - b.order);
}

function buildWorksheetText(lesson: Lesson): string {
  const lines: string[] = [
    'ENGLISH PARADISE — LESSON WORKSHEET & STUDY GUIDE',
    '============================================================',
    `Title: ${lesson.title}`,
    `Module: ${lesson.module.toUpperCase()} | Level: ${lesson.levelName}`,
    `Estimated Duration: ${lesson.durationMinutes} minutes`,
    '',
    'SUMMARY',
    lesson.summary,
    '',
  ];
  if (lesson.contentBlocks.passage) {
    lines.push('READING PASSAGE', lesson.contentBlocks.passage, '');
  }
  if (lesson.contentBlocks.transcript) {
    lines.push('AUDIO TRANSCRIPT', lesson.contentBlocks.transcript, '');
  }
  if (lesson.contentBlocks.grammarRuleTitle || lesson.contentBlocks.grammarExplanation) {
    lines.push(
      `GRAMMAR FOCUS: ${lesson.contentBlocks.grammarRuleTitle || 'Core Rule'}`,
      lesson.contentBlocks.grammarExplanation || '',
      ''
    );
  }
  if (lesson.contentBlocks.speakingPrompt) {
    lines.push('SPEAKING TASK', lesson.contentBlocks.speakingPrompt, '');
  }
  if (lesson.contentBlocks.writingPrompt) {
    lines.push('WRITING PROMPT', lesson.contentBlocks.writingPrompt, '');
  }
  if (lesson.contentBlocks.vocabulary && lesson.contentBlocks.vocabulary.length > 0) {
    lines.push('KEY VOCABULARY');
    for (const v of lesson.contentBlocks.vocabulary) {
      lines.push(`- ${v.term} (${v.partOfSpeech}): ${v.definition}`);
      if (v.example) lines.push(`  Example: "${v.example}"`);
    }
    lines.push('');
  }
  if (lesson.contentBlocks.tips && lesson.contentBlocks.tips.length > 0) {
    lines.push('STUDY TIPS');
    for (const tip of lesson.contentBlocks.tips) {
      lines.push(`* ${tip}`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

function buildSetCookieHeader(
  name: string,
  value: string,
  options: { secure: boolean; maxAge: number; path: string }
): string {
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    `Path=${options.path}`,
    `Max-Age=${options.maxAge}`,
    'HttpOnly',
    'SameSite=Lax',
  ];
  if (options.secure) parts.push('Secure');
  return parts.join('; ');
}

function errorResponse(c: AppContext, err: unknown, fallbackMessage: string) {
  const status = err instanceof HttpError ? err.status : 500;
  const message = err instanceof Error ? err.message : fallbackMessage;
  return c.json(
    {
      error: message,
      ...(err instanceof HttpError && err.code ? { code: err.code } : {}),
      ...(err instanceof StorageDisabledError ? { storageRequired: false } : {}),
    },
    status as 400 | 401 | 403 | 404 | 409 | 429 | 500 | 502 | 503
  );
}

/**
 * Checks whether a receiver matches configured expected receiver env values
 * so concurrent isolates always respect Worker `env` overrides.
 */
function checkReceiverAgainstEnv(
  env: WorkerEnv,
  receiverName?: string,
  receiverPhone?: string
): boolean {
  const expectedName = (env.CFO_EXPECTED_RECEIVER_NAME || 'Thein Zaw Hein').trim().toLowerCase();
  const expectedDigits = (env.CFO_EXPECTED_RECEIVER_PHONE || '09688453575').replace(/\D/g, '');
  const expectedTail = expectedDigits.length >= 4 ? expectedDigits.slice(-4) : expectedDigits;
  const cleanName = cleanDecisionField(receiverName, 120).toLowerCase().replace(/\s+/g, ' ');
  const cleanDigits = cleanDecisionField(receiverPhone, 64).replace(/\D/g, '');
  const nameMatch = Boolean(expectedName && cleanName && cleanName.includes(expectedName));
  const fullPhoneMatch = Boolean(expectedDigits && cleanDigits && cleanDigits.includes(expectedDigits));
  const tailPhoneMatch = Boolean(expectedTail && cleanDigits.length >= 4 && cleanDigits.endsWith(expectedTail));
  return nameMatch || fullPhoneMatch || tailPhoneMatch;
}

export const app = new Hono<{ Bindings: WorkerEnv; Variables: AppVariables }>();

// Strict CORS allowlist + baseline security headers
app.use('*', async (c, next) => {
  const origin = (c.req.header('origin') || '').trim().replace(/\/+$/, '');
  const allowedOrigins = getAllowedOrigins(c.env);
  const isAllowedOrigin = Boolean(origin && allowedOrigins.has(origin));

  if (c.req.method === 'OPTIONS') {
    if (isAllowedOrigin) {
      return new Response(null, {
        status: 204,
        headers: {
          'Access-Control-Allow-Origin': origin,
          'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
          'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-Requested-With, X-Device-Session-Id, X-Idempotency-Key',
          'Access-Control-Allow-Credentials': 'true',
          'Access-Control-Max-Age': '86400',
          Vary: 'Origin',
        },
      });
    }
    return new Response(null, { status: 403 });
  }

  await next();

  c.header('X-Content-Type-Options', 'nosniff');
  if (isAllowedOrigin) {
    c.header('Access-Control-Allow-Origin', origin);
    c.header('Access-Control-Allow-Credentials', 'true');
    c.header('Vary', 'Origin');
  }
});

// Auth middleware for protected routes
const requireAuth = async (c: AppContext, next: () => Promise<void>) => {
  try {
    const caller = await verifyBearerHeader(c.req.header('authorization'), c.env);
    const sessionCheck = await enforceDeviceSessionForRequest(
      c.env,
      caller.uid,
      c.req.header('x-device-session-id'),
      caller.deviceSessionId,
      { failClosed: true }
    );
    if (!sessionCheck.ok) {
      return c.json(
        { error: sessionCheck.error, code: sessionCheck.code },
        sessionCheck.status
      );
    }
    c.set('verifiedCaller', caller);
    await next();
  } catch (err) {
    if (err instanceof HttpError) {
      return c.json(
        { error: err.message, ...(err.code ? { code: err.code } : {}) },
        err.status as 401 | 403 | 500 | 503
      );
    }
    return c.json({ error: 'Authentication required.' }, 401);
  }
};

// Block unauthenticated access to private upload paths
app.all('/uploads/private/*', (c) =>
  c.json({ error: 'Private files require verified authorization.' }, 403)
);

// Public & avatar assets served from optional Cloudflare R2 binding
app.get('/uploads/public/:filename', async (c) => {
  const safeName = sanitizeStorageKeySegment(c.req.param('filename'));
  if (!safeName) return c.json({ error: 'Invalid filename.' }, 400);
  const result = await readOptionalR2Media(
    c.env,
    `public/${safeName}`,
    'public, max-age=86400'
  );
  if (result.kind === 'disabled') return c.json(storageDisabledJsonResponse(), 503);
  if (result.kind === 'response') return result.response;
  return c.json({ error: 'Public asset not found.' }, 404);
});

app.get('/uploads/avatars/:filename', async (c) => {
  const safeName = sanitizeStorageKeySegment(c.req.param('filename'));
  if (!safeName) return c.json({ error: 'Invalid filename.' }, 400);
  const result = await readOptionalR2Media(
    c.env,
    `avatars/${safeName}`,
    'public, max-age=86400'
  );
  if (result.kind === 'disabled') return c.json(storageDisabledJsonResponse(), 503);
  if (result.kind === 'response') return result.response;
  return c.json({ error: 'Avatar not found.' }, 404);
});

// Android KPay Notification Listener authentication
function isValidPaymentListenerSecret(
  provided: string,
  expected: string
): boolean {
  const a = new TextEncoder().encode(provided);
  const b = new TextEncoder().encode(expected);

  let difference = a.length ^ b.length;
  const length = Math.max(a.length, b.length);

  for (let i = 0; i < length; i++) {
    difference |= (a[i] ?? 0) ^ (b[i] ?? 0);
  }

  return difference === 0;
}

// Android KPay Notification Listener -> Backend
app.post('/api/payment-listener/kpay-event', async (c) => {
  const expectedSecret = c.env.PAYMENT_LISTENER_SECRET || '';
  const providedSecret = c.req.header('x-payment-listener-secret') || '';

  if (
    !expectedSecret ||
    !providedSecret ||
    !isValidPaymentListenerSecret(providedSecret, expectedSecret)
  ) {
    return c.json({ ok: false, error: 'Unauthorized.' }, 401);
  }

  const body = await c.req.json().catch(() => null) as {
    packageName?: string;
    notificationKey?: string;
    postedAt?: number;
  } | null;

  if (
    !body ||
    body.packageName !== 'com.kbzbank.kpaycustomer' ||
    typeof body.notificationKey !== 'string' ||
    body.notificationKey.length < 1 ||
    body.notificationKey.length > 1000 ||
    typeof body.postedAt !== 'number' ||
    !Number.isSafeInteger(body.postedAt) ||
    body.postedAt <= 0
  ) {
    return c.json({ ok: false, error: 'Invalid notification event.' }, 400);
  }

  try {
    const token = await mintServiceAccountFirestoreToken(c.env);

    if (!token) {
      return c.json({
        ok: false,
        error: 'Firestore service account is unavailable.',
      }, 503);
    }

    const eventHash = await sha256HexBytes(
      new TextEncoder().encode(
        `${body.packageName}:${body.notificationKey}:${body.postedAt}`
      )
    );

    const docId = eventHash.slice(0, 40);

    await fsCommit(
      c.env,
      [
        {
          collection: 'paymentListenerEvents',
          docId,
          fields: {
            source: 'android_notification_listener',
            provider: 'KBZPay',
            packageName: body.packageName,
            notificationKeyHash: eventHash,
            notificationPostedAtMs: body.postedAt,
            status: 'received',
          },
          serverTimestampFields: ['receivedAt'],
        },
      ],
      token
    );

    return c.json({
      ok: true,
      received: true,
      eventId: docId,
    });
  } catch (error) {
    console.error('[payment-listener/kpay-event] failed', error);

    return c.json({
      ok: false,
      error: 'Unable to record payment notification.',
    }, 500);
  }
});

// 1. GET /api/health
app.get('/api/health', async (c) => {
  const storage = getStorageSummary(c.env);
  const gmailDiagnostics = await getGmailConfigDiagnostics(c.env, resolveApiPublicOrigin(c));
  const autoState = await getEffectiveAutoApprovalStateFromStore(c.env);

  return c.json({
    ok: true,
    service: 'eclub4u',
    runtime: 'cloudflare-workers',
    r2Configured: storage.r2Active,
    r2Status: storage.r2Status,
    imagekitConfigured: storage.imagekitActive,
    imagekitStatus: storage.imagekitStatus,
    storage,
    telegram: getTelegramStatus(c.env),
    cfo: getCfoStatus(c.env, autoState.enabled),
    geminiOcr: getGeminiOcrConfigStatus(c.env),
    firebaseServiceAccountConfigured: hasServiceAccountSecret(c.env),
    webPush: (() => {
      const wp = getVapidConfigStatus(c.env);
      return {
        configured: wp.configured,
        vapidPublicKeyConfigured: wp.vapidPublicKeyConfigured,
        vapidPrivateKeyConfigured: wp.vapidPrivateKeyConfigured,
        vapidSubjectConfigured: wp.vapidSubjectConfigured,
        cronServiceAccountConfigured: wp.cronServiceAccountConfigured,
      };
    })(),
    emailConfigured: gmailDiagnostics.readyToSend,
    gmailConfigured: gmailDiagnostics.readyToRead,
    gmailSendConfigured: gmailDiagnostics.readyToSend,
    gmailReadScopeGranted: gmailDiagnostics.readScopeGranted,
    gmailSendScopeGranted: gmailDiagnostics.sendScopeGranted,
    gmailReconnectRequired: gmailDiagnostics.reconnectRequired,
    gmailClientIdConfigured: gmailDiagnostics.clientIdConfigured,
    gmailClientSecretConfigured: gmailDiagnostics.clientSecretConfigured,
    gmailCredentialsConfigured: gmailDiagnostics.credentialsConfigured,
    gmailStatus: gmailDiagnostics.status,
  });
});

// 2. GET /api/lessons-catalog
app.get('/api/lessons-catalog', (c) => {
  return c.json({
    lessons: PROTECTED_LESSON_PREVIEWS.filter((l) => l.isPublished),
  });
});

// 3. GET /api/membership/status
app.get('/api/membership/status', requireAuth, async (c) => {
  try {
    const caller = c.get('verifiedCaller');
    const membership = await resolveCallerMembership(c.env, caller);
    const adminEval = evaluateGoogleAdminAuth(c.env, caller);
    const adminReauthRequired = Boolean(
      adminEval.emailMatches &&
        !membership.isAdmin &&
        adminEval.reason === 'google_provider_required'
    );
    const adminAuthReason =
      adminEval.emailMatches && !membership.isAdmin ? adminEval.reason : undefined;
    return c.json({
      uid: membership.uid,
      email: membership.email,
      membershipStatus: membership.membershipStatus,
      pendingSubscriptionId: membership.profile?.pendingSubscriptionId || '',
      isExpired: membership.isExpired,
      activePlanId: membership.activePlanId,
      activePlanName: membership.activePlanName,
      membershipExpiresAt: membership.membershipExpiresAt,
      allowedModules: membership.allowedModules,
      isAdmin: membership.isAdmin,
      isTeacher: membership.isTeacher,
      ...(adminReauthRequired ? { adminReauthRequired: true } : {}),
      ...(adminAuthReason ? { adminAuthReason } : {}),
      hasLessonAccess: membership.hasLessonAccess,
      r2Configured: isR2Configured(c.env),
      r2Status: getR2Status(c.env),
    });
  } catch (err) {
    return errorResponse(c, err, 'Unable to verify membership status.');
  }
});

// 3b. Public & Admin Payment Method Management APIs
async function fetchSiteSettingsSafe(
  env: WorkerEnv,
  bearerToken?: string
): Promise<SiteSettings | null> {
  if (bearerToken) {
    return fsGetDoc<SiteSettings>(env, 'siteSettings', 'global', bearerToken).catch(() => null);
  }
  const projectId = (env.FIREBASE_PROJECT_ID || '').trim();
  const dbId = (env.FIREBASE_FIRESTORE_DATABASE_ID || '(default)').trim();
  if (!projectId) return null;
  const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/${encodeURIComponent(dbId)}/documents/siteSettings/global`;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) return null;
    const raw = (await res.json().catch(() => null)) as {
      name?: string;
      fields?: Parameters<typeof fromFirestoreDoc>[0]['fields'];
    } | null;
    if (!raw?.fields) return null;
    return fromFirestoreDoc<SiteSettings>({
      name: raw.name || 'siteSettings/global',
      fields: raw.fields,
    });
  } catch {
    return null;
  }
}

app.get('/api/payments/methods', async (c) => {
  try {
    let bearerToken: string | undefined;
    try {
      const saToken = await mintServiceAccountFirestoreToken(c.env);
      if (saToken) bearerToken = saToken;
    } catch {
      bearerToken = undefined;
    }
    const settings = await fetchSiteSettingsSafe(c.env, bearerToken);
    const publicPayload = stripPrivatePaymentConfigFields(settings?.paymentConfig);
    return c.json(publicPayload, 200, {
      'Cache-Control': 'no-store',
    });
  } catch (err) {
    return errorResponse(c, err, 'Unable to load payment methods.');
  }
});

app.get('/api/admin/payment-methods', requireAuth, async (c) => {
  try {
    const caller = c.get('verifiedCaller');
    const membership = await resolveCallerMembership(c.env, caller);
    if (!membership.isAdmin) {
      return c.json({ error: 'Administrator privileges required.' }, 403);
    }
    const settings = await fsGetDoc<SiteSettings>(
      c.env,
      'siteSettings',
      'global',
      caller.idToken
    ).catch(() => null);
    return c.json({
      methods: resolvePaymentMethodsMap(settings?.paymentConfig),
      imagekitConfigured: isImageKitConfigured(c.env),
      imagekitPartialConfig: hasPartialImageKitConfig(c.env),
    });
  } catch (err) {
    return errorResponse(c, err, 'Unable to load payment method settings.');
  }
});

app.put('/api/admin/payment-methods/:methodId', requireAuth, async (c) => {
  try {
    const caller = c.get('verifiedCaller');
    const membership = await resolveCallerMembership(c.env, caller);
    if (!membership.isAdmin) {
      return c.json({ error: 'Administrator privileges required.' }, 403);
    }

    const rawMethodId = String(c.req.param('methodId') || '').trim().toLowerCase();
    if (!isValidPaymentMethodId(rawMethodId)) {
      return c.json(
        { error: 'Invalid payment method. Supported values: kbzpay, wavepay, ayapay.' },
        400
      );
    }

    const body = await c.req.json().catch(() => null);
    const validated = validateAdminPaymentMethodPatch(body);
    if (!validated.ok) {
      return c.json({ error: validated.error }, 400);
    }

    let writeToken = caller.idToken;
    try {
      const saToken = await mintServiceAccountFirestoreToken(c.env);
      if (saToken) writeToken = saToken;
    } catch {
      writeToken = caller.idToken;
    }

    const existingMeta = await fsGetRawDocWithMeta(
      c.env,
      'siteSettings',
      'global',
      writeToken
    ).catch(() => null);
    const existingSettings = existingMeta
      ? fromFirestoreDoc<SiteSettings>({
          name: 'siteSettings/global',
          fields: existingMeta.fields,
        })
      : null;
    const prevMethods = resolvePaymentMethodsMap(existingSettings?.paymentConfig);
    const previousMethod = prevMethods[rawMethodId];
    const nextMethods = {
      ...prevMethods,
      [rawMethodId]: validated.value,
    };

    if (existingMeta) {
      await fsCommit(
        c.env,
        [
          {
            collection: 'siteSettings',
            docId: 'global',
            fields: {
              paymentConfig: {
                methods: {
                  [rawMethodId]: validated.value,
                },
              },
            },
            updateMaskPaths: [`paymentConfig.methods.${rawMethodId}`],
            serverTimestampFields: ['updatedAt'],
            mustExist: true,
          },
        ],
        writeToken
      );
    } else {
      await fsCommit(
        c.env,
        [
          {
            collection: 'siteSettings',
            docId: 'global',
            fields: {
              id: 'global',
              brandName: DEFAULT_SITE_SETTINGS.brandName,
              footerSummary: DEFAULT_SITE_SETTINGS.footerSummary,
              contactEmail: DEFAULT_SITE_SETTINGS.contactEmail,
              contactPhone: DEFAULT_SITE_SETTINGS.contactPhone,
              contactAddress: DEFAULT_SITE_SETTINGS.contactAddress,
              navItems: DEFAULT_SITE_SETTINGS.navItems,
              paymentConfig: {
                ...(DEFAULT_SITE_SETTINGS.paymentConfig || {
                  methodName: '',
                  accountNumber: '',
                  accountHolderName: '',
                  qrImageUrl: '',
                  instructions: '',
                }),
                methods: nextMethods,
              },
              themeConfig: DEFAULT_SITE_SETTINGS.themeConfig,
              isPublic: true,
            },
            serverTimestampFields: ['updatedAt'],
            mustExist: false,
          },
        ],
        writeToken
      );
    }

    // Best-effort cleanup of replaced/removed ImageKit QR asset after successful save.
    if (
      previousMethod.qrImageFileId &&
      previousMethod.qrImageFileId !== validated.value.qrImageFileId &&
      isImageKitConfigured(c.env)
    ) {
      await deleteImageKitFile(c.env, previousMethod.qrImageFileId).catch((cleanupErr) => {
        console.warn('[admin/payment-methods] Failed to clean up replaced QR file', {
          methodId: rawMethodId,
          reason: sanitizeImageKitError(c.env, cleanupErr),
        });
      });
    }

    return c.json({
      ok: true,
      methodId: rawMethodId,
      method: validated.value,
      methods: nextMethods,
    });
  } catch (err) {
    return errorResponse(c, err, 'Unable to update payment method configuration.');
  }
});

app.post('/api/admin/payment-methods/:methodId/qr', requireAuth, async (c) => {
  try {
    const caller = c.get('verifiedCaller');
    const membership = await resolveCallerMembership(c.env, caller);
    if (!membership.isAdmin) {
      return c.json({ error: 'Administrator privileges required.' }, 403);
    }

    const rawMethodId = String(c.req.param('methodId') || '').trim().toLowerCase();
    if (!isValidPaymentMethodId(rawMethodId)) {
      return c.json(
        { error: 'Invalid payment method. Supported values: kbzpay, wavepay, ayapay.' },
        400
      );
    }

    const form = await c.req.formData().catch(() => null);
    if (!form) {
      return c.json({ error: 'Expected multipart/form-data QR image upload.' }, 400);
    }
    const fileEntry = form.get('file');
    if (!(fileEntry instanceof File) || fileEntry.size === 0) {
      return c.json({ error: 'Please select a non-empty QR image file.' }, 400);
    }
    if (fileEntry.size > MAX_PAYMENT_QR_BYTES) {
      return c.json({ error: 'QR image must be 5 MB or smaller.' }, 400);
    }

    const bytes = new Uint8Array(await fileEntry.arrayBuffer());
    const check = validatePaymentScreenshotBytes(bytes, fileEntry.name, fileEntry.type);
    if (!check.valid) {
      return c.json(
        {
          error: check.error.replace(/payment screenshot/gi, 'QR image'),
        },
        400
      );
    }

    if (hasPartialImageKitConfig(c.env)) {
      return c.json(
        {
          error:
            'ImageKit configuration is incomplete. Set IMAGEKIT_URL_ENDPOINT, IMAGEKIT_PUBLIC_KEY, and IMAGEKIT_PRIVATE_KEY.',
        },
        500
      );
    }
    if (!isImageKitConfigured(c.env)) {
      return c.json(
        {
          error:
            'ImageKit is not configured on this server. Configure IMAGEKIT_URL_ENDPOINT, IMAGEKIT_PUBLIC_KEY, and IMAGEKIT_PRIVATE_KEY to upload QR codes.',
        },
        503
      );
    }

    const uniqueName = `qr-${rawMethodId}-${Date.now()}-${crypto.randomUUID().slice(0, 8)}${check.ext}`;
    const uploaded = await uploadBufferToImageKit(c.env, {
      bytes,
      fileName: uniqueName,
      mimeType: check.normalizedMime,
      folder: '/eclub4u/payment-qr',
      isPrivateFile: false,
      tags: ['payment-qr', rawMethodId],
    });

    return c.json({
      ok: true,
      methodId: rawMethodId,
      url: uploaded.url,
      fileId: uploaded.fileId,
      filePath: uploaded.filePath,
      filename: safeBasename(fileEntry.name || uniqueName).slice(0, 160),
      mimeType: check.normalizedMime,
      sizeBytes: bytes.byteLength,
      storageProvider: 'imagekit',
    });
  } catch (err) {
    return errorResponse(c, err, 'Unable to upload payment QR code.');
  }
});

// 4. POST /api/upload
app.post('/api/upload', requireAuth, async (c) => {
  try {
    const ip = getClientIp(c);
    const rate = await hitRateLimit(c.env, {
      bucket: `upload:${ip}`,
      windowMs: UPLOAD_RATE_WINDOW_MS,
      maxCount: 60,
    }).catch(() => ({ allowed: true }));
    if (!rate.allowed) {
      return c.json({ error: 'Too many uploads. Please wait a few minutes and try again.' }, 429);
    }

    const caller = c.get('verifiedCaller');
    const form = await c.req.formData().catch(() => null);
    if (!form) {
      return c.json({ error: 'Expected multipart/form-data upload.' }, 400);
    }

    const fileEntry = form.get('file');
    if (!(fileEntry instanceof File) || fileEntry.size === 0) {
      return c.json({ error: 'No non-empty file provided.' }, 400);
    }
    if (fileEntry.size > 25 * 1024 * 1024) {
      return c.json({ error: 'File exceeds the 25 MB upload limit.' }, 400);
    }

    const originalName = fileEntry.name || 'upload.bin';
    const ext = getLowerExt(originalName);
    const rawMime = (fileEntry.type || '').split(';')[0].trim().toLowerCase();
    const isPdfCandidate =
      ext === '.pdf' || rawMime === 'application/pdf' || rawMime === 'application/x-pdf';
    const mime = rawMime || (ext === '.pdf' ? 'application/pdf' : 'application/octet-stream');

    const membership = await resolveCallerMembership(c.env, caller);
    const rawScope = String(form.get('scope') || c.req.query('scope') || '').trim();
    const scope =
      rawScope === 'public' ||
      rawScope === 'avatar' ||
      rawScope === 'lesson-media' ||
      rawScope === 'payment-qr' ||
      rawScope === 'payment-proof' ||
      rawScope === 'writing-attachment'
        ? rawScope
        : '';

    const isWritingScope = scope === 'writing-attachment';
    if (
      !isWritingScope &&
      (!ALLOWED_UPLOAD_EXTENSIONS.has(ext) ||
        (!isPdfCandidate && !isAllowedMime(mime)) ||
        (isPdfCandidate &&
          rawMime &&
          rawMime !== 'application/pdf' &&
          rawMime !== 'application/x-pdf' &&
          rawMime !== 'application/octet-stream'))
    ) {
      return c.json(
        { error: 'Unsupported file type. Allowed: images, audio, video, PDF, and documents.' },
        400
      );
    }

    if (!scope) return c.json({ error: 'A valid upload scope is required.' }, 400);
    if (scope === 'public' && !membership.isAdmin) {
      return c.json({ error: 'Only administrators can upload public website assets.' }, 403);
    }
    if (scope === 'payment-qr' && !membership.isAdmin) {
      return c.json({ error: 'Only administrators can upload payment QR images.' }, 403);
    }
    if (scope === 'lesson-media' && !membership.isAdmin && !membership.isTeacher) {
      return c.json({ error: 'Only administrators or instructors can upload lesson media.' }, 403);
    }
    if (scope === 'writing-attachment' && !membership.hasLessonAccess) {
      return c.json(
        { error: 'Lifetime Membership approval is required for writing attachments.' },
        403
      );
    }
    if (scope === 'payment-proof') {
      return c.json(
        {
          error:
            'Payment screenshots are processed in memory and delivered directly to Telegram upon payment submission.',
        },
        400
      );
    }

    const bytes = new Uint8Array(await fileEntry.arrayBuffer());
    let effectiveMime = mime;
    if (scope === 'writing-attachment') {
      const writingCheck = validateWritingAttachmentBytes(bytes, originalName, rawMime);
      if (!writingCheck.valid) {
        return c.json({ error: writingCheck.error }, 400);
      }
      effectiveMime = writingCheck.normalizedMime;
    } else if (isPdfCandidate) {
      const pdfCheck = validatePdfBytes(bytes, originalName, rawMime);
      if (!pdfCheck.valid) {
        return c.json({ error: pdfCheck.error }, 400);
      }
      effectiveMime = pdfCheck.normalizedMime;
    }
    const uniqueName = `${caller.uid.slice(0, 12)}-${Date.now()}-${crypto.randomUUID()}${ext}`;

    if (scope === 'avatar') {
      if (!ALLOWED_IMAGE_EXTENSIONS.has(ext)) {
        return c.json({ error: 'Profile pictures must be JPG, PNG, WebP, or GIF images.' }, 400);
      }
      if (bytes.byteLength > 5 * 1024 * 1024) {
        return c.json({ error: 'Profile picture must be 5 MB or smaller.' }, 400);
      }
      const apiOrigin = resolveApiPublicOrigin(c);
      const uploaded = await uploadOptionalStorageObject(c.env, {
        scope: 'avatar',
        bytes,
        uniqueName,
        mimeType: mime,
      });
      if (uploaded.storageProvider === 'imagekit') {
        return c.json({
          url: uploaded.url,
          filename: originalName,
          storedName: uploaded.storedName || uniqueName,
          fileId: uploaded.fileId,
          filePath: uploaded.filePath,
          mimeType: mime,
          sizeBytes: bytes.byteLength,
          category: 'image',
          storageProvider: 'imagekit',
        });
      }
      return c.json({
        url: formatBackendMediaUrl(`/uploads/avatars/${uniqueName}`, apiOrigin),
        filename: originalName,
        storedName: uniqueName,
        mimeType: mime,
        sizeBytes: bytes.byteLength,
        category: 'image',
        storageProvider: 'cloudflare-r2',
      });
    }

    if (scope === 'payment-qr') {
      if (!ALLOWED_IMAGE_EXTENSIONS.has(ext) || !mime.startsWith('image/')) {
        return c.json({ error: 'Payment QR codes must be JPG, PNG, WebP, or GIF images.' }, 400);
      }
      if (bytes.byteLength > 10 * 1024 * 1024) {
        return c.json({ error: 'Payment QR image must be 10 MB or smaller.' }, 400);
      }
      const apiOrigin = resolveApiPublicOrigin(c);
      const uploaded = await uploadOptionalStorageObject(c.env, {
        scope: 'payment-qr',
        bytes,
        uniqueName,
        mimeType: mime,
      });
      if (uploaded.storageProvider === 'imagekit') {
        return c.json({
          url: uploaded.url,
          filename: originalName,
          storedName: uploaded.storedName || uniqueName,
          fileId: uploaded.fileId,
          filePath: uploaded.filePath,
          mimeType: mime,
          sizeBytes: bytes.byteLength,
          category: 'image',
          storageProvider: 'imagekit',
        });
      }
      return c.json({
        url: formatBackendMediaUrl(`/uploads/public/${uniqueName}`, apiOrigin),
        filename: originalName,
        storedName: uniqueName,
        mimeType: mime,
        sizeBytes: bytes.byteLength,
        category: 'image',
        storageProvider: 'cloudflare-r2',
      });
    }

    if (scope === 'public') {
      const apiOrigin = resolveApiPublicOrigin(c);
      const uploaded = await uploadOptionalStorageObject(c.env, {
        scope: 'public',
        bytes,
        uniqueName,
        mimeType: effectiveMime,
      });
      if (uploaded.storageProvider === 'imagekit') {
        return c.json({
          url: uploaded.url,
          filename: originalName,
          storedName: uploaded.storedName || uniqueName,
          fileId: uploaded.fileId,
          filePath: uploaded.filePath,
          mimeType: effectiveMime,
          sizeBytes: bytes.byteLength,
          category: inferUploadCategory(effectiveMime),
          storageProvider: 'imagekit',
        });
      }
      return c.json({
        url: formatBackendMediaUrl(`/uploads/public/${uniqueName}`, apiOrigin),
        filename: originalName,
        storedName: uniqueName,
        mimeType: effectiveMime,
        sizeBytes: bytes.byteLength,
        category: inferUploadCategory(effectiveMime),
        storageProvider: 'cloudflare-r2',
      });
    }

    // Lesson audio & writing attachments use ImageKit private storage when configured;
    // optional Cloudflare R2 remains available only if explicitly configured later.
    const isLessonAudio =
      scope === 'lesson-media' &&
      (ALLOWED_LESSON_AUDIO_EXTENSIONS.has(ext) || effectiveMime.startsWith('audio/'));
    const uploaded = await uploadOptionalStorageObject(c.env, {
      scope,
      bytes,
      uniqueName,
      mimeType: effectiveMime,
      isLessonAudio,
    });
    const apiOrigin = resolveApiPublicOrigin(c);
    if (uploaded.storageProvider === 'imagekit') {
      const resultUrl =
        scope === 'writing-attachment' && uploaded.filePath
          ? formatBackendMediaUrl(
              `/api/private/writing-attachments/ik-${encodeURIComponent(
                uploaded.filePath.replace(/^\/+/, '')
              )}`,
              apiOrigin
            )
          : uploaded.url;
      return c.json({
        url: resultUrl,
        filename: originalName,
        storedName: uploaded.storedName || uniqueName,
        fileId: uploaded.fileId,
        filePath: uploaded.filePath,
        mimeType: effectiveMime,
        sizeBytes: bytes.byteLength,
        category:
          scope === 'writing-attachment' ? inferUploadCategory(effectiveMime) : 'audio',
        storageProvider: 'imagekit',
      });
    }

    const objectKey = uploaded.objectKey || `${scope === 'lesson-media' ? 'lessons' : 'writing-attachments'}/${uniqueName}`;
    const resultUrl =
      scope === 'lesson-media'
        ? `r2://${objectKey}`
        : formatBackendMediaUrl(
            `/api/private/writing-attachments/r2-${encodeURIComponent(uniqueName)}`,
            apiOrigin
          );

    return c.json({
      url: resultUrl,
      filename: originalName,
      storedName: uniqueName,
      mimeType: effectiveMime,
      sizeBytes: bytes.byteLength,
      category: inferUploadCategory(effectiveMime),
      storageProvider: 'cloudflare-r2',
    });
  } catch (err) {
    return errorResponse(c, err, 'Upload failed.');
  }
});

// 5. GET /api/admin/imagekit/auth
app.get('/api/admin/imagekit/auth', requireAuth, async (c) => {
  try {
    const caller = c.get('verifiedCaller');
    const membership = await resolveCallerMembership(c.env, caller);
    if (!membership.isAdmin && !membership.isTeacher) {
      return c.json(
        { error: 'Only administrators or instructors can request ImageKit upload signatures.' },
        403
      );
    }
    if (!isImageKitConfigured(c.env)) {
      return c.json(
        {
          error:
            'ImageKit is not configured on this server. Set IMAGEKIT_URL_ENDPOINT, IMAGEKIT_PUBLIC_KEY, and IMAGEKIT_PRIVATE_KEY.',
        },
        503
      );
    }
    c.header('Cache-Control', 'private, no-store');
    return c.json(await getImageKitUploadAuthParams(c.env));
  } catch (err) {
    return errorResponse(c, err, 'Unable to generate ImageKit upload auth.');
  }
});

// 6. POST /api/payments/submit (Telegram FIRST -> CFO handoff SECOND)
app.post('/api/payments/submit', requireAuth, async (c) => {
  const caller = c.get('verifiedCaller');
  const lockKey = `submit:${caller.uid}`;
  let locked = false;

  try {
    const uidRate = await hitRateLimit(c.env, {
      bucket: `pay-uid:${caller.uid}`,
      windowMs: PAYMENT_RATE_WINDOW_MS,
      maxCount: 5,
      cooldownMs: PAYMENT_COOLDOWN_MS,
    });
    if (!uidRate.allowed) {
      return c.json(
        {
          error:
            uidRate.reason === 'cooldown'
              ? 'Please wait a few seconds before submitting again.'
              : 'Too many payment submissions in a short period. Please wait 15 minutes or check your pending status.',
        },
        429
      );
    }

    const ipRate = await hitRateLimit(c.env, {
      bucket: `pay-ip:${getClientIp(c)}`,
      windowMs: PAYMENT_RATE_WINDOW_MS,
      maxCount: 30,
    });
    if (!ipRate.allowed) {
      return c.json(
        {
          error:
            'Too many payment submissions from this network in a short period. Please wait 15 minutes.',
        },
        429
      );
    }

    const acquired = await acquireInFlightLock(c.env, lockKey, 45_000);
    if (!acquired) {
      return c.json(
        { error: 'Your payment submission is already being processed. Please wait.' },
        409
      );
    }
    locked = true;

    const contentType = (c.req.header('content-type') || '').toLowerCase();
    let transactionId = '';
    let paymentDate = '';
    let paymentMethod = '';
    let rawPlanId = '';
    let rawIdempotencyKey = '';
    let submittedPreferredLanguage: string | null = null;
    let screenshotFile: File | null = null;

    if (contentType.includes('multipart/form-data')) {
      const form = await c.req.formData().catch(() => null);
      if (!form) return c.json({ error: 'Invalid multipart payment submission.' }, 400);
      transactionId = String(form.get('transactionId') || '').trim().slice(0, 200);
      paymentDate = String(form.get('paymentDate') || '').trim().slice(0, 40);
      paymentMethod = String(form.get('paymentMethod') || '').trim().slice(0, 120);
      rawPlanId = String(form.get('planId') || '').trim();
      rawIdempotencyKey = String(form.get('idempotencyKey') || '').trim();
      const rawLang = form.get('preferredLanguage');
      if (rawLang === 'en' || rawLang === 'my') submittedPreferredLanguage = rawLang;
      const entry = form.get('screenshot');
      if (entry instanceof File) screenshotFile = entry;
    } else {
      const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
      transactionId = String(body.transactionId || '').trim().slice(0, 200);
      paymentDate = String(body.paymentDate || '').trim().slice(0, 40);
      paymentMethod = String(body.paymentMethod || '').trim().slice(0, 120);
      rawPlanId = String(body.planId || '').trim();
      rawIdempotencyKey = String(body.idempotencyKey || '').trim();
      if (body.preferredLanguage === 'en' || body.preferredLanguage === 'my') {
        submittedPreferredLanguage = body.preferredLanguage;
      }
    }

    const selectedPaymentMethod = parseSubmittedPaymentMethodId(paymentMethod);
    if (!selectedPaymentMethod) {
      return c.json(
        {
          error:
            'Please select a valid official payment method (KBZPay, WavePay, or AYA Pay).',
        },
        400
      );
    }
    paymentMethod = selectedPaymentMethod;

    const idempotencyKey = /^[a-zA-Z0-9_-]{8,80}$/.test(rawIdempotencyKey)
      ? rawIdempotencyKey
      : '';
    const idempotencyKvKey = idempotencyKey
      ? `pay_idem:${caller.uid}:${idempotencyKey}`
      : '';

    if (idempotencyKvKey) {
      const existingReceipt = await stateKvGet<Record<string, unknown>>(
        c.env,
        idempotencyKvKey
      ).catch(() => null);
      if (existingReceipt && typeof existingReceipt.subscriptionId === 'string') {
        return c.json({ ...existingReceipt, idempotentReplay: true }, 200);
      }
    }

    const membership = await resolveCallerMembership(c.env, caller);
    if (membership.hasLessonAccess && membership.profile?.lifetimeAccess && !membership.isAdmin) {
      return c.json({ error: 'Your Lifetime Membership is already active.' }, 400);
    }
    if (membership.membershipStatus === 'pending' && !membership.isAdmin) {
      return c.json({ error: 'Your payment is already waiting for admin approval.' }, 409);
    }
    if (membership.profile?.pendingSubscriptionId && !membership.isAdmin) {
      const pendingSub = await fsGetDoc<MembershipSubscription>(
        c.env,
        'membershipSubscriptions',
        membership.profile.pendingSubscriptionId,
        caller.idToken
      ).catch(() => null);
      if (pendingSub && pendingSub.status === 'pending_verification') {
        return c.json(
          { error: 'Your upgrade payment is already waiting for admin approval.' },
          409
        );
      }
    }

    if (submittedPreferredLanguage === 'en' || submittedPreferredLanguage === 'my') {
      await setSavedUserLanguage(c.env, caller.uid, submittedPreferredLanguage).catch(() => {});
    }

    // Authoritative customer identity strictly from verified Firebase Auth caller + Firestore profile.
    // Client-submitted fullName/email values are intentionally ignored for security.
    const authoritativeEmail = (caller.email || membership.profile?.email || '').trim().slice(0, 200);
    // Always prioritize the latest saved Firestore profile name over a potentially stale OAuth token claim.
    const authoritativeName = resolveAuthoritativeCustomerName({
      profileName: membership.profile?.displayName,
      tokenName: caller.name,
      email: authoritativeEmail,
    });

    const requestedPlanId = isValidFirestoreId(rawPlanId) ? rawPlanId : 'plan_lifetime';
    if (!authoritativeName) {
      return c.json(
        {
          error:
            'Your account name is missing. Please update your full name in Student Profile before submitting payment.',
        },
        400
      );
    }
    if (!authoritativeEmail || !isValidEmailAddress(authoritativeEmail)) {
      return c.json(
        {
          error:
            'Your account email address is missing or invalid. Please update your account email before submitting payment.',
        },
        400
      );
    }
    // paymentDate is optional from clients; derive YYYY-MM-DD in Asia/Yangon business timezone.
    paymentDate = resolveBusinessPaymentDate(paymentDate, new Date());
    if (!screenshotFile) {
      return c.json(
        { error: 'Please upload your payment screenshot (JPG, JPEG, PNG, or WebP, max 5 MB).' },
        400
      );
    }

    const rawBytes = new Uint8Array(await screenshotFile.arrayBuffer());
    const check = validatePaymentScreenshotBytes(
      rawBytes,
      screenshotFile.name,
      screenshotFile.type
    );
    if (!check.valid) {
      return c.json({ error: check.error }, 400);
    }

    const screenshotSha256 = await sha256HexBytes(rawBytes);
    const validatedImage = {
      bytes: rawBytes,
      filename: safeBasename(screenshotFile.name || `receipt${check.ext}`).slice(0, 180) || `receipt${check.ext}`,
      mimeType: check.normalizedMime,
      sizeBytes: rawBytes.byteLength,
      sha256: screenshotSha256,
    };

    let paymentFirestoreToken: string | null = null;
    try {
      paymentFirestoreToken = await mintServiceAccountFirestoreToken(c.env);
    } catch {
      console.warn('[payments/submit] service account token mint failed', {
        stage: 'service_account_token',
        httpStatus: 503,
      });
      throw new HttpError(
        503,
        'Server Firestore authentication is unavailable. Payment request was not created.'
      );
    }
    if (!paymentFirestoreToken) {
      console.warn('[payments/submit] service account token unavailable', {
        stage: 'service_account_token',
        httpStatus: 503,
      });
      throw new HttpError(
        503,
        'Server Firestore authentication is unavailable. Payment request was not created.'
      );
    }

    const normalizedTx = normalizeTransactionIdCanonical(transactionId);
    let duplicateCheckFailed = false;
    const [existingSubs, resolvedPlan, siteSettingsDoc] = await Promise.all([
      fsQueryDocsByField<MembershipSubscription>(
        c.env,
        'membershipSubscriptions',
        'userId',
        caller.uid,
        paymentFirestoreToken,
        50
      ).catch((queryErr) => {
        duplicateCheckFailed = true;
        console.warn('[payments/submit] duplicate check query failed', {
          stage: 'duplicate_check',
          httpStatus: queryErr instanceof HttpError ? queryErr.status : 500,
        });
        return [] as MembershipSubscription[];
      }),
      fsGetDoc<MembershipPlan>(
        c.env,
        'membershipPlans',
        requestedPlanId,
        paymentFirestoreToken
      ).catch((planErr) => {
        console.warn('[payments/submit] plan lookup failed', {
          stage: 'plan_lookup',
          httpStatus: planErr instanceof HttpError ? planErr.status : 500,
        });
        return null;
      }),
      fsGetDoc<SiteSettings>(
        c.env,
        'siteSettings',
        'global',
        paymentFirestoreToken
      ).catch((settingsErr) => {
        console.warn('[payments/submit] siteSettings lookup failed', {
          stage: 'payment_methods_lookup',
          httpStatus: settingsErr instanceof HttpError ? settingsErr.status : 500,
        });
        return null;
      }),
    ]);

    const configuredMethodsMap = resolvePaymentMethodsMap(siteSettingsDoc?.paymentConfig);
    const hasAnyEnabledMethod = PAYMENT_METHOD_IDS.some(
      (id) => configuredMethodsMap[id].enabled
    );
    if (!hasAnyEnabledMethod) {
      return c.json(
        {
          error:
            'No payment methods are currently enabled by the administrator. Please try again later or contact support.',
        },
        400
      );
    }
    const selectedMethodCfg = configuredMethodsMap[selectedPaymentMethod];
    if (!selectedMethodCfg || !selectedMethodCfg.enabled) {
      return c.json(
        {
          error:
            'The selected payment method is not currently enabled. Please choose an available payment method.',
        },
        400
      );
    }

    if (!membership.isAdmin) {
      if (existingSubs.some((item) => item.status === 'pending_verification')) {
        return c.json({ error: 'Your payment is already waiting for admin approval.' }, 409);
      }
    }
    if (normalizedTx) {
      const userDup = findNormalizedDuplicateSubscriptions(existingSubs, transactionId);
      if (userDup.length > 0) {
        return c.json(
          { error: 'This Transaction ID has already been submitted for verification.' },
          409
        );
      }
      // Global cross-customer duplicate check across ALL payment records (exact + normalized)
      const [globalNormMatches, globalExactMatches] = await Promise.all([
        fsQueryDocsByField<MembershipSubscription>(
          c.env,
          'membershipSubscriptions',
          'normalizedTransactionId',
          normalizedTx,
          paymentFirestoreToken,
          10
        ).catch(() => null),
        fsQueryDocsByField<MembershipSubscription>(
          c.env,
          'membershipSubscriptions',
          'transactionId',
          transactionId.trim(),
          paymentFirestoreToken,
          10
        ).catch(() => null),
      ]);
      if (globalNormMatches === null && globalExactMatches === null) {
        duplicateCheckFailed = true;
      } else {
        const merged = [...(globalNormMatches || []), ...(globalExactMatches || [])];
        const globalDup = findNormalizedDuplicateSubscriptions(merged, transactionId);
        if (globalDup.length > 0) {
          return c.json(
            {
              error:
                'This Transaction ID has already been used on another payment record. If this is an error, contact support for manual verification.',
            },
            409
          );
        }
      }
    }
    if (
      existingSubs.some(
        (item) =>
          item.status !== 'rejected' &&
          typeof item.screenshotSha256 === 'string' &&
          item.screenshotSha256 === screenshotSha256
      )
    ) {
      return c.json(
        { error: 'This payment screenshot has already been submitted for verification.' },
        409
      );
    }

    const fallbackPlan = DEFAULT_MEMBERSHIP_PLANS.find((p) => p.id === requestedPlanId) || null;
    if (!resolvedPlan && !fallbackPlan) {
      return c.json({ error: 'Selected membership plan was not found.' }, 400);
    }
    const authoritativePlan: MembershipPlan = {
      ...(fallbackPlan || DEFAULT_MEMBERSHIP_PLANS[2]),
      ...(resolvedPlan || {}),
    };
    if (authoritativePlan.isPublished === false) {
      return c.json({ error: 'This membership plan is currently disabled.' }, 400);
    }

    const planId = authoritativePlan.id;
    const planName = (authoritativePlan.name || 'Membership Plan').trim().slice(0, 100);
    const amount = Math.max(0, Number(authoritativePlan.priceAmount ?? 10000));
    const currency = (authoritativePlan.currency || 'MMK').trim().slice(0, 16);
    const durationDays =
      typeof authoritativePlan.durationDays === 'number' && !Number.isNaN(authoritativePlan.durationDays)
        ? Math.max(0, Math.min(36500, Math.round(authoritativePlan.durationDays)))
        : fallbackPlan?.durationDays ?? 0;
    const durationLabel = (authoritativePlan.durationLabel || '').trim().slice(0, 100);
    const planAllowedModules =
      Array.isArray(authoritativePlan.allowedModules) && authoritativePlan.allowedModules.length > 0
        ? authoritativePlan.allowedModules.filter((m): m is SkillModule =>
            ALL_SKILL_MODULES.includes(m)
          )
        : [...ALL_SKILL_MODULES];

    if (Number.isNaN(amount) || amount < 0 || amount > 100_000_000) {
      return c.json({ error: 'Invalid payment amount.' }, 400);
    }

    const subId = `sub_${Date.now()}_${randomHex(4)}`;
    const submittedAtIso = new Date().toISOString();

    // Store payment screenshot in private ImageKit folder before Firestore commit (never public; cleanup on commit failure).
    let uploadedIkFileId = '';
    let uploadedIkFilePath = '';
    let imagekitUploadStatus: 'stored' | 'failed' | 'unconfigured' = isImageKitConfigured(c.env)
      ? 'failed'
      : hasPartialImageKitConfig(c.env)
        ? 'failed'
        : 'unconfigured';
    let imagekitUploadError = '';

    if (isImageKitConfigured(c.env)) {
      const ikExt = getLowerExt(validatedImage.filename) || '.jpg';
      const uniqueIkName = `pay_${subId}_${randomHex(4)}${ikExt}`;
      try {
        const ikResult = await uploadBufferToImageKit(c.env, {
          bytes: validatedImage.bytes,
          fileName: uniqueIkName,
          mimeType: validatedImage.mimeType,
          folder: '/eclub4u/payment-proofs',
          isPrivateFile: true,
          tags: ['payment-proof', 'student-submit'],
        });
        uploadedIkFileId = ikResult.fileId;
        uploadedIkFilePath = ikResult.filePath;
        imagekitUploadStatus = 'stored';
      } catch (ikErr) {
        imagekitUploadError = sanitizeImageKitError(c.env, ikErr);
        console.warn('[payments/submit] ImageKit private upload failed', {
          subscriptionId: subId,
          reason: imagekitUploadError,
        });
      }
    } else if (hasPartialImageKitConfig(c.env)) {
      imagekitUploadError = 'ImageKit configuration is incomplete. Manual review required.';
      console.warn('[payments/submit] ImageKit partial configuration detected', {
        subscriptionId: subId,
      });
    }

    const subFields: Record<string, unknown> = {
      id: subId,
      userId: caller.uid,
      userEmail: authoritativeEmail,
      userName: authoritativeName,
      fullName: authoritativeName,
      planId,
      planName,
      billingType: authoritativePlan.billingType === 'recurring' ? 'recurring' : 'one_time',
      billingCycle: 'one_time',
      durationDays,
      durationLabel,
      allowedModules: planAllowedModules,
      amount,
      currency,
      paymentVerified: false,
      source: 'web_app',
      ...(transactionId ? { paymentReference: transactionId, transactionId } : {}),
      ...(normalizedTx ? { normalizedTransactionId: normalizedTx } : {}),
      paymentDate,
      ...(idempotencyKey ? { idempotencyKey } : {}),
      screenshotAttached: imagekitUploadStatus === 'stored',
      screenshotSha256: validatedImage.sha256,
      screenshotStorageMode: imagekitUploadStatus === 'stored' ? 'imagekit' : 'telegram-group',
      ...(imagekitUploadStatus === 'stored'
        ? {
            screenshotUrl: `/api/private/payment-proofs/ik-${encodeURIComponent(subId)}`,
            screenshotStorageFileId: uploadedIkFileId,
            screenshotStorageFilePath: uploadedIkFilePath,
            imagekitStorageStatus: 'stored',
          }
        : imagekitUploadStatus === 'failed'
          ? {
              imagekitStorageStatus: 'failed',
              imagekitStorageError: imagekitUploadError.slice(0, 390),
            }
          : {}),
      screenshotFilename: validatedImage.filename,
      screenshotMimeType: validatedImage.mimeType,
      screenshotSizeBytes: validatedImage.sizeBytes,
      telegramNotificationStatus: 'pending',
      status: 'pending_verification',
    };
    if (paymentMethod) subFields.paymentMethod = paymentMethod;

    const keepApprovedForUpgrade = Boolean(
      membership.profile?.membershipStatus === 'approved' && !membership.isExpired
    );
    const writes: CommitWriteInput[] = [
      {
        collection: 'membershipSubscriptions',
        docId: subId,
        fields: subFields,
        serverTimestampFields: ['createdAt', 'updatedAt'],
        mustExist: false,
      },
      membership.profile
        ? {
            collection: 'users',
            docId: caller.uid,
            fields: keepApprovedForUpgrade
              ? { pendingSubscriptionId: subId }
              : { membershipStatus: 'pending', pendingSubscriptionId: subId },
            updateMaskPaths: keepApprovedForUpgrade
              ? ['pendingSubscriptionId']
              : ['membershipStatus', 'pendingSubscriptionId'],
            serverTimestampFields: ['updatedAt'],
            mustExist: true,
          }
        : {
            collection: 'users',
            docId: caller.uid,
            fields: {
              uid: caller.uid,
              displayName: authoritativeName,
              email: authoritativeEmail,
              role: 'student',
              membershipTier: 'free',
              membershipStatus: 'pending',
              lifetimeAccess: false,
              pendingSubscriptionId: subId,
            },
            serverTimestampFields: ['createdAt', 'updatedAt'],
            mustExist: false,
          },
    ];

    const userWriteBranch = !membership.profile
      ? 'create'
      : keepApprovedForUpgrade
        ? 'update-keep-approved'
        : 'update-set-pending';

    try {
      await fsCommit(c.env, writes, paymentFirestoreToken);
    } catch (commitErr) {
      if (uploadedIkFileId && isImageKitConfigured(c.env)) {
        await deleteImageKitFile(c.env, uploadedIkFileId).catch((cleanupErr) => {
          console.warn('[payments/submit] Orphan ImageKit cleanup failed', {
            subscriptionId: subId,
            reason: sanitizeImageKitError(c.env, cleanupErr),
          });
        });
      }
      const httpStatus = commitErr instanceof HttpError ? commitErr.status : 500;
      const googleStatus =
        commitErr instanceof FirestoreError ? commitErr.googleStatus : undefined;
      const googleReason =
        commitErr instanceof FirestoreError ? commitErr.googleReason : undefined;
      console.warn('[payments/submit] initial commit failed', {
        stage: 'initial_commit',
        httpStatus,
        branch: userWriteBranch,
        ...(googleStatus ? { googleStatus } : {}),
        ...(googleReason ? { googleReason } : {}),
      });
      if (commitErr instanceof HttpError && commitErr.status === 403) {
        const rawUserFields = membership.profile
          ? await fsGetRawDoc(c.env, 'users', caller.uid, paymentFirestoreToken).catch(() => null)
          : null;
        const metaParts = [
          `stage: initial_commit`,
          `httpStatus: 403`,
          `branch: ${userWriteBranch}`,
          ...(googleStatus ? [`googleStatus: ${googleStatus}`] : []),
          ...(googleReason ? [`googleReason: ${googleReason}`] : []),
          ...(rawUserFields ? [`fields: ${Object.keys(rawUserFields).length}`] : []),
        ];
        throw new HttpError(403, `${commitErr.message} [${metaParts.join(', ')}]`);
      }
      throw commitErr;
    }

    // Non-blocking enqueue for direct Google Sheets sync outbox
    await enqueueSheetsSubscriptionSync(c.env, {
      subscriptionId: subId,
      userId: caller.uid,
      eventType: 'Payment Submitted',
      newStatus: 'pending_verification',
      actor: authoritativeEmail,
      source: 'web_app',
      eventKey: 'submitted',
    });

    const ocrEnabled = isGeminiOcrAutoApprovalEnabled(c.env);
    const immediateResponsePayload = {
      subscriptionId: subId,
      membershipStatus: keepApprovedForUpgrade ? 'approved' : 'pending',
      paymentMethod: selectedPaymentMethod,
      paymentOcrStatus: ocrEnabled ? ('processing' as const) : ('disabled' as const),
      paymentOcrApproved: false,
      imagekitStorageStatus: imagekitUploadStatus,
      screenshotStorageMode: imagekitUploadStatus === 'stored' ? 'imagekit' : 'telegram-group',
      planId,
      planName,
      paymentDate,
      customerName: authoritativeName,
      customerEmail: authoritativeEmail,
      telegramNotificationStatus: 'pending' as const,
      telegramNotificationSent: false,
    };

    if (idempotencyKvKey) {
      await stateKvSet(c.env, idempotencyKvKey, immediateResponsePayload, 24 * 60 * 60 * 1000).catch(
        () => {}
      );
    }

    const envSnapshot = c.env;
    const callerUid = caller.uid;
    const postCommitPromise = (async () => {
      // 1. Gemini OCR Auto Approval (uses in-memory validatedImage.bytes directly; no redundant ImageKit re-download)
      if (ocrEnabled) {
        try {
          if (imagekitUploadStatus === 'failed') {
            const paymentOcrReason = imagekitUploadError
              ? `Private ImageKit screenshot upload failed: ${imagekitUploadError}. Review via Telegram or ask student to re-upload.`
              : 'Private ImageKit screenshot upload failed. Review via Telegram or ask student to re-upload.';
            await fsCommit(
              envSnapshot,
              [
                {
                  collection: 'membershipSubscriptions',
                  docId: subId,
                  fields: {
                    paymentOcrStatus: 'failed',
                    paymentOcrProvider: 'gemini',
                    paymentOcrError: paymentOcrReason.slice(0, 390),
                    paymentOcrProcessedAt: new Date().toISOString(),
                  },
                  updateMaskPaths: [
                    'paymentOcrStatus',
                    'paymentOcrProvider',
                    'paymentOcrError',
                    'paymentOcrProcessedAt',
                  ],
                  serverTimestampFields: ['updatedAt'],
                  mustExist: true,
                },
              ],
              paymentFirestoreToken
            ).catch(() => {});
            await recordPaymentAiProofUnavailable(envSnapshot, {
              paymentId: subId,
              userId: callerUid,
              errorCode: 'IMAGEKIT_UPLOAD_FAILED',
              reason: paymentOcrReason,
              firestoreToken: paymentFirestoreToken,
            }).catch(() => {});
          } else {
            const ocrResult = await verifyPaymentScreenshotWithGemini(envSnapshot, {
              imageBytes: validatedImage.bytes,
              mimeType: validatedImage.mimeType,
              expectedAmount: amount,
              expectedCurrency: currency,
              selectedPaymentMethod,
              expectedReceiverName: selectedMethodCfg.accountName || undefined,
              expectedReceiverPhone: selectedMethodCfg.accountNumber || undefined,
            });

            let ocrAutoApproved = false;
            let persistedResult = ocrResult;

            if (ocrResult.approved && ocrResult.status === 'completed') {
              let reservedTxId = '';
              try {
                if (duplicateCheckFailed) {
                  throw new Error(
                    'Duplicate check could not be completed. Manual review required.'
                  );
                }

                const effectiveTxId = normalizeTransactionIdCanonical(
                  transactionId || ocrResult.transactionId || ''
                );

                if (ocrResult.transactionId && !transactionId) {
                  const localDup = findNormalizedDuplicateSubscriptions(
                    existingSubs,
                    ocrResult.transactionId,
                    { excludeSubId: subId }
                  );
                  if (localDup.length > 0) {
                    throw new Error(
                      'Duplicate transaction ID detected from receipt OCR. Manual review required.'
                    );
                  }

                  const [globalNormMatches, globalExactMatches, globalRefMatches] = await Promise.all([
                    fsQueryDocsByField<MembershipSubscription>(
                      envSnapshot,
                      'membershipSubscriptions',
                      'normalizedTransactionId',
                      effectiveTxId,
                      paymentFirestoreToken,
                      10
                    ).catch(() => null),
                    fsQueryDocsByField<MembershipSubscription>(
                      envSnapshot,
                      'membershipSubscriptions',
                      'transactionId',
                      ocrResult.transactionId.trim(),
                      paymentFirestoreToken,
                      10
                    ).catch(() => null),
                    fsQueryDocsByField<MembershipSubscription>(
                      envSnapshot,
                      'membershipSubscriptions',
                      'paymentReference',
                      ocrResult.transactionId.trim(),
                      paymentFirestoreToken,
                      10
                    ).catch(() => null),
                  ]);
                  if (
                    globalNormMatches === null &&
                    globalExactMatches === null &&
                    globalRefMatches === null
                  ) {
                    throw new Error(
                      'Global duplicate transaction check unavailable. Manual review required.'
                    );
                  }
                  const combined = [
                    ...(globalNormMatches || []),
                    ...(globalExactMatches || []),
                    ...(globalRefMatches || []),
                  ];
                  const globalDup = findNormalizedDuplicateSubscriptions(
                    combined,
                    ocrResult.transactionId,
                    { excludeSubId: subId }
                  );
                  if (globalDup.length > 0) {
                    throw new Error(
                      'Duplicate transaction ID detected from receipt OCR. Manual review required.'
                    );
                  }
                }

                if (effectiveTxId && effectiveTxId.length >= 4) {
                  const reservation = await reserveProcessedTxAtomic(envSnapshot, effectiveTxId, subId);
                  if (!reservation.ok || reservation.duplicate || reservation.alreadyCommitted) {
                    throw new Error(
                      'This transaction ID has already been processed or is currently being verified. Manual review required.'
                    );
                  }
                  reservedTxId = effectiveTxId;
                }

                const [subDocMeta, userDocMeta] = await Promise.all([
                  fsGetRawDocWithMeta(
                    envSnapshot,
                    'membershipSubscriptions',
                    subId,
                    paymentFirestoreToken
                  ).catch(() => null),
                  fsGetRawDocWithMeta(envSnapshot, 'users', callerUid, paymentFirestoreToken).catch(
                    () => null
                  ),
                ]);

                if (!subDocMeta || !userDocMeta) {
                  throw new Error('Payment or user profile unavailable for automatic approval.');
                }

                const latestSubDoc = fromFirestoreDoc<MembershipSubscription>({
                  name: `membershipSubscriptions/${subId}`,
                  fields: subDocMeta.fields,
                });
                if (latestSubDoc.status !== 'pending_verification' || latestSubDoc.archived === true) {
                  throw new Error('Payment request is no longer pending verification.');
                }

                const targetUser = fromFirestoreDoc<UserProfile>({
                  name: `users/${callerUid}`,
                  fields: userDocMeta.fields,
                });

                const decision = buildMembershipDecisionWrites({
                  subId,
                  subDoc: latestSubDoc,
                  targetUser,
                  planFallback: authoritativePlan,
                  approve: true,
                  actorEmailOrId: 'Gemini OCR Auto Approval',
                  actorUid: 'gemini-ocr-auto',
                  now: new Date(),
                });

                const approvalWrites = decision.writes.map((write) => ({ ...write }));
                const subscriptionWrite = approvalWrites.find(
                  (write) => write.collection === 'membershipSubscriptions' && write.docId === subId
                );
                const userWrite = approvalWrites.find(
                  (write) => write.collection === 'users' && write.docId === callerUid
                );

                if (decision.alreadyProcessed || !subscriptionWrite || !userWrite) {
                  throw new Error('Automatic approval writes could not be prepared.');
                }

                if (subDocMeta.updateTime) {
                  subscriptionWrite.currentUpdateTime = subDocMeta.updateTime;
                }

                const ocrFields: Record<string, unknown> = {
                  paymentOcrStatus: 'completed',
                  paymentOcrProvider: ocrResult.provider,
                  paymentOcrModel: ocrResult.model,
                  paymentOcrResult: { ...ocrResult },
                  paymentOcrProcessedAt: ocrResult.processedAt,
                  paymentOcrError: '',
                };

                Object.assign(subscriptionWrite.fields, ocrFields);
                subscriptionWrite.updateMaskPaths = Array.from(
                  new Set([...(subscriptionWrite.updateMaskPaths || []), ...Object.keys(ocrFields)])
                );

                userWrite.fields.pendingSubscriptionId = '';
                userWrite.updateMaskPaths = Array.from(
                  new Set([...(userWrite.updateMaskPaths || []), 'pendingSubscriptionId'])
                );

                await fsCommit(envSnapshot, approvalWrites, paymentFirestoreToken);

                ocrAutoApproved = true;
                if (reservedTxId) {
                  await commitProcessedTxAtomic(envSnapshot, reservedTxId, subId).catch(() => {});
                }
                await enqueueSheetsSubscriptionSync(envSnapshot, {
                  subscriptionId: subId,
                  userId: callerUid,
                  eventType: 'New Subscription',
                  previousStatus: 'pending_verification',
                  newStatus: 'approved',
                  actor: 'Gemini OCR Auto Approval',
                  source: 'web_app',
                  eventKey: 'ocr_approved',
                });
              } catch (approvalErr) {
                if (reservedTxId) {
                  await releaseProcessedTxAtomic(envSnapshot, reservedTxId, subId).catch(() => {});
                }
                const safeReason = sanitizeOcrError(approvalErr, [
                  envSnapshot.GEMINI_API_KEY,
                  envSnapshot.IMAGEKIT_PRIVATE_KEY,
                  envSnapshot.IMAGEKIT_PUBLIC_KEY,
                  envSnapshot.IMAGEKIT_URL_ENDPOINT,
                ]);
                console.warn('[payments/submit] Gemini auto-approval failed; manual review required', {
                  subscriptionId: subId,
                  reason: safeReason,
                });
                const isManualReviewMsg = safeReason.toLowerCase().includes('manual review');
                persistedResult = {
                  ...ocrResult,
                  status: 'manual_review',
                  approved: false,
                  reason: isManualReviewMsg
                    ? safeReason
                    : 'OCR matched, but automatic membership activation could not be completed. Manual review required.',
                };
              }
            }

            if (!ocrAutoApproved) {
              await fsCommit(
                envSnapshot,
                [
                  {
                    collection: 'membershipSubscriptions',
                    docId: subId,
                    fields: {
                      paymentOcrStatus: persistedResult.status,
                      paymentOcrProvider: persistedResult.provider,
                      paymentOcrModel: persistedResult.model,
                      paymentOcrResult: { ...persistedResult },
                      paymentOcrProcessedAt: persistedResult.processedAt,
                      paymentOcrError:
                        persistedResult.status === 'failed'
                          ? persistedResult.reason.slice(0, 400)
                          : '',
                    },
                    updateMaskPaths: [
                      'paymentOcrStatus',
                      'paymentOcrProvider',
                      'paymentOcrModel',
                      'paymentOcrResult',
                      'paymentOcrProcessedAt',
                      'paymentOcrError',
                    ],
                    serverTimestampFields: ['updatedAt'],
                    mustExist: true,
                  },
                ],
                paymentFirestoreToken
              ).catch((persistErr) => {
                console.warn('[payments/submit] Unable to persist Gemini OCR result', {
                  subscriptionId: subId,
                  reason: sanitizeOcrError(persistErr, [envSnapshot.GEMINI_API_KEY]),
                });
              });

              if (persistedResult.status === 'failed') {
                if (
                  imagekitUploadStatus === 'stored' &&
                  hasDurablePaymentProof(uploadedIkFilePath)
                ) {
                  await recordPaymentAiFailure(envSnapshot, {
                    paymentId: subId,
                    userId: callerUid,
                    ocrResult: persistedResult,
                    proofAvailable: true,
                    screenshotStorageFilePath: uploadedIkFilePath,
                    firestoreToken: paymentFirestoreToken,
                  }).catch((retryErr) => {
                    console.warn('[payments/submit] Unable to enqueue payment AI retry job', {
                      subscriptionId: subId,
                      reason: sanitizeOcrError(retryErr, [envSnapshot.GEMINI_API_KEY]),
                    });
                  });
                } else {
                  await recordPaymentAiProofUnavailable(envSnapshot, {
                    paymentId: subId,
                    userId: callerUid,
                    errorCode: 'PROOF_UNAVAILABLE',
                    reason:
                      'Payment proof is not stored in private ImageKit; automatic AI retry is disabled. Manual review required.',
                    firestoreToken: paymentFirestoreToken,
                  }).catch(() => {});
                }
              }
            }
          }
        } catch (ocrErr) {
          const ocrSecrets = [
            envSnapshot.GEMINI_API_KEY,
            envSnapshot.IMAGEKIT_PRIVATE_KEY,
            envSnapshot.IMAGEKIT_PUBLIC_KEY,
            envSnapshot.IMAGEKIT_URL_ENDPOINT,
          ];
          const safeOcrErr = sanitizeOcrError(ocrErr, ocrSecrets);
          console.warn('[payments/submit] Gemini OCR failed unexpectedly', {
            subscriptionId: subId,
            reason: safeOcrErr,
          });
          await fsCommit(
            envSnapshot,
            [
              {
                collection: 'membershipSubscriptions',
                docId: subId,
                fields: {
                  paymentOcrStatus: 'failed',
                  paymentOcrProvider: 'gemini',
                  paymentOcrError: 'Unexpected Gemini OCR error. Manual review required.',
                  paymentOcrProcessedAt: new Date().toISOString(),
                },
                updateMaskPaths: [
                  'paymentOcrStatus',
                  'paymentOcrProvider',
                  'paymentOcrError',
                  'paymentOcrProcessedAt',
                ],
                serverTimestampFields: ['updatedAt'],
                mustExist: true,
              },
            ],
            paymentFirestoreToken
          ).catch(() => {});
          if (imagekitUploadStatus === 'stored' && hasDurablePaymentProof(uploadedIkFilePath)) {
            const unexpectedOcrResult = buildUnexpectedOcrFailureResult(ocrErr, ocrSecrets);
            await recordPaymentAiFailure(envSnapshot, {
              paymentId: subId,
              userId: callerUid,
              ocrResult: unexpectedOcrResult,
              proofAvailable: true,
              screenshotStorageFilePath: uploadedIkFilePath,
              firestoreToken: paymentFirestoreToken,
            }).catch((retryErr) => {
              console.warn('[payments/submit] Unable to classify unexpected OCR failure for retry', {
                subscriptionId: subId,
                reason: sanitizeOcrError(retryErr, ocrSecrets),
              });
            });
          } else {
            await recordPaymentAiProofUnavailable(envSnapshot, {
              paymentId: subId,
              userId: callerUid,
              errorCode:
                imagekitUploadStatus === 'failed'
                  ? 'IMAGEKIT_UPLOAD_FAILED'
                  : 'PROOF_UNAVAILABLE',
              reason:
                'Unexpected OCR error occurred and payment proof is not stored in private ImageKit. Manual review required.',
              firestoreToken: paymentFirestoreToken,
            }).catch(() => {});
          }
        }
      }

      // 2. Telegram forwarding (in-memory screenshot delivery)
      const tgLockKey = `tg:${subId}`;
      if (await acquireInFlightLock(envSnapshot, tgLockKey, 30_000).catch(() => true)) {
        try {
          const tgResult = await sendPaymentScreenshotToTelegram(envSnapshot, {
            subscriptionId: subId,
            studentName: authoritativeName,
            studentUid: callerUid,
            studentEmail: authoritativeEmail,
            planName,
            durationLabel: durationLabel || undefined,
            amount,
            currency,
            paymentMethod: paymentMethod || undefined,
            paymentDate,
            submittedAt: submittedAtIso,
            screenshotBytes: validatedImage.bytes,
            screenshotFilename: validatedImage.filename,
            screenshotMimeType: validatedImage.mimeType,
          });

          if (tgResult.ok) {
            await fsCommit(
              envSnapshot,
              [
                {
                  collection: 'membershipSubscriptions',
                  docId: subId,
                  fields: {
                    telegramNotificationStatus: 'sent',
                    telegramNotificationSentAt: new Date().toISOString(),
                    telegramMessageId: tgResult.messageId || '',
                    telegramChatType: tgResult.chatType || '',
                    telegramNotificationError: '',
                    screenshotAttached: true,
                  },
                  updateMaskPaths: [
                    'telegramNotificationStatus',
                    'telegramNotificationSentAt',
                    'telegramMessageId',
                    'telegramChatType',
                    'telegramNotificationError',
                    'screenshotAttached',
                  ],
                  serverTimestampFields: ['updatedAt'],
                  mustExist: true,
                },
              ],
              paymentFirestoreToken
            ).catch((statusErr) => {
              console.warn('[payments/submit] Telegram success status update commit failed', {
                stage: 'telegram_status_sent',
                httpStatus: statusErr instanceof HttpError ? statusErr.status : 500,
              });
            });
          } else {
            const telegramErrorMsg = tgResult.error || 'Unable to deliver payment screenshot to Telegram.';
            await fsCommit(
              envSnapshot,
              [
                {
                  collection: 'membershipSubscriptions',
                  docId: subId,
                  fields: {
                    telegramNotificationStatus: 'failed',
                    telegramNotificationError: telegramErrorMsg.slice(0, 390),
                    screenshotAttached: imagekitUploadStatus === 'stored',
                  },
                  updateMaskPaths: [
                    'telegramNotificationStatus',
                    'telegramNotificationError',
                    'screenshotAttached',
                  ],
                  serverTimestampFields: ['updatedAt'],
                  mustExist: true,
                },
              ],
              paymentFirestoreToken
            ).catch((statusErr) => {
              console.warn('[payments/submit] Telegram failure status update commit failed', {
                stage: 'telegram_status_failed',
                httpStatus: statusErr instanceof HttpError ? statusErr.status : 500,
              });
            });
          }
        } catch (tgErr) {
          console.warn('[payments/submit] Telegram background delivery failed', {
            subscriptionId: subId,
            reason: tgErr instanceof Error ? tgErr.message.slice(0, 220) : 'unknown',
          });
          await fsCommit(
            envSnapshot,
            [
              {
                collection: 'membershipSubscriptions',
                docId: subId,
                fields: {
                  telegramNotificationStatus: 'failed',
                  telegramNotificationError: 'Unable to deliver payment screenshot to Telegram.',
                  screenshotAttached: imagekitUploadStatus === 'stored',
                },
                updateMaskPaths: [
                  'telegramNotificationStatus',
                  'telegramNotificationError',
                  'screenshotAttached',
                ],
                serverTimestampFields: ['updatedAt'],
                mustExist: true,
              },
            ],
            paymentFirestoreToken
          ).catch(() => {});
        } finally {
          await releaseInFlightLock(envSnapshot, tgLockKey).catch(() => {});
        }
      }

      // 3. CFO Apps Script handoff
      try {
        await sendPaymentToCfo(envSnapshot, {
          subscriptionId: subId,
          studentName: authoritativeName,
          studentEmail: authoritativeEmail,
          planId,
          planName,
          expectedAmount: amount,
          currency,
          paymentDate,
          submittedAt: submittedAtIso,
          screenshotBytes: validatedImage.bytes,
          screenshotFilename: validatedImage.filename,
          screenshotMimeType: validatedImage.mimeType,
          screenshotSha256: validatedImage.sha256,
        });
      } catch (cfoErr) {
        console.warn('[payments/submit] CFO background handoff failed', {
          subscriptionId: subId,
          reason: cfoErr instanceof Error ? cfoErr.message.slice(0, 220) : 'unknown',
        });
      }
    })();

    let executionCtx: { waitUntil(promise: Promise<unknown>): void } | null = null;
    try {
      executionCtx = c.executionCtx;
    } catch {
      executionCtx = null;
    }
    if (executionCtx && typeof executionCtx.waitUntil === 'function') {
      executionCtx.waitUntil(postCommitPromise);
    } else {
      void postCommitPromise;
    }

    return c.json(immediateResponsePayload, 201);
  } catch (err) {
    return errorResponse(c, err, 'Unable to submit payment.');
  } finally {
    if (locked) {
      await releaseInFlightLock(c.env, lockKey).catch(() => {});
    }
  }
});

// 7. POST /api/payments/:subId/retry-telegram & /retry-email
const handleRetryPaymentTelegram = async (c: AppContext) => {
  const subId = c.req.param('subId') || '';
  if (!isValidFirestoreId(subId)) {
    return c.json({ error: 'Invalid payment request ID.' }, 400);
  }

  const rate = await hitRateLimit(c.env, {
    bucket: `retry-tg:${subId}`,
    windowMs: PAYMENT_RATE_WINDOW_MS,
    maxCount: 4,
  });
  if (!rate.allowed) {
    return c.json(
      { error: 'Too many retry attempts for this payment request. Please wait a few minutes.' },
      429
    );
  }

  const tgLockKey = `tg:${subId}`;
  const acquired = await acquireInFlightLock(c.env, tgLockKey, 30_000);
  if (!acquired) {
    return c.json(
      { error: 'Screenshot delivery is already in progress for this submission.' },
      409
    );
  }

  try {
    const caller = c.get('verifiedCaller');
    const membership = await resolveCallerMembership(c.env, caller);
    const subDoc = await fsGetDoc<MembershipSubscription>(
      c.env,
      'membershipSubscriptions',
      subId,
      caller.idToken
    );

    if (!subDoc) return c.json({ error: 'Payment request not found.' }, 404);
    if (subDoc.userId !== caller.uid && !membership.isAdmin) {
      return c.json({ error: 'You are not authorized to retry this payment notification.' }, 403);
    }
    if (subDoc.status !== 'pending_verification') {
      return c.json(
        { error: 'Only pending payment requests can retry screenshot delivery.' },
        400
      );
    }
    if (subDoc.telegramNotificationStatus === 'sent' || Boolean(subDoc.telegramMessageId)) {
      return c.json(
        { error: 'The payment screenshot has already been delivered for this submission.' },
        409
      );
    }

    const form = await c.req.formData().catch(() => null);
    const screenshotEntry = form?.get('screenshot');
    if (!(screenshotEntry instanceof File)) {
      return c.json(
        {
          error:
            'Please re-select your payment screenshot image so it can be sent to the verification team.',
        },
        400
      );
    }

    const bytes = new Uint8Array(await screenshotEntry.arrayBuffer());
    const check = validatePaymentScreenshotBytes(
      bytes,
      screenshotEntry.name,
      screenshotEntry.type
    );
    if (!check.valid) return c.json({ error: check.error }, 400);

    const screenshotSha256 = await sha256HexBytes(bytes);
        const originalScreenshotSha256 =
      typeof subDoc.screenshotSha256 === 'string'
        ? subDoc.screenshotSha256.trim().toLowerCase()
        : '';

    if (!/^[a-f0-9]{64}$/.test(originalScreenshotSha256)) {
      return c.json(
        {
          error:
            'Original payment screenshot verification data is unavailable. Please contact the verification team.',
        },
        409
      );
    }

    if (screenshotSha256 !== originalScreenshotSha256) {
      return c.json(
        {
          error:
            'The selected screenshot does not match the original payment submission. Please select the original screenshot.',
        },
        409
      );
    }
    const safeFilename =
      safeBasename(screenshotEntry.name || `receipt${check.ext}`).slice(0, 180) ||
      `receipt${check.ext}`;

    let retryFirestoreToken: string | null = null;
    try {
      retryFirestoreToken = await mintServiceAccountFirestoreToken(c.env);
    } catch {
      console.warn('[payments/retry-telegram] service account token mint failed', {
        stage: 'retry_service_account_token',
        httpStatus: 503,
      });
      throw new HttpError(
        503,
        'Server Firestore authentication is unavailable. Unable to retry Telegram delivery.'
      );
    }
    if (!retryFirestoreToken) {
      console.warn('[payments/retry-telegram] service account token unavailable', {
        stage: 'retry_service_account_token',
        httpStatus: 503,
      });
      throw new HttpError(
        503,
        'Server Firestore authentication is unavailable. Unable to retry Telegram delivery.'
      );
    }

    const tgResult = await sendPaymentScreenshotToTelegram(c.env, {
      subscriptionId: subId,
      studentName: subDoc.fullName || subDoc.userName || caller.name,
      studentUid: subDoc.userId,
      studentEmail: subDoc.userEmail || caller.email,
      planName: subDoc.planName || 'Membership Plan',
      durationLabel: subDoc.durationLabel || undefined,
      amount: Number(subDoc.amount ?? 0),
      currency: subDoc.currency || 'MMK',
      paymentMethod: subDoc.paymentMethod || undefined,
      paymentDate: subDoc.paymentDate || undefined,
      submittedAt:
        typeof subDoc.createdAt === 'string' && subDoc.createdAt
          ? subDoc.createdAt
          : new Date().toISOString(),
      screenshotBytes: bytes,
      screenshotFilename: safeFilename,
      screenshotMimeType: check.normalizedMime,
    });

    if (!tgResult.ok) {
      const errMsg = tgResult.error || 'Telegram screenshot delivery failed.';
      await fsCommit(
        c.env,
        [
          {
            collection: 'membershipSubscriptions',
            docId: subId,
            fields: {
              telegramNotificationStatus: 'failed',
              telegramNotificationError: errMsg.slice(0, 390),
              screenshotAttached: false,
              
            },
            updateMaskPaths: [
              'telegramNotificationStatus',
              'telegramNotificationError',
              'screenshotAttached',
              
            ],
            serverTimestampFields: ['updatedAt'],
            mustExist: true,
          },
        ],
        retryFirestoreToken
      ).catch((statusErr) => {
        console.warn('[payments/retry-telegram] failure status update commit failed', {
          stage: 'retry_telegram_status_failed',
          httpStatus: statusErr instanceof HttpError ? statusErr.status : 500,
        });
      });

      return c.json(
        {
          ok: false,
          telegramNotificationStatus: 'failed',
          telegramNotificationSent: false,
          error: membership.isAdmin
            ? errMsg
            : 'Telegram delivery is temporarily unavailable. Your payment request remains saved as Pending Verificationâ€”please try again shortly.',
        },
        503
      );
    }

    const messageId = tgResult.messageId || '';
    await fsCommit(
      c.env,
      [
        {
          collection: 'membershipSubscriptions',
          docId: subId,
          fields: {
            telegramNotificationStatus: 'sent',
            telegramNotificationSentAt: new Date().toISOString(),
            telegramMessageId: messageId,
            telegramChatType: tgResult.chatType || '',
            telegramNotificationError: '',
            screenshotAttached: true,
            
          },
          updateMaskPaths: [
            'telegramNotificationStatus',
            'telegramNotificationSentAt',
            'telegramMessageId',
            'telegramChatType',
            'telegramNotificationError',
            'screenshotAttached',
            
          ],
          serverTimestampFields: ['updatedAt'],
          mustExist: true,
        },
      ],
      retryFirestoreToken
    ).catch((statusErr) => {
      console.warn('[payments/retry-telegram] success status update commit failed', {
        stage: 'retry_telegram_status_sent',
        httpStatus: statusErr instanceof HttpError ? statusErr.status : 500,
      });
      throw statusErr;
    });

    return c.json({
      ok: true,
      telegramNotificationStatus: 'sent',
      telegramNotificationSent: true,
      ...(messageId ? { telegramMessageId: messageId } : {}),
    });
  } catch (err) {
    return errorResponse(c, err, 'Unable to retry Telegram delivery.');
  } finally {
    await releaseInFlightLock(c.env, tgLockKey).catch(() => {});
  }
};

app.post('/api/payments/:subId/retry-telegram', requireAuth, handleRetryPaymentTelegram);
app.post('/api/payments/:subId/retry-email', requireAuth, handleRetryPaymentTelegram);

// 8. GET /api/admin/email-settings
app.get('/api/admin/email-settings', requireAuth, async (c) => {
  try {
    const caller = c.get('verifiedCaller');
    const membership = await resolveCallerMembership(c.env, caller);
    if (!membership.isAdmin) {
      return c.json(
        { error: 'Only authorized administrators can view notification email settings.' },
        403
      );
    }

    const remoteCfg = await fsGetDoc<{
      id: string;
      notificationEmail?: string;
      enabled?: boolean;
      updatedBy?: string;
    }>(c.env, 'adminSettings', 'notifications', caller.idToken).catch(() => null);

    if (remoteCfg && isValidEmailAddress(String(remoteCfg.notificationEmail || ''))) {
      await writeAdminEmailConfig(c.env, {
        notificationEmail: String(remoteCfg.notificationEmail).trim(),
        enabled: remoteCfg.enabled !== false,
        updatedAt: new Date().toISOString(),
        updatedBy: remoteCfg.updatedBy,
      });
    }

    return c.json(await getEmailSetupDiagnostics(c.env));
  } catch (err) {
    return errorResponse(c, err, 'Unable to load admin email settings.');
  }
});

// 9. PUT / POST /api/admin/email-settings
const handleSaveAdminEmailSettings = async (c: AppContext) => {
  try {
    const caller = c.get('verifiedCaller');
    const membership = await resolveCallerMembership(c.env, caller);
    if (!membership.isAdmin) {
      return c.json(
        { error: 'Only authorized administrators can update notification email settings.' },
        403
      );
    }

    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const notificationEmail = String(body.notificationEmail || '').trim();
    const enabled = typeof body.enabled === 'boolean' ? body.enabled : true;

    if (!isValidEmailAddress(notificationEmail)) {
      return c.json({ error: 'Please enter a valid Admin Gmail or email address.' }, 400);
    }

    const existingDoc = await fsGetDoc<{ id: string }>(
      c.env,
      'adminSettings',
      'notifications',
      caller.idToken
    ).catch(() => null);

    await fsCommit(
      c.env,
      [
        {
          collection: 'adminSettings',
          docId: 'notifications',
          fields: {
            id: 'notifications',
            notificationEmail,
            enabled,
            updatedBy: caller.uid,
          },
          serverTimestampFields: ['updatedAt'],
          mustExist: Boolean(existingDoc),
        },
      ],
      caller.idToken
    );

    await writeAdminEmailConfig(c.env, {
      notificationEmail,
      enabled,
      updatedAt: new Date().toISOString(),
      updatedBy: caller.uid,
    });

    return c.json({
      ok: true,
      ...(await getEmailSetupDiagnostics(c.env)),
    });
  } catch (err) {
    return errorResponse(c, err, 'Unable to save notification email settings.');
  }
};

app.put('/api/admin/email-settings', requireAuth, handleSaveAdminEmailSettings);
app.post('/api/admin/email-settings', requireAuth, handleSaveAdminEmailSettings);

// 10. POST /api/admin/email-settings/test
app.post('/api/admin/email-settings/test', requireAuth, async (c) => {
  try {
    const caller = c.get('verifiedCaller');
    const membership = await resolveCallerMembership(c.env, caller);
    if (!membership.isAdmin) {
      return c.json(
        { error: 'Only authorized administrators can send test notification emails.' },
        403
      );
    }

    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const overrideEmail = String(body.notificationEmail || '').trim();
    const cfg = await readAdminEmailConfig(c.env);
    const targetEmail = overrideEmail || cfg.notificationEmail;

    if (!isValidEmailAddress(targetEmail)) {
      return c.json({ error: 'Please provide a valid Admin Gmail recipient address.' }, 400);
    }

    const baseUrl = resolveAppBaseUrl(c);
    const result = await sendTestNotificationEmail(
      c.env,
      targetEmail,
      `${baseUrl}/admin/requests`,
      caller.email || caller.uid
    );
    return c.json(result, result.ok ? 200 : 400);
  } catch (err) {
    return errorResponse(c, err, 'Unable to send test notification email.');
  }
});

// 11. GET /api/admin/integrations/status
app.get('/api/admin/integrations/status', requireAuth, async (c) => {
  try {
    const caller = c.get('verifiedCaller');
    const membership = await resolveCallerMembership(c.env, caller);
    if (!membership.isAdmin) {
      return c.json(
        { error: 'Only authorized administrators can view integration configuration status.' },
        403
      );
    }

    const r2Status = getR2Status(c.env);
    const emailDiag = await getEmailSetupDiagnostics(c.env);
    const gmailDiag = await getGmailConfigDiagnostics(c.env, resolveApiPublicOrigin(c));
    const lastOAuthError = await getGmailOAuthError(c.env, caller.uid);

    return c.json({
      startupBlocked: false,
      r2: {
        ...r2Status,
        status: r2Status.active
          ? 'active'
          : r2Status.temporarilyDisabled
            ? 'temporarily_disabled'
            : 'missing_credentials',
        label: r2Status.active ? 'Connected (R2 Binding)' : 'Optional (Not Enabled)',
        requiredForPreview: false,
        optionalEnvVars: [
          'R2_ENABLED',
          'R2_ACCOUNT_ID',
          'R2_ACCESS_KEY_ID',
          'R2_SECRET_ACCESS_KEY',
          'R2_BUCKET_NAME',
        ],
        note: 'Optional object storage for future use (r2:// and /uploads/*). Payment screenshots remain strictly in memory and deliver directly to Telegram and CFO review without R2.',
      },
      resend: {
        ...emailDiag,
        status: emailDiag.gmailSendConfigured
          ? 'configured'
          : emailDiag.gmailReconnectRequired
            ? 'reconnect_required'
            : 'optional_unconfigured',
        label: emailDiag.gmailSendConfigured
          ? 'Direct Gmail Delivery Active'
          : emailDiag.gmailReconnectRequired
            ? 'Gmail Reconnection Required'
            : 'Awaiting Gmail OAuth',
        requiredForPreview: false,
        note: emailDiag.gmailSendConfigured
          ? `Gmail API delivery is active for ${emailDiag.adminNotificationEmail}.`
          : 'Connect Gmail in the card below to authorize gmail.readonly and gmail.send.',
      },
      gmail: {
        ...gmailDiag,
        lastOAuthError,
        label: gmailDiag.tokenExpired
          ? 'Token Expired — Reconnect Gmail'
          : gmailDiag.reconnectRequired
            ? 'Reconnect Required (Missing gmail.send)'
            : gmailDiag.readyToSend && gmailDiag.readyToRead
              ? 'Connected (Read & Send)'
              : gmailDiag.status === 'ready_to_authorize'
                ? 'Credentials Ready — Authorize OAuth'
                : 'Not Configured',
        requiredForPreview: false,
        note: gmailDiag.tokenExpired
          ? 'The saved Gmail refresh token expired or was revoked. Reconnect Gmail to restore email OTP delivery.'
          : gmailDiag.reconnectRequired
            ? 'Gmail is connected but missing the required gmail.send or gmail.readonly scope. Reconnect Gmail to grant both permissions.'
            : gmailDiag.readyToSend && gmailDiag.readyToRead
              ? `Gmail read-only verification and sending are authorized${gmailDiag.connectedEmail ? ` for ${gmailDiag.connectedEmail}` : ''}.`
              : gmailDiag.status === 'ready_to_authorize'
                ? 'OAuth client secrets are configured. Click Connect Gmail to grant gmail.readonly and gmail.send.'
                : 'Gmail OTP delivery requires GMAIL_CLIENT_ID and GMAIL_CLIENT_SECRET on the Worker, followed by OAuth consent.',
      },
      paymentVerification: {
        operational: true,
        label: 'Active (In-Memory Telegram + CFO Review)',
        mode: emailDiag.gmailSendConfigured
          ? 'telegram-cfo-and-gmail-review'
          : 'telegram-cfo-and-admin-review',
        note: 'Payment requests are saved in Firestore for review; screenshots deliver strictly in memory.',
      },
    });
  } catch (err) {
    return errorResponse(c, err, 'Unable to load integration status.');
  }
});

// 12. GET /api/admin/gmail/status
app.get('/api/admin/gmail/status', requireAuth, async (c) => {
  try {
    const caller = c.get('verifiedCaller');
    const membership = await resolveCallerMembership(c.env, caller);
    if (!membership.isAdmin) {
      return c.json(
        { error: 'Only authorized administrators can view Gmail integration status.' },
        403
      );
    }
    return c.json({
      ...(await getGmailConfigDiagnostics(c.env, resolveApiPublicOrigin(c))),
      lastOAuthError: await getGmailOAuthError(c.env, caller.uid),
    });
  } catch (err) {
    return errorResponse(c, err, 'Unable to load Gmail status.');
  }
});

// 13. GET /api/admin/gmail/oauth/url & /api/gmail/oauth/url
const handleGetGmailOAuthUrl = async (c: AppContext) => {
  try {
    const caller = c.get('verifiedCaller');
    const membership = await resolveCallerMembership(c.env, caller);
    if (!membership.isAdmin) {
      return c.json({ error: 'Only authorized administrators can initiate Gmail OAuth.' }, 403);
    }

    await clearGmailOAuthError(c.env, caller.uid);
    const baseOrigin = resolveGmailHandoffOrigin(c);
    const { startUrl, startPath, redirectUri, expiresInSeconds } =
      await createGmailOAuthHandoffTicket(c.env, {
        adminUid: caller.uid,
        userAgent: c.req.header('user-agent') || '',
        host: getRequestHost(c),
        baseOrigin,
      });

    c.header('Cache-Control', 'private, no-store');
    return c.json({ url: startUrl, startPath, redirectUri, expiresInSeconds });
  } catch (err) {
    const status = err instanceof HttpError ? err.status : 400;
    return c.json(
      {
        error: err instanceof Error ? err.message : 'Unable to initialize Gmail OAuth handoff.',
        diagnostics: await getGmailConfigDiagnostics(c.env, resolveApiPublicOrigin(c)),
      },
      status as 400 | 401 | 403 | 500
    );
  }
};

app.get('/api/admin/gmail/oauth/url', requireAuth, handleGetGmailOAuthUrl);
app.get('/api/gmail/oauth/url', requireAuth, handleGetGmailOAuthUrl);

// 14. GET /api/gmail/oauth/start (top-level popup)
const handleGmailStart = async (c: AppContext) => {
  c.header('Cache-Control', 'private, no-store');
  const secPurpose = `${c.req.header('sec-purpose') || ''} ${c.req.header('purpose') || ''}`.toLowerCase();
  if (secPurpose.includes('prefetch') || secPurpose.includes('preview')) {
    return c.body(null, 204);
  }

  const ticket = c.req.query('ticket') || '';
  const check = await consumeGmailOAuthHandoffTicket(c.env, {
    ticket,
    userAgent: c.req.header('user-agent') || '',
    host: getRequestHost(c),
  });
  if (!check.ok) {
    return c.html(
      renderGmailOAuthCallbackHtml(false, check.error, getAppBaseUrlFromEnv(c.env)),
      400
    );
  }

  try {
    const baseOrigin = resolveGmailHandoffOrigin(c);
    const { url, nonce } = await createGmailOAuthAuthorizationRequest(
      c.env,
      check.adminUid,
      baseOrigin
    );
    const setCookie = buildSetCookieHeader(GMAIL_STATE_COOKIE_NAME, nonce, {
      secure: isHttpsRequest(c),
      maxAge: 600,
      path: GMAIL_CALLBACK_PATH,
    });
    return new Response(null, {
      status: 302,
      headers: {
        Location: url,
        'Cache-Control': 'private, no-store',
        'Set-Cookie': setCookie,
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unable to start Gmail OAuth.';
    await recordGmailOAuthError(c.env, check.adminUid, message);
    return c.html(
      renderGmailOAuthCallbackHtml(false, message, getAppBaseUrlFromEnv(c.env)),
      400
    );
  }
};

app.get(GMAIL_START_PATH, handleGmailStart);
app.get(`${GMAIL_START_PATH}/`, handleGmailStart);

// 15. GET /api/gmail/oauth/callback
const handleGmailCallback = async (c: AppContext) => {
  const code = c.req.query('code') || '';
  const state = c.req.query('state') || '';
  const oauthError = c.req.query('error') || '';
  const oauthErrorDesc = c.req.query('error_description') || '';
  const cookies = parseCookieHeader(c.req.header('cookie'));
  const nonce = cookies[GMAIL_STATE_COOKIE_NAME];

  const clearCookie = buildSetCookieHeader(GMAIL_STATE_COOKIE_NAME, '', {
    secure: isHttpsRequest(c),
    maxAge: 0,
    path: GMAIL_CALLBACK_PATH,
  });

  const redirectToFrontend = (
    result: { ok: true } | { ok: false; errorCode: GmailOAuthFlowError['code'] }
  ) =>
    new Response(null, {
      status: 302,
      headers: {
        Location: buildFrontendGmailIntegrationsRedirectUrl(c.env, result),
        'Cache-Control': 'private, no-store',
        'Set-Cookie': clearCookie,
      },
    });

  if (oauthError) {
    const safeProviderErr = oauthErrorDesc || oauthError;
    logGmailOAuthEvent('warn', 'oauth_provider_error', {
      providerError: oauthError.slice(0, 80),
    });
    if (state && nonce) {
      const canceledState = await consumeGmailOAuthState(c.env, state, nonce);
      if (canceledState) {
        await recordGmailOAuthError(c.env, canceledState.adminUid, safeProviderErr);
      }
    }
    return redirectToFrontend({ ok: false, errorCode: 'oauth_error' });
  }

  if (!code || !state) {
    logGmailOAuthEvent('warn', 'missing_code_or_state', {
      hasCode: Boolean(code),
      hasState: Boolean(state),
    });
    return redirectToFrontend({ ok: false, errorCode: 'missing_code_or_state' });
  }

  const stateRecord = await consumeGmailOAuthState(c.env, state, nonce);
  if (!stateRecord) {
    logGmailOAuthEvent('warn', 'invalid_state', {
      hasNonceCookie: Boolean(nonce),
    });
    return redirectToFrontend({ ok: false, errorCode: 'invalid_state' });
  }

  try {
    const exchanged = await exchangeGmailAuthCode(c.env, code, stateRecord);
    const diag = await getGmailConfigDiagnostics(c.env, resolveApiPublicOrigin(c));
    if (
      !diag.readScopeGranted ||
      !diag.sendScopeGranted ||
      !exchanged.hasRefreshToken ||
      !diag.readyToSend ||
      !diag.readyToRead ||
      diag.tokenExpired
    ) {
      throw new GmailOAuthFlowError(
        'persistence_failed',
        'Gmail authorization completed, but saved token readiness could not be confirmed.'
      );
    }
    await clearGmailOAuthError(c.env, stateRecord.adminUid);
    return redirectToFrontend({ ok: true });
  } catch (err) {
    const errorCode =
      err instanceof GmailOAuthFlowError ? err.code : 'token_exchange_failed';
    const message = err instanceof Error ? err.message : 'Gmail OAuth token exchange failed.';
    await recordGmailOAuthError(c.env, stateRecord.adminUid, message);
    return redirectToFrontend({ ok: false, errorCode });
  }
};

app.get(GMAIL_CALLBACK_PATH, handleGmailCallback);
app.get(`${GMAIL_CALLBACK_PATH}/`, handleGmailCallback);

// 16. POST /api/admin/gmail/oauth/disconnect
app.post('/api/admin/gmail/oauth/disconnect', requireAuth, async (c) => {
  try {
    const caller = c.get('verifiedCaller');
    const membership = await resolveCallerMembership(c.env, caller);
    if (!membership.isAdmin) {
      return c.json({ error: 'Only authorized administrators can disconnect Gmail.' }, 403);
    }
    await disconnectGmailOAuthSession(c.env);
    return c.json({
      ok: true,
      diagnostics: await getGmailConfigDiagnostics(c.env, resolveApiPublicOrigin(c)),
    });
  } catch (err) {
    return errorResponse(c, err, 'Unable to disconnect Gmail session.');
  }
});

// 17. GET /api/admin/gmail/payment-messages
app.get('/api/admin/gmail/payment-messages', requireAuth, async (c) => {
  try {
    const caller = c.get('verifiedCaller');
    const membership = await resolveCallerMembership(c.env, caller);
    if (!membership.isAdmin) {
      return c.json(
        { error: 'Only authorized administrators can read Gmail payment notifications.' },
        403
      );
    }

    const maxResultsRaw = Number(c.req.query('maxResults') || 10);
    const result = await listPaymentNotificationMessages(c.env, {
      query: c.req.query('q'),
      transactionId: c.req.query('transactionId'),
      studentEmail: c.req.query('studentEmail'),
      maxResults: Number.isFinite(maxResultsRaw) ? maxResultsRaw : 10,
    });

    return c.json({
      ...result,
      diagnostics: await getGmailConfigDiagnostics(c.env),
      verificationPolicy: 'read-only-admin-approval-required',
    });
  } catch (err) {
    return c.json(
      {
        error: err instanceof Error ? err.message : 'Unable to read Gmail payment notifications.',
        diagnostics: await getGmailConfigDiagnostics(c.env),
      },
      400
    );
  }
});

// 18. GET /api/admin/gmail/payment-messages/:messageId
app.get('/api/admin/gmail/payment-messages/:messageId', requireAuth, async (c) => {
  try {
    const caller = c.get('verifiedCaller');
    const membership = await resolveCallerMembership(c.env, caller);
    if (!membership.isAdmin) {
      return c.json(
        { error: 'Only authorized administrators can inspect Gmail payment messages.' },
        403
      );
    }
    const message = await getGmailPaymentMessageDetail(c.env, c.req.param('messageId') || '');
    return c.json({ message });
  } catch (err) {
    return c.json(
      { error: err instanceof Error ? err.message : 'Unable to load Gmail message.' },
      400
    );
  }
});

// 19. GET /api/admin/gmail/payment-messages/:messageId/attachments/:attachmentId
app.get(
  '/api/admin/gmail/payment-messages/:messageId/attachments/:attachmentId',
  requireAuth,
  async (c) => {
    try {
      const caller = c.get('verifiedCaller');
      const membership = await resolveCallerMembership(c.env, caller);
      if (!membership.isAdmin) {
        return c.json(
          { error: 'Only authorized administrators can download Gmail payment attachments.' },
          403
        );
      }
      const file = await getGmailAttachmentBinary(
        c.env,
        c.req.param('messageId') || '',
        c.req.param('attachmentId') || ''
      );
      const safeFilename = safeBasename(file.filename).replace(/["\r\n]/g, '_') || 'attachment';
      return new Response(new Uint8Array(file.bytes), {
        status: 200,
        headers: {
          'Content-Type': file.mimeType,
          'Content-Disposition': `inline; filename="${safeFilename}"`,
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'private, no-store',
        },
      });
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : 'Unable to download Gmail attachment.' },
        400
      );
    }
  }
);

function safeDecodeSegment(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

function extractR2PaymentProofKey(sub: Partial<MembershipSubscription>): string {
  const storedPath = String(sub.screenshotStorageFilePath || '').trim();
  if (
    sub.screenshotStorageMode === 'cloudflare-r2' &&
    storedPath.startsWith('payment-proofs/') &&
    !storedPath.includes('..')
  ) {
    const seg = sanitizeStorageKeySegment(storedPath.slice('payment-proofs/'.length));
    if (seg) return `payment-proofs/${seg}`;
  }
  const url = String(sub.screenshotUrl || '').trim();
  const marker = '/api/private/payment-proofs/r2-';
  const idx = url.indexOf(marker);
  if (idx >= 0) {
    const encoded = url.slice(idx + marker.length).split('?')[0];
    const decoded = safeDecodeSegment(encoded);
    const seg = decoded ? sanitizeStorageKeySegment(decoded) : null;
    if (seg) return `payment-proofs/${seg}`;
  }
  return '';
}

// 19b. POST /api/admin/memberships/:subId/screenshot (Admin-only private screenshot upload/replacement)
app.post('/api/admin/memberships/:subId/screenshot', requireAuth, async (c) => {
  let lockKey = '';
  let newlyUploadedProvider: 'imagekit' | 'cloudflare-r2' | null = null;
  let newlyUploadedFileId = '';
  let newlyUploadedR2Key = '';
  let committedToFirestore = false;

  try {
    const caller = c.get('verifiedCaller');
    const membership = await resolveCallerMembership(c.env, caller);
    if (!membership.isAdmin) {
      return c.json(
        { error: 'Only authorized administrators can upload or replace payment screenshots.' },
        403
      );
    }

    const subId = (c.req.param('subId') || '').trim();
    if (!isValidFirestoreId(subId)) {
      return c.json({ error: 'Invalid subscription ID.' }, 400);
    }

    // Reject obviously oversized multipart payloads before reading the request body into memory.
    const rawContentLength = Number(c.req.header('content-length') || '');
    if (
      Number.isFinite(rawContentLength) &&
      rawContentLength > MAX_PAYMENT_SCREENSHOT_BYTES + 256 * 1024
    ) {
      return c.json({ error: 'Payment screenshot must be 5 MB or smaller.' }, 400);
    }

    const candidateLockKey = `admin-screenshot:${subId}`;
    const acquired = await acquireInFlightLock(c.env, candidateLockKey, 45_000);
    if (!acquired) {
      return c.json(
        {
          error:
            'Another screenshot upload for this subscription is already in progress. Please wait and try again.',
        },
        409
      );
    }
    lockKey = candidateLockKey;

    const rawMeta = await fsGetRawDocWithMeta(
      c.env,
      'membershipSubscriptions',
      subId,
      caller.idToken
    );
    if (!rawMeta) {
      return c.json({ error: 'Membership subscription not found.' }, 404);
    }
    const subDoc = fromFirestoreDoc<MembershipSubscription>({
      name: `membershipSubscriptions/${subId}`,
      fields: rawMeta.fields,
    });
    const oldStorageMode = subDoc.screenshotStorageMode || 'none';
    const oldFileId = String(subDoc.screenshotStorageFileId || '').trim();
    const oldR2Key = extractR2PaymentProofKey(subDoc);

    const form = await c.req.formData().catch(() => null);
    const screenshotEntry = form?.get('screenshot');
    if (!(screenshotEntry instanceof File)) {
      return c.json(
        {
          error:
            'Please select a payment screenshot image (JPG, JPEG, PNG, or WebP, max 5 MB).',
        },
        400
      );
    }

    if (screenshotEntry.size > MAX_PAYMENT_SCREENSHOT_BYTES) {
      return c.json({ error: 'Payment screenshot must be 5 MB or smaller.' }, 400);
    }

    const bytes = new Uint8Array(await screenshotEntry.arrayBuffer());
    const check = validatePaymentScreenshotBytes(
      bytes,
      screenshotEntry.name,
      screenshotEntry.type
    );
    if (!check.valid) {
      return c.json({ error: check.error }, 400);
    }

    const safeOriginalName =
      safeBasename(screenshotEntry.name || `receipt${check.ext}`).slice(0, 180) ||
      `receipt${check.ext}`;
    const screenshotSha256 = await sha256HexBytes(bytes);
    const ownerSegment = (subDoc.userId || 'user').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 12);
    const uniqueName = `${ownerSegment}-${subId}-${Date.now()}-${crypto.randomUUID()}${check.ext}`;

    let storageProvider: 'imagekit' | 'cloudflare-r2';
    let screenshotUrl: string;
    let screenshotStorageFileId = '';
    let screenshotStorageFilePath = '';

    if (hasPartialImageKitConfig(c.env)) {
      return c.json(
        {
          error:
            'ImageKit configuration is incomplete. Set IMAGEKIT_URL_ENDPOINT, IMAGEKIT_PUBLIC_KEY, and IMAGEKIT_PRIVATE_KEY on the server.',
        },
        500
      );
    }

    if (isImageKitConfigured(c.env)) {
      try {
        const ikResult = await uploadBufferToImageKit(c.env, {
          bytes,
          fileName: uniqueName,
          mimeType: check.normalizedMime,
          folder: '/eclub4u/payment-proofs',
          isPrivateFile: true,
          tags: ['payment-proof', 'admin-upload'],
        });
        storageProvider = 'imagekit';
        screenshotStorageFileId = ikResult.fileId;
        screenshotStorageFilePath = ikResult.filePath;
        screenshotUrl = `/api/private/payment-proofs/ik-${encodeURIComponent(subId)}`;
        newlyUploadedProvider = 'imagekit';
        newlyUploadedFileId = ikResult.fileId;
      } catch (ikErr) {
        const safeErr = sanitizeImageKitError(c.env, ikErr);
        console.error('[admin/screenshot] ImageKit upload failed', {
          subscriptionId: subId,
          reason: safeErr,
        });
        return c.json(
          { error: `ImageKit private payment screenshot upload failed: ${safeErr}` },
          502
        );
      }
    } else if (isR2Configured(c.env)) {
      const objectKey = `payment-proofs/${uniqueName}`;
      try {
        await putMediaObject(c.env, objectKey, bytes, check.normalizedMime);
        storageProvider = 'cloudflare-r2';
        screenshotStorageFilePath = objectKey;
        screenshotUrl = `/api/private/payment-proofs/r2sub-${encodeURIComponent(subId)}`;
        newlyUploadedProvider = 'cloudflare-r2';
        newlyUploadedR2Key = objectKey;
      } catch (r2Err) {
        const safeErr = sanitizeR2Error(c.env, r2Err);
        console.error('[admin/screenshot] R2 upload failed', {
          subscriptionId: subId,
          reason: safeErr,
        });
        return c.json(
          { error: `Cloudflare R2 payment screenshot upload failed: ${safeErr}` },
          502
        );
      }
    } else {
      return c.json(
        {
          error:
            'No durable private storage provider is configured. Configure ImageKit (IMAGEKIT_URL_ENDPOINT, IMAGEKIT_PUBLIC_KEY, IMAGEKIT_PRIVATE_KEY) or Cloudflare R2 (R2_ENABLED=true with R2 credentials) before uploading payment screenshots. Ephemeral local disk is not used for payment proofs.',
        },
        503
      );
    }

    const fields: Record<string, unknown> = {
      screenshotUrl,
      screenshotFilename: safeOriginalName,
      screenshotMimeType: check.normalizedMime,
      screenshotSizeBytes: bytes.byteLength,
      screenshotAttached: true,
      screenshotSha256,
      screenshotStorageMode: storageProvider,
      screenshotStorageFileId,
      screenshotStorageFilePath,
    };
    const updateMaskPaths = [
      'screenshotUrl',
      'screenshotFilename',
      'screenshotMimeType',
      'screenshotSizeBytes',
      'screenshotAttached',
      'screenshotSha256',
      'screenshotStorageMode',
      'screenshotStorageFileId',
      'screenshotStorageFilePath',
    ];
    if (storageProvider === 'imagekit') {
      fields.imagekitStorageStatus = 'stored';
      // Include imagekitStorageError in updateMask while omitting from fields to delete any stale error.
      updateMaskPaths.push('imagekitStorageStatus', 'imagekitStorageError');
    } else {
      // Delete stale ImageKit metadata fields when switching storage provider to Cloudflare R2.
      updateMaskPaths.push('imagekitStorageStatus', 'imagekitStorageError');
    }

    await fsCommit(
      c.env,
      [
        {
          collection: 'membershipSubscriptions',
          docId: subId,
          fields,
          updateMaskPaths,
          serverTimestampFields: ['updatedAt'],
          ...(rawMeta.updateTime
            ? { currentUpdateTime: rawMeta.updateTime }
            : { mustExist: true }),
        },
      ],
      caller.idToken
    );
    committedToFirestore = true;

    // Best-effort cleanup of the previous private file ONLY after Firestore commit succeeds.
    if (oldStorageMode === 'imagekit' && oldFileId && oldFileId !== screenshotStorageFileId) {
      if (isImageKitConfigured(c.env)) {
        await deleteImageKitFile(c.env, oldFileId).catch((cleanupErr) => {
          console.warn('[admin/screenshot] Previous ImageKit file cleanup failed', {
            subscriptionId: subId,
            reason: sanitizeImageKitError(c.env, cleanupErr),
          });
        });
      }
    } else if (oldR2Key && oldR2Key !== screenshotStorageFilePath) {
      if (isR2Configured(c.env)) {
        await deleteMediaObject(c.env, oldR2Key).catch((cleanupErr) => {
          console.warn('[admin/screenshot] Previous R2 file cleanup failed', {
            subscriptionId: subId,
            reason: sanitizeR2Error(c.env, cleanupErr),
          });
        });
      }
    }

    return c.json({
      ok: true,
      subscriptionId: subId,
      storageProvider,
      screenshotUrl,
      screenshotFilename: safeOriginalName,
      screenshotMimeType: check.normalizedMime,
      screenshotSizeBytes: bytes.byteLength,
      screenshotSha256,
      screenshotStorageMode: storageProvider,
      ...(screenshotStorageFileId ? { screenshotStorageFileId } : {}),
      ...(screenshotStorageFilePath ? { screenshotStorageFilePath } : {}),
    });
  } catch (err) {
    if (!committedToFirestore) {
      if (newlyUploadedProvider === 'imagekit' && newlyUploadedFileId && isImageKitConfigured(c.env)) {
        await deleteImageKitFile(c.env, newlyUploadedFileId).catch((cleanupErr) => {
          console.warn('[admin/screenshot] Orphan ImageKit cleanup failed', {
            reason: sanitizeImageKitError(c.env, cleanupErr),
          });
        });
      } else if (newlyUploadedProvider === 'cloudflare-r2' && newlyUploadedR2Key && isR2Configured(c.env)) {
        await deleteMediaObject(c.env, newlyUploadedR2Key).catch((cleanupErr) => {
          console.warn('[admin/screenshot] Orphan R2 cleanup failed', {
            reason: sanitizeR2Error(c.env, cleanupErr),
          });
        });
      }
    }
    return errorResponse(c, err, 'Unable to upload payment screenshot.');
  } finally {
    if (lockKey) {
      await releaseInFlightLock(c.env, lockKey).catch(() => {});
    }
  }
});

// 20. POST /api/admin/memberships/:subId/decision
app.post('/api/admin/memberships/:subId/decision', requireAuth, async (c) => {
  try {
    const caller = c.get('verifiedCaller');
    const membership = await resolveCallerMembership(c.env, caller);
    if (!membership.isAdmin) {
      return c.json(
        { error: 'Only authorized administrators can approve or reject payments.' },
        403
      );
    }

    const subId = c.req.param('subId') || '';
    if (!isValidFirestoreId(subId)) {
      return c.json({ error: 'Invalid subscription ID.' }, 400);
    }

    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    if (typeof body.approve !== 'boolean') {
      return c.json({ error: 'Boolean field "approve" is required.' }, 400);
    }
    const approve = body.approve;
    const rejectionReason =
      !approve && typeof body.rejectionReason === 'string'
        ? body.rejectionReason.trim().slice(0, 400)
        : '';

    const subDocMeta = await fsGetRawDocWithMeta(
      c.env,
      'membershipSubscriptions',
      subId,
      caller.idToken
    );
    if (!subDocMeta) {
      return c.json({ error: 'Membership request not found.' }, 404);
    }
    const subDoc = fromFirestoreDoc<MembershipSubscription>({
      name: `membershipSubscriptions/${subId}`,
      fields: subDocMeta.fields,
    });

    if (subDoc.archived === true) {
      return c.json(
        {
          error:
            'Archived requests cannot be approved or rejected. Restore the request first.',
        },
        409
      );
    }

    const nowDate = new Date();
    const nowIso = nowDate.toISOString();
    const targetUserId = subDoc.userId;
    const targetUser =
      targetUserId && targetUserId !== 'guest' && isValidFirestoreId(targetUserId)
        ? await fsGetDoc<UserProfile>(c.env, 'users', targetUserId, caller.idToken)
        : null;

    let planFallback: MembershipPlan | null = null;
    if (
      approve &&
      (typeof subDoc.durationDays !== 'number' || !Array.isArray(subDoc.allowedModules))
    ) {
      planFallback =
        (await fsGetDoc<MembershipPlan>(
          c.env,
          'membershipPlans',
          subDoc.planId,
          caller.idToken
        ).catch(() => null)) ||
        DEFAULT_MEMBERSHIP_PLANS.find((p) => p.id === subDoc.planId) ||
        null;
    }

    const plan = buildMembershipDecisionWrites({
      subId,
      subDoc,
      targetUser,
      planFallback,
      approve,
      rejectionReason,
      actorEmailOrId: caller.email || caller.uid,
      actorUid: caller.uid,
      now: nowDate,
    });

    if (plan.alreadyProcessed) {
      return c.json({
        ok: true,
        alreadyProcessed: true,
        subscriptionId: subId,
        userId: targetUserId,
        membershipStatus: plan.membershipStatus,
        verifiedBy: subDoc.verifiedBy || caller.email || caller.uid,
        verifiedByUid: subDoc.verifiedByUid || caller.uid,
        verifiedAt: subDoc.verifiedAt || nowIso,
      });
    }

    const subWrite = plan.writes.find(
      (w) => w.collection === 'membershipSubscriptions' && w.docId === subId
    );
    if (subWrite && subDocMeta.updateTime) {
      subWrite.currentUpdateTime = subDocMeta.updateTime;
    }

    const txId = normalizeTransactionIdCanonical(
      subDoc.transactionId || subDoc.paymentReference || ''
    );
    let reservedManualTxId = '';

    if (approve && txId && txId.length >= 4) {
      // Final global normalized duplicate check across ALL customers before manual approval
      const rawTxStr = String(subDoc.transactionId || subDoc.paymentReference || '').trim();
      const [normMatches, exactMatches, refMatches] = await Promise.all([
        fsQueryDocsByField<MembershipSubscription>(
          c.env,
          'membershipSubscriptions',
          'normalizedTransactionId',
          txId,
          caller.idToken,
          10
        ).catch(() => null),
        rawTxStr
          ? fsQueryDocsByField<MembershipSubscription>(
              c.env,
              'membershipSubscriptions',
              'transactionId',
              rawTxStr,
              caller.idToken,
              10
            ).catch(() => null)
          : Promise.resolve(null),
        rawTxStr
          ? fsQueryDocsByField<MembershipSubscription>(
              c.env,
              'membershipSubscriptions',
              'paymentReference',
              rawTxStr,
              caller.idToken,
              10
            ).catch(() => null)
          : Promise.resolve(null),
      ]);
      if (normMatches === null && exactMatches === null && refMatches === null) {
        return c.json(
          {
            error:
              'Unable to verify global duplicate transaction status right now. Please retry before approving.',
            code: 'DUPLICATE_CHECK_UNAVAILABLE',
          },
          503
        );
      }
      const globalDup = findNormalizedDuplicateSubscriptions(
        [...(normMatches || []), ...(exactMatches || []), ...(refMatches || [])],
        txId,
        { excludeSubId: subId }
      );
      if (globalDup.some((d) => d.status === 'verified' || d.status === 'active')) {
        return c.json(
          {
            error:
              'Duplicate transaction ID detected: another approved payment already uses this transaction reference. Keep this request in Manual Review or reject it.',
            code: 'DUPLICATE_TRANSACTION_ID',
          },
          409
        );
      }

      // Atomic reservation to prevent concurrent manual+auto or double-admin approval races
      const reservation = await reserveProcessedTxAtomic(c.env, txId, subId);
      if (!reservation.ok || reservation.duplicate) {
        return c.json(
          {
            error:
              'This transaction ID is currently being approved or has already been processed for another payment.',
            code: 'CONCURRENT_OR_DUPLICATE_TX',
          },
          409
        );
      }
      reservedManualTxId = txId;
    }

    let authMode: 'service-account' | 'caller-token' | undefined;
    try {
      authMode = await commitWorkerAdminMembershipWrites(c.env, caller, plan.writes);
    } catch (commitErr) {
      if (reservedManualTxId) {
        await releaseProcessedTxAtomic(c.env, reservedManualTxId, subId).catch(() => {});
      }
      throw commitErr;
    }

    // Record manual approval tx ID in Durable Object so later automated callbacks detect duplicates
    let notificationResult: Awaited<ReturnType<typeof sendMembershipRenewalNotification>> | null =
      null;
    if (approve) {
      if (reservedManualTxId) {
        await commitProcessedTxAtomic(c.env, reservedManualTxId, subId).catch(() => {});
      }

      // Non-blocking enqueue for direct Google Sheets sync outbox
      await enqueueSheetsSubscriptionSync(c.env, {
        subscriptionId: subId,
        userId: targetUserId,
        eventType: targetUser?.membershipStatus === 'approved' ? 'Renewal' : 'New Subscription',
        previousStatus: subDoc.status,
        newStatus: 'approved',
        actor: caller.email || caller.uid,
        source: (subDoc as { source?: string }).source || 'web_app',
        eventKey: 'approved',
      });

      // Send idempotent localized membership renewal/extension notification ONLY AFTER fsCommit succeeds
      if (targetUserId && targetUserId !== 'guest' && isValidFirestoreId(targetUserId)) {
        notificationResult = await sendMembershipRenewalNotification(c.env, {
          subscriptionId: subId,
          userId: targetUserId,
          actorEmailOrId: caller.email || caller.uid,
          adminBearerToken: caller.idToken,
        }).catch((notifErr) => {
          console.warn('[admin/decision] renewal notification dispatch failed', subId, notifErr);
          return null;
        });
      }
    } else {
      await enqueueSheetsSubscriptionSync(c.env, {
        subscriptionId: subId,
        userId: targetUserId,
        eventType: 'Rejection',
        previousStatus: subDoc.status,
        newStatus: 'rejected',
        actor: caller.email || caller.uid,
        source: (subDoc as { source?: string }).source || 'web_app',
        notes: rejectionReason,
        eventKey: 'rejected',
      });
    }

    return c.json({
      ok: true,
      subscriptionId: subId,
      userId: targetUserId,
      membershipStatus: plan.membershipStatus,
      verifiedBy: caller.email || caller.uid,
      verifiedByUid: caller.uid,
      verifiedAt: nowIso,
      ...(notificationResult ? { notification: notificationResult } : {}),
      ...(authMode ? { authMode } : {}),
    });
  } catch (err) {
    return errorResponse(c, err, 'Unable to process decision.');
  }
});

async function commitWorkerAdminMembershipWrites(
  env: WorkerEnv,
  caller: VerifiedFirebaseCaller,
  writes: CommitWriteInput[]
): Promise<'service-account' | 'caller-token'> {
  const saToken = await mintServiceAccountFirestoreToken(env).catch(() => null);
  if (saToken) {
    try {
      await fsCommit(env, writes, saToken);
      return 'service-account';
    } catch (saErr) {
      if (saErr instanceof HttpError && saErr.status === 409) {
        throw saErr;
      }
      // Fall back to verified admin caller token only if service-account commit fails.
    }
  }
  await fsCommit(env, writes, caller.idToken);
  return 'caller-token';
}

// 20b. POST /api/admin/memberships/:subId/revoke
app.post('/api/admin/memberships/:subId/revoke', requireAuth, async (c) => {
  try {
    const caller = c.get('verifiedCaller');
    const membership = await resolveCallerMembership(c.env, caller);
    if (!membership.isAdmin) {
      return c.json(
        { error: 'Only authorized administrators can revoke memberships.' },
        403
      );
    }

    const subId = c.req.param('subId') || '';
    if (!isValidFirestoreId(subId)) {
      return c.json({ error: 'Invalid subscription ID.' }, 400);
    }

    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    if (body.confirmRevoke !== true) {
      return c.json(
        {
          error:
            'Explicit confirmation ("confirmRevoke": true) is required to revoke membership.',
        },
        400
      );
    }

    const reason =
      typeof body.reason === 'string' ? body.reason.trim().slice(0, 400) : '';
    const confirmReRevoke = body.confirmReRevoke === true;

    const subDocMeta = await fsGetRawDocWithMeta(
      c.env,
      'membershipSubscriptions',
      subId,
      caller.idToken
    );
    if (!subDocMeta) {
      return c.json({ error: 'Membership request not found.' }, 404);
    }
    const subDoc = fromFirestoreDoc<MembershipSubscription>({
      name: `membershipSubscriptions/${subId}`,
      fields: subDocMeta.fields,
    });

    const targetUserId = subDoc.userId;
    const userDocMeta =
      targetUserId && targetUserId !== 'guest' && isValidFirestoreId(targetUserId)
        ? await fsGetRawDocWithMeta(c.env, 'users', targetUserId, caller.idToken)
        : null;
    const targetUser = userDocMeta
      ? fromFirestoreDoc<UserProfile>({
          name: `users/${targetUserId}`,
          fields: userDocMeta.fields,
        })
      : null;

    let remainingSubscriptions: MembershipSubscription[] | undefined;
    if (targetUserId && targetUserId !== 'guest' && isValidFirestoreId(targetUserId)) {
      try {
        remainingSubscriptions = await fsQueryDocsByField<MembershipSubscription>(
          c.env,
          'membershipSubscriptions',
          'userId',
          targetUserId,
          caller.idToken,
          200
        );
      } catch {
        return c.json(
          {
            error:
              'Unable to load the student’s remaining subscriptions right now. Revocation paused to protect other active plans. Please retry.',
            code: 'MEMBERSHIP_RECALC_UNAVAILABLE',
          },
          503
        );
      }
    }

    const plan = buildMembershipRevokeWrites({
      subId,
      subDoc,
      targetUser,
      remainingSubscriptions,
      fallbackPlans: DEFAULT_MEMBERSHIP_PLANS,
      reason,
      confirmReRevoke,
      actorEmailOrId: caller.email || caller.uid,
      actorUid: caller.uid,
      now: new Date(),
    });

    if (!plan.ok) {
      return c.json(
        {
          error: plan.errorMessage || 'Membership cannot be revoked.',
          ...(plan.alreadyRevoked ? { alreadyRevoked: true } : {}),
        },
        (plan.errorStatus || 409) as 400 | 404 | 409
      );
    }

    const subWrite = plan.writes.find(
      (w) => w.collection === 'membershipSubscriptions' && w.docId === subId
    );
    if (subWrite && subDocMeta.updateTime) {
      subWrite.currentUpdateTime = subDocMeta.updateTime;
    }

    const authMode = await commitWorkerAdminMembershipWrites(c.env, caller, plan.writes);

    await enqueueSheetsSubscriptionSync(c.env, {
      subscriptionId: subId,
      userId: targetUserId,
      eventType: 'Revocation',
      previousStatus: plan.previousStatus,
      newStatus: 'revoked',
      actor: caller.email || caller.uid,
      source: (subDoc as { source?: string }).source || 'web_app',
      notes: reason,
      eventKey: `revoked_${plan.revokedAt.replace(/[^a-zA-Z0-9]/g, '').slice(0, 14)}`,
    });

    return c.json({
      ok: true,
      subscriptionId: subId,
      userId: targetUserId,
      revocationStatus: 'revoked',
      revokedAt: plan.revokedAt,
      revokedBy: caller.email || caller.uid,
      revokedByUid: caller.uid,
      revocationReason: reason,
      previousStatus: plan.previousStatus,
      alreadyRevoked: Boolean(plan.alreadyRevoked),
      remainingActiveAccess: Boolean(plan.remainingActiveAccess),
      effectiveMembershipStatus: plan.effectiveMembershipStatus,
      effectivePlanId: plan.effectivePlanId,
      effectivePlanName: plan.effectivePlanName,
      authMode,
    });
  } catch (err) {
    return errorResponse(c, err, 'Unable to revoke membership.');
  }
});

// 20c. POST /api/admin/memberships/:subId/archive
app.post('/api/admin/memberships/:subId/archive', requireAuth, async (c) => {
  try {
    const caller = c.get('verifiedCaller');
    const membership = await resolveCallerMembership(c.env, caller);
    if (!membership.isAdmin) {
      return c.json(
        { error: 'Only authorized administrators can archive membership requests.' },
        403
      );
    }

    const subId = c.req.param('subId') || '';
    if (!isValidFirestoreId(subId)) {
      return c.json({ error: 'Invalid subscription ID.' }, 400);
    }

    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    if (body.confirmArchive !== true) {
      return c.json(
        {
          error:
            'Explicit confirmation ("confirmArchive": true) is required to archive a request.',
        },
        400
      );
    }

    const subDocMeta = await fsGetRawDocWithMeta(
      c.env,
      'membershipSubscriptions',
      subId,
      caller.idToken
    );
    if (!subDocMeta) {
      return c.json({ error: 'Membership request not found.' }, 404);
    }
    const subDoc = fromFirestoreDoc<MembershipSubscription>({
      name: `membershipSubscriptions/${subId}`,
      fields: subDocMeta.fields,
    });

    const plan = buildMembershipArchiveWrites({
      subId,
      subDoc,
      actorEmailOrId: caller.email || caller.uid,
      actorUid: caller.uid,
      now: new Date(),
    });

    if (!plan.ok) {
      return c.json(
        { error: plan.errorMessage || 'Membership request cannot be archived.' },
        (plan.errorStatus || 409) as 400 | 404 | 409
      );
    }

    if (plan.alreadyArchived) {
      return c.json({
        ok: true,
        alreadyArchived: true,
        subscriptionId: subId,
        archived: true,
        archivedAt: plan.archivedAt,
        archivedBy: subDoc.archivedBy || caller.email || caller.uid,
        archivedByUid: subDoc.archivedByUid || caller.uid,
      });
    }

    const subWrite = plan.writes.find(
      (w) => w.collection === 'membershipSubscriptions' && w.docId === subId
    );
    if (subWrite && subDocMeta.updateTime) {
      subWrite.currentUpdateTime = subDocMeta.updateTime;
    }

    const authMode = await commitWorkerAdminMembershipWrites(c.env, caller, plan.writes);

    await enqueueSheetsSubscriptionSync(c.env, {
      subscriptionId: subId,
      userId: subDoc.userId,
      eventType: 'Archived',
      previousStatus: subDoc.status,
      newStatus: 'archived',
      actor: caller.email || caller.uid,
      source: (subDoc as { source?: string }).source || 'web_app',
      eventKey: `archived_${plan.archivedAt.replace(/[^a-zA-Z0-9]/g, '').slice(0, 14)}`,
    });

    return c.json({
      ok: true,
      subscriptionId: subId,
      archived: true,
      archivedAt: plan.archivedAt,
      archivedBy: caller.email || caller.uid,
      archivedByUid: caller.uid,
      authMode,
    });
  } catch (err) {
    return errorResponse(c, err, 'Unable to archive membership request.');
  }
});

// 20d. POST /api/admin/memberships/:subId/restore
app.post('/api/admin/memberships/:subId/restore', requireAuth, async (c) => {
  try {
    const caller = c.get('verifiedCaller');
    const membership = await resolveCallerMembership(c.env, caller);
    if (!membership.isAdmin) {
      return c.json(
        { error: 'Only authorized administrators can restore membership requests.' },
        403
      );
    }

    const subId = c.req.param('subId') || '';
    if (!isValidFirestoreId(subId)) {
      return c.json({ error: 'Invalid subscription ID.' }, 400);
    }

    const subDocMeta = await fsGetRawDocWithMeta(
      c.env,
      'membershipSubscriptions',
      subId,
      caller.idToken
    );
    if (!subDocMeta) {
      return c.json({ error: 'Membership request not found.' }, 404);
    }
    const subDoc = fromFirestoreDoc<MembershipSubscription>({
      name: `membershipSubscriptions/${subId}`,
      fields: subDocMeta.fields,
    });

    const plan = buildMembershipRestoreWrites({
      subId,
      subDoc,
      actorEmailOrId: caller.email || caller.uid,
      actorUid: caller.uid,
      now: new Date(),
    });

    if (plan.alreadyRestored) {
      return c.json({
        ok: true,
        alreadyRestored: true,
        subscriptionId: subId,
        archived: false,
        restoredAt: plan.restoredAt,
      });
    }

    const subWrite = plan.writes.find(
      (w) => w.collection === 'membershipSubscriptions' && w.docId === subId
    );
    if (subWrite && subDocMeta.updateTime) {
      subWrite.currentUpdateTime = subDocMeta.updateTime;
    }

    const authMode = await commitWorkerAdminMembershipWrites(c.env, caller, plan.writes);

    await enqueueSheetsSubscriptionSync(c.env, {
      subscriptionId: subId,
      userId: subDoc.userId,
      eventType: 'Restored',
      previousStatus: 'archived',
      newStatus: subDoc.status,
      actor: caller.email || caller.uid,
      source: (subDoc as { source?: string }).source || 'web_app',
      eventKey: `restored_${plan.restoredAt.replace(/[^a-zA-Z0-9]/g, '').slice(0, 14)}`,
    });

    return c.json({
      ok: true,
      subscriptionId: subId,
      archived: false,
      restoredAt: plan.restoredAt,
      restoredBy: caller.email || caller.uid,
      restoredByUid: caller.uid,
      authMode,
    });
  } catch (err) {
    return errorResponse(c, err, 'Unable to restore membership request.');
  }
});
// Diagnostic only: tests service-account Firestore READ access.
// Does not write data or change CFO Auto Approval.
app.get('/api/admin/cfo/firestore-diagnostic', requireAuth, async (c) => {
  let stage: 'auth_check' | 'service_account_token' | 'firestore_read' = 'auth_check';
  const serviceAccount = inspectServiceAccountConfig(c.env);

  try {
    const caller = c.get('verifiedCaller');
    const membership = await resolveCallerMembership(c.env, caller);

    if (!membership.isAdmin) {
      return c.json({ ok: false, error: 'Administrator access required.' }, 403);
    }

    stage = 'service_account_token';
    const token = await mintServiceAccountFirestoreToken(c.env);

    if (!token) {
      return c.json({
        ok: false,
        stage,
        code: 'TOKEN_NOT_ISSUED',
        serviceAccount,
      }, 502);
    }

    stage = 'firestore_read';

    const plans = await fsListDocs<MembershipPlan>(c.env, 'membershipPlans', token, 100);

    return c.json({
      ok: true,
      tokenObtained: true,
      firestoreRead: true,
      documentCount: plans.length,
      serviceAccount,
    });
  } catch (err) {
    const httpStatus = err instanceof HttpError ? err.status : undefined;
    const googleStatus = err instanceof FirestoreError ? err.googleStatus : undefined;
    const googleReason = err instanceof FirestoreError ? err.googleReason : undefined;
    const permissionDenied = httpStatus === 403;

    return c.json({
      ok: false,
      stage,
      code: permissionDenied
        ? 'FIRESTORE_PERMISSION_DENIED'
        : stage === 'auth_check'
          ? 'AUTH_CHECK_FAILED'
          : stage === 'service_account_token'
            ? 'TOKEN_MINT_FAILED'
            : 'FIRESTORE_READ_FAILED',
      ...(typeof httpStatus === 'number' ? { httpStatus } : {}),
      ...(googleStatus ? { googleStatus } : {}),
      ...(googleReason ? { googleReason } : {}),
      serviceAccount,
    }, 502);
  }
});

// Admin-only diagnostic: verifies service-account READ, WRITE, and DELETE on a
// disposable doc inside the rules-locked `_diagnostics` collection.
// Never touches `users`, `membershipSubscriptions`, or CFO Auto Approval.
app.post('/api/admin/cfo/firestore-write-diagnostic', requireAuth, async (c) => {
  let stage:
    | 'auth_check'
    | 'service_account_token'
    | 'firestore_read'
    | 'firestore_write'
    | 'firestore_cleanup' = 'auth_check';
  const serviceAccount = inspectServiceAccountConfig(c.env);
  let token: string | null = null;
  let diagDocId = '';
  let writeSucceeded = false;
  let cleanupOk: boolean | undefined;

  try {
    const caller = c.get('verifiedCaller');
    const membership = await resolveCallerMembership(c.env, caller);

    if (!membership.isAdmin) {
      return c.json({ ok: false, error: 'Administrator access required.' }, 403);
    }

    stage = 'service_account_token';
    token = await mintServiceAccountFirestoreToken(c.env);
    if (!token) {
      return c.json({
        ok: false,
        stage,
        code: 'TOKEN_NOT_ISSUED',
        serviceAccount,
      }, 502);
    }

    stage = 'firestore_read';
    const plans = await fsListDocs<MembershipPlan>(c.env, 'membershipPlans', token, 1);

    stage = 'firestore_write';
    diagDocId = `diag_${Date.now()}_${randomHex(4)}`;
    await fsCommit(
      c.env,
      [
        {
          collection: '_diagnostics',
          docId: diagDocId,
          fields: {
            kind: 'write_diagnostic',
            ok: true,
          },
          serverTimestampFields: ['createdAt'],
          mustExist: false,
        },
      ],
      token
    );
    writeSucceeded = true;

    stage = 'firestore_cleanup';
    await fsDeleteDoc(c.env, '_diagnostics', diagDocId, token);
    cleanupOk = true;

    return c.json({
      ok: true,
      tokenObtained: true,
      firestoreRead: true,
      firestoreWrite: true,
      cleanupOk,
      readDocumentCount: plans.length,
      serviceAccount,
    });
  } catch (err) {
    if (writeSucceeded && cleanupOk === undefined && token && diagDocId) {
      cleanupOk = false;
    }
    const httpStatus = err instanceof HttpError ? err.status : undefined;
    const googleStatus = err instanceof FirestoreError ? err.googleStatus : undefined;
    const googleReason = err instanceof FirestoreError ? err.googleReason : undefined;
    const permissionDenied = httpStatus === 403;

    console.warn('[admin/firestore-write-diagnostic] failed', {
      stage,
      ...(typeof httpStatus === 'number' ? { httpStatus } : {}),
      ...(googleStatus ? { googleStatus } : {}),
      ...(googleReason ? { googleReason } : {}),
      projectMatchesTarget: serviceAccount.projectMatchesTarget,
    });

    return c.json({
      ok: false,
      stage,
      code: permissionDenied
        ? 'FIRESTORE_PERMISSION_DENIED'
        : stage === 'auth_check'
          ? 'AUTH_CHECK_FAILED'
          : stage === 'service_account_token'
            ? 'TOKEN_MINT_FAILED'
            : stage === 'firestore_read'
              ? 'FIRESTORE_READ_FAILED'
              : stage === 'firestore_write'
                ? 'FIRESTORE_WRITE_FAILED'
                : 'FIRESTORE_CLEANUP_FAILED',
      ...(typeof httpStatus === 'number' ? { httpStatus } : {}),
      ...(googleStatus ? { googleStatus } : {}),
      ...(googleReason ? { googleReason } : {}),
      ...(typeof cleanupOk === 'boolean' ? { cleanupOk } : {}),
      serviceAccount,
    }, 502);
  }
});

// 21. GET /api/admin/cfo/auto-approval
app.get('/api/admin/cfo/auto-approval', requireAuth, async (c) => {
  try {
    const caller = c.get('verifiedCaller');
    const membership = await resolveCallerMembership(c.env, caller);
    if (!membership.isAdmin) {
      return c.json(
        { error: 'Only authorized administrators can view CFO Auto Approval settings.' },
        403
      );
    }

    const remoteDoc = await fsGetDoc<{
      id: string;
      enabled?: boolean;
      updatedBy?: string;
      updatedAt?: string;
    }>(c.env, 'adminSettings', CFO_AUTO_APPROVAL_DOC_ID, caller.idToken).catch(() => null);

    if (remoteDoc && typeof remoteDoc.enabled === 'boolean') {
      await saveSyncedAutoApprovalStateToStore(c.env, {
        enabled: remoteDoc.enabled,
        updatedBy: remoteDoc.updatedBy,
        updatedAt: typeof remoteDoc.updatedAt === 'string' ? remoteDoc.updatedAt : undefined,
      }).catch(() => {});
    }

    const effective = await getEffectiveAutoApprovalStateFromStore(c.env);
    const serviceAccountConfigured = hasServiceAccountSecret(c.env);

    return c.json({
      ok: true,
      enabled: effective.enabled,
      source: effective.source,
      updatedBy: effective.updatedBy || null,
      updatedAt: effective.updatedAt || null,
      persistedInFirestore: Boolean(remoteDoc),
      serverAutoWriteReady: serviceAccountConfigured,
      blocker: serviceAccountConfigured ? null : 'SERVER_FIRESTORE_AUTH_REQUIRED',
    });
  } catch (err) {
    return errorResponse(c, err, 'Unable to load CFO Auto Approval settings.');
  }
});

// 22. PUT /api/admin/cfo/auto-approval
app.put('/api/admin/cfo/auto-approval', requireAuth, async (c) => {
  try {
    const caller = c.get('verifiedCaller');
    const membership = await resolveCallerMembership(c.env, caller);
    if (!membership.isAdmin) {
      return c.json(
        { error: 'Only authorized administrators can update CFO Auto Approval settings.' },
        403
      );
    }

    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    if (typeof body.enabled !== 'boolean') {
      return c.json({ error: 'Boolean field "enabled" is required.' }, 400);
    }
    const enabled = body.enabled;

    const existingDoc = await fsGetDoc<{ id: string }>(
      c.env,
      'adminSettings',
      CFO_AUTO_APPROVAL_DOC_ID,
      caller.idToken
    ).catch(() => null);

    await fsCommit(
      c.env,
      [
        {
          collection: 'adminSettings',
          docId: CFO_AUTO_APPROVAL_DOC_ID,
          fields: {
            id: CFO_AUTO_APPROVAL_DOC_ID,
            notificationEmail: CFO_AUTO_APPROVAL_SETTING_EMAIL,
            enabled,
            updatedBy: caller.uid,
          },
          serverTimestampFields: ['updatedAt'],
          mustExist: Boolean(existingDoc),
        },
      ],
      caller.idToken
    );

    const updatedAt = new Date().toISOString();
    await saveSyncedAutoApprovalStateToStore(c.env, {
      enabled,
      updatedBy: caller.uid,
      updatedAt,
    });

    const serviceAccountConfigured = hasServiceAccountSecret(c.env);
    return c.json({
      ok: true,
      enabled,
      source: 'firestore_synced',
      updatedBy: caller.uid,
      updatedAt,
      persistedInFirestore: true,
      serverAutoWriteReady: serviceAccountConfigured,
      blocker: serviceAccountConfigured ? null : 'SERVER_FIRESTORE_AUTH_REQUIRED',
    });
  } catch (err) {
    return errorResponse(c, err, 'Unable to save CFO Auto Approval settings.');
  }
});

// 23. POST /api/cfo/auto-decision
// Exact 12-field HMAC-SHA256 signing contract + atomic Durable Object nonce replay
// and duplicate transaction protection + optional service-account Firestore writer.
app.post('/api/cfo/auto-decision', async (c) => {
  try {
    const secret = (c.env.CFO_SHARED_SECRET || '').trim();
    if (!secret) {
      return c.json(
        {
          ok: false,
          approved: false,
          mode: 'manual_review',
          error: 'CFO_SHARED_SECRET is not configured.',
        },
        503
      );
    }

    const raw = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    if (raw.source !== 'web_app' && raw.source !== 'telegram') {
      return c.json(
        {
          ok: false,
          approved: false,
          mode: 'manual_review',
          error: 'Field "source" must be "web_app" or "telegram".',
        },
        400
      );
    }

    const payload: CfoAutoDecisionPayload = {
      source: raw.source,
      subscriptionId: cleanDecisionField(raw.subscriptionId, 128) || undefined,
      telegramChatId: cleanDecisionField(raw.telegramChatId, 64) || undefined,
      studentEmail: cleanDecisionField(raw.studentEmail, 200) || undefined,
      studentName: cleanDecisionField(raw.studentName, 120) || undefined,
      planId: cleanDecisionField(raw.planId, 128) || undefined,
      planName: cleanDecisionField(raw.planName, 100),
      expectedAmount: Number(raw.expectedAmount),
      paidAmount: Number(raw.paidAmount),
      currency: cleanDecisionField(raw.currency, 16),
      expectedCurrency: cleanDecisionField(raw.expectedCurrency || 'MMK', 16),
      paymentMethod: cleanDecisionField(raw.paymentMethod, 64) || undefined,
      expectedPaymentMethod: cleanDecisionField(raw.expectedPaymentMethod, 64) || undefined,
      paymentDate: cleanDecisionField(raw.paymentDate, 40),
      transactionId: cleanDecisionField(raw.transactionId, 120),
      receiverName: cleanDecisionField(raw.receiverName, 120) || undefined,
      receiverPhone: cleanDecisionField(raw.receiverPhone, 64) || undefined,
      screenshotSha256: cleanDecisionField(raw.screenshotSha256, 64) || undefined,
      cfoVerified: raw.cfoVerified === true,
      suspicious: raw.suspicious === true,
      duplicateDetected: raw.duplicateDetected === true,
      timestamp: Number(raw.timestamp),
      nonce: cleanDecisionField(raw.nonce, 128),
      signature: cleanDecisionField(raw.signature, 64),
    };

    // Reuse exact 12-field HMAC verification (skip in-memory nonce record; use atomic DO below)
    const sigCheck = verifyCfoDecisionSignature(payload, secret, Date.now(), {
      skipReplayRecord: true,
    });
    if (!sigCheck.ok) {
      return c.json(
        {
          ok: false,
          approved: false,
          mode: 'manual_review',
          error: sigCheck.error || 'Unauthorized CFO decision request.',
        },
        (sigCheck.httpStatus || 401) as 400 | 401 | 409 | 503
      );
    }

    // Persistent atomic nonce replay protection via SQLite Durable Object
    const nonceCheck = await consumeCfoNonceAtomic(c.env, payload.nonce.toLowerCase());
    if (!nonceCheck.ok) {
      return c.json(
        {
          ok: false,
          approved: false,
          mode: 'manual_review',
          error: nonceCheck.error || 'Replay detected: nonce already used.',
        },
        nonceCheck.replay ? 409 : 500
      );
    }

    // Load authoritative Auto Approval setting (DO synced -> env -> strict default OFF)
    const autoState = await getEffectiveAutoApprovalStateFromStore(c.env);
    if (!autoState.enabled) {
      return c.json({
        ok: true,
        source: payload.source,
        autoApprovalEnabled: false,
        autoApprovalSource: autoState.source,
        eligible: false,
        approved: false,
        mode: 'manual_review',
        reasons: ['Auto Approval is disabled; payment stays Pending for manual Admin review.'],
      });
    }

    // Extra env-isolated receiver guard
    if (!checkReceiverAgainstEnv(c.env, payload.receiverName, payload.receiverPhone)) {
      return c.json({
        ok: true,
        source: payload.source,
        autoApprovalEnabled: true,
        autoApprovalSource: autoState.source,
        eligible: false,
        approved: false,
        mode: 'manual_review',
        reasons: ['Receiver name/phone does not match the expected account.'],
      });
    }

    // Persistent atomic duplicate transaction guard across ALL Worker isolates
    const normalizedTxId = normalizeTransactionId(payload.transactionId);
    const txSubKey =
      payload.source === 'web_app'
        ? cleanDecisionField(payload.subscriptionId, 128)
        : `tg:${cleanDecisionField(payload.telegramChatId, 64)}`;

    if (normalizedTxId && txSubKey) {
      const txReserve = await reserveProcessedTxAtomic(c.env, normalizedTxId, txSubKey);
      if (txReserve.duplicate) {
        return c.json({
          ok: true,
          source: payload.source,
          autoApprovalEnabled: true,
          autoApprovalSource: autoState.source,
          eligible: false,
          approved: false,
          mode: 'manual_review',
          reasons: ['Duplicate Transaction ID already processed for another order.'],
        });
      }
      if (txReserve.alreadyCommitted) {
        return c.json({
          ok: true,
          source: payload.source,
          autoApprovalEnabled: true,
          autoApprovalSource: autoState.source,
          eligible: false,
          approved: false,
          alreadyProcessed: true,
          mode: 'already_processed',
          reasons: ['Transaction was already verified and approved.'],
        });
      }
    }

    let committed = false;
    try {
      // Optional unattended server-side Firestore OAuth token (requires Blaze + least-privilege IAM).
      // Returns null when absent -> safely falls back to 503 SERVER_FIRESTORE_AUTH_REQUIRED.
      const serverBearer = await mintServiceAccountFirestoreToken(c.env).catch(() => null);

      // When no service-account token exists, run eligibility checks cleanly first
      // so invalid/incomplete/bad-email slips still return 200 manual_review instead of 503.
      if (!serverBearer) {
        const result = await processCfoAutoDecision(payload, {
          plans: DEFAULT_MEMBERSHIP_PLANS,
          autoApprovalEnabled: true,
          isServerWriteAvailable: false,
        });
        const { httpStatus, ...body } = result;
        return c.json(body, httpStatus as 200 | 400 | 503);
      }

      // If Firestore returns 403/401 (e.g., Starter Tier IAM blocked), catch and return 503 cleanly.
      let firestoreAuthDenied = false;
      const livePlans = await fsListDocs<MembershipPlan>(
        c.env,
        'membershipPlans',
        serverBearer,
        100
      ).catch((err) => {
        if (err instanceof HttpError && err.status === 403) {
          firestoreAuthDenied = true;
          return null;
        }
        return null;
      });
      const plans =
        Array.isArray(livePlans) && livePlans.length > 0 ? livePlans : DEFAULT_MEMBERSHIP_PLANS;

      if (firestoreAuthDenied) {
        return c.json(
          {
            ok: false,
            source: payload.source,
            autoApprovalEnabled: true,
            autoApprovalSource: autoState.source,
            eligible: evaluateCfoAutoApprovalEligibility(payload, {
              plans: DEFAULT_MEMBERSHIP_PLANS,
            }).eligible,
            approved: false,
            mode: 'manual_review',
            code: 'SERVER_FIRESTORE_AUTH_REQUIRED',
            message:
              'Firestore denied server-side service account access. Upgrade to Blaze with least-privilege IAM before enabling unattended approvals.',
          },
          503
        );
      }

      const rawStudentEmail = cleanDecisionField(raw.studentEmail, 200);
      const result = await processCfoAutoDecision(payload, {
        plans,
        autoApprovalEnabled: true,
        isServerWriteAvailable: true,
        loadWebAppSubscription: async (subId: string) => {
          const subDoc = await fsGetDoc<MembershipSubscription>(
            c.env,
            'membershipSubscriptions',
            subId,
            serverBearer
          ).catch((err) => {
            if (err instanceof HttpError && err.status === 403) {
              firestoreAuthDenied = true;
              return null;
            }
            throw err;
          });
          if (!subDoc) return { subDoc: null, targetUser: null };
          const targetUser =
            subDoc.userId && subDoc.userId !== 'guest' && isValidFirestoreId(subDoc.userId)
              ? await fsGetDoc<UserProfile>(c.env, 'users', subDoc.userId, serverBearer).catch(
                  (err) => {
                    if (err instanceof HttpError && err.status === 403) {
                      firestoreAuthDenied = true;
                      return null;
                    }
                    return null;
                  }
                )
              : null;
          return { subDoc, targetUser };
        },
        findUsersByEmail: async (normalizedEmail: string) => {
          const candidates = new Map<string, UserProfile & { id?: string }>();
          const queries = [normalizedEmail];
          if (rawStudentEmail && rawStudentEmail !== normalizedEmail) {
            queries.push(rawStudentEmail);
          }
          for (const emailQuery of queries) {
            const rows = await fsQueryDocsByField<UserProfile & { id?: string }>(
              c.env,
              'users',
              'email',
              emailQuery,
              serverBearer,
              5
            ).catch((err) => {
              if (err instanceof HttpError && err.status === 403) {
                firestoreAuthDenied = true;
                return [];
              }
              throw err;
            });
            for (const row of rows) {
              const key = cleanDecisionField(row.id || row.uid || '', 128);
              if (key) candidates.set(key, row);
            }
          }
          return Array.from(candidates.values());
        },
        commitWrites: async (writes: CommitWriteInput[]) => {
          await fsCommit(c.env, writes, serverBearer);
        },
      });

      if (firestoreAuthDenied) {
        return c.json(
          {
            ok: false,
            source: payload.source,
            autoApprovalEnabled: true,
            autoApprovalSource: autoState.source,
            eligible: evaluateCfoAutoApprovalEligibility(payload, {
              plans,
            }).eligible,
            approved: false,
            mode: 'manual_review',
            code: 'SERVER_FIRESTORE_AUTH_REQUIRED',
            message:
              'Firestore denied server-side service account access. Upgrade to Blaze with least-privilege IAM before enabling unattended approvals.',
          },
          503
        );
      }

      if (result.approved && normalizedTxId && txSubKey) {
        await commitProcessedTxAtomic(c.env, normalizedTxId, txSubKey).catch(() => {});
        committed = true;
      }

      if (result.approved) {
        const syncSubId =
          result.ledgerSubscriptionId || cleanDecisionField(payload.subscriptionId, 128);
        if (syncSubId) {
          await enqueueSheetsSubscriptionSync(c.env, {
            subscriptionId: syncSubId,
            userId: result.userId,
            eventType: payload.source === 'telegram' ? 'Extension' : 'New Subscription',
            newStatus: 'approved',
            actor: 'CFO Auto Approval',
            source: payload.source,
            eventKey: payload.source === 'telegram' ? 'tg_extension' : 'cfo_approved',
          });
        }
      }

      const { httpStatus, ...body } = result;
      return c.json(body, httpStatus as 200 | 400 | 503);
    } catch (innerErr) {
      if (innerErr instanceof HttpError && innerErr.status === 403) {
        return c.json(
          {
            ok: false,
            source: payload.source,
            autoApprovalEnabled: true,
            autoApprovalSource: autoState.source,
            approved: false,
            mode: 'manual_review',
            code: 'SERVER_FIRESTORE_AUTH_REQUIRED',
            message:
              'Firestore denied unattended server-side write permission. Routed safely to manual Admin review.',
          },
          503
        );
      }
      throw innerErr;
    } finally {
      if (!committed && normalizedTxId && txSubKey) {
        await releaseProcessedTxAtomic(c.env, normalizedTxId, txSubKey).catch(() => {});
      }
    }
  } catch (err) {
    console.warn('[cfo/auto-decision] Error', {
      message: err instanceof Error ? err.message.slice(0, 180) : 'Unexpected error',
    });
    return c.json(
      {
        ok: false,
        approved: false,
        mode: 'manual_review',
        error: 'Unable to process CFO auto-decision request.',
      },
      500
    );
  }
});

// 24. POST /api/admin/memberships/migrate-expiry-timestamps
app.post('/api/admin/memberships/migrate-expiry-timestamps', requireAuth, async (c) => {
  try {
    const caller = c.get('verifiedCaller');
    const membership = await resolveCallerMembership(c.env, caller);
    if (!membership.isAdmin) {
      return c.json({ error: 'Administrator privileges required.' }, 403);
    }

    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const dryRun = body.dryRun !== false;
    const rawUsers = await fsListAllRawDocs(c.env, 'users', caller.idToken);
    const nowMs = Date.now();

    let wouldMigrate = 0;
    let wouldMigrateExpired = 0;
    let skippedAlreadyMigrated = 0;
    let skippedLifetime = 0;
    let skippedNoExpiry = 0;
    const invalidUids: string[] = [];
    const pendingWrites: CommitWriteInput[] = [];

    for (const userDoc of rawUsers) {
      const plan = planExpiryTimestampMigration(userDoc.fields, nowMs);
      if (plan.action === 'migrate') {
        wouldMigrate += 1;
        if (plan.alreadyExpired) wouldMigrateExpired += 1;
        pendingWrites.push({
          collection: 'users',
          docId: userDoc.id,
          fields: { membershipExpiresAtTs: plan.date },
          updateMaskPaths: ['membershipExpiresAtTs'],
          serverTimestampFields: ['updatedAt'],
          mustExist: true,
        });
      } else if (plan.reason === 'already_migrated') {
        skippedAlreadyMigrated += 1;
      } else if (plan.reason === 'lifetime') {
        skippedLifetime += 1;
      } else if (plan.reason === 'no_expiry_string') {
        skippedNoExpiry += 1;
      } else if (plan.reason === 'invalid_expiry_string') {
        invalidUids.push(userDoc.id);
      }
    }

    let migrated = 0;
    const errors: Array<{ batchStart: number; message: string }> = [];
    if (!dryRun && pendingWrites.length > 0) {
      const BATCH_SIZE = 20;
      for (let i = 0; i < pendingWrites.length; i += BATCH_SIZE) {
        const batch = pendingWrites.slice(i, i + BATCH_SIZE);
        try {
          await fsCommit(c.env, batch, caller.idToken);
          migrated += batch.length;
        } catch (err) {
          errors.push({
            batchStart: i,
            message: err instanceof Error ? err.message.slice(0, 180) : 'Commit failed',
          });
        }
      }
    }

    return c.json({
      ok: errors.length === 0,
      dryRun,
      totalUsers: rawUsers.length,
      wouldMigrate,
      wouldMigrateExpired,
      migrated,
      skippedAlreadyMigrated,
      skippedLifetime,
      skippedNoExpiry,
      skippedInvalid: invalidUids.length,
      invalidUids: invalidUids.slice(0, 25),
      errors,
    });
  } catch (err) {
    return errorResponse(c, err, 'Unable to migrate expiry timestamps.');
  }
});

// 25. GET /api/admin/seed-lessons
app.get('/api/admin/seed-lessons', requireAuth, async (c) => {
  try {
    const caller = c.get('verifiedCaller');
    const membership = await resolveCallerMembership(c.env, caller);
    if (!membership.isAdmin) {
      return c.json({ error: 'Administrator privileges required.' }, 403);
    }
    return c.json({ lessons: PROTECTED_DEFAULT_LESSONS });
  } catch (err) {
    return errorResponse(c, err, 'Unable to load seed lessons.');
  }
});

// 26. GET /api/lessons
app.get('/api/lessons', requireAuth, async (c) => {
  try {
    const caller = c.get('verifiedCaller');
    const membership = await resolveCallerMembership(c.env, caller);
    if (!membership.hasLessonAccess) {
      return c.json(
        {
          error: membership.isExpired
            ? 'Your membership plan has expired. Please renew to continue.'
            : membership.membershipStatus === 'pending'
              ? 'Your payment is waiting for admin approval.'
              : membership.membershipStatus === 'rejected'
                ? 'Your payment was not approved. Please review and resubmit.'
                : 'Active Membership Required.',
          membershipStatus: membership.membershipStatus,
          isExpired: membership.isExpired,
        },
        403
      );
    }

    const remoteLessons = await fsListDocs<Lesson>(c.env, 'lessons', caller.idToken).catch(() => []);
    const merged = mergeLessonsById(PROTECTED_DEFAULT_LESSONS, remoteLessons).filter(
      (l) =>
        (membership.isAdmin || membership.isTeacher || l.isPublished) &&
        (membership.canAccessModule(l.module) || l.isFreePreview)
    );
    const apiOrigin = resolveApiPublicOrigin(c);
    const signed = await Promise.all(
      merged.map((lesson) => signLessonForApprovedCaller(c.env, lesson, caller.uid, apiOrigin))
    );
    return c.json({ lessons: signed });
  } catch (err) {
    return errorResponse(c, err, 'Unable to load lessons.');
  }
});

// 27. GET /api/lessons/:lessonId
app.get('/api/lessons/:lessonId', requireAuth, async (c) => {
  try {
    const caller = c.get('verifiedCaller');
    const lessonId = c.req.param('lessonId') || '';
    if (!isValidFirestoreId(lessonId)) {
      return c.json({ error: 'Invalid lesson ID.' }, 400);
    }

    const membership = await resolveCallerMembership(c.env, caller);
    if (membership.hasLessonAccess) {
      let lesson = await fsGetDoc<Lesson>(c.env, 'lessons', lessonId, caller.idToken).catch(
        () => null
      );
      if (!lesson) {
        lesson = PROTECTED_DEFAULT_LESSONS.find((l) => l.id === lessonId) || null;
      }
      if (!lesson || (!lesson.isPublished && !membership.isAdmin && !membership.isTeacher)) {
        return c.json({ error: 'Lesson not found.' }, 404);
      }
      if (!membership.canAccessModule(lesson.module) && !lesson.isFreePreview) {
        return c.json(
          {
            error: `Your current plan (${membership.activePlanName || 'Starter'}) does not include ${lesson.module} lessons. Upgrade your membership plan to unlock this module.`,
            membershipStatus: membership.membershipStatus,
            moduleRestricted: true,
          },
          403
        );
      }
      return c.json({
        lesson: await signLessonForApprovedCaller(
          c.env,
          lesson,
          caller.uid,
          resolveApiPublicOrigin(c)
        ),
      });
    }

    const defaultCandidate = PROTECTED_DEFAULT_LESSONS.find((l) => l.id === lessonId);
    if (defaultCandidate?.isFreePreview && defaultCandidate.isPublished) {
      return c.json({
        lesson: await signLessonForApprovedCaller(
          c.env,
          defaultCandidate,
          caller.uid,
          resolveApiPublicOrigin(c)
        ),
      });
    }

    return c.json(
      {
        error: membership.isExpired
          ? 'Your membership plan has expired. Please renew a membership plan to continue learning.'
          : membership.membershipStatus === 'pending'
            ? 'Your payment is waiting for admin approval.'
            : membership.membershipStatus === 'rejected'
              ? 'Your payment was rejected. Please contact support or resubmit.'
              : 'Active Membership Required.',
        membershipStatus: membership.membershipStatus,
        isExpired: membership.isExpired,
      },
      403
    );
  } catch (err) {
    return errorResponse(c, err, 'Unable to load lesson.');
  }
});

// 28. GET /api/lessons/:lessonId/worksheet
app.get('/api/lessons/:lessonId/worksheet', requireAuth, async (c) => {
  try {
    const caller = c.get('verifiedCaller');
    const lessonId = c.req.param('lessonId') || '';
    if (!isValidFirestoreId(lessonId)) {
      return c.json({ error: 'Invalid lesson ID.' }, 400);
    }

    const membership = await resolveCallerMembership(c.env, caller);
    if (!membership.hasLessonAccess) {
      return c.json(
        {
          error: membership.isExpired
            ? 'Your membership plan has expired. Please renew to download worksheets.'
            : membership.membershipStatus === 'pending'
              ? 'Your payment is waiting for admin approval.'
              : 'Active Membership Required.',
          membershipStatus: membership.membershipStatus,
        },
        403
      );
    }

    let lesson = await fsGetDoc<Lesson>(c.env, 'lessons', lessonId, caller.idToken).catch(
      () => null
    );
    if (!lesson) {
      lesson = PROTECTED_DEFAULT_LESSONS.find((l) => l.id === lessonId) || null;
    }
    if (!lesson) {
      return c.json({ error: 'Lesson not found.' }, 404);
    }
    if (!membership.canAccessModule(lesson.module) && !lesson.isFreePreview) {
      return c.json(
        { error: `Your current plan does not include ${lesson.module} study materials.` },
        403
      );
    }

    const textContent = buildWorksheetText(lesson);
    const safeFilename = `${lessonId.replace(/[^a-zA-Z0-9_-]/g, '_')}_study_guide.txt`;
    return new Response(textContent, {
      status: 200,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Content-Disposition': `attachment; filename="${safeFilename}"`,
        'Cache-Control': 'private, no-store',
      },
    });
  } catch (err) {
    return errorResponse(c, err, 'Unable to download worksheet.');
  }
});

// 29. GET /api/media/access
app.get('/api/media/access', async (c) => {
  const token = c.req.query('token') || '';
  const payload = await verifySignedMediaToken(c.env, token);
  if (!payload) {
    return c.json({ error: 'Missing, invalid, or expired signed media URL.' }, 403);
  }

  if (payload.provider === 'imagekit') {
    if (!isImageKitConfigured(c.env)) {
      return c.json({ error: 'ImageKit media storage is not configured on this server.' }, 503);
    }
    try {
      const signedUrl = await getSignedImageKitUrl(c.env, payload.key, 900);
      return new Response(null, {
        status: 302,
        headers: { Location: signedUrl, 'Cache-Control': 'private, no-store' },
      });
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : 'Unable to generate signed media URL.' },
        500
      );
    }
  }

  if (payload.provider === 'r2') {
    const result = await readOptionalR2Media(c.env, payload.key, 'private, no-store', 900);
    if (result.kind === 'disabled') return c.json(storageDisabledJsonResponse(), 503);
    if (result.kind === 'response') return result.response;
    if (result.kind === 'redirect') {
      return new Response(null, {
        status: 302,
        headers: { Location: result.url, 'Cache-Control': 'private, no-store' },
      });
    }
    return c.json({ error: 'Protected media asset not found.' }, 404);
  }

  // Legacy 'local' token maps to optional R2 binding path
  const cleanKey = payload.key.replace(/^\/+/, '');
  const legacyResult = await readOptionalR2Media(c.env, cleanKey, 'private, no-store');
  if (legacyResult.kind === 'disabled') return c.json(storageDisabledJsonResponse(), 503);
  if (legacyResult.kind === 'response') return legacyResult.response;
  return c.json({ error: 'Protected media asset not found.' }, 404);
});

// 30. GET /api/private/lessons/:filename
app.get('/api/private/lessons/:filename', requireAuth, async (c) => {
  try {
    const caller = c.get('verifiedCaller');
    const membership = await resolveCallerMembership(c.env, caller);
    if (!membership.hasLessonAccess) {
      return c.json({ error: 'Lifetime Membership approval required.' }, 403);
    }
    const safeName = sanitizeStorageKeySegment(c.req.param('filename') || '');
    if (!safeName) return c.json({ error: 'Invalid filename.' }, 400);
    const result = await readOptionalR2Media(c.env, `lessons/${safeName}`, 'private, no-store');
    if (result.kind === 'disabled') return c.json(storageDisabledJsonResponse(), 503);
    if (result.kind === 'response') return result.response;
    return c.json({ error: 'Lesson media file not found.' }, 404);
  } catch (err) {
    return errorResponse(c, err, 'Access denied.');
  }
});

// 31. GET /api/private/payment-proofs/:filename
app.get('/api/private/payment-proofs/:filename', requireAuth, async (c) => {
  try {
    const caller = c.get('verifiedCaller');
    const membership = await resolveCallerMembership(c.env, caller);
    const filename = c.req.param('filename') || '';

    if (filename.startsWith('ik-')) {
      const decoded = safeDecodeSegment(filename.slice(3));
      const subId = decoded ? decoded.trim() : '';
      if (!subId || !isValidFirestoreId(subId)) {
        return c.json({ error: 'Invalid payment proof reference.' }, 400);
      }
      const subDoc = await fsGetDoc<MembershipSubscription>(
        c.env,
        'membershipSubscriptions',
        subId,
        caller.idToken
      );
      if (!subDoc) {
        return c.json({ error: 'Payment proof record not found.' }, 404);
      }
      if (!membership.isAdmin && subDoc.userId !== caller.uid) {
        return c.json(
          { error: 'Only administrators can inspect student payment screenshots.' },
          403
        );
      }
      const filePath = String(subDoc.screenshotStorageFilePath || '').trim();
      if (
        subDoc.screenshotStorageMode !== 'imagekit' ||
        !filePath ||
        !filePath.startsWith('/eclub4u/payment-proofs/') ||
        filePath.includes('..')
      ) {
        return c.json({ error: 'Private ImageKit payment screenshot not found.' }, 404);
      }
      if (!isImageKitConfigured(c.env)) {
        return c.json({ error: 'ImageKit media storage is not configured on this server.' }, 503);
      }
      try {
        const signedUrl = await getSignedImageKitUrl(c.env, filePath, 300);

        if ((c.req.query('delivery') || '').toLowerCase() === 'stream') {
          const upstream = await fetch(signedUrl, {
            signal: AbortSignal.timeout(15_000),
          });
          if (!upstream.ok) {
            return c.json(
              {
                error:
                  upstream.status === 404
                    ? 'Private ImageKit payment screenshot not found.'
                    : 'Unable to load private ImageKit payment screenshot.',
              },
              upstream.status === 404 ? 404 : 502
            );
          }
          const rawCt = (upstream.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
          const safeContentType =
            rawCt === 'image/jpeg' || rawCt === 'image/png' || rawCt === 'image/webp'
              ? rawCt
              : subDoc.screenshotMimeType === 'image/png' ||
                  subDoc.screenshotMimeType === 'image/webp'
                ? subDoc.screenshotMimeType
                : 'image/jpeg';
          const declaredLen = Number(upstream.headers.get('content-length') || '');
          if (Number.isFinite(declaredLen) && declaredLen > 10 * 1024 * 1024) {
            return c.json({ error: 'Screenshot exceeds maximum allowed preview size.' }, 502);
          }
          const bytes = new Uint8Array(await upstream.arrayBuffer());
          if (bytes.byteLength > 10 * 1024 * 1024) {
            return c.json({ error: 'Screenshot exceeds maximum allowed preview size.' }, 502);
          }
          return new Response(bytes, {
            status: 200,
            headers: {
              'Content-Type': safeContentType,
              'X-Content-Type-Options': 'nosniff',
              'Cache-Control': 'private, no-store',
            },
          });
        }

        return new Response(null, {
          status: 302,
          headers: { Location: signedUrl, 'Cache-Control': 'private, no-store' },
        });
      } catch (signErr) {
        console.error('[private/payment-proofs] ImageKit signing failed', {
          subscriptionId: subId,
          reason: sanitizeImageKitError(c.env, signErr),
        });
        return c.json({ error: 'Unable to sign private ImageKit screenshot URL.' }, 502);
      }
    }

    if (filename.startsWith('r2sub-')) {
      const decoded = safeDecodeSegment(filename.slice(6));
      const subId = decoded ? decoded.trim() : '';
      if (!subId || !isValidFirestoreId(subId)) {
        return c.json({ error: 'Invalid payment proof reference.' }, 400);
      }
      const subDoc = await fsGetDoc<MembershipSubscription>(
        c.env,
        'membershipSubscriptions',
        subId,
        caller.idToken
      );
      if (!subDoc) {
        return c.json({ error: 'Payment proof record not found.' }, 404);
      }
      if (!membership.isAdmin && subDoc.userId !== caller.uid) {
        return c.json(
          { error: 'Only administrators can inspect student payment screenshots.' },
          403
        );
      }
      const filePath = String(subDoc.screenshotStorageFilePath || '').trim();
      const seg = filePath.startsWith('payment-proofs/')
        ? sanitizeStorageKeySegment(filePath.slice('payment-proofs/'.length))
        : null;
      if (subDoc.screenshotStorageMode !== 'cloudflare-r2' || !seg) {
        return c.json({ error: 'Private R2 payment screenshot not found.' }, 404);
      }
      const result = await readOptionalR2Media(
        c.env,
        `payment-proofs/${seg}`,
        'private, no-store',
        300
      );
      if (result.kind === 'disabled') return c.json(storageDisabledJsonResponse(), 503);
      if (result.kind === 'response') return result.response;
      if (result.kind === 'redirect') {
        return new Response(null, {
          status: 302,
          headers: { Location: result.url, 'Cache-Control': 'private, no-store' },
        });
      }
      return c.json({ error: 'Payment proof image not found.' }, 404);
    }

    const isLegacyR2 = filename.startsWith('r2-');
    const decodedSegment = isLegacyR2
      ? safeDecodeSegment(filename.slice(3))
      : safeDecodeSegment(filename);
    if (decodedSegment === null) {
      return c.json({ error: 'Invalid payment proof filename encoding.' }, 400);
    }
    const safeSeg = sanitizeStorageKeySegment(decodedSegment);
    if (!safeSeg) {
      return c.json({ error: 'Invalid payment proof filename.' }, 400);
    }

    if (!membership.isAdmin) {
      const ownSubs = await fsQueryDocsByField<MembershipSubscription>(
        c.env,
        'membershipSubscriptions',
        'userId',
        caller.uid,
        caller.idToken,
        100
      );
      const candidateRaw = `/api/private/payment-proofs/${filename}`;
      const candidateCanonical = isLegacyR2
        ? `/api/private/payment-proofs/r2-${encodeURIComponent(safeSeg)}`
        : `/api/private/payment-proofs/${encodeURIComponent(safeSeg)}`;
      const expectedR2Path = `payment-proofs/${safeSeg}`;
      const ownsCurrentProof = ownSubs.some((s) => {
        if (s.userId !== caller.uid) return false;
        const currentUrl = String(s.screenshotUrl || '').trim();
        const currentPath = String(s.screenshotStorageFilePath || '').trim();
        return (
          currentUrl === candidateRaw ||
          currentUrl === candidateCanonical ||
          (isLegacyR2 && s.screenshotStorageMode === 'cloudflare-r2' && currentPath === expectedR2Path)
        );
      });
      if (!ownsCurrentProof) {
        return c.json(
          { error: 'Only administrators can inspect student payment screenshots.' },
          403
        );
      }
    }

    if (isLegacyR2) {
      const result = await readOptionalR2Media(
        c.env,
        `payment-proofs/${safeSeg}`,
        'private, no-store',
        300
      );
      if (result.kind === 'disabled') return c.json(storageDisabledJsonResponse(), 503);
      if (result.kind === 'response') return result.response;
      if (result.kind === 'redirect') {
        return new Response(null, {
          status: 302,
          headers: { Location: result.url, 'Cache-Control': 'private, no-store' },
        });
      }
      return c.json({ error: 'Payment proof image not found.' }, 404);
    }

    const result = await readOptionalR2Media(
      c.env,
      `payment-proofs/${safeSeg}`,
      'private, no-store'
    );
    if (result.kind === 'disabled') return c.json(storageDisabledJsonResponse(), 503);
    if (result.kind === 'response') return result.response;
    return c.json({ error: 'Payment proof image not found.' }, 404);
  } catch (err) {
    return errorResponse(c, err, 'Access denied.');
  }
});

// 32. GET /api/private/writing-attachments/:filename
app.get('/api/private/writing-attachments/:filename', requireAuth, async (c) => {
  try {
    const caller = c.get('verifiedCaller');
    const membership = await resolveCallerMembership(c.env, caller);
    if (!membership.hasLessonAccess) {
      return c.json({ error: 'Membership or instructor authorization required.' }, 403);
    }
    const filename = c.req.param('filename') || '';
    const ownerPrefix = `${caller.uid.slice(0, 12)}-`;

    if (filename.startsWith('ik-')) {
      const decodedPath = safeDecodeSegment(filename.slice(3));
      if (
        !decodedPath ||
        decodedPath.includes('..') ||
        decodedPath.includes('\\') ||
        /^https?:\/\//i.test(decodedPath)
      ) {
        return c.json({ error: 'Invalid ImageKit attachment path.' }, 400);
      }
      const normalizedPath = `/${decodedPath.replace(/^\/+/, '')}`;
      if (!normalizedPath.startsWith('/eclub4u/writing-attachments/')) {
        return c.json({ error: 'Invalid writing attachment location.' }, 400);
      }
      const baseName = safeBasename(normalizedPath);
      if (!baseName || !sanitizeStorageKeySegment(baseName)) {
        return c.json({ error: 'Invalid attachment filename.' }, 400);
      }
      if (!membership.isTeacher && !membership.isAdmin && !baseName.startsWith(ownerPrefix)) {
        return c.json({ error: 'You may only access your own writing attachments.' }, 403);
      }
      if (!isImageKitConfigured(c.env)) {
        return c.json(
          { error: 'ImageKit storage is not configured on this server.', code: 'STORAGE_DISABLED' },
          503
        );
      }
      const delivery = String(c.req.query('delivery') || '').trim().toLowerCase();
      if (delivery === 'stream') {
        const downloaded = await downloadPrivateImageKitFile(c.env, normalizedPath, {
          allowedPrefix: '/eclub4u/writing-attachments/',
          maxBytes: MAX_WRITING_ATTACHMENT_BYTES,
          timeoutMs: 25_000,
        });
        const downloadExt = getLowerExt(baseName);
        const safeDownloadName = baseName.replace(/[^a-zA-Z0-9._-]/g, '_') || 'attachment';
        const fallbackMime = ALLOWED_WRITING_ATTACHMENT_EXTENSIONS.has(downloadExt)
          ? downloaded.contentType || 'application/octet-stream'
          : 'application/octet-stream';
        const bodyBytes = downloaded.bytes.slice();
        return new Response(bodyBytes, {
          status: 200,
          headers: {
            'Content-Type': fallbackMime,
            'Content-Disposition': `attachment; filename="${safeDownloadName}"`,
            'X-Content-Type-Options': 'nosniff',
            'Cache-Control': 'private, no-store',
          },
        });
      }
      const signedUrl = await getSignedImageKitUrl(c.env, normalizedPath, 300);
      return new Response(null, {
        status: 302,
        headers: { Location: signedUrl, 'Cache-Control': 'private, no-store' },
      });
    }

    if (
      !membership.isTeacher &&
      !membership.isAdmin &&
      !filename.startsWith(ownerPrefix) &&
      !filename.startsWith(`r2-${ownerPrefix}`)
    ) {
      return c.json({ error: 'You may only access your own writing attachments.' }, 403);
    }

    if (filename.startsWith('r2-')) {
      const decoded = safeDecodeSegment(filename.slice(3));
      const r2Name = decoded ? sanitizeStorageKeySegment(decoded) : null;
      if (!r2Name) return c.json({ error: 'Invalid filename.' }, 400);
      const result = await readOptionalR2Media(
        c.env,
        `writing-attachments/${r2Name}`,
        'private, no-store',
        300
      );
      if (result.kind === 'disabled') return c.json(storageDisabledJsonResponse(), 503);
      if (result.kind === 'response') return result.response;
      if (result.kind === 'redirect') {
        return new Response(null, {
          status: 302,
          headers: { Location: result.url, 'Cache-Control': 'private, no-store' },
        });
      }
      return c.json({ error: 'Attachment not found.' }, 404);
    }

    const safeName = sanitizeStorageKeySegment(filename);
    if (!safeName) return c.json({ error: 'Invalid filename.' }, 400);
    const result = await readOptionalR2Media(
      c.env,
      `writing-attachments/${safeName}`,
      'private, no-store'
    );
    if (result.kind === 'disabled') return c.json(storageDisabledJsonResponse(), 503);
    if (result.kind === 'response') return result.response;
    return c.json({ error: 'Attachment not found.' }, 404);
  } catch (err) {
    return errorResponse(c, err, 'Access denied.');
  }
});

// Admin-only Payment AI Retry Queue endpoints
app.get('/api/admin/payments/ai-retries', requireAuth, async (c) => {
  try {
    const caller = c.get('verifiedCaller');
    const membership = await resolveCallerMembership(c.env, caller);
    if (!membership.isAdmin) {
      return c.json({ error: 'Only authorized administrators can view AI retry jobs.' }, 403);
    }
    const token = hasServiceAccountSecret(c.env)
      ? (await mintServiceAccountFirestoreToken(c.env).catch(() => null)) || caller.idToken
      : caller.idToken;
    const result = await listPaymentAiRetryJobs(c.env, token);
    return c.json({ ok: true, ...result });
  } catch (err) {
    return errorResponse(c, err, 'Unable to load payment AI retry jobs.');
  }
});

app.post('/api/admin/payments/ai-retries/:jobId/retry', requireAuth, async (c) => {
  try {
    const caller = c.get('verifiedCaller');
    const membership = await resolveCallerMembership(c.env, caller);
    if (!membership.isAdmin) {
      return c.json({ error: 'Only authorized administrators can retry payment AI jobs.' }, 403);
    }
    const jobId = c.req.param('jobId') || '';
    if (!isValidFirestoreId(jobId) || !jobId.startsWith('pair_')) {
      return c.json({ error: 'Invalid retry job ID.' }, 400);
    }
    const outcome = await processPaymentAiRetryJob(c.env, jobId, { forceManual: true });
    return c.json({ ok: true, ...outcome });
  } catch (err) {
    return errorResponse(c, err, 'Unable to retry payment AI job.');
  }
});

registerOtpRoutes(app);
registerDeviceSessionRoutes(app);
registerPushRoutes(app);
registerWritingTelegramRoutes(app);
registerWritingCoachRoutes(app);
registerWritingAiRoutes(app);
registerAdvertisementRoutes(app);
registerGoogleSheetsRoutes(app, requireAuth);
registerProfileRoutes(app, requireAuth);

app.onError((err, c) => errorResponse(c, err, 'Request failed.'));
app.notFound((c) => c.json({ error: 'API route not found.' }, 404));

export default {
  fetch: app.fetch,
  scheduled: async (
    _controller: ScheduledController,
    env: WorkerEnv,
    ctx: ExecutionContext
  ) => {
    ctx.waitUntil(
      Promise.allSettled([
        handleScheduledPush(env),
        handleScheduledPaymentAiRetries(env),
        handleScheduledAdvertisementExpirations(env),
        processDueSheetsOutbox(env, { limit: 10 }),
        processDueWritingAiJobs(env, { maxJobs: 4, concurrency: 2 }),
        processDueWritingCoachJobs(env, { limit: 10 }),
      ])
    );
  },
};
