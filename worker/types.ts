import type {
  DurableObjectNamespace,
  R2Bucket,
} from '@cloudflare/workers-types';

/**
 * Strongly typed Cloudflare Worker bindings and environment variables.
 * Non-secret values live in `wrangler.jsonc` `vars`.
 * Sensitive credentials MUST be provisioned via `wrangler secret put <NAME>`.
 */
export interface WorkerEnv {
  // Bindings
  CFO_STATE: DurableObjectNamespace;
  MEDIA_BUCKET?: R2Bucket;

  // Non-secret Firebase & App vars
  FIREBASE_PROJECT_ID?: string;
  FIREBASE_FIRESTORE_DATABASE_ID?: string;
  FIREBASE_STORAGE_BUCKET?: string;
  ADMIN_EMAIL?: string;
  ADMIN_NOTIFICATION_EMAIL?: string;
  APP_URL?: string;
  API_PUBLIC_BASE_URL?: string;
  ALLOWED_ORIGINS?: string;

  // Secret: Optional Firebase Service Account JSON (for unattended Firestore REST writes once Blaze/IAM is enabled)
  FIREBASE_SERVICE_ACCOUNT_JSON?: string;

  // Secret: HMAC signing key for short-lived private media URLs
  MEDIA_SIGNING_SECRET?: string;

  // Telegram Bot API (Secrets)
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_GROUP_ID?: string;
  TELEGRAM_CHAT_ID?: string;
  TELEGRAM_WRITING_GROUP_ID?: string;

  // External Telegram AI Writing Coach Worker Bridge (server-to-server secrets/vars)
  WRITING_COACH_WORKER_URL?: string;
  WRITING_COACH_SHARED_SECRET?: string;

  // CFO Google Apps Script & Auto Approval
    // Android KPay Notification Listener authentication
  PAYMENT_LISTENER_SECRET?: string;
  CFO_APPS_SCRIPT_URL?: string;
  CFO_SHARED_SECRET?: string;
  CFO_AUTO_APPROVAL_ENABLED?: string;
  CFO_EXPECTED_RECEIVER_NAME?: string;
  CFO_EXPECTED_RECEIVER_PHONE?: string;

  // Direct Google Sheets API v4 Sync (Service Account JSON MUST live in Worker secret)
  GOOGLE_SHEETS_SPREADSHEET_ID?: string;
  GOOGLE_SHEETS_SERVICE_ACCOUNT_JSON?: string;
  GOOGLE_SHEETS_SYNC_ENABLED?: string;

  // Gmail OAuth 2.0 (Secrets)
  GMAIL_CLIENT_ID?: string;
  GMAIL_CLIENT_SECRET?: string;
  GMAIL_REDIRECT_URI?: string;
  GMAIL_REFRESH_TOKEN?: string;

  // ImageKit (Secrets)
  IMAGEKIT_URL_ENDPOINT?: string;
  IMAGEKIT_PUBLIC_KEY?: string;
  IMAGEKIT_PRIVATE_KEY?: string;
  // Gemini OCR (Secret)
  GEMINI_API_KEY?: string;
  GEMINI_API_KEYS?: string;
  GEMINI_OCR_AUTO_APPROVAL_ENABLED?: string;
  GEMINI_OCR_MODEL?: string;
  // Website AI Writing Evaluation (uses mandatory gemini-3.5-flash-lite)
  GEMINI_WRITING_MODEL?: string;
  WRITING_AI_DAILY_LIMIT?: string;
  // Payment AI Retry Queue configuration (optional non-secret vars)
  PAYMENT_AI_RETRY_BACKOFF_MS?: string;
  PAYMENT_AI_QUOTA_RETRY_MS?: string;
  PAYMENT_AI_MAX_RETRIES?: string;
  PAYMENT_AI_STUCK_LEASE_MS?: string;
  // Optional external S3-compatible R2 credentials (used for presigned redirect URLs when set)
  R2_ENABLED?: string;
  R2_ACCOUNT_ID?: string;
  R2_ACCESS_KEY_ID?: string;
  R2_SECRET_ACCESS_KEY?: string;
  R2_BUCKET_NAME?: string;

  // Web Push VAPID credentials (Secrets — private key MUST stay exclusively in Worker secrets)
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?: string;
}

export class HttpError extends Error {
  status: number;
  code?: string;
  constructor(status: number, message: string, code?: string) {
    super(message);
    this.status = status;
    if (code) this.code = code;
  }
}

export interface VerifiedFirebaseCaller {
  uid: string;
  email: string;
  emailVerified: boolean;
  signInProvider: string;
  deviceSessionId?: string;
  deviceAuthProvider?: string;
  name: string;
  idToken: string;
}

export interface StoredAdminEmailConfig {
  notificationEmail: string;
  enabled: boolean;
  updatedAt: string;
  updatedBy?: string;
}

export interface ServerGmailTokenStore {
  accessToken: string;
  refreshToken?: string;
  expiresAt: number;
  scope?: string;
  connectedEmail?: string;
  connectedByUid?: string;
  connectedAt?: string;
  tokenExpired?: boolean;
  lastRefreshError?: string;
  lastRefreshErrorAt?: string;
}

export interface PendingGmailOAuthState {
  nonceHash: string;
  codeVerifier: string;
  adminUid: string;
  redirectUri: string;
  expiresAt: number;
}

export interface PendingGmailOAuthHandoffTicket {
  adminUid: string;
  uaHash: string;
  hostHash: string;
  expiresAt: number;
}

export interface TrackedGmailOAuthError {
  error: string;
  at: string;
  expiresAt: number;
}

export interface SyncedCfoAutoApprovalRecord {
  enabled: boolean;
  updatedBy?: string;
  updatedAt?: string;
}

export function normalizeAuthEmail(raw: string | undefined | null): string {
  return typeof raw === 'string' ? raw.trim().toLowerCase() : '';
}

export function getWorkerAdminEmail(env: WorkerEnv): string {
  return normalizeAuthEmail(env.ADMIN_EMAIL || 'tzhplayer6@gmail.com');
}

export type AdminAuthDenialReason =
  | 'email_mismatch'
  | 'email_unverified'
  | 'google_provider_required';

export interface AdminAuthEvaluation {
  isAdmin: boolean;
  emailMatches: boolean;
  reason?: AdminAuthDenialReason;
}

/**
 * Authoritative Google-origin admin authorization check shared across Worker routes:
 * 1. Exact normalized ADMIN_EMAIL match
 * 2. Verified email claim (`email_verified === true`)
 * 3. Direct Google Sign-In (`google.com`) OR device-bound custom token minted from Google Sign-In
 */
export function evaluateGoogleAdminAuth(
  env: WorkerEnv,
  caller: VerifiedFirebaseCaller
): AdminAuthEvaluation {
  const adminEmail = getWorkerAdminEmail(env);
  const callerEmail = normalizeAuthEmail(caller.email);
  const emailMatches = Boolean(adminEmail && callerEmail === adminEmail);
  if (!emailMatches) {
    return { isAdmin: false, emailMatches: false, reason: 'email_mismatch' };
  }
  if (caller.emailVerified !== true) {
    return { isAdmin: false, emailMatches: true, reason: 'email_unverified' };
  }
  const provider = (caller.signInProvider || '').trim().toLowerCase();
  const deviceProvider = (caller.deviceAuthProvider || '').trim().toLowerCase();
  const hasGoogleOrigin =
    provider === 'google.com' ||
    (provider === 'custom' &&
      deviceProvider === 'google.com' &&
      Boolean(caller.deviceSessionId && caller.deviceSessionId.trim()));
  if (!hasGoogleOrigin) {
    return { isAdmin: false, emailMatches: true, reason: 'google_provider_required' };
  }
  return { isAdmin: true, emailMatches: true };
}

export function isAuthorizedGoogleAdmin(
  env: WorkerEnv,
  caller: VerifiedFirebaseCaller
): boolean {
  return evaluateGoogleAdminAuth(env, caller).isAdmin;
}

export function getWorkerFirebaseConfig(env: WorkerEnv): {
  projectId: string;
  firestoreDatabaseId: string;
  storageBucket?: string;
} {
  const projectId = (env.FIREBASE_PROJECT_ID || 'gen-lang-client-0307998828').trim();
  const firestoreDatabaseId = (
    env.FIREBASE_FIRESTORE_DATABASE_ID ||
    'ai-studio-47e56bec-009f-4b38-90d4-91910b935708'
  ).trim();
  const storageBucket = (env.FIREBASE_STORAGE_BUCKET || '').trim() || undefined;
  return { projectId, firestoreDatabaseId, storageBucket };
}

export function isValidFirestoreId(raw: string): boolean {
  return /^[a-zA-Z0-9_-]{1,128}$/.test(raw);
}

/**
 * Formats a Worker-owned media/API path into an absolute URL when a public
 * API origin is available, preserving already-absolute URLs unchanged.
 */
export function formatBackendMediaUrl(path: string, publicOrigin?: string): string {
  const trimmed = (path || '').trim();
  if (!trimmed || /^https?:\/\//i.test(trimmed)) return trimmed;
  const normalizedPath = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  const cleanOrigin = (publicOrigin || '').trim().replace(/\/+$/, '');
  if (!cleanOrigin || !/^https?:\/\//i.test(cleanOrigin)) {
    return normalizedPath;
  }
  return `${cleanOrigin}${normalizedPath}`;
}
