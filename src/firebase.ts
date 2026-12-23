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

const firebaseConfig = {
  apiKey: pickFirebaseValue(import.meta.env.VITE_FIREBASE_API_KEY, bundledFirebaseConfig.apiKey),
  authDomain: pickFirebaseValue(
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

export async function signInWithGoogle() {
  return signInWithPopup(auth, googleProvider);
}

export async function signOutUser() {
  return signOut(auth);
}
