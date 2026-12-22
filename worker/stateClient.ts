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
  await callDo(env, '/kv/set', { key, value, ttlMs: ttlMs ?? null });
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
