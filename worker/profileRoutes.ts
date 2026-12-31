import type { Hono, MiddlewareHandler } from 'hono';
import { validateCustomerDisplayName } from '../src/utils/profileName.ts';
import type { UserProfile } from '../src/types.ts';
import { hasServiceAccountSecret, mintServiceAccountFirestoreToken } from './firebaseAuth.ts';
import { fsCommit, fsGetDoc } from './firestoreClient.ts';
import {
  createGoogleSheetsClient,
  getGoogleSheetsSpreadsheetId,
  inspectGoogleSheetsConfig,
  mintGoogleSheetsAccessToken,
  updateCustomerNameOnlyInSheet,
} from './googleSheets.ts';
import {
  enqueueSheetsCustomerNameSync,
  getCustomerNameSheetsSyncState,
  processDueSheetsOutbox,
  setCustomerNameSheetsSyncState,
  type CustomerNameSheetsSyncState,
} from './sheetsOutbox.ts';
import { hitRateLimit, retrySheetsOutboxEvents } from './stateClient.ts';
import {
  HttpError,
  type VerifiedFirebaseCaller,
  type WorkerEnv,
} from './types.ts';

type WorkerApp = Hono<{
  Bindings: WorkerEnv;
  Variables: { verifiedCaller: VerifiedFirebaseCaller };
}>;

export interface DisplayNameChangeDeps {
  getUserDoc: (
    env: WorkerEnv,
    uid: string,
    token: string
  ) => Promise<UserProfile | null>;
  updateUserDisplayName: (
    env: WorkerEnv,
    uid: string,
    displayName: string,
    token: string
  ) => Promise<void>;
  getFirestoreToken: (env: WorkerEnv, caller: VerifiedFirebaseCaller) => Promise<string>;
  syncNameToSheet: (
    env: WorkerEnv,
    uid: string,
    displayName: string
  ) => Promise<CustomerNameSheetsSyncState>;
  checkRateLimit?: (env: WorkerEnv, uid: string) => Promise<boolean>;
}

const DEFAULT_SYNC_TIMEOUT_MS = 10_000;

async function defaultGetFirestoreToken(
  env: WorkerEnv,
  caller: VerifiedFirebaseCaller
): Promise<string> {
  if (!hasServiceAccountSecret(env)) {
    return caller.idToken;
  }
  return (await mintServiceAccountFirestoreToken(env).catch(() => null)) || caller.idToken;
}

async function defaultSyncNameToSheet(
  env: WorkerEnv,
  uid: string,
  displayName: string
): Promise<CustomerNameSheetsSyncState> {
  const nowIso = new Date().toISOString();
  const cfg = inspectGoogleSheetsConfig(env);
  if (!cfg.configured || !cfg.syncEnabled) {
    const message = cfg.configured
      ? 'Your name was saved. Spreadsheet sync is currently paused and will update when re-enabled.'
      : 'Your name was saved. Spreadsheet sync is pending until Google Sheets is configured.';
    const queued = await enqueueSheetsCustomerNameSync(env, {
      userId: uid,
      displayName,
      lastError: cfg.configured ? 'Sync disabled' : 'Sheets secret not configured',
    });
    const state: CustomerNameSheetsSyncState = {
      status: 'pending',
      displayName,
      ...(queued.eventId ? { eventId: queued.eventId } : {}),
      updatedAt: nowIso,
      message,
    };
    await setCustomerNameSheetsSyncState(env, uid, state);
    return state;
  }

  try {
    const accessToken = await Promise.race([
      mintGoogleSheetsAccessToken(env),
      new Promise<null>((_, reject) =>
        setTimeout(() => reject(new Error('Google Sheets token request timed out.')), DEFAULT_SYNC_TIMEOUT_MS)
      ),
    ]);
    if (!accessToken) {
      throw new Error('Google Sheets OAuth access token unavailable.');
    }
    const client = createGoogleSheetsClient(getGoogleSheetsSpreadsheetId(env), accessToken);
    const result = await updateCustomerNameOnlyInSheet(client, uid, displayName);
    const state: CustomerNameSheetsSyncState = {
      status: result.status === 'updated' ? 'synced' : 'skipped',
      displayName,
      updatedAt: nowIso,
      message:
        result.status === 'updated'
          ? 'Your profile name has been updated across your account and spreadsheet.'
          : result.status === 'skipped_not_found'
            ? 'Your profile name was saved. No existing spreadsheet customer row was found (no duplicate row created).'
            : 'Your profile name was saved. The spreadsheet name column could not be modified safely.',
    };
    await setCustomerNameSheetsSyncState(env, uid, state);
    return state;
  } catch (err) {
    const safeReason =
      err instanceof Error ? err.message.slice(0, 180) : 'Google Sheets sync failed.';
    const queued = await enqueueSheetsCustomerNameSync(env, {
      userId: uid,
      displayName,
      lastError: safeReason,
    });
    const state: CustomerNameSheetsSyncState = {
      status: 'pending',
      displayName,
      ...(queued.eventId ? { eventId: queued.eventId } : {}),
      updatedAt: nowIso,
      message:
        'Your name was saved to your account, but spreadsheet sync is pending. You can retry now or wait for automatic retry.',
      lastError: safeReason,
    };
    await setCustomerNameSheetsSyncState(env, uid, state);
    return state;
  }
}

export const defaultDisplayNameChangeDeps: DisplayNameChangeDeps = {
  getUserDoc: (env, uid, token) => fsGetDoc<UserProfile>(env, 'users', uid, token),
  updateUserDisplayName: (env, uid, displayName, token) =>
    fsCommit(
      env,
      [
        {
          collection: 'users',
          docId: uid,
          fields: { displayName },
          updateMaskPaths: ['displayName'],
          serverTimestampFields: ['updatedAt'],
          mustExist: true,
        },
      ],
      token
    ),
  getFirestoreToken: defaultGetFirestoreToken,
  syncNameToSheet: defaultSyncNameToSheet,
  checkRateLimit: async (env, uid) => {
    try {
      const rl = await hitRateLimit(env, {
        bucket: `profile_name:${uid}`,
        windowMs: 60_000,
        maxCount: 10,
      });
      return rl.allowed;
    } catch {
      return true;
    }
  },
};

export interface DisplayNameChangeResult {
  status: number;
  body: Record<string, unknown>;
}

/**
 * Core handler for authenticated self-only display name changes.
 * - Never permits modifying another customer's UID/profile (403).
 * - Updates ONLY `displayName` + `updatedAt` in existing `users/{caller.uid}` doc.
 * - Never creates duplicate Firestore docs or rewrites historical Payments/History.
 * - Syncs ONLY the existing `Customers` row name cell in Google Sheets, keeping
 *   the Firestore update intact and recording durable pending state on failure.
 */
export async function executeCustomerDisplayNameChange(
  env: WorkerEnv,
  caller: VerifiedFirebaseCaller,
  rawBody: Record<string, unknown>,
  deps: DisplayNameChangeDeps = defaultDisplayNameChangeDeps
): Promise<DisplayNameChangeResult> {
  const callerUid = (caller.uid || '').trim();
  if (!callerUid) {
    return { status: 401, body: { error: 'Authentication required.' } };
  }

  // Reject any explicit attempt to target a different user ID.
  const bodyUid =
    typeof rawBody.uid === 'string' && rawBody.uid.trim() ? rawBody.uid.trim() : '';
  const bodyUserId =
    typeof rawBody.userId === 'string' && rawBody.userId.trim() ? rawBody.userId.trim() : '';
  if ((bodyUid && bodyUid !== callerUid) || (bodyUserId && bodyUserId !== callerUid)) {
    return {
      status: 403,
      body: { error: 'You are only allowed to update your own display name.' },
    };
  }

  const validation = validateCustomerDisplayName(rawBody.displayName);
  if (!validation.ok) {
    return { status: 400, body: { error: validation.error } };
  }
  const newDisplayName = validation.value;

  if (deps.checkRateLimit) {
    const allowed = await deps.checkRateLimit(env, callerUid);
    if (!allowed) {
      return {
        status: 429,
        body: { error: 'Too many name change attempts. Please wait a moment and try again.' },
      };
    }
  }

  const firestoreToken = await deps.getFirestoreToken(env, caller);
  const existingProfile = await deps.getUserDoc(env, callerUid, firestoreToken);
  if (!existingProfile) {
    return {
      status: 404,
      body: { error: 'Your user profile could not be found.' },
    };
  }

  await deps.updateUserDisplayName(env, callerUid, newDisplayName, firestoreToken);
  const updatedAt = new Date().toISOString();

  // Keep Firestore update even if Google Sheets is unavailable.
  const sheetsSync = await deps.syncNameToSheet(env, callerUid, newDisplayName);

  return {
    status: 200,
    body: {
      ok: true,
      uid: callerUid,
      displayName: newDisplayName,
      previousDisplayName: (existingProfile.displayName || '').trim(),
      updatedAt,
      sheetsSync,
    },
  };
}

/**
 * Registers authenticated customer profile display name routes.
 */
export function registerProfileRoutes(
  app: WorkerApp,
  requireAuth: MiddlewareHandler<{
    Bindings: WorkerEnv;
    Variables: { verifiedCaller: VerifiedFirebaseCaller };
  }>
): void {
  // POST /api/profile/display-name
  app.post('/api/profile/display-name', requireAuth, async (c) => {
    try {
      const caller = c.get('verifiedCaller');
      const rawBody = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
      const result = await executeCustomerDisplayNameChange(c.env, caller, rawBody);
      return c.json(result.body, result.status as 200 | 400 | 401 | 403 | 404 | 429);
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      const message =
        err instanceof Error ? err.message : 'Unable to update your display name.';
      return c.json({ error: message }, status as 400 | 401 | 403 | 404 | 500);
    }
  });

  // GET /api/profile/display-name/sync-status
  app.get('/api/profile/display-name/sync-status', requireAuth, async (c) => {
    try {
      const caller = c.get('verifiedCaller');
      const state = await getCustomerNameSheetsSyncState(c.env, caller.uid);
      return c.json({
        ok: true,
        sheetsSync: state,
      });
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Unable to load spreadsheet sync status.';
      return c.json({ error: message }, 500);
    }
  });

  // POST /api/profile/display-name/retry-sync
  app.post('/api/profile/display-name/retry-sync', requireAuth, async (c) => {
    try {
      const caller = c.get('verifiedCaller');
      const rawBody = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
      const bodyUid =
        typeof rawBody.uid === 'string' && rawBody.uid.trim() ? rawBody.uid.trim() : '';
      const bodyUserId =
        typeof rawBody.userId === 'string' && rawBody.userId.trim() ? rawBody.userId.trim() : '';
      if ((bodyUid && bodyUid !== caller.uid) || (bodyUserId && bodyUserId !== caller.uid)) {
        return c.json(
          { error: 'You are only allowed to retry sync for your own account.' },
          403
        );
      }

      const firestoreToken = await defaultGetFirestoreToken(c.env, caller);
      const profile = await fsGetDoc<UserProfile>(c.env, 'users', caller.uid, firestoreToken);
      if (!profile) {
        return c.json({ error: 'Your user profile could not be found.' }, 404);
      }
      const latestName = String(profile.displayName || '').trim();
      if (!latestName) {
        return c.json({ error: 'No saved display name found to sync.' }, 400);
      }

      const currentState = await getCustomerNameSheetsSyncState(c.env, caller.uid);
      if (currentState?.eventId) {
        await retrySheetsOutboxEvents(c.env, { eventId: currentState.eventId }).catch(() => {});
      }

      const sheetsSync = await defaultSyncNameToSheet(c.env, caller.uid, latestName);
      if (sheetsSync.status !== 'pending' && currentState?.eventId) {
        await processDueSheetsOutbox(c.env, { limit: 3 }).catch(() => {});
      }

      return c.json({
        ok: true,
        displayName: latestName,
        sheetsSync,
      });
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      const message =
        err instanceof Error ? err.message : 'Unable to retry spreadsheet sync.';
      return c.json({ error: message }, status as 400 | 401 | 403 | 404 | 500);
    }
  });
}
