import {
  ADMIN_EMAIL,
  getFirebaseConfig,
  HttpError,
  type VerifiedFirebaseCaller,
} from './auth.ts';
import type { MembershipStatus, SkillModule, UserProfile } from '../src/types.ts';
import {
  isProfileExpired,
  resolveEffectiveExpiryMs,
} from '../src/utils/membershipExpiry.ts';

export const ALL_MODULES: SkillModule[] = [
  'listening',
  'reading',
  'speaking',
  'writing',
  'grammar',
];

type FirestoreValue =
  | { stringValue: string }
  | { integerValue: string }
  | { doubleValue: number }
  | { booleanValue: boolean }
  | { nullValue: null }
  | { timestampValue: string }
  | { arrayValue: { values?: FirestoreValue[] } }
  | { mapValue: { fields?: Record<string, FirestoreValue> } };

interface FirestoreDocument {
  name: string;
  fields?: Record<string, FirestoreValue>;
  updateTime?: string;
}

const FIRESTORE_FETCH_TIMEOUT_MS = 15_000;

export interface FirestoreRestErrorDetails {
  googleStatus?: string;
  googleReason?: string;
  googleMessage?: string;
}

export class FirestoreError extends HttpError {
  readonly httpStatus: number;
  readonly googleStatus?: string;
  readonly googleReason?: string;
  readonly googleMessage?: string;

  constructor(
    status: number,
    message: string,
    details: FirestoreRestErrorDetails = {},
    httpStatus = status
  ) {
    super(status, message);
    this.name = 'FirestoreError';
    this.httpStatus = httpStatus;
    this.googleStatus = details.googleStatus;
    this.googleReason = details.googleReason;
    this.googleMessage = details.googleMessage;
  }
}

function sanitizeDiagnosticMessage(raw: string): string {
  return raw
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [redacted]')
    .replace(/AIza[0-9A-Za-z\-_]{20,}/g, '[redacted]')
    .replace(/[\r\n\s]+/g, ' ')
    .trim()
    .slice(0, 260);
}

export function parseFirestoreRestError(errText: string): FirestoreRestErrorDetails {
  const trimmed = (errText || '').trim();
  if (!trimmed) return {};
  try {
    const parsed = JSON.parse(trimmed) as {
      error?: {
        status?: unknown;
        message?: unknown;
        details?: Array<{ reason?: unknown }>;
      };
    };
    const errObj = parsed?.error;
    if (errObj && typeof errObj === 'object') {
      const googleStatus =
        typeof errObj.status === 'string' && errObj.status.trim()
          ? errObj.status.trim().slice(0, 80)
          : undefined;
      const googleMessage =
        typeof errObj.message === 'string' && errObj.message.trim()
          ? sanitizeDiagnosticMessage(errObj.message)
          : undefined;
      const reasonEntry = Array.isArray(errObj.details)
        ? errObj.details.find(
            (d) => d && typeof d === 'object' && typeof d.reason === 'string' && d.reason.trim()
          )
        : undefined;
      const googleReason =
        reasonEntry && typeof reasonEntry.reason === 'string'
          ? reasonEntry.reason.trim().slice(0, 80)
          : undefined;
      return {
        ...(googleStatus ? { googleStatus } : {}),
        ...(googleReason ? { googleReason } : {}),
        ...(googleMessage ? { googleMessage } : {}),
      };
    }
  } catch {
    // Non-JSON response body; fall through to sanitized snippet.
  }
  return {
    googleMessage: sanitizeDiagnosticMessage(trimmed),
  };
}

function getFirestoreBaseUrl(): { base: string; docRoot: string } {
  const cfg = getFirebaseConfig();
  const dbId = cfg.firestoreDatabaseId || '(default)';
  const docRoot = `projects/${cfg.projectId}/databases/${dbId}/documents`;

  return {
    base: `https://firestore.googleapis.com/v1/${docRoot}`,
    docRoot,
  };
}

export function fromFirestoreValue(val: FirestoreValue | undefined): unknown {
  if (!val) return undefined;

  if ('stringValue' in val) return val.stringValue;
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return val.doubleValue;
  if ('booleanValue' in val) return val.booleanValue;
  if ('nullValue' in val) return null;

  if ('timestampValue' in val) return val.timestampValue;

  if ('arrayValue' in val) {
    return (val.arrayValue.values || []).map((v) => fromFirestoreValue(v));
  }

  if ('mapValue' in val) {
    const out: Record<string, unknown> = {};
    const fields = val.mapValue.fields || {};

    for (const [k, v] of Object.entries(fields)) {
      out[k] = fromFirestoreValue(v);
    }

    return out;
  }

  return undefined;
}

export function toFirestoreValue(value: unknown): FirestoreValue {
  if (value === null || value === undefined) {
    return { nullValue: null };
  }

  if (typeof value === 'string') {
    return { stringValue: value };
  }

  if (typeof value === 'boolean') {
    return { booleanValue: value };
  }

  if (typeof value === 'number') {
    if (Number.isInteger(value)) {
      return { integerValue: String(value) };
    }

    return { doubleValue: value };
  }

  if (Array.isArray(value)) {
    return {
      arrayValue: {
        values: value.map((item) => toFirestoreValue(item)),
      },
    };
  }

  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) {
      return { nullValue: null };
    }

    return { timestampValue: value.toISOString() };
  }

  if (typeof value === 'object') {
    const fields: Record<string, FirestoreValue> = {};

    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) {
        fields[k] = toFirestoreValue(v);
      }
    }

    return { mapValue: { fields } };
  }

  return { stringValue: String(value) };
}

export function fromFirestoreDoc<T>(doc: FirestoreDocument): T {
  const out: Record<string, unknown> = {};

  for (const [k, v] of Object.entries(doc.fields || {})) {
    out[k] = fromFirestoreValue(v);
  }

  if (!out.id && doc.name) {
    out.id = doc.name.split('/').pop();
  }

  return out as T;
}

export function toFirestoreFields(
  data: Record<string, unknown>
): Record<string, FirestoreValue> {
  const fields: Record<string, FirestoreValue> = {};

  for (const [k, v] of Object.entries(data)) {
    if (v !== undefined) {
      fields[k] = toFirestoreValue(v);
    }
  }

  return fields;
}

export async function fsGetDoc<T>(
  collectionName: string,
  docId: string,
  idToken: string
): Promise<T | null> {
  const { base } = getFirestoreBaseUrl();

  const res = await fetch(
    `${base}/${collectionName}/${encodeURIComponent(docId)}`,
    {
      headers: { Authorization: `Bearer ${idToken}` },
      signal: AbortSignal.timeout(FIRESTORE_FETCH_TIMEOUT_MS),
    }
  );

  if (res.status === 404) return null;

  if (res.status === 401 || res.status === 403) {
    throw new HttpError(403, 'Access denied by Firestore security rules.');
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new HttpError(
      res.status,
      `Firestore read failed: ${errText.slice(0, 200)}`
    );
  }

  const doc = (await res.json()) as FirestoreDocument;
  return fromFirestoreDoc<T>(doc);
}

export async function fsGetRawDoc(
  collectionName: string,
  docId: string,
  idToken: string
): Promise<Record<string, FirestoreValue> | null> {
  const { base } = getFirestoreBaseUrl();

  const res = await fetch(
    `${base}/${collectionName}/${encodeURIComponent(docId)}`,
    {
      headers: { Authorization: `Bearer ${idToken}` },
      signal: AbortSignal.timeout(FIRESTORE_FETCH_TIMEOUT_MS),
    }
  );

  if (res.status === 404) return null;
  if (!res.ok) return null;

  const doc = (await res.json()) as FirestoreDocument;
  return doc.fields || {};
}

export async function fsGetRawDocWithMeta(
  collectionName: string,
  docId: string,
  idToken: string
): Promise<{ fields: Record<string, FirestoreValue>; updateTime?: string } | null> {
  const { base } = getFirestoreBaseUrl();

  const res = await fetch(
    `${base}/${collectionName}/${encodeURIComponent(docId)}`,
    {
      headers: { Authorization: `Bearer ${idToken}` },
      signal: AbortSignal.timeout(FIRESTORE_FETCH_TIMEOUT_MS),
    }
  );

  if (res.status === 404) return null;
  if (res.status === 401 || res.status === 403) {
    throw new HttpError(403, 'Access denied by Firestore security rules.');
  }
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new HttpError(
      res.status,
      `Firestore read failed: ${errText.slice(0, 200)}`
    );
  }

  const doc = (await res.json()) as FirestoreDocument;
  return {
    fields: doc.fields || {},
    ...(typeof doc.updateTime === 'string' && doc.updateTime ? { updateTime: doc.updateTime } : {}),
  };
}

export async function fsListDocs<T>(
  collectionName: string,
  idToken: string,
  pageSize = 200
): Promise<T[]> {
  const { base } = getFirestoreBaseUrl();

  const res = await fetch(
    `${base}/${collectionName}?pageSize=${pageSize}`,
    {
      headers: { Authorization: `Bearer ${idToken}` },
      signal: AbortSignal.timeout(FIRESTORE_FETCH_TIMEOUT_MS),
    }
  );

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    const details = parseFirestoreRestError(errText);
    if (res.status === 401 || res.status === 403) {
      throw new FirestoreError(
        403,
        details.googleMessage || 'Access denied by Firestore security rules.',
        details,
        res.status
      );
    }
    throw new FirestoreError(
      res.status,
      `Firestore list failed: ${details.googleMessage || `HTTP ${res.status}`}`,
      details,
      res.status
    );
  }

  const payload = (await res.json()) as {
    documents?: FirestoreDocument[];
  };

  return (payload.documents || []).map((doc) => fromFirestoreDoc<T>(doc));
}

export interface RawFirestoreListItem {
  id: string;
  fields: Record<string, FirestoreValue>;
}

export async function fsListAllRawDocs(
  collectionName: string,
  idToken: string,
  pageSize = 200,
  maxPages = 50
): Promise<RawFirestoreListItem[]> {
  const { base } = getFirestoreBaseUrl();
  const items: RawFirestoreListItem[] = [];
  let pageToken = '';

  for (let page = 0; page < maxPages; page++) {
    const qs = new URLSearchParams({ pageSize: String(pageSize) });

    if (pageToken) {
      qs.set('pageToken', pageToken);
    }

    const res = await fetch(`${base}/${collectionName}?${qs.toString()}`, {
      headers: { Authorization: `Bearer ${idToken}` },
      signal: AbortSignal.timeout(FIRESTORE_FETCH_TIMEOUT_MS),
    });

    if (res.status === 401 || res.status === 403) {
      throw new HttpError(403, 'Access denied by Firestore security rules.');
    }

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new HttpError(
        res.status,
        `Firestore list failed: ${errText.slice(0, 200)}`
      );
    }

    const payload = (await res.json()) as {
      documents?: FirestoreDocument[];
      nextPageToken?: string;
    };

    for (const doc of payload.documents || []) {
      const id = doc.name ? doc.name.split('/').pop() || '' : '';

      if (id) {
        items.push({
          id,
          fields: doc.fields || {},
        });
      }
    }

    if (!payload.nextPageToken) break;

    pageToken = payload.nextPageToken;
  }

  return items;
}

export async function fsQueryDocsByField<T>(
  collectionName: string,
  fieldPath: string,
  value: string,
  idToken: string,
  limitCount = 50
): Promise<T[]> {
  const { base } = getFirestoreBaseUrl();

  const res = await fetch(`${base}:runQuery`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${idToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId: collectionName }],
        where: {
          fieldFilter: {
            field: { fieldPath },
            op: 'EQUAL',
            value: { stringValue: value },
          },
        },
        limit: limitCount,
      },
    }),
    signal: AbortSignal.timeout(FIRESTORE_FETCH_TIMEOUT_MS),
  });

  if (res.status === 401 || res.status === 403) {
    throw new HttpError(403, 'Access denied by Firestore security rules.');
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new HttpError(
      res.status,
      `Firestore query failed: ${errText.slice(0, 200)}`
    );
  }

  const rows = (await res.json()) as Array<{
    document?: FirestoreDocument;
  }>;

  return rows
    .filter(
      (row): row is { document: FirestoreDocument } =>
        Boolean(row.document)
    )
    .map((row) => fromFirestoreDoc<T>(row.document));
}

export interface CommitWriteInput {
  collection: string;
  docId: string;
  fields: Record<string, unknown>;
  updateMaskPaths?: string[];
  serverTimestampFields?: string[];
  mustExist?: boolean;
  currentUpdateTime?: string;
}

export async function fsCommit(
  writes: CommitWriteInput[],
  idToken: string
): Promise<void> {
  const { base, docRoot } = getFirestoreBaseUrl();

  const body = {
    writes: writes.map((w) => {
      const writeObj: Record<string, unknown> = {
        update: {
          name: `${docRoot}/${w.collection}/${w.docId}`,
          fields: toFirestoreFields(w.fields),
        },
      };

      if (w.updateMaskPaths && w.updateMaskPaths.length > 0) {
        writeObj.updateMask = {
          fieldPaths: w.updateMaskPaths,
        };
      }

      if (w.serverTimestampFields && w.serverTimestampFields.length > 0) {
        writeObj.updateTransforms = w.serverTimestampFields.map(
          (fieldPath) => ({
            fieldPath,
            setToServerValue: 'REQUEST_TIME',
          })
        );
      }

      if (typeof w.currentUpdateTime === 'string' && w.currentUpdateTime) {
        writeObj.currentDocument = {
          updateTime: w.currentUpdateTime,
        };
      } else if (typeof w.mustExist === 'boolean') {
        writeObj.currentDocument = {
          exists: w.mustExist,
        };
      }

      return writeObj;
    }),
  };

  const res = await fetch(`${base}:commit`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${idToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(FIRESTORE_FETCH_TIMEOUT_MS),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    const details = parseFirestoreRestError(errText);

    const targets = writes.map(
      (w) =>
        `${w.collection}/${w.docId}:${
          w.mustExist === false ? 'create' : 'update'
        }`
    );

    const compactDetail =
      details.googleMessage || sanitizeDiagnosticMessage(errText);

    console.error(
      `[firestoreRest] commit failed status=${res.status} targets=${targets.join(',')} detail=${compactDetail}`
    );

    if (res.status === 401 || res.status === 403) {
      throw new FirestoreError(
        403,
        `Permission denied while committing record (${targets
          .map(
            (t) =>
              t.split('/')[0] + ':' + t.split(':')[1]
          )
          .join(', ')}): ${compactDetail}`,
        details,
        res.status
      );
    }

    if (
      res.status === 409 ||
      res.status === 412 ||
      (res.status === 400 && compactDetail.includes('FAILED_PRECONDITION'))
    ) {
      throw new FirestoreError(
        409,
        'The record was modified concurrently. Please refresh and try again.',
        details,
        res.status
      );
    }

    throw new FirestoreError(
      res.status,
      `Firestore commit failed: ${compactDetail}`,
      details,
      res.status
    );
  }
}

export async function fsDeleteDoc(
  collectionName: string,
  docId: string,
  idToken: string
): Promise<void> {
  const { base } = getFirestoreBaseUrl();
  const res = await fetch(
    `${base}/${collectionName}/${encodeURIComponent(docId)}`,
    {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${idToken}` },
      signal: AbortSignal.timeout(FIRESTORE_FETCH_TIMEOUT_MS),
    }
  );

  if (res.status === 404) {
    return;
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    const details = parseFirestoreRestError(errText);
    const message = details.googleMessage || `HTTP ${res.status}`;
    throw new FirestoreError(
      res.status === 401 || res.status === 403 ? 403 : res.status,
      `Firestore delete failed: ${message}`,
      details,
      res.status
    );
  }
}

export interface ServerCallerMembership {
  uid: string;
  email: string;
  isAdmin: boolean;
  isTeacher: boolean;
  membershipStatus: MembershipStatus;
  isExpired: boolean;
  hasLessonAccess: boolean;
  allowedModules: SkillModule[];
  activePlanId: string;
  activePlanName: string;
  membershipExpiresAt: string;
  canAccessModule: (module: SkillModule) => boolean;
  profile: UserProfile | null;
}

export function deriveMembershipStatus(
  profile: UserProfile | null
): MembershipStatus {
  if (!profile) return 'inactive';

  if (
    profile.membershipStatus === 'inactive' ||
    profile.membershipStatus === 'pending' ||
    profile.membershipStatus === 'approved' ||
    profile.membershipStatus === 'rejected'
  ) {
    return profile.membershipStatus;
  }

  if (
    profile.lifetimeAccess === true ||
    profile.membershipTier === 'lifetime'
  ) {
    return 'approved';
  }

  return 'inactive';
}

export async function resolveCallerMembership(
  caller: VerifiedFirebaseCaller
): Promise<ServerCallerMembership> {
  const isAuthorizedGoogleAdmin =
    caller.emailVerified &&
    caller.email.trim().toLowerCase() === ADMIN_EMAIL &&
    (caller.signInProvider === 'google.com' ||
      (caller.signInProvider === 'custom' &&
        caller.deviceAuthProvider === 'google.com' &&
        Boolean(caller.deviceSessionId)));

  const hasAdminGrant = isAuthorizedGoogleAdmin;

  let hasTeacherGrant = hasAdminGrant;

  if (!hasTeacherGrant && caller.emailVerified) {
    try {
      const teacherDoc = await fsGetDoc<{ uid: string }>(
        'teachers',
        caller.uid,
        caller.idToken
      );

      hasTeacherGrant = Boolean(teacherDoc);
    } catch {
      hasTeacherGrant = false;
    }
  }

  let profile: UserProfile | null = null;

  try {
    profile = await fsGetDoc<UserProfile>(
      'users',
      caller.uid,
      caller.idToken
    );
  } catch (err) {
    if (err instanceof HttpError && err.status === 404) {
      profile = null;
    } else if (hasAdminGrant) {
      profile = null;
    } else {
      throw err;
    }
  }

  const rawStatus = deriveMembershipStatus(profile);
  const effectiveExpiryMs = resolveEffectiveExpiryMs(profile);

  const membershipExpiresAt =
    typeof profile?.membershipExpiresAt === 'string' &&
    profile.membershipExpiresAt
      ? profile.membershipExpiresAt
      : effectiveExpiryMs !== null
        ? new Date(effectiveExpiryMs).toISOString()
        : '';

  const isExpired =
    !hasAdminGrant &&
    !hasTeacherGrant &&
    rawStatus === 'approved' &&
    isProfileExpired(profile);

  const membershipStatus: MembershipStatus = isExpired
    ? 'inactive'
    : rawStatus;

  const hasLessonAccess =
    hasAdminGrant ||
    hasTeacherGrant ||
    (membershipStatus === 'approved' && !isExpired);

  let allowedModules: SkillModule[] = [];

  if (hasAdminGrant || hasTeacherGrant) {
    allowedModules = [...ALL_MODULES];
  } else if (hasLessonAccess) {
    const rawMods = Array.isArray(profile?.allowedModules)
      ? profile.allowedModules.filter((m): m is SkillModule =>
          ALL_MODULES.includes(m)
        )
      : [];

    allowedModules =
      rawMods.length > 0
        ? Array.from(new Set(rawMods))
        : [...ALL_MODULES];
  }

  const canAccessModule = (module: SkillModule) => {
    if (hasAdminGrant || hasTeacherGrant) return true;
    if (!hasLessonAccess) return false;

    return allowedModules.includes(module);
  };

  return {
    uid: caller.uid,
    email: caller.email,
    isAdmin: hasAdminGrant,
    isTeacher: hasTeacherGrant,
    membershipStatus,
    isExpired,
    hasLessonAccess,
    allowedModules,
    activePlanId:
      typeof profile?.activePlanId === 'string'
        ? profile.activePlanId
        : '',
    activePlanName:
      typeof profile?.activePlanName === 'string'
        ? profile.activePlanName
        : '',
    membershipExpiresAt,
    canAccessModule,
    profile,
  };
}