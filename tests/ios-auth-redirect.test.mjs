import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const firebaseSource = fs.readFileSync('src/firebase.ts', 'utf8');
const appContextSource = fs.readFileSync('src/context/AppContext.tsx', 'utf8');
const frontendProxySource = fs.readFileSync('worker/frontendProxy.ts', 'utf8');

test('src/firebase.ts initializes IndexedDB -> localStorage persistence fallback safely in browsers', () => {
  assert.match(firebaseSource, /indexedDBLocalPersistence/);
  assert.match(firebaseSource, /browserLocalPersistence/);
  assert.match(firebaseSource, /export function ensureAuthPersistence\(/);
  assert.match(firebaseSource, /if \(typeof window === 'undefined'\)/);
  assert.match(firebaseSource, /await setPersistence\(auth, indexedDBLocalPersistence\)/);
  assert.match(firebaseSource, /await setPersistence\(auth, browserLocalPersistence\)/);
});

test('src/firebase.ts manages Google redirect pending marker with TTL and zero-PII diagnostics', () => {
  assert.match(firebaseSource, /export const GOOGLE_REDIRECT_PENDING_KEY = 'ep_google_redirect_pending_at'/);
  assert.match(firebaseSource, /export const GOOGLE_REDIRECT_PENDING_TTL_MS = 10 \* 60 \* 1000/);
  assert.match(firebaseSource, /export function markGoogleRedirectPending\(/);
  assert.match(firebaseSource, /export function hasRecentGoogleRedirectPending\(/);
  assert.match(firebaseSource, /export function clearGoogleRedirectPending\(/);
  assert.match(firebaseSource, /markGoogleRedirectPending\(\);\s*console\.info\('\[auth\] starting google redirect sign-in'/);
  assert.match(firebaseSource, /export async function completeGoogleRedirectSignInWithMeta\(/);
  assert.match(firebaseSource, /export async function completeGoogleRedirectSignIn\(/);

  // Confirm diagnostic log calls never include email, uid, token, or user object
  const diagMatches = firebaseSource.match(/console\.(info|warn)\('\[auth\][^)]*\)/g) || [];
  assert.ok(diagMatches.length >= 2, 'Expected zero-PII [auth] diagnostic logs');
  for (const call of diagMatches) {
    assert.doesNotMatch(call, /email|token|uid|user\./i);
  }
});

test('src/firebase.ts provides actionable error message for iOS storage-blocked redirect failures', () => {
  assert.match(firebaseSource, /case 'auth\/web-storage-unsupported':/);
  assert.match(firebaseSource, /case 'auth\/missing-initial-state':/);
  assert.match(firebaseSource, /iPhone Safari or private browsing/);
});

test('src/context/AppContext.tsx guards getRedirectResult with a single-run ref and detects silent null returns', () => {
  assert.match(appContextSource, /const redirectCheckStartedRef = useRef<boolean>\(false\);/);
  assert.match(appContextSource, /if \(redirectCheckStartedRef\.current\) return;\s*redirectCheckStartedRef\.current = true;/);
  assert.match(appContextSource, /completeGoogleRedirectSignInWithMeta\(\)/);
  assert.match(appContextSource, /await auth\.authStateReady\(\)\.catch\(\(\) => undefined\);/);
  assert.match(appContextSource, /if \(!hadPendingRedirect\) return;/);
  assert.match(appContextSource, /clearGoogleRedirectPending\(\);/);
  assert.match(appContextSource, /redirect returned without user session/);
  assert.match(appContextSource, /setAuthModalOpen\(true\);/);
});

test('src/context/AppContext.tsx avoids duplicate syncAuthUserSession calls for the same redirect UID', () => {
  assert.match(appContextSource, /const redirectSyncedUidRef = useRef<string>\(''\);/);
  assert.match(
    appContextSource,
    /if \(redirectSyncedUidRef\.current !== redirectUser\.uid\)\s*\{\s*redirectSyncedUidRef\.current = redirectUser\.uid;\s*await syncAuthUserSession\(redirectUser, true\);/
  );
});

test('worker/frontendProxy.ts continues to proxy first-party /__/auth/* routes with Set-Cookie preserved', () => {
  assert.match(frontendProxySource, /\/__\/auth\//);
  assert.match(frontendProxySource, /getSetCookie|set-cookie/i);
});
