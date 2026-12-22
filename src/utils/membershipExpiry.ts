export interface MembershipExpiryFields {
  lifetimeAccess?: boolean;
  membershipTier?: string;
  membershipExpiresAt?: string;
  membershipExpiresAtTs?: unknown;
}

/**
 * Parses a Firestore Timestamp, REST timestampValue string, JS Date, epoch ms,
 * or ISO-8601 string into epoch milliseconds. Returns null if empty or invalid.
 */
export function parseExpiryMs(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isNaN(ms) ? null : ms;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const ms = Date.parse(trimmed);
    return Number.isNaN(ms) ? null : ms;
  }
  if (typeof value === 'object') {
    const obj = value as {
      toMillis?: () => number;
      seconds?: number;
      _seconds?: number;
      nanoseconds?: number;
      _nanoseconds?: number;
    };
    if (typeof obj.toMillis === 'function') {
      const ms = obj.toMillis();
      return Number.isFinite(ms) ? ms : null;
    }
    const seconds =
      typeof obj.seconds === 'number'
        ? obj.seconds
        : typeof obj._seconds === 'number'
          ? obj._seconds
          : null;
    if (seconds !== null && Number.isFinite(seconds)) {
      const nanos =
        typeof obj.nanoseconds === 'number'
          ? obj.nanoseconds
          : typeof obj._nanoseconds === 'number'
            ? obj._nanoseconds
            : 0;
      return seconds * 1000 + Math.floor(nanos / 1_000_000);
    }
  }
  return null;
}

/**
 * Resolves the authoritative expiration epoch ms for a user profile.
 * Lifetime members (lifetimeAccess === true) never expire and return null.
 * Prefers the Firestore Timestamp field (membershipExpiresAtTs), falling back
 * to the legacy ISO string (membershipExpiresAt) for unmigrated docs.
 */
export function resolveEffectiveExpiryMs(
  profile: MembershipExpiryFields | null | undefined
): number | null {
  if (!profile) return null;
  if (profile.lifetimeAccess === true) return null;
  const tsMs = parseExpiryMs(profile.membershipExpiresAtTs);
  if (tsMs !== null) return tsMs;
  return parseExpiryMs(profile.membershipExpiresAt);
}

/**
 * Returns true if the given membership profile has a finite expiration date
 * that is at or before nowMs. Lifetime members always return false.
 */
export function isProfileExpired(
  profile: MembershipExpiryFields | null | undefined,
  nowMs = Date.now()
): boolean {
  const expiryMs = resolveEffectiveExpiryMs(profile);
  return expiryMs !== null && expiryMs <= nowMs;
}

export interface RawFirestoreFieldMap {
  [key: string]:
    | { stringValue?: string }
    | { booleanValue?: boolean }
    | { timestampValue?: string }
    | { nullValue?: null }
    | Record<string, unknown>
    | undefined;
}

export type ExpiryMigrationPlan =
  | { action: 'skip'; reason: 'lifetime' | 'already_migrated' | 'no_expiry_string' | 'invalid_expiry_string' }
  | { action: 'migrate'; isoTimestamp: string; date: Date; alreadyExpired: boolean };

/**
 * Pure, idempotent migration planner for a raw Firestore REST user document.
 * - Never overwrites an existing valid membershipExpiresAtTs timestampValue.
 * - Never alters lifetime accounts (lifetimeAccess === true).
 * - Converts valid legacy membershipExpiresAt ISO strings into a Firestore Timestamp.
 */
export function planExpiryTimestampMigration(
  rawFields: RawFirestoreFieldMap | undefined,
  nowMs = Date.now()
): ExpiryMigrationPlan {
  if (!rawFields) {
    return { action: 'skip', reason: 'no_expiry_string' };
  }

  const lifetimeField = rawFields.lifetimeAccess as { booleanValue?: boolean } | undefined;
  if (lifetimeField?.booleanValue === true) {
    return { action: 'skip', reason: 'lifetime' };
  }

  const tsField = rawFields.membershipExpiresAtTs as { timestampValue?: string } | undefined;
  if (tsField && typeof tsField.timestampValue === 'string' && parseExpiryMs(tsField.timestampValue) !== null) {
    return { action: 'skip', reason: 'already_migrated' };
  }

  const strField = rawFields.membershipExpiresAt as { stringValue?: string } | undefined;
  const rawStr = typeof strField?.stringValue === 'string' ? strField.stringValue.trim() : '';
  if (!rawStr) {
    return { action: 'skip', reason: 'no_expiry_string' };
  }

  const parsedMs = parseExpiryMs(rawStr);
  if (parsedMs === null) {
    return { action: 'skip', reason: 'invalid_expiry_string' };
  }

  const date = new Date(parsedMs);
  return {
    action: 'migrate',
    isoTimestamp: date.toISOString(),
    date,
    alreadyExpired: parsedMs <= nowMs,
  };
}
