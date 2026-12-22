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

      return this.json({ ok: false, error: 'not_found' }, 404);
    } catch (err) {
      return this.json(
        { ok: false, error: err instanceof Error ? err.message.slice(0, 200) : 'do_error' },
        500
      );
    }
  }
}
