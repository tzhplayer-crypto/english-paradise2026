import type { CommitWriteInput } from './firestoreRest.ts';
import {
  isProfileExpired,
  resolveEffectiveExpiryMs,
} from '../src/utils/membershipExpiry.ts';
import { ALL_SKILL_MODULES } from '../src/data/defaultSeed.ts';
import {
  computeEffectiveMembershipFromSubscriptions,
  normalizeTransactionIdCanonical,
} from '../src/utils/membershipRecalc.ts';
import {
  getYangonDateString,
  resolveBusinessPaymentDate,
} from '../src/utils/yangonTime.ts';
import type {
  MembershipPlan,
  MembershipSubscription,
  MembershipTier,
  SkillModule,
  UserProfile,
} from '../src/types.ts';

export interface MembershipDecisionPlanResult {
  alreadyProcessed: boolean;
  writes: CommitWriteInput[];
  membershipStatus: 'approved' | 'rejected';
  durationDays: number;
  isLifetime: boolean;
  membershipTier: MembershipTier;
  membershipExpiresAt: string;
  membershipExpiresAtTs: Date | null;
  allowedModules: SkillModule[];
}

export interface BuildMembershipDecisionInput {
  subId: string;
  subDoc: MembershipSubscription;
  targetUser: UserProfile | null;
  planFallback: MembershipPlan | null;
  approve: boolean;
  rejectionReason?: string;
  actorEmailOrId: string;
  actorUid: string;
  now?: Date;
}

/**
 * Returns true when an existing Website user profile holds lifetime access.
 */
export function isLifetimeUserProfile(
  user: Pick<UserProfile, 'lifetimeAccess' | 'membershipTier'> | null | undefined
): boolean {
  if (!user) return false;
  return user.lifetimeAccess === true || user.membershipTier === 'lifetime';
}

/**
 * Calculates the new finite expiry Date by extending from the later of the
 * existing valid expiry date or `nowMs`, never overwriting remaining days.
 * Returns null for lifetime plans (durationDays <= 0).
 */
export function computeExtendedExpiryDate(
  targetUser: Pick<UserProfile, 'lifetimeAccess' | 'membershipTier' | 'membershipExpiresAt' | 'membershipExpiresAtTs'> | null | undefined,
  durationDays: number,
  nowMs: number
): Date | null {
  if (durationDays <= 0) return null;
  const currentExpiryMs = resolveEffectiveExpiryMs(targetUser);
  const baseMs = currentExpiryMs !== null && currentExpiryMs > nowMs ? currentExpiryMs : nowMs;
  return new Date(baseMs + durationDays * 86_400_000);
}

/**
 * Pure, idempotent decision write-builder reused by both manual Admin decisions
 * and server-authorized CFO automatic approvals.
 * Preserves exact existing duration, tier, lifetimeAccess, expiry Timestamp,
 * allowedModules, and active-plan rejection safeguards.
 * Extends finite memberships from the later of current expiry or now.
 */
export function buildMembershipDecisionWrites(
  input: BuildMembershipDecisionInput
): MembershipDecisionPlanResult {
  const nowDate = input.now ?? new Date();
  const nowIso = nowDate.toISOString();
  const nowMs = nowDate.getTime();
  const { subId, subDoc, targetUser, planFallback, approve } = input;

  // Idempotency guard: never re-approve an already verified subscription
  // (prevents extending or resetting a finite plan's expiry date on retries/double-clicks).
  if (approve && subDoc.status === 'verified' && subDoc.paymentVerified === true) {
    const existingDuration =
      typeof subDoc.durationDays === 'number'
        ? Math.max(0, subDoc.durationDays)
        : typeof planFallback?.durationDays === 'number'
          ? Math.max(0, planFallback.durationDays)
          : 0;
    const existingIsLifetime = isLifetimeUserProfile(targetUser) || existingDuration === 0;
    const existingTier: MembershipTier = targetUser?.membershipTier
      ? targetUser.membershipTier
      : existingIsLifetime
        ? 'lifetime'
        : subDoc.planId === 'plan_starter'
          ? 'plus'
          : 'pro';
    const existingExpMs = resolveEffectiveExpiryMs(targetUser);
    return {
      alreadyProcessed: true,
      writes: [],
      membershipStatus: 'approved',
      durationDays: existingDuration,
      isLifetime: existingIsLifetime,
      membershipTier: existingTier,
      membershipExpiresAt:
        typeof targetUser?.membershipExpiresAt === 'string' && targetUser.membershipExpiresAt
          ? targetUser.membershipExpiresAt
          : existingExpMs !== null
            ? new Date(existingExpMs).toISOString()
            : '',
      membershipExpiresAtTs: existingExpMs !== null ? new Date(existingExpMs) : null,
      allowedModules: Array.isArray(targetUser?.allowedModules) && targetUser.allowedModules.length > 0
        ? targetUser.allowedModules.filter((m): m is SkillModule => ALL_SKILL_MODULES.includes(m))
        : [...ALL_SKILL_MODULES],
    };
  }

  // Idempotency guard: avoid duplicate writes when rejecting an already rejected request.
  if (!approve && subDoc.status === 'rejected' && subDoc.paymentVerified === false) {
    return {
      alreadyProcessed: true,
      writes: [],
      membershipStatus: 'rejected',
      durationDays: 0,
      isLifetime: isLifetimeUserProfile(targetUser),
      membershipTier: targetUser?.membershipTier || 'free',
      membershipExpiresAt: targetUser?.membershipExpiresAt || '',
      membershipExpiresAtTs: null,
      allowedModules: [],
    };
  }

  const cleanRejectionReason =
    !approve && typeof input.rejectionReason === 'string'
      ? input.rejectionReason.trim().slice(0, 400)
      : '';

  const approvalDateYangon = getYangonDateString(nowDate);
  const subUpdateFields: Record<string, unknown> = {
    paymentVerified: approve,
    status: approve ? 'verified' : 'rejected',
    verifiedBy: input.actorEmailOrId,
    verifiedByUid: input.actorUid,
    verifiedAt: nowIso,
  };
  const subMaskPaths = [
    'paymentVerified',
    'status',
    'verifiedBy',
    'verifiedByUid',
    'verifiedAt',
  ];
  const canonicalTx = normalizeTransactionIdCanonical(
    subDoc.transactionId || subDoc.paymentReference || ''
  );
  if (canonicalTx && !(subDoc as { normalizedTransactionId?: string }).normalizedTransactionId) {
    subUpdateFields.normalizedTransactionId = canonicalTx;
    subMaskPaths.push('normalizedTransactionId');
  }
  if (!approve && cleanRejectionReason) {
    subUpdateFields.rejectionReason = cleanRejectionReason;
    subMaskPaths.push('rejectionReason');
  }

  const durationDays =
    typeof subDoc.durationDays === 'number'
      ? Math.max(0, subDoc.durationDays)
      : typeof planFallback?.durationDays === 'number'
        ? Math.max(0, planFallback.durationDays)
        : 0;
  const targetIsAlreadyLifetime = isLifetimeUserProfile(targetUser);
  const isLifetime = durationDays === 0 || targetIsAlreadyLifetime;
  const membershipTier: MembershipTier = isLifetime
    ? 'lifetime'
    : planFallback?.tierKey && planFallback.tierKey !== 'free'
      ? planFallback.tierKey
      : subDoc.planId === 'plan_starter'
        ? 'plus'
        : 'pro';
  const expiresAtDate = isLifetime
    ? null
    : computeExtendedExpiryDate(targetUser, durationDays, nowMs);
  const membershipExpiresAt = expiresAtDate ? expiresAtDate.toISOString() : '';

  if (approve) {
    subUpdateFields.approvalDateYangon = approvalDateYangon;
    subUpdateFields.effectiveStartDate = nowIso;
    subMaskPaths.push('approvalDateYangon', 'effectiveStartDate');
    if (membershipExpiresAt) {
      subUpdateFields.effectiveEndDate = membershipExpiresAt;
      subMaskPaths.push('effectiveEndDate');
    }
  }

  const writes: CommitWriteInput[] = [
    {
      collection: 'membershipSubscriptions',
      docId: subId,
      fields: subUpdateFields,
      updateMaskPaths: subMaskPaths,
      serverTimestampFields: ['updatedAt'],
      mustExist: true,
    },
  ];
  const rawModules =
    Array.isArray(subDoc.allowedModules) && subDoc.allowedModules.length > 0
      ? subDoc.allowedModules
      : planFallback?.allowedModules || ALL_SKILL_MODULES;
  const filteredModules = rawModules.filter((m): m is SkillModule =>
    ALL_SKILL_MODULES.includes(m)
  );
  const allowedModules = filteredModules.length > 0 ? filteredModules : [...ALL_SKILL_MODULES];

  const targetUserId = subDoc.userId;
  if (targetUserId && targetUserId !== 'guest' && targetUser) {
    const rawPendingSubId = (
      targetUser as unknown as { pendingSubscriptionId?: unknown }
    ).pendingSubscriptionId;
    const shouldClearPendingSubId =
      rawPendingSubId === subId || rawPendingSubId === null;

    if (approve) {
      const userFields: Record<string, unknown> = {
        membershipStatus: 'approved',
        membershipTier,
        lifetimeAccess: isLifetime,
        membershipExpiresAt,
        membershipExpiresAtTs: expiresAtDate,
        activePlanId: targetIsAlreadyLifetime && targetUser.activePlanId ? targetUser.activePlanId : subDoc.planId,
        activePlanName: targetIsAlreadyLifetime && targetUser.activePlanName ? targetUser.activePlanName : subDoc.planName,
        allowedModules: targetIsAlreadyLifetime && Array.isArray(targetUser.allowedModules) && targetUser.allowedModules.length > 0
          ? targetUser.allowedModules.filter((m): m is SkillModule => ALL_SKILL_MODULES.includes(m))
          : allowedModules,
        approvedByAdminId: input.actorUid,
      };
      const userMaskPaths = [
        'membershipStatus',
        'membershipTier',
        'lifetimeAccess',
        'membershipExpiresAt',
        'membershipExpiresAtTs',
        'activePlanId',
        'activePlanName',
        'allowedModules',
        'approvedByAdminId',
      ];
      if (isLifetime && !targetIsAlreadyLifetime) {
        userFields.lifetimeActivatedAt = nowIso;
        userMaskPaths.push('lifetimeActivatedAt');
      }
      if (shouldClearPendingSubId) {
        userFields.pendingSubscriptionId = '';
        userMaskPaths.push('pendingSubscriptionId');
      }
      writes.push({
        collection: 'users',
        docId: targetUserId,
        fields: userFields,
        updateMaskPaths: userMaskPaths,
        serverTimestampFields: ['updatedAt'],
        mustExist: true,
      });
    } else {
      const effectiveExpiryMs = resolveEffectiveExpiryMs(targetUser);
      const stillHasActivePlan =
        targetUser.membershipStatus === 'approved' &&
        !isProfileExpired(targetUser, nowMs) &&
        (targetUser.lifetimeAccess === true || effectiveExpiryMs === null || effectiveExpiryMs > nowMs);

      const rejectUserFields: Record<string, unknown> = stillHasActivePlan
        ? {
            approvedByAdminId: input.actorUid,
          }
        : {
            membershipStatus: 'rejected',
            membershipTier: targetUser.membershipTier === 'lifetime' ? 'lifetime' : 'free',
            lifetimeAccess: targetUser.membershipTier === 'lifetime',
            approvedByAdminId: input.actorUid,
          };
      const rejectUserMaskPaths = stillHasActivePlan
        ? ['approvedByAdminId']
        : ['membershipStatus', 'membershipTier', 'lifetimeAccess', 'approvedByAdminId'];

      if (shouldClearPendingSubId) {
        rejectUserFields.pendingSubscriptionId = '';
        rejectUserMaskPaths.push('pendingSubscriptionId');
      }

      writes.push({
        collection: 'users',
        docId: targetUserId,
        fields: rejectUserFields,
        updateMaskPaths: rejectUserMaskPaths,
        serverTimestampFields: ['updatedAt'],
        mustExist: true,
      });
    }
  }

  return {
    alreadyProcessed: false,
    writes,
    membershipStatus: approve ? 'approved' : 'rejected',
    durationDays,
    isLifetime,
    membershipTier,
    membershipExpiresAt,
    membershipExpiresAtTs: expiresAtDate,
    allowedModules,
  };
}

/**
 * Pure helper to calculate duration and expiry metadata for a customer matched
 * to a known plan from the existing catalog. When `existingUser` is provided
 * and is non-lifetime, finite plans extend from max(currentExpiry, now).
 */
export function computePlanEntitlement(
  plan: MembershipPlan,
  now = new Date(),
  existingUser?: UserProfile | null
): {
  planId: string;
  planName: string;
  durationDays: number;
  isLifetime: boolean;
  membershipTier: MembershipTier;
  membershipExpiresAt: string;
  membershipExpiresAtTs: Date | null;
  allowedModules: SkillModule[];
} {
  const durationDays =
    typeof plan.durationDays === 'number' && Number.isFinite(plan.durationDays)
      ? Math.max(0, Math.round(plan.durationDays))
      : 0;
  const isLifetime = durationDays === 0;
  const membershipTier: MembershipTier =
    plan.tierKey && plan.tierKey !== 'free'
      ? plan.tierKey
      : isLifetime
        ? 'lifetime'
        : plan.id === 'plan_starter'
          ? 'plus'
          : 'pro';
  const expiresAtDate = isLifetime
    ? null
    : computeExtendedExpiryDate(existingUser, durationDays, now.getTime());
  const rawModules =
    Array.isArray(plan.allowedModules) && plan.allowedModules.length > 0
      ? plan.allowedModules.filter((m): m is SkillModule => ALL_SKILL_MODULES.includes(m))
      : [...ALL_SKILL_MODULES];

  return {
    planId: plan.id,
    planName: plan.name,
    durationDays,
    isLifetime,
    membershipTier,
    membershipExpiresAt: expiresAtDate ? expiresAtDate.toISOString() : '',
    membershipExpiresAtTs: expiresAtDate,
    allowedModules: rawModules.length > 0 ? rawModules : [...ALL_SKILL_MODULES],
  };
}

export interface DirectExtensionLedgerMeta {
  subscriptionId: string;
  extensionEventId?: string;
  source?: 'telegram' | 'admin_manual';
  telegramChatId?: string;
  transactionId?: string;
  paymentMethod?: string;
  amount?: number;
  currency?: string;
  paymentDate?: string;
  studentEmail?: string;
  studentName?: string;
  actorEmail?: string;
}

export interface BuildDirectMembershipExtensionInput {
  targetUserId: string;
  targetUser: UserProfile;
  plan: MembershipPlan;
  actorUid: string;
  actorEmail?: string;
  ledgerMeta?: DirectExtensionLedgerMeta;
  now?: Date;
}

/**
 * Pure write-builder for direct Website student membership extensions
 * (used when a Telegram Sales Bot payment is CFO-approved and matched to
 * exactly one existing non-lifetime Website `users` document by email).
 *
 * When `ledgerMeta` is supplied, atomically creates a deterministic
 * `membershipSubscriptions` ledger document (`mustExist: false`) in the same
 * commit batch so payment history, revenue reporting, duplicate protection,
 * and Google Sheets synchronization stay strictly consistent.
 */
export function buildDirectMembershipExtensionWrite(
  input: BuildDirectMembershipExtensionInput
): MembershipDecisionPlanResult & { ledgerSubscriptionId?: string } {
  const nowDate = input.now ?? new Date();
  const nowIso = nowDate.toISOString();
  const approvalDateYangon = getYangonDateString(nowDate);
  const entitlement = computePlanEntitlement(input.plan, nowDate, input.targetUser);

  const userFields: Record<string, unknown> = {
    membershipStatus: 'approved',
    membershipTier: entitlement.membershipTier,
    lifetimeAccess: entitlement.isLifetime,
    membershipExpiresAt: entitlement.membershipExpiresAt,
    membershipExpiresAtTs: entitlement.membershipExpiresAtTs,
    activePlanId: entitlement.planId,
    activePlanName: entitlement.planName,
    allowedModules: entitlement.allowedModules,
    approvedByAdminId: input.actorUid,
  };
  const userMaskPaths = [
    'membershipStatus',
    'membershipTier',
    'lifetimeAccess',
    'membershipExpiresAt',
    'membershipExpiresAtTs',
    'activePlanId',
    'activePlanName',
    'allowedModules',
    'approvedByAdminId',
  ];
  if (entitlement.isLifetime) {
    userFields.lifetimeActivatedAt = nowIso;
    userMaskPaths.push('lifetimeActivatedAt');
  }

  const writes: CommitWriteInput[] = [];
  let ledgerSubscriptionId: string | undefined;

  if (input.ledgerMeta?.subscriptionId) {
    const meta = input.ledgerMeta;
    ledgerSubscriptionId = meta.subscriptionId;
    const rawTxId = (meta.transactionId || '').trim().slice(0, 120);
    const normalizedTxId = normalizeTransactionIdCanonical(rawTxId);
    const paymentDateYangon = resolveBusinessPaymentDate(meta.paymentDate, nowDate);
    const userEmail = (meta.studentEmail || input.targetUser.email || '').trim().slice(0, 200);
    const userName = (meta.studentName || input.targetUser.displayName || '').trim().slice(0, 120);
    const amount =
      typeof meta.amount === 'number' && Number.isFinite(meta.amount)
        ? Math.max(0, meta.amount)
        : Math.max(0, Number(input.plan.priceAmount || 0));
    const currency = (meta.currency || input.plan.currency || 'MMK').trim().slice(0, 16) || 'MMK';

    const subFields: Record<string, unknown> = {
      id: meta.subscriptionId,
      userId: input.targetUserId,
      userEmail,
      ...(userName ? { userName, fullName: userName } : {}),
      planId: entitlement.planId,
      planName: entitlement.planName,
      billingType: input.plan.billingType === 'recurring' ? 'recurring' : 'one_time',
      billingCycle: 'one_time',
      durationDays: entitlement.durationDays,
      ...(input.plan.durationLabel ? { durationLabel: input.plan.durationLabel.slice(0, 100) } : {}),
      allowedModules: entitlement.allowedModules,
      amount,
      currency,
      paymentVerified: true,
      ...(rawTxId ? { paymentReference: rawTxId, transactionId: rawTxId } : {}),
      ...(normalizedTxId ? { normalizedTransactionId: normalizedTxId } : {}),
      ...(meta.paymentMethod ? { paymentMethod: meta.paymentMethod.trim().slice(0, 120) } : {}),
      paymentDate: paymentDateYangon,
      approvalDateYangon,
      effectiveStartDate: nowIso,
      ...(entitlement.membershipExpiresAt ? { effectiveEndDate: entitlement.membershipExpiresAt } : {}),
      source: meta.source || 'telegram',
      ...(meta.telegramChatId ? { telegramChatId: meta.telegramChatId.trim().slice(0, 64) } : {}),
      ...(meta.extensionEventId ? { extensionEventId: meta.extensionEventId.trim().slice(0, 140) } : {}),
      verifiedBy: meta.actorEmail || input.actorEmail || input.actorUid,
      verifiedByUid: input.actorUid,
      verifiedAt: nowIso,
      screenshotAttached: false,
      screenshotStorageMode: 'none',
      status: 'verified',
    };

    writes.push({
      collection: 'membershipSubscriptions',
      docId: meta.subscriptionId,
      fields: subFields,
      serverTimestampFields: ['createdAt', 'updatedAt'],
      mustExist: false,
    });
  }

  writes.push({
    collection: 'users',
    docId: input.targetUserId,
    fields: userFields,
    updateMaskPaths: userMaskPaths,
    serverTimestampFields: ['updatedAt'],
    mustExist: true,
  });

  return {
    alreadyProcessed: false,
    writes,
    membershipStatus: 'approved',
    durationDays: entitlement.durationDays,
    isLifetime: entitlement.isLifetime,
    membershipTier: entitlement.membershipTier,
    membershipExpiresAt: entitlement.membershipExpiresAt,
    membershipExpiresAtTs: entitlement.membershipExpiresAtTs,
    allowedModules: entitlement.allowedModules,
    ...(ledgerSubscriptionId ? { ledgerSubscriptionId } : {}),
  };
}

export interface BuildMembershipRevokeInput {
  subId: string;
  subDoc: MembershipSubscription;
  targetUser: UserProfile | null;
  remainingSubscriptions?: MembershipSubscription[];
  fallbackPlans?: MembershipPlan[];
  reason?: string;
  confirmReRevoke?: boolean;
  actorEmailOrId: string;
  actorUid: string;
  now?: Date;
}

export interface MembershipRevokePlanResult {
  ok: boolean;
  errorStatus?: number;
  errorMessage?: string;
  alreadyRevoked?: boolean;
  writes: CommitWriteInput[];
  revokedAt: string;
  previousStatus: string;
  remainingActiveAccess?: boolean;
  effectiveMembershipStatus?: string;
  effectivePlanId?: string;
  effectivePlanName?: string;
}

/**
 * Pure write-builder for revoking an already-approved membership.
 * Preserves historical payment verification evidence (verifiedBy, verifiedAt,
 * screenshots, OCR results, transaction metadata) and never deletes the user.
 * Sets user membershipStatus to 'inactive' so the user loses paid access immediately
 * and is permitted to submit a new membership request afterward.
 */
export function buildMembershipRevokeWrites(
  input: BuildMembershipRevokeInput
): MembershipRevokePlanResult {
  const nowDate = input.now ?? new Date();
  const nowIso = nowDate.toISOString();
  const { subId, subDoc, targetUser } = input;
  const cleanReason = typeof input.reason === 'string' ? input.reason.trim().slice(0, 400) : '';

  if (subDoc.archived === true) {
    return {
      ok: false,
      errorStatus: 409,
      errorMessage: 'Archived requests cannot be revoked. Restore the request first.',
      writes: [],
      revokedAt: nowIso,
      previousStatus: subDoc.status,
    };
  }

  const isAlreadyRevoked = subDoc.revocationStatus === 'revoked';
  if (isAlreadyRevoked) {
    if (!input.confirmReRevoke || !cleanReason) {
      return {
        ok: false,
        errorStatus: 409,
        errorMessage:
          'This membership has already been revoked. Provide a revocation reason and explicit confirmation to record another revocation action.',
        alreadyRevoked: true,
        writes: [],
        revokedAt: nowIso,
        previousStatus: subDoc.status,
      };
    }
  } else if (subDoc.status !== 'verified' && subDoc.status !== 'active') {
    return {
      ok: false,
      errorStatus: 409,
      errorMessage: 'Only approved or active memberships can be revoked.',
      writes: [],
      revokedAt: nowIso,
      previousStatus: subDoc.status,
    };
  }

  const targetUserId = subDoc.userId;
  if (targetUser && targetUser.uid && targetUserId && targetUser.uid !== targetUserId) {
    return {
      ok: false,
      errorStatus: 409,
      errorMessage: 'Target user mismatch: refusing to revoke another user membership.',
      writes: [],
      revokedAt: nowIso,
      previousStatus: subDoc.status,
    };
  }

  const previousStatus =
    isAlreadyRevoked && typeof subDoc.previousStatus === 'string' && subDoc.previousStatus
      ? subDoc.previousStatus
      : subDoc.status;

  const subUpdateFields: Record<string, unknown> = {
    status: 'cancelled',
    revocationStatus: 'revoked',
    revokedAt: nowIso,
    revokedBy: input.actorEmailOrId,
    revokedByUid: input.actorUid,
    revocationReason: cleanReason,
    previousStatus,
  };
  const subMaskPaths = [
    'status',
    'revocationStatus',
    'revokedAt',
    'revokedBy',
    'revokedByUid',
    'revocationReason',
    'previousStatus',
  ];

  const writes: CommitWriteInput[] = [
    {
      collection: 'membershipSubscriptions',
      docId: subId,
      fields: subUpdateFields,
      updateMaskPaths: subMaskPaths,
      serverTimestampFields: ['updatedAt'],
      mustExist: true,
    },
  ];

  let remainingActiveAccess = false;
  let effectiveMembershipStatus = 'inactive';
  let effectivePlanId = '';
  let effectivePlanName = '';

  if (targetUserId && targetUserId !== 'guest' && targetUser) {
    const rawPendingSubId = (
      targetUser as unknown as { pendingSubscriptionId?: unknown }
    ).pendingSubscriptionId;
    const shouldClearPendingSubId =
      rawPendingSubId === subId || rawPendingSubId === null;

    // Recalculate effective membership from ALL remaining valid subscriptions
    // so revoking one subscription never deactivates another valid active or lifetime plan.
    const recalc = Array.isArray(input.remainingSubscriptions)
      ? computeEffectiveMembershipFromSubscriptions(input.remainingSubscriptions, {
          excludeSubId: subId,
          now: nowDate,
          fallbackPlans: input.fallbackPlans,
          markRevokedIfEmpty: true,
        })
      : null;

    if (recalc && recalc.hasActiveAccess) {
      remainingActiveAccess = true;
      effectiveMembershipStatus = recalc.membershipStatus;
      effectivePlanId = recalc.activePlanId;
      effectivePlanName = recalc.activePlanName;

      const userFields: Record<string, unknown> = {
        membershipStatus: 'approved',
        membershipTier: recalc.membershipTier,
        lifetimeAccess: recalc.lifetimeAccess,
        membershipExpiresAt: recalc.membershipExpiresAt,
        membershipExpiresAtTs:
          recalc.membershipExpiresAtMs !== null ? new Date(recalc.membershipExpiresAtMs) : null,
        activePlanId: recalc.activePlanId,
        activePlanName: recalc.activePlanName,
        allowedModules: recalc.allowedModules,
        approvedByAdminId: input.actorUid,
      };
      const userMaskPaths = [
        'membershipStatus',
        'membershipTier',
        'lifetimeAccess',
        'membershipExpiresAt',
        'membershipExpiresAtTs',
        'activePlanId',
        'activePlanName',
        'allowedModules',
        'approvedByAdminId',
      ];
      if (shouldClearPendingSubId) {
        userFields.pendingSubscriptionId = '';
        userMaskPaths.push('pendingSubscriptionId');
      }
      writes.push({
        collection: 'users',
        docId: targetUserId,
        fields: userFields,
        updateMaskPaths: userMaskPaths,
        serverTimestampFields: ['updatedAt'],
        mustExist: true,
      });
    } else {
      const userFields: Record<string, unknown> = {
        membershipStatus: 'inactive',
        membershipTier: 'free',
        lifetimeAccess: false,
        membershipExpiresAt: '',
        membershipExpiresAtTs: null,
        activePlanId: '',
        activePlanName: '',
        allowedModules: [],
        approvedByAdminId: input.actorUid,
      };
      const userMaskPaths = [
        'membershipStatus',
        'membershipTier',
        'lifetimeAccess',
        'membershipExpiresAt',
        'membershipExpiresAtTs',
        'activePlanId',
        'activePlanName',
        'allowedModules',
        'approvedByAdminId',
      ];
      if (shouldClearPendingSubId) {
        userFields.pendingSubscriptionId = '';
        userMaskPaths.push('pendingSubscriptionId');
      }

      writes.push({
        collection: 'users',
        docId: targetUserId,
        fields: userFields,
        updateMaskPaths: userMaskPaths,
        serverTimestampFields: ['updatedAt'],
        mustExist: true,
      });
    }
  }

  return {
    ok: true,
    alreadyRevoked: isAlreadyRevoked,
    writes,
    revokedAt: nowIso,
    previousStatus,
    remainingActiveAccess,
    effectiveMembershipStatus,
    effectivePlanId,
    effectivePlanName,
  };
}

export interface BuildMembershipArchiveInput {
  subId: string;
  subDoc: MembershipSubscription;
  actorEmailOrId: string;
  actorUid: string;
  now?: Date;
}

export interface MembershipArchivePlanResult {
  ok: boolean;
  errorStatus?: number;
  errorMessage?: string;
  alreadyArchived?: boolean;
  writes: CommitWriteInput[];
  archivedAt: string;
}

/**
 * Soft-deletes (archives) a completed membership request.
 * Strictly refuses pending requests and never touches the user profile or active membership.
 */
export function buildMembershipArchiveWrites(
  input: BuildMembershipArchiveInput
): MembershipArchivePlanResult {
  const nowIso = (input.now ?? new Date()).toISOString();
  const { subId, subDoc } = input;

  if (subDoc.status === 'pending_verification') {
    return {
      ok: false,
      errorStatus: 409,
      errorMessage: 'Pending membership requests cannot be archived. Approve or reject the request first.',
      writes: [],
      archivedAt: nowIso,
    };
  }

  const allowedStatuses = new Set(['verified', 'active', 'rejected', 'cancelled']);
  if (!allowedStatuses.has(subDoc.status)) {
    return {
      ok: false,
      errorStatus: 409,
      errorMessage: 'Only completed membership requests can be archived.',
      writes: [],
      archivedAt: nowIso,
    };
  }

  if (subDoc.archived === true) {
    return {
      ok: true,
      alreadyArchived: true,
      writes: [],
      archivedAt: subDoc.archivedAt || nowIso,
    };
  }

  return {
    ok: true,
    alreadyArchived: false,
    writes: [
      {
        collection: 'membershipSubscriptions',
        docId: subId,
        fields: {
          archived: true,
          archivedAt: nowIso,
          archivedBy: input.actorEmailOrId,
          archivedByUid: input.actorUid,
        },
        updateMaskPaths: ['archived', 'archivedAt', 'archivedBy', 'archivedByUid'],
        serverTimestampFields: ['updatedAt'],
        mustExist: true,
      },
    ],
    archivedAt: nowIso,
  };
}

export interface MembershipRestorePlanResult {
  ok: boolean;
  errorStatus?: number;
  errorMessage?: string;
  alreadyRestored?: boolean;
  writes: CommitWriteInput[];
  restoredAt: string;
}

/**
 * Restores a previously archived membership request back to the main list.
 * Never modifies the user profile or active membership.
 */
export function buildMembershipRestoreWrites(
  input: BuildMembershipArchiveInput
): MembershipRestorePlanResult {
  const nowIso = (input.now ?? new Date()).toISOString();
  const { subId, subDoc } = input;

  if (subDoc.archived !== true) {
    return {
      ok: true,
      alreadyRestored: true,
      writes: [],
      restoredAt: nowIso,
    };
  }

  return {
    ok: true,
    alreadyRestored: false,
    writes: [
      {
        collection: 'membershipSubscriptions',
        docId: subId,
        fields: {
          archived: false,
          restoredAt: nowIso,
          restoredBy: input.actorEmailOrId,
          restoredByUid: input.actorUid,
        },
        updateMaskPaths: ['archived', 'restoredAt', 'restoredBy', 'restoredByUid'],
        serverTimestampFields: ['updatedAt'],
        mustExist: true,
      },
    ],
    restoredAt: nowIso,
  };
}

