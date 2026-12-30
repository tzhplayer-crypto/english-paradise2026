import { ADMIN_EMAIL, type VerifiedFirebaseCaller } from './auth.ts';
import {
  toFirestoreFields,
  type CommitWriteInput,
} from './firestoreRest.ts';

type RawFirestoreField = Record<string, unknown>;

function fieldKind(value: unknown): string {
  if (!value || typeof value !== 'object') return 'missing';
  const keys = Object.keys(value as Record<string, unknown>);
  return keys[0] || 'unknown';
}

function getStr(value: unknown): string | null {
  if (!value || typeof value !== 'object') return null;
  const v = (value as { stringValue?: unknown }).stringValue;
  return typeof v === 'string' ? v : null;
}

function getNum(value: unknown): number | null {
  if (!value || typeof value !== 'object') return null;
  const obj = value as { integerValue?: unknown; doubleValue?: unknown };
  if (typeof obj.integerValue === 'string') return Number(obj.integerValue);
  if (typeof obj.doubleValue === 'number') return obj.doubleValue;
  return null;
}

function getBool(value: unknown): boolean | null {
  if (!value || typeof value !== 'object') return null;
  const v = (value as { booleanValue?: unknown }).booleanValue;
  return typeof v === 'boolean' ? v : null;
}

function isTimestamp(value: unknown): boolean {
  return fieldKind(value) === 'timestampValue';
}

function isNull(value: unknown): boolean {
  return fieldKind(value) === 'nullValue';
}

function getArrayValues(value: unknown): unknown[] | null {
  if (!value || typeof value !== 'object') return null;
  const arr = (value as { arrayValue?: { values?: unknown[] } }).arrayValue;
  if (!arr || typeof arr !== 'object') return null;
  return Array.isArray(arr.values) ? arr.values : [];
}

function getMapFields(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object') return null;
  const map = (value as { mapValue?: { fields?: Record<string, unknown> } }).mapValue;
  if (!map || typeof map !== 'object') return null;
  return map.fields && typeof map.fields === 'object' ? map.fields : {};
}

const VALID_ID_RE = /^[a-zA-Z0-9_\-]{1,128}$/;

function mergeRawFields(
  existing: Record<string, RawFirestoreField>,
  write: CommitWriteInput | undefined
): Record<string, RawFirestoreField> {
  const merged: Record<string, RawFirestoreField> = { ...existing };
  if (!write) return merged;
  const incomingFields = toFirestoreFields(write.fields) as Record<string, RawFirestoreField>;
  if (write.updateMaskPaths && write.updateMaskPaths.length > 0) {
    for (const path of write.updateMaskPaths) {
      if (path in incomingFields) {
        merged[path] = incomingFields[path];
      }
    }
  } else {
    Object.assign(merged, incomingFields);
  }
  for (const tsField of write.serverTimestampFields || []) {
    merged[tsField] = { timestampValue: new Date().toISOString() };
  }
  return merged;
}

/**
 * Mirrors `firestore.rules` checks for `membershipSubscriptions` and `users`
 * updates using raw Firestore REST field envelopes (zero-PII: only reports
 * field names, rule names, Firestore value kinds, and lengths).
 */
export function diagnoseDecisionRuleFailures(input: {
  caller: VerifiedFirebaseCaller;
  subId: string;
  targetUserId: string;
  rawSubFields: Record<string, RawFirestoreField> | null;
  rawUserFields: Record<string, RawFirestoreField> | null;
  writes: CommitWriteInput[];
}): string[] {
  const issues: string[] = [];
  const { caller, subId, targetUserId, rawSubFields, rawUserFields, writes } = input;

  if (caller.email.trim().toLowerCase() !== ADMIN_EMAIL) {
    issues.push('auth.emailMismatch');
  }
  if (!caller.emailVerified) {
    issues.push('auth.emailNotVerified');
  }

  const subWrite = writes.find(
    (w) => w.collection === 'membershipSubscriptions' && w.docId === subId
  );
  const userWrite = writes.find(
    (w) => w.collection === 'users' && w.docId === targetUserId
  );

  // 1. Validate membershipSubscriptions incoming doc
  if (!rawSubFields) {
    issues.push('sub.rawDocUnavailable');
  } else {
    if (!VALID_ID_RE.test(subId)) issues.push('sub.invalidPathId');
    const sub = mergeRawFields(rawSubFields, subWrite);
    const subRequired = [
      'id', 'userId', 'userEmail', 'planId', 'planName',
      'billingType', 'amount', 'currency', 'paymentVerified',
      'status', 'createdAt', 'updatedAt',
    ];
    const subAllowed = new Set([
      ...subRequired,
      'userName', 'fullName', 'billingCycle', 'durationDays', 'durationLabel',
      'allowedModules', 'paymentReference', 'transactionId', 'paymentDate',
      'screenshotUrl', 'screenshotFilename', 'screenshotMimeType',
      'screenshotSizeBytes', 'screenshotAttached', 'screenshotSha256',
      'screenshotStorageMode', 'screenshotStorageFileId',
      'screenshotStorageFilePath', 'imagekitStorageStatus',
      'imagekitStorageError', 'telegramNotificationStatus',
      'telegramNotificationSentAt', 'telegramMessageId',
      'telegramNotificationError', 'telegramChatType',
      'emailNotificationStatus', 'emailNotificationSentAt',
      'emailNotificationId', 'emailNotificationError',
      'emailNotificationRecipient', 'paymentMethod',
      'paymentOcrStatus', 'paymentOcrProvider', 'paymentOcrModel',
      'paymentOcrResult', 'paymentOcrError', 'paymentOcrProcessedAt',
      'paymentOcrMatchedEventId', 'verifiedBy', 'verifiedByUid',
      'verifiedAt', 'rejectionReason', 'idempotencyKey',
      'archived', 'archivedAt', 'archivedBy', 'archivedByUid',
      'restoredAt', 'restoredBy', 'restoredByUid',
      'revocationStatus', 'revokedAt', 'revokedBy', 'revokedByUid',
      'revocationReason', 'previousStatus',
      'normalizedTransactionId', 'source', 'telegramChatId',
      'extensionEventId', 'approvalDateYangon',
      'effectiveStartDate', 'effectiveEndDate',
    ]);
    for (const req of subRequired) {
      if (!(req in sub)) issues.push(`sub.missing:${req}`);
    }
    for (const key of Object.keys(sub)) {
      if (!subAllowed.has(key)) issues.push(`sub.extraKey:${key}`);
    }

    const checkStr = (key: string, min: number, max: number) => {
      if (!(key in sub)) return;
      const v = getStr(sub[key]);
      if (v === null) issues.push(`sub.badType:${key}:${fieldKind(sub[key])}`);
      else if (v.length < min || v.length > max) issues.push(`sub.badLen:${key}:${v.length}`);
    };
    const checkEnum = (key: string, allowed: string[]) => {
      if (!(key in sub)) return;
      const v = getStr(sub[key]);
      if (v === null) issues.push(`sub.badType:${key}:${fieldKind(sub[key])}`);
      else if (!allowed.includes(v)) issues.push(`sub.badEnum:${key}`);
    };
    const checkNum = (key: string, min: number, max: number) => {
      if (!(key in sub)) return;
      const v = getNum(sub[key]);
      if (v === null || !Number.isFinite(v)) issues.push(`sub.badType:${key}:${fieldKind(sub[key])}`);
      else if (v < min || v > max) issues.push(`sub.badRange:${key}:${v}`);
    };
    const checkBool = (key: string) => {
      if (!(key in sub)) return;
      if (getBool(sub[key]) === null) issues.push(`sub.badType:${key}:${fieldKind(sub[key])}`);
    };

    const sId = getStr(sub.id);
    if (sId === null || !VALID_ID_RE.test(sId)) issues.push(`sub.invalid:id:${fieldKind(sub.id)}`);
    const sUid = getStr(sub.userId);
    if (sUid === null || !VALID_ID_RE.test(sUid)) issues.push(`sub.invalid:userId:${fieldKind(sub.userId)}`);
    const sPlanId = getStr(sub.planId);
    if (sPlanId === null || !VALID_ID_RE.test(sPlanId)) issues.push(`sub.invalid:planId:${fieldKind(sub.planId)}`);

    checkStr('userEmail', 3, 200);
    checkStr('userName', 0, 120);
    checkStr('fullName', 0, 120);
    checkStr('planName', 1, 100);
    checkEnum('billingType', ['one_time', 'recurring']);
    checkEnum('billingCycle', ['one_time', 'monthly', 'annual']);
    checkNum('durationDays', 0, 36500);
    checkStr('durationLabel', 0, 100);
    if ('allowedModules' in sub) {
      const arr = getArrayValues(sub.allowedModules);
      if (!arr) issues.push(`sub.badType:allowedModules:${fieldKind(sub.allowedModules)}`);
      else if (arr.length > 10) issues.push(`sub.badLen:allowedModules:${arr.length}`);
      else if (arr.length > 0 && getStr(arr[0]) === null) issues.push('sub.badElem:allowedModules');
    }
    checkNum('amount', 0, 100000000);
    checkStr('currency', 1, 16);
    checkBool('paymentVerified');
    checkStr('paymentReference', 0, 200);
    checkStr('transactionId', 0, 200);
    checkStr('paymentDate', 0, 40);
    checkStr('screenshotUrl', 0, 500);
    checkStr('screenshotFilename', 0, 200);
    checkStr('screenshotMimeType', 0, 80);
    checkNum('screenshotSizeBytes', 0, 10485760);
    checkBool('screenshotAttached');
    checkStr('screenshotSha256', 0, 64);
    checkEnum('screenshotStorageMode', ['telegram-group', 'email-attachment', 'cloudflare-r2', 'imagekit', 'server-private', 'none']);
    checkStr('screenshotStorageFileId', 0, 200);
    checkStr('screenshotStorageFilePath', 0, 500);
    checkEnum('imagekitStorageStatus', ['pending', 'stored', 'failed']);
    checkStr('imagekitStorageError', 0, 400);
    checkEnum('telegramNotificationStatus', ['pending', 'sent', 'failed']);
    checkStr('telegramNotificationSentAt', 0, 64);
    checkStr('telegramMessageId', 0, 64);
    checkStr('telegramNotificationError', 0, 400);
    checkStr('telegramChatType', 0, 40);
    checkEnum('emailNotificationStatus', ['pending', 'sent', 'failed']);
    checkStr('emailNotificationSentAt', 0, 64);
    checkStr('emailNotificationId', 0, 160);
    checkStr('emailNotificationError', 0, 400);
    checkStr('emailNotificationRecipient', 0, 200);
    checkStr('paymentMethod', 0, 120);
    checkEnum('paymentOcrStatus', ['pending', 'processing', 'completed', 'failed', 'manual_review']);
    checkEnum('paymentOcrProvider', ['gemini']);
    checkStr('paymentOcrModel', 0, 100);
    if ('paymentOcrResult' in sub) {
      const m = getMapFields(sub.paymentOcrResult);
      if (!m) issues.push(`sub.badType:paymentOcrResult:${fieldKind(sub.paymentOcrResult)}`);
      else if (Object.keys(m).length > 20) issues.push(`sub.badLen:paymentOcrResult:${Object.keys(m).length}`);
    }
    checkStr('paymentOcrError', 0, 500);
    checkStr('paymentOcrProcessedAt', 0, 64);
    checkStr('paymentOcrMatchedEventId', 0, 200);
    checkStr('verifiedBy', 0, 200);
    checkStr('verifiedByUid', 0, 128);
    checkStr('verifiedAt', 0, 64);
    checkStr('rejectionReason', 0, 400);
    checkStr('idempotencyKey', 0, 80);
    checkBool('archived');
    checkStr('archivedAt', 0, 64);
    checkStr('archivedBy', 0, 200);
    checkStr('archivedByUid', 0, 128);
    checkStr('restoredAt', 0, 64);
    checkStr('restoredBy', 0, 200);
    checkStr('restoredByUid', 0, 128);
    checkEnum('revocationStatus', ['revoked']);
    checkStr('revokedAt', 0, 64);
    checkStr('revokedBy', 0, 200);
    checkStr('revokedByUid', 0, 128);
    checkStr('revocationReason', 0, 400);
    checkEnum('previousStatus', ['pending_verification', 'verified', 'rejected', 'active', 'cancelled']);
    checkStr('normalizedTransactionId', 0, 140);
    checkEnum('source', ['web_app', 'telegram', 'admin_manual']);
    checkStr('telegramChatId', 0, 64);
    checkStr('extensionEventId', 0, 140);
    checkStr('approvalDateYangon', 0, 40);
    checkStr('effectiveStartDate', 0, 64);
    checkStr('effectiveEndDate', 0, 64);
    checkEnum('status', ['pending_verification', 'verified', 'rejected', 'active', 'cancelled']);
    if (!isTimestamp(sub.createdAt)) issues.push(`sub.badType:createdAt:${fieldKind(sub.createdAt)}`);
    if (!isTimestamp(sub.updatedAt)) issues.push(`sub.badType:updatedAt:${fieldKind(sub.updatedAt)}`);
  }

  // 2. Validate users incoming doc (only when a user write is included)
  if (userWrite) {
    if (!rawUserFields) {
      issues.push('user.rawDocUnavailable');
    } else {
      if (!VALID_ID_RE.test(targetUserId)) issues.push('user.invalidPathId');
      const user = mergeRawFields(rawUserFields, userWrite);
      const userRequired = [
        'uid', 'displayName', 'email', 'role', 'membershipTier', 'createdAt', 'updatedAt',
      ];
      const userAllowed = new Set([
        ...userRequired,
        'photoURL', 'membershipStatus', 'lifetimeAccess', 'lifetimeActivatedAt',
        'membershipExpiresAt', 'membershipExpiresAtTs', 'activePlanId',
        'activePlanName', 'allowedModules', 'pendingSubscriptionId',
        'approvedByAdminId', 'currentLevel', 'bio', 'learningGoal',
        'preferredModule', 'levelTestScore', 'enrolledCourseIds',
        'themePreference',
      ]);
      for (const req of userRequired) {
        if (!(req in user)) issues.push(`user.missing:${req}`);
      }
      for (const key of Object.keys(user)) {
        if (!userAllowed.has(key)) issues.push(`user.rawExtraKey:${key}`);
      }

      const checkStr = (key: string, min: number, max: number) => {
        if (!(key in user)) return;
        const v = getStr(user[key]);
        if (v === null) issues.push(`user.badType:${key}:${fieldKind(user[key])}`);
        else if (v.length < min || v.length > max) issues.push(`user.badLen:${key}:${v.length}`);
      };
      const checkEnum = (key: string, allowed: string[]) => {
        if (!(key in user)) return;
        const v = getStr(user[key]);
        if (v === null) issues.push(`user.badType:${key}:${fieldKind(user[key])}`);
        else if (!allowed.includes(v)) issues.push(`user.badEnum:${key}`);
      };
      const checkBool = (key: string) => {
        if (!(key in user)) return;
        if (getBool(user[key]) === null) issues.push(`user.badType:${key}:${fieldKind(user[key])}`);
      };

      const uUid = getStr(user.uid);
      if (uUid === null || !VALID_ID_RE.test(uUid)) issues.push(`user.invalid:uid:${fieldKind(user.uid)}`);
      checkStr('displayName', 1, 120);
      checkStr('email', 3, 200);
      checkStr('photoURL', 0, 500);
      checkEnum('role', ['student', 'teacher', 'admin']);
      const roleVal = getStr(user.role);
      if (roleVal !== 'student' && roleVal !== 'teacher' && targetUserId !== caller.uid) {
        issues.push('user.roleNotStudentOrTeacher');
      }
      checkEnum('membershipTier', ['free', 'lifetime', 'plus', 'pro']);
      checkEnum('membershipStatus', ['inactive', 'pending', 'approved', 'rejected']);
      checkBool('lifetimeAccess');
      checkStr('lifetimeActivatedAt', 0, 64);
      checkStr('membershipExpiresAt', 0, 64);
      if (
        'membershipExpiresAtTs' in user &&
        !isNull(user.membershipExpiresAtTs) &&
        !isTimestamp(user.membershipExpiresAtTs)
      ) {
        issues.push(`user.badType:membershipExpiresAtTs:${fieldKind(user.membershipExpiresAtTs)}`);
      }
      checkStr('activePlanId', 0, 128);
      checkStr('activePlanName', 0, 100);
      if ('allowedModules' in user) {
        const arr = getArrayValues(user.allowedModules);
        if (!arr) issues.push(`user.badType:allowedModules:${fieldKind(user.allowedModules)}`);
        else if (arr.length > 10) issues.push(`user.badLen:allowedModules:${arr.length}`);
        else if (arr.length > 0 && getStr(arr[0]) === null) issues.push('user.badElem:allowedModules');
      }
      checkStr('pendingSubscriptionId', 0, 128);
      checkStr('approvedByAdminId', 0, 128);
      checkStr('currentLevel', 0, 80);
      checkStr('bio', 0, 300);
      checkStr('learningGoal', 0, 160);
      checkEnum('preferredModule', ['listening', 'reading', 'speaking', 'writing', 'grammar']);
      if ('levelTestScore' in user) {
        const score = getNum(user.levelTestScore);
        if (score === null || !Number.isFinite(score)) {
          issues.push(`user.badType:levelTestScore:${fieldKind(user.levelTestScore)}`);
        } else if (score < 0 || score > 100) {
          issues.push(`user.badRange:levelTestScore:${score}`);
        }
      }
      if ('enrolledCourseIds' in user) {
        const arr = getArrayValues(user.enrolledCourseIds);
        if (!arr) issues.push(`user.badType:enrolledCourseIds:${fieldKind(user.enrolledCourseIds)}`);
        else if (arr.length > 50) issues.push(`user.badLen:enrolledCourseIds:${arr.length}`);
        else if (arr.length > 0 && getStr(arr[0]) === null) issues.push('user.badElem:enrolledCourseIds');
      }
      checkEnum('themePreference', ['light', 'dark', 'system']);
      if (!isTimestamp(user.createdAt)) issues.push(`user.badType:createdAt:${fieldKind(user.createdAt)}`);
      if (!isTimestamp(user.updatedAt)) issues.push(`user.badType:updatedAt:${fieldKind(user.updatedAt)}`);
    }
  }

  return issues;
}
