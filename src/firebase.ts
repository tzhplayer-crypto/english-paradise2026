import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
} from 'firebase/auth';
import {
  doc,
  getDocFromServer,
  getFirestore,
} from 'firebase/firestore';
import { getStorage } from 'firebase/storage';
import bundledFirebaseConfig from '../firebase-applet-config.json';
import { isAiStudioPreviewHost } from './utils/apiClient';

function pickFirebaseValue(envValue: string | undefined, fallback: string): string {
  const trimmed = (envValue || '').trim();
  if (!trimmed) return fallback;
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
    return fallback;
  }
  return trimmed;
}

const isPreviewRuntime =
  typeof window !== 'undefined' && isAiStudioPreviewHost(window.location.hostname);

const firebaseConfig = {
  apiKey: pickFirebaseValue(import.meta.env.VITE_FIREBASE_API_KEY, bundledFirebaseConfig.apiKey),
  authDomain: isPreviewRuntime
    ? bundledFirebaseConfig.authDomain
    : pickFirebaseValue(
        import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
        bundledFirebaseConfig.authDomain
      ),
  projectId: pickFirebaseValue(
    import.meta.env.VITE_FIREBASE_PROJECT_ID,
    bundledFirebaseConfig.projectId
  ),
  storageBucket: pickFirebaseValue(
    import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
    bundledFirebaseConfig.storageBucket
  ),
  messagingSenderId: pickFirebaseValue(
    import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
    bundledFirebaseConfig.messagingSenderId
  ),
  appId: pickFirebaseValue(import.meta.env.VITE_FIREBASE_APP_ID, bundledFirebaseConfig.appId),
  measurementId: pickFirebaseValue(
    import.meta.env.VITE_FIREBASE_MEASUREMENT_ID,
    bundledFirebaseConfig.measurementId
  ),
};

const firestoreDatabaseId = pickFirebaseValue(
  import.meta.env.VITE_FIREBASE_FIRESTORE_DATABASE_ID,
  bundledFirebaseConfig.firestoreDatabaseId
);

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firestoreDatabaseId);
export const auth = getAuth(app);
export const storage = getStorage(app);
export const FIREBASE_STORAGE_BUCKET = firebaseConfig.storageBucket || '';
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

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
      console.error('Please check your Firebase configuration.');
    }
  }
}

export function getAuthErrorMessage(error: unknown): string {
  const code =
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof (error as { code?: unknown }).code === 'string'
      ? (error as { code: string }).code
      : '';
  const rawMessage = error instanceof Error ? error.message : String(error || '');

  switch (code) {
    case 'auth/network-request-failed':
      return 'Could not reach Google sign-in services from your current network (timeout or ISP block). Please check your connection, try a different network, or sign in with email and password.';
    case 'auth/popup-blocked':
      return 'Your browser blocked the Google sign-in window. Please allow popups for this site and click "Continue with Google" again.';
    case 'auth/popup-closed-by-user':
      return 'The Google sign-in window was closed before finishing. Please try again.';
    case 'auth/cancelled-popup-request':
      return 'Another sign-in window is already open. Please finish or close it first.';
    case 'auth/unauthorized-domain':
      return 'This website domain is not authorized for Google Sign-In yet. Please contact the administrator.';
    case 'auth/web-storage-unsupported':
      return 'Browser storage or cookies are blocked. Please enable cookies/site data for this site and try again.';
    case 'auth/internal-error':
      return 'Google Sign-In could not complete (the authentication service may be unreachable or interrupted on this network). Please try again shortly or use email and password.';
    case 'auth/operation-not-supported-in-this-environment':
      return 'Google Sign-In is not supported in this browser environment. Please open the website in Chrome, Safari, or Edge.';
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
        return 'Could not reach Google sign-in services from your current network (timeout or ISP block). Please check your connection, try a different network, or sign in with email and password.';
      }
      return rawMessage || 'Unable to complete sign-in. Please try again.';
  }
}

export async function signInWithGoogle() {
  return signInWithPopup(auth, googleProvider);
}

export async function signOutUser() {
  return signOut(auth);
}
