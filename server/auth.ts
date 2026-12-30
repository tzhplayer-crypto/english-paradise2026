import fs from 'fs';
import path from 'path';
import type { Request } from 'express';
import { getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';

export function normalizeAuthEmail(raw: string | undefined | null): string {
  return typeof raw === 'string' ? raw.trim().toLowerCase() : '';
}

export const ADMIN_EMAIL = normalizeAuthEmail(process.env.ADMIN_EMAIL || 'tzhplayer6@gmail.com');

interface FirebaseConfigFile {
  projectId: string;
  firestoreDatabaseId?: string;
  storageBucket?: string;
}

let cachedConfig: FirebaseConfigFile | null = null;

export function getFirebaseConfig(): FirebaseConfigFile {
  if (cachedConfig) return cachedConfig;
  let fileConfig: Partial<FirebaseConfigFile> = {};
  try {
    const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (fs.existsSync(configPath)) {
      fileConfig = JSON.parse(fs.readFileSync(configPath, 'utf8')) as FirebaseConfigFile;
    }
  } catch {
    // Fall back cleanly to environment variables on serverless deployments
  }
  const pickFirebaseValue = (candidates: Array<string | undefined>): string => {
    for (const candidate of candidates) {
      const trimmed = (candidate || '').trim();
      if (!trimmed) continue;
      const upper = trimmed.toUpperCase();
      if (
        upper.startsWith('YOUR_') ||
        upper.includes('YOUR_PROJECT_ID') ||
        upper.includes('YOUR_FIREBASE_') ||
        upper.includes('YOUR_FIRESTORE_') ||
        upper.startsWith('REPLACE_') ||
        upper === 'CHANGEME' ||
        (upper.startsWith('<') && upper.endsWith('>'))
      ) {
        continue;
      }
      return trimmed;
    }
    return '';
  };

  const projectId = pickFirebaseValue([
    process.env.FIREBASE_PROJECT_ID,
    process.env.VITE_FIREBASE_PROJECT_ID,
    fileConfig.projectId,
  ]);
  const firestoreDatabaseId = pickFirebaseValue([
    process.env.FIREBASE_FIRESTORE_DATABASE_ID,
    process.env.VITE_FIREBASE_FIRESTORE_DATABASE_ID,
    fileConfig.firestoreDatabaseId,
  ]);
  const storageBucket = pickFirebaseValue([
    process.env.FIREBASE_STORAGE_BUCKET,
    process.env.VITE_FIREBASE_STORAGE_BUCKET,
    fileConfig.storageBucket,
  ]);

  cachedConfig = {
    projectId,
    firestoreDatabaseId: firestoreDatabaseId || undefined,
    storageBucket: storageBucket || undefined,
  };
  return cachedConfig;
}

export function ensureFirebaseAuthAdmin() {
  const config = getFirebaseConfig();
  if (getApps().length === 0) {
    initializeApp({ projectId: config.projectId });
  }
  return getAuth();
}

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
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

export type AdminAuthDenialReason =
  | 'email_mismatch'
  | 'email_unverified'
  | 'google_provider_required';

export interface AdminAuthEvaluation {
  isAdmin: boolean;
  emailMatches: boolean;
  reason?: AdminAuthDenialReason;
}

export function evaluateGoogleAdminAuth(
  caller: VerifiedFirebaseCaller,
  configuredAdminEmail = ADMIN_EMAIL
): AdminAuthEvaluation {
  const adminEmail = normalizeAuthEmail(configuredAdminEmail);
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
  caller: VerifiedFirebaseCaller,
  configuredAdminEmail = ADMIN_EMAIL
): boolean {
  return evaluateGoogleAdminAuth(caller, configuredAdminEmail).isAdmin;
}

export function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || typeof header !== 'string') return null;
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}

export async function verifyBearerRequest(req: Request): Promise<VerifiedFirebaseCaller> {
  const token = extractBearerToken(req);
  if (!token) {
    throw new HttpError(401, 'Authentication required. Please log in to continue.');
  }

  try {
    const auth = ensureFirebaseAuthAdmin();
    const decoded = await auth.verifyIdToken(token);
    const firebaseClaim =
      decoded.firebase && typeof decoded.firebase === 'object'
        ? (decoded.firebase as { sign_in_provider?: unknown })
        : undefined;
    const signInProvider =
      typeof firebaseClaim?.sign_in_provider === 'string' ? firebaseClaim.sign_in_provider : '';
    const deviceSessionId =
      typeof decoded.deviceSessionId === 'string' && decoded.deviceSessionId.trim()
        ? decoded.deviceSessionId.trim()
        : undefined;
    const deviceAuthProvider =
      typeof decoded.deviceAuthProvider === 'string' && decoded.deviceAuthProvider.trim()
        ? decoded.deviceAuthProvider.trim()
        : undefined;

    return {
      uid: decoded.uid,
      email: typeof decoded.email === 'string' ? decoded.email : '',
      emailVerified: decoded.email_verified === true,
      signInProvider,
      ...(deviceSessionId ? { deviceSessionId } : {}),
      ...(deviceAuthProvider ? { deviceAuthProvider } : {}),
      name:
        typeof decoded.name === 'string' && decoded.name.trim()
          ? decoded.name
          : typeof decoded.email === 'string'
            ? decoded.email.split('@')[0]
            : 'Student',
      idToken: token,
    };
  } catch {
    throw new HttpError(401, 'Invalid or expired authentication token. Please sign in again.');
  }
}
