import type { DurableObjectState } from '@cloudflare/workers-types';

const CFO_NONCE_TTL_MS = 10 * 60 * 1000;
const CFO_TX_DEDUPE_TTL_MS = 365 * 24 * 60 * 60 * 1000; // 1 year persistent duplicate protection
const CFO_TX_RESERVE_TTL_MS = 60 * 1000; // 60s reservation lease while committing to Firestore
const CFO_SENT_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours (matches Apps Script cache TTL)
const DEFAULT_LOCK_TTL_MS = 30 * 1000;

/**
 * Atomic SQLite-backed Durable Object for all persistent coordination in
 * the English Paradise Cloudflare API Worker.
 *
 * Provides strong single-threaded atomicity for:
 *  - HMAC nonce replay protection
 *  - Cross-subscription duplicate payment transaction locking & ledger
 *  - Outbound CFO Apps Script deduplication
 *  - Synced CFO Auto Approval setting (default OFF)
 *  - Admin email notification config & Gmail OAuth tokens/CSRF state
 *  - Rate limiting & short-lived in-flight locks
 */
export class CfoStateDurableObject {
  private readonly ctx: DurableObjectState;
  private initialized = false;

  constructor(ctx: DurableObjectState) {
    this.ctx = ctx;
  }

  private ensureSchema(): void {
    if (this.initialized) return;
    const sql = this.ctx.storage.sql;
    sql.exec(`
      CREATE TABLE IF NOT EXISTS nonces (
        nonce TEXT PRIMARY KEY,
        expires_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS processed_txs (
        tx_id TEXT PRIMARY KEY,
        subscription_id TEXT NOT NULL,
        status TEXT NOT NULL,
        expires_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS cfo_sent (
        dedupe_key TEXT PRIMARY KEY,
        expires_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS kv_state (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        expires_at INTEGER
      );
      CREATE TABLE IF NOT EXISTS rate_limits (
        bucket TEXT PRIMARY KEY,
        count INTEGER NOT NULL,
        reset_at INTEGER NOT NULL,
        last_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS inflight_locks (
        lock_key TEXT PRIMARY KEY,
        expires_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS device_sessions (
        session_id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        device_name TEXT NOT NULL,
        device_type TEXT NOT NULL,
        browser_name TEXT NOT NULL,
        status TEXT NOT NULL,
        push_subscription_id TEXT,
        created_at INTEGER NOT NULL,
        last_active_at INTEGER NOT NULL,
        revoked_at INTEGER,
        revoked_by_session_id TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_device_sessions_user_status ON device_sessions(user_id, status);
      CREATE TABLE IF NOT EXISTS otp_challenges (
        challenge_id TEXT PRIMARY KEY,
        canonical_email TEXT NOT NULL,
        purpose TEXT NOT NULL,
        otp_salt TEXT NOT NULL,
        otp_hash TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        max_attempts INTEGER NOT NULL DEFAULT 5,
        status TEXT NOT NULL,
        is_decoy INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        consumed_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_otp_challenges_email_status ON otp_challenges(canonical_email, purpose, status);
      CREATE TABLE IF NOT EXISTS sheets_sync_outbox (
        event_id TEXT PRIMARY KEY,
        entity_type TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        operation TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        status TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        max_attempts INTEGER NOT NULL DEFAULT 8,
        next_retry_at INTEGER NOT NULL,
        lease_expires_at INTEGER,
        last_error TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        completed_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_sheets_outbox_status_retry ON sheets_sync_outbox(status, next_retry_at);
      CREATE TABLE IF NOT EXISTS writing_daily_quotas (
        student_id TEXT NOT NULL,
        yangon_date TEXT NOT NULL,
        reserved_count INTEGER NOT NULL DEFAULT 0,
        reserved_ids_json TEXT NOT NULL DEFAULT '[]',
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (student_id, yangon_date)
      );
      CREATE TABLE IF NOT EXISTS writing_ai_jobs (
        job_id TEXT PRIMARY KEY,
        submission_id TEXT NOT NULL UNIQUE,
        idempotency_key TEXT NOT NULL UNIQUE,
        student_id TEXT NOT NULL,
        student_name TEXT NOT NULL,
        assignment_title TEXT NOT NULL,
        yangon_date TEXT NOT NULL,
        status TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        max_attempts INTEGER NOT NULL DEFAULT 6,
        next_retry_at INTEGER NOT NULL,
        lease_expires_at INTEGER,
        processing_started_at INTEGER,
        last_error_code TEXT,
        last_error_category TEXT,
        last_error_message TEXT,
        last_http_status INTEGER,
        cached_feedback_json TEXT,
        model_used TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        completed_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_writing_ai_jobs_status_retry ON writing_ai_jobs(status, next_retry_at);
      CREATE INDEX IF NOT EXISTS idx_writing_ai_jobs_student ON writing_ai_jobs(student_id, created_at DESC);
    `);
    this.initialized = true;
  }

  private pruneExpired(now: number): void {
    const sql = this.ctx.storage.sql;
    sql.exec('DELETE FROM nonces WHERE expires_at <= ?', now);
    sql.exec('DELETE FROM processed_txs WHERE expires_at <= ?', now);
    sql.exec('DELETE FROM cfo_sent WHERE expires_at <= ?', now);
    sql.exec('DELETE FROM kv_state WHERE expires_at IS NOT NULL AND expires_at <= ?', now);
    sql.exec('DELETE FROM rate_limits WHERE reset_at <= ?', now);
    sql.exec('DELETE FROM inflight_locks WHERE expires_at <= ?', now);
    sql.exec('DELETE FROM otp_challenges WHERE expires_at <= ?', now - 15 * 60 * 1000);
  }

  private json(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  async fetch(request: Request): Promise<Response> {
    this.ensureSchema();
    const sql = this.ctx.storage.sql;
    const url = new URL(request.url);
    const now = Date.now();
    this.pruneExpired(now);

    try {
      const path = url.pathname;

      // 1. Atomic nonce check & consume (replay protection)
      if (path === '/nonce/consume' && request.method === 'POST') {
        const body = (await request.json()) as { nonce?: string; ttlMs?: number };
        const nonce = typeof body.nonce === 'string' ? body.nonce.trim().toLowerCase() : '';
        if (!/^[a-f0-9]{16,128}$/.test(nonce)) {
          return this.json({ ok: false, error: 'invalid_nonce' }, 400);
        }
        const existing = sql
          .exec('SELECT expires_at FROM nonces WHERE nonce = ?', nonce)
          .toArray();
        if (existing.length > 0 && Number(existing[0].expires_at) > now) {
          return this.json({ ok: false, replay: true }, 409);
        }
        const ttlMs = Math.max(10_000, Math.min(24 * 60 * 60 * 1000, Number(body.ttlMs || CFO_NONCE_TTL_MS)));
        sql.exec(
          'INSERT OR REPLACE INTO nonces (nonce, expires_at) VALUES (?, ?)',
          nonce,
          now + ttlMs
        );
        return this.json({ ok: true, replay: false });
      }

      // 2. Atomic duplicate payment transaction reserve / commit / release / check
      if (path === '/tx/check' && request.method === 'POST') {
        const body = (await request.json()) as { txId?: string; subscriptionId?: string };
        const txId = typeof body.txId === 'string' ? body.txId.trim().toLowerCase() : '';
        const subscriptionId = typeof body.subscriptionId === 'string' ? body.subscriptionId.trim() : '';
        if (!txId) return this.json({ ok: true, duplicate: false, sameSubscription: false });
        const rows = sql
          .exec('SELECT subscription_id, status, expires_at FROM processed_txs WHERE tx_id = ?', txId)
          .toArray();
        if (rows.length === 0 || Number(rows[0].expires_at) <= now) {
          return this.json({ ok: true, duplicate: false, sameSubscription: false });
        }
        const existingSubId = String(rows[0].subscription_id);
        const existingStatus = String(rows[0].status);
        const sameSubscription = existingSubId === subscriptionId;
        return this.json({
          ok: true,
          duplicate: !sameSubscription,
          sameSubscription,
          status: existingStatus,
          existingSubscriptionId: existingSubId,
        });
      }

      if (path === '/tx/reserve' && request.method === 'POST') {
        const body = (await request.json()) as { txId?: string; subscriptionId?: string };
        const txId = typeof body.txId === 'string' ? body.txId.trim().toLowerCase() : '';
        const subscriptionId = typeof body.subscriptionId === 'string' ? body.subscriptionId.trim() : '';
        if (!txId || !subscriptionId) {
          return this.json({ ok: false, error: 'missing_tx_or_sub' }, 400);
        }
        const rows = sql
          .exec('SELECT subscription_id, status, expires_at FROM processed_txs WHERE tx_id = ?', txId)
          .toArray();
        if (rows.length > 0 && Number(rows[0].expires_at) > now) {
          const existingSubId = String(rows[0].subscription_id);
          const existingStatus = String(rows[0].status);
          if (existingSubId !== subscriptionId) {
            return this.json({
              ok: false,
              duplicate: true,
              status: existingStatus,
            }, 409);
          }
          if (existingStatus === 'committed') {
            return this.json({
              ok: true,
              alreadyCommitted: true,
              status: 'committed',
            });
          }
        }
        sql.exec(
          'INSERT OR REPLACE INTO processed_txs (tx_id, subscription_id, status, expires_at) VALUES (?, ?, ?, ?)',
          txId,
          subscriptionId,
          'reserved',
          now + CFO_TX_RESERVE_TTL_MS
        );
        return this.json({ ok: true, reserved: true });
      }

      if (path === '/tx/commit' && request.method === 'POST') {
        const body = (await request.json()) as { txId?: string; subscriptionId?: string };
        const txId = typeof body.txId === 'string' ? body.txId.trim().toLowerCase() : '';
        const subscriptionId = typeof body.subscriptionId === 'string' ? body.subscriptionId.trim() : '';
        if (!txId || !subscriptionId) {
          return this.json({ ok: false, error: 'missing_tx_or_sub' }, 400);
        }
        sql.exec(
          'INSERT OR REPLACE INTO processed_txs (tx_id, subscription_id, status, expires_at) VALUES (?, ?, ?, ?)',
          txId,
          subscriptionId,
          'committed',
          now + CFO_TX_DEDUPE_TTL_MS
        );
        return this.json({ ok: true, committed: true });
      }

      if (path === '/tx/release' && request.method === 'POST') {
        const body = (await request.json()) as { txId?: string; subscriptionId?: string };
        const txId = typeof body.txId === 'string' ? body.txId.trim().toLowerCase() : '';
        const subscriptionId = typeof body.subscriptionId === 'string' ? body.subscriptionId.trim() : '';
        if (txId && subscriptionId) {
          sql.exec(
            'DELETE FROM processed_txs WHERE tx_id = ? AND subscription_id = ? AND status = ?',
            txId,
            subscriptionId,
            'reserved'
          );
        }
        return this.json({ ok: true });
      }

      // 3. Outbound CFO Apps Script deduplication
      if (path === '/cfo-sent/check' && request.method === 'POST') {
        const body = (await request.json()) as { keys?: string[] };
        const keys = Array.isArray(body.keys)
          ? body.keys.filter((k): k is string => typeof k === 'string' && k.length > 0 && k.length <= 200)
          : [];
        for (const k of keys) {
          const rows = sql
            .exec('SELECT expires_at FROM cfo_sent WHERE dedupe_key = ?', k)
            .toArray();
          if (rows.length > 0 && Number(rows[0].expires_at) > now) {
            return this.json({ ok: true, duplicate: true, matchedKey: k });
          }
        }
        return this.json({ ok: true, duplicate: false });
      }

      if (path === '/cfo-sent/mark' && request.method === 'POST') {
        const body = (await request.json()) as { keys?: string[]; ttlMs?: number };
        const keys = Array.isArray(body.keys)
          ? body.keys.filter((k): k is string => typeof k === 'string' && k.length > 0 && k.length <= 200)
          : [];
        const ttlMs = Math.max(60_000, Math.min(24 * 60 * 60 * 1000, Number(body.ttlMs || CFO_SENT_TTL_MS)));
        for (const k of keys) {
          sql.exec(
            'INSERT OR REPLACE INTO cfo_sent (dedupe_key, expires_at) VALUES (?, ?)',
            k,
            now + ttlMs
          );
        }
        return this.json({ ok: true });
      }

      // 4. Generic KV state (auto-approval flag, admin email config, Gmail OAuth tokens/CSRF state)
      if (path === '/kv/get' && request.method === 'POST') {
        const body = (await request.json()) as { key?: string };
        const key = typeof body.key === 'string' ? body.key.trim() : '';
        if (!key) return this.json({ ok: false, error: 'missing_key' }, 400);
        const rows = sql
          .exec('SELECT value_json, expires_at FROM kv_state WHERE key = ?', key)
          .toArray();
        if (rows.length === 0) return this.json({ ok: true, found: false, value: null });
        const exp = rows[0].expires_at;
        if (exp !== null && exp !== undefined && Number(exp) <= now) {
          sql.exec('DELETE FROM kv_state WHERE key = ?', key);
          return this.json({ ok: true, found: false, value: null });
        }
        try {
          return this.json({ ok: true, found: true, value: JSON.parse(String(rows[0].value_json)) });
        } catch {
          return this.json({ ok: true, found: false, value: null });
        }
      }

      if (path === '/kv/set' && request.method === 'POST') {
        const body = (await request.json()) as { key?: string; value?: unknown; ttlMs?: number | null };
        const key = typeof body.key === 'string' ? body.key.trim() : '';
        if (!key || key.length > 260) return this.json({ ok: false, error: 'invalid_key' }, 400);
        const expiresAt =
          typeof body.ttlMs === 'number' && Number.isFinite(body.ttlMs) && body.ttlMs > 0
            ? now + Math.floor(body.ttlMs)
            : null;
        sql.exec(
          'INSERT OR REPLACE INTO kv_state (key, value_json, expires_at) VALUES (?, ?, ?)',
          key,
          JSON.stringify(body.value ?? null),
          expiresAt
        );
        return this.json({ ok: true });
      }

      if (path === '/kv/take' && request.method === 'POST') {
        const body = (await request.json()) as { key?: string };
        const key = typeof body.key === 'string' ? body.key.trim() : '';
        if (!key) return this.json({ ok: false, error: 'missing_key' }, 400);
        const rows = sql
          .exec('SELECT value_json, expires_at FROM kv_state WHERE key = ?', key)
          .toArray();
        sql.exec('DELETE FROM kv_state WHERE key = ?', key);
        if (rows.length === 0) return this.json({ ok: true, found: false, value: null });
        const exp = rows[0].expires_at;
        if (exp !== null && exp !== undefined && Number(exp) <= now) {
          return this.json({ ok: true, found: false, value: null });
        }
        try {
          return this.json({ ok: true, found: true, value: JSON.parse(String(rows[0].value_json)) });
        } catch {
          return this.json({ ok: true, found: false, value: null });
        }
      }

      if (path === '/kv/delete' && request.method === 'POST') {
        const body = (await request.json()) as { key?: string };
        const key = typeof body.key === 'string' ? body.key.trim() : '';
        if (key) {
          sql.exec('DELETE FROM kv_state WHERE key = ?', key);
        }
        return this.json({ ok: true });
      }

      // 5. Atomic rate limiting
      if (path === '/ratelimit/hit' && request.method === 'POST') {
        const body = (await request.json()) as {
          bucket?: string;
          windowMs?: number;
          maxCount?: number;
          cooldownMs?: number;
        };
        const bucket = typeof body.bucket === 'string' ? body.bucket.trim().slice(0, 200) : '';
        const windowMs = Math.max(1000, Number(body.windowMs || 15 * 60 * 1000));
        const maxCount = Math.max(1, Number(body.maxCount || 10));
        const cooldownMs = Math.max(0, Number(body.cooldownMs || 0));
        if (!bucket) return this.json({ ok: false, error: 'missing_bucket' }, 400);

        const rows = sql
          .exec('SELECT count, reset_at, last_at FROM rate_limits WHERE bucket = ?', bucket)
          .toArray();

        if (rows.length === 0 || Number(rows[0].reset_at) <= now) {
          sql.exec(
            'INSERT OR REPLACE INTO rate_limits (bucket, count, reset_at, last_at) VALUES (?, ?, ?, ?)',
            bucket,
            1,
            now + windowMs,
            now
          );
          return this.json({ ok: true, allowed: true, count: 1 });
        }

        const currentCount = Number(rows[0].count);
        const resetAt = Number(rows[0].reset_at);
        const lastAt = Number(rows[0].last_at);

        if (cooldownMs > 0 && now - lastAt < cooldownMs) {
          return this.json({ ok: true, allowed: false, reason: 'cooldown', count: currentCount });
        }
        if (currentCount >= maxCount) {
          return this.json({ ok: true, allowed: false, reason: 'limit', count: currentCount });
        }

        sql.exec(
          'UPDATE rate_limits SET count = ?, last_at = ? WHERE bucket = ?',
          currentCount + 1,
          now,
          bucket
        );
        return this.json({ ok: true, allowed: true, count: currentCount + 1 });
      }

      // 6. Atomic short-lived in-flight locks
      if (path === '/lock/acquire' && request.method === 'POST') {
        const body = (await request.json()) as { lockKey?: string; ttlMs?: number };
        const lockKey = typeof body.lockKey === 'string' ? body.lockKey.trim().slice(0, 200) : '';
        const ttlMs = Math.max(1000, Math.min(5 * 60 * 1000, Number(body.ttlMs || DEFAULT_LOCK_TTL_MS)));
        if (!lockKey) return this.json({ ok: false, error: 'missing_lock_key' }, 400);

        const rows = sql
          .exec('SELECT expires_at FROM inflight_locks WHERE lock_key = ?', lockKey)
          .toArray();
        if (rows.length > 0 && Number(rows[0].expires_at) > now) {
          return this.json({ ok: true, acquired: false });
        }
        sql.exec(
          'INSERT OR REPLACE INTO inflight_locks (lock_key, expires_at) VALUES (?, ?)',
          lockKey,
          now + ttlMs
        );
        return this.json({ ok: true, acquired: true });
      }

      if (path === '/lock/release' && request.method === 'POST') {
        const body = (await request.json()) as { lockKey?: string };
        const lockKey = typeof body.lockKey === 'string' ? body.lockKey.trim().slice(0, 200) : '';
        if (lockKey) {
          sql.exec('DELETE FROM inflight_locks WHERE lock_key = ?', lockKey);
        }
        return this.json({ ok: true });
      }

      // 7. Atomic max-2-devices-per-account session management (by Firebase UID)
      const MAX_DEVICES_PER_ACCOUNT = 2;
      const SESSION_ID_RE = /^[a-zA-Z0-9_-]{16,96}$/;
      const formatDeviceRow = (r: Record<string, unknown>) => ({
        deviceSessionId: String(r.session_id),
        userId: String(r.user_id),
        deviceName: String(r.device_name),
        deviceType: String(r.device_type),
        browserName: String(r.browser_name),
        status: String(r.status),
        pushSubscriptionId: r.push_subscription_id ? String(r.push_subscription_id) : null,
        createdAt: new Date(Number(r.created_at)).toISOString(),
        lastActiveAt: new Date(Number(r.last_active_at)).toISOString(),
        revokedAt: r.revoked_at ? new Date(Number(r.revoked_at)).toISOString() : null,
      });

      if (path === '/device/register' && request.method === 'POST') {
        const body = (await request.json()) as {
          userId?: string;
          sessionId?: string;
          deviceName?: string;
          deviceType?: string;
          browserName?: string;
          pushSubscriptionId?: string | null;
        };
        const userId = typeof body.userId === 'string' ? body.userId.trim() : '';
        const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : '';
        const deviceName = String(body.deviceName || 'Unknown device').trim().slice(0, 100);
        const deviceType = String(body.deviceType || 'unknown').trim().slice(0, 24);
        const browserName = String(body.browserName || 'Browser').trim().slice(0, 60);
        const pushSubscriptionId =
          typeof body.pushSubscriptionId === 'string' && body.pushSubscriptionId.trim()
            ? body.pushSubscriptionId.trim().slice(0, 128)
            : null;

        if (!userId || !SESSION_ID_RE.test(sessionId)) {
          return this.json({ ok: false, error: 'invalid_device_session' }, 400);
        }

        const existingRows = sql
          .exec(
            'SELECT session_id, user_id, device_name, device_type, browser_name, status, push_subscription_id, created_at, last_active_at, revoked_at FROM device_sessions WHERE session_id = ?',
            sessionId
          )
          .toArray();

        if (existingRows.length > 0) {
          const row = existingRows[0];
          const existingUid = String(row.user_id);
          const existingStatus = String(row.status);
          if (existingUid !== userId) {
            return this.json(
              { ok: false, code: 'DEVICE_SESSION_MISMATCH', error: 'Session belongs to another account.' },
              403
            );
          }
          if (existingStatus === 'revoked') {
            return this.json(
              {
                ok: false,
                code: 'DEVICE_SESSION_REVOKED',
                error: 'This device session has been signed out and cannot be reused.',
              },
              403
            );
          }
          if (existingStatus === 'active') {
            const nextPushId = pushSubscriptionId ?? (row.push_subscription_id ? String(row.push_subscription_id) : null);
            sql.exec(
              'UPDATE device_sessions SET device_name = ?, device_type = ?, browser_name = ?, push_subscription_id = ?, last_active_at = ? WHERE session_id = ?',
              deviceName,
              deviceType,
              browserName,
              nextPushId,
              now,
              sessionId
            );
            const updated = {
              ...row,
              device_name: deviceName,
              device_type: deviceType,
              browser_name: browserName,
              push_subscription_id: nextPushId,
              last_active_at: now,
            };
            return this.json({
              ok: true,
              session: formatDeviceRow(updated),
              reused: true,
            });
          }
          // Logged-out session re-login must still pass atomic active device count check
        }

        const activeRows = sql
          .exec(
            'SELECT session_id, user_id, device_name, device_type, browser_name, status, push_subscription_id, created_at, last_active_at, revoked_at FROM device_sessions WHERE user_id = ? AND status = ? ORDER BY last_active_at DESC',
            userId,
            'active'
          )
          .toArray();

        if (activeRows.length >= MAX_DEVICES_PER_ACCOUNT) {
          return this.json(
            {
              ok: false,
              code: 'DEVICE_LIMIT_EXCEEDED',
              maxDevices: MAX_DEVICES_PER_ACCOUNT,
              activeCount: activeRows.length,
              activeDevices: activeRows.map((r) => ({
                deviceName: String(r.device_name),
                deviceType: String(r.device_type),
                browserName: String(r.browser_name),
                lastActiveAt: new Date(Number(r.last_active_at)).toISOString(),
              })),
              error:
                'Maximum of 2 active devices reached. Please sign out from one of your existing devices before using this device.',
            },
            409
          );
        }

        if (existingRows.length > 0) {
          sql.exec(
            'UPDATE device_sessions SET device_name = ?, device_type = ?, browser_name = ?, status = ?, push_subscription_id = ?, last_active_at = ? WHERE session_id = ?',
            deviceName,
            deviceType,
            browserName,
            'active',
            pushSubscriptionId,
            now,
            sessionId
          );
          const createdAt = Number(existingRows[0].created_at);
          return this.json({
            ok: true,
            session: formatDeviceRow({
              session_id: sessionId,
              user_id: userId,
              device_name: deviceName,
              device_type: deviceType,
              browser_name: browserName,
              status: 'active',
              push_subscription_id: pushSubscriptionId,
              created_at: createdAt,
              last_active_at: now,
              revoked_at: null,
            }),
            reused: false,
          });
        }

        sql.exec(
          'INSERT INTO device_sessions (session_id, user_id, device_name, device_type, browser_name, status, push_subscription_id, created_at, last_active_at, revoked_at, revoked_by_session_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)',
          sessionId,
          userId,
          deviceName,
          deviceType,
          browserName,
          'active',
          pushSubscriptionId,
          now,
          now
        );
        return this.json({
          ok: true,
          session: formatDeviceRow({
            session_id: sessionId,
            user_id: userId,
            device_name: deviceName,
            device_type: deviceType,
            browser_name: browserName,
            status: 'active',
            push_subscription_id: pushSubscriptionId,
            created_at: now,
            last_active_at: now,
            revoked_at: null,
          }),
          reused: false,
        });
      }

      if (path === '/device/check' && request.method === 'POST') {
        const body = (await request.json()) as { userId?: string; sessionId?: string };
        const userId = typeof body.userId === 'string' ? body.userId.trim() : '';
        const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : '';
        if (!userId) return this.json({ ok: false, allowed: false, code: 'INVALID_USER' }, 400);

        const anyRows = sql
          .exec('SELECT COUNT(*) AS cnt FROM device_sessions WHERE user_id = ?', userId)
          .toArray();
        const hasAnySession = Number(anyRows[0]?.cnt ?? 0) > 0;

        if (!sessionId) {
          return this.json({
            ok: true,
            allowed: !hasAnySession,
            hasAnySession,
            status: hasAnySession ? 'missing' : 'unenrolled',
            code: hasAnySession ? 'DEVICE_SESSION_REQUIRED' : undefined,
          });
        }

        if (!SESSION_ID_RE.test(sessionId)) {
          return this.json({
            ok: true,
            allowed: false,
            hasAnySession,
            status: 'invalid',
            code: 'DEVICE_SESSION_INVALID',
          });
        }

        const rows = sql
          .exec('SELECT user_id, status FROM device_sessions WHERE session_id = ?', sessionId)
          .toArray();
        if (rows.length === 0) {
          return this.json({
            ok: true,
            allowed: false,
            hasAnySession,
            status: 'unknown',
            code: 'DEVICE_SESSION_UNKNOWN',
          });
        }

        const rowUid = String(rows[0].user_id);
        const status = String(rows[0].status);
        if (rowUid !== userId) {
          return this.json({
            ok: true,
            allowed: false,
            hasAnySession,
            status: 'mismatch',
            code: 'DEVICE_SESSION_MISMATCH',
          });
        }
        if (status === 'revoked') {
          return this.json({
            ok: true,
            allowed: false,
            hasAnySession,
            status: 'revoked',
            code: 'DEVICE_SESSION_REVOKED',
          });
        }
        if (status !== 'active') {
          return this.json({
            ok: true,
            allowed: false,
            hasAnySession,
            status,
            code: 'DEVICE_SESSION_INACTIVE',
          });
        }
        return this.json({ ok: true, allowed: true, hasAnySession, status: 'active' });
      }

      if (path === '/device/heartbeat' && request.method === 'POST') {
        const body = (await request.json()) as {
          userId?: string;
          sessionId?: string;
          pushSubscriptionId?: string | null;
        };
        const userId = typeof body.userId === 'string' ? body.userId.trim() : '';
        const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : '';
        const pushSubscriptionId =
          typeof body.pushSubscriptionId === 'string' && body.pushSubscriptionId.trim()
            ? body.pushSubscriptionId.trim().slice(0, 128)
            : undefined;
        if (!userId || !SESSION_ID_RE.test(sessionId)) {
          return this.json({ ok: false, error: 'invalid_device_session' }, 400);
        }
        const rows = sql
          .exec(
            'SELECT session_id, user_id, device_name, device_type, browser_name, status, push_subscription_id, created_at, last_active_at, revoked_at FROM device_sessions WHERE session_id = ? AND user_id = ?',
            sessionId,
            userId
          )
          .toArray();
        if (rows.length === 0) {
          return this.json({ ok: false, code: 'DEVICE_SESSION_UNKNOWN' }, 404);
        }
        const status = String(rows[0].status);
        if (status === 'revoked') {
          return this.json({ ok: false, code: 'DEVICE_SESSION_REVOKED' }, 401);
        }
        if (status !== 'active') {
          return this.json({ ok: false, code: 'DEVICE_SESSION_INACTIVE' }, 401);
        }
        const nextPushId =
          pushSubscriptionId !== undefined
            ? pushSubscriptionId
            : rows[0].push_subscription_id
              ? String(rows[0].push_subscription_id)
              : null;
        sql.exec(
          'UPDATE device_sessions SET last_active_at = ?, push_subscription_id = ? WHERE session_id = ?',
          now,
          nextPushId,
          sessionId
        );
        return this.json({
          ok: true,
          session: formatDeviceRow({ ...rows[0], last_active_at: now, push_subscription_id: nextPushId }),
        });
      }

      if (path === '/device/list' && request.method === 'POST') {
        const body = (await request.json()) as { userId?: string; includeInactive?: boolean };
        const userId = typeof body.userId === 'string' ? body.userId.trim() : '';
        const includeInactive = body.includeInactive === true;
        if (!userId) return this.json({ ok: false, error: 'missing_user' }, 400);
        const rows = includeInactive
          ? sql
              .exec(
                'SELECT session_id, user_id, device_name, device_type, browser_name, status, push_subscription_id, created_at, last_active_at, revoked_at FROM device_sessions WHERE user_id = ? ORDER BY last_active_at DESC',
                userId
              )
              .toArray()
          : sql
              .exec(
                'SELECT session_id, user_id, device_name, device_type, browser_name, status, push_subscription_id, created_at, last_active_at, revoked_at FROM device_sessions WHERE user_id = ? AND status = ? ORDER BY last_active_at DESC',
                userId,
                'active'
              )
              .toArray();
        const statusRank = (s: unknown) => (s === 'active' ? 0 : s === 'revoked' ? 1 : 2);
        const ordered = includeInactive
          ? [...rows].sort((a, b) => {
              const rankDiff = statusRank(a.status) - statusRank(b.status);
              if (rankDiff !== 0) return rankDiff;
              return Number(b.last_active_at) - Number(a.last_active_at);
            })
          : rows;
        return this.json({
          ok: true,
          maxDevices: MAX_DEVICES_PER_ACCOUNT,
          sessions: ordered.map(formatDeviceRow),
        });
      }

      if (path === '/device/revoke' && request.method === 'POST') {
        const body = (await request.json()) as {
          userId?: string;
          targetSessionId?: string;
          actorSessionId?: string;
        };
        const userId = typeof body.userId === 'string' ? body.userId.trim() : '';
        const targetSessionId = typeof body.targetSessionId === 'string' ? body.targetSessionId.trim() : '';
        const actorSessionId = typeof body.actorSessionId === 'string' ? body.actorSessionId.trim() : '';
        if (!userId || !SESSION_ID_RE.test(targetSessionId)) {
          return this.json({ ok: false, error: 'invalid_device_session' }, 400);
        }
        const rows = sql
          .exec(
            'SELECT session_id, user_id, device_name, device_type, browser_name, status, push_subscription_id, created_at, last_active_at, revoked_at FROM device_sessions WHERE session_id = ? AND user_id = ?',
            targetSessionId,
            userId
          )
          .toArray();
        if (rows.length === 0) {
          return this.json({ ok: false, error: 'device_not_found' }, 404);
        }
        sql.exec(
          'UPDATE device_sessions SET status = ?, revoked_at = ?, revoked_by_session_id = ? WHERE session_id = ? AND user_id = ?',
          'revoked',
          now,
          actorSessionId || null,
          targetSessionId,
          userId
        );
        return this.json({
          ok: true,
          session: formatDeviceRow({ ...rows[0], status: 'revoked', revoked_at: now }),
        });
      }

      if (path === '/device/logout' && request.method === 'POST') {
        const body = (await request.json()) as { userId?: string; sessionId?: string };
        const userId = typeof body.userId === 'string' ? body.userId.trim() : '';
        const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : '';
        if (!userId || !SESSION_ID_RE.test(sessionId)) {
          return this.json({ ok: false, error: 'invalid_device_session' }, 400);
        }
        // Never overwrite 'revoked' back to 'logged_out'
        sql.exec(
          'UPDATE device_sessions SET status = ?, last_active_at = ? WHERE session_id = ? AND user_id = ? AND status != ?',
          'logged_out',
          now,
          sessionId,
          userId,
          'revoked'
        );
        return this.json({ ok: true });
      }

      // 8. Atomic Gmail OTP Challenge Storage & Single-Use Verification
      const OTP_DEFAULT_TTL_MS = 5 * 60 * 1000;
      const OTP_RESEND_COOLDOWN_MS = 60 * 1000;
      const OTP_EMAIL_WINDOW_MS = 15 * 60 * 1000;
      const OTP_EMAIL_MAX_SENDS = 5;
      const OTP_IP_WINDOW_MS = 15 * 60 * 1000;
      const OTP_IP_MAX_SENDS = 10;
      const OTP_IP_MAX_VERIFIES = 20;
      const OTP_MAX_ATTEMPTS = 5;
      const OTP_CHALLENGE_ID_RE = /^otpc_[a-f0-9]{24,64}$/;
      const OTP_CODE_RE = /^\d{6}$/;

      const sha256Hex = async (input: string): Promise<string> => {
        const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
        return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
      };
      const timingSafeEq = (a: string, b: string): boolean => {
        if (a.length !== b.length) return false;
        let diff = 0;
        for (let i = 0; i < a.length; i += 1) {
          diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
        }
        return diff === 0;
      };
      const checkRateBucket = (
        bucket: string,
        windowMs: number,
        maxCount: number,
        cooldownMs: number
      ): { allowed: boolean; reason?: 'cooldown' | 'limit'; retryAfterSeconds: number; count: number } => {
        const rows = sql
          .exec('SELECT count, reset_at, last_at FROM rate_limits WHERE bucket = ?', bucket)
          .toArray();
        if (rows.length === 0 || Number(rows[0].reset_at) <= now) {
          return { allowed: true, retryAfterSeconds: 0, count: 0 };
        }
        const currentCount = Number(rows[0].count);
        const resetAt = Number(rows[0].reset_at);
        const lastAt = Number(rows[0].last_at);
        if (cooldownMs > 0 && now - lastAt < cooldownMs) {
          return {
            allowed: false,
            reason: 'cooldown',
            retryAfterSeconds: Math.max(1, Math.ceil((cooldownMs - (now - lastAt)) / 1000)),
            count: currentCount,
          };
        }
        if (currentCount >= maxCount) {
          return {
            allowed: false,
            reason: 'limit',
            retryAfterSeconds: Math.max(1, Math.ceil((resetAt - now) / 1000)),
            count: currentCount,
          };
        }
        return { allowed: true, retryAfterSeconds: 0, count: currentCount };
      };
      const incrementRateBucket = (bucket: string, windowMs: number): void => {
        const rows = sql
          .exec('SELECT count, reset_at, last_at FROM rate_limits WHERE bucket = ?', bucket)
          .toArray();
        if (rows.length === 0 || Number(rows[0].reset_at) <= now) {
          sql.exec(
            'INSERT OR REPLACE INTO rate_limits (bucket, count, reset_at, last_at) VALUES (?, ?, ?, ?)',
            bucket,
            1,
            now + windowMs,
            now
          );
          return;
        }
        sql.exec(
          'UPDATE rate_limits SET count = ?, last_at = ? WHERE bucket = ?',
          Number(rows[0].count) + 1,
          now,
          bucket
        );
      };
      const decrementRateBucket = (bucket: string): void => {
        const rows = sql
          .exec('SELECT count, reset_at, last_at FROM rate_limits WHERE bucket = ?', bucket)
          .toArray();
        if (rows.length === 0) return;
        const nextCount = Number(rows[0].count) - 1;
        if (nextCount <= 0) {
          sql.exec('DELETE FROM rate_limits WHERE bucket = ?', bucket);
          return;
        }
        // Reset last_at to 0 so rollback immediately clears resend cooldown while keeping window count
        sql.exec(
          'UPDATE rate_limits SET count = ?, last_at = ? WHERE bucket = ?',
          nextCount,
          0,
          bucket
        );
      };

      if (path === '/otp/issue' && request.method === 'POST') {
        const body = (await request.json()) as {
          canonicalEmail?: string;
          purpose?: string;
          ip?: string;
          challengeId?: string;
          otpSalt?: string;
          otpHash?: string;
          isDecoy?: boolean;
          ttlMs?: number;
          cooldownMs?: number;
          maxEmailSends?: number;
          maxIpSends?: number;
          windowMs?: number;
        };
        const canonicalEmail = typeof body.canonicalEmail === 'string' ? body.canonicalEmail.trim().toLowerCase() : '';
        const purpose = typeof body.purpose === 'string' ? body.purpose.trim().slice(0, 40) : 'register';
        const ip = typeof body.ip === 'string' ? body.ip.trim().slice(0, 80) || 'unknown' : 'unknown';
        const challengeId = typeof body.challengeId === 'string' ? body.challengeId.trim() : '';
        const otpSalt = typeof body.otpSalt === 'string' ? body.otpSalt.trim() : '';
        const otpHash = typeof body.otpHash === 'string' ? body.otpHash.trim().toLowerCase() : '';
        const isDecoy = body.isDecoy === true ? 1 : 0;

        if (!canonicalEmail || !OTP_CHALLENGE_ID_RE.test(challengeId) || !/^[a-f0-9]{32}$/i.test(otpSalt) || !/^[a-f0-9]{64}$/.test(otpHash)) {
          return this.json({ ok: false, code: 'OTP_INVALID_REQUEST', error: 'Invalid OTP request.' }, 400);
        }

        const windowMs = Math.max(10_000, Math.min(60 * 60 * 1000, Number(body.windowMs || OTP_EMAIL_WINDOW_MS)));
        const cooldownMs = Math.max(1_000, Math.min(10 * 60 * 1000, Number(body.cooldownMs || OTP_RESEND_COOLDOWN_MS)));
        const maxEmailSends = Math.max(1, Math.min(20, Number(body.maxEmailSends || OTP_EMAIL_MAX_SENDS)));
        const maxIpSends = Math.max(1, Math.min(100, Number(body.maxIpSends || OTP_IP_MAX_SENDS)));
        const ttlMs = Math.max(10_000, Math.min(15 * 60 * 1000, Number(body.ttlMs || OTP_DEFAULT_TTL_MS)));

        const emailBucket = `otp_send_email:${purpose}:${canonicalEmail}`;
        const ipBucket = `otp_send_ip:${purpose}:${ip}`;

        const emailCheck = checkRateBucket(emailBucket, windowMs, maxEmailSends, cooldownMs);
        if (!emailCheck.allowed) {
          return this.json(
            {
              ok: false,
              code: emailCheck.reason === 'cooldown' ? 'OTP_RESEND_COOLDOWN' : 'OTP_RATE_LIMITED',
              retryAfterSeconds: emailCheck.retryAfterSeconds,
              error:
                emailCheck.reason === 'cooldown'
                  ? `Please wait ${emailCheck.retryAfterSeconds} seconds before requesting a new code.`
                  : 'Too many verification code requests for this email. Please wait before trying again.',
            },
            429
          );
        }

        const ipCheck = checkRateBucket(ipBucket, OTP_IP_WINDOW_MS, maxIpSends, 0);
        if (!ipCheck.allowed) {
          return this.json(
            {
              ok: false,
              code: 'OTP_IP_RATE_LIMITED',
              retryAfterSeconds: ipCheck.retryAfterSeconds,
              error: 'Too many verification code requests from this network. Please wait before trying again.',
            },
            429
          );
        }

        // Invalidate all previous pending challenges for this email + purpose atomically
        sql.exec(
          'UPDATE otp_challenges SET status = ? WHERE canonical_email = ? AND purpose = ? AND status = ?',
          'superseded',
          canonicalEmail,
          purpose,
          'pending'
        );

        sql.exec(
          'INSERT INTO otp_challenges (challenge_id, canonical_email, purpose, otp_salt, otp_hash, attempts, max_attempts, status, is_decoy, created_at, expires_at, consumed_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, NULL)',
          challengeId,
          canonicalEmail,
          purpose,
          otpSalt,
          otpHash,
          OTP_MAX_ATTEMPTS,
          'pending',
          isDecoy,
          now,
          now + ttlMs
        );

        incrementRateBucket(emailBucket, windowMs);
        incrementRateBucket(ipBucket, OTP_IP_WINDOW_MS);

        return this.json({
          ok: true,
          challengeId,
          expiresInSeconds: Math.floor(ttlMs / 1000),
          resendCooldownSeconds: Math.floor(cooldownMs / 1000),
        });
      }

      if (path === '/otp/rollback' && request.method === 'POST') {
        const body = (await request.json()) as {
          challengeId?: string;
          canonicalEmail?: string;
          purpose?: string;
          ip?: string;
        };
        const challengeId = typeof body.challengeId === 'string' ? body.challengeId.trim() : '';
        const canonicalEmail = typeof body.canonicalEmail === 'string' ? body.canonicalEmail.trim().toLowerCase() : '';
        const purpose = typeof body.purpose === 'string' ? body.purpose.trim().slice(0, 40) : 'register';
        const ip = typeof body.ip === 'string' ? body.ip.trim().slice(0, 80) || 'unknown' : 'unknown';

        if (challengeId && canonicalEmail) {
          const rows = sql
            .exec(
              'SELECT status FROM otp_challenges WHERE challenge_id = ? AND canonical_email = ? AND purpose = ?',
              challengeId,
              canonicalEmail,
              purpose
            )
            .toArray();
          if (rows.length > 0 && String(rows[0].status) === 'pending') {
            sql.exec(
              'DELETE FROM otp_challenges WHERE challenge_id = ? AND canonical_email = ? AND purpose = ? AND status = ?',
              challengeId,
              canonicalEmail,
              purpose,
              'pending'
            );
            decrementRateBucket(`otp_send_email:${purpose}:${canonicalEmail}`);
            decrementRateBucket(`otp_send_ip:${purpose}:${ip}`);
          }
        }
        return this.json({ ok: true });
      }

      if (path === '/otp/verify' && request.method === 'POST') {
        const body = (await request.json()) as {
          challengeId?: string;
          canonicalEmail?: string;
          purpose?: string;
          otp?: string;
          ip?: string;
        };
        const challengeId = typeof body.challengeId === 'string' ? body.challengeId.trim() : '';
        const canonicalEmail = typeof body.canonicalEmail === 'string' ? body.canonicalEmail.trim().toLowerCase() : '';
        const purpose = typeof body.purpose === 'string' ? body.purpose.trim().slice(0, 40) : 'register';
        const otp = typeof body.otp === 'string' ? body.otp.trim() : '';
        const ip = typeof body.ip === 'string' ? body.ip.trim().slice(0, 80) || 'unknown' : 'unknown';

        const ipVerifyBucket = `otp_verify_ip:${purpose}:${ip}`;
        const ipVerifyCheck = checkRateBucket(ipVerifyBucket, OTP_IP_WINDOW_MS, OTP_IP_MAX_VERIFIES, 0);
        if (!ipVerifyCheck.allowed) {
          return this.json(
            {
              ok: false,
              code: 'OTP_IP_RATE_LIMITED',
              retryAfterSeconds: ipVerifyCheck.retryAfterSeconds,
              error: 'Too many verification attempts from this network. Please wait before trying again.',
            },
            429
          );
        }
        incrementRateBucket(ipVerifyBucket, OTP_IP_WINDOW_MS);

        if (!OTP_CHALLENGE_ID_RE.test(challengeId) || !canonicalEmail || !OTP_CODE_RE.test(otp)) {
          return this.json(
            { ok: false, code: 'OTP_INVALID', error: 'Invalid verification code.' },
            400
          );
        }

        const initialRows = sql
          .exec(
            'SELECT challenge_id, canonical_email, purpose, otp_salt, otp_hash, attempts, max_attempts, status, is_decoy, expires_at FROM otp_challenges WHERE challenge_id = ? AND canonical_email = ? AND purpose = ?',
            challengeId,
            canonicalEmail,
            purpose
          )
          .toArray();
        if (initialRows.length === 0) {
          return this.json(
            { ok: false, code: 'OTP_INVALID', error: 'Verification code is invalid or expired.' },
            400
          );
        }

        const snapshot = initialRows[0];
        const snapStatus = String(snapshot.status);
        if (snapStatus === 'consumed') {
          return this.json(
            { ok: false, code: 'OTP_ALREADY_USED', error: 'This verification code has already been used.' },
            409
          );
        }
        if (snapStatus === 'superseded') {
          return this.json(
            { ok: false, code: 'OTP_SUPERSEDED', error: 'A newer verification code was sent. Please use the latest code.' },
            409
          );
        }
        if (snapStatus === 'locked' || Number(snapshot.attempts) >= Number(snapshot.max_attempts)) {
          return this.json(
            { ok: false, code: 'OTP_MAX_ATTEMPTS', error: 'Too many incorrect attempts. Please request a new code.' },
            429
          );
        }
        if (Number(snapshot.expires_at) <= now) {
          sql.exec(
            'UPDATE otp_challenges SET status = ? WHERE challenge_id = ? AND status = ?',
            'expired',
            challengeId,
            'pending'
          );
          return this.json(
            { ok: false, code: 'OTP_EXPIRED', error: 'Verification code has expired. Please request a new code.' },
            410
          );
        }

        const expectedHash = String(snapshot.otp_hash);
        const otpSalt = String(snapshot.otp_salt);
        const candidateHash = await sha256Hex(`${otpSalt}:${challengeId}:${canonicalEmail}:${purpose}:${otp}`);
        const hashMatches = Number(snapshot.is_decoy) === 0 && timingSafeEq(candidateHash, expectedHash);

        // Re-read synchronously right after await so concurrent verify requests cannot race
        const freshNow = Date.now();
        const freshRows = sql
          .exec(
            'SELECT attempts, max_attempts, status, expires_at FROM otp_challenges WHERE challenge_id = ? AND canonical_email = ? AND purpose = ?',
            challengeId,
            canonicalEmail,
            purpose
          )
          .toArray();
        if (freshRows.length === 0) {
          return this.json(
            { ok: false, code: 'OTP_EXPIRED', error: 'Verification code has expired. Please request a new code.' },
            410
          );
        }
        const fresh = freshRows[0];
        const freshStatus = String(fresh.status);
        const freshAttempts = Number(fresh.attempts);
        const maxAttempts = Number(fresh.max_attempts);

        if (freshStatus === 'consumed') {
          return this.json(
            { ok: false, code: 'OTP_ALREADY_USED', error: 'This verification code has already been used.' },
            409
          );
        }
        if (freshStatus === 'superseded') {
          return this.json(
            { ok: false, code: 'OTP_SUPERSEDED', error: 'A newer verification code was sent. Please use the latest code.' },
            409
          );
        }
        if (freshStatus === 'locked' || freshAttempts >= maxAttempts) {
          return this.json(
            { ok: false, code: 'OTP_MAX_ATTEMPTS', error: 'Too many incorrect attempts. Please request a new code.' },
            429
          );
        }
        if (Number(fresh.expires_at) <= freshNow || freshStatus !== 'pending') {
          sql.exec(
            'UPDATE otp_challenges SET status = ? WHERE challenge_id = ? AND status = ?',
            'expired',
            challengeId,
            'pending'
          );
          return this.json(
            { ok: false, code: 'OTP_EXPIRED', error: 'Verification code has expired. Please request a new code.' },
            410
          );
        }

        if (!hashMatches) {
          const nextAttempts = freshAttempts + 1;
          const locked = nextAttempts >= maxAttempts;
          sql.exec(
            'UPDATE otp_challenges SET attempts = ?, status = ? WHERE challenge_id = ? AND status = ?',
            nextAttempts,
            locked ? 'locked' : 'pending',
            challengeId,
            'pending'
          );
          const attemptsRemaining = Math.max(0, maxAttempts - nextAttempts);
          return this.json(
            {
              ok: false,
              code: locked ? 'OTP_MAX_ATTEMPTS' : 'OTP_INVALID',
              attemptsRemaining,
              error: locked
                ? 'Too many incorrect attempts. Please request a new verification code.'
                : `Incorrect verification code. ${attemptsRemaining} attempt${attemptsRemaining === 1 ? '' : 's'} remaining.`,
            },
            locked ? 429 : 400
          );
        }

        sql.exec(
          'UPDATE otp_challenges SET status = ?, consumed_at = ? WHERE challenge_id = ? AND status = ?',
          'consumed',
          freshNow,
          challengeId,
          'pending'
        );
        return this.json({ ok: true, verified: true, challengeId });
      }

      // --- Durable Google Sheets Sync Outbox ---
      if (path === '/sheets/enqueue' && request.method === 'POST') {
        const body = (await request.json()) as {
          eventId?: string;
          entityType?: string;
          entityId?: string;
          operation?: string;
          payload?: unknown;
          maxAttempts?: number;
        };
        const eventId = typeof body.eventId === 'string' ? body.eventId.trim().slice(0, 160) : '';
        const entityType = typeof body.entityType === 'string' ? body.entityType.trim().slice(0, 48) : '';
        const entityId = typeof body.entityId === 'string' ? body.entityId.trim().slice(0, 160) : '';
        const operation = typeof body.operation === 'string' ? body.operation.trim().slice(0, 64) : '';
        if (!eventId || !entityType || !entityId || !operation) {
          return this.json({ ok: false, error: 'Missing required outbox event fields.' }, 400);
        }
        const payloadJson = JSON.stringify(body.payload ?? {});
        if (payloadJson.length > 32_768) {
          return this.json({ ok: false, error: 'Outbox payload too large.' }, 400);
        }
        const maxAttempts = Math.max(1, Math.min(20, Math.round(Number(body.maxAttempts || 8))));

        const existing = sql
          .exec('SELECT status FROM sheets_sync_outbox WHERE event_id = ?', eventId)
          .toArray();
        if (existing.length > 0) {
          const curStatus = String(existing[0].status);
          if (curStatus === 'completed') {
            return this.json({ ok: true, enqueued: false, deduplicated: true, eventId });
          }
          // Refresh payload for still-pending / retry / failed events without wiping attempts
          sql.exec(
            'UPDATE sheets_sync_outbox SET payload_json = ?, updated_at = ? WHERE event_id = ?',
            payloadJson,
            now,
            eventId
          );
          return this.json({ ok: true, enqueued: false, updated: true, eventId });
        }

        sql.exec(
          `INSERT INTO sheets_sync_outbox (
            event_id, entity_type, entity_id, operation, payload_json,
            status, attempts, max_attempts, next_retry_at, lease_expires_at,
            last_error, created_at, updated_at, completed_at
          ) VALUES (?, ?, ?, ?, ?, 'pending', 0, ?, ?, NULL, NULL, ?, ?, NULL)`,
          eventId,
          entityType,
          entityId,
          operation,
          payloadJson,
          maxAttempts,
          now,
          now,
          now
        );
        return this.json({ ok: true, enqueued: true, eventId });
      }

      if (path === '/sheets/claim' && request.method === 'POST') {
        const body = (await request.json().catch(() => ({}))) as {
          limit?: number;
          leaseMs?: number;
        };
        const limit = Math.max(1, Math.min(25, Math.round(Number(body.limit || 10))));
        const leaseMs = Math.max(10_000, Math.min(300_000, Math.round(Number(body.leaseMs || 60_000))));

        // Reclaim expired processing leases back to retry
        sql.exec(
          `UPDATE sheets_sync_outbox
           SET status = 'retry', lease_expires_at = NULL, updated_at = ?
           WHERE status = 'processing' AND lease_expires_at IS NOT NULL AND lease_expires_at <= ?`,
          now,
          now
        );

        const rows = sql
          .exec(
            `SELECT event_id, entity_type, entity_id, operation, payload_json, status, attempts, max_attempts, next_retry_at, last_error, created_at, updated_at
             FROM sheets_sync_outbox
             WHERE status IN ('pending', 'retry') AND next_retry_at <= ?
             ORDER BY created_at ASC
             LIMIT ?`,
            now,
            limit
          )
          .toArray();

        const claimed = [];
        for (const row of rows) {
          const eventId = String(row.event_id);
          sql.exec(
            `UPDATE sheets_sync_outbox
             SET status = 'processing', lease_expires_at = ?, updated_at = ?
             WHERE event_id = ?`,
            now + leaseMs,
            now,
            eventId
          );
          let payload: unknown = {};
          try {
            payload = JSON.parse(String(row.payload_json || '{}'));
          } catch {
            payload = {};
          }
          claimed.push({
            eventId,
            entityType: String(row.entity_type),
            entityId: String(row.entity_id),
            operation: String(row.operation),
            payload,
            attempts: Number(row.attempts || 0),
            maxAttempts: Number(row.max_attempts || 8),
            lastError: row.last_error ? String(row.last_error) : undefined,
            createdAt: Number(row.created_at || now),
          });
        }

        return this.json({ ok: true, items: claimed });
      }

      if (path === '/sheets/complete' && request.method === 'POST') {
        const body = (await request.json()) as { eventId?: string };
        const eventId = typeof body.eventId === 'string' ? body.eventId.trim() : '';
        if (!eventId) return this.json({ ok: false, error: 'Missing eventId.' }, 400);
        sql.exec(
          `UPDATE sheets_sync_outbox
           SET status = 'completed', lease_expires_at = NULL, last_error = NULL, completed_at = ?, updated_at = ?
           WHERE event_id = ?`,
          now,
          now,
          eventId
        );
        return this.json({ ok: true, eventId });
      }

      if (path === '/sheets/fail' && request.method === 'POST') {
        const body = (await request.json()) as {
          eventId?: string;
          error?: string;
          permanent?: boolean;
        };
        const eventId = typeof body.eventId === 'string' ? body.eventId.trim() : '';
        if (!eventId) return this.json({ ok: false, error: 'Missing eventId.' }, 400);
        const safeErr = String(body.error || 'Sync error').replace(/[\r\n\0]+/g, ' ').slice(0, 400);

        const rows = sql
          .exec('SELECT attempts, max_attempts FROM sheets_sync_outbox WHERE event_id = ?', eventId)
          .toArray();
        if (rows.length === 0) return this.json({ ok: false, error: 'Event not found.' }, 404);

        const nextAttempts = Number(rows[0].attempts || 0) + 1;
        const maxAttempts = Number(rows[0].max_attempts || 8);
        const isDeadLetter = Boolean(body.permanent) || nextAttempts >= maxAttempts;
        // Exponential backoff: 1m, 2m, 4m, 8m, ... capped at 6h
        const backoffMs = Math.min(60_000 * Math.pow(2, Math.max(0, nextAttempts - 1)), 6 * 60 * 60 * 1000);
        const nextRetryAt = isDeadLetter ? now : now + backoffMs;
        const nextStatus = isDeadLetter ? 'dead_letter' : 'retry';

        sql.exec(
          `UPDATE sheets_sync_outbox
           SET status = ?, attempts = ?, next_retry_at = ?, lease_expires_at = NULL, last_error = ?, updated_at = ?
           WHERE event_id = ?`,
          nextStatus,
          nextAttempts,
          nextRetryAt,
          safeErr,
          now,
          eventId
        );

        return this.json({
          ok: true,
          eventId,
          status: nextStatus,
          attempts: nextAttempts,
          nextRetryAt,
          backoffMs: isDeadLetter ? 0 : backoffMs,
        });
      }

      if (path === '/sheets/list' && request.method === 'POST') {
        const body = (await request.json().catch(() => ({}))) as { limit?: number };
        const limit = Math.max(1, Math.min(100, Math.round(Number(body.limit || 25))));

        const countRows = sql
          .exec('SELECT status, COUNT(*) as cnt FROM sheets_sync_outbox GROUP BY status')
          .toArray();
        const counts: Record<string, number> = {
          pending: 0,
          processing: 0,
          retry: 0,
          completed: 0,
          dead_letter: 0,
        };
        for (const r of countRows) {
          counts[String(r.status)] = Number(r.cnt || 0);
        }

        const recentRows = sql
          .exec(
            `SELECT event_id, entity_type, entity_id, operation, status, attempts, max_attempts, next_retry_at, last_error, created_at, updated_at, completed_at
             FROM sheets_sync_outbox
             ORDER BY updated_at DESC
             LIMIT ?`,
            limit
          )
          .toArray();

        const recent = recentRows.map((r) => ({
          eventId: String(r.event_id),
          entityType: String(r.entity_type),
          entityId: String(r.entity_id),
          operation: String(r.operation),
          status: String(r.status),
          attempts: Number(r.attempts || 0),
          maxAttempts: Number(r.max_attempts || 8),
          nextRetryAt: Number(r.next_retry_at || 0),
          lastError: r.last_error ? String(r.last_error) : undefined,
          createdAt: Number(r.created_at || 0),
          updatedAt: Number(r.updated_at || 0),
          completedAt: r.completed_at ? Number(r.completed_at) : undefined,
        }));

        const backfillRows = sql
          .exec('SELECT value_json FROM kv_state WHERE key = ?', 'sheets:backfill_state')
          .toArray();
        let backfillState: unknown = null;
        if (backfillRows.length > 0) {
          try {
            backfillState = JSON.parse(String(backfillRows[0].value_json));
          } catch {
            backfillState = null;
          }
        }

        return this.json({ ok: true, counts, recent, backfillState });
      }

      if (path === '/sheets/retry' && request.method === 'POST') {
        const body = (await request.json().catch(() => ({}))) as {
          eventId?: string;
          retryAllFailed?: boolean;
        };
        if (body.eventId && typeof body.eventId === 'string') {
          const eventId = body.eventId.trim();
          sql.exec(
            `UPDATE sheets_sync_outbox
             SET status = 'pending', next_retry_at = ?, lease_expires_at = NULL, updated_at = ?
             WHERE event_id = ? AND status IN ('retry', 'dead_letter', 'pending')`,
            now,
            now,
            eventId
          );
          return this.json({ ok: true, resetCount: 1, eventId });
        }
        if (body.retryAllFailed) {
          const before = sql
            .exec(`SELECT COUNT(*) as cnt FROM sheets_sync_outbox WHERE status IN ('retry', 'dead_letter')`)
            .toArray();
          const resetCount = Number(before[0]?.cnt || 0);
          sql.exec(
            `UPDATE sheets_sync_outbox
             SET status = 'pending', next_retry_at = ?, lease_expires_at = NULL, updated_at = ?
             WHERE status IN ('retry', 'dead_letter')`,
            now,
            now
          );
          return this.json({ ok: true, resetCount });
        }
        return this.json({ ok: false, error: 'Specify eventId or retryAllFailed: true.' }, 400);
      }

      if (path === '/sheets/backfill-state' && request.method === 'POST') {
        const body = (await request.json().catch(() => ({}))) as {
          action?: 'get' | 'set' | 'reset';
          state?: unknown;
        };
        if (body.action === 'reset') {
          sql.exec('DELETE FROM kv_state WHERE key = ?', 'sheets:backfill_state');
          return this.json({ ok: true, state: null });
        }
        if (body.action === 'set') {
          sql.exec(
            'INSERT OR REPLACE INTO kv_state (key, value_json, expires_at) VALUES (?, ?, NULL)',
            'sheets:backfill_state',
            JSON.stringify(body.state ?? {})
          );
          return this.json({ ok: true, state: body.state ?? null });
        }
        const rows = sql
          .exec('SELECT value_json FROM kv_state WHERE key = ?', 'sheets:backfill_state')
          .toArray();
        let state: unknown = null;
        if (rows.length > 0) {
          try {
            state = JSON.parse(String(rows[0].value_json));
          } catch {
            state = null;
          }
        }
        return this.json({ ok: true, state });
      }

      // --- Atomic Website AI Writing Daily Quota (2 per student per Asia/Yangon day) ---
      const parseReservedIds = (raw: unknown): string[] => {
        try {
          const parsed = JSON.parse(String(raw || '[]'));
          return Array.isArray(parsed)
            ? parsed.filter((x): x is string => typeof x === 'string' && x.length > 0)
            : [];
        } catch {
          return [];
        }
      };

      const formatWritingJobRow = (r: Record<string, unknown>, includeCachedFeedback = false) => {
        let cachedFeedback: unknown = undefined;
        if (includeCachedFeedback && r.cached_feedback_json) {
          try {
            cachedFeedback = JSON.parse(String(r.cached_feedback_json));
          } catch {
            cachedFeedback = undefined;
          }
        }
        return {
          jobId: String(r.job_id),
          submissionId: String(r.submission_id),
          idempotencyKey: String(r.idempotency_key),
          studentId: String(r.student_id),
          studentName: String(r.student_name),
          assignmentTitle: String(r.assignment_title),
          yangonDate: String(r.yangon_date),
          status: String(r.status),
          attempts: Number(r.attempts || 0),
          maxAttempts: Number(r.max_attempts || 6),
          nextRetryAt: Number(r.next_retry_at || 0),
          leaseExpiresAt: r.lease_expires_at ? Number(r.lease_expires_at) : null,
          processingStartedAt: r.processing_started_at ? Number(r.processing_started_at) : null,
          lastErrorCode: r.last_error_code ? String(r.last_error_code) : undefined,
          lastErrorCategory: r.last_error_category ? String(r.last_error_category) : undefined,
          lastErrorMessage: r.last_error_message ? String(r.last_error_message) : undefined,
          lastHttpStatus:
            r.last_http_status !== null && r.last_http_status !== undefined
              ? Number(r.last_http_status)
              : null,
          hasCachedFeedback: Boolean(r.cached_feedback_json),
          ...(includeCachedFeedback && cachedFeedback !== undefined ? { cachedFeedback } : {}),
          modelUsed: r.model_used ? String(r.model_used) : undefined,
          createdAt: Number(r.created_at || 0),
          updatedAt: Number(r.updated_at || 0),
          completedAt: r.completed_at ? Number(r.completed_at) : null,
        };
      };

      if (path === '/writing/quota/status' && request.method === 'POST') {
        const body = (await request.json()) as {
          studentId?: string;
          yangonDate?: string;
          maxPerDay?: number;
        };
        const studentId = typeof body.studentId === 'string' ? body.studentId.trim() : '';
        const yangonDate = typeof body.yangonDate === 'string' ? body.yangonDate.trim() : '';
        const limit = Math.max(1, Math.min(20, Math.floor(Number(body.maxPerDay || 2))));
        if (!studentId || !/^\d{4}-\d{2}-\d{2}$/.test(yangonDate)) {
          return this.json({ ok: false, error: 'Invalid quota parameters.' }, 400);
        }
        const rows = sql
          .exec(
            'SELECT reserved_ids_json FROM writing_daily_quotas WHERE student_id = ? AND yangon_date = ?',
            studentId,
            yangonDate
          )
          .toArray();
        const ids = rows.length > 0 ? parseReservedIds(rows[0].reserved_ids_json) : [];
        const used = ids.length;
        return this.json({
          ok: true,
          yangonDate,
          limit,
          used,
          remaining: Math.max(0, limit - used),
          submissionIds: ids,
        });
      }

      if (path === '/writing/quota/reserve' && request.method === 'POST') {
        const body = (await request.json()) as {
          studentId?: string;
          yangonDate?: string;
          submissionId?: string;
          maxPerDay?: number;
        };
        const studentId = typeof body.studentId === 'string' ? body.studentId.trim() : '';
        const yangonDate = typeof body.yangonDate === 'string' ? body.yangonDate.trim() : '';
        const submissionId = typeof body.submissionId === 'string' ? body.submissionId.trim() : '';
        const limit = Math.max(1, Math.min(20, Math.floor(Number(body.maxPerDay || 2))));
        if (!studentId || !submissionId || !/^\d{4}-\d{2}-\d{2}$/.test(yangonDate)) {
          return this.json({ ok: false, error: 'Invalid quota reservation parameters.' }, 400);
        }
        const rows = sql
          .exec(
            'SELECT reserved_ids_json FROM writing_daily_quotas WHERE student_id = ? AND yangon_date = ?',
            studentId,
            yangonDate
          )
          .toArray();
        const ids = rows.length > 0 ? parseReservedIds(rows[0].reserved_ids_json) : [];
        if (ids.includes(submissionId)) {
          return this.json({
            ok: true,
            reserved: false,
            alreadyReserved: true,
            yangonDate,
            limit,
            used: ids.length,
            remaining: Math.max(0, limit - ids.length),
          });
        }
        if (ids.length >= limit) {
          return this.json(
            {
              ok: false,
              code: 'DAILY_LIMIT_REACHED',
              error: `Daily limit reached. You can submit up to ${limit} writing assignments per day (Myanmar time).`,
              yangonDate,
              limit,
              used: ids.length,
              remaining: 0,
            },
            429
          );
        }
        const nextIds = [...ids, submissionId];
        sql.exec(
          `INSERT INTO writing_daily_quotas (student_id, yangon_date, reserved_count, reserved_ids_json, updated_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(student_id, yangon_date) DO UPDATE SET
             reserved_count = excluded.reserved_count,
             reserved_ids_json = excluded.reserved_ids_json,
             updated_at = excluded.updated_at`,
          studentId,
          yangonDate,
          nextIds.length,
          JSON.stringify(nextIds),
          now
        );
        return this.json({
          ok: true,
          reserved: true,
          alreadyReserved: false,
          yangonDate,
          limit,
          used: nextIds.length,
          remaining: Math.max(0, limit - nextIds.length),
        });
      }

      if (path === '/writing/quota/release' && request.method === 'POST') {
        const body = (await request.json()) as {
          studentId?: string;
          yangonDate?: string;
          submissionId?: string;
          maxPerDay?: number;
        };
        const studentId = typeof body.studentId === 'string' ? body.studentId.trim() : '';
        const yangonDate = typeof body.yangonDate === 'string' ? body.yangonDate.trim() : '';
        const submissionId = typeof body.submissionId === 'string' ? body.submissionId.trim() : '';
        const limit = Math.max(1, Math.min(20, Math.floor(Number(body.maxPerDay || 2))));
        if (!studentId || !submissionId || !/^\d{4}-\d{2}-\d{2}$/.test(yangonDate)) {
          return this.json({ ok: false, error: 'Invalid quota release parameters.' }, 400);
        }
        const rows = sql
          .exec(
            'SELECT reserved_ids_json FROM writing_daily_quotas WHERE student_id = ? AND yangon_date = ?',
            studentId,
            yangonDate
          )
          .toArray();
        if (rows.length === 0) {
          return this.json({ ok: true, released: false, yangonDate, limit, used: 0, remaining: limit });
        }
        const ids = parseReservedIds(rows[0].reserved_ids_json);
        const nextIds = ids.filter((id) => id !== submissionId);
        const released = nextIds.length !== ids.length;
        if (released) {
          sql.exec(
            'UPDATE writing_daily_quotas SET reserved_count = ?, reserved_ids_json = ?, updated_at = ? WHERE student_id = ? AND yangon_date = ?',
            nextIds.length,
            JSON.stringify(nextIds),
            now,
            studentId,
            yangonDate
          );
        }
        return this.json({
          ok: true,
          released,
          yangonDate,
          limit,
          used: nextIds.length,
          remaining: Math.max(0, limit - nextIds.length),
        });
      }

      // --- Durable Website AI Writing Evaluation Queue ---
      if (path === '/writing/queue/enqueue' && request.method === 'POST') {
        const body = (await request.json()) as {
          submissionId?: string;
          idempotencyKey?: string;
          studentId?: string;
          studentName?: string;
          assignmentTitle?: string;
          yangonDate?: string;
          maxAttempts?: number;
          nowMs?: number;
        };
        const submissionId = typeof body.submissionId === 'string' ? body.submissionId.trim().slice(0, 128) : '';
        const idempotencyKey =
          typeof body.idempotencyKey === 'string' && body.idempotencyKey.trim()
            ? body.idempotencyKey.trim().slice(0, 180)
            : `ep-ai-writing:${submissionId}`;
        const studentId = typeof body.studentId === 'string' ? body.studentId.trim().slice(0, 128) : '';
        const studentName = typeof body.studentName === 'string' ? body.studentName.trim().slice(0, 120) : 'Student';
        const assignmentTitle =
          typeof body.assignmentTitle === 'string'
            ? body.assignmentTitle.trim().slice(0, 240)
            : 'Writing Assignment';
        const yangonDate =
          typeof body.yangonDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.yangonDate.trim())
            ? body.yangonDate.trim()
            : '';
        const maxAttempts = Math.max(1, Math.min(12, Math.floor(Number(body.maxAttempts || 6))));
        const tsNow = typeof body.nowMs === 'number' && Number.isFinite(body.nowMs) ? Math.floor(body.nowMs) : now;

        if (!submissionId || !studentId || !yangonDate) {
          return this.json({ ok: false, error: 'Missing required writing job fields.' }, 400);
        }

        const existingRows = sql
          .exec(
            'SELECT * FROM writing_ai_jobs WHERE submission_id = ? OR idempotency_key = ? LIMIT 1',
            submissionId,
            idempotencyKey
          )
          .toArray();
        if (existingRows.length > 0) {
          return this.json({
            ok: true,
            enqueued: false,
            deduplicated: true,
            job: formatWritingJobRow(existingRows[0], false),
          });
        }

        const jobId = `wai_${submissionId}`.slice(0, 160);
        sql.exec(
          `INSERT INTO writing_ai_jobs (
            job_id, submission_id, idempotency_key, student_id, student_name, assignment_title,
            yangon_date, status, attempts, max_attempts, next_retry_at, lease_expires_at,
            processing_started_at, last_error_code, last_error_category, last_error_message,
            last_http_status, cached_feedback_json, model_used, created_at, updated_at, completed_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?, ?, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, ?, ?, NULL)`,
          jobId,
          submissionId,
          idempotencyKey,
          studentId,
          studentName,
          assignmentTitle,
          yangonDate,
          maxAttempts,
          tsNow,
          tsNow,
          tsNow
        );
        const inserted = sql.exec('SELECT * FROM writing_ai_jobs WHERE job_id = ?', jobId).toArray();
        return this.json({
          ok: true,
          enqueued: true,
          deduplicated: false,
          job: formatWritingJobRow(inserted[0], false),
        });
      }

      if (path === '/writing/queue/claim' && request.method === 'POST') {
        const body = (await request.json().catch(() => ({}))) as {
          limit?: number;
          leaseMs?: number;
          nowMs?: number;
        };
        const limit = Math.max(1, Math.min(20, Math.floor(Number(body.limit || 4))));
        const leaseMs = Math.max(10_000, Math.min(5 * 60_000, Math.floor(Number(body.leaseMs || 120_000))));
        const tsNow = typeof body.nowMs === 'number' && Number.isFinite(body.nowMs) ? Math.floor(body.nowMs) : now;

        // Reclaim stale processing jobs whose lease expired (Worker restart / timeout recovery).
        const staleRows = sql
          .exec(
            `SELECT job_id, attempts, max_attempts, cached_feedback_json
             FROM writing_ai_jobs
             WHERE status = 'processing' AND lease_expires_at IS NOT NULL AND lease_expires_at <= ?`,
            tsNow
          )
          .toArray();
        for (const stale of staleRows) {
          const jid = String(stale.job_id);
          const attempts = Number(stale.attempts || 0);
          const maxAttempts = Number(stale.max_attempts || 6);
          const hasCached = Boolean(stale.cached_feedback_json);
          if (!hasCached && attempts >= maxAttempts) {
            sql.exec(
              `UPDATE writing_ai_jobs
               SET status = 'needs_attention', lease_expires_at = NULL,
                   last_error_code = 'STALE_LEASE_EXHAUSTED',
                   last_error_category = 'network_timeout',
                   last_error_message = 'Processing lease expired after reaching maximum retry attempts.',
                   updated_at = ?
               WHERE job_id = ?`,
              tsNow,
              jid
            );
          } else {
            sql.exec(
              `UPDATE writing_ai_jobs
               SET status = 'pending', lease_expires_at = NULL, next_retry_at = ?,
                   last_error_code = 'STALE_LEASE_RECOVERED',
                   last_error_category = 'network_timeout',
                   last_error_message = 'Recovered interrupted processing job.',
                   updated_at = ?
               WHERE job_id = ?`,
              tsNow,
              tsNow,
              jid
            );
          }
        }

        // Prioritize jobs with cached Gemini feedback so Firestore save retries never wait behind fresh calls.
        const rows = sql
          .exec(
            `SELECT * FROM writing_ai_jobs
             WHERE status = 'pending' AND next_retry_at <= ?
             ORDER BY (CASE WHEN cached_feedback_json IS NOT NULL THEN 0 ELSE 1 END) ASC, created_at ASC
             LIMIT ?`,
            tsNow,
            limit
          )
          .toArray();

        const claimed = [];
        for (const row of rows) {
          const jid = String(row.job_id);
          sql.exec(
            `UPDATE writing_ai_jobs
             SET status = 'processing', lease_expires_at = ?, processing_started_at = ?, updated_at = ?
             WHERE job_id = ? AND status = 'pending'`,
            tsNow + leaseMs,
            tsNow,
            tsNow,
            jid
          );
          const fresh = sql.exec('SELECT * FROM writing_ai_jobs WHERE job_id = ?', jid).toArray();
          if (fresh.length > 0 && String(fresh[0].status) === 'processing') {
            claimed.push(formatWritingJobRow(fresh[0], true));
          }
        }

        return this.json({ ok: true, reclaimedCount: staleRows.length, items: claimed });
      }

      if (path === '/writing/queue/claim-one' && request.method === 'POST') {
        const body = (await request.json().catch(() => ({}))) as {
          submissionId?: string;
          leaseMs?: number;
          nowMs?: number;
        };
        const submissionId = typeof body.submissionId === 'string' ? body.submissionId.trim() : '';
        const leaseMs = Math.max(10_000, Math.min(5 * 60_000, Math.floor(Number(body.leaseMs || 120_000))));
        const tsNow = typeof body.nowMs === 'number' && Number.isFinite(body.nowMs) ? Math.floor(body.nowMs) : now;
        if (!submissionId) return this.json({ ok: false, error: 'Missing submissionId.' }, 400);

        const rows = sql
          .exec('SELECT * FROM writing_ai_jobs WHERE submission_id = ? LIMIT 1', submissionId)
          .toArray();
        if (rows.length === 0) return this.json({ ok: false, error: 'Job not found.' }, 404);
        const row = rows[0];
        const status = String(row.status);
        const leaseExp = row.lease_expires_at ? Number(row.lease_expires_at) : 0;
        if (status === 'completed') {
          return this.json({ ok: true, claimed: false, alreadyCompleted: true, job: formatWritingJobRow(row, false) });
        }
        if (status === 'processing' && leaseExp > tsNow) {
          return this.json({ ok: true, claimed: false, busy: true, job: formatWritingJobRow(row, false) });
        }
        if (status !== 'pending' && status !== 'processing') {
          return this.json({ ok: true, claimed: false, job: formatWritingJobRow(row, false) });
        }

        sql.exec(
          `UPDATE writing_ai_jobs
           SET status = 'processing', lease_expires_at = ?, processing_started_at = ?, updated_at = ?
           WHERE submission_id = ?`,
          tsNow + leaseMs,
          tsNow,
          tsNow,
          submissionId
        );
        const fresh = sql
          .exec('SELECT * FROM writing_ai_jobs WHERE submission_id = ? LIMIT 1', submissionId)
          .toArray();
        return this.json({ ok: true, claimed: true, job: formatWritingJobRow(fresh[0], true) });
      }

      if (path === '/writing/queue/cache-feedback' && request.method === 'POST') {
        const body = (await request.json()) as {
          submissionId?: string;
          feedback?: unknown;
          modelUsed?: string;
          nowMs?: number;
        };
        const submissionId = typeof body.submissionId === 'string' ? body.submissionId.trim() : '';
        const modelUsed = typeof body.modelUsed === 'string' ? body.modelUsed.trim().slice(0, 80) : '';
        const tsNow = typeof body.nowMs === 'number' && Number.isFinite(body.nowMs) ? Math.floor(body.nowMs) : now;
        if (!submissionId || !body.feedback || typeof body.feedback !== 'object') {
          return this.json({ ok: false, error: 'Invalid cached feedback payload.' }, 400);
        }
        const feedbackJson = JSON.stringify(body.feedback);
        if (feedbackJson.length > 96_000) {
          return this.json({ ok: false, error: 'Cached feedback payload too large.' }, 400);
        }
        sql.exec(
          `UPDATE writing_ai_jobs
           SET cached_feedback_json = ?, model_used = ?, updated_at = ?
           WHERE submission_id = ? AND status != 'completed'`,
          feedbackJson,
          modelUsed || null,
          tsNow,
          submissionId
        );
        return this.json({ ok: true, submissionId });
      }

      if (path === '/writing/queue/complete' && request.method === 'POST') {
        const body = (await request.json()) as {
          submissionId?: string;
          modelUsed?: string;
          nowMs?: number;
        };
        const submissionId = typeof body.submissionId === 'string' ? body.submissionId.trim() : '';
        const modelUsed = typeof body.modelUsed === 'string' ? body.modelUsed.trim().slice(0, 80) : '';
        const tsNow = typeof body.nowMs === 'number' && Number.isFinite(body.nowMs) ? Math.floor(body.nowMs) : now;
        if (!submissionId) return this.json({ ok: false, error: 'Missing submissionId.' }, 400);
        sql.exec(
          `UPDATE writing_ai_jobs
           SET status = 'completed', lease_expires_at = NULL,
               last_error_code = NULL, last_error_category = NULL, last_error_message = NULL,
               cached_feedback_json = NULL,
               model_used = COALESCE(NULLIF(?, ''), model_used),
               completed_at = ?, updated_at = ?
           WHERE submission_id = ?`,
          modelUsed,
          tsNow,
          tsNow,
          submissionId
        );
        const fresh = sql
          .exec('SELECT * FROM writing_ai_jobs WHERE submission_id = ? LIMIT 1', submissionId)
          .toArray();
        return this.json({
          ok: true,
          submissionId,
          job: fresh.length > 0 ? formatWritingJobRow(fresh[0], false) : null,
        });
      }

      if (path === '/writing/queue/fail' && request.method === 'POST') {
        const body = (await request.json()) as {
          submissionId?: string;
          errorCode?: string;
          errorCategory?: string;
          errorMessage?: string;
          httpStatus?: number | null;
          retryable?: boolean;
          retryAfterMs?: number | null;
          forceNeedsAttention?: boolean;
          nowMs?: number;
        };
        const submissionId = typeof body.submissionId === 'string' ? body.submissionId.trim() : '';
        if (!submissionId) return this.json({ ok: false, error: 'Missing submissionId.' }, 400);
        const tsNow = typeof body.nowMs === 'number' && Number.isFinite(body.nowMs) ? Math.floor(body.nowMs) : now;

        const rows = sql
          .exec('SELECT * FROM writing_ai_jobs WHERE submission_id = ? LIMIT 1', submissionId)
          .toArray();
        if (rows.length === 0) return this.json({ ok: false, error: 'Job not found.' }, 404);
        const row = rows[0];
        if (String(row.status) === 'completed') {
          return this.json({ ok: true, status: 'completed', job: formatWritingJobRow(row, false) });
        }

        const nextAttempts = Number(row.attempts || 0) + 1;
        const maxAttempts = Number(row.max_attempts || 6);
        const retryable = Boolean(body.retryable) && !body.forceNeedsAttention;
        const exhausted = nextAttempts >= maxAttempts;
        const nextStatus = retryable && !exhausted ? 'pending' : 'needs_attention';
        const backoffSchedule = [60_000, 120_000, 300_000, 900_000, 1_800_000, 3_600_000];
        const scheduledMs = backoffSchedule[Math.min(backoffSchedule.length - 1, Math.max(0, nextAttempts - 1))];
        const retryAfterMs =
          typeof body.retryAfterMs === 'number' && Number.isFinite(body.retryAfterMs) && body.retryAfterMs > 0
            ? Math.max(30_000, Math.min(24 * 60 * 60 * 1000, Math.floor(body.retryAfterMs)))
            : 0;
        const waitMs = nextStatus === 'pending' ? Math.max(scheduledMs, retryAfterMs) : 0;
        const nextRetryAt = nextStatus === 'pending' ? tsNow + waitMs : tsNow;
        const safeCode = String(body.errorCode || 'AI_ERROR').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
        const safeCat = String(body.errorCategory || 'unknown').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48);
        const safeMsg = String(body.errorMessage || 'AI evaluation failed.')
          .replace(/[\r\n\0]+/g, ' ')
          .slice(0, 360);
        const httpStatus =
          typeof body.httpStatus === 'number' && Number.isFinite(body.httpStatus)
            ? Math.floor(body.httpStatus)
            : null;

        sql.exec(
          `UPDATE writing_ai_jobs
           SET status = ?, attempts = ?, next_retry_at = ?, lease_expires_at = NULL,
               last_error_code = ?, last_error_category = ?, last_error_message = ?,
               last_http_status = ?, updated_at = ?
           WHERE submission_id = ?`,
          nextStatus,
          nextAttempts,
          nextRetryAt,
          safeCode,
          safeCat,
          safeMsg,
          httpStatus,
          tsNow,
          submissionId
        );
        const fresh = sql
          .exec('SELECT * FROM writing_ai_jobs WHERE submission_id = ? LIMIT 1', submissionId)
          .toArray();
        return this.json({
          ok: true,
          status: nextStatus,
          attempts: nextAttempts,
          nextRetryAt: nextStatus === 'pending' ? nextRetryAt : null,
          job: formatWritingJobRow(fresh[0], false),
        });
      }

      if (path === '/writing/queue/get' && request.method === 'POST') {
        const body = (await request.json().catch(() => ({}))) as {
          submissionId?: string;
          includeCachedFeedback?: boolean;
        };
        const submissionId = typeof body.submissionId === 'string' ? body.submissionId.trim() : '';
        if (!submissionId) return this.json({ ok: false, error: 'Missing submissionId.' }, 400);
        const rows = sql
          .exec('SELECT * FROM writing_ai_jobs WHERE submission_id = ? LIMIT 1', submissionId)
          .toArray();
        if (rows.length === 0) return this.json({ ok: true, found: false, job: null });
        return this.json({
          ok: true,
          found: true,
          job: formatWritingJobRow(rows[0], Boolean(body.includeCachedFeedback)),
        });
      }

      if (path === '/writing/queue/list' && request.method === 'POST') {
        const body = (await request.json().catch(() => ({}))) as {
          status?: string;
          studentId?: string;
          limit?: number;
        };
        const limit = Math.max(1, Math.min(200, Math.floor(Number(body.limit || 50))));
        const countRows = sql
          .exec('SELECT status, COUNT(*) as cnt FROM writing_ai_jobs GROUP BY status')
          .toArray();
        const counts: Record<string, number> = {
          pending: 0,
          processing: 0,
          completed: 0,
          needs_attention: 0,
        };
        for (const r of countRows) {
          counts[String(r.status)] = Number(r.cnt || 0);
        }

        let jobRows: Record<string, unknown>[];
        const statusFilter = typeof body.status === 'string' ? body.status.trim() : '';
        const studentFilter = typeof body.studentId === 'string' ? body.studentId.trim() : '';
        if (studentFilter) {
          jobRows = sql
            .exec(
              'SELECT * FROM writing_ai_jobs WHERE student_id = ? ORDER BY created_at DESC LIMIT ?',
              studentFilter,
              limit
            )
            .toArray();
        } else if (
          statusFilter === 'pending' ||
          statusFilter === 'processing' ||
          statusFilter === 'completed' ||
          statusFilter === 'needs_attention'
        ) {
          jobRows = sql
            .exec(
              'SELECT * FROM writing_ai_jobs WHERE status = ? ORDER BY updated_at DESC LIMIT ?',
              statusFilter,
              limit
            )
            .toArray();
        } else if (statusFilter === 'active') {
          jobRows = sql
            .exec(
              "SELECT * FROM writing_ai_jobs WHERE status IN ('pending', 'processing', 'needs_attention') ORDER BY updated_at DESC LIMIT ?",
              limit
            )
            .toArray();
        } else {
          jobRows = sql
            .exec('SELECT * FROM writing_ai_jobs ORDER BY updated_at DESC LIMIT ?', limit)
            .toArray();
        }

        return this.json({
          ok: true,
          counts,
          jobs: jobRows.map((r) => formatWritingJobRow(r, false)),
        });
      }

      if (path === '/writing/queue/retry' && request.method === 'POST') {
        const body = (await request.json().catch(() => ({}))) as {
          submissionId?: string;
          nowMs?: number;
        };
        const submissionId = typeof body.submissionId === 'string' ? body.submissionId.trim() : '';
        const tsNow = typeof body.nowMs === 'number' && Number.isFinite(body.nowMs) ? Math.floor(body.nowMs) : now;
        if (!submissionId) return this.json({ ok: false, error: 'Missing submissionId.' }, 400);
        const rows = sql
          .exec('SELECT * FROM writing_ai_jobs WHERE submission_id = ? LIMIT 1', submissionId)
          .toArray();
        if (rows.length === 0) return this.json({ ok: false, error: 'Job not found.' }, 404);
        const row = rows[0];
        if (String(row.status) === 'completed') {
          return this.json(
            {
              ok: false,
              code: 'ALREADY_COMPLETED',
              error: 'This submission already has completed AI feedback and will not be re-evaluated.',
              job: formatWritingJobRow(row, false),
            },
            409
          );
        }
        const attempts = Number(row.attempts || 0);
        const maxAttempts = Number(row.max_attempts || 6);
        const nextMaxAttempts = attempts >= maxAttempts ? attempts + 3 : maxAttempts;
        // Preserve cached_feedback_json so a Firestore-only retry never re-calls Gemini.
        sql.exec(
          `UPDATE writing_ai_jobs
           SET status = 'pending', max_attempts = ?, next_retry_at = ?, lease_expires_at = NULL, updated_at = ?
           WHERE submission_id = ?`,
          nextMaxAttempts,
          tsNow,
          tsNow,
          submissionId
        );
        const fresh = sql
          .exec('SELECT * FROM writing_ai_jobs WHERE submission_id = ? LIMIT 1', submissionId)
          .toArray();
        return this.json({
          ok: true,
          requeued: true,
          job: formatWritingJobRow(fresh[0], false),
        });
      }

      return this.json({ ok: false, error: 'not_found' }, 404);
    } catch (err) {
      return this.json(
        { ok: false, error: err instanceof Error ? err.message.slice(0, 200) : 'do_error' },
        500
      );
    }
  }
}
