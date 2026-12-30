import type {
  MembershipPlan,
  MembershipStatus,
  MembershipSubscription,
  MembershipTier,
  SkillModule,
  UserProfile,
} from '../types.ts';
import { getYangonDateString, parseAnyTimestampToMs } from './yangonTime.ts';

export const ALL_MODULES: SkillModule[] = [
  'listening',
  'reading',
  'speaking',
  'writing',
  'grammar',
];

export type CustomerSheetStatus = 'Active' | 'Expired' | 'Revoked' | 'Non-Member';

/**
 * Canonical global transaction ID normalization.
 * Strips whitespace, hyphens, underscores, slashes, and punctuation; lowercases.
 * Ensures case/space/hyphen variants (e.g. "KBZ-123 456" and "kbz123456") collide cleanly.
 */
export function normalizeTransactionIdCanonical(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/[\r\n\0]+/g, ' ')
    .trim()
    .slice(0, 120)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');
}

/**
 * Returns the canonical normalized transaction ID from a subscription record,
 * checking `normalizedTransactionId`, `transactionId`, and `paymentReference`.
 */
export function getSubscriptionNormalizedTxId(
  sub: Partial<MembershipSubscription> | null | undefined
): string {
  if (!sub) return '';
  return (
    normalizeTransactionIdCanonical((sub as { normalizedTransactionId?: unknown }).normalizedTransactionId) ||
    normalizeTransactionIdCanonical(sub.transactionId) ||
    normalizeTransactionIdCanonical(sub.paymentReference)
  );
}

/**
 * Checks whether a subscription record represents a non-rejected claim on a transaction ID.
 * Pending, manual-review, approved, active, and even revoked records stay visible to
 * global duplicate checks so reused transaction IDs are never auto-approved.
 */
export function isSubscriptionBlockingDuplicate(
  sub: Partial<MembershipSubscription> | null | undefined
): boolean {
  if (!sub) return false;
  if (sub.status === 'rejected') return false;
  return true;
}

/**
 * Global normalized duplicate finder over a list of subscriptions.
 */
export function findNormalizedDuplicateSubscriptions(
  candidates: Partial<MembershipSubscription>[],
  rawTxId: unknown,
  opts?: { excludeSubId?: string }
): Partial<MembershipSubscription>[] {
  const target = normalizeTransactionIdCanonical(rawTxId);
  if (!target || target.length < 4) return [];
  const excludeId = opts?.excludeSubId || '';
  return candidates.filter((item) => {
    if (excludeId && item.id === excludeId) return false;
    if (!isSubscriptionBlockingDuplicate(item)) return false;
    const txA = normalizeTransactionIdCanonical(item.transactionId);
    const txB = normalizeTransactionIdCanonical(item.paymentReference);
    const txC = normalizeTransactionIdCanonical(
      (item as { normalizedTransactionId?: unknown }).normalizedTransactionId
    );
    return txA === target || txB === target || txC === target;
  });
}

function inferDurationDays(
  sub: Partial<MembershipSubscription>,
  fallbackPlans?: MembershipPlan[]
): number {
  if (typeof sub.durationDays === 'number' && Number.isFinite(sub.durationDays)) {
    return Math.max(0, Math.round(sub.durationDays));
  }
  const planId = (sub.planId || '').trim();
  const planName = (sub.planName || '').trim().toLowerCase();
  const matchedPlan = fallbackPlans?.find(
    (p) => p.id === planId || (planName && p.name.trim().toLowerCase() === planName)
  );
  if (matchedPlan && typeof matchedPlan.durationDays === 'number') {
    return Math.max(0, Math.round(matchedPlan.durationDays));
  }
  if (planId === 'plan_lifetime' || planName.includes('lifetime')) return 0;
  if (planId === 'plan_1month' || planName.includes('1 month')) return 30;
  if (planId === 'plan_3months' || planName.includes('3 month')) return 90;
  if (planId === 'plan_6months' || planName.includes('6 month')) return 180;
  if (planId === 'plan_1year' || planName.includes('1 year') || planName.includes('annual')) return 365;
  return 0;
}

function inferTierForSubscription(
  sub: Partial<MembershipSubscription>,
  isLifetime: boolean,
  fallbackPlans?: MembershipPlan[]
): MembershipTier {
  if (isLifetime) return 'lifetime';
  const plan = fallbackPlans?.find((p) => p.id === sub.planId);
  if (plan?.tierKey && plan.tierKey !== 'free') return plan.tierKey;
  if ((sub.planName || '').toLowerCase().includes('pro')) return 'pro';
  return 'plus';
}

export interface SubscriptionAccessEvaluation {
  validForAccess: boolean;
  isApprovedRecord: boolean;
  isRevoked: boolean;
  isArchived: boolean;
  isExpired: boolean;
  isLifetime: boolean;
  startAtMs: number | null;
  expiresAtMs: number | null;
  durationDays: number;
}

/**
 * Evaluates whether a single `membershipSubscriptions` record grants active access at `nowMs`.
 * - Revoked, archived, rejected, cancelled, or pending records do NOT grant access.
 * - `durationDays === 0` (or explicit lifetime plan) grants lifetime access (`expiresAtMs: null`).
 * - Finite subscriptions expire strictly after `startAtMs + durationDays * 86400_000`
 *   (or explicit `effectiveEndDate` / `membershipExpiresAt` if stored on the record).
 */
export function evaluateSubscriptionAccess(
  sub: Partial<MembershipSubscription>,
  nowMs = Date.now(),
  fallbackPlans?: MembershipPlan[]
): SubscriptionAccessEvaluation {
  const isRevoked = sub.revocationStatus === 'revoked';
  const isArchived = sub.archived === true;
  const isApprovedRecord =
    (sub.status === 'verified' || sub.status === 'active') && !isRevoked;

  const durationDays = inferDurationDays(sub, fallbackPlans);
  const startAtMs =
    parseAnyTimestampToMs((sub as { effectiveStartDate?: unknown }).effectiveStartDate) ??
    parseAnyTimestampToMs(sub.verifiedAt) ??
    parseAnyTimestampToMs(sub.paymentDate) ??
    parseAnyTimestampToMs(sub.createdAt);

  const explicitExpiryMs = parseAnyTimestampToMs(
    (sub as { effectiveEndDate?: unknown }).effectiveEndDate ||
      (sub as { expiresAt?: unknown }).expiresAt ||
      (sub as { membershipExpiresAt?: unknown }).membershipExpiresAt
  );

  const isLifetime = durationDays === 0 && explicitExpiryMs === null;

  let expiresAtMs: number | null = null;
  if (!isLifetime) {
    if (explicitExpiryMs !== null) {
      expiresAtMs = explicitExpiryMs;
    } else if (startAtMs !== null && durationDays > 0) {
      expiresAtMs = startAtMs + durationDays * 24 * 60 * 60 * 1000;
    }
  }

  const isExpired = !isLifetime && expiresAtMs !== null && expiresAtMs <= nowMs;
  const validForAccess = isApprovedRecord && !isArchived && !isExpired;

  return {
    validForAccess,
    isApprovedRecord,
    isRevoked,
    isArchived,
    isExpired,
    isLifetime,
    startAtMs,
    expiresAtMs,
    durationDays,
  };
}

export interface EffectiveMembershipSummary {
  hasActiveAccess: boolean;
  membershipStatus: MembershipStatus;
  membershipTier: MembershipTier;
  lifetimeAccess: boolean;
  membershipExpiresAt: string;
  membershipExpiresAtMs: number | null;
  activePlanId: string;
  activePlanName: string;
  allowedModules: SkillModule[];
  effectiveSubscriptionId: string;
  startDateYangon: string;
  expiryDateYangon: string;
  sheetStatus: CustomerSheetStatus;
  validSubscriptionCount: number;
}

/**
 * Recalculates a user's effective membership state from ALL their subscription records.
 * Used on revocation, cancellation, expiry reconciliation, and Google Sheets `Customers` sync
 * so revoking one subscription never deactivates another valid active or lifetime subscription.
 */
export function computeEffectiveMembershipFromSubscriptions(
  subscriptions: MembershipSubscription[],
  opts?: {
    excludeSubId?: string;
    now?: Date;
    fallbackPlans?: MembershipPlan[];
    markRevokedIfEmpty?: boolean;
  }
): EffectiveMembershipSummary {
  const nowDate = opts?.now ?? new Date();
  const nowMs = nowDate.getTime();
  const excludeId = opts?.excludeSubId || '';

  const evaluated = (subscriptions || [])
    .filter((s) => Boolean(s && s.id !== excludeId))
    .map((sub) => ({
      sub,
      eval: evaluateSubscriptionAccess(sub, nowMs, opts?.fallbackPlans),
    }));

  const valid = evaluated.filter((item) => item.eval.validForAccess);

  if (valid.length > 0) {
    // Prefer lifetime subscriptions first; otherwise choose the subscription with the furthest expiry.
    const lifetimeMatch = valid
      .filter((item) => item.eval.isLifetime)
      .sort((a, b) => (b.eval.startAtMs ?? 0) - (a.eval.startAtMs ?? 0))[0];

    const winner =
      lifetimeMatch ||
      valid.sort((a, b) => (b.eval.expiresAtMs ?? 0) - (a.eval.expiresAtMs ?? 0))[0];

    const combinedModules = new Set<SkillModule>();
    for (const item of valid) {
      const mods = Array.isArray(item.sub.allowedModules) ? item.sub.allowedModules : [];
      if (mods.length === 0) {
        ALL_MODULES.forEach((m) => combinedModules.add(m));
      } else {
        mods.forEach((m) => {
          if (ALL_MODULES.includes(m)) combinedModules.add(m);
        });
      }
    }
    const allowedModules =
      combinedModules.size > 0 ? Array.from(combinedModules) : [...ALL_MODULES];

    const isLifetime = winner.eval.isLifetime;
    const expiresAtMs = isLifetime ? null : winner.eval.expiresAtMs;
    const membershipExpiresAt = expiresAtMs !== null ? new Date(expiresAtMs).toISOString() : '';

    return {
      hasActiveAccess: true,
      membershipStatus: 'approved',
      membershipTier: inferTierForSubscription(winner.sub, isLifetime, opts?.fallbackPlans),
      lifetimeAccess: isLifetime,
      membershipExpiresAt,
      membershipExpiresAtMs: expiresAtMs,
      activePlanId: winner.sub.planId || '',
      activePlanName: winner.sub.planName || '',
      allowedModules,
      effectiveSubscriptionId: winner.sub.id,
      startDateYangon:
        winner.eval.startAtMs !== null ? getYangonDateString(winner.eval.startAtMs) : '',
      expiryDateYangon:
        isLifetime ? 'Lifetime' : expiresAtMs !== null ? getYangonDateString(expiresAtMs) : '',
      sheetStatus: 'Active',
      validSubscriptionCount: valid.length,
    };
  }

  // No valid active subscription remains; derive accurate historical Sheet status.
  const anyExpired = evaluated.some((item) => item.eval.isApprovedRecord && item.eval.isExpired);
  const anyRevoked =
    Boolean(opts?.markRevokedIfEmpty) || evaluated.some((item) => item.eval.isRevoked);

  const sheetStatus: CustomerSheetStatus = anyExpired
    ? 'Expired'
    : anyRevoked
      ? 'Revoked'
      : 'Non-Member';

  return {
    hasActiveAccess: false,
    membershipStatus: 'inactive',
    membershipTier: 'free',
    lifetimeAccess: false,
    membershipExpiresAt: '',
    membershipExpiresAtMs: null,
    activePlanId: '',
    activePlanName: '',
    allowedModules: [],
    effectiveSubscriptionId: '',
    startDateYangon: '',
    expiryDateYangon: '',
    sheetStatus,
    validSubscriptionCount: 0,
  };
}

/**
 * Derives the exact `Customers` sheet status value (`Active`, `Expired`, `Revoked`, `Non-Member`)
 * from ALL subscriptions, falling back safely to the user profile if no subscriptions exist yet.
 */
export function deriveCustomerSheetStatus(
  user: Partial<UserProfile> | null | undefined,
  subscriptions: MembershipSubscription[],
  now = new Date(),
  fallbackPlans?: MembershipPlan[]
): CustomerSheetStatus {
  if (subscriptions && subscriptions.length > 0) {
    return computeEffectiveMembershipFromSubscriptions(subscriptions, {
      now,
      fallbackPlans,
    }).sheetStatus;
  }
  if (!user) return 'Non-Member';
  if (user.lifetimeAccess === true && user.membershipStatus === 'approved') {
    return 'Active';
  }
  if (user.membershipStatus === 'approved') {
    const expMs = parseAnyTimestampToMs(user.membershipExpiresAtTs || user.membershipExpiresAt);
    if (expMs !== null && expMs <= now.getTime()) return 'Expired';
    return 'Active';
  }
  return 'Non-Member';
}
