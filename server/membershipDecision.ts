import type { CommitWriteInput } from './firestoreRest.ts';
import {
  isProfileExpired,
  resolveEffectiveExpiryMs,
} from '../src/utils/membershipExpiry.ts';
import { ALL_SKILL_MODULES } from '../src/data/defaultSeed.ts';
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
  if (!approve && cleanRejectionReason) {
    subUpdateFields.rejectionReason = cleanRejectionReason;
    subMaskPaths.push('rejectionReason');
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

      writes.push({
        collection: 'users',
        docId: targetUserId,
        fields: stillHasActivePlan
          ? {
              approvedByAdminId: input.actorUid,
            }
          : {
              membershipStatus: 'rejected',
              membershipTier: targetUser.membershipTier === 'lifetime' ? 'lifetime' : 'free',
              lifetimeAccess: targetUser.membershipTier === 'lifetime',
              approvedByAdminId: input.actorUid,
            },
        updateMaskPaths: stillHasActivePlan
          ? ['approvedByAdminId']
          : ['membershipStatus', 'membershipTier', 'lifetimeAccess', 'approvedByAdminId'],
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

export interface BuildDirectMembershipExtensionInput {
  targetUserId: string;
  targetUser: UserProfile;
  plan: MembershipPlan;
  actorUid: string;
  now?: Date;
}

/**
 * Pure write-builder for direct Website student membership extensions
 * (used when a Telegram Sales Bot payment is CFO-approved and matched to
 * exactly one existing non-lifetime Website `users` document by email).
 */
export function buildDirectMembershipExtensionWrite(
  input: BuildDirectMembershipExtensionInput
): MembershipDecisionPlanResult {
  const nowDate = input.now ?? new Date();
  const nowIso = nowDate.toISOString();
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

  return {
    alreadyProcessed: false,
    writes: [
      {
        collection: 'users',
        docId: input.targetUserId,
        fields: userFields,
        updateMaskPaths: userMaskPaths,
        serverTimestampFields: ['updatedAt'],
        mustExist: true,
      },
    ],
    membershipStatus: 'approved',
    durationDays: entitlement.durationDays,
    isLifetime: entitlement.isLifetime,
    membershipTier: entitlement.membershipTier,
    membershipExpiresAt: entitlement.membershipExpiresAt,
    membershipExpiresAtTs: entitlement.membershipExpiresAtTs,
    allowedModules: entitlement.allowedModules,
  };
}
