import { initializeApp } from 'firebase/app';
import {
  browserLocalPersistence,
  getAuth,
  getRedirectResult,
  GoogleAuthProvider,
  indexedDBLocalPersistence,
  setPersistence,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  type User,
} from 'firebase/auth';
import {
  doc,
  getDocFromServer,
  initializeFirestore,
} from 'firebase/firestore';
import { getStorage } from 'firebase/storage';
import bundledFirebaseConfig from '../firebase-applet-config.json';
import { isAiStudioPreviewHost } from './utils/apiClient';

export const GOOGLE_AUTH_TIMEOUT_MS = 25_000;
export const GOOGLE_REDIRECT_PENDING_KEY = 'ep_google_redirect_pending_at';
export const GOOGLE_REDIRECT_PENDING_TTL_MS = 10 * 60 * 1000;

export type GoogleSignInMode = 'popup' | 'redirect';

export interface GoogleSignInResult {
  mode: GoogleSignInMode;
  user: User | null;
}

function isPlaceholderFirebaseValue(value: string): boolean {
  const upper = value.toUpperCase();
  return (
    upper.startsWith('YOUR_') ||
    upper.includes('YOUR_PROJECT_ID') ||
    upper.includes('YOUR_FIREBASE_') ||
    upper.includes('YOUR_FIRESTORE_') ||
    upper.startsWith('REPLACE_') ||
    upper === 'CHANGEME' ||
    (upper.startsWith('<') && upper.endsWith('>'))
  );
}

function pickFirebaseValue(envValue: string | undefined, fallback: string): string {
  const trimmed = (envValue || '').trim();
  if (!trimmed || isPlaceholderFirebaseValue(trimmed)) return fallback;
  return trimmed;
}

/**
 * Validates and resolves the Firebase Auth domain:
 * - Always keeps bundled firebaseapp.com on AI Studio preview hosts.
 * - Keeps bundled firebaseapp.com when VITE_FIREBASE_AUTH_DOMAIN is unset/invalid
 *   so live Google Sign-In never breaks before Console allowlisting is completed.
 * - Accepts a valid bare hostname (e.g. english-paradise.tzhplayer6.workers.dev)
 *   for first-party proxy deployments once allowlisted in Firebase & Google Cloud Console.
 */
export function resolveFirebaseAuthDomain(options: {
  isPreviewRuntime: boolean;
  envAuthDomain?: string;
  fallbackAuthDomain: string;
}): string {
  if (options.isPreviewRuntime) return options.fallbackAuthDomain;
  const raw = (options.envAuthDomain || '').trim();
  if (!raw || isPlaceholderFirebaseValue(raw)) return options.fallbackAuthDomain;

  const stripped = raw.replace(/^https?:\/\//i, '').replace(/\/+$/, '').toLowerCase();
  if (
    !stripped ||
    stripped.includes('/') ||
    stripped.includes('?') ||
    stripped.includes('#') ||
    stripped.includes('@') ||
    stripped.includes('*') ||
    /\s/.test(stripped)
  ) {
    return options.fallbackAuthDomain;
  }

  const hostOnly = stripped.split(':')[0];
  if (!/^[a-z0-9.-]+$/.test(hostOnly) || !hostOnly.includes('.')) {
    return options.fallbackAuthDomain;
  }
  return stripped;
}

function readViteEnv(getter: () => string | undefined): string | undefined {
  try {
    return getter();
  } catch {
    return undefined;
  }
}

const isPreviewRuntime =
  typeof window !== 'undefined' && isAiStudioPreviewHost(window.location.hostname);

const firebaseConfig = {
  apiKey: pickFirebaseValue(
    readViteEnv(() => import.meta.env.VITE_FIREBASE_API_KEY),
    bundledFirebaseConfig.apiKey
  ),
  authDomain: resolveFirebaseAuthDomain({
    isPreviewRuntime,
    envAuthDomain: readViteEnv(() => import.meta.env.VITE_FIREBASE_AUTH_DOMAIN),
    fallbackAuthDomain: bundledFirebaseConfig.authDomain,
  }),
  projectId: pickFirebaseValue(
    readViteEnv(() => import.meta.env.VITE_FIREBASE_PROJECT_ID),
    bundledFirebaseConfig.projectId
  ),
  storageBucket: pickFirebaseValue(
    readViteEnv(() => import.meta.env.VITE_FIREBASE_STORAGE_BUCKET),
    bundledFirebaseConfig.storageBucket
  ),
  messagingSenderId: pickFirebaseValue(
    readViteEnv(() => import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID),
    bundledFirebaseConfig.messagingSenderId
  ),
  appId: pickFirebaseValue(
    readViteEnv(() => import.meta.env.VITE_FIREBASE_APP_ID),
    bundledFirebaseConfig.appId
  ),
  measurementId: pickFirebaseValue(
    readViteEnv(() => import.meta.env.VITE_FIREBASE_MEASUREMENT_ID),
    bundledFirebaseConfig.measurementId
  ),
};

const firestoreDatabaseId = pickFirebaseValue(
  readViteEnv(() => import.meta.env.VITE_FIREBASE_FIRESTORE_DATABASE_ID),
  bundledFirebaseConfig.firestoreDatabaseId
);

const app = initializeApp(firebaseConfig);
export const db = initializeFirestore(
  app,
  { experimentalAutoDetectLongPolling: true },
  firestoreDatabaseId
);
export const auth = getAuth(app);
export const storage = getStorage(app);
export const FIREBASE_STORAGE_BUCKET = firebaseConfig.storageBucket || '';
export const FIREBASE_AUTH_DOMAIN = firebaseConfig.authDomain || '';
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

let authPersistencePromise: Promise<'indexeddb' | 'local' | 'default'> | null = null;

/**
 * Ensures durable browser persistence on iOS Safari and desktop browsers without
 * throwing in restricted private/WebView modes. Falls back from IndexedDB to
 * localStorage-backed persistence when IndexedDB is unavailable.
 */
export function ensureAuthPersistence(): Promise<'indexeddb' | 'local' | 'default'> {
  if (typeof window === 'undefined') {
    return Promise.resolve('default');
  }
  if (authPersistencePromise) {
    return authPersistencePromise;
  }
  authPersistencePromise = (async () => {
    try {
      await setPersistence(auth, indexedDBLocalPersistence);
      return 'indexeddb' as const;
    } catch {
      try {
        await setPersistence(auth, browserLocalPersistence);
        return 'local' as const;
      } catch (fallbackErr) {
        console.warn('[auth] browser persistence fallback failed', {
          code: getAuthErrorCode(fallbackErr) || 'unknown',
        });
        return 'default' as const;
      }
    }
  })();
  return authPersistencePromise;
}

if (typeof window !== 'undefined') {
  void ensureAuthPersistence();
}

export function isUsingFirstPartyAuthDomain(): boolean {
  if (typeof window === 'undefined') return false;
  const host = (window.location?.hostname || '').trim().toLowerCase();
  const domain = FIREBASE_AUTH_DOMAIN.trim().toLowerCase();
  return Boolean(host && domain && host === domain);
}

export function markGoogleRedirectPending(nowMs = Date.now()): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.setItem(GOOGLE_REDIRECT_PENDING_KEY, String(nowMs));
  } catch {
    // Ignore storage errors in restricted WebViews/private mode.
  }
}

export function readGoogleRedirectPendingAt(): number | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.sessionStorage.getItem(GOOGLE_REDIRECT_PENDING_KEY);
    if (!raw) return null;
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  } catch {
    return null;
  }
}

export function hasRecentGoogleRedirectPending(nowMs = Date.now()): boolean {
  const startedAt = readGoogleRedirectPendingAt();
  if (!startedAt) return false;
  return nowMs - startedAt >= 0 && nowMs - startedAt <= GOOGLE_REDIRECT_PENDING_TTL_MS;
}

export function clearGoogleRedirectPending(): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(GOOGLE_REDIRECT_PENDING_KEY);
  } catch {
    // Ignore storage errors.
  }
}

export function consumeGoogleRedirectPending(nowMs = Date.now()): boolean {
  const isRecent = hasRecentGoogleRedirectPending(nowMs);
  clearGoogleRedirectPending();
  return isRecent;
}

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export async function testConnection(): Promise<void> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.warn('Cloud Firestore is temporarily unreachable; retrying automatically when connected.');
    }
  }
}

export function shouldPreferRedirectAuth(userAgent?: string, isStandalone?: boolean): boolean {
  const ua =
    typeof userAgent === 'string'
      ? userAgent
      : typeof navigator !== 'undefined'
        ? navigator.userAgent || ''
        : '';
  const standalone =
    typeof isStandalone === 'boolean'
      ? isStandalone
      : typeof window !== 'undefined'
        ? Boolean(
            (window.navigator as Navigator & { standalone?: boolean }).standalone ||
              window.matchMedia?.('(display-mode: standalone)').matches
          )
        : false;

  const isIOS = /iPad|iPhone|iPod/i.test(ua);
  const isEmbeddedWebView = /FBAN|FBAV|Instagram|Line\/|MicroMessenger|Telegram|Twitter/i.test(ua);
  return (isIOS && standalone) || isEmbeddedWebView;
}

export function getAuthErrorCode(error: unknown): string {
  return typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof (error as { code?: unknown }).code === 'string'
    ? (error as { code: string }).code
    : '';
}

export function isRecoverableWithRedirectError(error: unknown): boolean {
  const code = getAuthErrorCode(error);
  return (
    code === 'auth/popup-blocked' ||
    code === 'auth/timeout' ||
    code === 'auth/network-request-failed' ||
    code === 'auth/internal-error' ||
    code === 'auth/operation-not-supported-in-this-environment'
  );
}

export function getAuthErrorMessage(error: unknown): string {
  const code = getAuthErrorCode(error);
  const rawMessage = error instanceof Error ? error.message : String(error || '');

  switch (code) {
    case 'auth/timeout':
      return 'Google Sign-In took too long to respond on this network. Please retry, try "Use Redirect Sign-In", switch networks/VPN, or sign in with email and password.';
    case 'auth/network-request-failed':
      return 'Could not reach Google sign-in services from your current network (timeout or ISP block). Try "Use Redirect Sign-In", switch networks, or sign in with email and password.';
    case 'auth/popup-blocked':
      return 'Your browser blocked the Google sign-in window. Allow popups for this site or tap "Use Redirect Sign-In" below.';
    case 'auth/web-storage-unsupported':
    case 'auth/missing-initial-state':
      return 'Your browser blocked the storage required to finish Google Sign-In (common on iPhone Safari or private browsing). Disable content blockers or "Prevent Cross-Site Tracking" temporarily, or sign in with email and password.';
    case 'auth/popup-closed-by-user':
      return 'The Google sign-in window was closed before finishing. Please try again.';
    case 'auth/redirect-cancelled-by-user':
      return 'Google redirect sign-in was cancelled before finishing. Please try again.';
    case 'auth/redirect-operation-pending':
      return 'A Google sign-in redirect is already in progress. Please wait a moment and try again.';
    case 'auth/cancelled-popup-request':
      return 'Another sign-in window is already open. Please finish or close it first.';
    case 'auth/unauthorized-domain':
      return 'This website domain is not authorized for Google Sign-In yet. Please contact the administrator.';
    case 'auth/web-storage-unsupported':
      return 'Browser storage or cookies are blocked. Please enable cookies/site data for this site and try again.';
    case 'auth/internal-error':
      return 'Google Sign-In could not complete (the authentication service may be unreachable or interrupted on this network). Try "Use Redirect Sign-In", retry shortly, or use email and password.';
    case 'auth/operation-not-supported-in-this-environment':
      return 'Google popup sign-in is not supported in this browser environment. Try "Use Redirect Sign-In" or open the website in Chrome, Safari, or Edge.';
    case 'auth/operation-not-allowed':
      return 'This sign-in method is not enabled in Firebase Authentication yet. Please use "Continue with Google" or contact the administrator.';
    case 'auth/too-many-requests':
      return 'Too many sign-in attempts. Please wait a few minutes and try again.';
    case 'auth/user-disabled':
      return 'This account has been disabled. Please contact the administrator.';
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return 'Incorrect email address or password. Please check your credentials and try again.';
    case 'auth/email-already-in-use':
      return 'An account with this email already exists. Switch to Login or continue with Google.';
    case 'auth/weak-password':
      return 'Please choose a stronger password with at least 6 characters.';
    default:
      if (rawMessage.includes('operation-not-allowed') || rawMessage.includes('OPERATION_NOT_ALLOWED')) {
        return 'Email/Password sign-in is not enabled in Firebase Authentication yet. Please use "Continue with Google" below, or enable Email/Password in Firebase Console -> Authentication -> Sign-in method.';
      }
      if (rawMessage.includes('network-request-failed')) {
        return 'Could not reach Google sign-in services from your current network (timeout or ISP block). Try "Use Redirect Sign-In", switch networks, or sign in with email and password.';
      }
      return rawMessage || 'Unable to complete sign-in. Please try again.';
  }
}

let googleSignInInFlight: Promise<GoogleSignInResult> | null = null;

export async function signInWithGoogle(options?: {
  mode?: GoogleSignInMode;
  timeoutMs?: number;
}): Promise<GoogleSignInResult> {
  if (googleSignInInFlight) {
    return googleSignInInFlight;
  }

  const mode: GoogleSignInMode = options?.mode ?? 'popup';
  const timeoutMs = options?.timeoutMs ?? GOOGLE_AUTH_TIMEOUT_MS;

  const task = (async (): Promise<GoogleSignInResult> => {
    const persistenceMode = await ensureAuthPersistence();
    if (mode === 'redirect') {
      markGoogleRedirectPending();
      console.info('[auth] starting google redirect sign-in', {
        firstPartyAuth: isUsingFirstPartyAuthDomain(),
        persistenceMode,
      });
      await signInWithRedirect(auth, googleProvider);
      return { mode: 'redirect', user: null };
    }

    clearGoogleRedirectPending();
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<never>((_, reject) => {
      timeoutHandle = setTimeout(() => {
        const timeoutErr = new Error('Google Sign-In timed out waiting for authentication response.') as Error & {
          code: string;
        };
        timeoutErr.code = 'auth/timeout';
        reject(timeoutErr);
      }, timeoutMs);
    });

    try {
      const credential = await Promise.race([
        signInWithPopup(auth, googleProvider),
        timeoutPromise,
      ]);
      return { mode: 'popup', user: credential.user };
    } finally {
      if (timeoutHandle !== undefined) {
        clearTimeout(timeoutHandle);
      }
    }
  })();

  googleSignInInFlight = task.finally(() => {
    googleSignInInFlight = null;
  });

  return googleSignInInFlight;
}

export async function completeGoogleRedirectSignInWithMeta(): Promise<{
  user: User | null;
  hadPendingRedirect: boolean;
  persistenceMode: 'indexeddb' | 'local' | 'default';
}> {
  const persistenceMode = await ensureAuthPersistence();
  const hadPendingRedirect = hasRecentGoogleRedirectPending();
  try {
    const result = await getRedirectResult(auth);
    if (result?.user) {
      clearGoogleRedirectPending();
      return { user: result.user, hadPendingRedirect, persistenceMode };
    }
    return { user: null, hadPendingRedirect, persistenceMode };
  } catch (error) {
    clearGoogleRedirectPending();
    console.warn('[auth] google redirect result error', {
      code: getAuthErrorCode(error) || 'unknown',
      hadPendingRedirect,
      firstPartyAuth: isUsingFirstPartyAuthDomain(),
      persistenceMode,
    });
    throw error;
  }
}

export async function completeGoogleRedirectSignIn(): Promise<User | null> {
  const { user } = await completeGoogleRedirectSignInWithMeta();
  return user;
}

export async function signOutUser() {
  return signOut(auth);
}
