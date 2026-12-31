import 'dotenv/config';
import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import multer from 'multer';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import {
  ADMIN_EMAIL,
  evaluateGoogleAdminAuth,
  HttpError,
  verifyBearerRequest,
  type VerifiedFirebaseCaller,
} from './server/auth.ts';
import { registerExpressAdvertisementRoutes } from './server/advertisementRoutes.ts';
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
  type CommitWriteInput,
} from './server/firestoreRest.ts';
import {
  isProfileExpired,
  planExpiryTimestampMigration,
  resolveEffectiveExpiryMs,
} from './src/utils/membershipExpiry.ts';
import {
  findNormalizedDuplicateSubscriptions,
  normalizeTransactionIdCanonical,
} from './src/utils/membershipRecalc.ts';
import {
  resolveAuthoritativeCustomerName,
  validateCustomerDisplayName,
} from './src/utils/profileName.ts';
import { resolveBusinessPaymentDate } from './src/utils/yangonTime.ts';
import {
  DEFAULT_GOOGLE_SHEETS_SPREADSHEET_ID,
  GOOGLE_SHEETS_API_SCOPE,
} from './src/utils/googleSheetsMapping.ts';
import {
  deletePrivateR2Object,
  getR2SignedDownloadUrl,
  getR2Status,
  isR2Configured,
  putPrivateR2Object,
  sanitizeR2Error,
} from './server/r2.ts';
import {
  deleteImageKitFile,
  downloadPrivateImageKitFile,
  getImageKitStatus,
  getImageKitUploadAuthParams,
  getSignedImageKitUrl,
  hasPartialImageKitConfig,
  isImageKitConfigured,
  sanitizeImageKitError,
  uploadBufferToImageKit,
} from './server/imagekit.ts';
import {
  hasServiceAccountSecret,
  inspectServiceAccountConfig,
  mintServiceAccountFirestoreToken,
} from './server/firebaseServiceAccount.ts';
import {
  getGeminiOcrConfigStatus,
  isGeminiOcrAutoApprovalEnabled,
  verifyPaymentScreenshotWithGemini,
} from './server/paymentOcr.ts';
import { diagnoseDecisionRuleFailures } from './server/decisionRuleDiagnostics.ts';
import {
  MAX_WRITING_ATTACHMENT_BYTES,
  validateWritingAttachmentBytes,
} from './worker/paymentValidation.ts';
import {
  GMAIL_CALLBACK_PATH,
  GMAIL_START_PATH,
  GMAIL_STATE_COOKIE_NAME,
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
  normalizeRequestHost,
  parseCookieHeader,
  recordGmailOAuthError,
  renderGmailOAuthCallbackHtml,
} from './server/gmail.ts';
import {
  ALLOWED_PAYMENT_IMAGE_EXTENSIONS,
  ALLOWED_PAYMENT_IMAGE_MIMES,
  MAX_PAYMENT_SCREENSHOT_BYTES,
  getEmailSetupDiagnostics,
  isValidEmailAddress,
  readServerAdminEmailConfig,
  resolveAppBaseUrl,
  sendTestNotificationEmail,
  validatePaymentScreenshotBuffer,
  writeServerAdminEmailConfig,
} from './server/email.ts';
import {
  getTelegramStatus,
  sendPaymentScreenshotToTelegram,
} from './server/telegram.ts';
import {
  buildWritingTelegramMessages,
  extractPrivateImageKitWritingPath,
  getPublicWritingTelegramStatus,
  resolveWritingTelegramConfig,
  sanitizeWritingTelegramError,
  sendWritingAttachmentBufferToTelegram,
  sendWritingAttachmentFallbackNoticeToTelegram,
  sendWritingTextMessagesToTelegram,
  type WritingSubmissionForTelegram,
  type WritingTelegramLogRecord,
} from './server/writingTelegram.ts';
import { getCfoStatus, sendPaymentToCfo } from './server/cfo.ts';
import {
  buildMembershipArchiveWrites,
  buildMembershipDecisionWrites,
  buildMembershipRestoreWrites,
  buildMembershipRevokeWrites,
  computePlanEntitlement,
} from './server/membershipDecision.ts';
import {
  cleanDecisionField,
  getEffectiveCfoAutoApprovalState,
  isTransactionAlreadyProcessed,
  markTransactionProcessed,
  normalizeTransactionId,
  processCfoAutoDecision,
  setSyncedCfoAutoApprovalEnabled,
  verifyCfoDecisionSignature,
  type CfoAutoDecisionPayload,
} from './server/cfoAutoApproval.ts';
import {
  PROTECTED_DEFAULT_LESSONS,
  PROTECTED_LESSON_PREVIEWS,
} from './server/protectedLessons.ts';
import {
  ALL_SKILL_MODULES,
  DEFAULT_MEMBERSHIP_PLANS,
  DEFAULT_SITE_SETTINGS,
} from './src/data/defaultSeed.ts';
import {
  MAX_PAYMENT_QR_BYTES,
  PAYMENT_METHOD_IDS,
  isValidPaymentMethodId,
  parseSubmittedPaymentMethodId,
  resolvePaymentMethodsMap,
  stripPrivatePaymentConfigFields,
  validateAdminPaymentMethodPatch,
} from './src/utils/paymentMethods.ts';
import type {
  Lesson,
  MembershipPlan,
  MembershipSubscription,
  MembershipTier,
  SiteSettings,
  SkillModule,
  UserProfile,
} from './src/types.ts';

const IS_VERCEL = process.env.VERCEL === '1' || Boolean(process.env.VERCEL);
const PORT = Number(process.env.PORT) || 3000;
const ROOT_DIR = process.cwd();
const UPLOAD_DIR = IS_VERCEL
  ? path.resolve('/tmp', 'eclub4u-uploads')
  : path.resolve(ROOT_DIR, 'uploads');
const PUBLIC_UPLOAD_DIR = path.resolve(UPLOAD_DIR, 'public');
const AVATARS_UPLOAD_DIR = path.resolve(UPLOAD_DIR, 'avatars');
const PRIVATE_UPLOAD_DIR = path.resolve(UPLOAD_DIR, 'private');
const PRIVATE_LESSONS_DIR = path.resolve(PRIVATE_UPLOAD_DIR, 'lessons');
const PRIVATE_PROOFS_DIR = path.resolve(PRIVATE_UPLOAD_DIR, 'payment-proofs');
const PRIVATE_WRITING_DIR = path.resolve(PRIVATE_UPLOAD_DIR, 'writing-attachments');

for (const dir of [
  UPLOAD_DIR,
  PUBLIC_UPLOAD_DIR,
  AVATARS_UPLOAD_DIR,
  PRIVATE_UPLOAD_DIR,
  PRIVATE_LESSONS_DIR,
  PRIVATE_PROOFS_DIR,
  PRIVATE_WRITING_DIR,
]) {
  try {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  } catch {
    // Non-fatal in read-only environments
  }
}

const MEDIA_SIGNING_SECRET =
  (process.env.MEDIA_SIGNING_SECRET || '').trim() || crypto.randomBytes(32).toString('hex');

const ALLOWED_EXTENSIONS = new Set([
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
  '.gif',
  '.mp3',
  '.wav',
  '.ogg',
  '.m4a',
  '.mp4',
  '.webm',
  '.pdf',
  '.txt',
  '.doc',
  '.docx',
]);

const ALLOWED_IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif']);
const ALLOWED_LESSON_AUDIO_EXTENSIONS = new Set(['.mp3', '.wav', '.ogg', '.m4a']);

const ALLOWED_MIME_PREFIXES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'audio/',
  'video/mp4',
  'video/webm',
  'application/pdf',
  'text/plain',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
];

function isAllowedMime(mime: string): boolean {
  return ALLOWED_MIME_PREFIXES.some((prefix) =>
    prefix.endsWith('/') ? mime.startsWith(prefix) : mime === prefix
  );
}

function resolveSafePath(baseDir: string, relativeOrName: string): string | null {
  const safeName = path.basename(relativeOrName);
  if (!safeName || safeName === '.' || safeName === '..') return null;
  const resolved = path.resolve(baseDir, safeName);
  if (!resolved.startsWith(baseDir + path.sep)) {
    return null;
  }
  return resolved;
}

function resolvePrivateRelPath(relPath: string): string | null {
  const normalized = relPath.replace(/^\/+/, '');
  const resolved = path.resolve(PRIVATE_UPLOAD_DIR, normalized);
  if (!resolved.startsWith(PRIVATE_UPLOAD_DIR + path.sep)) {
    return null;
  }
  return resolved;
}

const memoryUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 25 * 1024 * 1024,
  },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (!ALLOWED_EXTENSIONS.has(ext) || !isAllowedMime(file.mimetype)) {
      cb(new Error('Unsupported file type. Allowed: images, audio, video, PDF, and documents.'));
      return;
    }
    cb(null, true);
  },
});

const paymentScreenshotUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_PAYMENT_SCREENSHOT_BYTES,
    files: 1,
  },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const mime = (file.mimetype || '').toLowerCase();
    if (!ALLOWED_PAYMENT_IMAGE_EXTENSIONS.has(ext) && !ALLOWED_PAYMENT_IMAGE_MIMES.has(mime)) {
      cb(new Error('Payment screenshots must be JPG, JPEG, PNG, or WebP images.'));
      return;
    }
    cb(null, true);
  },
});

function parseOptionalPaymentMultipart(req: Request, res: Response, next: NextFunction) {
  if (req.is('multipart/form-data')) {
    paymentScreenshotUpload.single('screenshot')(req, res, (err: unknown) => {
      if (err) {
        if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
          res.status(400).json({ error: 'Payment screenshot must be 5 MB or smaller.' });
          return;
        }
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Invalid payment screenshot file.',
        });
        return;
      }
      next();
    });
    return;
  }
  next();
}

function inferCategory(mime: string): 'image' | 'audio' | 'video' | 'document' {
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('audio/')) return 'audio';
  if (mime.startsWith('video/')) return 'video';
  return 'document';
}

const uploadWindowMs = 15 * 60 * 1000;
const maxUploadsPerWindow = 60;
const uploadRateMap = new Map<string, { count: number; resetAt: number }>();

function checkUploadRateLimit(ip: string): boolean {
  const now = Date.now();
  const entry = uploadRateMap.get(ip);
  if (!entry || entry.resetAt <= now) {
    uploadRateMap.set(ip, { count: 1, resetAt: now + uploadWindowMs });
    return true;
  }
  if (entry.count >= maxUploadsPerWindow) {
    return false;
  }
  entry.count += 1;
  return true;
}

const PAYMENT_RATE_WINDOW_MS = 15 * 60 * 1000;
const MAX_PAYMENT_SUBMITS_PER_WINDOW = 5;
const MAX_PAYMENT_SUBMITS_PER_IP_WINDOW = 30;
const PAYMENT_COOLDOWN_MS = 10 * 1000;
const paymentRateMap = new Map<string, { count: number; resetAt: number; lastAt: number }>();
const paymentIpRateMap = new Map<string, { count: number; resetAt: number }>();
const retryEmailRateMap = new Map<string, { count: number; resetAt: number }>();
const inFlightSubmitUids = new Set<string>();
const inFlightTelegramIds = new Set<string>();
const inFlightAdminScreenshotIds = new Set<string>();
const paymentIdempotencyCache = new Map<
  string,
  { payload: Record<string, unknown>; expiresAt: number }
>();

function safeDecodeSegment(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

function sanitizeStrictSegment(raw: string): string | null {
  const base = path.basename(String(raw || '').replace(/\\/g, '/'));
  if (!base || base === '.' || base === '..' || base.includes('..') || /[\0\r\n/\\]/.test(base)) {
    return null;
  }
  if (!/^[a-zA-Z0-9._-]+$/.test(base)) {
    return null;
  }
  return base;
}

function extractR2PaymentProofKey(sub: Partial<MembershipSubscription>): string {
  const storedPath = String(sub.screenshotStorageFilePath || '').trim();
  if (
    sub.screenshotStorageMode === 'cloudflare-r2' &&
    storedPath.startsWith('payment-proofs/') &&
    !storedPath.includes('..')
  ) {
    const seg = sanitizeStrictSegment(storedPath.slice('payment-proofs/'.length));
    if (seg) return `payment-proofs/${seg}`;
  }
  const url = String(sub.screenshotUrl || '').trim();
  const marker = '/api/private/payment-proofs/r2-';
  const idx = url.indexOf(marker);
  if (idx >= 0) {
    const encoded = url.slice(idx + marker.length).split('?')[0];
    const decoded = safeDecodeSegment(encoded);
    const seg = decoded ? sanitizeStrictSegment(decoded) : null;
    if (seg) return `payment-proofs/${seg}`;
  }
  return '';
}

function checkPaymentSubmitRateLimit(key: string): { allowed: true } | { allowed: false; message: string } {
  const now = Date.now();
  const entry = paymentRateMap.get(key);
  if (!entry || entry.resetAt <= now) {
    paymentRateMap.set(key, { count: 1, resetAt: now + PAYMENT_RATE_WINDOW_MS, lastAt: now });
    return { allowed: true };
  }
  if (now - entry.lastAt < PAYMENT_COOLDOWN_MS) {
    return { allowed: false, message: 'Please wait a few seconds before submitting again.' };
  }
  if (entry.count >= MAX_PAYMENT_SUBMITS_PER_WINDOW) {
    return {
      allowed: false,
      message: 'Too many payment submissions in a short period. Please wait 15 minutes or check your pending status.',
    };
  }
  entry.count += 1;
  entry.lastAt = now;
  return { allowed: true };
}

function checkPaymentIpRateLimit(ip: string): { allowed: true } | { allowed: false; message: string } {
  const now = Date.now();
  const entry = paymentIpRateMap.get(ip);
  if (!entry || entry.resetAt <= now) {
    paymentIpRateMap.set(ip, { count: 1, resetAt: now + PAYMENT_RATE_WINDOW_MS });
    return { allowed: true };
  }
  if (entry.count >= MAX_PAYMENT_SUBMITS_PER_IP_WINDOW) {
    return {
      allowed: false,
      message: 'Too many payment submissions from this network in a short period. Please wait 15 minutes.',
    };
  }
  entry.count += 1;
  return { allowed: true };
}

function checkEmailRetryRateLimit(subId: string): boolean {
  const now = Date.now();
  const entry = retryEmailRateMap.get(subId);
  if (!entry || entry.resetAt <= now) {
    retryEmailRateMap.set(subId, { count: 1, resetAt: now + PAYMENT_RATE_WINDOW_MS });
    return true;
  }
  if (entry.count >= 4) {
    return false;
  }
  entry.count += 1;
  return true;
}

interface SignedMediaPayload {
  provider: 'local' | 'r2' | 'imagekit';
  key: string;
  uid: string;
  exp: number;
}

function createSignedMediaToken(
  provider: 'local' | 'r2' | 'imagekit',
  key: string,
  uid: string,
  ttlMs = 15 * 60 * 1000
): string {
  const payload: SignedMediaPayload = {
    provider,
    key,
    uid,
    exp: Date.now() + ttlMs,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', MEDIA_SIGNING_SECRET)
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

function verifySignedMediaToken(token: string): SignedMediaPayload | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, providedSig] = parts;
  if (!encoded || !providedSig) return null;

  const expectedSig = crypto
    .createHmac('sha256', MEDIA_SIGNING_SECRET)
    .update(encoded)
    .digest('base64url');

  const a = Buffer.from(providedSig, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as SignedMediaPayload;
    if (
      !parsed ||
      (parsed.provider !== 'local' && parsed.provider !== 'r2' && parsed.provider !== 'imagekit') ||
      typeof parsed.key !== 'string' ||
      typeof parsed.exp !== 'number' ||
      parsed.exp <= Date.now()
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function signLessonAssetUrl(rawUrl: string | undefined, uid: string): string {
  if (!rawUrl) return '';
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.startsWith('#')) return trimmed;

  if (trimmed.startsWith('ik://')) {
    const filePath = trimmed.slice('ik://'.length);
    const token = createSignedMediaToken('imagekit', filePath, uid);
    return `/api/media/access?token=${encodeURIComponent(token)}`;
  }

  if (trimmed.startsWith('r2://')) {
    const key = trimmed.slice('r2://'.length);
    const token = createSignedMediaToken('r2', key, uid);
    return `/api/media/access?token=${encodeURIComponent(token)}`;
  }

  if (trimmed.startsWith('/api/private/lessons/')) {
    const filename = path.basename(trimmed);
    const token = createSignedMediaToken('local', `lessons/${filename}`, uid);
    return `/api/media/access?token=${encodeURIComponent(token)}`;
  }

  return trimmed;
}

function signLessonForApprovedCaller(lesson: Lesson, uid: string): Lesson {
  return {
    ...lesson,
    audioUrl: lesson.audioUrl ? signLessonAssetUrl(lesson.audioUrl, uid) : lesson.audioUrl,
    videoUrl: lesson.videoUrl ? signLessonAssetUrl(lesson.videoUrl, uid) : lesson.videoUrl,
    downloadableDocs: (lesson.downloadableDocs || []).map((doc) => ({
      ...doc,
      url: signLessonAssetUrl(doc.url, uid),
    })),
  };
}

function mergeLessonsById(defaults: Lesson[], remote: Lesson[]): Lesson[] {
  const map = new Map<string, Lesson>();
  for (const item of defaults) map.set(item.id, item);
  for (const item of remote) map.set(item.id, item);
  return Array.from(map.values()).sort((a, b) => a.order - b.order);
}

function isValidFirestoreId(raw: string): boolean {
  return /^[a-zA-Z0-9_-]{1,128}$/.test(raw);
}

function buildWorksheetText(lesson: Lesson): string {
  const lines: string[] = [
    `ENGLISH PARADISE — LESSON WORKSHEET & STUDY GUIDE`,
    `============================================================`,
    `Title: ${lesson.title}`,
    `Module: ${lesson.module.toUpperCase()} | Level: ${lesson.levelName}`,
    `Estimated Duration: ${lesson.durationMinutes} minutes`,
    ``,
    `SUMMARY`,
    lesson.summary,
    ``,
  ];

  if (lesson.contentBlocks.passage) {
    lines.push(`READING PASSAGE`, lesson.contentBlocks.passage, ``);
  }
  if (lesson.contentBlocks.transcript) {
    lines.push(`AUDIO TRANSCRIPT`, lesson.contentBlocks.transcript, ``);
  }
  if (lesson.contentBlocks.grammarRuleTitle || lesson.contentBlocks.grammarExplanation) {
    lines.push(
      `GRAMMAR FOCUS: ${lesson.contentBlocks.grammarRuleTitle || 'Core Rule'}`,
      lesson.contentBlocks.grammarExplanation || '',
      ``
    );
  }
  if (lesson.contentBlocks.speakingPrompt) {
    lines.push(`SPEAKING TASK`, lesson.contentBlocks.speakingPrompt, ``);
  }
  if (lesson.contentBlocks.writingPrompt) {
    lines.push(`WRITING PROMPT`, lesson.contentBlocks.writingPrompt, ``);
  }
  if (lesson.contentBlocks.vocabulary && lesson.contentBlocks.vocabulary.length > 0) {
    lines.push(`KEY VOCABULARY`);
    for (const v of lesson.contentBlocks.vocabulary) {
      lines.push(`- ${v.term} (${v.partOfSpeech}): ${v.definition}`);
      if (v.example) lines.push(`  Example: "${v.example}"`);
    }
    lines.push(``);
  }
  if (lesson.contentBlocks.tips && lesson.contentBlocks.tips.length > 0) {
    lines.push(`STUDY TIPS`);
    for (const tip of lesson.contentBlocks.tips) {
      lines.push(`* ${tip}`);
    }
    lines.push(``);
  }

  return lines.join('\n');
}

interface AuthedRequest extends Request {
  verifiedCaller?: VerifiedFirebaseCaller;
}

async function requireAuthMiddleware(req: Request, res: Response, next: NextFunction) {
  try {
    const caller = await verifyBearerRequest(req);
    (req as AuthedRequest).verifiedCaller = caller;
    next();
  } catch (err) {
    if (err instanceof HttpError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    res.status(401).json({ error: 'Authentication required.' });
  }
}

let cachedAppPromise: Promise<express.Express> | null = null;
export async function createServerApp(): Promise<express.Express> {
  if (cachedAppPromise) return cachedAppPromise;
  cachedAppPromise = (async () => {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '2mb' }));

  // Explicitly block unauthenticated static access to private directories
  app.use('/uploads/private', (_req: Request, res: Response) => {
    res.status(403).json({ error: 'Private files require verified authorization.' });
  });

  // Serve only explicit public/avatar upload folders without directory listing or MIME sniffing
  const safeStaticOpts = {
    dotfiles: 'deny' as const,
    index: false,
    setHeaders: (res: Response) => {
      res.setHeader('X-Content-Type-Options', 'nosniff');
    },
  };
  app.use('/uploads/public', express.static(PUBLIC_UPLOAD_DIR, safeStaticOpts));
  app.use('/uploads/avatars', express.static(AVATARS_UPLOAD_DIR, safeStaticOpts));

  app.get('/api/health', (_req: Request, res: Response) => {
    const r2Status = getR2Status();
    const imagekitStatus = getImageKitStatus();
    const gmailDiagnostics = getGmailConfigDiagnostics();
    res.json({
      ok: true,
      service: 'eclub4u',
      r2Configured: isR2Configured(),
      r2Status,
      imagekitConfigured: imagekitStatus.configured,
      imagekitStatus,
      telegram: getTelegramStatus(),
      cfo: getCfoStatus(),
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
      firebaseServiceAccount: inspectServiceAccountConfig(),
      geminiOcr: getGeminiOcrConfigStatus(),
    });
  });

  // Public metadata-only catalog (never contains transcripts, passages, exercises, or private media)
  app.get('/api/lessons-catalog', (_req: Request, res: Response) => {
    res.json({
      lessons: PROTECTED_LESSON_PREVIEWS.filter((l) => l.isPublished),
    });
  });

  // Public & Admin Multi-Provider Payment Method Management APIs (parity with Worker)
  const fetchPreviewSiteSettingsPublic = async (
    bearerToken?: string
  ): Promise<SiteSettings | null> => {
    if (bearerToken) {
      return fsGetDoc<SiteSettings>('siteSettings', 'global', bearerToken).catch(() => null);
    }
    try {
      const cfgRaw = fs.readFileSync(path.join(ROOT_DIR, 'firebase-applet-config.json'), 'utf8');
      const cfg = JSON.parse(cfgRaw) as { projectId?: string; firestoreDatabaseId?: string };
      const projectId = (process.env.FIREBASE_PROJECT_ID || cfg.projectId || '').trim();
      const dbId = (process.env.FIRESTORE_DATABASE_ID || cfg.firestoreDatabaseId || '(default)').trim();
      if (!projectId) return null;
      const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/${encodeURIComponent(dbId)}/documents/siteSettings/global`;
      const resp = await fetch(url, { signal: AbortSignal.timeout(10_000) });
      if (!resp.ok) return null;
      const raw = (await resp.json().catch(() => null)) as {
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
  };

  app.get('/api/payments/methods', async (_req: Request, res: Response) => {
    try {
      let bearerToken: string | undefined;
      try {
        const saToken = await mintServiceAccountFirestoreToken();
        if (saToken) bearerToken = saToken;
      } catch {
        bearerToken = undefined;
      }
      const settings = await fetchPreviewSiteSettingsPublic(bearerToken);
      res.setHeader('Cache-Control', 'no-store');
      res.json(stripPrivatePaymentConfigFields(settings?.paymentConfig));
    } catch (err) {
      const msg = err instanceof HttpError ? err.message : 'Unable to load payment methods.';
      res.status(err instanceof HttpError ? err.status : 500).json({ error: msg });
    }
  });

  app.get('/api/admin/payment-methods', requireAuthMiddleware, async (req: Request, res: Response) => {
    try {
      const caller = (req as AuthedRequest).verifiedCaller!;
      const membership = await resolveCallerMembership(caller);
      if (!membership.isAdmin) {
        res.status(403).json({ error: 'Administrator privileges required.' });
        return;
      }
      const settings = await fsGetDoc<SiteSettings>(
        'siteSettings',
        'global',
        caller.idToken
      ).catch(() => null);
      res.json({
        methods: resolvePaymentMethodsMap(settings?.paymentConfig),
        imagekitConfigured: isImageKitConfigured(),
        imagekitPartialConfig: hasPartialImageKitConfig(),
      });
    } catch (err) {
      const msg = err instanceof HttpError ? err.message : 'Unable to load payment method settings.';
      res.status(err instanceof HttpError ? err.status : 500).json({ error: msg });
    }
  });

  app.put(
    '/api/admin/payment-methods/:methodId',
    requireAuthMiddleware,
    async (req: Request, res: Response) => {
      try {
        const caller = (req as AuthedRequest).verifiedCaller!;
        const membership = await resolveCallerMembership(caller);
        if (!membership.isAdmin) {
          res.status(403).json({ error: 'Administrator privileges required.' });
          return;
        }
        const rawMethodId = String(req.params.methodId || '').trim().toLowerCase();
        if (!isValidPaymentMethodId(rawMethodId)) {
          res.status(400).json({
            error: 'Invalid payment method. Supported values: kbzpay, wavepay, ayapay.',
          });
          return;
        }
        const validated = validateAdminPaymentMethodPatch(req.body);
        if (!validated.ok) {
          res.status(400).json({ error: validated.error });
          return;
        }

        let writeToken = caller.idToken;
        try {
          const saToken = await mintServiceAccountFirestoreToken();
          if (saToken) writeToken = saToken;
        } catch {
          writeToken = caller.idToken;
        }

        const existingMeta = await fsGetRawDocWithMeta(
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

        if (
          previousMethod.qrImageFileId &&
          previousMethod.qrImageFileId !== validated.value.qrImageFileId &&
          isImageKitConfigured()
        ) {
          await deleteImageKitFile(previousMethod.qrImageFileId).catch((cleanupErr) => {
            console.warn('[admin/payment-methods] Failed to clean up replaced QR file', {
              methodId: rawMethodId,
              reason: sanitizeImageKitError(cleanupErr),
            });
          });
        }

        res.json({
          ok: true,
          methodId: rawMethodId,
          method: validated.value,
          methods: nextMethods,
        });
      } catch (err) {
        const msg =
          err instanceof HttpError ? err.message : 'Unable to update payment method configuration.';
        res.status(err instanceof HttpError ? err.status : 500).json({ error: msg });
      }
    }
  );

  app.post(
    '/api/admin/payment-methods/:methodId/qr',
    requireAuthMiddleware,
    (req: Request, res: Response, next: NextFunction) => {
      paymentScreenshotUpload.single('file')(req, res, (err: unknown) => {
        if (err) {
          if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
            res.status(400).json({ error: 'QR image must be 5 MB or smaller.' });
            return;
          }
          res.status(400).json({
            error:
              err instanceof Error
                ? err.message.replace(/payment screenshot/gi, 'QR image')
                : 'Invalid QR image upload.',
          });
          return;
        }
        next();
      });
    },
    async (req: Request, res: Response) => {
      try {
        const caller = (req as AuthedRequest).verifiedCaller!;
        const membership = await resolveCallerMembership(caller);
        if (!membership.isAdmin) {
          res.status(403).json({ error: 'Administrator privileges required.' });
          return;
        }
        const rawMethodId = String(req.params.methodId || '').trim().toLowerCase();
        if (!isValidPaymentMethodId(rawMethodId)) {
          res.status(400).json({
            error: 'Invalid payment method. Supported values: kbzpay, wavepay, ayapay.',
          });
          return;
        }
        if (!req.file || req.file.size === 0) {
          res.status(400).json({ error: 'Please select a non-empty QR image file.' });
          return;
        }
        if (req.file.size > MAX_PAYMENT_QR_BYTES) {
          res.status(400).json({ error: 'QR image must be 5 MB or smaller.' });
          return;
        }
        const check = validatePaymentScreenshotBuffer(
          req.file.buffer,
          req.file.originalname,
          req.file.mimetype
        );
        if (!check.valid) {
          res.status(400).json({
            error: check.error.replace(/payment screenshot/gi, 'QR image'),
          });
          return;
        }
        if (hasPartialImageKitConfig()) {
          res.status(500).json({
            error:
              'ImageKit configuration is incomplete. Set IMAGEKIT_URL_ENDPOINT, IMAGEKIT_PUBLIC_KEY, and IMAGEKIT_PRIVATE_KEY.',
          });
          return;
        }
        if (!isImageKitConfigured()) {
          res.status(503).json({
            error:
              'ImageKit is not configured on this server. Configure IMAGEKIT_URL_ENDPOINT, IMAGEKIT_PUBLIC_KEY, and IMAGEKIT_PRIVATE_KEY to upload QR codes.',
          });
          return;
        }

        const uniqueName = `qr-${rawMethodId}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}${check.ext}`;
        const ikResult = await uploadBufferToImageKit({
          buffer: req.file.buffer,
          fileName: uniqueName,
          mimeType: check.normalizedMime,
          folder: '/eclub4u/payment-qr',
          isPrivateFile: false,
          tags: ['payment-qr', rawMethodId],
        });
        res.json({
          ok: true,
          methodId: rawMethodId,
          url: ikResult.url,
          fileId: ikResult.fileId,
          filePath: ikResult.filePath,
          filename: path.basename(req.file.originalname || uniqueName).slice(0, 160),
          mimeType: check.normalizedMime,
          sizeBytes: req.file.size,
          storageProvider: 'imagekit',
        });
      } catch (err) {
        const msg = err instanceof HttpError ? err.message : 'Unable to upload payment QR code.';
        res.status(err instanceof HttpError ? err.status : 500).json({ error: msg });
      }
    }
  );

  // Authoritative server-side membership status derived directly from Firestore
  app.get('/api/membership/status', requireAuthMiddleware, async (req: Request, res: Response) => {
    try {
      const caller = (req as AuthedRequest).verifiedCaller!;
      const membership = await resolveCallerMembership(caller);
      const adminEval = evaluateGoogleAdminAuth(caller, ADMIN_EMAIL);
      const adminReauthRequired = Boolean(
        caller.email.trim().toLowerCase() === ADMIN_EMAIL &&
          !membership.isAdmin &&
          adminEval.reason === 'google_provider_required'
      );
      const adminAuthReason =
        adminEval.emailMatches && !membership.isAdmin ? adminEval.reason : undefined;
      res.json({
        uid: membership.uid,
        email: membership.email,
        membershipStatus: membership.membershipStatus,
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
        r2Configured: isR2Configured(),
        r2Status: getR2Status(),
      });
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      const message = err instanceof Error ? err.message : 'Unable to verify membership status.';
      res.status(status).json({ error: message });
    }
  });

  // Authenticated & scoped file uploads (no unauthenticated writes; private scopes protected)
  app.post(
    '/api/upload',
    (req: Request, res: Response, next: NextFunction) => {
      const clientIp = req.ip || 'unknown';
      if (!checkUploadRateLimit(clientIp)) {
        res.status(429).json({ error: 'Too many uploads. Please wait a few minutes and try again.' });
        return;
      }
      next();
    },
    requireAuthMiddleware,
    memoryUpload.single('file'),
    async (req: Request, res: Response) => {
      try {
        const caller = (req as AuthedRequest).verifiedCaller!;
        if (!req.file || req.file.size === 0) {
          res.status(400).json({ error: 'No non-empty file provided.' });
          return;
        }

        const membership = await resolveCallerMembership(caller);
        const rawScope = String(req.body?.scope || req.query?.scope || '').trim();
        const scope =
          rawScope === 'public' ||
          rawScope === 'avatar' ||
          rawScope === 'lesson-media' ||
          rawScope === 'payment-qr' ||
          rawScope === 'payment-proof' ||
          rawScope === 'writing-attachment'
            ? rawScope
            : '';

        if (!scope) {
          res.status(400).json({ error: 'A valid upload scope is required.' });
          return;
        }

        if (scope === 'public' && !membership.isAdmin) {
          res.status(403).json({ error: 'Only administrators can upload public website assets.' });
          return;
        }

        if (scope === 'payment-qr' && !membership.isAdmin) {
          res.status(403).json({ error: 'Only administrators can upload payment QR images.' });
          return;
        }

        if (scope === 'lesson-media' && !membership.isAdmin && !membership.isTeacher) {
          res.status(403).json({ error: 'Only administrators or instructors can upload lesson media.' });
          return;
        }

        if (scope === 'writing-attachment' && !membership.hasLessonAccess) {
          res.status(403).json({ error: 'Lifetime Membership approval is required for writing attachments.' });
          return;
        }

        const ext = path.extname(req.file.originalname).toLowerCase();
        if (scope === 'payment-proof') {
          res.status(400).json({
            error:
              'Payment screenshots are processed in memory and attached directly to the admin Gmail email upon payment submission.',
          });
          return;
        }

        if (scope === 'avatar') {
          if (!ALLOWED_IMAGE_EXTENSIONS.has(ext)) {
            res.status(400).json({ error: 'Profile pictures must be JPG, PNG, WebP, or GIF images.' });
            return;
          }
          if (req.file.size > 5 * 1024 * 1024) {
            res.status(400).json({ error: 'Profile picture must be 5 MB or smaller.' });
            return;
          }
          const avatarName = `${caller.uid.slice(0, 12)}-${Date.now()}-${crypto.randomUUID()}${ext}`;
          const dest = resolveSafePath(AVATARS_UPLOAD_DIR, avatarName);
          if (!dest) {
            res.status(400).json({ error: 'Invalid upload path.' });
            return;
          }
          await fs.promises.writeFile(dest, req.file.buffer);
          res.json({
            url: `/uploads/avatars/${avatarName}`,
            filename: req.file.originalname,
            storedName: avatarName,
            mimeType: req.file.mimetype,
            sizeBytes: req.file.size,
            category: 'image',
            storageProvider: 'server-public',
          });
          return;
        }

        const uniqueName = `${caller.uid.slice(0, 12)}-${Date.now()}-${crypto.randomUUID()}${ext}`;

        if (scope === 'payment-qr') {
          if (
            !ALLOWED_IMAGE_EXTENSIONS.has(ext) ||
            !req.file.mimetype.toLowerCase().startsWith('image/')
          ) {
            res.status(400).json({ error: 'Payment QR codes must be JPG, PNG, WebP, or GIF images.' });
            return;
          }
          if (req.file.size > 10 * 1024 * 1024) {
            res.status(400).json({ error: 'Payment QR image must be 10 MB or smaller.' });
            return;
          }
          if (hasPartialImageKitConfig()) {
            res.status(500).json({
              error:
                'ImageKit configuration is incomplete. Set IMAGEKIT_URL_ENDPOINT, IMAGEKIT_PUBLIC_KEY, and IMAGEKIT_PRIVATE_KEY on the server.',
            });
            return;
          }
          if (isImageKitConfigured()) {
            try {
              const ikResult = await uploadBufferToImageKit({
                buffer: req.file.buffer,
                fileName: uniqueName,
                mimeType: req.file.mimetype,
                folder: '/eclub4u/payment-qr',
                isPrivateFile: false,
                tags: ['payment-qr'],
              });
              res.json({
                url: ikResult.url,
                filename: req.file.originalname,
                storedName: path.basename(ikResult.filePath),
                fileId: ikResult.fileId,
                filePath: ikResult.filePath,
                mimeType: req.file.mimetype,
                sizeBytes: req.file.size,
                category: 'image',
                storageProvider: 'imagekit',
              });
              return;
            } catch (ikErr) {
              const safeErr = sanitizeImageKitError(ikErr);
              console.error('[upload] ImageKit payment-qr upload failed', {
                reason: safeErr,
              });
              res.status(502).json({
                error: `ImageKit payment QR upload failed: ${safeErr}`,
              });
              return;
            }
          }

          const dest = resolveSafePath(PUBLIC_UPLOAD_DIR, uniqueName);
          if (!dest) {
            res.status(400).json({ error: 'Invalid upload path.' });
            return;
          }
          await fs.promises.writeFile(dest, req.file.buffer);
          res.json({
            url: `/uploads/public/${uniqueName}`,
            filename: req.file.originalname,
            storedName: uniqueName,
            mimeType: req.file.mimetype,
            sizeBytes: req.file.size,
            category: 'image',
            storageProvider: 'server-public',
          });
          return;
        }

        if (scope === 'public') {
          const rawMime = (req.file.mimetype || '').toLowerCase();
          const isPdfCandidate =
            ext === '.pdf' || rawMime === 'application/pdf' || rawMime === 'application/x-pdf';
          let effectiveMime = rawMime || 'application/octet-stream';

          if (isPdfCandidate) {
            const buf = req.file.buffer;
            if (!buf || buf.length === 0) {
              res.status(400).json({ error: 'The selected PDF file is empty.' });
              return;
            }
            if (buf.length > 20 * 1024 * 1024) {
              res
                .status(400)
                .json({ error: 'PDF file exceeds the 20 MB maximum upload size limit.' });
              return;
            }
            if (ext !== '.pdf') {
              res.status(400).json({ error: 'Only PDF files (.pdf) are allowed.' });
              return;
            }
            if (
              rawMime &&
              rawMime !== 'application/pdf' &&
              rawMime !== 'application/x-pdf' &&
              rawMime !== 'application/octet-stream'
            ) {
              res
                .status(400)
                .json({ error: 'Invalid PDF MIME type. Please select a valid PDF document.' });
              return;
            }
            const isPdfHeader =
              buf.length >= 5 &&
              buf[0] === 0x25 && // %
              buf[1] === 0x50 && // P
              buf[2] === 0x44 && // D
              buf[3] === 0x46 && // F
              buf[4] === 0x2d;   // -
            if (!isPdfHeader) {
              res
                .status(400)
                .json({ error: 'The uploaded file is not a valid PDF document.' });
              return;
            }
            effectiveMime = 'application/pdf';
          }

          if (hasPartialImageKitConfig()) {
            res.status(500).json({
              error:
                'ImageKit configuration is incomplete. Set IMAGEKIT_URL_ENDPOINT, IMAGEKIT_PUBLIC_KEY, and IMAGEKIT_PRIVATE_KEY on the server.',
            });
            return;
          }

          if (isImageKitConfigured()) {
            try {
              const isPdf = effectiveMime === 'application/pdf';
              const ikResult = await uploadBufferToImageKit({
                buffer: req.file.buffer,
                fileName: uniqueName,
                mimeType: effectiveMime,
                folder: isPdf ? '/eclub4u/documents' : '/eclub4u/public',
                isPrivateFile: false,
                tags: isPdf ? ['public', 'pdf', 'cms-document'] : ['public'],
              });
              res.json({
                url: ikResult.url,
                filename: req.file.originalname,
                storedName: path.basename(ikResult.filePath),
                fileId: ikResult.fileId,
                filePath: ikResult.filePath,
                mimeType: effectiveMime,
                sizeBytes: req.file.size,
                category: inferCategory(effectiveMime),
                storageProvider: 'imagekit',
              });
              return;
            } catch (ikErr) {
              const safeErr = sanitizeImageKitError(ikErr);
              console.error('[upload] ImageKit public upload failed', {
                reason: safeErr,
                isPdf: effectiveMime === 'application/pdf',
              });
              res.status(502).json({
                error: `ImageKit upload failed: ${safeErr}`,
              });
              return;
            }
          }

          const dest = resolveSafePath(PUBLIC_UPLOAD_DIR, uniqueName);
          if (!dest) {
            res.status(400).json({ error: 'Invalid upload path.' });
            return;
          }
          await fs.promises.writeFile(dest, req.file.buffer);
          res.json({
            url: `/uploads/public/${uniqueName}`,
            filename: req.file.originalname,
            storedName: uniqueName,
            mimeType: effectiveMime,
            sizeBytes: req.file.size,
            category: inferCategory(effectiveMime),
            storageProvider: 'server-public',
          });
          return;
        }

        // Lesson audio files use ImageKit private storage when configured (never silently falling back to disk on error)
        const isLessonAudio =
          scope === 'lesson-media' &&
          (ALLOWED_LESSON_AUDIO_EXTENSIONS.has(ext) ||
            req.file.mimetype.toLowerCase().startsWith('audio/'));

        if (isLessonAudio) {
          if (hasPartialImageKitConfig()) {
            res.status(500).json({
              error:
                'ImageKit configuration is incomplete. Set IMAGEKIT_URL_ENDPOINT, IMAGEKIT_PUBLIC_KEY, and IMAGEKIT_PRIVATE_KEY on the server.',
            });
            return;
          }
          if (isImageKitConfigured()) {
            try {
              const ikResult = await uploadBufferToImageKit({
                buffer: req.file.buffer,
                fileName: uniqueName,
                mimeType: req.file.mimetype,
                folder: '/eclub4u/lesson-audio',
                isPrivateFile: true,
                tags: ['lesson-audio'],
              });
              const normalizedFilePath = ikResult.filePath.replace(/^\/+/, '');
              res.json({
                url: `ik://${normalizedFilePath}`,
                filename: req.file.originalname,
                storedName: path.basename(ikResult.filePath),
                fileId: ikResult.fileId,
                filePath: ikResult.filePath,
                mimeType: req.file.mimetype,
                sizeBytes: req.file.size,
                category: 'audio',
                storageProvider: 'imagekit',
              });
              return;
            } catch (ikErr) {
              const safeErr = sanitizeImageKitError(ikErr);
              console.error('[upload] ImageKit lesson-audio upload failed', {
                reason: safeErr,
              });
              res.status(502).json({
                error: `ImageKit lesson audio upload failed: ${safeErr}`,
              });
              return;
            }
          }
        }

        if (scope === 'writing-attachment') {
          const check = validateWritingAttachmentBytes(
            new Uint8Array(req.file.buffer),
            req.file.originalname,
            req.file.mimetype
          );
          if (!check.valid) {
            res.status(400).json({ error: check.error });
            return;
          }
          if (hasPartialImageKitConfig()) {
            res.status(500).json({
              error:
                'ImageKit configuration is incomplete. Set IMAGEKIT_URL_ENDPOINT, IMAGEKIT_PUBLIC_KEY, and IMAGEKIT_PRIVATE_KEY on the server.',
            });
            return;
          }
          if (isImageKitConfigured()) {
            try {
              const ikResult = await uploadBufferToImageKit({
                buffer: req.file.buffer,
                fileName: uniqueName,
                mimeType: check.normalizedMime,
                folder: '/eclub4u/writing-attachments',
                isPrivateFile: true,
                tags: ['writing-attachment'],
              });
              const normalizedFilePath = ikResult.filePath.replace(/^\/+/, '');
              res.json({
                url: `/api/private/writing-attachments/ik-${encodeURIComponent(normalizedFilePath)}`,
                filename: req.file.originalname,
                storedName: path.basename(ikResult.filePath),
                fileId: ikResult.fileId,
                filePath: ikResult.filePath,
                mimeType: check.normalizedMime,
                sizeBytes: req.file.size,
                category: inferCategory(check.normalizedMime),
                storageProvider: 'imagekit',
              });
              return;
            } catch (ikErr) {
              const safeErr = sanitizeImageKitError(ikErr);
              console.error('[upload] ImageKit writing-attachment upload failed', {
                reason: safeErr,
              });
              res.status(502).json({
                error: `ImageKit writing attachment upload failed: ${safeErr}`,
              });
              return;
            }
          }
        }

        // Private scopes: use Cloudflare R2 if configured, else isolated private disk directory (lesson-media & writing-attachment only)
        if (isR2Configured()) {
          const r2Folder = scope === 'lesson-media' ? 'lessons' : 'writing-attachments';
          const objectKey = `${r2Folder}/${uniqueName}`;
          await putPrivateR2Object(objectKey, req.file.buffer, req.file.mimetype);
          const apiUrl =
            scope === 'lesson-media'
              ? `r2://${objectKey}`
              : `/api/private/writing-attachments/r2-${encodeURIComponent(uniqueName)}`;

          res.json({
            url: apiUrl,
            filename: req.file.originalname,
            storedName: uniqueName,
            mimeType: req.file.mimetype,
            sizeBytes: req.file.size,
            category: inferCategory(req.file.mimetype),
            storageProvider: 'cloudflare-r2',
          });
          return;
        }

        const targetDir = scope === 'lesson-media' ? PRIVATE_LESSONS_DIR : PRIVATE_WRITING_DIR;
        const dest = resolveSafePath(targetDir, uniqueName);
        if (!dest) {
          res.status(400).json({ error: 'Invalid private upload path.' });
          return;
        }
        await fs.promises.writeFile(dest, req.file.buffer);

        const privateUrl =
          scope === 'lesson-media'
            ? `/api/private/lessons/${uniqueName}`
            : `/api/private/writing-attachments/${uniqueName}`;

        res.json({
          url: privateUrl,
          filename: req.file.originalname,
          storedName: uniqueName,
          mimeType: req.file.mimetype,
          sizeBytes: req.file.size,
          category: inferCategory(req.file.mimetype),
          storageProvider: 'server-private',
        });
      } catch (err) {
        const status = err instanceof HttpError ? err.status : 500;
        const message = err instanceof Error ? err.message : 'Upload failed.';
        res.status(status).json({ error: message });
      }
    }
  );

  // Authenticated ImageKit upload signature endpoint (Admin or Instructor only; never exposes private key)
  app.get(
    '/api/admin/imagekit/auth',
    requireAuthMiddleware,
    async (req: Request, res: Response) => {
      try {
        const caller = (req as AuthedRequest).verifiedCaller!;
        const membership = await resolveCallerMembership(caller);
        if (!membership.isAdmin && !membership.isTeacher) {
          res.status(403).json({
            error: 'Only administrators or instructors can request ImageKit upload signatures.',
          });
          return;
        }
        if (!isImageKitConfigured()) {
          res.status(503).json({
            error:
              'ImageKit is not configured on this server. Set IMAGEKIT_URL_ENDPOINT, IMAGEKIT_PUBLIC_KEY, and IMAGEKIT_PRIVATE_KEY.',
          });
          return;
        }
        res.setHeader('Cache-Control', 'private, no-store');
        res.json(getImageKitUploadAuthParams());
      } catch (err) {
        const status = err instanceof HttpError ? err.status : 500;
        res.status(status).json({
          error: err instanceof Error ? err.message : 'Unable to generate ImageKit upload auth.',
        });
      }
    }
  );

  // Student payment proof submission -> validates 5MB screenshot in memory, saves pending request in Firestore, sends screenshot directly to Telegram Group
  app.post(
    '/api/payments/submit',
    requireAuthMiddleware,
    parseOptionalPaymentMultipart,
    async (req: Request, res: Response) => {
      let lockedUid: string | null = null;
      try {
        const caller = (req as AuthedRequest).verifiedCaller!;
        const clientIp = req.ip || 'unknown';
        const uidRate = checkPaymentSubmitRateLimit(`uid:${caller.uid}`);
        if (!uidRate.allowed) {
          res.status(429).json({ error: uidRate.message });
          return;
        }
        const ipRate = checkPaymentIpRateLimit(clientIp);
        if (!ipRate.allowed) {
          res.status(429).json({ error: ipRate.message });
          return;
        }

        if (inFlightSubmitUids.has(caller.uid)) {
          res.status(409).json({ error: 'Your payment submission is already being processed. Please wait.' });
          return;
        }
        inFlightSubmitUids.add(caller.uid);
        lockedUid = caller.uid;

        const body = (req.body || {}) as Record<string, unknown>;
        const transactionId = String(body.transactionId || '').trim().slice(0, 200);
        const rawPaymentDate = String(body.paymentDate || '').trim().slice(0, 40);
        const rawPaymentMethod = String(body.paymentMethod || '').trim().slice(0, 120);
        const selectedPaymentMethod = parseSubmittedPaymentMethodId(rawPaymentMethod);
        if (!selectedPaymentMethod) {
          res.status(400).json({
            error: 'Please select a valid official payment method (KBZPay, WavePay, or AYA Pay).',
          });
          return;
        }
        const paymentMethod = selectedPaymentMethod;
        const rawIdempotencyKey = String(body.idempotencyKey || '').trim();
        const idempotencyKey = /^[a-zA-Z0-9_-]{8,80}$/.test(rawIdempotencyKey)
          ? rawIdempotencyKey
          : '';
        const idempotencyCacheKey = idempotencyKey
          ? `${caller.uid}:${idempotencyKey}`
          : '';
        const requestedPlanId = isValidFirestoreId(String(body.planId || ''))
          ? String(body.planId)
          : 'plan_lifetime';

        if (idempotencyCacheKey) {
          const cached = paymentIdempotencyCache.get(idempotencyCacheKey);
          if (cached && cached.expiresAt > Date.now()) {
            res.status(200).json({ ...cached.payload, idempotentReplay: true });
            return;
          }
          if (cached) paymentIdempotencyCache.delete(idempotencyCacheKey);
        }

        const membership = await resolveCallerMembership(caller);

        if (membership.hasLessonAccess && membership.profile?.lifetimeAccess && !membership.isAdmin) {
          res.status(400).json({ error: 'Your Lifetime Membership is already active.' });
          return;
        }
        if (membership.membershipStatus === 'pending' && !membership.isAdmin) {
          res.status(409).json({ error: 'Your payment is already waiting for admin approval.' });
          return;
        }
        if (membership.profile?.pendingSubscriptionId && !membership.isAdmin) {
          const pendingSub = await fsGetDoc<MembershipSubscription>(
            'membershipSubscriptions',
            membership.profile.pendingSubscriptionId,
            caller.idToken
          ).catch(() => null);
          if (pendingSub && pendingSub.status === 'pending_verification') {
            res.status(409).json({ error: 'Your upgrade payment is already waiting for admin approval.' });
            return;
          }
        }

        // Authoritative customer identity strictly from verified Firebase Auth caller + Firestore profile.
        // Client-submitted fullName/email values are intentionally ignored for security.
        const authoritativeEmail = (caller.email || membership.profile?.email || '')
          .trim()
          .slice(0, 200);
        // Always prioritize the latest saved Firestore profile name over a potentially stale OAuth token claim.
        const authoritativeName = resolveAuthoritativeCustomerName({
          profileName: membership.profile?.displayName,
          tokenName: caller.name,
          email: authoritativeEmail,
        });

        if (!authoritativeName) {
          res.status(400).json({
            error:
              'Your account name is missing. Please update your full name in Student Profile before submitting payment.',
          });
          return;
        }
        if (!authoritativeEmail || !isValidEmailAddress(authoritativeEmail)) {
          res.status(400).json({
            error:
              'Your account email address is missing or invalid. Please update your account email before submitting payment.',
          });
          return;
        }
        // paymentDate is optional from clients; derive YYYY-MM-DD in Asia/Yangon business timezone.
        const paymentDate = resolveBusinessPaymentDate(rawPaymentDate, new Date());
        const fullName = authoritativeName;
        const email = authoritativeEmail;

        // Validate uploaded screenshot strictly in memory (JPG, JPEG, PNG, WebP up to 5 MB with magic-byte check)
        if (!req.file) {
          res.status(400).json({
            error: 'Please upload your payment screenshot (JPG, JPEG, PNG, or WebP, max 5 MB).',
          });
          return;
        }

        const check = validatePaymentScreenshotBuffer(
          req.file.buffer,
          req.file.originalname,
          req.file.mimetype
        );
        if (!check.valid) {
          res.status(400).json({ error: check.error });
          return;
        }
        const screenshotSha256 = crypto
          .createHash('sha256')
          .update(req.file.buffer)
          .digest('hex');
        const validatedImage = {
          buffer: req.file.buffer,
          filename: path.basename(req.file.originalname || `receipt${check.ext}`).slice(0, 180),
          mimeType: check.normalizedMime,
          ext: check.ext,
          sizeBytes: req.file.size,
          sha256: screenshotSha256,
        };

        // Mint least-privilege server Firestore token when FIREBASE_SERVICE_ACCOUNT_JSON is configured
        // (required for unattended auto-approval writes; non-approval submission falls back to caller.idToken)
        let serviceAccountToken: string | null = null;
        try {
          serviceAccountToken = await mintServiceAccountFirestoreToken();
        } catch {
          console.warn('[payments/submit] service account token mint failed', {
            stage: 'service_account_token',
          });
          serviceAccountToken = null;
        }
        const paymentFirestoreToken = serviceAccountToken || caller.idToken;

        // Prevent duplicate submissions & look up authoritative plan + payment method settings in parallel
        const normalizedTx = normalizeTransactionIdCanonical(transactionId);
        let duplicateCheckFailed = false;
        const [existingSubs, resolvedPlan, siteSettingsDoc] = await Promise.all([
          fsQueryDocsByField<MembershipSubscription>(
            'membershipSubscriptions',
            'userId',
            caller.uid,
            paymentFirestoreToken,
            50
          ).catch(() => {
            duplicateCheckFailed = true;
            return [] as MembershipSubscription[];
          }),
          fsGetDoc<MembershipPlan>(
            'membershipPlans',
            requestedPlanId,
            paymentFirestoreToken
          ).catch(() => null),
          fsGetDoc<SiteSettings>(
            'siteSettings',
            'global',
            paymentFirestoreToken
          ).catch(() => null),
        ]);

        const configuredMethodsMap = resolvePaymentMethodsMap(siteSettingsDoc?.paymentConfig);
        const hasAnyEnabledMethod = PAYMENT_METHOD_IDS.some(
          (id) => configuredMethodsMap[id].enabled
        );
        if (!hasAnyEnabledMethod) {
          res.status(400).json({
            error:
              'No payment methods are currently enabled by the administrator. Please try again later or contact support.',
          });
          return;
        }
        const selectedMethodCfg = configuredMethodsMap[selectedPaymentMethod];
        if (!selectedMethodCfg || !selectedMethodCfg.enabled) {
          res.status(400).json({
            error:
              'The selected payment method is not currently enabled. Please choose an available payment method.',
          });
          return;
        }

        if (!membership.isAdmin) {
          const existingPending = existingSubs.find(
            (item) => item.status === 'pending_verification'
          );
          if (existingPending) {
            res.status(409).json({
              error: 'Your payment is already waiting for admin approval.',
            });
            return;
          }
        }

        if (normalizedTx) {
          const duplicateTx = findNormalizedDuplicateSubscriptions(existingSubs, transactionId);
          if (duplicateTx.length > 0) {
            res.status(409).json({
              error: 'This Transaction ID has already been submitted for verification.',
            });
            return;
          }
          const [globalNormMatches, globalExactMatches] = await Promise.all([
            fsQueryDocsByField<MembershipSubscription>(
              'membershipSubscriptions',
              'normalizedTransactionId',
              normalizedTx,
              paymentFirestoreToken,
              10
            ).catch(() => null),
            fsQueryDocsByField<MembershipSubscription>(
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
            const globalDup = findNormalizedDuplicateSubscriptions(
              [...(globalNormMatches || []), ...(globalExactMatches || [])],
              transactionId
            );
            if (globalDup.length > 0) {
              res.status(409).json({
                error:
                  'This Transaction ID has already been used on another payment record. If this is an error, contact support for manual verification.',
              });
              return;
            }
          }
        }

        const duplicateScreenshot = existingSubs.find(
          (item) =>
            item.status !== 'rejected' &&
            typeof item.screenshotSha256 === 'string' &&
            item.screenshotSha256 === screenshotSha256
        );
        if (duplicateScreenshot) {
          res.status(409).json({
            error: 'This payment screenshot has already been submitted for verification.',
          });
          return;
        }
        const fallbackPlan =
          DEFAULT_MEMBERSHIP_PLANS.find((p) => p.id === requestedPlanId) || null;
        if (!resolvedPlan && !fallbackPlan) {
          res.status(400).json({ error: 'Selected membership plan was not found.' });
          return;
        }
        const authoritativePlan: MembershipPlan = {
          ...(fallbackPlan || DEFAULT_MEMBERSHIP_PLANS[2]),
          ...(resolvedPlan || {}),
        };
        if (authoritativePlan.isPublished === false) {
          res.status(400).json({ error: 'This membership plan is currently disabled.' });
          return;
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

        if (Number.isNaN(amount) || amount < 0 || amount > 100000000) {
          res.status(400).json({ error: 'Invalid payment amount.' });
          return;
        }

        // Store payment screenshot in private ImageKit folder when configured (never public; cleanup if Firestore commit fails)
        const subId = `sub_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
        const submittedAtIso = new Date().toISOString();
        let uploadedIkFileId = '';
        let uploadedIkFilePath = '';
        let imagekitUploadStatus: 'stored' | 'failed' | 'unconfigured' = isImageKitConfigured()
          ? 'failed'
          : 'unconfigured';
        let imagekitUploadError = '';

        if (isImageKitConfigured()) {
          const uniqueIkName = `pay_${subId}_${crypto.randomBytes(4).toString('hex')}${validatedImage.ext}`;
          try {
            const ikResult = await uploadBufferToImageKit({
              buffer: validatedImage.buffer,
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
            imagekitUploadError = sanitizeImageKitError(ikErr);
            console.warn('[payments/submit] ImageKit private upload failed', {
              subscriptionId: subId,
              reason: imagekitUploadError,
            });
          }
        }

        const subFields: Record<string, unknown> = {
          id: subId,
          userId: caller.uid,
          userEmail: email,
          userName: fullName,
          fullName,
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

        const writes: CommitWriteInput[] = [
          {
            collection: 'membershipSubscriptions',
            docId: subId,
            fields: subFields,
            serverTimestampFields: ['createdAt', 'updatedAt'],
            mustExist: false,
          },
        ];

        const keepApprovedForUpgrade = Boolean(
          membership.profile?.membershipStatus === 'approved' && !membership.isExpired
        );
        const userWriteBranch: 'create' | 'update-keep-approved' | 'update-set-pending' =
          !membership.profile
            ? 'create'
            : keepApprovedForUpgrade
              ? 'update-keep-approved'
              : 'update-set-pending';

        if (membership.profile) {
          writes.push({
            collection: 'users',
            docId: caller.uid,
            fields: keepApprovedForUpgrade
              ? {
                  pendingSubscriptionId: subId,
                }
              : {
                  membershipStatus: 'pending',
                  pendingSubscriptionId: subId,
                },
            updateMaskPaths: keepApprovedForUpgrade
              ? ['pendingSubscriptionId']
              : ['membershipStatus', 'pendingSubscriptionId'],
            serverTimestampFields: ['updatedAt'],
            mustExist: true,
          });
        } else {
          writes.push({
            collection: 'users',
            docId: caller.uid,
            fields: {
              uid: caller.uid,
              displayName: fullName,
              email: caller.email || email,
              role: 'student',
              membershipTier: 'free',
              membershipStatus: 'pending',
              lifetimeAccess: false,
              pendingSubscriptionId: subId,
            },
            serverTimestampFields: ['createdAt', 'updatedAt'],
            mustExist: false,
          });
        }

        try {
          await fsCommit(writes, paymentFirestoreToken);
        } catch (commitErr) {
          if (uploadedIkFileId && isImageKitConfigured()) {
            await deleteImageKitFile(uploadedIkFileId).catch((cleanupErr) => {
              console.warn('[payments/submit] Orphan ImageKit cleanup failed', {
                subscriptionId: subId,
                reason: sanitizeImageKitError(cleanupErr),
              });
            });
          }
          if (commitErr instanceof HttpError && commitErr.status === 403) {
            const failedChecks: string[] = [];
            const validIdRe = /^[a-zA-Z0-9_\-]{1,128}$/;

            // Zero-PII check of membershipSubscriptions create payload
            const subRequired = [
              'id',
              'userId',
              'userEmail',
              'planId',
              'planName',
              'billingType',
              'amount',
              'currency',
              'paymentVerified',
              'status',
            ];
            const subAllowed = new Set([
              'id',
              'userId',
              'userEmail',
              'userName',
              'fullName',
              'planId',
              'planName',
              'billingType',
              'billingCycle',
              'durationDays',
              'durationLabel',
              'allowedModules',
              'amount',
              'currency',
              'paymentVerified',
              'paymentReference',
              'transactionId',
              'paymentDate',
              'screenshotUrl',
              'screenshotFilename',
              'screenshotMimeType',
              'screenshotSizeBytes',
              'screenshotAttached',
              'screenshotSha256',
              'screenshotStorageMode',
              'telegramNotificationStatus',
              'telegramNotificationSentAt',
              'telegramMessageId',
              'telegramNotificationError',
              'telegramChatType',
              'emailNotificationStatus',
              'emailNotificationSentAt',
              'emailNotificationId',
              'emailNotificationError',
              'emailNotificationRecipient',
              'paymentMethod',
              'verifiedBy',
              'verifiedByUid',
              'verifiedAt',
              'rejectionReason',
              'status',
              'createdAt',
              'updatedAt',
            ]);
            for (const k of subRequired) {
              if (!(k in subFields)) failedChecks.push(`sub.missing:${k}`);
            }
            for (const k of Object.keys(subFields)) {
              if (!subAllowed.has(k)) failedChecks.push(`sub.unexpected:${k}`);
            }
            if (!validIdRe.test(String(subFields.id || ''))) failedChecks.push('sub.invalid:id');
            if (!validIdRe.test(String(subFields.userId || ''))) failedChecks.push('sub.invalid:userId');
            if (!validIdRe.test(String(subFields.planId || ''))) failedChecks.push('sub.invalid:planId');
            if (typeof subFields.planName !== 'string' || subFields.planName.length < 1 || subFields.planName.length > 100) {
              failedChecks.push('sub.invalid:planName');
            }
            if (typeof subFields.userEmail !== 'string' || subFields.userEmail.length < 3 || subFields.userEmail.length > 200) {
              failedChecks.push('sub.invalid:userEmail');
            }
            if (typeof subFields.currency !== 'string' || subFields.currency.length < 1 || subFields.currency.length > 16) {
              failedChecks.push('sub.invalid:currency');
            }
            if (typeof subFields.amount !== 'number' || Number.isNaN(subFields.amount) || subFields.amount < 0 || subFields.amount > 100000000) {
              failedChecks.push('sub.invalid:amount');
            }
            if (typeof subFields.screenshotFilename !== 'string' || subFields.screenshotFilename.length > 200) {
              failedChecks.push('sub.invalid:screenshotFilename');
            }

            // Zero-PII check of existing users/{uid} document shape (raw REST value types)
            const userRequired = ['uid', 'displayName', 'email', 'role', 'membershipTier', 'createdAt', 'updatedAt'];
            const userAllowed = new Set([
              'uid',
              'displayName',
              'email',
              'photoURL',
              'role',
              'membershipTier',
              'membershipStatus',
              'lifetimeAccess',
              'lifetimeActivatedAt',
              'membershipExpiresAt',
              'membershipExpiresAtTs',
              'activePlanId',
              'activePlanName',
              'allowedModules',
              'pendingSubscriptionId',
              'approvedByAdminId',
              'currentLevel',
              'bio',
              'learningGoal',
              'preferredModule',
              'levelTestScore',
              'enrolledCourseIds',
              'themePreference',
              'createdAt',
              'updatedAt',
            ]);
            const rawUserFields = membership.profile
              ? await fsGetRawDoc('users', caller.uid, paymentFirestoreToken).catch(() => null)
              : null;
            if (membership.profile && rawUserFields) {
              const rawKeys = Object.keys(rawUserFields);
              const valType = (v: Record<string, unknown> | undefined) =>
                v ? Object.keys(v)[0] || 'unknown' : 'missing';
              for (const k of userRequired) {
                if (!(k in rawUserFields)) failedChecks.push(`user.missing:${k}`);
              }
              for (const k of rawKeys) {
                if (!userAllowed.has(k)) failedChecks.push(`user.unexpected:${k}`);
                const t = valType(rawUserFields[k] as Record<string, unknown>);
                if (t === 'nullValue' && k !== 'membershipExpiresAtTs') failedChecks.push(`user.null:${k}`);
              }
              if (valType(rawUserFields.createdAt as Record<string, unknown>) !== 'timestampValue') {
                failedChecks.push(`user.createdAtType:${valType(rawUserFields.createdAt as Record<string, unknown>)}`);
              }
              if (valType(rawUserFields.updatedAt as Record<string, unknown>) !== 'timestampValue') {
                failedChecks.push(`user.updatedAtType:${valType(rawUserFields.updatedAt as Record<string, unknown>)}`);
              }
              const dispVal = (rawUserFields.displayName as { stringValue?: string } | undefined)?.stringValue;
              if (typeof dispVal !== 'string' || dispVal.length < 1 || dispVal.length > 120) {
                failedChecks.push(`user.invalid:displayName(len=${typeof dispVal === 'string' ? dispVal.length : -1})`);
              }
              const emailVal = (rawUserFields.email as { stringValue?: string } | undefined)?.stringValue;
              if (typeof emailVal !== 'string' || emailVal.length < 3 || emailVal.length > 200) {
                failedChecks.push('user.invalid:email');
              }
              const uidVal = (rawUserFields.uid as { stringValue?: string } | undefined)?.stringValue;
              if (!uidVal || !validIdRe.test(uidVal) || uidVal !== caller.uid) {
                failedChecks.push('user.invalid:uid');
              }
              const roleVal = (rawUserFields.role as { stringValue?: string } | undefined)?.stringValue;
              if (!roleVal || !['student', 'teacher', 'admin'].includes(roleVal)) {
                failedChecks.push(`user.invalid:role(${roleVal || 'missing'})`);
              }
              const tierVal = (rawUserFields.membershipTier as { stringValue?: string } | undefined)?.stringValue;
              if (!tierVal || !['free', 'lifetime', 'plus', 'pro'].includes(tierVal)) {
                failedChecks.push(`user.invalid:membershipTier(${tierVal || 'missing'})`);
              }
              const statusVal = (rawUserFields.membershipStatus as { stringValue?: string } | undefined)?.stringValue;
              if (statusVal && !['inactive', 'pending', 'approved', 'rejected'].includes(statusVal)) {
                failedChecks.push(`user.invalid:membershipStatus(${statusVal})`);
              }
              if (userWriteBranch === 'update-set-pending' && statusVal === 'pending' && !membership.isAdmin) {
                failedChecks.push('user.transition:already_pending');
              }
              if (userWriteBranch === 'update-set-pending' && statusVal === 'approved') {
                const expVal = (rawUserFields.membershipExpiresAt as { stringValue?: string } | undefined)?.stringValue;
                const expTsVal = (rawUserFields.membershipExpiresAtTs as { timestampValue?: string } | undefined)?.timestampValue;
                if (!expVal && !expTsVal) failedChecks.push('user.transition:approved_without_expiry');
              }
              const prefMod = (rawUserFields.preferredModule as { stringValue?: string } | undefined)?.stringValue;
              if (
                'preferredModule' in rawUserFields &&
                (!prefMod || !['listening', 'reading', 'speaking', 'writing', 'grammar'].includes(prefMod))
              ) {
                failedChecks.push('user.invalid:preferredModule');
              }
              const themePref = (rawUserFields.themePreference as { stringValue?: string } | undefined)?.stringValue;
              if (
                'themePreference' in rawUserFields &&
                (!themePref || !['light', 'dark', 'system'].includes(themePref))
              ) {
                failedChecks.push('user.invalid:themePreference');
              }
              const mods = (rawUserFields.allowedModules as { arrayValue?: { values?: Record<string, unknown>[] } } | undefined)?.arrayValue?.values;
              if ('allowedModules' in rawUserFields) {
                if (!Array.isArray(mods)) failedChecks.push('user.invalid:allowedModules_not_list');
                else if (mods.length > 10) failedChecks.push('user.invalid:allowedModules_len');
                else if (mods.length > 0 && !('stringValue' in mods[0])) {
                  failedChecks.push('user.invalid:allowedModules_item_type');
                }
              }
              const enrolled = (rawUserFields.enrolledCourseIds as { arrayValue?: { values?: Record<string, unknown>[] } } | undefined)?.arrayValue?.values;
              if ('enrolledCourseIds' in rawUserFields) {
                if (!Array.isArray(enrolled)) failedChecks.push('user.invalid:enrolledCourseIds_not_list');
                else if (enrolled.length > 50) failedChecks.push('user.invalid:enrolledCourseIds_len');
                else if (enrolled.length > 0 && !('stringValue' in enrolled[0])) {
                  failedChecks.push('user.invalid:enrolledCourseIds_item_type');
                }
              }
            } else if (!membership.profile) {
              const createEmail = caller.email || email;
              if (fullName.length < 1 || fullName.length > 120) failedChecks.push('userCreate.invalid:displayName');
              if (createEmail.length < 3 || createEmail.length > 200) failedChecks.push('userCreate.invalid:email');
              if (!validIdRe.test(caller.uid)) failedChecks.push('userCreate.invalid:uid');
            }

            const diagSummary = {
              branch: userWriteBranch,
              isAdmin: membership.isAdmin,
              isTeacher: membership.isTeacher,
              emailVerified: caller.emailVerified,
              provider: caller.signInProvider || 'none',
              profileStatus: membership.profile?.membershipStatus || (membership.profile ? 'absent' : 'no-doc'),
              failedChecks: failedChecks.slice(0, 12),
            };
            console.error('[payments/submit] 403-diagnosis ' + JSON.stringify(diagSummary));

            const hint =
              failedChecks.length > 0
                ? ` [checks: ${failedChecks.slice(0, 6).join(', ')}]`
                : ` [branch: ${userWriteBranch}, status: ${diagSummary.profileStatus}]`;
            throw new HttpError(403, `${commitErr.message}${hint}`);
          }
          throw commitErr;
        }

        // Gemini OCR Auto Approval (Preview Express parity with Production worker/index.ts; KPay Notification excluded)
        let ocrAutoApproved = false;
        let paymentOcrStatus: 'disabled' | 'completed' | 'failed' | 'manual_review' = 'disabled';
        let paymentOcrReason = '';

        if (isGeminiOcrAutoApprovalEnabled()) {
          try {
            let ocrImageBytes: Buffer | null = null;
            let ocrMimeType = validatedImage.mimeType;

            if (imagekitUploadStatus === 'failed') {
              paymentOcrStatus = 'failed';
              paymentOcrReason =
                'Private ImageKit screenshot upload failed. Manual review required.';
              await fsCommit(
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
            } else {
              // Reuse validated in-memory bytes directly (no redundant ImageKit re-download)
              ocrImageBytes = validatedImage.buffer;
            }

            if (ocrImageBytes) {
              const ocrResult = await verifyPaymentScreenshotWithGemini({
                imageBytes: ocrImageBytes,
                mimeType: ocrMimeType,
                expectedAmount: amount,
                expectedCurrency: currency,
                selectedPaymentMethod,
                expectedReceiverName: selectedMethodCfg.accountName || undefined,
                expectedReceiverPhone: selectedMethodCfg.accountNumber || undefined,
              });

              let persistedResult = ocrResult;

              if (ocrResult.approved && ocrResult.status === 'completed') {
                if (!serviceAccountToken) {
                  persistedResult = {
                    ...ocrResult,
                    status: 'manual_review',
                    approved: false,
                    reason:
                      'OCR matched, but FIREBASE_SERVICE_ACCOUNT_JSON is not configured for server-side approval. Manual review required.',
                  };
                } else {
                  try {
                    if (duplicateCheckFailed) {
                      throw new Error(
                        'Duplicate check could not be completed. Manual review required.'
                      );
                    }

                    const effectiveTxId = normalizeTransactionId(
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

                      const ocrNorm = normalizeTransactionIdCanonical(ocrResult.transactionId);
                      const [globalNormMatches, globalExactMatches, globalRefMatches] = await Promise.all([
                        fsQueryDocsByField<MembershipSubscription>(
                          'membershipSubscriptions',
                          'normalizedTransactionId',
                          ocrNorm,
                          serviceAccountToken,
                          10
                        ).catch(() => null),
                        fsQueryDocsByField<MembershipSubscription>(
                          'membershipSubscriptions',
                          'transactionId',
                          ocrResult.transactionId.trim(),
                          serviceAccountToken,
                          10
                        ).catch(() => null),
                        fsQueryDocsByField<MembershipSubscription>(
                          'membershipSubscriptions',
                          'paymentReference',
                          ocrResult.transactionId.trim(),
                          serviceAccountToken,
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
                      const globalDup = findNormalizedDuplicateSubscriptions(
                        [
                          ...(globalNormMatches || []),
                          ...(globalExactMatches || []),
                          ...(globalRefMatches || []),
                        ],
                        ocrResult.transactionId,
                        { excludeSubId: subId }
                      );
                      if (globalDup.length > 0) {
                        throw new Error(
                          'Duplicate transaction ID detected from receipt OCR. Manual review required.'
                        );
                      }
                    }

                    if (
                      effectiveTxId &&
                      effectiveTxId.length >= 4 &&
                      isTransactionAlreadyProcessed(effectiveTxId, subId)
                    ) {
                      throw new Error(
                        'This transaction ID has already been processed or is currently being verified. Manual review required.'
                      );
                    }

                    const targetUser = await fsGetDoc<UserProfile>(
                      'users',
                      caller.uid,
                      serviceAccountToken
                    ).catch(() => null);

                    if (!targetUser) {
                      throw new Error('User profile unavailable for automatic approval.');
                    }

                    const decision = buildMembershipDecisionWrites({
                      subId,
                      subDoc: {
                        ...subFields,
                        status: 'pending_verification',
                        paymentVerified: false,
                      } as unknown as MembershipSubscription,
                      targetUser,
                      planFallback: authoritativePlan,
                      approve: true,
                      actorEmailOrId: 'Gemini OCR Auto Approval',
                      actorUid: 'gemini-ocr-auto',
                      now: new Date(),
                    });

                    const approvalWrites = decision.writes.map((write) => ({ ...write }));
                    const subscriptionWrite = approvalWrites.find(
                      (write) =>
                        write.collection === 'membershipSubscriptions' && write.docId === subId
                    );
                    const userWrite = approvalWrites.find(
                      (write) => write.collection === 'users' && write.docId === caller.uid
                    );

                    if (decision.alreadyProcessed || !subscriptionWrite || !userWrite) {
                      throw new Error('Automatic approval writes could not be prepared.');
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
                    subscriptionWrite.updateMaskPaths = [
                      ...(subscriptionWrite.updateMaskPaths || []),
                      ...Object.keys(ocrFields),
                    ];

                    userWrite.fields.pendingSubscriptionId = '';
                    userWrite.updateMaskPaths = Array.from(
                      new Set([...(userWrite.updateMaskPaths || []), 'pendingSubscriptionId'])
                    );

                    await fsCommit(approvalWrites, serviceAccountToken);

                    if (effectiveTxId && effectiveTxId.length >= 4) {
                      markTransactionProcessed(effectiveTxId, subId);
                    }

                    ocrAutoApproved = true;
                    paymentOcrStatus = 'completed';
                    paymentOcrReason = ocrResult.reason;
                  } catch (approvalErr) {
                    const errMsg =
                      approvalErr instanceof Error ? approvalErr.message.slice(0, 200) : 'Unknown';
                    console.warn(
                      '[payments/submit] Gemini auto-approval failed; manual review required',
                      errMsg
                    );
                    const isManualReviewMsg = errMsg.toLowerCase().includes('manual review');
                    persistedResult = {
                      ...ocrResult,
                      status: 'manual_review',
                      approved: false,
                      reason: isManualReviewMsg
                        ? errMsg
                        : 'OCR matched, but automatic membership activation could not be completed. Manual review required.',
                    };
                  }
                }
              }

              if (!ocrAutoApproved) {
                paymentOcrStatus = persistedResult.status;
                paymentOcrReason = persistedResult.reason;
                await fsCommit(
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
                  console.warn(
                    '[payments/submit] Unable to persist Gemini OCR result',
                    persistErr instanceof Error ? persistErr.message.slice(0, 200) : 'Unknown'
                  );
                });
              }
            }
          } catch (ocrErr) {
            console.warn(
              '[payments/submit] Gemini OCR failed unexpectedly',
              ocrErr instanceof Error ? ocrErr.message.slice(0, 200) : 'Unknown'
            );
            paymentOcrStatus = 'failed';
            paymentOcrReason = 'Unexpected Gemini OCR error. Manual review required.';
            await fsCommit(
              [
                {
                  collection: 'membershipSubscriptions',
                  docId: subId,
                  fields: {
                    paymentOcrStatus: 'failed',
                    paymentOcrProvider: 'gemini',
                    paymentOcrError: paymentOcrReason,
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
          }
        }

        // Deliver screenshot directly from memory to the configured Telegram Group (never Gmail, never disk/R2/Storage)
        let telegramSent = false;
        let telegramStatus: 'sent' | 'failed' = 'failed';
        let telegramMessageId = '';
        let telegramErrorMsg = '';

        if (!inFlightTelegramIds.has(subId)) {
          inFlightTelegramIds.add(subId);
          try {
            const tgResult = await sendPaymentScreenshotToTelegram({
              subscriptionId: subId,
              studentName: fullName,
              studentUid: caller.uid,
              studentEmail: email,
              planName,
              durationLabel: durationLabel || undefined,
              amount,
              currency,
              paymentMethod: paymentMethod || undefined,
              paymentDate,
              submittedAt: submittedAtIso,
              screenshotBuffer: validatedImage.buffer,
              screenshotFilename: validatedImage.filename,
              screenshotMimeType: validatedImage.mimeType,
            });

            if (tgResult.ok) {
              telegramSent = true;
              telegramStatus = 'sent';
              telegramMessageId = tgResult.messageId || '';
              await fsCommit(
                [
                  {
                    collection: 'membershipSubscriptions',
                    docId: subId,
                    fields: {
                      telegramNotificationStatus: 'sent',
                      telegramNotificationSentAt: new Date().toISOString(),
                      telegramMessageId,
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
              ).catch(() => {});
            } else {
              telegramErrorMsg = tgResult.error || 'Unable to deliver payment screenshot to Telegram.';
              console.warn('[payments/submit] Telegram screenshot delivery failed', {
                subscriptionId: subId,
                planId,
                httpStatus: tgResult.httpStatus ?? null,
                retryable: Boolean(tgResult.retryable),
                reason: telegramErrorMsg.slice(0, 220),
              });
              await fsCommit(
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
              ).catch(() => {});
            }
          } finally {
            inFlightTelegramIds.delete(subId);
          }
        }

        // Phase 1: Forward payment details + screenshot in memory to external Google Apps Script CFO verifier (no auto-approval).
        // Failures/timeouts never revert or lose the committed Firestore payment record.
        let cfoNotificationStatus: 'sent' | 'failed' | 'skipped' = 'skipped';
        let cfoErrorMsg = '';
        try {
          const cfoResult = await sendPaymentToCfo({
            subscriptionId: subId,
            studentName: fullName,
            studentEmail: email,
            planId,
            planName,
            expectedAmount: amount,
            currency,
            paymentDate,
            submittedAt: submittedAtIso,
            screenshotBuffer: validatedImage.buffer,
            screenshotFilename: validatedImage.filename,
            screenshotMimeType: validatedImage.mimeType,
            screenshotSha256: validatedImage.sha256,
          });
          cfoNotificationStatus = cfoResult.status;
          if (!cfoResult.ok && !cfoResult.skipped) {
            cfoErrorMsg = cfoResult.error || 'Unable to send payment to CFO verification.';
            console.warn('[payments/submit] CFO Apps Script handoff failed', {
              subscriptionId: subId,
              planId,
              httpStatus: cfoResult.httpStatus ?? null,
              retryable: Boolean(cfoResult.retryable),
              reason: cfoErrorMsg.slice(0, 220),
            });
          }
        } catch (cfoErr) {
          cfoNotificationStatus = 'failed';
          cfoErrorMsg =
            cfoErr instanceof Error ? cfoErr.message.slice(0, 220) : 'Unexpected CFO handoff error.';
          console.warn('[payments/submit] CFO Apps Script handoff threw', {
            subscriptionId: subId,
            planId,
            reason: cfoErrorMsg,
          });
        }

        const responsePayload = {
          subscriptionId: subId,
          membershipStatus: keepApprovedForUpgrade || ocrAutoApproved ? 'approved' : 'pending',
          paymentOcrStatus,
          paymentOcrApproved: ocrAutoApproved,
          ...(paymentOcrReason && membership.isAdmin ? { paymentOcrReason } : {}),
          screenshotStorageMode: imagekitUploadStatus === 'stored' ? 'imagekit' : 'telegram-group',
          ...(imagekitUploadStatus !== 'unconfigured' ? { imagekitStorageStatus: imagekitUploadStatus } : {}),
          planId,
          planName,
          paymentDate,
          customerName: authoritativeName,
          customerEmail: authoritativeEmail,
          cfoNotificationStatus,
          ...(cfoErrorMsg && membership.isAdmin ? { cfoError: cfoErrorMsg } : {}),
          telegramNotificationStatus: telegramStatus,
          telegramNotificationSent: telegramSent,
          ...(telegramMessageId ? { telegramMessageId } : {}),
          telegramError: telegramSent
            ? undefined
            : membership.isAdmin
              ? telegramErrorMsg
              : 'Your payment request has been saved as Pending Verification, but the screenshot could not be delivered to the verification team yet. Screenshots are processed in memory only—please retry sending the screenshot without submitting a duplicate request.',
        };
        if (idempotencyCacheKey) {
          paymentIdempotencyCache.set(idempotencyCacheKey, {
            payload: responsePayload,
            expiresAt: Date.now() + 24 * 60 * 60 * 1000,
          });
        }
        res.status(201).json(responsePayload);
      } catch (err) {
        const status = err instanceof HttpError ? err.status : 500;
        const message = err instanceof Error ? err.message : 'Unable to submit payment.';
        console.error('[payments/submit] Request failed', { status, message: message.slice(0, 240) });
        res.status(status).json({ error: message });
      } finally {
        if (lockedUid) {
          inFlightSubmitUids.delete(lockedUid);
        }
      }
    }
  );

  // Retry failed Telegram screenshot delivery for an existing pending payment request (never creates duplicates, never sends to Gmail)
  const handleRetryPaymentTelegram = async (req: Request, res: Response) => {
    const subId = String(req.params.subId || '');
    if (!isValidFirestoreId(subId)) {
      res.status(400).json({ error: 'Invalid payment request ID.' });
      return;
    }

    if (!checkEmailRetryRateLimit(subId)) {
      res.status(429).json({
        error: 'Too many retry attempts for this payment request. Please wait a few minutes.',
      });
      return;
    }

    if (inFlightTelegramIds.has(subId)) {
      res.status(409).json({ error: 'Screenshot delivery is already in progress for this submission.' });
      return;
    }

    try {
      const caller = (req as AuthedRequest).verifiedCaller!;
      const membership = await resolveCallerMembership(caller);
      const subDoc = await fsGetDoc<MembershipSubscription>(
        'membershipSubscriptions',
        subId,
        caller.idToken
      );

      if (!subDoc) {
        res.status(404).json({ error: 'Payment request not found.' });
        return;
      }
      if (subDoc.userId !== caller.uid && !membership.isAdmin) {
        res.status(403).json({ error: 'You are not authorized to retry this payment notification.' });
        return;
      }
      if (subDoc.status !== 'pending_verification') {
        res.status(400).json({ error: 'Only pending payment requests can retry screenshot delivery.' });
        return;
      }
      if (subDoc.telegramNotificationStatus === 'sent' || Boolean(subDoc.telegramMessageId)) {
        res.status(409).json({
          error: 'The payment screenshot has already been delivered for this submission.',
        });
        return;
      }

      if (!req.file) {
        res.status(400).json({
          error: 'Please re-select your payment screenshot image so it can be sent to the verification team.',
        });
        return;
      }

      const check = validatePaymentScreenshotBuffer(
        req.file.buffer,
        req.file.originalname,
        req.file.mimetype
      );
      if (!check.valid) {
        res.status(400).json({ error: check.error });
        return;
      }

      const screenshotSha256 = crypto
        .createHash('sha256')
        .update(req.file.buffer)
        .digest('hex');
      const screenshotPayload = {
        buffer: req.file.buffer,
        filename: path.basename(req.file.originalname || `receipt${check.ext}`).slice(0, 180),
        mimeType: check.normalizedMime,
        sizeBytes: req.file.size,
        sha256: screenshotSha256,
      };

      inFlightTelegramIds.add(subId);
      try {
        const tgResult = await sendPaymentScreenshotToTelegram({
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
          screenshotBuffer: screenshotPayload.buffer,
          screenshotFilename: screenshotPayload.filename,
          screenshotMimeType: screenshotPayload.mimeType,
        });

        if (!tgResult.ok) {
          const errMsg = tgResult.error || 'Telegram screenshot delivery failed.';
          console.warn('[payments/retry-telegram] Telegram delivery failed', {
            subscriptionId: subId,
            httpStatus: tgResult.httpStatus ?? null,
            retryable: Boolean(tgResult.retryable),
            reason: errMsg.slice(0, 220),
          });
          await fsCommit(
            [
              {
                collection: 'membershipSubscriptions',
                docId: subId,
                fields: {
                  telegramNotificationStatus: 'failed',
                  telegramNotificationError: errMsg.slice(0, 390),
                  screenshotAttached: false,
                  screenshotSha256: screenshotPayload.sha256,
                  screenshotFilename: screenshotPayload.filename,
                  screenshotMimeType: screenshotPayload.mimeType,
                  screenshotSizeBytes: screenshotPayload.sizeBytes,
                },
                updateMaskPaths: [
                  'telegramNotificationStatus',
                  'telegramNotificationError',
                  'screenshotAttached',
                  'screenshotSha256',
                  'screenshotFilename',
                  'screenshotMimeType',
                  'screenshotSizeBytes',
                ],
                serverTimestampFields: ['updatedAt'],
                mustExist: true,
              },
            ],
            caller.idToken
          ).catch(() => {});

          res.status(503).json({
            ok: false,
            telegramNotificationStatus: 'failed',
            telegramNotificationSent: false,
            error: membership.isAdmin
              ? errMsg
              : 'Telegram delivery is temporarily unavailable. Your payment request remains saved as Pending Verification—please try again shortly.',
          });
          return;
        }

        const messageId = tgResult.messageId || '';
        await fsCommit(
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
                screenshotSha256: screenshotPayload.sha256,
                screenshotFilename: screenshotPayload.filename,
                screenshotMimeType: screenshotPayload.mimeType,
                screenshotSizeBytes: screenshotPayload.sizeBytes,
              },
              updateMaskPaths: [
                'telegramNotificationStatus',
                'telegramNotificationSentAt',
                'telegramMessageId',
                'telegramChatType',
                'telegramNotificationError',
                'screenshotAttached',
                'screenshotSha256',
                'screenshotFilename',
                'screenshotMimeType',
                'screenshotSizeBytes',
              ],
              serverTimestampFields: ['updatedAt'],
              mustExist: true,
            },
          ],
          caller.idToken
        );

        res.json({
          ok: true,
          telegramNotificationStatus: 'sent',
          telegramNotificationSent: true,
          ...(messageId ? { telegramMessageId: messageId } : {}),
        });
      } finally {
        inFlightTelegramIds.delete(subId);
      }
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      const message = err instanceof Error ? err.message : 'Unable to retry Telegram delivery.';
      res.status(status).json({ error: message });
    }
  };

  app.post(
    '/api/payments/:subId/retry-telegram',
    requireAuthMiddleware,
    parseOptionalPaymentMultipart,
    handleRetryPaymentTelegram
  );
  app.post(
    '/api/payments/:subId/retry-email',
    requireAuthMiddleware,
    parseOptionalPaymentMultipart,
    handleRetryPaymentTelegram
  );

  // Admin-only email notification settings & live test routes (NEVER accessible to students)
  app.get(
    '/api/admin/email-settings',
    requireAuthMiddleware,
    async (req: Request, res: Response) => {
      try {
        const caller = (req as AuthedRequest).verifiedCaller!;
        const membership = await resolveCallerMembership(caller);
        if (!membership.isAdmin) {
          res.status(403).json({ error: 'Only authorized administrators can view notification email settings.' });
          return;
        }

        // Sync persisted Firestore adminSettings/notifications into server-private config cache
        const remoteCfg = await fsGetDoc<{
          id: string;
          notificationEmail?: string;
          enabled?: boolean;
          updatedBy?: string;
        }>('adminSettings', 'notifications', caller.idToken).catch(() => null);

        if (remoteCfg && isValidEmailAddress(String(remoteCfg.notificationEmail || ''))) {
          writeServerAdminEmailConfig({
            notificationEmail: String(remoteCfg.notificationEmail).trim(),
            enabled: remoteCfg.enabled !== false,
            updatedAt: new Date().toISOString(),
            updatedBy: remoteCfg.updatedBy,
          });
        }

        res.json(getEmailSetupDiagnostics());
      } catch (err) {
        const status = err instanceof HttpError ? err.status : 500;
        res.status(status).json({
          error: err instanceof Error ? err.message : 'Unable to load admin email settings.',
        });
      }
    }
  );

  const handleSaveAdminEmailSettings = async (req: Request, res: Response) => {
    try {
      const caller = (req as AuthedRequest).verifiedCaller!;
      const membership = await resolveCallerMembership(caller);
      if (!membership.isAdmin) {
        res.status(403).json({ error: 'Only authorized administrators can update notification email settings.' });
        return;
      }

      const body = (req.body || {}) as Record<string, unknown>;
      const notificationEmail = String(body.notificationEmail || '').trim();
      const enabled = typeof body.enabled === 'boolean' ? body.enabled : true;

      if (!isValidEmailAddress(notificationEmail)) {
        res.status(400).json({ error: 'Please enter a valid Admin Gmail or email address.' });
        return;
      }

      const existingDoc = await fsGetDoc<{ id: string }>(
        'adminSettings',
        'notifications',
        caller.idToken
      ).catch(() => null);

      await fsCommit(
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

      writeServerAdminEmailConfig({
        notificationEmail,
        enabled,
        updatedAt: new Date().toISOString(),
        updatedBy: caller.uid,
      });

      res.json({
        ok: true,
        ...getEmailSetupDiagnostics(),
      });
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      res.status(status).json({
        error: err instanceof Error ? err.message : 'Unable to save notification email settings.',
      });
    }
  };

  app.put('/api/admin/email-settings', requireAuthMiddleware, handleSaveAdminEmailSettings);
  app.post('/api/admin/email-settings', requireAuthMiddleware, handleSaveAdminEmailSettings);

  app.post(
    '/api/admin/email-settings/test',
    requireAuthMiddleware,
    async (req: Request, res: Response) => {
      try {
        const caller = (req as AuthedRequest).verifiedCaller!;
        const membership = await resolveCallerMembership(caller);
        if (!membership.isAdmin) {
          res.status(403).json({ error: 'Only authorized administrators can send test notification emails.' });
          return;
        }

        const body = (req.body || {}) as Record<string, unknown>;
        const overrideEmail = String(body.notificationEmail || '').trim();
        const cfg = readServerAdminEmailConfig();
        const targetEmail = overrideEmail || cfg.notificationEmail;

        if (!isValidEmailAddress(targetEmail)) {
          res.status(400).json({ error: 'Please provide a valid Admin Gmail recipient address.' });
          return;
        }

        const baseUrl = resolveAppBaseUrl(req);
        const result = await sendTestNotificationEmail(
          targetEmail,
          `${baseUrl}/admin/requests`,
          caller.email || caller.uid
        );

        if (!result.ok) {
          res.status(400).json(result);
          return;
        }

        res.json(result);
      } catch (err) {
        const status = err instanceof HttpError ? err.status : 500;
        res.status(status).json({
          ok: false,
          error: err instanceof Error ? err.message : 'Unable to send test notification email.',
        });
      }
    }
  );

  // Unified Admin-only non-secret configuration status for all optional integrations
  app.get(
    '/api/admin/integrations/status',
    requireAuthMiddleware,
    async (req: Request, res: Response) => {
      try {
        const caller = (req as AuthedRequest).verifiedCaller!;
        const membership = await resolveCallerMembership(caller);
        if (!membership.isAdmin) {
          res.status(403).json({
            error: 'Only authorized administrators can view integration configuration status.',
          });
          return;
        }

        const r2Status = getR2Status();
        const emailDiag = getEmailSetupDiagnostics();
        const gmailDiag = getGmailConfigDiagnostics();

        res.json({
          startupBlocked: false,
          r2: {
            ...r2Status,
            status: r2Status.active
              ? 'active'
              : r2Status.temporarilyDisabled
                ? 'temporarily_disabled'
                : 'missing_credentials',
            label: r2Status.active
              ? 'Connected (Lessons Only)'
              : 'Not Used for Payment Proofs',
            requiredForPreview: false,
            optionalEnvVars: [
              'R2_ENABLED',
              'R2_ACCOUNT_ID',
              'R2_ACCESS_KEY_ID',
              'R2_SECRET_ACCESS_KEY',
              'R2_BUCKET_NAME',
            ],
            note: 'Payment screenshots are processed strictly in memory and sent directly to Admin Gmail—never stored in Cloudflare R2, Firebase Storage, or server disk.',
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
              ? `Resend removed. Payment screenshots deliver in memory via Gmail API to ${emailDiag.adminNotificationEmail}.`
              : emailDiag.gmailReconnectRequired
                ? 'Resend is removed. Reconnect Gmail in the card below to grant gmail.send permission for payment screenshot delivery.'
                : 'Resend is removed. Connect Gmail in the card below to enable direct payment screenshot email delivery.',
          },
          gmail: {
            ...gmailDiag,
            lastOAuthError: getGmailOAuthError(caller.uid),
            label: gmailDiag.reconnectRequired
              ? 'Reconnect Required (Missing gmail.send)'
              : gmailDiag.readyToSend && gmailDiag.readyToRead
                ? 'Connected (Read & Send)'
                : gmailDiag.status === 'ready_to_authorize'
                  ? 'Credentials Ready — Authorize OAuth'
                  : 'Optional — Setup Pending',
            requiredForPreview: false,
            note: gmailDiag.reconnectRequired
              ? `Gmail is connected${gmailDiag.connectedEmail ? ` (${gmailDiag.connectedEmail})` : ''}, but only has gmail.readonly permission. Click Reconnect Gmail to grant gmail.send so student screenshots email directly to you.`
              : gmailDiag.readyToSend && gmailDiag.readyToRead
                ? `Gmail read-only verification and direct screenshot sending are authorized${gmailDiag.connectedEmail ? ` for ${gmailDiag.connectedEmail}` : ''}.`
                : gmailDiag.status === 'ready_to_authorize'
                  ? 'GMAIL_CLIENT_ID and GMAIL_CLIENT_SECRET are set. Click Connect Gmail to authorize gmail.readonly and gmail.send.'
                  : 'Gmail OAuth is optional until you complete Google Cloud OAuth setup and add GMAIL_CLIENT_ID and GMAIL_CLIENT_SECRET.',
          },
          paymentVerification: {
            operational: true,
            label: 'Active (In-Memory Gmail + Admin Review)',
            mode: emailDiag.gmailSendConfigured
              ? 'gmail-in-memory-and-admin-review'
              : 'pending-queue-and-admin-review',
            note: 'Payment requests are saved in Firestore for Admin approval, and screenshots are processed in memory and emailed directly via Gmail API with zero permanent disk, R2, or Firebase Storage usage.',
          },
        });
      } catch (err) {
        const status = err instanceof HttpError ? err.status : 500;
        res.status(status).json({
          error: err instanceof Error ? err.message : 'Unable to load integration status.',
        });
      }
    }
  );

  // Admin-only server-side Gmail API OAuth & payment verification reader (read-only; never auto-approves memberships)
  app.get(
    '/api/admin/gmail/status',
    requireAuthMiddleware,
    async (req: Request, res: Response) => {
      try {
        const caller = (req as AuthedRequest).verifiedCaller!;
        const membership = await resolveCallerMembership(caller);
        if (!membership.isAdmin) {
          res.status(403).json({ error: 'Only authorized administrators can view Gmail integration status.' });
          return;
        }
        res.json({
          ...getGmailConfigDiagnostics(),
          lastOAuthError: getGmailOAuthError(caller.uid),
        });
      } catch (err) {
        const status = err instanceof HttpError ? err.status : 500;
        res.status(status).json({
          error: err instanceof Error ? err.message : 'Unable to load Gmail status.',
        });
      }
    }
  );

  const getRequestHost = (req: Request): string => {
    const forwarded =
      typeof req.headers['x-forwarded-host'] === 'string'
        ? req.headers['x-forwarded-host'].split(',')[0].trim()
        : '';
    return normalizeRequestHost(forwarded || req.get('host') || '');
  };

  const isHttpsRequest = (req: Request): boolean => {
    const forwardedProto =
      typeof req.headers['x-forwarded-proto'] === 'string'
        ? req.headers['x-forwarded-proto'].split(',')[0].trim().toLowerCase()
        : '';
    return Boolean(req.secure || forwardedProto === 'https');
  };

  const resolveGmailHandoffOrigin = (req: Request): string => {
    const forwardedHost =
      typeof req.headers['x-forwarded-host'] === 'string'
        ? normalizeRequestHost(req.headers['x-forwarded-host'].split(',')[0])
        : '';
    if (forwardedHost) {
      return `${isHttpsRequest(req) ? 'https' : 'http'}://${forwardedHost}`;
    }

    const rawOrigin = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
    if (rawOrigin && /^https?:\/\/[^/\s]+$/i.test(rawOrigin)) {
      return rawOrigin.replace(/\/+$/, '');
    }

    const envAppUrl = (process.env.APP_URL || '').trim().replace(/\/+$/, '');
    const host = getRequestHost(req);
    const proxied = Boolean(
      req.headers['x-forwarded-proto'] || req.headers['x-forwarded-for'] || req.secure
    );
    if (
      envAppUrl &&
      envAppUrl !== 'MY_APP_URL' &&
      /^https?:\/\//i.test(envAppUrl) &&
      (proxied || !/^localhost(?::\d+)?$|^127\.0\.0\.1(?::\d+)?$/i.test(host))
    ) {
      return envAppUrl;
    }

    if (host) {
      return `${isHttpsRequest(req) ? 'https' : 'http'}://${host}`;
    }
    return getAppBaseUrlFromEnv();
  };

  const handleGetGmailOAuthUrl = async (req: Request, res: Response) => {
    try {
      const caller = (req as AuthedRequest).verifiedCaller!;
      const membership = await resolveCallerMembership(caller);
      if (!membership.isAdmin) {
        res.status(403).json({ error: 'Only authorized administrators can initiate Gmail OAuth.' });
        return;
      }

      clearGmailOAuthError(caller.uid);
      const baseOrigin = resolveGmailHandoffOrigin(req);
      const { startUrl, startPath, redirectUri, expiresInSeconds } = createGmailOAuthHandoffTicket({
        adminUid: caller.uid,
        userAgent: req.get('user-agent') || '',
        host: getRequestHost(req),
        baseOrigin,
      });

      res.setHeader('Cache-Control', 'private, no-store');
      res.json({ url: startUrl, startPath, redirectUri, expiresInSeconds });
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 400;
      res.status(status).json({
        error: err instanceof Error ? err.message : 'Unable to initialize Gmail OAuth handoff.',
        diagnostics: getGmailConfigDiagnostics(),
      });
    }
  };

  app.get('/api/admin/gmail/oauth/url', requireAuthMiddleware, handleGetGmailOAuthUrl);
  app.get('/api/gmail/oauth/url', requireAuthMiddleware, handleGetGmailOAuthUrl);

  // Top-level popup entry point: sets SameSite=Lax HttpOnly CSRF state cookie in first-party top-level context
  app.get([GMAIL_START_PATH, `${GMAIL_START_PATH}/`], (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'private, no-store');

    if (req.method !== 'GET') {
      res.status(405).end();
      return;
    }

    const secPurpose = `${req.headers['sec-purpose'] || ''} ${req.headers['purpose'] || ''}`.toLowerCase();
    if (secPurpose.includes('prefetch') || secPurpose.includes('preview')) {
      res.status(204).end();
      return;
    }

    const ticket = typeof req.query.ticket === 'string' ? req.query.ticket : '';
    const check = consumeGmailOAuthHandoffTicket({
      ticket,
      userAgent: req.get('user-agent') || '',
      host: getRequestHost(req),
    });

    if (!check.ok) {
      res.status(400).type('html').send(renderGmailOAuthCallbackHtml(false, check.error));
      return;
    }

    try {
      const baseOrigin = resolveGmailHandoffOrigin(req);
      const { url, nonce } = createGmailOAuthAuthorizationRequest(check.adminUid, baseOrigin);
      const useSecureCookie = isHttpsRequest(req);

      res.cookie(GMAIL_STATE_COOKIE_NAME, nonce, {
        httpOnly: true,
        secure: useSecureCookie,
        sameSite: 'lax',
        path: GMAIL_CALLBACK_PATH,
        maxAge: 10 * 60 * 1000,
      });

      res.redirect(302, url);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unable to start Gmail OAuth.';
      recordGmailOAuthError(check.adminUid, message);
      res.status(400).type('html').send(renderGmailOAuthCallbackHtml(false, message));
    }
  });

  app.get(
    [GMAIL_CALLBACK_PATH, `${GMAIL_CALLBACK_PATH}/`],
    async (req: Request, res: Response) => {
      const code = typeof req.query.code === 'string' ? req.query.code : '';
      const state = typeof req.query.state === 'string' ? req.query.state : '';
      const oauthError = typeof req.query.error === 'string' ? req.query.error : '';
      const oauthErrorDesc =
        typeof req.query.error_description === 'string' ? req.query.error_description : '';

      const cookies = parseCookieHeader(req.headers.cookie);
      const nonce = cookies[GMAIL_STATE_COOKIE_NAME];

      const useSecureCookie = isHttpsRequest(req);

      res.setHeader('Cache-Control', 'private, no-store');
      res.clearCookie(GMAIL_STATE_COOKIE_NAME, {
        httpOnly: true,
        secure: useSecureCookie,
        sameSite: 'lax',
        path: GMAIL_CALLBACK_PATH,
      });

      if (oauthError) {
        if (state && nonce) {
          const canceledState = consumeGmailOAuthState(state, nonce);
          if (canceledState) {
            recordGmailOAuthError(canceledState.adminUid, oauthErrorDesc || oauthError);
          }
        }
        res
          .status(400)
          .type('html')
          .send(renderGmailOAuthCallbackHtml(false, oauthErrorDesc || oauthError));
        return;
      }

      if (!code || !state) {
        res
          .status(400)
          .type('html')
          .send(renderGmailOAuthCallbackHtml(false, 'Missing Gmail authorization code or state.'));
        return;
      }

      const stateRecord = consumeGmailOAuthState(state, nonce);
      if (!stateRecord) {
        res
          .status(400)
          .type('html')
          .send(
            renderGmailOAuthCallbackHtml(
              false,
              'Invalid or expired Gmail OAuth state. Please restart authorization from the Admin Dashboard.'
            )
          );
        return;
      }

      try {
        const exchanged = await exchangeGmailAuthCode(code, stateRecord);
        const diag = getGmailConfigDiagnostics();
        if (!diag.readScopeGranted || !diag.sendScopeGranted || !exchanged.hasRefreshToken) {
          throw new Error(
            'Gmail authorization did not grant both gmail.readonly and gmail.send permissions with an offline refresh token.'
          );
        }
        clearGmailOAuthError(stateRecord.adminUid);
        res.status(200).type('html').send(renderGmailOAuthCallbackHtml(true));
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Gmail OAuth token exchange failed.';
        recordGmailOAuthError(stateRecord.adminUid, message);
        res.status(400).type('html').send(renderGmailOAuthCallbackHtml(false, message));
      }
    }
  );

  app.post(
    '/api/admin/gmail/oauth/disconnect',
    requireAuthMiddleware,
    async (req: Request, res: Response) => {
      try {
        const caller = (req as AuthedRequest).verifiedCaller!;
        const membership = await resolveCallerMembership(caller);
        if (!membership.isAdmin) {
          res.status(403).json({ error: 'Only authorized administrators can disconnect Gmail.' });
          return;
        }
        disconnectGmailOAuthSession();
        res.json({ ok: true, diagnostics: getGmailConfigDiagnostics() });
      } catch (err) {
        const status = err instanceof HttpError ? err.status : 500;
        res.status(status).json({
          error: err instanceof Error ? err.message : 'Unable to disconnect Gmail session.',
        });
      }
    }
  );

  app.get(
    '/api/admin/gmail/payment-messages',
    requireAuthMiddleware,
    async (req: Request, res: Response) => {
      try {
        const caller = (req as AuthedRequest).verifiedCaller!;
        const membership = await resolveCallerMembership(caller);
        if (!membership.isAdmin) {
          res.status(403).json({ error: 'Only authorized administrators can read Gmail payment notifications.' });
          return;
        }

        const q = typeof req.query.q === 'string' ? req.query.q : undefined;
        const transactionId =
          typeof req.query.transactionId === 'string' ? req.query.transactionId : undefined;
        const studentEmail =
          typeof req.query.studentEmail === 'string' ? req.query.studentEmail : undefined;
        const maxResultsRaw = typeof req.query.maxResults === 'string' ? Number(req.query.maxResults) : 10;

        const result = await listPaymentNotificationMessages({
          query: q,
          transactionId,
          studentEmail,
          maxResults: Number.isFinite(maxResultsRaw) ? maxResultsRaw : 10,
        });

        res.json({
          ...result,
          diagnostics: getGmailConfigDiagnostics(),
          verificationPolicy: 'read-only-admin-approval-required',
        });
      } catch (err) {
        const status = err instanceof HttpError ? err.status : 400;
        res.status(status).json({
          error: err instanceof Error ? err.message : 'Unable to read Gmail payment notifications.',
          diagnostics: getGmailConfigDiagnostics(),
        });
      }
    }
  );

  app.get(
    '/api/admin/gmail/payment-messages/:messageId',
    requireAuthMiddleware,
    async (req: Request, res: Response) => {
      try {
        const caller = (req as AuthedRequest).verifiedCaller!;
        const membership = await resolveCallerMembership(caller);
        if (!membership.isAdmin) {
          res.status(403).json({ error: 'Only authorized administrators can inspect Gmail payment messages.' });
          return;
        }

        const messageId = String(req.params.messageId || '');
        const message = await getGmailPaymentMessageDetail(messageId);
        res.json({ message });
      } catch (err) {
        const status = err instanceof HttpError ? err.status : 400;
        res.status(status).json({
          error: err instanceof Error ? err.message : 'Unable to load Gmail message.',
        });
      }
    }
  );

  app.get(
    '/api/admin/gmail/payment-messages/:messageId/attachments/:attachmentId',
    requireAuthMiddleware,
    async (req: Request, res: Response) => {
      try {
        const caller = (req as AuthedRequest).verifiedCaller!;
        const membership = await resolveCallerMembership(caller);
        if (!membership.isAdmin) {
          res.status(403).json({ error: 'Only authorized administrators can download Gmail payment attachments.' });
          return;
        }

        const messageId = String(req.params.messageId || '');
        const attachmentId = String(req.params.attachmentId || '');
        const file = await getGmailAttachmentBinary(messageId, attachmentId);
        const safeFilename = path.basename(file.filename).replace(/["\r\n]/g, '_');

        res.setHeader('Content-Type', file.mimeType);
        res.setHeader('Content-Disposition', `inline; filename="${safeFilename}"`);
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'private, no-store');
        res.send(file.buffer);
      } catch (err) {
        const status = err instanceof HttpError ? err.status : 400;
        res.status(status).json({
          error: err instanceof Error ? err.message : 'Unable to download Gmail attachment.',
        });
      }
    }
  );

  // Admin-only payment screenshot upload / replacement endpoint (stores privately in ImageKit or R2; never modifies approval/status fields)
  app.post(
    '/api/admin/memberships/:subId/screenshot',
    requireAuthMiddleware,
    parseOptionalPaymentMultipart,
    async (req: Request, res: Response) => {
      let lockedSubId = '';
      let newlyUploadedProvider: 'imagekit' | 'cloudflare-r2' | null = null;
      let newlyUploadedFileId = '';
      let newlyUploadedR2Key = '';
      let committedToFirestore = false;

      try {
        const caller = (req as AuthedRequest).verifiedCaller!;
        const membership = await resolveCallerMembership(caller);
        if (!membership.isAdmin) {
          res.status(403).json({
            error: 'Only authorized administrators can upload or replace payment screenshots.',
          });
          return;
        }

        const subId = String(req.params.subId || '').trim();
        if (!isValidFirestoreId(subId)) {
          res.status(400).json({ error: 'Invalid subscription ID.' });
          return;
        }

        if (inFlightAdminScreenshotIds.has(subId)) {
          res.status(409).json({
            error: 'Another screenshot upload for this subscription is already in progress. Please wait and try again.',
          });
          return;
        }
        inFlightAdminScreenshotIds.add(subId);
        lockedSubId = subId;

        const rawMeta = await fsGetRawDocWithMeta(
          'membershipSubscriptions',
          subId,
          caller.idToken
        );
        if (!rawMeta) {
          res.status(404).json({ error: 'Membership subscription not found.' });
          return;
        }
        const subDoc = fromFirestoreDoc<MembershipSubscription>({
          name: `membershipSubscriptions/${subId}`,
          fields: rawMeta.fields,
        });
        const oldStorageMode = subDoc.screenshotStorageMode || 'none';
        const oldFileId = String(subDoc.screenshotStorageFileId || '').trim();
        const oldR2Key = extractR2PaymentProofKey(subDoc);

        if (!req.file) {
          res.status(400).json({
            error: 'Please select a payment screenshot image (JPG, JPEG, PNG, or WebP, max 5 MB).',
          });
          return;
        }

        const check = validatePaymentScreenshotBuffer(
          req.file.buffer,
          req.file.originalname,
          req.file.mimetype
        );
        if (!check.valid) {
          res.status(400).json({ error: check.error });
          return;
        }

        const safeOriginalName =
          path.basename(req.file.originalname || `receipt${check.ext}`).slice(0, 180) ||
          `receipt${check.ext}`;
        const screenshotSha256 = crypto
          .createHash('sha256')
          .update(req.file.buffer)
          .digest('hex');
        const ownerSegment = (subDoc.userId || 'user').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 12);
        const uniqueName = `${ownerSegment}-${subId}-${Date.now()}-${crypto.randomUUID()}${check.ext}`;

        let storageProvider: 'imagekit' | 'cloudflare-r2';
        let screenshotUrl: string;
        let screenshotStorageFileId = '';
        let screenshotStorageFilePath = '';

        if (hasPartialImageKitConfig()) {
          res.status(500).json({
            error:
              'ImageKit configuration is incomplete. Set IMAGEKIT_URL_ENDPOINT, IMAGEKIT_PUBLIC_KEY, and IMAGEKIT_PRIVATE_KEY on the server.',
          });
          return;
        }

        if (isImageKitConfigured()) {
          try {
            const ikResult = await uploadBufferToImageKit({
              buffer: req.file.buffer,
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
            const safeErr = sanitizeImageKitError(ikErr);
            console.error('[admin/screenshot] ImageKit upload failed', {
              subscriptionId: subId,
              reason: safeErr,
            });
            res.status(502).json({
              error: `ImageKit private payment screenshot upload failed: ${safeErr}`,
            });
            return;
          }
        } else if (isR2Configured()) {
          const objectKey = `payment-proofs/${uniqueName}`;
          try {
            await putPrivateR2Object(objectKey, req.file.buffer, check.normalizedMime);
            storageProvider = 'cloudflare-r2';
            screenshotStorageFilePath = objectKey;
            screenshotUrl = `/api/private/payment-proofs/r2sub-${encodeURIComponent(subId)}`;
            newlyUploadedProvider = 'cloudflare-r2';
            newlyUploadedR2Key = objectKey;
          } catch (r2Err) {
            const safeErr = sanitizeR2Error(r2Err);
            console.error('[admin/screenshot] R2 upload failed', {
              subscriptionId: subId,
              reason: safeErr,
            });
            res.status(502).json({
              error: `Cloudflare R2 payment screenshot upload failed: ${safeErr}`,
            });
            return;
          }
        } else {
          res.status(503).json({
            error:
              'No durable private storage provider is configured. Configure ImageKit (IMAGEKIT_URL_ENDPOINT, IMAGEKIT_PUBLIC_KEY, IMAGEKIT_PRIVATE_KEY) or Cloudflare R2 (R2_ENABLED=true with R2 credentials) before uploading payment screenshots. Ephemeral local disk is not used for payment proofs.',
          });
          return;
        }

        const fields: Record<string, unknown> = {
          screenshotUrl,
          screenshotFilename: safeOriginalName,
          screenshotMimeType: check.normalizedMime,
          screenshotSizeBytes: req.file.size,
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
          if (isImageKitConfigured()) {
            await deleteImageKitFile(oldFileId).catch((cleanupErr) => {
              console.warn('[admin/screenshot] Previous ImageKit file cleanup failed', {
                subscriptionId: subId,
                reason: sanitizeImageKitError(cleanupErr),
              });
            });
          }
        } else if (oldR2Key && oldR2Key !== screenshotStorageFilePath) {
          if (isR2Configured()) {
            await deletePrivateR2Object(oldR2Key).catch((cleanupErr) => {
              console.warn('[admin/screenshot] Previous R2 file cleanup failed', {
                subscriptionId: subId,
                reason: sanitizeR2Error(cleanupErr),
              });
            });
          }
        }

        res.json({
          ok: true,
          subscriptionId: subId,
          storageProvider,
          screenshotUrl,
          screenshotFilename: safeOriginalName,
          screenshotMimeType: check.normalizedMime,
          screenshotSizeBytes: req.file.size,
          screenshotSha256,
          screenshotStorageMode: storageProvider,
          ...(screenshotStorageFileId ? { screenshotStorageFileId } : {}),
          ...(screenshotStorageFilePath ? { screenshotStorageFilePath } : {}),
        });
      } catch (err) {
        if (!committedToFirestore) {
          if (newlyUploadedProvider === 'imagekit' && newlyUploadedFileId && isImageKitConfigured()) {
            await deleteImageKitFile(newlyUploadedFileId).catch((cleanupErr) => {
              console.warn('[admin/screenshot] Orphan ImageKit cleanup failed', {
                subscriptionId: lockedSubId,
                reason: sanitizeImageKitError(cleanupErr),
              });
            });
          } else if (newlyUploadedProvider === 'cloudflare-r2' && newlyUploadedR2Key && isR2Configured()) {
            await deletePrivateR2Object(newlyUploadedR2Key).catch((cleanupErr) => {
              console.warn('[admin/screenshot] Orphan R2 cleanup failed', {
                subscriptionId: lockedSubId,
                reason: sanitizeR2Error(cleanupErr),
              });
            });
          }
        }
        const status = err instanceof HttpError ? err.status : 500;
        const message =
          err instanceof HttpError
            ? err.message
            : 'Unable to upload payment screenshot.';
        res.status(status).json({ error: message });
      } finally {
        if (lockedSubId) {
          inFlightAdminScreenshotIds.delete(lockedSubId);
        }
      }
    }
  );

  // Admin-only payment approval / rejection endpoint (records admin UID, duration & modules atomically)
  app.post(
    '/api/admin/memberships/:subId/decision',
    requireAuthMiddleware,
    async (req: Request, res: Response) => {
      try {
        const caller = (req as AuthedRequest).verifiedCaller!;
        const membership = await resolveCallerMembership(caller);
        if (!membership.isAdmin) {
          res.status(403).json({ error: 'Only authorized administrators can approve or reject payments.' });
          return;
        }

        const subId = String(req.params.subId || '');
        if (!isValidFirestoreId(subId)) {
          res.status(400).json({ error: 'Invalid subscription ID.' });
          return;
        }

        const body = (req.body || {}) as Record<string, unknown>;
        if (typeof body.approve !== 'boolean') {
          res.status(400).json({ error: 'Boolean field "approve" is required.' });
          return;
        }
        const approve = body.approve;
        const rejectionReason =
          !approve && typeof body.rejectionReason === 'string'
            ? body.rejectionReason.trim().slice(0, 400)
            : '';

        const subDocMeta = await fsGetRawDocWithMeta(
          'membershipSubscriptions',
          subId,
          caller.idToken
        );
        if (!subDocMeta) {
          res.status(404).json({ error: 'Membership request not found.' });
          return;
        }
        const subDoc = fromFirestoreDoc<MembershipSubscription>({
          name: `membershipSubscriptions/${subId}`,
          fields: subDocMeta.fields,
        });

        if (subDoc.archived === true) {
          res.status(409).json({
            error: 'Archived requests cannot be approved or rejected. Restore the request first.',
          });
          return;
        }

        const nowDate = new Date();
        const nowIso = nowDate.toISOString();
        const targetUserId = subDoc.userId;
        const userDocMeta =
          targetUserId && targetUserId !== 'guest' && isValidFirestoreId(targetUserId)
            ? await fsGetRawDocWithMeta('users', targetUserId, caller.idToken)
            : null;
        const targetUser = userDocMeta
          ? fromFirestoreDoc<UserProfile>({
              name: `users/${targetUserId}`,
              fields: userDocMeta.fields,
            })
          : null;

        let planFallback: MembershipPlan | null = null;
        if (
          approve &&
          (typeof subDoc.durationDays !== 'number' || !Array.isArray(subDoc.allowedModules))
        ) {
          planFallback =
            (await fsGetDoc<MembershipPlan>('membershipPlans', subDoc.planId, caller.idToken).catch(
              () => null
            )) ||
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
          res.json({
            ok: true,
            alreadyProcessed: true,
            subscriptionId: subId,
            userId: targetUserId,
            membershipStatus: plan.membershipStatus,
            verifiedBy: subDoc.verifiedBy || caller.email || caller.uid,
            verifiedByUid: subDoc.verifiedByUid || caller.uid,
            verifiedAt: subDoc.verifiedAt || nowIso,
          });
          return;
        }

        // Optimistic concurrency guard: prevent simultaneous Admin clicks from racing
        // or double-extending a finite subscription.
        const subWrite = plan.writes.find(
          (w) => w.collection === 'membershipSubscriptions' && w.docId === subId
        );
        if (subWrite && subDocMeta.updateTime) {
          subWrite.currentUpdateTime = subDocMeta.updateTime;
        }

        const manualTxId = normalizeTransactionIdCanonical(
          subDoc.transactionId || subDoc.paymentReference || ''
        );
        if (approve && manualTxId && manualTxId.length >= 4) {
          const rawTxStr = String(subDoc.transactionId || subDoc.paymentReference || '').trim();
          const [normMatches, exactMatches, refMatches] = await Promise.all([
            fsQueryDocsByField<MembershipSubscription>(
              'membershipSubscriptions',
              'normalizedTransactionId',
              manualTxId,
              caller.idToken,
              10
            ).catch(() => []),
            rawTxStr
              ? fsQueryDocsByField<MembershipSubscription>(
                  'membershipSubscriptions',
                  'transactionId',
                  rawTxStr,
                  caller.idToken,
                  10
                ).catch(() => [])
              : Promise.resolve([]),
            rawTxStr
              ? fsQueryDocsByField<MembershipSubscription>(
                  'membershipSubscriptions',
                  'paymentReference',
                  rawTxStr,
                  caller.idToken,
                  10
                ).catch(() => [])
              : Promise.resolve([]),
          ]);
          const globalDup = findNormalizedDuplicateSubscriptions(
            [...normMatches, ...exactMatches, ...refMatches],
            manualTxId,
            { excludeSubId: subId }
          );
          if (globalDup.some((d) => d.status === 'verified' || d.status === 'active')) {
            res.status(409).json({
              error:
                'Duplicate transaction ID detected: another approved payment already uses this transaction reference. Keep this request in Manual Review or reject it.',
              code: 'DUPLICATE_TRANSACTION_ID',
            });
            return;
          }
        }

        // Validate strict security invariants before choosing a service account token
        // (mirrors firestore.rules admin & role guardrails even if deployed rules are stale
        // and missing newer ImageKit/OCR fields).
        const preflightChecks = diagnoseDecisionRuleFailures({
          caller,
          subId,
          targetUserId,
          rawSubFields: subDocMeta.fields,
          rawUserFields: userDocMeta ? userDocMeta.fields : null,
          writes: plan.writes,
        });
        const hardSecurityBlocks = preflightChecks.filter(
          (c) => c.startsWith('auth.') || c === 'user.roleNotStudentOrTeacher'
        );
        if (hardSecurityBlocks.length > 0) {
          res.status(403).json({
            error: `Permission denied by security check: ${hardSecurityBlocks.join(', ')}`,
            failedChecks: {
              membershipSubscriptions: preflightChecks.filter((c) => c.startsWith('sub.')),
              users: preflightChecks.filter((c) => c.startsWith('user.')),
              auth: preflightChecks.filter((c) => c.startsWith('auth.')),
            },
          });
          return;
        }

        // Commit verified Admin decisions with the Preview service account token when available
        // (matching POST /api/payments/submit), because deployed rules may lag behind local
        // ImageKit/OCR fields in firestore.rules. Fall back to caller.idToken if unconfigured.
        let serviceAccountToken: string | null = null;
        try {
          serviceAccountToken = await mintServiceAccountFirestoreToken();
        } catch (tokenErr) {
          console.warn('[admin/memberships/decision] Service account token mint failed', {
            subscriptionId: subId,
            message: tokenErr instanceof Error ? tokenErr.message.slice(0, 180) : 'Unknown',
          });
          serviceAccountToken = null;
        }
        const decisionFirestoreToken = serviceAccountToken || caller.idToken;
        const authMode: 'service_account' | 'caller_id_token' = serviceAccountToken
          ? 'service_account'
          : 'caller_id_token';

        try {
          await fsCommit(plan.writes, decisionFirestoreToken);
        } catch (commitErr) {
          if (commitErr instanceof HttpError && commitErr.status === 403) {
            const failedChecks = {
              membershipSubscriptions: preflightChecks.filter((c) => c.startsWith('sub.')),
              users: preflightChecks.filter((c) => c.startsWith('user.')),
              auth: preflightChecks.filter((c) => c.startsWith('auth.')),
            };
            const summaryParts: string[] = [];
            if (failedChecks.membershipSubscriptions.length > 0) {
              summaryParts.push(
                `membershipSubscriptions=[${failedChecks.membershipSubscriptions.join(', ')}]`
              );
            }
            if (failedChecks.users.length > 0) {
              summaryParts.push(`users=[${failedChecks.users.join(', ')}]`);
            }
            if (failedChecks.auth.length > 0) {
              summaryParts.push(`auth=[${failedChecks.auth.join(', ')}]`);
            }
            const diagnosticSuffix =
              summaryParts.length > 0
                ? ` Diagnostics (authMode=${authMode}): ${summaryParts.join('; ')}`
                : ` Diagnostics (authMode=${authMode}): no local rule mismatches detected.`;
            const firestoreMeta =
              commitErr instanceof FirestoreError
                ? {
                    httpStatus: commitErr.httpStatus,
                    ...(commitErr.googleStatus ? { googleStatus: commitErr.googleStatus } : {}),
                    ...(commitErr.googleReason ? { googleReason: commitErr.googleReason } : {}),
                    ...(commitErr.googleMessage ? { googleMessage: commitErr.googleMessage } : {}),
                  }
                : undefined;

            console.warn('[admin/memberships/decision] 403 rule check diagnostics', {
              source: 'manual_admin_decision',
              authMode,
              subscriptionId: subId,
              approve,
              failedChecks,
              ...(firestoreMeta ? { firestoreError: firestoreMeta } : {}),
            });
            res.status(403).json({
              error: `${commitErr.message}${diagnosticSuffix}`,
              authMode,
              failedChecks,
              ...(firestoreMeta ? { firestoreError: firestoreMeta } : {}),
            });
            return;
          }
          throw commitErr;
        }

        res.json({
          ok: true,
          subscriptionId: subId,
          userId: targetUserId,
          membershipStatus: plan.membershipStatus,
          verifiedBy: caller.email || caller.uid,
          verifiedByUid: caller.uid,
          verifiedAt: nowIso,
          authMode,
        });
      } catch (err) {
        const status = err instanceof HttpError ? err.status : 500;
        const message = err instanceof Error ? err.message : 'Unable to process decision.';
        res.status(status).json({ error: message });
      }
    }
  );

  // Helper to commit verified Admin membership mutations with the Preview service account token
  // when configured (matching POST /api/admin/memberships/:subId/decision) and caller.idToken fallback.
  async function commitAdminMembershipMutation(options: {
    subId: string;
    logTag: string;
    caller: NonNullable<AuthedRequest['verifiedCaller']>;
    targetUserId: string;
    rawSubFields: Parameters<typeof diagnoseDecisionRuleFailures>[0]['rawSubFields'];
    rawUserFields: Parameters<typeof diagnoseDecisionRuleFailures>[0]['rawUserFields'];
    writes: Parameters<typeof fsCommit>[0];
  }): Promise<{ ok: true; authMode: 'service_account' | 'caller_id_token' } | { ok: false; status: number; body: Record<string, unknown> }> {
    const preflightChecks = diagnoseDecisionRuleFailures({
      caller: options.caller,
      subId: options.subId,
      targetUserId: options.targetUserId,
      rawSubFields: options.rawSubFields,
      rawUserFields: options.rawUserFields,
      writes: options.writes,
    });
    const hardSecurityBlocks = preflightChecks.filter(
      (c) => c.startsWith('auth.') || c === 'user.roleNotStudentOrTeacher'
    );
    if (hardSecurityBlocks.length > 0) {
      return {
        ok: false,
        status: 403,
        body: {
          error: `Permission denied by security check: ${hardSecurityBlocks.join(', ')}`,
          failedChecks: {
            membershipSubscriptions: preflightChecks.filter((c) => c.startsWith('sub.')),
            users: preflightChecks.filter((c) => c.startsWith('user.')),
            auth: preflightChecks.filter((c) => c.startsWith('auth.')),
          },
        },
      };
    }

    let serviceAccountToken: string | null = null;
    try {
      serviceAccountToken = await mintServiceAccountFirestoreToken();
    } catch (tokenErr) {
      console.warn(`[${options.logTag}] Service account token mint failed`, {
        subscriptionId: options.subId,
        message: tokenErr instanceof Error ? tokenErr.message.slice(0, 180) : 'Unknown',
      });
      serviceAccountToken = null;
    }
    const firestoreToken = serviceAccountToken || options.caller.idToken;
    const authMode: 'service_account' | 'caller_id_token' = serviceAccountToken
      ? 'service_account'
      : 'caller_id_token';

    try {
      await fsCommit(options.writes, firestoreToken);
      return { ok: true, authMode };
    } catch (commitErr) {
      if (commitErr instanceof HttpError && commitErr.status === 403) {
        const firestoreMeta =
          commitErr instanceof FirestoreError
            ? {
                httpStatus: commitErr.httpStatus,
                ...(commitErr.googleStatus ? { googleStatus: commitErr.googleStatus } : {}),
                ...(commitErr.googleReason ? { googleReason: commitErr.googleReason } : {}),
                ...(commitErr.googleMessage ? { googleMessage: commitErr.googleMessage } : {}),
              }
            : undefined;
        return {
          ok: false,
          status: 403,
          body: {
            error: `${commitErr.message} (authMode=${authMode})`,
            authMode,
            ...(firestoreMeta ? { firestoreError: firestoreMeta } : {}),
          },
        };
      }
      throw commitErr;
    }
  }

  // Admin-only membership revocation endpoint (separate from Approve/Reject).
  // Preserves payment records and historical approval evidence while removing active paid access.
  app.post(
    '/api/admin/memberships/:subId/revoke',
    requireAuthMiddleware,
    async (req: Request, res: Response) => {
      try {
        const caller = (req as AuthedRequest).verifiedCaller!;
        const membership = await resolveCallerMembership(caller);
        if (!membership.isAdmin) {
          res.status(403).json({ error: 'Only authorized administrators can revoke memberships.' });
          return;
        }

        const subId = String(req.params.subId || '');
        if (!isValidFirestoreId(subId)) {
          res.status(400).json({ error: 'Invalid subscription ID.' });
          return;
        }

        const body = (req.body || {}) as Record<string, unknown>;
        if (body.confirmRevoke !== true) {
          res.status(400).json({ error: 'Explicit confirmation ("confirmRevoke": true) is required to revoke membership.' });
          return;
        }

        const reason =
          typeof body.reason === 'string' ? body.reason.trim().slice(0, 400) : '';
        const confirmReRevoke = body.confirmReRevoke === true;

        const subDocMeta = await fsGetRawDocWithMeta(
          'membershipSubscriptions',
          subId,
          caller.idToken
        );
        if (!subDocMeta) {
          res.status(404).json({ error: 'Membership request not found.' });
          return;
        }
        const subDoc = fromFirestoreDoc<MembershipSubscription>({
          name: `membershipSubscriptions/${subId}`,
          fields: subDocMeta.fields,
        });

        const targetUserId = subDoc.userId;
        const userDocMeta =
          targetUserId && targetUserId !== 'guest' && isValidFirestoreId(targetUserId)
            ? await fsGetRawDocWithMeta('users', targetUserId, caller.idToken)
            : null;
        const targetUser = userDocMeta
          ? fromFirestoreDoc<UserProfile>({
              name: `users/${targetUserId}`,
              fields: userDocMeta.fields,
            })
          : null;

        const remainingSubscriptions =
          targetUserId && targetUserId !== 'guest' && isValidFirestoreId(targetUserId)
            ? await fsQueryDocsByField<MembershipSubscription>(
                'membershipSubscriptions',
                'userId',
                targetUserId,
                caller.idToken,
                200
              ).catch(() => undefined)
            : undefined;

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
          res.status(plan.errorStatus || 409).json({
            error: plan.errorMessage || 'Membership cannot be revoked.',
            ...(plan.alreadyRevoked ? { alreadyRevoked: true } : {}),
          });
          return;
        }

        const subWrite = plan.writes.find(
          (w) => w.collection === 'membershipSubscriptions' && w.docId === subId
        );
        if (subWrite && subDocMeta.updateTime) {
          subWrite.currentUpdateTime = subDocMeta.updateTime;
        }

        const commitResult = await commitAdminMembershipMutation({
          subId,
          logTag: 'admin/memberships/revoke',
          caller,
          targetUserId,
          rawSubFields: subDocMeta.fields,
          rawUserFields: userDocMeta ? userDocMeta.fields : null,
          writes: plan.writes,
        });

        if (!commitResult.ok) {
          res.status(commitResult.status).json(commitResult.body);
          return;
        }

        res.json({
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
          authMode: commitResult.authMode,
        });
      } catch (err) {
        const status = err instanceof HttpError ? err.status : 500;
        const message = err instanceof Error ? err.message : 'Unable to revoke membership.';
        res.status(status).json({ error: message });
      }
    }
  );

  // Admin-only soft-delete / archive endpoint for completed membership requests.
  // Never permanently deletes records and never modifies active user memberships.
  app.post(
    '/api/admin/memberships/:subId/archive',
    requireAuthMiddleware,
    async (req: Request, res: Response) => {
      try {
        const caller = (req as AuthedRequest).verifiedCaller!;
        const membership = await resolveCallerMembership(caller);
        if (!membership.isAdmin) {
          res.status(403).json({ error: 'Only authorized administrators can archive membership requests.' });
          return;
        }

        const subId = String(req.params.subId || '');
        if (!isValidFirestoreId(subId)) {
          res.status(400).json({ error: 'Invalid subscription ID.' });
          return;
        }

        const body = (req.body || {}) as Record<string, unknown>;
        if (body.confirmArchive !== true) {
          res.status(400).json({ error: 'Explicit confirmation ("confirmArchive": true) is required to archive a request.' });
          return;
        }

        const subDocMeta = await fsGetRawDocWithMeta(
          'membershipSubscriptions',
          subId,
          caller.idToken
        );
        if (!subDocMeta) {
          res.status(404).json({ error: 'Membership request not found.' });
          return;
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
          res.status(plan.errorStatus || 409).json({
            error: plan.errorMessage || 'Membership request cannot be archived.',
          });
          return;
        }

        if (plan.alreadyArchived) {
          res.json({
            ok: true,
            alreadyArchived: true,
            subscriptionId: subId,
            archived: true,
            archivedAt: plan.archivedAt,
            archivedBy: subDoc.archivedBy || caller.email || caller.uid,
            archivedByUid: subDoc.archivedByUid || caller.uid,
          });
          return;
        }

        const subWrite = plan.writes.find(
          (w) => w.collection === 'membershipSubscriptions' && w.docId === subId
        );
        if (subWrite && subDocMeta.updateTime) {
          subWrite.currentUpdateTime = subDocMeta.updateTime;
        }

        const commitResult = await commitAdminMembershipMutation({
          subId,
          logTag: 'admin/memberships/archive',
          caller,
          targetUserId: subDoc.userId,
          rawSubFields: subDocMeta.fields,
          rawUserFields: null,
          writes: plan.writes,
        });

        if (!commitResult.ok) {
          res.status(commitResult.status).json(commitResult.body);
          return;
        }

        res.json({
          ok: true,
          subscriptionId: subId,
          archived: true,
          archivedAt: plan.archivedAt,
          archivedBy: caller.email || caller.uid,
          archivedByUid: caller.uid,
          authMode: commitResult.authMode,
        });
      } catch (err) {
        const status = err instanceof HttpError ? err.status : 500;
        const message = err instanceof Error ? err.message : 'Unable to archive membership request.';
        res.status(status).json({ error: message });
      }
    }
  );

  // Admin-only restore endpoint for archived membership requests.
  // Never modifies active user memberships.
  app.post(
    '/api/admin/memberships/:subId/restore',
    requireAuthMiddleware,
    async (req: Request, res: Response) => {
      try {
        const caller = (req as AuthedRequest).verifiedCaller!;
        const membership = await resolveCallerMembership(caller);
        if (!membership.isAdmin) {
          res.status(403).json({ error: 'Only authorized administrators can restore membership requests.' });
          return;
        }

        const subId = String(req.params.subId || '');
        if (!isValidFirestoreId(subId)) {
          res.status(400).json({ error: 'Invalid subscription ID.' });
          return;
        }

        const subDocMeta = await fsGetRawDocWithMeta(
          'membershipSubscriptions',
          subId,
          caller.idToken
        );
        if (!subDocMeta) {
          res.status(404).json({ error: 'Membership request not found.' });
          return;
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
          res.json({
            ok: true,
            alreadyRestored: true,
            subscriptionId: subId,
            archived: false,
            restoredAt: plan.restoredAt,
          });
          return;
        }

        const subWrite = plan.writes.find(
          (w) => w.collection === 'membershipSubscriptions' && w.docId === subId
        );
        if (subWrite && subDocMeta.updateTime) {
          subWrite.currentUpdateTime = subDocMeta.updateTime;
        }

        const commitResult = await commitAdminMembershipMutation({
          subId,
          logTag: 'admin/memberships/restore',
          caller,
          targetUserId: subDoc.userId,
          rawSubFields: subDocMeta.fields,
          rawUserFields: null,
          writes: plan.writes,
        });

        if (!commitResult.ok) {
          res.status(commitResult.status).json(commitResult.body);
          return;
        }

        res.json({
          ok: true,
          subscriptionId: subId,
          archived: false,
          restoredAt: plan.restoredAt,
          restoredBy: caller.email || caller.uid,
          restoredByUid: caller.uid,
          authMode: commitResult.authMode,
        });
      } catch (err) {
        const status = err instanceof HttpError ? err.status : 500;
        const message = err instanceof Error ? err.message : 'Unable to restore membership request.';
        res.status(status).json({ error: message });
      }
    }
  );

  // Admin-only CFO Auto Approval setting persisted in Firestore adminSettings/cfo_auto_approval.
  // Default is OFF (false). Reuses the existing strict Admin-only adminSettings rule schema.
  const CFO_AUTO_APPROVAL_DOC_ID = 'cfo_auto_approval';
  const CFO_AUTO_APPROVAL_SETTING_EMAIL = 'cfo-auto-approval@settings.local';

  interface FirestoreDiagnosticSummary {
    ok: boolean;
    checkedAt: string;
    documentCount?: number;
    readDocumentCount?: number;
    cleanupOk?: boolean;
    stage?: string;
    code?: string;
    httpStatus?: number;
    googleStatus?: string;
    googleReason?: string;
    googleMessage?: string;
  }

  let lastFirestoreReadDiagnostic: FirestoreDiagnosticSummary | null = null;
  let lastFirestoreWriteDiagnostic: FirestoreDiagnosticSummary | null = null;

  const extractFirestoreFailureDetails = (err: unknown): {
    code: string;
    httpStatus?: number;
    googleStatus?: string;
    googleReason?: string;
    googleMessage?: string;
  } => {
    if (err instanceof FirestoreError) {
      return {
        code: err.googleStatus || err.googleReason || `HTTP_${err.httpStatus}`,
        httpStatus: err.httpStatus,
        ...(err.googleStatus ? { googleStatus: err.googleStatus } : {}),
        ...(err.googleReason ? { googleReason: err.googleReason } : {}),
        ...(err.googleMessage ? { googleMessage: err.googleMessage } : {}),
      };
    }
    if (err instanceof HttpError) {
      return {
        code: `HTTP_${err.status}`,
        httpStatus: err.status,
        googleMessage: err.message.slice(0, 260),
      };
    }
    const rawMsg = err instanceof Error ? err.message : 'Unexpected Firestore error.';
    return {
      code: 'FIRESTORE_ERROR',
      googleMessage: rawMsg.slice(0, 260),
    };
  };

  const resolveAutoApprovalReadiness = (): {
    serverAutoWriteReady: boolean;
    blocker: string | null;
  } => {
    if (
      lastFirestoreWriteDiagnostic?.ok === true &&
      lastFirestoreWriteDiagnostic?.cleanupOk === true
    ) {
      return {
        serverAutoWriteReady: true,
        blocker: null,
      };
    }
    if (!hasServiceAccountSecret()) {
      return {
        serverAutoWriteReady: false,
        blocker: 'SERVER_FIRESTORE_AUTH_REQUIRED',
      };
    }
    if (lastFirestoreWriteDiagnostic && !lastFirestoreWriteDiagnostic.ok) {
      return {
        serverAutoWriteReady: false,
        blocker: lastFirestoreWriteDiagnostic.code || 'FIRESTORE_WRITE_DIAGNOSTIC_FAILED',
      };
    }
    return {
      serverAutoWriteReady: false,
      blocker: 'WRITE_DIAGNOSTIC_NOT_RUN',
    };
  };

  app.get(
    '/api/admin/cfo/firestore-diagnostic',
    requireAuthMiddleware,
    async (req: Request, res: Response) => {
      try {
        const caller = (req as AuthedRequest).verifiedCaller!;
        const membership = await resolveCallerMembership(caller);
        if (!membership.isAdmin) {
          res.status(403).json({
            ok: false,
            error: 'Only authorized administrators can run Firestore diagnostics.',
          });
          return;
        }

        const checkedAt = new Date().toISOString();
        const serviceAccount = inspectServiceAccountConfig();
        let accessToken: string | null = null;
        try {
          accessToken = await mintServiceAccountFirestoreToken();
        } catch (err) {
          const details = extractFirestoreFailureDetails(err);
          lastFirestoreReadDiagnostic = {
            ok: false,
            checkedAt,
            stage: 'token_mint',
            ...details,
          };
          res.status(502).json({
            ok: false,
            tokenObtained: false,
            firestoreRead: false,
            stage: 'token_mint',
            ...details,
            checkedAt,
            serviceAccount,
          });
          return;
        }

        if (!accessToken) {
          const code = serviceAccount.configured
            ? 'TOKEN_EXCHANGE_FAILED'
            : 'SERVICE_ACCOUNT_NOT_CONFIGURED';
          const googleMessage = serviceAccount.configured
            ? 'Failed to mint Google OAuth2 access token from FIREBASE_SERVICE_ACCOUNT_JSON.'
            : 'FIREBASE_SERVICE_ACCOUNT_JSON is not configured in Preview secrets.';
          lastFirestoreReadDiagnostic = {
            ok: false,
            checkedAt,
            stage: 'token_mint',
            code,
            googleMessage,
          };
          res.status(502).json({
            ok: false,
            tokenObtained: false,
            firestoreRead: false,
            stage: 'token_mint',
            code,
            googleMessage,
            checkedAt,
            serviceAccount,
          });
          return;
        }

        try {
          const docs = await fsListDocs<MembershipPlan>('membershipPlans', accessToken, 100);
          lastFirestoreReadDiagnostic = {
            ok: true,
            checkedAt,
            documentCount: docs.length,
          };
          res.json({
            ok: true,
            tokenObtained: true,
            firestoreRead: true,
            documentCount: docs.length,
            checkedAt,
            serviceAccount,
          });
        } catch (err) {
          const details = extractFirestoreFailureDetails(err);
          lastFirestoreReadDiagnostic = {
            ok: false,
            checkedAt,
            stage: 'firestore_read',
            ...details,
          };
          res.status(502).json({
            ok: false,
            tokenObtained: true,
            firestoreRead: false,
            stage: 'firestore_read',
            ...details,
            checkedAt,
            serviceAccount,
          });
        }
      } catch (err) {
        const status = err instanceof HttpError ? err.status : 500;
        res.status(status).json({
          ok: false,
          error:
            err instanceof Error ? err.message : 'Unable to run Firestore read diagnostic.',
        });
      }
    }
  );

  app.post(
    '/api/admin/cfo/firestore-write-diagnostic',
    requireAuthMiddleware,
    async (req: Request, res: Response) => {
      try {
        const caller = (req as AuthedRequest).verifiedCaller!;
        const membership = await resolveCallerMembership(caller);
        if (!membership.isAdmin) {
          res.status(403).json({
            ok: false,
            error: 'Only authorized administrators can run Firestore write diagnostics.',
          });
          return;
        }

        const checkedAt = new Date().toISOString();
        const serviceAccount = inspectServiceAccountConfig();
        let accessToken: string | null = null;
        try {
          accessToken = await mintServiceAccountFirestoreToken();
        } catch (err) {
          const details = extractFirestoreFailureDetails(err);
          lastFirestoreWriteDiagnostic = {
            ok: false,
            cleanupOk: false,
            checkedAt,
            stage: 'token_mint',
            ...details,
          };
          res.status(502).json({
            ok: false,
            tokenObtained: false,
            firestoreRead: false,
            firestoreWrite: false,
            cleanupOk: false,
            stage: 'token_mint',
            ...details,
            checkedAt,
            serviceAccount,
          });
          return;
        }

        if (!accessToken) {
          const code = serviceAccount.configured
            ? 'TOKEN_EXCHANGE_FAILED'
            : 'SERVICE_ACCOUNT_NOT_CONFIGURED';
          const googleMessage = serviceAccount.configured
            ? 'Failed to mint Google OAuth2 access token from FIREBASE_SERVICE_ACCOUNT_JSON.'
            : 'FIREBASE_SERVICE_ACCOUNT_JSON is not configured in Preview secrets.';
          lastFirestoreWriteDiagnostic = {
            ok: false,
            cleanupOk: false,
            checkedAt,
            stage: 'token_mint',
            code,
            googleMessage,
          };
          res.status(502).json({
            ok: false,
            tokenObtained: false,
            firestoreRead: false,
            firestoreWrite: false,
            cleanupOk: false,
            stage: 'token_mint',
            code,
            googleMessage,
            checkedAt,
            serviceAccount,
          });
          return;
        }

        let readDocumentCount = 0;
        try {
          const docs = await fsListDocs<MembershipPlan>('membershipPlans', accessToken, 1);
          readDocumentCount = docs.length;
        } catch (err) {
          const details = extractFirestoreFailureDetails(err);
          lastFirestoreReadDiagnostic = {
            ok: false,
            checkedAt,
            stage: 'firestore_read',
            ...details,
          };
          lastFirestoreWriteDiagnostic = {
            ok: false,
            cleanupOk: false,
            checkedAt,
            stage: 'firestore_read',
            ...details,
          };
          res.status(502).json({
            ok: false,
            tokenObtained: true,
            firestoreRead: false,
            firestoreWrite: false,
            cleanupOk: false,
            stage: 'firestore_read',
            ...details,
            checkedAt,
            serviceAccount,
          });
          return;
        }

        const diagDocId = `diag_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
        let writeOk = false;
        let cleanupOk = false;
        let writeFailure: ReturnType<typeof extractFirestoreFailureDetails> | null = null;
        let cleanupFailure: ReturnType<typeof extractFirestoreFailureDetails> | null = null;

        try {
          await fsCommit(
            [
              {
                collection: '_diagnostics',
                docId: diagDocId,
                fields: {
                  kind: 'write_diagnostic',
                  ok: true,
                  source: 'preview_express',
                },
                serverTimestampFields: ['createdAt'],
                mustExist: false,
              },
            ],
            accessToken
          );
          writeOk = true;
        } catch (err) {
          writeFailure = extractFirestoreFailureDetails(err);
        } finally {
          if (writeOk) {
            try {
              await fsDeleteDoc('_diagnostics', diagDocId, accessToken);
              cleanupOk = true;
            } catch (err) {
              cleanupFailure = extractFirestoreFailureDetails(err);
            }
          }
        }

        if (!writeOk && writeFailure) {
          lastFirestoreWriteDiagnostic = {
            ok: false,
            readDocumentCount,
            cleanupOk: false,
            checkedAt,
            stage: 'firestore_write',
            ...writeFailure,
          };
          res.status(502).json({
            ok: false,
            tokenObtained: true,
            firestoreRead: true,
            firestoreWrite: false,
            cleanupOk: false,
            readDocumentCount,
            stage: 'firestore_write',
            ...writeFailure,
            checkedAt,
            serviceAccount,
          });
          return;
        }

        if (!cleanupOk && cleanupFailure) {
          lastFirestoreWriteDiagnostic = {
            ok: false,
            readDocumentCount,
            cleanupOk: false,
            checkedAt,
            stage: 'firestore_cleanup',
            ...cleanupFailure,
          };
          res.status(502).json({
            ok: false,
            tokenObtained: true,
            firestoreRead: true,
            firestoreWrite: true,
            cleanupOk: false,
            readDocumentCount,
            stage: 'firestore_cleanup',
            ...cleanupFailure,
            checkedAt,
            serviceAccount,
          });
          return;
        }

        lastFirestoreReadDiagnostic = {
          ok: true,
          checkedAt,
          documentCount: lastFirestoreReadDiagnostic?.documentCount ?? readDocumentCount,
        };
        lastFirestoreWriteDiagnostic = {
          ok: true,
          readDocumentCount,
          cleanupOk: true,
          checkedAt,
        };
        res.json({
          ok: true,
          tokenObtained: true,
          firestoreRead: true,
          firestoreWrite: true,
          cleanupOk: true,
          readDocumentCount,
          checkedAt,
          serviceAccount,
        });
      } catch (err) {
        const status = err instanceof HttpError ? err.status : 500;
        res.status(status).json({
          ok: false,
          error:
            err instanceof Error ? err.message : 'Unable to run Firestore write diagnostic.',
        });
      }
    }
  );

  app.get(
    '/api/admin/cfo/auto-approval',
    requireAuthMiddleware,
    async (req: Request, res: Response) => {
      try {
        const caller = (req as AuthedRequest).verifiedCaller!;
        const membership = await resolveCallerMembership(caller);
        if (!membership.isAdmin) {
          res.status(403).json({
            error: 'Only authorized administrators can view CFO Auto Approval settings.',
          });
          return;
        }

        const remoteDoc = await fsGetDoc<{
          id: string;
          enabled?: boolean;
          updatedBy?: string;
          updatedAt?: string;
        }>('adminSettings', CFO_AUTO_APPROVAL_DOC_ID, caller.idToken).catch(() => null);

        if (remoteDoc && typeof remoteDoc.enabled === 'boolean') {
          setSyncedCfoAutoApprovalEnabled(remoteDoc.enabled, {
            updatedBy: remoteDoc.updatedBy,
            updatedAt: typeof remoteDoc.updatedAt === 'string' ? remoteDoc.updatedAt : undefined,
          });
        }

        const effective = getEffectiveCfoAutoApprovalState();
        const readiness = resolveAutoApprovalReadiness();
        res.json({
          ok: true,
          enabled: effective.enabled,
          source: effective.source,
          updatedBy: effective.updatedBy || null,
          updatedAt: effective.updatedAt || null,
          persistedInFirestore: Boolean(remoteDoc),
          serverAutoWriteReady: readiness.serverAutoWriteReady,
          blocker: readiness.blocker,
          firestoreReadDiagnostic: lastFirestoreReadDiagnostic,
          firestoreWriteDiagnostic: lastFirestoreWriteDiagnostic,
        });
      } catch (err) {
        const status = err instanceof HttpError ? err.status : 500;
        res.status(status).json({
          error:
            err instanceof Error ? err.message : 'Unable to load CFO Auto Approval settings.',
        });
      }
    }
  );

  app.put(
    '/api/admin/cfo/auto-approval',
    requireAuthMiddleware,
    async (req: Request, res: Response) => {
      try {
        const caller = (req as AuthedRequest).verifiedCaller!;
        const membership = await resolveCallerMembership(caller);
        if (!membership.isAdmin) {
          res.status(403).json({
            error: 'Only authorized administrators can update CFO Auto Approval settings.',
          });
          return;
        }

        const body = (req.body || {}) as Record<string, unknown>;
        if (typeof body.enabled !== 'boolean') {
          res.status(400).json({ error: 'Boolean field "enabled" is required.' });
          return;
        }
        const enabled = body.enabled;

        const existingDoc = await fsGetDoc<{ id: string }>(
          'adminSettings',
          CFO_AUTO_APPROVAL_DOC_ID,
          caller.idToken
        ).catch(() => null);

        await fsCommit(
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
        setSyncedCfoAutoApprovalEnabled(enabled, {
          updatedBy: caller.uid,
          updatedAt,
        });

        const readiness = resolveAutoApprovalReadiness();
        res.json({
          ok: true,
          enabled,
          source: 'firestore_synced',
          updatedBy: caller.uid,
          updatedAt,
          persistedInFirestore: true,
          serverAutoWriteReady: readiness.serverAutoWriteReady,
          blocker: readiness.blocker,
          firestoreReadDiagnostic: lastFirestoreReadDiagnostic,
          firestoreWriteDiagnostic: lastFirestoreWriteDiagnostic,
        });
      } catch (err) {
        const status = err instanceof HttpError ? err.status : 500;
        res.status(status).json({
          error:
            err instanceof Error ? err.message : 'Unable to save CFO Auto Approval settings.',
        });
      }
    }
  );

  // Phase 4: Server-to-server CFO payment verification decision endpoint.
  // Supports both Web App and Telegram sources using HMAC-SHA256 authentication.
  // Preserves existing Pending + manual Admin Approve/Reject workflow when Auto Approval
  // is disabled or when unattended server-side Firestore access is unavailable.
  app.post('/api/cfo/auto-decision', async (req: Request, res: Response) => {
    try {
      const secret = (process.env.CFO_SHARED_SECRET || '').trim();
      if (!secret) {
        res.status(503).json({
          ok: false,
          approved: false,
          mode: 'manual_review',
          error: 'CFO_SHARED_SECRET is not configured.',
        });
        return;
      }

      const raw = (req.body || {}) as Record<string, unknown>;
      // Reject explicit unknown source before HMAC check
      if (raw.source !== 'web_app' && raw.source !== 'telegram') {
        res.status(400).json({
          ok: false,
          approved: false,
          mode: 'manual_review',
          error: 'Field "source" must be "web_app" or "telegram".',
        });
        return;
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

      const sigCheck = verifyCfoDecisionSignature(payload, secret);
      if (!sigCheck.ok) {
        res.status(sigCheck.httpStatus || 401).json({
          ok: false,
          approved: false,
          mode: 'manual_review',
          error: sigCheck.error || 'Unauthorized CFO decision request.',
        });
        return;
      }

      // Per Starter Tier Firebase restrictions (no IAM/billing for Admin SDK Firestore writes),
      // unattended server-side Firestore commits are unavailable; never fake an approval.
      const decisionResult = await processCfoAutoDecision(payload, {
        plans: DEFAULT_MEMBERSHIP_PLANS,
        isServerWriteAvailable: false,
      });

      const { httpStatus, ...responseBody } = decisionResult;
      res.status(httpStatus).json(responseBody);
    } catch (err) {
      console.warn('[cfo/auto-decision] Error', {
        message: err instanceof Error ? err.message.slice(0, 180) : 'Unexpected error',
      });
      res.status(500).json({
        ok: false,
        approved: false,
        mode: 'manual_review',
        error: 'Unable to process CFO auto-decision request.',
      });
    }
  });

  // Admin-only, idempotent migration endpoint to backfill membershipExpiresAtTs
  // from legacy ISO string membershipExpiresAt without overwriting valid Timestamp data.
  // Defaults to dryRun: true so accidental calls never mutate Firestore.
  app.post(
    '/api/admin/memberships/migrate-expiry-timestamps',
    requireAuthMiddleware,
    async (req: Request, res: Response) => {
      try {
        const caller = (req as AuthedRequest).verifiedCaller!;
        const membership = await resolveCallerMembership(caller);
        if (!membership.isAdmin) {
          res.status(403).json({ error: 'Administrator privileges required.' });
          return;
        }

        const body = (req.body || {}) as Record<string, unknown>;
        const dryRun = body.dryRun !== false;
        const rawUsers = await fsListAllRawDocs('users', caller.idToken);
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
              fields: {
                membershipExpiresAtTs: plan.date,
              },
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
              await fsCommit(batch, caller.idToken);
              migrated += batch.length;
            } catch (err) {
              errors.push({
                batchStart: i,
                message: err instanceof Error ? err.message.slice(0, 180) : 'Commit failed',
              });
            }
          }
        }

        res.json({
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
        const status = err instanceof HttpError ? err.status : 500;
        const message = err instanceof Error ? err.message : 'Unable to migrate expiry timestamps.';
        res.status(status).json({ error: message });
      }
    }
  );

  // Admin-only seed payload endpoint so paid lesson content stays out of client JS bundles
  app.get('/api/admin/seed-lessons', requireAuthMiddleware, async (req: Request, res: Response) => {
    try {
      const caller = (req as AuthedRequest).verifiedCaller!;
      const membership = await resolveCallerMembership(caller);
      if (!membership.isAdmin) {
        res.status(403).json({ error: 'Administrator privileges required.' });
        return;
      }
      res.json({ lessons: PROTECTED_DEFAULT_LESSONS });
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      const message = err instanceof Error ? err.message : 'Unable to load seed lessons.';
      res.status(status).json({ error: message });
    }
  });

  // Protected paid lessons list (strict server Firestore membership + module verification)
  app.get('/api/lessons', requireAuthMiddleware, async (req: Request, res: Response) => {
    try {
      const caller = (req as AuthedRequest).verifiedCaller!;
      const membership = await resolveCallerMembership(caller);
      if (!membership.hasLessonAccess) {
        res.status(403).json({
          error: membership.isExpired
            ? 'Your membership plan has expired. Please renew to continue.'
            : membership.membershipStatus === 'pending'
              ? 'Your payment is waiting for admin approval.'
              : membership.membershipStatus === 'rejected'
                ? 'Your payment was not approved. Please review and resubmit.'
                : 'Active Membership Required.',
          membershipStatus: membership.membershipStatus,
          isExpired: membership.isExpired,
        });
        return;
      }

      let remoteLessons: Lesson[] = [];
      try {
        remoteLessons = await fsListDocs<Lesson>('lessons', caller.idToken);
      } catch {
        remoteLessons = [];
      }

      const merged = mergeLessonsById(PROTECTED_DEFAULT_LESSONS, remoteLessons).filter(
        (l) =>
          (membership.isAdmin || membership.isTeacher || l.isPublished) &&
          (membership.canAccessModule(l.module) || l.isFreePreview)
      );
      res.json({
        lessons: merged.map((lesson) => signLessonForApprovedCaller(lesson, caller.uid)),
      });
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      const message = err instanceof Error ? err.message : 'Unable to load lessons.';
      res.status(status).json({ error: message });
    }
  });

  // Protected single lesson endpoint (never trusts browser-sent status)
  app.get('/api/lessons/:lessonId', requireAuthMiddleware, async (req: Request, res: Response) => {
    try {
      const caller = (req as AuthedRequest).verifiedCaller!;
      const lessonId = String(req.params.lessonId || '');
      if (!isValidFirestoreId(lessonId)) {
        res.status(400).json({ error: 'Invalid lesson ID.' });
        return;
      }

      const membership = await resolveCallerMembership(caller);

      let lesson: Lesson | null = null;
      if (membership.hasLessonAccess) {
        try {
          lesson = await fsGetDoc<Lesson>('lessons', lessonId, caller.idToken);
        } catch {
          lesson = null;
        }
        if (!lesson) {
          lesson = PROTECTED_DEFAULT_LESSONS.find((l) => l.id === lessonId) || null;
        }
        if (!lesson || (!lesson.isPublished && !membership.isAdmin && !membership.isTeacher)) {
          res.status(404).json({ error: 'Lesson not found.' });
          return;
        }
        if (!membership.canAccessModule(lesson.module) && !lesson.isFreePreview) {
          res.status(403).json({
            error: `Your current plan (${membership.activePlanName || 'Starter'}) does not include ${lesson.module} lessons. Upgrade your membership plan to unlock this module.`,
            membershipStatus: membership.membershipStatus,
            moduleRestricted: true,
          });
          return;
        }
        res.json({ lesson: signLessonForApprovedCaller(lesson, caller.uid) });
        return;
      }

      // Check explicitly flagged free previews only
      const defaultCandidate = PROTECTED_DEFAULT_LESSONS.find((l) => l.id === lessonId);
      if (defaultCandidate?.isFreePreview && defaultCandidate.isPublished) {
        res.json({ lesson: signLessonForApprovedCaller(defaultCandidate, caller.uid) });
        return;
      }

      res.status(403).json({
        error: membership.isExpired
          ? 'Your membership plan has expired. Please renew a membership plan to continue learning.'
          : membership.membershipStatus === 'pending'
            ? 'Your payment is waiting for admin approval.'
            : membership.membershipStatus === 'rejected'
              ? 'Your payment was rejected. Please contact support or resubmit.'
              : 'Active Membership Required.',
        membershipStatus: membership.membershipStatus,
        isExpired: membership.isExpired,
      });
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      const message = err instanceof Error ? err.message : 'Unable to load lesson.';
      res.status(status).json({ error: message });
    }
  });

  // Protected worksheet / PDF guide download endpoint
  app.get(
    '/api/lessons/:lessonId/worksheet',
    requireAuthMiddleware,
    async (req: Request, res: Response) => {
      try {
        const caller = (req as AuthedRequest).verifiedCaller!;
        const lessonId = String(req.params.lessonId || '');
        if (!isValidFirestoreId(lessonId)) {
          res.status(400).json({ error: 'Invalid lesson ID.' });
          return;
        }

        const membership = await resolveCallerMembership(caller);
        if (!membership.hasLessonAccess) {
          res.status(403).json({
            error: membership.isExpired
              ? 'Your membership plan has expired. Please renew to download worksheets.'
              : membership.membershipStatus === 'pending'
                ? 'Your payment is waiting for admin approval.'
                : 'Active Membership Required.',
            membershipStatus: membership.membershipStatus,
          });
          return;
        }

        let lesson: Lesson | null = null;
        try {
          lesson = await fsGetDoc<Lesson>('lessons', lessonId, caller.idToken);
        } catch {
          lesson = null;
        }
        if (!lesson) {
          lesson = PROTECTED_DEFAULT_LESSONS.find((l) => l.id === lessonId) || null;
        }
        if (!lesson) {
          res.status(404).json({ error: 'Lesson not found.' });
          return;
        }
        if (!membership.canAccessModule(lesson.module) && !lesson.isFreePreview) {
          res.status(403).json({
            error: `Your current plan does not include ${lesson.module} study materials.`,
          });
          return;
        }

        const textContent = buildWorksheetText(lesson);
        const safeFilename = `${lessonId.replace(/[^a-zA-Z0-9_-]/g, '_')}_study_guide.txt`;
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="${safeFilename}"`);
        res.setHeader('Cache-Control', 'private, no-store');
        res.send(textContent);
      } catch (err) {
        const status = err instanceof HttpError ? err.status : 500;
        const message = err instanceof Error ? err.message : 'Unable to download worksheet.';
        res.status(status).json({ error: message });
      }
    }
  );

  // Short-lived HMAC-signed private media endpoint (lesson video, audio, PDF worksheets)
  app.get('/api/media/access', async (req: Request, res: Response) => {
    const token = typeof req.query.token === 'string' ? req.query.token : '';
    const payload = verifySignedMediaToken(token);
    if (!payload) {
      res.status(403).json({ error: 'Missing, invalid, or expired signed media URL.' });
      return;
    }

    if (payload.provider === 'imagekit') {
      if (!isImageKitConfigured()) {
        res.status(503).json({
          error: 'ImageKit media storage is not configured on this server.',
        });
        return;
      }
      try {
        const signedUrl = getSignedImageKitUrl(payload.key, 900);
        res.setHeader('Cache-Control', 'private, no-store');
        res.redirect(302, signedUrl);
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Unable to generate signed media URL.',
        });
      }
      return;
    }

    if (payload.provider === 'r2') {
      if (!isR2Configured()) {
        res.status(503).json({
          error: 'Cloudflare R2 storage is temporarily disabled or not configured on this server.',
        });
        return;
      }
      const presigned = getR2SignedDownloadUrl(payload.key, 900);
      res.setHeader('Cache-Control', 'private, no-store');
      res.redirect(302, presigned);
      return;
    }

    const safeFile = resolvePrivateRelPath(payload.key);
    if (!safeFile || !fs.existsSync(safeFile)) {
      res.status(404).json({ error: 'Protected media asset not found.' });
      return;
    }

    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.sendFile(safeFile);
  });

  // Protected private lesson media direct route (requires approved Bearer token)
  app.get(
    '/api/private/lessons/:filename',
    requireAuthMiddleware,
    async (req: Request, res: Response) => {
      try {
        const caller = (req as AuthedRequest).verifiedCaller!;
        const membership = await resolveCallerMembership(caller);
        if (!membership.hasLessonAccess) {
          res.status(403).json({ error: 'Lifetime Membership approval required.' });
          return;
        }
        const safeFile = resolveSafePath(PRIVATE_LESSONS_DIR, String(req.params.filename || ''));
        if (!safeFile || !fs.existsSync(safeFile)) {
          res.status(404).json({ error: 'Lesson media file not found.' });
          return;
        }
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'private, no-store');
        res.sendFile(safeFile);
      } catch (err) {
        const status = err instanceof HttpError ? err.status : 500;
        res.status(status).json({ error: err instanceof Error ? err.message : 'Access denied.' });
      }
    }
  );

  // Protected private payment screenshot endpoint (Admin or owning student with exact current record match)
  app.get(
    '/api/private/payment-proofs/:filename',
    requireAuthMiddleware,
    async (req: Request, res: Response) => {
      try {
        const caller = (req as AuthedRequest).verifiedCaller!;
        const membership = await resolveCallerMembership(caller);
        const filename = String(req.params.filename || '');

        if (filename.startsWith('ik-')) {
          const decoded = safeDecodeSegment(filename.slice(3));
          const subId = decoded ? decoded.trim() : '';
          if (!subId || !isValidFirestoreId(subId)) {
            res.status(400).json({ error: 'Invalid payment proof reference.' });
            return;
          }
          const subDoc = await fsGetDoc<MembershipSubscription>(
            'membershipSubscriptions',
            subId,
            caller.idToken
          );
          if (!subDoc) {
            res.status(404).json({ error: 'Payment proof record not found.' });
            return;
          }
          if (!membership.isAdmin && subDoc.userId !== caller.uid) {
            res.status(403).json({
              error: 'Only administrators can inspect student payment screenshots.',
            });
            return;
          }
          const filePath = String(subDoc.screenshotStorageFilePath || '').trim();
          if (
            subDoc.screenshotStorageMode !== 'imagekit' ||
            !filePath ||
            !filePath.startsWith('/eclub4u/payment-proofs/') ||
            filePath.includes('..')
          ) {
            res.status(404).json({ error: 'Private ImageKit payment screenshot not found.' });
            return;
          }
          if (!isImageKitConfigured()) {
            res.status(503).json({
              error: 'ImageKit media storage is not configured on this server.',
            });
            return;
          }
          try {
            const signedUrl = getSignedImageKitUrl(filePath, 300);
            res.setHeader('Cache-Control', 'private, no-store');

            if (String(req.query.delivery || '').toLowerCase() === 'stream') {
              const upstream = await fetch(signedUrl, {
                signal: AbortSignal.timeout(15_000),
              });
              if (!upstream.ok) {
                res.status(upstream.status === 404 ? 404 : 502).json({
                  error:
                    upstream.status === 404
                      ? 'Private ImageKit payment screenshot not found.'
                      : 'Unable to load private ImageKit payment screenshot.',
                });
                return;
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
                res.status(502).json({ error: 'Screenshot exceeds maximum allowed preview size.' });
                return;
              }
              const bytes = Buffer.from(await upstream.arrayBuffer());
              if (bytes.length > 10 * 1024 * 1024) {
                res.status(502).json({ error: 'Screenshot exceeds maximum allowed preview size.' });
                return;
              }
              res.setHeader('Content-Type', safeContentType);
              res.setHeader('X-Content-Type-Options', 'nosniff');
              res.setHeader('Cache-Control', 'private, no-store');
              res.send(bytes);
              return;
            }

            res.redirect(302, signedUrl);
          } catch (signErr) {
            console.error('[private/payment-proofs] ImageKit signing failed', {
              subscriptionId: subId,
              reason: sanitizeImageKitError(signErr),
            });
            res.status(502).json({ error: 'Unable to sign private ImageKit screenshot URL.' });
          }
          return;
        }

        if (filename.startsWith('r2sub-')) {
          const decoded = safeDecodeSegment(filename.slice(6));
          const subId = decoded ? decoded.trim() : '';
          if (!subId || !isValidFirestoreId(subId)) {
            res.status(400).json({ error: 'Invalid payment proof reference.' });
            return;
          }
          const subDoc = await fsGetDoc<MembershipSubscription>(
            'membershipSubscriptions',
            subId,
            caller.idToken
          );
          if (!subDoc) {
            res.status(404).json({ error: 'Payment proof record not found.' });
            return;
          }
          if (!membership.isAdmin && subDoc.userId !== caller.uid) {
            res.status(403).json({
              error: 'Only administrators can inspect student payment screenshots.',
            });
            return;
          }
          const filePath = String(subDoc.screenshotStorageFilePath || '').trim();
          const seg = filePath.startsWith('payment-proofs/')
            ? sanitizeStrictSegment(filePath.slice('payment-proofs/'.length))
            : null;
          if (subDoc.screenshotStorageMode !== 'cloudflare-r2' || !seg) {
            res.status(404).json({ error: 'Private R2 payment screenshot not found.' });
            return;
          }
          if (!isR2Configured()) {
            res.status(503).json({
              error: 'Cloudflare R2 storage is temporarily disabled or not configured.',
            });
            return;
          }
          try {
            const signedUrl = getR2SignedDownloadUrl(`payment-proofs/${seg}`, 300);
            res.setHeader('Cache-Control', 'private, no-store');
            res.redirect(302, signedUrl);
          } catch (signErr) {
            console.error('[private/payment-proofs] R2 signing failed', {
              subscriptionId: subId,
              reason: sanitizeR2Error(signErr),
            });
            res.status(502).json({ error: 'Unable to sign private R2 screenshot URL.' });
          }
          return;
        }

        const isLegacyR2 = filename.startsWith('r2-');
        const decodedSegment = isLegacyR2
          ? safeDecodeSegment(filename.slice(3))
          : safeDecodeSegment(filename);
        if (decodedSegment === null) {
          res.status(400).json({ error: 'Invalid payment proof filename encoding.' });
          return;
        }
        const safeSeg = sanitizeStrictSegment(decodedSegment);
        if (!safeSeg) {
          res.status(400).json({ error: 'Invalid payment proof filename.' });
          return;
        }

        if (!membership.isAdmin) {
          const ownSubs = await fsQueryDocsByField<MembershipSubscription>(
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
            res.status(403).json({
              error: 'Only administrators can inspect student payment screenshots.',
            });
            return;
          }
        }

        if (isLegacyR2) {
          if (!isR2Configured()) {
            res.status(503).json({
              error: 'Cloudflare R2 storage is temporarily disabled or not configured.',
            });
            return;
          }
          try {
            const signedUrl = getR2SignedDownloadUrl(`payment-proofs/${safeSeg}`, 300);
            res.setHeader('Cache-Control', 'private, no-store');
            res.redirect(302, signedUrl);
          } catch (signErr) {
            console.error('[private/payment-proofs] Legacy R2 signing failed', {
              reason: sanitizeR2Error(signErr),
            });
            res.status(502).json({ error: 'Unable to sign private R2 screenshot URL.' });
          }
          return;
        }

        const safeFile = resolveSafePath(PRIVATE_PROOFS_DIR, safeSeg);
        if (!safeFile || !fs.existsSync(safeFile)) {
          res.status(404).json({ error: 'Payment proof image not found.' });
          return;
        }

        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'private, no-store');
        res.sendFile(safeFile);
      } catch (err) {
        const status = err instanceof HttpError ? err.status : 500;
        res.status(status).json({ error: err instanceof HttpError ? err.message : 'Access denied.' });
      }
    }
  );

  // Protected writing attachment endpoint (Teachers/Admins or approved owner)
  app.get(
    '/api/private/writing-attachments/:filename',
    requireAuthMiddleware,
    async (req: Request, res: Response) => {
      try {
        const caller = (req as AuthedRequest).verifiedCaller!;
        const membership = await resolveCallerMembership(caller);
        if (!membership.hasLessonAccess) {
          res.status(403).json({ error: 'Membership or instructor authorization required.' });
          return;
        }
        const filename = String(req.params.filename || '');
        const ownerPrefix = `${caller.uid.slice(0, 12)}-`;

        if (filename.startsWith('ik-')) {
          const decodedPath = safeDecodeSegment(filename.slice(3));
          if (
            !decodedPath ||
            decodedPath.includes('..') ||
            decodedPath.includes('\\') ||
            /^https?:\/\//i.test(decodedPath)
          ) {
            res.status(400).json({ error: 'Invalid ImageKit attachment path.' });
            return;
          }
          const normalizedPath = `/${decodedPath.replace(/^\/+/, '')}`;
          if (!normalizedPath.startsWith('/eclub4u/writing-attachments/')) {
            res.status(400).json({ error: 'Invalid writing attachment location.' });
            return;
          }
          const baseName = path.basename(normalizedPath);
          if (!sanitizeStrictSegment(baseName)) {
            res.status(400).json({ error: 'Invalid attachment filename.' });
            return;
          }
          if (!membership.isTeacher && !membership.isAdmin && !baseName.startsWith(ownerPrefix)) {
            res.status(403).json({ error: 'You may only access your own writing attachments.' });
            return;
          }
          if (!isImageKitConfigured()) {
            res.status(503).json({
              error: 'ImageKit storage is not configured on this server.',
            });
            return;
          }
          const delivery = String(req.query.delivery || '').trim().toLowerCase();
          if (delivery === 'stream') {
            try {
              const downloaded = await downloadPrivateImageKitFile(normalizedPath, {
                maxBytes: MAX_WRITING_ATTACHMENT_BYTES,
                timeoutMs: 25_000,
              });
              const safeDownloadName = baseName.replace(/[^a-zA-Z0-9._-]/g, '_') || 'attachment';
              res.setHeader('Content-Type', downloaded.contentType || 'application/octet-stream');
              res.setHeader('Content-Disposition', `attachment; filename="${safeDownloadName}"`);
              res.setHeader('X-Content-Type-Options', 'nosniff');
              res.setHeader('Cache-Control', 'private, no-store');
              res.send(downloaded.bytes);
            } catch (dlErr) {
              console.error('[private/writing-attachments] ImageKit stream failed', {
                reason: sanitizeImageKitError(dlErr),
              });
              res.status(502).json({ error: 'Unable to retrieve private attachment from ImageKit.' });
            }
            return;
          }
          try {
            const signedUrl = getSignedImageKitUrl(normalizedPath, 300);
            res.setHeader('Cache-Control', 'private, no-store');
            res.redirect(302, signedUrl);
          } catch (signErr) {
            console.error('[private/writing-attachments] ImageKit signing failed', {
              reason: sanitizeImageKitError(signErr),
            });
            res.status(502).json({ error: 'Unable to sign private attachment URL.' });
          }
          return;
        }

        if (
          !membership.isTeacher &&
          !membership.isAdmin &&
          !filename.startsWith(ownerPrefix) &&
          !filename.startsWith(`r2-${ownerPrefix}`)
        ) {
          res.status(403).json({ error: 'You may only access your own writing attachments.' });
          return;
        }

        if (filename.startsWith('r2-')) {
          const decoded = safeDecodeSegment(filename.slice(3));
          const safeSeg = decoded ? sanitizeStrictSegment(decoded) : null;
          if (!safeSeg) {
            res.status(400).json({ error: 'Invalid filename.' });
            return;
          }
          if (!isR2Configured()) {
            res.status(503).json({
              error: 'Cloudflare R2 storage is temporarily disabled or not configured.',
            });
            return;
          }
          try {
            const signedUrl = getR2SignedDownloadUrl(`writing-attachments/${safeSeg}`, 300);
            res.setHeader('Cache-Control', 'private, no-store');
            res.redirect(302, signedUrl);
          } catch (signErr) {
            console.error('[private/writing-attachments] R2 signing failed', {
              reason: sanitizeR2Error(signErr),
            });
            res.status(502).json({ error: 'Unable to sign private attachment URL.' });
          }
          return;
        }

        const safeFile = resolveSafePath(PRIVATE_WRITING_DIR, filename);
        if (!safeFile || !fs.existsSync(safeFile)) {
          res.status(404).json({ error: 'Attachment not found.' });
          return;
        }
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'private, no-store');
        res.sendFile(safeFile);
      } catch (err) {
        const status = err instanceof HttpError ? err.status : 500;
        res.status(status).json({ error: err instanceof HttpError ? err.message : 'Access denied.' });
      }
    }
  );

  // --- Writing Assignments Telegram Notifications (isolated from Payment Telegram) ---
  const writingTgInFlight = new Set<string>();
  const writingTgMemLogs = new Map<string, WritingTelegramLogRecord>();

  const persistWritingTgLogNode = async (record: WritingTelegramLogRecord) => {
    writingTgMemLogs.set(record.submissionId, record);
    if (!hasServiceAccountSecret()) return;
    try {
      const saToken = await mintServiceAccountFirestoreToken();
      if (!saToken) return;
      const fields: Record<string, unknown> = {
        id: record.submissionId,
        submissionId: record.submissionId,
        studentId: record.studentId.slice(0, 128),
        studentName: record.studentName.slice(0, 120),
        lessonTitle: record.lessonTitle.slice(0, 200),
        status: record.status,
        textStatus: record.textStatus,
        attachmentStatus: record.attachmentStatus,
        messageIds: record.messageIds.slice(0, 20),
        attemptCount: record.attemptCount,
      };
      if (record.attachmentFilename) fields.attachmentFilename = record.attachmentFilename.slice(0, 255);
      if (record.attachmentMessageId) fields.attachmentMessageId = record.attachmentMessageId.slice(0, 64);
      if (record.lastError) fields.lastError = record.lastError.slice(0, 400);
      if (record.attachmentError) fields.attachmentError = record.attachmentError.slice(0, 400);
      if (record.sentAt) fields.sentAt = record.sentAt.slice(0, 64);
      await fsCommit(
        [
          {
            collection: 'writingTelegramLogs',
            docId: record.submissionId,
            fields,
            serverTimestampFields: record.createdAt ? ['updatedAt'] : ['createdAt', 'updatedAt'],
          },
        ],
        saToken
      );
    } catch (err) {
      console.error('[writing-telegram] Failed to write Firestore log', {
        submissionId: record.submissionId,
        reason: err instanceof Error ? err.message.slice(0, 160) : 'Firestore write error',
      });
    }
  };

  const deliverWritingTelegramNode = async (
    submission: WritingSubmissionForTelegram,
    appUrl: string
  ) => {
    const submissionId = submission.id.trim();
    if (writingTgInFlight.has(submissionId)) {
      return {
        ok: false,
        status: 'locked' as const,
        duplicatePrevented: true,
        log: writingTgMemLogs.get(submissionId),
        error: 'A Telegram delivery attempt for this submission is already in progress.',
      };
    }

    writingTgInFlight.add(submissionId);
    const hasAttachment = Boolean(submission.attachmentUrl && submission.attachmentUrl.trim());
    const nowIso = new Date().toISOString();

    try {
      let existing: WritingTelegramLogRecord | null = writingTgMemLogs.get(submissionId) || null;
      if (!existing && hasServiceAccountSecret()) {
        try {
          const saToken = await mintServiceAccountFirestoreToken();
          if (saToken) {
            existing = await fsGetDoc<WritingTelegramLogRecord>(
              'writingTelegramLogs',
              submissionId,
              saToken
            );
          }
        } catch {
          existing = null;
        }
      }

      if (
        existing &&
        existing.status === 'sent' &&
        existing.textStatus === 'sent' &&
        (!hasAttachment || existing.attachmentStatus === 'sent')
      ) {
        return { ok: true, status: 'already_sent' as const, duplicatePrevented: true, log: existing };
      }

      const baseLog: WritingTelegramLogRecord = {
        id: submissionId,
        submissionId,
        studentId: submission.studentId,
        studentName: submission.studentName.slice(0, 120),
        lessonTitle: submission.lessonTitle.slice(0, 200),
        status: 'sending',
        textStatus: existing?.textStatus === 'sent' ? 'sent' : 'pending',
        attachmentStatus: !hasAttachment
          ? 'none'
          : existing?.attachmentStatus === 'sent'
            ? 'sent'
            : 'pending',
        ...(submission.attachmentFilename
          ? { attachmentFilename: submission.attachmentFilename.slice(0, 255) }
          : {}),
        messageIds: Array.isArray(existing?.messageIds) ? [...existing.messageIds] : [],
        ...(existing?.attachmentMessageId ? { attachmentMessageId: existing.attachmentMessageId } : {}),
        attemptCount: (existing?.attemptCount || 0) + 1,
        createdAt: existing?.createdAt || nowIso,
        updatedAt: nowIso,
      };

      const cfg = resolveWritingTelegramConfig(
        process.env.TELEGRAM_BOT_TOKEN,
        process.env.TELEGRAM_WRITING_GROUP_ID
      );
      if (!cfg.configured) {
        const failedLog: WritingTelegramLogRecord = {
          ...baseLog,
          status: 'failed',
          textStatus: baseLog.textStatus === 'sent' ? 'sent' : 'failed',
          attachmentStatus:
            hasAttachment && baseLog.attachmentStatus !== 'sent' ? 'failed' : baseLog.attachmentStatus,
          lastError: cfg.configError || 'Writing Telegram group is not configured.',
          updatedAt: new Date().toISOString(),
        };
        await persistWritingTgLogNode(failedLog);
        return { ok: false, status: 'failed' as const, log: failedLog, error: failedLog.lastError };
      }

      if (baseLog.textStatus !== 'sent') {
        const textRes = await sendWritingTextMessagesToTelegram({
          botToken: cfg.botToken,
          chatId: cfg.chatId,
          messages: buildWritingTelegramMessages(submission),
        });
        if (!textRes.ok) {
          const safeErr = sanitizeWritingTelegramError(
            textRes.error || 'Failed to send writing notification.',
            cfg.botToken,
            cfg.chatId
          );
          const failedLog: WritingTelegramLogRecord = {
            ...baseLog,
            status: 'failed',
            textStatus: 'failed',
            messageIds: [...baseLog.messageIds, ...textRes.messageIds],
            lastError: safeErr,
            updatedAt: new Date().toISOString(),
          };
          await persistWritingTgLogNode(failedLog);
          return { ok: false, status: 'failed' as const, log: failedLog, error: safeErr };
        }
        baseLog.textStatus = 'sent';
        baseLog.messageIds = [...baseLog.messageIds, ...textRes.messageIds];
        baseLog.lastError = undefined;
      }

      if (hasAttachment && baseLog.attachmentStatus !== 'sent') {
        let attachmentFailureReason = '';
        const pathCheck = extractPrivateImageKitWritingPath(
          submission.attachmentUrl,
          submission.studentId
        );
        if (!pathCheck.ok) {
          attachmentFailureReason = pathCheck.error;
        } else if (!isImageKitConfigured()) {
          attachmentFailureReason = 'ImageKit storage is not configured on the server.';
        } else {
          try {
            const downloaded = await downloadPrivateImageKitFile(pathCheck.normalizedPath, {
              maxBytes: MAX_WRITING_ATTACHMENT_BYTES,
              timeoutMs: 25_000,
            });
            const sendAttRes = await sendWritingAttachmentBufferToTelegram({
              botToken: cfg.botToken,
              chatId: cfg.chatId,
              bytes: new Uint8Array(downloaded.bytes),
              filename: submission.attachmentFilename || pathCheck.baseName,
              mimeType: submission.attachmentMimeType || downloaded.contentType,
              submissionId,
              studentName: submission.studentName,
            });
            if (sendAttRes.ok) {
              baseLog.attachmentStatus = 'sent';
              if (sendAttRes.messageId) baseLog.attachmentMessageId = sendAttRes.messageId;
              baseLog.attachmentError = undefined;
            } else {
              attachmentFailureReason = sendAttRes.error || 'Telegram attachment upload failed.';
            }
          } catch (err) {
            attachmentFailureReason = `Could not retrieve private attachment: ${sanitizeImageKitError(err)}`;
          }
        }

        if (attachmentFailureReason) {
          const safeAttErr = sanitizeWritingTelegramError(
            attachmentFailureReason,
            cfg.botToken,
            cfg.chatId
          );
          baseLog.attachmentStatus = 'failed';
          baseLog.attachmentError = safeAttErr;
          baseLog.lastError = safeAttErr;
          await sendWritingAttachmentFallbackNoticeToTelegram({
            botToken: cfg.botToken,
            chatId: cfg.chatId,
            submissionId,
            studentName: submission.studentName,
            filename: submission.attachmentFilename,
            reason: safeAttErr,
            appUrl,
          }).catch(() => {});
        }
      }

      const finalStatus: 'sent' | 'partial' =
        hasAttachment && baseLog.attachmentStatus !== 'sent' ? 'partial' : 'sent';
      const finalLog: WritingTelegramLogRecord = {
        ...baseLog,
        status: finalStatus,
        ...(finalStatus === 'sent' ? { sentAt: new Date().toISOString() } : {}),
        updatedAt: new Date().toISOString(),
      };
      await persistWritingTgLogNode(finalLog);
      return {
        ok: finalStatus === 'sent',
        status: finalStatus,
        log: finalLog,
        ...(finalStatus !== 'sent' && finalLog.attachmentError ? { error: finalLog.attachmentError } : {}),
      };
    } finally {
      writingTgInFlight.delete(submissionId);
    }
  };
  app.post('/api/writing/notify-telegram', requireAuthMiddleware, async (req: Request, res: Response) => {
    try {
      const caller = (req as AuthedRequest).verifiedCaller!;
      const submissionId = typeof req.body?.submissionId === 'string' ? req.body.submissionId.trim() : '';
      if (!submissionId || !/^[a-zA-Z0-9_-]{1,128}$/.test(submissionId)) {
        res.status(400).json({ error: 'A valid submissionId is required.' });
        return;
      }
      const submission = await fsGetDoc<WritingSubmissionForTelegram>(
        'writingSubmissions',
        submissionId,
        caller.idToken
      );
      if (!submission) {
        res.status(404).json({ error: 'Writing submission not found.' });
        return;
      }
      const membership = await resolveCallerMembership(caller);
      if (submission.studentId !== caller.uid && !membership.isTeacher && !membership.isAdmin) {
        res.status(403).json({ error: 'You are not authorized to notify for this submission.' });
        return;
      }
      if (submission.status !== 'submitted') {
        res.json({ ok: false, skipped: true, reason: 'Only submitted assignments trigger Telegram notifications.' });
        return;
      }
      const outcome = await deliverWritingTelegramNode(
        { ...submission, id: submission.id || submissionId },
        resolveAppBaseUrl(req)
      );
      res.status(outcome.status === 'locked' ? 409 : 200).json({
        ok: outcome.ok,
        status: outcome.status,
        duplicatePrevented: Boolean(outcome.duplicatePrevented),
        textStatus: outcome.log?.textStatus,
        attachmentStatus: outcome.log?.attachmentStatus,
        ...(outcome.error ? { error: outcome.error } : {}),
      });
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      res.status(status).json({ error: err instanceof HttpError ? err.message : 'Unable to send writing Telegram notification.' });
    }
  });

  app.get('/api/admin/writing/telegram-status', requireAuthMiddleware, async (req: Request, res: Response) => {
    try {
      const caller = (req as AuthedRequest).verifiedCaller!;
      const membership = await resolveCallerMembership(caller);
      if (!membership.isTeacher && !membership.isAdmin) {
        res.status(403).json({ error: 'Instructor or administrator access required.' });
        return;
      }
      res.json(
        getPublicWritingTelegramStatus(
          process.env.TELEGRAM_BOT_TOKEN,
          process.env.TELEGRAM_WRITING_GROUP_ID
        )
      );
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      res.status(status).json({ error: err instanceof HttpError ? err.message : 'Unable to load Writing Telegram status.' });
    }
  });

  app.get('/api/admin/writing/telegram-logs', requireAuthMiddleware, async (req: Request, res: Response) => {
    try {
      const caller = (req as AuthedRequest).verifiedCaller!;
      const membership = await resolveCallerMembership(caller);
      if (!membership.isTeacher && !membership.isAdmin) {
        res.status(403).json({ error: 'Instructor or administrator access required.' });
        return;
      }
      const merged = new Map<string, WritingTelegramLogRecord>();
      const fsLogs = await fsListDocs<WritingTelegramLogRecord>('writingTelegramLogs', caller.idToken, 50).catch(() => []);
      for (const item of fsLogs) {
        if (item?.submissionId) merged.set(item.submissionId, item);
      }
      for (const item of writingTgMemLogs.values()) {
        if (!merged.has(item.submissionId)) merged.set(item.submissionId, item);
      }
      const logs = Array.from(merged.values())
        .sort((a, b) => Date.parse(b.updatedAt || '') - Date.parse(a.updatedAt || ''))
        .slice(0, 50);
      res.json({ logs });
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      res.status(status).json({ error: err instanceof HttpError ? err.message : 'Unable to load Writing Telegram logs.' });
    }
  });

  app.post('/api/admin/writing/telegram-retry', requireAuthMiddleware, async (req: Request, res: Response) => {
    try {
      const caller = (req as AuthedRequest).verifiedCaller!;
      const membership = await resolveCallerMembership(caller);
      if (!membership.isTeacher && !membership.isAdmin) {
        res.status(403).json({ error: 'Instructor or administrator access required.' });
        return;
      }
      const submissionId = typeof req.body?.submissionId === 'string' ? req.body.submissionId.trim() : '';
      if (!submissionId || !/^[a-zA-Z0-9_-]{1,128}$/.test(submissionId)) {
        res.status(400).json({ error: 'A valid submissionId is required.' });
        return;
      }
      const submission = await fsGetDoc<WritingSubmissionForTelegram>(
        'writingSubmissions',
        submissionId,
        caller.idToken
      );
      if (!submission) {
        res.status(404).json({ error: 'Writing submission not found.' });
        return;
      }
      const outcome = await deliverWritingTelegramNode(
        { ...submission, id: submission.id || submissionId },
        resolveAppBaseUrl(req)
      );
      res.status(outcome.status === 'locked' ? 409 : 200).json({
        ok: outcome.ok,
        status: outcome.status,
        duplicatePrevented: Boolean(outcome.duplicatePrevented),
        log: outcome.log,
        ...(outcome.error ? { error: outcome.error } : {}),
      });
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      res.status(status).json({ error: err instanceof HttpError ? err.message : 'Unable to retry Writing Telegram notification.' });
    }
  });

  app.post('/api/writing/notify-feedback', requireAuthMiddleware, async (req: Request, res: Response) => {
    try {
      const caller = (req as AuthedRequest).verifiedCaller!;
      const membership = await resolveCallerMembership(caller);
      if (!membership.isTeacher && !membership.isAdmin) {
        res.status(403).json({
          error: 'Only authorized teachers or administrators can send feedback notifications.',
        });
        return;
      }

      const submissionId = typeof req.body?.submissionId === 'string' ? req.body.submissionId.trim() : '';
      if (!submissionId || !/^[a-zA-Z0-9_-]{1,128}$/.test(submissionId)) {
        res.status(400).json({ error: 'A valid submissionId is required.' });
        return;
      }

      const submission = await fsGetDoc<{
        id?: string;
        studentId?: string;
        lessonId?: string;
        lessonTitle?: string;
        status?: string;
      }>('writingSubmissions', submissionId, caller.idToken);
      if (!submission) {
        res.status(404).json({ error: 'Writing submission not found.' });
        return;
      }

      if (submission.status !== 'reviewed' && submission.status !== 'needs_revision') {
        res.json({
          ok: false,
          skipped: true,
          reason: 'Feedback has not been saved as reviewed or needs_revision yet.',
        });
        return;
      }

      const studentId = typeof submission.studentId === 'string' ? submission.studentId.trim() : '';
      if (!studentId || !/^[a-zA-Z0-9_-]{1,128}$/.test(studentId)) {
        res.status(400).json({ error: 'Submission is missing a valid studentId.' });
        return;
      }

      const safeSubSlug = submissionId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48);
      const campaignId = `wfb_${safeSubSlug}_${submission.status}`.slice(0, 64);
      const inAppNotificationId = `notif_${campaignId}`;
      const saToken = await mintServiceAccountFirestoreToken().catch(() => null);
      const writeToken = saToken || caller.idToken;

      const existing = await fsGetDoc<{ id: string }>(
        'notifications',
        inAppNotificationId,
        writeToken
      ).catch(() => null);
      if (existing) {
        res.json({
          ok: true,
          alreadySent: true,
          inAppCreated: false,
          inAppNotificationId,
          pushSentCount: 0,
          pushTargetedCount: 0,
          pushFailedCount: 0,
          pushExpiredCount: 0,
          pushCampaignRecorded: false,
          pushCampaignId: campaignId,
          pushSkippedReason: 'duplicate_notification_doc',
        });
        return;
      }

      const safeTitle = (submission.lessonTitle || 'Writing Assignment')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 100) || 'Writing Assignment';
      const actionRoute =
        submission.lessonId && /^[a-zA-Z0-9_-]{1,128}$/.test(submission.lessonId)
          ? `/writing/${submission.lessonId}`
          : '/writing';
      const isRevision = submission.status === 'needs_revision';

      await fsCommit(
        [
          {
            collection: 'notifications',
            docId: inAppNotificationId,
            fields: {
              id: inAppNotificationId,
              type: 'announcement',
              title: isRevision ? 'Revision Requested on Writing' : 'Writing Feedback Ready',
              message: isRevision
                ? `Your teacher left feedback requesting a revision for "${safeTitle}". Open to view comments.`
                : `Teacher feedback is now available for "${safeTitle}". Open to view your score and comments.`,
              targetType: 'user',
              targetUserId: studentId,
              actionRoute,
              createdBy: (caller.email || caller.uid).slice(0, 128),
            },
            serverTimestampFields: ['createdAt'],
          },
        ],
        writeToken
      );

      res.json({
        ok: true,
        alreadySent: false,
        inAppCreated: true,
        inAppNotificationId,
        pushSentCount: 0,
        pushTargetedCount: 0,
        pushFailedCount: 0,
        pushExpiredCount: 0,
        pushCampaignRecorded: false,
        pushCampaignId: campaignId,
        pushSkippedReason: 'preview_in_app_only',
      });
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      res.status(status).json({
        error: err instanceof HttpError ? err.message : 'Unable to send writing feedback notification.',
      });
    }
  });

  app.get(
    '/api/admin/sheets/status',
    requireAuthMiddleware,
    async (req: Request, res: Response) => {
      try {
        const caller = (req as AuthedRequest).verifiedCaller!;
        const membership = await resolveCallerMembership(caller);
        if (!membership.isAdmin) {
          res.status(403).json({
            error: 'Only authorized administrators can view Google Sheets sync status.',
          });
          return;
        }
        const spreadsheetId =
          (process.env.GOOGLE_SHEETS_SPREADSHEET_ID || '').trim() ||
          DEFAULT_GOOGLE_SHEETS_SPREADSHEET_ID;
        const rawSa = (process.env.GOOGLE_SHEETS_SERVICE_ACCOUNT_JSON || '').trim();
        let validJson = false;
        let hasClientEmail = false;
        let hasPrivateKey = false;
        if (rawSa) {
          try {
            const parsed = JSON.parse(rawSa) as {
              client_email?: unknown;
              private_key?: unknown;
            };
            validJson = true;
            hasClientEmail =
              typeof parsed.client_email === 'string' && parsed.client_email.includes('@');
            hasPrivateKey =
              typeof parsed.private_key === 'string' &&
              parsed.private_key.includes('PRIVATE KEY');
          } catch {
            validJson = false;
          }
        }
        const configured = Boolean(rawSa && validJson && hasClientEmail && hasPrivateKey);
        const syncEnabled =
          configured &&
          (process.env.GOOGLE_SHEETS_SYNC_ENABLED || '').trim().toLowerCase() !== 'false';
        res.json({
          ok: true,
          config: {
            configured,
            syncEnabled,
            spreadsheetId,
            usingDedicatedSecret: configured,
            validJson,
            hasClientEmail,
            hasPrivateKey,
            scope: GOOGLE_SHEETS_API_SCOPE,
            missingSecrets: configured ? [] : ['GOOGLE_SHEETS_SERVICE_ACCOUNT_JSON'],
          },
          outbox: {
            counts: { pending: 0, processing: 0, retry: 0, completed: 0, dead_letter: 0 },
            recent: [],
            backfillState: null,
          },
          setupSteps: [
            'Durable Google Sheets sync outbox runs on the Cloudflare API Worker (english-paradise-api).',
            `Share spreadsheet ${spreadsheetId} with the Google Service Account email as Editor.`,
            'Configure Worker secret GOOGLE_SHEETS_SERVICE_ACCOUNT_JSON via wrangler secret put.',
          ],
        });
      } catch (err) {
        const status = err instanceof HttpError ? err.status : 500;
        res.status(status).json({
          error:
            err instanceof Error ? err.message : 'Unable to load Google Sheets status.',
        });
      }
    }
  );

  registerExpressAdvertisementRoutes(app);

  // Authenticated self-only customer display name update (Preview server mirror)
  app.post('/api/profile/display-name', async (req: Request, res: Response) => {
    try {
      const caller = await verifyBearerRequest(req);
      const rawBody = (req.body || {}) as Record<string, unknown>;
      const bodyUid =
        typeof rawBody.uid === 'string' && rawBody.uid.trim() ? rawBody.uid.trim() : '';
      const bodyUserId =
        typeof rawBody.userId === 'string' && rawBody.userId.trim() ? rawBody.userId.trim() : '';
      if ((bodyUid && bodyUid !== caller.uid) || (bodyUserId && bodyUserId !== caller.uid)) {
        res.status(403).json({ error: 'You are only allowed to update your own display name.' });
        return;
      }

      const validation = validateCustomerDisplayName(rawBody.displayName);
      if (!validation.ok) {
        res.status(400).json({ error: validation.error });
        return;
      }

      const existing = await fsGetDoc<{ displayName?: string }>(
        'users',
        caller.uid,
        caller.idToken
      );
      if (!existing) {
        res.status(404).json({ error: 'Your user profile could not be found.' });
        return;
      }

      await fsCommit(
        [
          {
            collection: 'users',
            docId: caller.uid,
            fields: { displayName: validation.value },
            updateMaskPaths: ['displayName'],
            serverTimestampFields: ['updatedAt'],
            mustExist: true,
          },
        ],
        caller.idToken
      );

      res.json({
        ok: true,
        uid: caller.uid,
        displayName: validation.value,
        previousDisplayName: (existing.displayName || '').trim(),
        updatedAt: new Date().toISOString(),
        sheetsSync: {
          status: 'pending',
          displayName: validation.value,
          updatedAt: new Date().toISOString(),
          message:
            'Your name was saved to your account. Live Google Sheets sync runs on the Cloudflare API Worker.',
        },
      });
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      res.status(status).json({
        error: err instanceof Error ? err.message : 'Unable to update your display name.',
      });
    }
  });

  app.get('/api/profile/display-name/sync-status', async (req: Request, res: Response) => {
    try {
      await verifyBearerRequest(req);
      res.json({ ok: true, sheetsSync: null });
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      res.status(status).json({
        error: err instanceof Error ? err.message : 'Unable to load spreadsheet sync status.',
      });
    }
  });

  app.post('/api/profile/display-name/retry-sync', async (req: Request, res: Response) => {
    try {
      const caller = await verifyBearerRequest(req);
      const rawBody = (req.body || {}) as Record<string, unknown>;
      const bodyUid =
        typeof rawBody.uid === 'string' && rawBody.uid.trim() ? rawBody.uid.trim() : '';
      const bodyUserId =
        typeof rawBody.userId === 'string' && rawBody.userId.trim() ? rawBody.userId.trim() : '';
      if ((bodyUid && bodyUid !== caller.uid) || (bodyUserId && bodyUserId !== caller.uid)) {
        res.status(403).json({ error: 'You are only allowed to retry sync for your own account.' });
        return;
      }
      const existing = await fsGetDoc<{ displayName?: string }>(
        'users',
        caller.uid,
        caller.idToken
      );
      if (!existing) {
        res.status(404).json({ error: 'Your user profile could not be found.' });
        return;
      }
      const latestName = String(existing.displayName || '').trim();
      res.json({
        ok: true,
        displayName: latestName,
        sheetsSync: {
          status: 'pending',
          displayName: latestName,
          updatedAt: new Date().toISOString(),
          message:
            'Your name is saved. Live Google Sheets sync runs on the Cloudflare API Worker.',
        },
      });
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      res.status(status).json({
        error: err instanceof Error ? err.message : 'Unable to retry spreadsheet sync.',
      });
    }
  });

  app.all('/api/*', (req: Request, res: Response) => {
    res.status(404).json({
      error: `API route not found on preview server: ${req.method} ${req.path}`,
    });
  });

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const status = err instanceof HttpError ? err.status : 400;
    const message = err instanceof Error ? err.message : 'Request failed';
    res.status(status).json({ error: message });
  });

  const isProd = process.env.NODE_ENV === 'production';

  if (!IS_VERCEL) {
    if (isProd) {
      const distDir = path.resolve(ROOT_DIR, 'dist');
      app.use(express.static(distDir));
      app.get('*', (_req: Request, res: Response) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    } else {
      const { createServer: createViteServer } = await import('vite');
      const vite = await createViteServer({
        server: { middlewareMode: true },
        appType: 'spa',
      });
      app.use(vite.middlewares);
    }
  }

  return app;
  })();
  return cachedAppPromise;
}

if (!IS_VERCEL) {
  createServerApp()
    .then((app) => {
      app.listen(PORT, '0.0.0.0', () => {
        console.log(`English Paradise server running on http://localhost:${PORT}`);
      });
    })
    .catch((err) => {
      console.error('Failed to start server:', err);
      process.exit(1);
    });
}
