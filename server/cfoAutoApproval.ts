import crypto from 'node:crypto';
import { DEFAULT_MEMBERSHIP_PLANS } from '../src/data/defaultSeed.ts';
import type {
  MembershipPlan,
  MembershipSubscription,
  SkillModule,
  UserProfile,
} from '../src/types.ts';
import type { CommitWriteInput } from './firestoreRest.ts';
import {
  buildDirectMembershipExtensionWrite,
  buildMembershipDecisionWrites,
  computePlanEntitlement,
  isLifetimeUserProfile,
} from './membershipDecision.ts';
import { resolveBusinessPaymentDate } from '../src/utils/yangonTime.ts';

export type CfoPaymentSource = 'web_app' | 'telegram';
export type CfoAutoApprovalStateSource = 'firestore_synced' | 'env' | 'default_off';

export interface CfoAutoDecisionPayload {
  source: CfoPaymentSource;
  subscriptionId?: string;
  telegramChatId?: string;
  studentEmail?: string;
  studentName?: string;
  planId?: string;
  planName: string;
  expectedAmount: number;
  paidAmount: number;
  currency: string;
  expectedCurrency?: string;
  paymentMethod?: string;
  expectedPaymentMethod?: string;
  paymentDate: string;
  transactionId: string;
  receiverName?: string;
  receiverPhone?: string;
  screenshotSha256?: string;
  cfoVerified: boolean;
  suspicious?: boolean;
  duplicateDetected?: boolean;
  timestamp: number;
  nonce: string;
  signature: string;
}

export interface CfoSignatureCheckResult {
  ok: boolean;
  error?: string;
  httpStatus?: number;
}

export interface CfoEligibilityResult {
  eligible: boolean;
  decision: 'approve' | 'manual_review' | 'already_processed';
  reasons: string[];
  normalizedTxId: string;
  normalizedPaymentMethod: string;
  matchedPlan: MembershipPlan | null;
}

export interface CfoAutoApprovalState {
  enabled: boolean;
  source: CfoAutoApprovalStateSource;
  updatedBy?: string;
  updatedAt?: string;
}

export interface CfoEntitlementSummary {
  planId: string;
  planName: string;
  durationDays: number;
  isLifetime: boolean;
  membershipTier: string;
  membershipExpiresAt: string;
  allowedModules: SkillModule[];
}

export interface CfoAutoDecisionResult {
  ok: boolean;
  httpStatus: number;
  source: CfoPaymentSource;
  autoApprovalEnabled: boolean;
  autoApprovalSource: CfoAutoApprovalStateSource;
  eligible: boolean;
  approved: boolean;
  alreadyProcessed?: boolean;
  mode: 'auto_approved' | 'manual_review' | 'already_processed';
  code?: string;
  reasons?: string[];
  auditActor?: string;
  entitlement?: CfoEntitlementSummary;
  writesApplied?: number;
  ledgerSubscriptionId?: string;
  userId?: string;
  message?: string;
}

export interface CfoAutoDecisionDeps {
  plans?: MembershipPlan[];
  now?: Date;
  autoApprovalEnabled?: boolean;
  isServerWriteAvailable?: boolean;
  loadWebAppSubscription?: (subscriptionId: string) => Promise<{
    subDoc: MembershipSubscription | null;
    targetUser: UserProfile | null;
  }>;
  findUsersByEmail?: (normalizedEmail: string) => Promise<Array<UserProfile & { id?: string }>>;
  commitWrites?: (writes: CommitWriteInput[]) => Promise<void>;
  onTelegramEligible?: (
    entitlement: ReturnType<typeof computePlanEntitlement>,
    payload: CfoAutoDecisionPayload
  ) => Promise<{ provisioned: boolean; code?: string; message?: string }>;
}

export const CFO_AUTO_APPROVAL_ACTOR_ID = 'cfo_ai_auto';
export const CFO_AUTO_APPROVAL_ACTOR_EMAIL = 'cfo-ai-auto@english-paradise.internal';

const CFO_DECISION_MAX_SKEW_MS = 5 * 60 * 1000; // 5 minutes
const CFO_NONCE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const CFO_TX_DEDUPE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours in-process replay guard
const CFO_FUTURE_DATE_TOLERANCE_MS = 2 * 24 * 60 * 60 * 1000; // 2 days timezone buffer
const MAX_CACHE_ENTRIES = 5_000;

const usedNonces = new Map<string, number>();
const processedTxIds = new Map<string, { subscriptionId: string; expiresAt: number }>();

let syncedAutoApprovalEnabled: boolean | null = null;
let syncedAutoApprovalMeta: { updatedBy?: string; updatedAt?: string } = {};

export function setSyncedCfoAutoApprovalEnabled(
  enabled: boolean | null,
  meta?: { updatedBy?: string; updatedAt?: string }
): void {
  syncedAutoApprovalEnabled = enabled;
  syncedAutoApprovalMeta =
    enabled === null
      ? {}
      : {
          updatedBy: meta?.updatedBy ? cleanDecisionField(meta.updatedBy, 128) : undefined,
          updatedAt: meta?.updatedAt ? cleanDecisionField(meta.updatedAt, 64) : undefined,
        };
}

export function getEffectiveCfoAutoApprovalState(): CfoAutoApprovalState {
  if (syncedAutoApprovalEnabled !== null) {
    return {
      enabled: syncedAutoApprovalEnabled,
      source: 'firestore_synced',
      updatedBy: syncedAutoApprovalMeta.updatedBy,
      updatedAt: syncedAutoApprovalMeta.updatedAt,
    };
  }
  const envRaw = (process.env.CFO_AUTO_APPROVAL_ENABLED || '').trim().toLowerCase();
  if (envRaw === 'true' || envRaw === 'false') {
    return {
      enabled: envRaw === 'true',
      source: 'env',
    };
  }
  return {
    enabled: false,
    source: 'default_off',
  };
}

export function isCfoAutoApprovalEnabled(): boolean {
  return getEffectiveCfoAutoApprovalState().enabled;
}

export function resetCfoAutoApprovalCachesForTest(): void {
  usedNonces.clear();
  processedTxIds.clear();
  syncedAutoApprovalEnabled = null;
  syncedAutoApprovalMeta = {};
}

function getExpectedReceivers(): { name: string; phoneDigits: string; phoneTail: string } {
  const name = (process.env.CFO_EXPECTED_RECEIVER_NAME || 'Thein Zaw Hein')
    .trim()
    .toLowerCase();
  const phoneDigits = (process.env.CFO_EXPECTED_RECEIVER_PHONE || '09688453575').replace(/\D/g, '');
  const phoneTail = phoneDigits.length >= 4 ? phoneDigits.slice(-4) : phoneDigits;
  return { name, phoneDigits, phoneTail };
}

function pruneMap<T>(map: Map<string, T>, getExp: (v: T) => number, now: number): void {
  if (map.size < MAX_CACHE_ENTRIES) return;
  for (const [k, v] of map.entries()) {
    if (getExp(v) <= now) map.delete(k);
  }
  while (map.size >= MAX_CACHE_ENTRIES) {
    const oldest = map.keys().next().value;
    if (!oldest) break;
    map.delete(oldest);
  }
}

export function cleanDecisionField(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') return '';
  return value.replace(/[\r\n\0]+/g, ' ').trim().slice(0, maxLen);
}

export function normalizeTransactionId(raw: unknown): string {
  return cleanDecisionField(raw, 120).toLowerCase().replace(/[^a-z0-9]+/g, '');
}

const VALID_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const VALID_DOC_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;

export function isValidStudentEmail(raw: unknown): boolean {
  const email = cleanDecisionField(raw, 200).toLowerCase();
  return email.length >= 3 && email.length <= 200 && VALID_EMAIL_RE.test(email);
}

export function normalizePaymentMethod(raw: unknown): string {
  const cleaned = cleanDecisionField(raw, 64).toLowerCase().replace(/[^a-z0-9]+/g, '');
  if (!cleaned) return '';
  if (cleaned === 'kpay' || cleaned === 'kbzpay' || cleaned === 'kbz') return 'kbzpay';
  if (cleaned === 'wave' || cleaned === 'wavepay' || cleaned === 'wavemoney') return 'wavepay';
  if (cleaned === 'aya' || cleaned === 'ayapay') return 'ayapay';
  if (cleaned === 'cb' || cleaned === 'cbpay') return 'cbpay';
  if (cleaned === 'uab' || cleaned === 'uabpay') return 'uabpay';
  if (cleaned === 'bank' || cleaned === 'banktransfer') return 'bank';
  return cleaned;
}

/**
 * Canonical UTF-8 pipe-delimited string signed with HMAC-SHA256 using CFO_SHARED_SECRET.
 * Both Web App and Telegram CFO auto-decision calls use the exact same contract.
 */
export function buildCfoDecisionCanonicalString(fields: {
  source: CfoPaymentSource;
  subscriptionId?: string;
  telegramChatId?: string;
  studentEmail?: string;
  planName: string;
  paidAmount: number;
  currency: string;
  paymentDate: string;
  transactionId: string;
  cfoVerified: boolean;
  timestamp: number;
  nonce: string;
}): string {
  return [
    fields.source,
    fields.subscriptionId || '',
    fields.telegramChatId || '',
    (fields.studentEmail || '').toLowerCase(),
    fields.planName,
    String(fields.paidAmount),
    fields.currency.toUpperCase(),
    fields.paymentDate,
    fields.transactionId,
    fields.cfoVerified ? 'true' : 'false',
    String(fields.timestamp),
    fields.nonce,
  ].join('|');
}

export function signCfoDecisionCanonical(canonical: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(canonical, 'utf8').digest('hex');
}

export function constantTimeHexEquals(a: string, b: string): boolean {
  if (!/^[a-f0-9]{64}$/.test(a) || !/^[a-f0-9]{64}$/.test(b)) return false;
  return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
}

export function verifyCfoDecisionSignature(
  payload: CfoAutoDecisionPayload,
  secret: string,
  nowMs = Date.now(),
  options?: { skipReplayRecord?: boolean }
): CfoSignatureCheckResult {
  if (!secret || !secret.trim()) {
    return {
      ok: false,
      httpStatus: 503,
      error: 'CFO_SHARED_SECRET is not configured on the server.',
    };
  }

  if (payload.source !== 'web_app' && payload.source !== 'telegram') {
    return { ok: false, httpStatus: 400, error: 'Invalid payment source.' };
  }

  if (!Number.isFinite(payload.timestamp) || Math.abs(nowMs - payload.timestamp) > CFO_DECISION_MAX_SKEW_MS) {
    return { ok: false, httpStatus: 401, error: 'Expired or invalid request timestamp.' };
  }

  const nonce = cleanDecisionField(payload.nonce, 128).toLowerCase();
  if (!/^[a-f0-9]{16,128}$/.test(nonce)) {
    return { ok: false, httpStatus: 400, error: 'Invalid or missing nonce.' };
  }

  const providedSig = cleanDecisionField(payload.signature, 64).toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(providedSig)) {
    return { ok: false, httpStatus: 401, error: 'Invalid signature format.' };
  }

  const canonical = buildCfoDecisionCanonicalString({
    source: payload.source,
    subscriptionId: cleanDecisionField(payload.subscriptionId, 128),
    telegramChatId: cleanDecisionField(payload.telegramChatId, 64),
    studentEmail: cleanDecisionField(payload.studentEmail, 200),
    planName: cleanDecisionField(payload.planName, 100),
    paidAmount: payload.paidAmount,
    currency: cleanDecisionField(payload.currency, 16),
    paymentDate: cleanDecisionField(payload.paymentDate, 40),
    transactionId: cleanDecisionField(payload.transactionId, 120),
    cfoVerified: payload.cfoVerified === true,
    timestamp: payload.timestamp,
    nonce,
  });

  const expectedSig = signCfoDecisionCanonical(canonical, secret);
  if (!constantTimeHexEquals(providedSig, expectedSig)) {
    return { ok: false, httpStatus: 401, error: 'Invalid HMAC signature.' };
  }

  const existingExp = usedNonces.get(nonce);
  if (existingExp && existingExp > nowMs) {
    return { ok: false, httpStatus: 409, error: 'Replay detected: nonce already used.' };
  }

  if (!options?.skipReplayRecord) {
    pruneMap(usedNonces, (exp) => exp, nowMs);
    usedNonces.set(nonce, nowMs + CFO_NONCE_TTL_MS);
  }

  return { ok: true };
}

function receiverMatchesExpected(receiverName?: string, receiverPhone?: string): boolean {
  const expected = getExpectedReceivers();
  const cleanName = cleanDecisionField(receiverName, 120).toLowerCase().replace(/\s+/g, ' ');
  const cleanDigits = cleanDecisionField(receiverPhone, 64).replace(/\D/g, '');

  const nameMatch = Boolean(expected.name && cleanName && cleanName.includes(expected.name));
  const fullPhoneMatch = Boolean(expected.phoneDigits && cleanDigits && cleanDigits.includes(expected.phoneDigits));
  const tailPhoneMatch = Boolean(
    expected.phoneTail &&
      cleanDigits.length >= 4 &&
      cleanDigits.endsWith(expected.phoneTail)
  );
  return nameMatch || fullPhoneMatch || tailPhoneMatch;
}

export function findMatchingPlanForCfo(
  planId: string | undefined,
  planName: string | undefined,
  catalog: MembershipPlan[] = DEFAULT_MEMBERSHIP_PLANS
): MembershipPlan | null {
  const cleanId = cleanDecisionField(planId, 128).toLowerCase();
  const cleanName = cleanDecisionField(planName, 100).toLowerCase();

  if (cleanId) {
    const byId = catalog.find((p) => p.id.toLowerCase() === cleanId && p.isPublished !== false);
    if (byId) return byId;
  }
  if (cleanName) {
    const byName = catalog.find(
      (p) => p.name.trim().toLowerCase() === cleanName && p.isPublished !== false
    );
    if (byName) return byName;
  }
  return null;
}

export function isTransactionAlreadyProcessed(
  normalizedTxId: string,
  subscriptionId: string,
  nowMs = Date.now()
): boolean {
  if (!normalizedTxId) return false;
  const entry = processedTxIds.get(normalizedTxId);
  if (!entry || entry.expiresAt <= nowMs) return false;
  // Same subscription retry is handled as idempotent already_processed;
  // a different subscription reusing the same tx ID is a duplicate.
  return entry.subscriptionId !== subscriptionId;
}

export function markTransactionProcessed(
  normalizedTxId: string,
  subscriptionId: string,
  nowMs = Date.now()
): void {
  if (!normalizedTxId) return;
  pruneMap(processedTxIds, (v) => v.expiresAt, nowMs);
  processedTxIds.set(normalizedTxId, {
    subscriptionId,
    expiresAt: nowMs + CFO_TX_DEDUPE_TTL_MS,
  });
}

/**
 * Strictly evaluates whether a CFO payment inspection result is eligible for
 * automatic approval. Never approves from a confidence score alone — requires
 * every critical payment, receiver, customer, plan, amount, and duplicate check.
 */
export function evaluateCfoAutoApprovalEligibility(
  payload: CfoAutoDecisionPayload,
  options?: {
    plans?: MembershipPlan[];
    expectedSubscription?: {
      subscriptionId: string;
      studentEmail: string;
      planId: string;
      planName: string;
      expectedAmount: number;
      currency: string;
      paymentMethod?: string;
      screenshotSha256?: string;
      status: string;
      paymentVerified: boolean;
      transactionId?: string;
    };
    nowMs?: number;
  }
): CfoEligibilityResult {
  const nowMs = options?.nowMs ?? Date.now();
  const reasons: string[] = [];
  const normalizedTxId = normalizeTransactionId(payload.transactionId);
  const normalizedPaymentMethod = normalizePaymentMethod(payload.paymentMethod);
  const expectedMethodRaw =
    payload.expectedPaymentMethod || options?.expectedSubscription?.paymentMethod || '';
  const normalizedExpectedMethod = normalizePaymentMethod(expectedMethodRaw);
  const cleanPlanName = cleanDecisionField(payload.planName, 100);
  const cleanCurrency = cleanDecisionField(payload.currency, 16).toUpperCase();
  const cleanExpectedCurrency = cleanDecisionField(payload.expectedCurrency || 'MMK', 16).toUpperCase();
  const cleanPaymentDate = cleanDecisionField(payload.paymentDate, 40);
  const cleanSubId = cleanDecisionField(payload.subscriptionId, 128);
  const cleanEmail = cleanDecisionField(payload.studentEmail, 200).toLowerCase();
  const cleanTgChatId = cleanDecisionField(payload.telegramChatId, 64);
  const cleanSha = cleanDecisionField(payload.screenshotSha256, 64).toLowerCase();

  // Idempotency check if backend already verified this exact subscription
  if (
    options?.expectedSubscription &&
    options.expectedSubscription.subscriptionId === cleanSubId &&
    options.expectedSubscription.status === 'verified' &&
    options.expectedSubscription.paymentVerified === true
  ) {
    return {
      eligible: false,
      decision: 'already_processed',
      reasons: ['Subscription is already verified and approved.'],
      normalizedTxId,
      normalizedPaymentMethod,
      matchedPlan: findMatchingPlanForCfo(
        options.expectedSubscription.planId,
        options.expectedSubscription.planName,
        options.plans
      ),
    };
  }

  if (payload.cfoVerified !== true) {
    reasons.push('CFO AI did not confirm the payment slip as valid.');
  }
  if (payload.suspicious === true) {
    reasons.push('Payment slip was flagged as suspicious or edited.');
  }
  if (payload.duplicateDetected === true) {
    reasons.push('CFO detected a duplicate payment or screenshot.');
  }
  if (!normalizedTxId || normalizedTxId.length < 4) {
    reasons.push('Missing or invalid Transaction ID.');
  }
  const parsedPaymentDateMs = cleanPaymentDate ? Date.parse(cleanPaymentDate) : Number.NaN;
  if (!cleanPaymentDate || Number.isNaN(parsedPaymentDateMs)) {
    reasons.push('Missing or unparseable payment date.');
  } else if (parsedPaymentDateMs > nowMs + CFO_FUTURE_DATE_TOLERANCE_MS) {
    reasons.push('Payment date is unexpectedly far in the future.');
  }
  if (!normalizedPaymentMethod) {
    reasons.push('Missing or invalid payment method.');
  } else if (normalizedExpectedMethod && normalizedPaymentMethod !== normalizedExpectedMethod) {
    reasons.push('Payment method does not match the expected payment method.');
  }
  if (!receiverMatchesExpected(payload.receiverName, payload.receiverPhone)) {
    reasons.push('Receiver name/phone does not match the expected account.');
  }

  if (
    !Number.isFinite(payload.paidAmount) ||
    !Number.isFinite(payload.expectedAmount) ||
    payload.expectedAmount <= 0 ||
    Math.round(payload.paidAmount) !== Math.round(payload.expectedAmount)
  ) {
    reasons.push('Paid amount does not exactly match the expected plan amount.');
  }

  if (!cleanCurrency || cleanCurrency !== cleanExpectedCurrency) {
    reasons.push('Payment currency does not match the expected currency.');
  }

  const matchedPlan = findMatchingPlanForCfo(payload.planId, cleanPlanName, options?.plans);
  if (!matchedPlan) {
    reasons.push('Selected plan could not be matched to an active membership plan.');
  } else if (
    Number.isFinite(matchedPlan.priceAmount) &&
    Math.round(payload.paidAmount) !== Math.round(Number(matchedPlan.priceAmount))
  ) {
    reasons.push('Paid amount does not match the authoritative plan price.');
  }

  if (payload.source === 'web_app') {
    if (!cleanSubId || !/^[a-zA-Z0-9_-]{1,128}$/.test(cleanSubId)) {
      reasons.push('Missing or invalid Web App subscriptionId.');
    }
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      reasons.push('Missing or invalid student email.');
    }
    if (options?.expectedSubscription) {
      const sub = options.expectedSubscription;
      if (sub.subscriptionId !== cleanSubId) {
        reasons.push('Subscription ID does not match the subscription record.');
      }
      if (sub.status !== 'pending_verification') {
        reasons.push(`Subscription status is "${sub.status}", expected "pending_verification".`);
      }
      if (sub.studentEmail.trim().toLowerCase() !== cleanEmail) {
        reasons.push('Student email does not match the subscription record.');
      }
      if (sub.planName.trim().toLowerCase() !== cleanPlanName.toLowerCase()) {
        reasons.push('Plan name does not match the subscription record.');
      }
      if (Math.round(payload.paidAmount) !== Math.round(sub.expectedAmount)) {
        reasons.push('Paid amount does not match the subscription record.');
      }
      if (sub.currency.trim().toUpperCase() !== cleanCurrency) {
        reasons.push('Currency does not match the subscription record.');
      }
      if (sub.screenshotSha256 && cleanSha && sub.screenshotSha256.toLowerCase() !== cleanSha) {
        reasons.push('Screenshot SHA-256 does not match the submitted screenshot.');
      }
      const existingTx = normalizeTransactionId(sub.transactionId);
      if (existingTx && normalizedTxId && existingTx !== normalizedTxId) {
        reasons.push('Transaction ID does not match the submitted transaction ID.');
      }
    }
    if (isTransactionAlreadyProcessed(normalizedTxId, cleanSubId, nowMs)) {
      reasons.push('Duplicate Transaction ID already processed for another subscription.');
    }
  } else if (payload.source === 'telegram') {
    if (!cleanTgChatId || !/^-?\d{4,32}$/.test(cleanTgChatId)) {
      reasons.push('Missing or invalid Telegram chat ID.');
    }
    if (!isValidStudentEmail(cleanEmail)) {
      reasons.push('Missing or invalid student email for Telegram payment.');
    }
    if (isTransactionAlreadyProcessed(normalizedTxId, `tg:${cleanTgChatId}`, nowMs)) {
      reasons.push('Duplicate Transaction ID already processed for another Telegram order.');
    }
  }

  return {
    eligible: reasons.length === 0,
    decision: reasons.length === 0 ? 'approve' : 'manual_review',
    reasons,
    normalizedTxId,
    normalizedPaymentMethod,
    matchedPlan,
  };
}

/**
 * Centralized CFO automatic approval decision pipeline shared by both
 * Web App and Telegram payment verification results. Reuses
 * buildMembershipDecisionWrites and computePlanEntitlement directly.
 */
export async function processCfoAutoDecision(
  payload: CfoAutoDecisionPayload,
  deps: CfoAutoDecisionDeps = {}
): Promise<CfoAutoDecisionResult> {
  const nowDate = deps.now ?? new Date();
  const nowMs = nowDate.getTime();
  const plans = deps.plans ?? DEFAULT_MEMBERSHIP_PLANS;
  const effectiveState = getEffectiveCfoAutoApprovalState();
  const autoEnabled =
    typeof deps.autoApprovalEnabled === 'boolean'
      ? deps.autoApprovalEnabled
      : effectiveState.enabled;
  const autoSource: CfoAutoApprovalStateSource =
    typeof deps.autoApprovalEnabled === 'boolean'
      ? 'firestore_synced'
      : effectiveState.source;

  if (!autoEnabled) {
    return {
      ok: true,
      httpStatus: 200,
      source: payload.source,
      autoApprovalEnabled: false,
      autoApprovalSource: autoSource,
      eligible: false,
      approved: false,
      mode: 'manual_review',
      reasons: ['Auto Approval is disabled; payment stays Pending for manual Admin review.'],
    };
  }

  let loadedSubDoc: MembershipSubscription | null = null;
  let loadedTargetUser: UserProfile | null = null;
  let expectedSubscription: Parameters<typeof evaluateCfoAutoApprovalEligibility>[1] extends infer O
    ? O extends { expectedSubscription?: infer E }
      ? E
      : undefined
    : undefined;

  if (payload.source === 'web_app' && deps.loadWebAppSubscription) {
    const cleanSubId = cleanDecisionField(payload.subscriptionId, 128);
    if (!cleanSubId || !/^[a-zA-Z0-9_-]{1,128}$/.test(cleanSubId)) {
      return {
        ok: true,
        httpStatus: 200,
        source: 'web_app',
        autoApprovalEnabled: true,
        autoApprovalSource: autoSource,
        eligible: false,
        approved: false,
        mode: 'manual_review',
        reasons: ['Missing or invalid Web App subscriptionId.'],
      };
    }

    const loaded = await deps.loadWebAppSubscription(cleanSubId);
    loadedSubDoc = loaded.subDoc;
    loadedTargetUser = loaded.targetUser;

    if (!loadedSubDoc) {
      return {
        ok: true,
        httpStatus: 200,
        source: 'web_app',
        autoApprovalEnabled: true,
        autoApprovalSource: autoSource,
        eligible: false,
        approved: false,
        mode: 'manual_review',
        reasons: ['Subscription record not found for the provided subscriptionId.'],
      };
    }

    expectedSubscription = {
      subscriptionId: loadedSubDoc.id,
      studentEmail: loadedSubDoc.userEmail || '',
      planId: loadedSubDoc.planId || '',
      planName: loadedSubDoc.planName || '',
      expectedAmount: Number(loadedSubDoc.amount),
      currency: loadedSubDoc.currency || 'MMK',
      paymentMethod: loadedSubDoc.paymentMethod || undefined,
      screenshotSha256: loadedSubDoc.screenshotSha256 || undefined,
      status: loadedSubDoc.status || '',
      paymentVerified: loadedSubDoc.paymentVerified === true,
      transactionId: loadedSubDoc.transactionId || loadedSubDoc.paymentReference || undefined,
    };
  }

  const eligibility = evaluateCfoAutoApprovalEligibility(payload, {
    plans,
    expectedSubscription,
    nowMs,
  });

  if (eligibility.decision === 'already_processed') {
    return {
      ok: true,
      httpStatus: 200,
      source: payload.source,
      autoApprovalEnabled: true,
      autoApprovalSource: autoSource,
      eligible: false,
      approved: false,
      alreadyProcessed: true,
      mode: 'already_processed',
      reasons: eligibility.reasons,
    };
  }

  if (!eligibility.eligible || !eligibility.matchedPlan) {
    return {
      ok: true,
      httpStatus: 200,
      source: payload.source,
      autoApprovalEnabled: true,
      autoApprovalSource: autoSource,
      eligible: false,
      approved: false,
      mode: 'manual_review',
      reasons: eligibility.reasons,
    };
  }

  const entitlement = computePlanEntitlement(eligibility.matchedPlan, nowDate);
  const entitlementSummary: CfoEntitlementSummary = {
    planId: entitlement.planId,
    planName: entitlement.planName,
    durationDays: entitlement.durationDays,
    isLifetime: entitlement.isLifetime,
    membershipTier: entitlement.membershipTier,
    membershipExpiresAt: entitlement.membershipExpiresAt,
    allowedModules: entitlement.allowedModules,
  };

  if (payload.source === 'telegram') {
    if (deps.onTelegramEligible) {
      const tgResult = await deps.onTelegramEligible(entitlement, payload);
      if (tgResult.provisioned) {
        const cleanTgChatId = cleanDecisionField(payload.telegramChatId, 64);
        markTransactionProcessed(eligibility.normalizedTxId, `tg:${cleanTgChatId}`, nowMs);
        return {
          ok: true,
          httpStatus: 200,
          source: 'telegram',
          autoApprovalEnabled: true,
          autoApprovalSource: autoSource,
          eligible: true,
          approved: true,
          mode: 'auto_approved',
          auditActor: CFO_AUTO_APPROVAL_ACTOR_ID,
          entitlement: entitlementSummary,
          message: tgResult.message || 'Telegram membership auto-approved.',
        };
      }
      return {
        ok: true,
        httpStatus: 200,
        source: 'telegram',
        autoApprovalEnabled: true,
        autoApprovalSource: autoSource,
        eligible: true,
        approved: false,
        mode: 'manual_review',
        code: tgResult.code || 'TELEGRAM_MANUAL_REVIEW_REQUIRED',
        auditActor: CFO_AUTO_APPROVAL_ACTOR_ID,
        entitlement: entitlementSummary,
        message:
          tgResult.message ||
          'All CFO payment checks passed; route to existing Admin confirmation until automated Telegram provisioning is configured.',
      };
    }

    if (deps.isServerWriteAvailable === false || !deps.findUsersByEmail || !deps.commitWrites) {
      return {
        ok: false,
        httpStatus: 503,
        source: 'telegram',
        autoApprovalEnabled: true,
        autoApprovalSource: autoSource,
        eligible: true,
        approved: false,
        mode: 'manual_review',
        code: 'SERVER_FIRESTORE_AUTH_REQUIRED',
        auditActor: CFO_AUTO_APPROVAL_ACTOR_ID,
        entitlement: entitlementSummary,
        message:
          'All CFO payment checks passed, but unattended Firestore access is unavailable to extend the Website student account. Routed safely to manual Admin review.',
      };
    }

    const cleanEmail = cleanDecisionField(payload.studentEmail, 200).toLowerCase();
    if (!isValidStudentEmail(cleanEmail)) {
      return {
        ok: true,
        httpStatus: 200,
        source: 'telegram',
        autoApprovalEnabled: true,
        autoApprovalSource: autoSource,
        eligible: false,
        approved: false,
        mode: 'manual_review',
        code: 'INVALID_STUDENT_EMAIL',
        auditActor: CFO_AUTO_APPROVAL_ACTOR_ID,
        reasons: ['Missing or invalid student email for Telegram payment.'],
      };
    }

    const rawMatches = await deps.findUsersByEmail(cleanEmail);
    const deduped = new Map<string, UserProfile & { id?: string }>();
    for (const candidate of rawMatches) {
      const key = cleanDecisionField(candidate?.id || candidate?.uid || '', 128);
      if (key) deduped.set(key, candidate);
    }
    const matches = Array.from(deduped.entries());

    if (matches.length === 0) {
      return {
        ok: true,
        httpStatus: 200,
        source: 'telegram',
        autoApprovalEnabled: true,
        autoApprovalSource: autoSource,
        eligible: true,
        approved: false,
        mode: 'manual_review',
        code: 'STUDENT_ACCOUNT_NOT_FOUND',
        auditActor: CFO_AUTO_APPROVAL_ACTOR_ID,
        entitlement: entitlementSummary,
        reasons: ['No Website student account matched the verified student email. Routed to manual Admin review.'],
      };
    }

    if (matches.length > 1) {
      return {
        ok: true,
        httpStatus: 200,
        source: 'telegram',
        autoApprovalEnabled: true,
        autoApprovalSource: autoSource,
        eligible: true,
        approved: false,
        mode: 'manual_review',
        code: 'MULTIPLE_MATCHING_ACCOUNTS',
        auditActor: CFO_AUTO_APPROVAL_ACTOR_ID,
        entitlement: entitlementSummary,
        reasons: ['Multiple Website student accounts matched the verified student email. Routed to manual Admin review.'],
      };
    }

    const [targetUserId, targetUser] = matches[0];
    const targetDocUid = cleanDecisionField(targetUser.uid || targetUserId, 128);
    const targetEmail = cleanDecisionField(targetUser.email, 200).toLowerCase();
    if (
      !VALID_DOC_ID_RE.test(targetUserId) ||
      targetDocUid !== targetUserId ||
      targetEmail !== cleanEmail
    ) {
      return {
        ok: true,
        httpStatus: 200,
        source: 'telegram',
        autoApprovalEnabled: true,
        autoApprovalSource: autoSource,
        eligible: true,
        approved: false,
        mode: 'manual_review',
        code: 'INVALID_STUDENT_ACCOUNT',
        auditActor: CFO_AUTO_APPROVAL_ACTOR_ID,
        entitlement: entitlementSummary,
        reasons: ['Matched Website student account failed identity validation. Routed to manual Admin review.'],
      };
    }

    if (isLifetimeUserProfile(targetUser)) {
      return {
        ok: true,
        httpStatus: 200,
        source: 'telegram',
        autoApprovalEnabled: true,
        autoApprovalSource: autoSource,
        eligible: true,
        approved: false,
        mode: 'manual_review',
        code: 'LIFETIME_ACCOUNT_MANUAL_REVIEW',
        auditActor: CFO_AUTO_APPROVAL_ACTOR_ID,
        entitlement: entitlementSummary,
        reasons: ['Existing account already has lifetime membership; routed to manual Admin review to preserve lifetime access.'],
      };
    }

    const cleanTgChatId = cleanDecisionField(payload.telegramChatId, 64);
    const txHash = crypto
      .createHash('sha256')
      .update(`${eligibility.normalizedTxId}|${cleanTgChatId}|${targetUserId}`)
      .digest('hex')
      .slice(0, 20);
    const deterministicSubId = `sub_tg_${txHash}`;
    const extensionEventId = `evt_tg_${txHash}`;

    const extensionPlan = buildDirectMembershipExtensionWrite({
      targetUserId,
      targetUser,
      plan: eligibility.matchedPlan,
      actorUid: CFO_AUTO_APPROVAL_ACTOR_ID,
      actorEmail: CFO_AUTO_APPROVAL_ACTOR_EMAIL,
      ledgerMeta: {
        subscriptionId: deterministicSubId,
        extensionEventId,
        source: 'telegram',
        telegramChatId: cleanTgChatId,
        transactionId: cleanDecisionField(payload.transactionId, 120),
        paymentMethod: cleanDecisionField(payload.paymentMethod, 64) || undefined,
        amount:
          Number.isFinite(payload.paidAmount) && payload.paidAmount >= 0
            ? payload.paidAmount
            : eligibility.matchedPlan.priceAmount,
        currency: cleanDecisionField(payload.currency, 16) || 'MMK',
        paymentDate: resolveBusinessPaymentDate(payload.paymentDate, nowDate),
        studentEmail: cleanDecisionField(payload.studentEmail, 200) || targetUser.email,
        studentName: cleanDecisionField(payload.studentName, 120) || targetUser.displayName,
        actorEmail: CFO_AUTO_APPROVAL_ACTOR_EMAIL,
      },
      now: nowDate,
    });

    await deps.commitWrites(extensionPlan.writes);
    markTransactionProcessed(eligibility.normalizedTxId, `tg:${cleanTgChatId}`, nowMs);

    return {
      ok: true,
      httpStatus: 200,
      source: 'telegram',
      autoApprovalEnabled: true,
      autoApprovalSource: autoSource,
      eligible: true,
      approved: true,
      mode: 'auto_approved',
      auditActor: CFO_AUTO_APPROVAL_ACTOR_ID,
      writesApplied: extensionPlan.writes.length,
      ledgerSubscriptionId: extensionPlan.ledgerSubscriptionId,
      userId: targetUserId,
      entitlement: {
        planId: eligibility.matchedPlan.id,
        planName: eligibility.matchedPlan.name,
        durationDays: extensionPlan.durationDays,
        isLifetime: extensionPlan.isLifetime,
        membershipTier: extensionPlan.membershipTier,
        membershipExpiresAt: extensionPlan.membershipExpiresAt,
        allowedModules: extensionPlan.allowedModules,
      },
      message: 'Telegram payment verified, ledger record created, and Website student membership extended.',
    };
  }

  // Web App source: commit via injected server-authorized writer if available;
  // otherwise escalate safely with 503 (never fake an approval).
  if (deps.isServerWriteAvailable === false || !deps.commitWrites || !loadedSubDoc) {
    return {
      ok: false,
      httpStatus: 503,
      source: 'web_app',
      autoApprovalEnabled: true,
      autoApprovalSource: autoSource,
      eligible: true,
      approved: false,
      mode: 'manual_review',
      code: 'SERVER_FIRESTORE_AUTH_REQUIRED',
      auditActor: CFO_AUTO_APPROVAL_ACTOR_ID,
      entitlement: entitlementSummary,
      message:
        'All CFO payment checks passed, but unattended Firestore approval requires server-side Firestore access (not available on Starter Tier without IAM/billing). Routed safely to manual Admin review.',
    };
  }

  if (
    !loadedTargetUser ||
    !loadedSubDoc.userId ||
    loadedSubDoc.userId === 'guest' ||
    !VALID_DOC_ID_RE.test(loadedSubDoc.userId)
  ) {
    return {
      ok: true,
      httpStatus: 200,
      source: 'web_app',
      autoApprovalEnabled: true,
      autoApprovalSource: autoSource,
      eligible: true,
      approved: false,
      mode: 'manual_review',
      code: 'STUDENT_ACCOUNT_NOT_FOUND',
      auditActor: CFO_AUTO_APPROVAL_ACTOR_ID,
      entitlement: entitlementSummary,
      reasons: ['No valid Website student account found for this subscription. Routed to manual Admin review.'],
    };
  }

  const subEmail = cleanDecisionField(loadedSubDoc.userEmail, 200).toLowerCase();
  const targetEmail = cleanDecisionField(loadedTargetUser.email, 200).toLowerCase();
  if (subEmail && targetEmail && subEmail !== targetEmail) {
    return {
      ok: true,
      httpStatus: 200,
      source: 'web_app',
      autoApprovalEnabled: true,
      autoApprovalSource: autoSource,
      eligible: true,
      approved: false,
      mode: 'manual_review',
      code: 'INVALID_STUDENT_ACCOUNT',
      auditActor: CFO_AUTO_APPROVAL_ACTOR_ID,
      entitlement: entitlementSummary,
      reasons: ['Subscription email does not match the Website student account email. Routed to manual Admin review.'],
    };
  }

  if (isLifetimeUserProfile(loadedTargetUser)) {
    return {
      ok: true,
      httpStatus: 200,
      source: 'web_app',
      autoApprovalEnabled: true,
      autoApprovalSource: autoSource,
      eligible: true,
      approved: false,
      mode: 'manual_review',
      code: 'LIFETIME_ACCOUNT_MANUAL_REVIEW',
      auditActor: CFO_AUTO_APPROVAL_ACTOR_ID,
      entitlement: entitlementSummary,
      reasons: ['Existing account already has lifetime membership; routed to manual Admin review to preserve lifetime access.'],
    };
  }

  const decisionPlan = buildMembershipDecisionWrites({
    subId: loadedSubDoc.id,
    subDoc: loadedSubDoc,
    targetUser: loadedTargetUser,
    planFallback: eligibility.matchedPlan,
    approve: true,
    actorEmailOrId: CFO_AUTO_APPROVAL_ACTOR_EMAIL,
    actorUid: CFO_AUTO_APPROVAL_ACTOR_ID,
    now: nowDate,
  });

  if (decisionPlan.alreadyProcessed) {
    return {
      ok: true,
      httpStatus: 200,
      source: 'web_app',
      autoApprovalEnabled: true,
      autoApprovalSource: autoSource,
      eligible: false,
      approved: false,
      alreadyProcessed: true,
      mode: 'already_processed',
      auditActor: CFO_AUTO_APPROVAL_ACTOR_ID,
      reasons: ['Subscription is already verified and approved.'],
    };
  }

  await deps.commitWrites(decisionPlan.writes);
  markTransactionProcessed(eligibility.normalizedTxId, loadedSubDoc.id, nowMs);

  return {
    ok: true,
    httpStatus: 200,
    source: 'web_app',
    autoApprovalEnabled: true,
    autoApprovalSource: autoSource,
    eligible: true,
    approved: true,
    mode: 'auto_approved',
    auditActor: CFO_AUTO_APPROVAL_ACTOR_ID,
    writesApplied: decisionPlan.writes.length,
    userId: loadedSubDoc.userId,
    entitlement: {
      planId: eligibility.matchedPlan.id,
      planName: eligibility.matchedPlan.name,
      durationDays: decisionPlan.durationDays,
      isLifetime: decisionPlan.isLifetime,
      membershipTier: decisionPlan.membershipTier,
      membershipExpiresAt: decisionPlan.membershipExpiresAt,
      allowedModules: decisionPlan.allowedModules,
    },
    message: 'Payment automatically verified and membership approved.',
  };
}
