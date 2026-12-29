import type {
  SyncedCfoAutoApprovalRecord,
  WorkerEnv,
} from './types.ts';

const GLOBAL_DO_NAME = 'global-cfo-state-v1';

function getStub(env: WorkerEnv) {
  const id = env.CFO_STATE.idFromName(GLOBAL_DO_NAME);
  return env.CFO_STATE.get(id);
}

async function callDo<T>(env: WorkerEnv, path: string, body: unknown): Promise<{ status: number; data: T }> {
  const stub = getStub(env);
  const res = await stub.fetch(`https://cfo-state.internal${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = (await res.json()) as T;
  return { status: res.status, data };
}

export async function consumeCfoNonceAtomic(
  env: WorkerEnv,
  nonce: string,
  ttlMs = 10 * 60 * 1000
): Promise<{ ok: boolean; replay: boolean; error?: string }> {
  const { status, data } = await callDo<{ ok?: boolean; replay?: boolean; error?: string }>(
    env,
    '/nonce/consume',
    { nonce, ttlMs }
  );
  if (status === 409 || data.replay) {
    return { ok: false, replay: true, error: 'Replay detected: nonce already used.' };
  }
  if (status >= 400 || !data.ok) {
    return { ok: false, replay: false, error: data.error || 'Unable to verify nonce.' };
  }
  return { ok: true, replay: false };
}

export async function checkProcessedTxAtomic(
  env: WorkerEnv,
  txId: string,
  subscriptionId: string
): Promise<{ duplicate: boolean; sameSubscription: boolean; status?: string }> {
  const { data } = await callDo<{
    duplicate?: boolean;
    sameSubscription?: boolean;
    status?: string;
  }>(env, '/tx/check', { txId, subscriptionId });
  return {
    duplicate: Boolean(data.duplicate),
    sameSubscription: Boolean(data.sameSubscription),
    status: data.status,
  };
}

export async function reserveProcessedTxAtomic(
  env: WorkerEnv,
  txId: string,
  subscriptionId: string
): Promise<{ ok: boolean; duplicate?: boolean; alreadyCommitted?: boolean }> {
  const { status, data } = await callDo<{
    ok?: boolean;
    duplicate?: boolean;
    alreadyCommitted?: boolean;
  }>(env, '/tx/reserve', { txId, subscriptionId });
  if (status === 409 || data.duplicate) {
    return { ok: false, duplicate: true };
  }
  return { ok: Boolean(data.ok), alreadyCommitted: Boolean(data.alreadyCommitted) };
}

export async function commitProcessedTxAtomic(
  env: WorkerEnv,
  txId: string,
  subscriptionId: string
): Promise<void> {
  await callDo(env, '/tx/commit', { txId, subscriptionId });
}

export async function releaseProcessedTxAtomic(
  env: WorkerEnv,
  txId: string,
  subscriptionId: string
): Promise<void> {
  await callDo(env, '/tx/release', { txId, subscriptionId });
}

export async function checkCfoSentDedupe(env: WorkerEnv, keys: string[]): Promise<boolean> {
  const { data } = await callDo<{ duplicate?: boolean }>(env, '/cfo-sent/check', { keys });
  return Boolean(data.duplicate);
}

export async function markCfoSentDedupe(env: WorkerEnv, keys: string[], ttlMs?: number): Promise<void> {
  await callDo(env, '/cfo-sent/mark', { keys, ttlMs });
}

export async function stateKvGet<T>(env: WorkerEnv, key: string): Promise<T | null> {
  const { data } = await callDo<{ found?: boolean; value?: T | null }>(env, '/kv/get', { key });
  return data.found ? (data.value ?? null) : null;
}

export async function stateKvSet(
  env: WorkerEnv,
  key: string,
  value: unknown,
  ttlMs?: number | null
): Promise<void> {
  const { status, data } = await callDo<{ ok?: boolean; error?: string }>(env, '/kv/set', {
    key,
    value,
    ttlMs: ttlMs ?? null,
  });
  if (status >= 400 || data?.ok === false) {
    throw new Error(
      `Durable Object KV write failed (HTTP ${status}${data?.error ? `: ${data.error}` : ''}).`
    );
  }
}

export async function stateKvTake<T>(env: WorkerEnv, key: string): Promise<T | null> {
  const { data } = await callDo<{ found?: boolean; value?: T | null }>(env, '/kv/take', { key });
  return data.found ? (data.value ?? null) : null;
}

export async function stateKvDelete(env: WorkerEnv, key: string): Promise<void> {
  await callDo(env, '/kv/delete', { key });
}

export async function hitRateLimit(
  env: WorkerEnv,
  params: { bucket: string; windowMs: number; maxCount: number; cooldownMs?: number }
): Promise<{ allowed: boolean; reason?: 'cooldown' | 'limit' }> {
  const { data } = await callDo<{ allowed?: boolean; reason?: 'cooldown' | 'limit' }>(
    env,
    '/ratelimit/hit',
    params
  );
  return { allowed: Boolean(data.allowed), reason: data.reason };
}

export async function acquireInFlightLock(
  env: WorkerEnv,
  lockKey: string,
  ttlMs = 30_000
): Promise<boolean> {
  const { data } = await callDo<{ acquired?: boolean }>(env, '/lock/acquire', { lockKey, ttlMs });
  return Boolean(data.acquired);
}

export async function releaseInFlightLock(env: WorkerEnv, lockKey: string): Promise<void> {
  await callDo(env, '/lock/release', { lockKey });
}

export const CFO_AUTO_APPROVAL_KV_KEY = 'setting:cfo_auto_approval';

export async function getEffectiveAutoApprovalStateFromStore(env: WorkerEnv): Promise<{
  enabled: boolean;
  source: 'firestore_synced' | 'env' | 'default_off';
  updatedBy?: string;
  updatedAt?: string;
}> {
  const synced = await stateKvGet<SyncedCfoAutoApprovalRecord>(env, CFO_AUTO_APPROVAL_KV_KEY).catch(
    () => null
  );
  if (synced && typeof synced.enabled === 'boolean') {
    return {
      enabled: synced.enabled,
      source: 'firestore_synced',
      updatedBy: synced.updatedBy,
      updatedAt: synced.updatedAt,
    };
  }
  const envRaw = (env.CFO_AUTO_APPROVAL_ENABLED || '').trim().toLowerCase();
  if (envRaw === 'true' || envRaw === 'false') {
    return {
      enabled: envRaw === 'true',
      source: 'env',
    };
  }
  // Strictly default OFF
  return {
    enabled: false,
    source: 'default_off',
  };
}

export async function saveSyncedAutoApprovalStateToStore(
  env: WorkerEnv,
  record: SyncedCfoAutoApprovalRecord
): Promise<void> {
  await stateKvSet(env, CFO_AUTO_APPROVAL_KV_KEY, {
    enabled: Boolean(record.enabled),
    updatedBy: record.updatedBy,
    updatedAt: record.updatedAt,
  });
}

// --- Atomic Device Session Management (Max 2 Devices Per Account) ---

export interface StoredDeviceSession {
  deviceSessionId: string;
  userId: string;
  deviceName: string;
  deviceType: string;
  browserName: string;
  status: 'active' | 'revoked' | 'logged_out';
  pushSubscriptionId: string | null;
  createdAt: string;
  lastActiveAt: string;
  revokedAt: string | null;
}

export interface DeviceLimitSummaryItem {
  deviceName: string;
  deviceType: string;
  browserName: string;
  lastActiveAt: string;
}

export async function registerDeviceSessionAtomic(
  env: WorkerEnv,
  params: {
    userId: string;
    sessionId: string;
    deviceName: string;
    deviceType: string;
    browserName: string;
    pushSubscriptionId?: string | null;
  }
): Promise<
  | { ok: true; session: StoredDeviceSession; reused: boolean }
  | {
      ok: false;
      status: number;
      code: string;
      error: string;
      maxDevices?: number;
      activeDevices?: DeviceLimitSummaryItem[];
    }
> {
  const { status, data } = await callDo<{
    ok?: boolean;
    session?: StoredDeviceSession;
    reused?: boolean;
    code?: string;
    error?: string;
    maxDevices?: number;
    activeDevices?: DeviceLimitSummaryItem[];
  }>(env, '/device/register', params);
  if (status >= 400 || !data.ok || !data.session) {
    return {
      ok: false,
      status,
      code: data.code || 'DEVICE_SESSION_ERROR',
      error: data.error || 'Unable to register device session.',
      maxDevices: data.maxDevices,
      activeDevices: data.activeDevices,
    };
  }
  return { ok: true, session: data.session, reused: Boolean(data.reused) };
}

export async function checkDeviceSessionAtomic(
  env: WorkerEnv,
  userId: string,
  sessionId?: string | null
): Promise<{
  allowed: boolean;
  hasAnySession: boolean;
  status: string;
  code?: string;
}> {
  const { status, data } = await callDo<{
    allowed?: boolean;
    hasAnySession?: boolean;
    status?: string;
    code?: string;
  }>(env, '/device/check', { userId, sessionId: sessionId || '' });
  if (status >= 400 || typeof data.allowed !== 'boolean') {
    throw new Error(`Device session check unavailable (status ${status}).`);
  }
  return {
    allowed: data.allowed,
    hasAnySession: Boolean(data.hasAnySession),
    status: data.status || 'unknown',
    code: data.code,
  };
}

export async function heartbeatDeviceSessionAtomic(
  env: WorkerEnv,
  params: { userId: string; sessionId: string; pushSubscriptionId?: string | null }
): Promise<{ ok: boolean; status: number; code?: string; session?: StoredDeviceSession }> {
  const { status, data } = await callDo<{
    ok?: boolean;
    code?: string;
    session?: StoredDeviceSession;
  }>(env, '/device/heartbeat', params);
  return { ok: Boolean(data.ok), status, code: data.code, session: data.session };
}

export async function listDeviceSessionsAtomic(
  env: WorkerEnv,
  userId: string,
  options?: { includeInactive?: boolean }
): Promise<{ maxDevices: number; sessions: StoredDeviceSession[] }> {
  const payload = options?.includeInactive
    ? { userId, includeInactive: true }
    : { userId };
  const { data } = await callDo<{
    maxDevices?: number;
    sessions?: StoredDeviceSession[];
  }>(env, '/device/list', payload);
  return {
    maxDevices: Number(data.maxDevices || 2),
    sessions: Array.isArray(data.sessions) ? data.sessions : [],
  };
}

export async function revokeDeviceSessionAtomic(
  env: WorkerEnv,
  params: { userId: string; targetSessionId: string; actorSessionId?: string }
): Promise<{ ok: boolean; status: number; session?: StoredDeviceSession; error?: string }> {
  const { status, data } = await callDo<{
    ok?: boolean;
    session?: StoredDeviceSession;
    error?: string;
  }>(env, '/device/revoke', params);
  return { ok: Boolean(data.ok), status, session: data.session, error: data.error };
}

export async function logoutDeviceSessionAtomic(
  env: WorkerEnv,
  params: { userId: string; sessionId: string }
): Promise<void> {
  await callDo(env, '/device/logout', params);
}

// --- Atomic Gmail OTP Challenge Management ---

export async function issueOtpChallengeAtomic(
  env: WorkerEnv,
  params: {
    canonicalEmail: string;
    purpose?: string;
    ip: string;
    challengeId: string;
    otpSalt: string;
    otpHash: string;
    isDecoy?: boolean;
    ttlMs?: number;
    cooldownMs?: number;
  }
): Promise<
  | { ok: true; challengeId: string; expiresInSeconds: number; resendCooldownSeconds: number }
  | { ok: false; status: number; code: string; error: string; retryAfterSeconds?: number }
> {
  const { status, data } = await callDo<{
    ok?: boolean;
    challengeId?: string;
    expiresInSeconds?: number;
    resendCooldownSeconds?: number;
    code?: string;
    error?: string;
    retryAfterSeconds?: number;
  }>(env, '/otp/issue', params);
  if (status >= 400 || !data.ok || !data.challengeId) {
    return {
      ok: false,
      status,
      code: data.code || 'OTP_ISSUE_FAILED',
      error: data.error || 'Unable to issue verification code.',
      ...(typeof data.retryAfterSeconds === 'number'
        ? { retryAfterSeconds: data.retryAfterSeconds }
        : {}),
    };
  }
  return {
    ok: true,
    challengeId: data.challengeId,
    expiresInSeconds: Number(data.expiresInSeconds || 300),
    resendCooldownSeconds: Number(data.resendCooldownSeconds || 60),
  };
}

export async function rollbackOtpChallengeAtomic(
  env: WorkerEnv,
  params: { challengeId: string; canonicalEmail: string; purpose?: string; ip: string }
): Promise<void> {
  await callDo(env, '/otp/rollback', params);
}

export async function verifyOtpChallengeAtomic(
  env: WorkerEnv,
  params: {
    challengeId: string;
    canonicalEmail: string;
    purpose?: string;
    otp: string;
    ip: string;
  }
): Promise<
  | { ok: true; challengeId: string }
  | {
      ok: false;
      status: number;
      code: string;
      error: string;
      attemptsRemaining?: number;
      retryAfterSeconds?: number;
    }
> {
  const { status, data } = await callDo<{
    ok?: boolean;
    verified?: boolean;
    challengeId?: string;
    code?: string;
    error?: string;
    attemptsRemaining?: number;
    retryAfterSeconds?: number;
  }>(env, '/otp/verify', params);
  if (status >= 400 || !data.ok || !data.verified) {
    return {
      ok: false,
      status,
      code: data.code || 'OTP_INVALID',
      error: data.error || 'Verification code is invalid or expired.',
      ...(typeof data.attemptsRemaining === 'number'
        ? { attemptsRemaining: data.attemptsRemaining }
        : {}),
      ...(typeof data.retryAfterSeconds === 'number'
        ? { retryAfterSeconds: data.retryAfterSeconds }
        : {}),
    };
  }
  return { ok: true, challengeId: data.challengeId || params.challengeId };
}
