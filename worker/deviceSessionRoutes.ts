import type { Context, Hono } from 'hono';
import {
  evaluateGoogleAdminAuth,
  HttpError,
  isValidFirestoreId,
  type VerifiedFirebaseCaller,
  type WorkerEnv,
} from './types.ts';
import {
  hasServiceAccountSecret,
  mintFirebaseCustomToken,
  mintServiceAccountFirestoreToken,
  verifyBearerHeader,
} from './firebaseAuth.ts';
import { fsCommit, fsGetDoc } from './firestoreClient.ts';
import {
  checkDeviceSessionAtomic,
  heartbeatDeviceSessionAtomic,
  hitRateLimit,
  listDeviceSessionsAtomic,
  logoutDeviceSessionAtomic,
  registerDeviceSessionAtomic,
  revokeDeviceSessionAtomic,
  type StoredDeviceSession,
} from './stateClient.ts';

type DeviceHonoApp = Hono<{
  Bindings: WorkerEnv;
  Variables: { verifiedCaller: VerifiedFirebaseCaller };
}>;

type DeviceContext = Context<{
  Bindings: WorkerEnv;
  Variables: { verifiedCaller: VerifiedFirebaseCaller };
}>;

const SESSION_ID_RE = /^[a-zA-Z0-9_-]{16,96}$/;
const ALLOWED_DEVICE_TYPES = new Set(['mobile', 'tablet', 'desktop', 'unknown']);
const FIRESTORE_HEARTBEAT_SYNC_MS = 5 * 60 * 1000;

export function sanitizeDeviceSessionId(raw: unknown): string {
  const s = typeof raw === 'string' ? raw.trim() : '';
  return SESSION_ID_RE.test(s) ? s : '';
}

export function sanitizeDeviceMeta(body: Record<string, unknown>) {
  const deviceName = String(body.deviceName || 'Unknown device')
    .replace(/[\r\n\t]+/g, ' ')
    .trim()
    .slice(0, 100);
  const rawType = String(body.deviceType || 'unknown').trim().toLowerCase();
  const deviceType = ALLOWED_DEVICE_TYPES.has(rawType) ? rawType : 'unknown';
  const browserName = String(body.browserName || 'Browser')
    .replace(/[\r\n\t]+/g, ' ')
    .trim()
    .slice(0, 60);
  const rawPushId =
    typeof body.pushSubscriptionId === 'string' ? body.pushSubscriptionId.trim() : '';
  const pushSubscriptionId =
    rawPushId && isValidFirestoreId(rawPushId) && rawPushId.startsWith('ps_') ? rawPushId : null;
  return { deviceName: deviceName || 'Unknown device', deviceType, browserName: browserName || 'Browser', pushSubscriptionId };
}

export async function syncDeviceSessionToFirestore(
  env: WorkerEnv,
  session: StoredDeviceSession,
  maxAttempts = 2
): Promise<boolean> {
  if (!hasServiceAccountSecret(env)) return false;
  const token = await mintServiceAccountFirestoreToken(env).catch(() => null);
  if (!token) return false;
  const write = () =>
    fsCommit(
      env,
      [
        {
          collection: 'deviceSessions',
          docId: session.deviceSessionId,
          fields: {
            deviceSessionId: session.deviceSessionId,
            userId: session.userId,
            deviceName: session.deviceName,
            deviceType: session.deviceType,
            browserName: session.browserName,
            status: session.status,
            ...(session.pushSubscriptionId ? { pushSubscriptionId: session.pushSubscriptionId } : {}),
            createdAt: session.createdAt,
            lastActiveAt: session.lastActiveAt,
            ...(session.revokedAt ? { revokedAt: session.revokedAt } : {}),
          },
        },
      ],
      token
    );
  const attempts = Math.max(1, maxAttempts);
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      await write();
      return true;
    } catch (err) {
      if (attempt === attempts - 1) {
        console.warn('[device-sessions] Firestore sync skipped', {
          reason: err instanceof Error ? err.message.slice(0, 120) : 'sync_error',
        });
      }
    }
  }
  return false;
}

/**
 * Safely disables ONLY the push subscription associated with a revoked device session.
 * Never deletes or modifies other devices' push subscriptions.
 */
async function disableRevokedDevicePushSubscription(
  env: WorkerEnv,
  userId: string,
  pushSubscriptionId: string | null
): Promise<void> {
  if (!pushSubscriptionId || !isValidFirestoreId(pushSubscriptionId)) return;
  if (!hasServiceAccountSecret(env)) return;
  const token = await mintServiceAccountFirestoreToken(env).catch(() => null);
  if (!token) return;

  const existing = await fsGetDoc<{ id: string; userId?: string; enabled?: boolean }>(
    env,
    'pushSubscriptions',
    pushSubscriptionId,
    token
  ).catch(() => null);
  if (!existing || existing.userId !== userId || existing.enabled === false) return;

  await fsCommit(
    env,
    [
      {
        collection: 'pushSubscriptions',
        docId: pushSubscriptionId,
        fields: {
          enabled: false,
          revokedByDeviceSession: true,
        },
        updateMaskPaths: ['enabled', 'revokedByDeviceSession'],
        serverTimestampFields: ['updatedAt'],
        mustExist: true,
      },
    ],
    token
  ).catch(() => {});
}

export interface EnforceDeviceSessionOptions {
  failClosed?: boolean;
}

/**
 * Verifies the caller's device session against the atomic Durable Object.
 * - If the verified Firebase JWT includes a `deviceSessionId` claim, it is authoritative:
 *   any mismatched `X-Device-Session-Id` header is rejected immediately (`DEVICE_SESSION_MISMATCH`)
 *   so a revoked token cannot spoof another active device's header.
 * - If `deviceSessionId` is absent from the JWT (legacy/pre-upgrade request), checks `rawHeader`:
 *   missing headers are blocked with 403 once the user has any enrolled device session.
 * - When `options.failClosed` is true, DO unavailability returns HTTP 503
 *   (`DEVICE_SESSION_CHECK_UNAVAILABLE`) instead of allowing access.
 */
export async function enforceDeviceSessionForRequest(
  env: WorkerEnv,
  callerUid: string,
  rawHeader: string | undefined,
  tokenDeviceSessionId?: string | null,
  options?: EnforceDeviceSessionOptions
): Promise<{ ok: true } | { ok: false; status: 401 | 403 | 503; code: string; error: string }> {
  const headerSessionId = (rawHeader || '').trim();
  const claimSessionId = (tokenDeviceSessionId || '').trim();
  const failClosed = Boolean(options?.failClosed);

  if (claimSessionId && headerSessionId && headerSessionId !== claimSessionId) {
    return {
      ok: false,
      status: 403,
      code: 'DEVICE_SESSION_MISMATCH',
      error: 'Device session header does not match your authenticated session.',
    };
  }

  const sessionId = claimSessionId || headerSessionId;
  if (!env.CFO_STATE) {
    if (failClosed) {
      return {
        ok: false,
        status: 503,
        code: 'DEVICE_SESSION_CHECK_UNAVAILABLE',
        error: 'Unable to verify device session right now. Please try again in a moment.',
      };
    }
    return { ok: true };
  }

  let check: {
    allowed: boolean;
    hasAnySession: boolean;
    status: string;
    code?: string;
  };
  try {
    check = await checkDeviceSessionAtomic(env, callerUid, sessionId);
  } catch {
    if (failClosed) {
      return {
        ok: false,
        status: 503,
        code: 'DEVICE_SESSION_CHECK_UNAVAILABLE',
        error: 'Unable to verify device session right now. Please try again in a moment.',
      };
    }
    return { ok: true };
  }

  if (check.allowed) {
    return { ok: true };
  }

  if (check.code === 'DEVICE_SESSION_REVOKED') {
    return {
      ok: false,
      status: 401,
      code: 'DEVICE_SESSION_REVOKED',
      error: 'This device has been signed out from another session. Please sign in again.',
    };
  }
  if (check.code === 'DEVICE_SESSION_INACTIVE') {
    return {
      ok: false,
      status: 401,
      code: 'DEVICE_SESSION_INACTIVE',
      error: 'This device session is no longer active. Please sign in again.',
    };
  }
  if (check.code === 'DEVICE_SESSION_REQUIRED') {
    return {
      ok: false,
      status: 403,
      code: 'DEVICE_SESSION_REQUIRED',
      error: 'Active device session verification is required. Please refresh or sign in again.',
    };
  }
  return {
    ok: false,
    status: 403,
    code: check.code || 'DEVICE_SESSION_INVALID',
    error: 'This device session is not valid for this account. Please sign in again.',
  };
}

async function requireFirebaseUser(c: DeviceContext): Promise<VerifiedFirebaseCaller> {
  return verifyBearerHeader(c.req.header('authorization'), c.env);
}

async function requireAdminWithActiveDevice(c: DeviceContext): Promise<VerifiedFirebaseCaller> {
  const caller = await requireFirebaseUser(c);
  const check = await enforceDeviceSessionForRequest(
    c.env,
    caller.uid,
    c.req.header('x-device-session-id'),
    caller.deviceSessionId,
    { failClosed: true }
  );
  if (!check.ok) {
    throw new HttpError(check.status, check.error, check.code);
  }
  const evaluation = evaluateGoogleAdminAuth(c.env, caller);
  if (!evaluation.isAdmin) {
    if (evaluation.reason === 'email_unverified') {
      throw new HttpError(
        403,
        'Your administrator email is not verified. Please sign in with a verified Google account.',
        'EMAIL_NOT_VERIFIED'
      );
    }
    if (evaluation.reason === 'google_provider_required') {
      throw new HttpError(
        403,
        'Please sign out and sign in with Google again to refresh your verified administrator session.',
        'GOOGLE_REAUTH_REQUIRED'
      );
    }
    throw new HttpError(403, 'Administrator access is required.');
  }
  return caller;
}

export function registerDeviceSessionRoutes(app: DeviceHonoApp): void {
  // POST /api/auth/devices/register
  // Registers or validates this device session atomically against the 2-device limit per Firebase UID.
  app.post('/api/auth/devices/register', async (c) => {
    try {
      const caller = await requireFirebaseUser(c);
      const rl = await hitRateLimit(c.env, {
        bucket: `dev_reg:${caller.uid}`,
        windowMs: 60_000,
        maxCount: 30,
      }).catch(() => ({ allowed: true }));
      if (!rl.allowed) {
        return c.json({ error: 'Too many device sign-in requests. Please wait a moment.' }, 429);
      }

      const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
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

      const sessionId =
        sanitizeDeviceSessionId(rawBodySessionId) || sanitizeDeviceSessionId(rawHeaderSessionId);
      if (!sessionId) {
        throw new HttpError(400, 'A valid device session identifier is required.');
      }

      // If caller presents a device-bound custom token, validate the existing signed claim first
      // so a revoked custom token can NEVER register a brand-new session slot without fresh Google auth.
      if (caller.deviceSessionId) {
        const claimCheck = await enforceDeviceSessionForRequest(
          c.env,
          caller.uid,
          undefined,
          caller.deviceSessionId,
          { failClosed: true }
        );
        if (!claimCheck.ok) {
          return c.json(
            { ok: false, error: claimCheck.error, code: claimCheck.code },
            claimCheck.status
          );
        }
        if (
          (rawHeaderSessionId && rawHeaderSessionId !== caller.deviceSessionId) ||
          sessionId !== caller.deviceSessionId
        ) {
          return c.json(
            {
              ok: false,
              code: 'DEVICE_SESSION_MISMATCH',
              error:
                'Cannot register a different device session using an existing device-bound token. Please sign in again.',
            },
            403
          );
        }
      } else if (caller.signInProvider === 'custom') {
        return c.json(
          {
            ok: false,
            code: 'DEVICE_SESSION_INVALID',
            error: 'Fresh sign-in is required before registering this device.',
          },
          403
        );
      }

      const meta = sanitizeDeviceMeta(body);
      const result = await registerDeviceSessionAtomic(c.env, {
        userId: caller.uid,
        sessionId,
        ...meta,
      });

      if (!result.ok) {
        return c.json(
          {
            ok: false,
            code: result.code,
            error: result.error,
            ...(result.maxDevices ? { maxDevices: result.maxDevices } : {}),
            ...(result.activeDevices ? { activeDevices: result.activeDevices } : {}),
          },
          (result.status === 409 ? 409 : result.status === 403 ? 403 : 400) as 400 | 403 | 409
        );
      }

      const syncedToFirestore = await syncDeviceSessionToFirestore(c.env, result.session);

      // Mint a device-bound Firebase Custom Token only after Firestore mirrors the active session
      // so Firestore Security Rules immediately recognize the session claim without a race condition.
      const originalProvider =
        caller.signInProvider === 'custom'
          ? caller.deviceAuthProvider || 'custom'
          : caller.signInProvider || '';
      const alreadyBoundToThisSession = caller.deviceSessionId === result.session.deviceSessionId;
      let customToken: string | null = null;
      if (!alreadyBoundToThisSession && syncedToFirestore && hasServiceAccountSecret(c.env)) {
        customToken = await mintFirebaseCustomToken(c.env, caller.uid, {
          deviceSessionId: result.session.deviceSessionId,
          ...(originalProvider ? { deviceAuthProvider: originalProvider } : {}),
        }).catch(() => null);
      }

      const list = await listDeviceSessionsAtomic(c.env, caller.uid);
      return c.json({
        ok: true,
        maxDevices: list.maxDevices,
        activeCount: list.sessions.length,
        firestoreSynced: syncedToFirestore,
        ...(customToken ? { customToken } : {}),
        session: {
          ...result.session,
          isCurrent: true,
        },
      });
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      return c.json(
        { error: err instanceof Error ? err.message : 'Unable to register device.' },
        status as 400 | 401 | 403 | 500 | 503
      );
    }
  });

  // GET /api/auth/devices
  // Lists active devices for the signed-in account. Requires an active device session when enrolled.
  app.get('/api/auth/devices', async (c) => {
    try {
      const caller = await requireFirebaseUser(c);
      const currentSessionId = sanitizeDeviceSessionId(c.req.header('x-device-session-id'));
      const check = await enforceDeviceSessionForRequest(
        c.env,
        caller.uid,
        currentSessionId,
        caller.deviceSessionId,
        { failClosed: true }
      );
      if (!check.ok) {
        return c.json({ error: check.error, code: check.code }, check.status);
      }
      const effectiveCurrentId = caller.deviceSessionId || currentSessionId;

      const list = await listDeviceSessionsAtomic(c.env, caller.uid);
      return c.json({
        ok: true,
        maxDevices: list.maxDevices,
        devices: list.sessions.map((s) => ({
          deviceSessionId: s.deviceSessionId,
          deviceName: s.deviceName,
          deviceType: s.deviceType,
          browserName: s.browserName,
          status: s.status,
          createdAt: s.createdAt,
          lastActiveAt: s.lastActiveAt,
          isCurrent: Boolean(effectiveCurrentId && s.deviceSessionId === effectiveCurrentId),
        })),
      });
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      return c.json(
        { error: err instanceof Error ? err.message : 'Unable to load active devices.' },
        status as 400 | 401 | 403 | 500 | 503
      );
    }
  });

  // POST /api/auth/devices/heartbeat
  // Low-write heartbeat bound strictly to the verified caller's device session claim.
  app.post('/api/auth/devices/heartbeat', async (c) => {
    try {
      const caller = await requireFirebaseUser(c);
      const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
      const rawHeaderSessionId = (c.req.header('x-device-session-id') || '').trim();
      const rawBodySessionId =
        typeof body.deviceSessionId === 'string' ? body.deviceSessionId.trim() : '';

      const check = await enforceDeviceSessionForRequest(
        c.env,
        caller.uid,
        rawHeaderSessionId,
        caller.deviceSessionId,
        { failClosed: true }
      );
      if (!check.ok) {
        return c.json({ ok: false, error: check.error, code: check.code }, check.status);
      }

      if (rawHeaderSessionId && rawBodySessionId && rawHeaderSessionId !== rawBodySessionId) {
        return c.json(
          {
            ok: false,
            code: 'DEVICE_SESSION_MISMATCH',
            error: 'Device session header and request body do not match.',
          },
          403
        );
      }
      if (caller.deviceSessionId && rawBodySessionId && rawBodySessionId !== caller.deviceSessionId) {
        return c.json(
          {
            ok: false,
            code: 'DEVICE_SESSION_MISMATCH',
            error: 'Device session body does not match your authenticated session.',
          },
          403
        );
      }

      const sessionId =
        caller.deviceSessionId ||
        sanitizeDeviceSessionId(rawHeaderSessionId) ||
        sanitizeDeviceSessionId(rawBodySessionId);
      if (!sessionId) {
        return c.json(
          { error: 'Missing device session identifier.', code: 'DEVICE_SESSION_REQUIRED' },
          400
        );
      }

      const rl = await hitRateLimit(c.env, {
        bucket: `dev_hb:${sessionId}`,
        windowMs: 60_000,
        maxCount: 6,
      }).catch(() => ({ allowed: true }));
      if (!rl.allowed) {
        return c.json({ ok: true, throttled: true });
      }

      const rawPushId =
        typeof body.pushSubscriptionId === 'string' ? body.pushSubscriptionId.trim() : undefined;
      const pushSubscriptionId =
        rawPushId && isValidFirestoreId(rawPushId) && rawPushId.startsWith('ps_')
          ? rawPushId
          : rawPushId === ''
            ? null
            : undefined;

      const res = await heartbeatDeviceSessionAtomic(c.env, {
        userId: caller.uid,
        sessionId,
        pushSubscriptionId,
      });

      if (!res.ok || !res.session) {
        const status = res.status === 401 ? 401 : res.status === 404 ? 404 : 400;
        return c.json(
          {
            ok: false,
            code: res.code || 'DEVICE_SESSION_INVALID',
            error:
              res.code === 'DEVICE_SESSION_REVOKED'
                ? 'This device has been signed out from another session.'
                : 'Device session is no longer active.',
          },
          status as 400 | 401 | 404
        );
      }

      // Sync to Firestore only occasionally to preserve write quota
      const syncGate = await hitRateLimit(c.env, {
        bucket: `dev_hb_fs:${sessionId}`,
        windowMs: FIRESTORE_HEARTBEAT_SYNC_MS,
        maxCount: 1,
      }).catch(() => ({ allowed: false }));
      if (syncGate.allowed || pushSubscriptionId !== undefined) {
        await syncDeviceSessionToFirestore(c.env, res.session);
      }

      return c.json({ ok: true, lastActiveAt: res.session.lastActiveAt });
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      return c.json(
        { error: err instanceof Error ? err.message : 'Heartbeat failed.' },
        status as 400 | 401 | 403 | 500 | 503
      );
    }
  });

  // POST /api/auth/devices/:sessionId/revoke
  // Remotely revokes another active device belonging to the same Firebase UID.
  app.post('/api/auth/devices/:sessionId/revoke', async (c) => {
    try {
      const caller = await requireFirebaseUser(c);
      const actorSessionId = sanitizeDeviceSessionId(c.req.header('x-device-session-id'));
      const check = await enforceDeviceSessionForRequest(
        c.env,
        caller.uid,
        actorSessionId,
        caller.deviceSessionId,
        { failClosed: true }
      );
      if (!check.ok) {
        return c.json({ error: check.error, code: check.code }, check.status);
      }
      const effectiveActorId = caller.deviceSessionId || actorSessionId;

      const targetSessionId = sanitizeDeviceSessionId(c.req.param('sessionId'));
      if (!targetSessionId) {
        throw new HttpError(400, 'Invalid target device session ID.');
      }

      const res = await revokeDeviceSessionAtomic(c.env, {
        userId: caller.uid,
        targetSessionId,
        actorSessionId: effectiveActorId || undefined,
      });

      if (!res.ok || !res.session) {
        return c.json({ error: 'Device session not found.' }, 404);
      }

      const [syncSettled] = await Promise.allSettled([
        syncDeviceSessionToFirestore(c.env, res.session, 3),
        disableRevokedDevicePushSubscription(
          c.env,
          caller.uid,
          res.session.pushSubscriptionId
        ),
      ]);

      const firestoreSynced =
        syncSettled.status === 'fulfilled' && syncSettled.value === true;
      const selfRevoked = Boolean(effectiveActorId && targetSessionId === effectiveActorId);

      // Never report complete revocation while direct Firestore access could still see status='active'.
      if (!firestoreSynced) {
        return c.json(
          {
            ok: false,
            code: 'DEVICE_REVOKE_SYNC_FAILED',
            retryable: true,
            revokedInAuthState: true,
            firestoreSynced: false,
            revokedSessionId: targetSessionId,
            selfRevoked,
            error:
              'Device was signed out on the API server, but syncing revocation to Firestore failed. Direct database access may remain active until retry succeeds. Please retry.',
          },
          502
        );
      }

      return c.json({
        ok: true,
        firestoreSynced: true,
        revokedSessionId: targetSessionId,
        selfRevoked,
      });
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      return c.json(
        { error: err instanceof Error ? err.message : 'Unable to sign out device.' },
        status as 400 | 401 | 403 | 404 | 500 | 503
      );
    }
  });

  // POST /api/auth/devices/logout
  // Marks the current device session as logged_out on explicit sign-out.
  app.post('/api/auth/devices/logout', async (c) => {
    try {
      const caller = await requireFirebaseUser(c);
      const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
      const requestedSessionId =
        sanitizeDeviceSessionId(c.req.header('x-device-session-id')) ||
        sanitizeDeviceSessionId(body.deviceSessionId);
      if (caller.deviceSessionId && requestedSessionId && requestedSessionId !== caller.deviceSessionId) {
        return c.json(
          { error: 'Device session mismatch.', code: 'DEVICE_SESSION_MISMATCH' },
          403
        );
      }
      const sessionId = caller.deviceSessionId || requestedSessionId;
      if (!sessionId) {
        return c.json({ ok: true });
      }
      await logoutDeviceSessionAtomic(c.env, { userId: caller.uid, sessionId });
      if (hasServiceAccountSecret(c.env)) {
        const token = await mintServiceAccountFirestoreToken(c.env).catch(() => null);
        if (token) {
          await fsCommit(
            c.env,
            [
              {
                collection: 'deviceSessions',
                docId: sessionId,
                fields: {
                  status: 'logged_out',
                  lastActiveAt: new Date().toISOString(),
                },
                updateMaskPaths: ['status', 'lastActiveAt'],
                mustExist: true,
              },
            ],
            token
          ).catch(() => {});
        }
      }
      return c.json({ ok: true });
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      return c.json(
        { error: err instanceof Error ? err.message : 'Unable to log out device session.' },
        status as 400 | 401 | 500
      );
    }
  });

  // GET /api/admin/users/:userId/devices
  // Admin-only: lists all registered devices (active, revoked, logged_out) for a selected user.
  app.get('/api/admin/users/:userId/devices', async (c) => {
    try {
      const caller = await requireAdminWithActiveDevice(c);
      const targetUserId = (c.req.param('userId') || '').trim();
      if (!isValidFirestoreId(targetUserId)) {
        throw new HttpError(400, 'Invalid student user ID.');
      }

      const rl = await hitRateLimit(c.env, {
        bucket: `admin_dev_list:${caller.uid}`,
        windowMs: 60_000,
        maxCount: 60,
      }).catch(() => ({ allowed: true }));
      if (!rl.allowed) {
        return c.json({ error: 'Too many requests. Please wait a moment.' }, 429);
      }

      if (!c.env.CFO_STATE) {
        return c.json(
          {
            ok: false,
            code: 'DEVICE_SESSION_CHECK_UNAVAILABLE',
            error: 'Device session service is currently unavailable.',
          },
          503
        );
      }

      const effectiveAdminSessionId =
        caller.deviceSessionId || sanitizeDeviceSessionId(c.req.header('x-device-session-id'));
      const list = await listDeviceSessionsAtomic(c.env, targetUserId, { includeInactive: true });
      const activeCount = list.sessions.filter((s) => s.status === 'active').length;
      const revokedCount = list.sessions.filter((s) => s.status === 'revoked').length;

      return c.json({
        ok: true,
        userId: targetUserId,
        maxDevices: list.maxDevices,
        totalDevices: list.sessions.length,
        activeCount,
        revokedCount,
        devices: list.sessions.map((s) => ({
          deviceSessionId: s.deviceSessionId,
          deviceName: s.deviceName,
          deviceType: s.deviceType,
          browserName: s.browserName,
          status: s.status,
          createdAt: s.createdAt,
          lastActiveAt: s.lastActiveAt,
          revokedAt: s.revokedAt,
          isCurrentAdminSession: Boolean(
            targetUserId === caller.uid &&
              effectiveAdminSessionId &&
              s.deviceSessionId === effectiveAdminSessionId
          ),
        })),
      });
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      const code = err instanceof HttpError ? err.code : undefined;
      return c.json(
        {
          ok: false,
          ...(code ? { code } : {}),
          error: err instanceof Error ? err.message : 'Unable to load student devices.',
        },
        status as 400 | 401 | 403 | 429 | 500 | 503
      );
    }
  });

  // POST /api/admin/users/:userId/devices/:sessionId/revoke
  // Admin-only: remotely revokes a specific device session belonging to a student.
  app.post('/api/admin/users/:userId/devices/:sessionId/revoke', async (c) => {
    try {
      const caller = await requireAdminWithActiveDevice(c);
      const targetUserId = (c.req.param('userId') || '').trim();
      if (!isValidFirestoreId(targetUserId)) {
        throw new HttpError(400, 'Invalid student user ID.');
      }

      const targetSessionId = sanitizeDeviceSessionId(c.req.param('sessionId'));
      if (!targetSessionId) {
        throw new HttpError(400, 'Invalid target device session ID.');
      }

      const effectiveAdminSessionId =
        caller.deviceSessionId || sanitizeDeviceSessionId(c.req.header('x-device-session-id'));
      if (
        targetUserId === caller.uid &&
        effectiveAdminSessionId &&
        targetSessionId === effectiveAdminSessionId
      ) {
        return c.json(
          {
            ok: false,
            code: 'CANNOT_REVOKE_CURRENT_ADMIN_SESSION',
            error: 'You cannot revoke your own currently active admin session from this panel.',
          },
          400
        );
      }

      const rl = await hitRateLimit(c.env, {
        bucket: `admin_dev_rev:${caller.uid}`,
        windowMs: 60_000,
        maxCount: 60,
      }).catch(() => ({ allowed: true }));
      if (!rl.allowed) {
        return c.json({ error: 'Too many requests. Please wait a moment.' }, 429);
      }

      if (!c.env.CFO_STATE) {
        return c.json(
          {
            ok: false,
            code: 'DEVICE_SESSION_CHECK_UNAVAILABLE',
            error: 'Device session service is currently unavailable.',
          },
          503
        );
      }

      const res = await revokeDeviceSessionAtomic(c.env, {
        userId: targetUserId,
        targetSessionId,
        actorSessionId: effectiveAdminSessionId || `admin:${caller.uid}`,
      });

      if (!res.ok || !res.session) {
        return c.json({ ok: false, error: 'Device session not found.' }, 404);
      }

      const [syncSettled] = await Promise.allSettled([
        syncDeviceSessionToFirestore(c.env, res.session, 3),
        disableRevokedDevicePushSubscription(
          c.env,
          targetUserId,
          res.session.pushSubscriptionId
        ),
      ]);

      const firestoreSynced =
        syncSettled.status === 'fulfilled' && syncSettled.value === true;

      if (!firestoreSynced) {
        return c.json(
          {
            ok: false,
            code: 'DEVICE_REVOKE_SYNC_FAILED',
            retryable: true,
            revokedInAuthState: true,
            firestoreSynced: false,
            userId: targetUserId,
            revokedSessionId: targetSessionId,
            error:
              'Device was signed out on the API server, but syncing revocation to Firestore failed. Direct database access may remain active until retry succeeds. Please retry.',
          },
          502
        );
      }

      return c.json({
        ok: true,
        firestoreSynced: true,
        userId: targetUserId,
        revokedSessionId: targetSessionId,
        session: {
          deviceSessionId: res.session.deviceSessionId,
          deviceName: res.session.deviceName,
          deviceType: res.session.deviceType,
          browserName: res.session.browserName,
          status: res.session.status,
          createdAt: res.session.createdAt,
          lastActiveAt: res.session.lastActiveAt,
          revokedAt: res.session.revokedAt,
        },
      });
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      const code = err instanceof HttpError ? err.code : undefined;
      return c.json(
        {
          ok: false,
          ...(code ? { code } : {}),
          error: err instanceof Error ? err.message : 'Unable to sign out student device.',
        },
        status as 400 | 401 | 403 | 404 | 429 | 500 | 502 | 503
      );
    }
  });
}
