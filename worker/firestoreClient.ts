import {
  getWorkerAdminEmail,
  getWorkerFirebaseConfig,
  HttpError,
  type VerifiedFirebaseCaller,
  type WorkerEnv,
} from './types.ts';
import type { CommitWriteInput } from '../server/firestoreRest.ts';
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

export type FirestoreValue =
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
const UPPER_TOKEN_RE = /^[A-Z][A-Z0-9_]{1,63}$/;

export interface FirestoreErrorMeta {
  googleStatus?: string;
  googleReason?: string;
}

export class FirestoreError extends HttpError {
  googleStatus?: string;
  googleReason?: string;

  constructor(status: number, message: string, meta?: FirestoreErrorMeta) {
    super(status, message, meta?.googleReason || meta?.googleStatus);
    if (meta?.googleStatus) this.googleStatus = meta.googleStatus;
    if (meta?.googleReason) this.googleReason = meta.googleReason;
  }
}

export function parseFirestoreErrorMeta(errText: string): FirestoreErrorMeta {
  if (!errText) return {};
  try {
    const parsed = JSON.parse(errText) as {
      error?: {
        status?: unknown;
        details?: Array<{ reason?: unknown }>;
      };
    };

    const meta: FirestoreErrorMeta = {};
    const rawStatus = parsed?.error?.status;

    if (typeof rawStatus === 'string' && UPPER_TOKEN_RE.test(rawStatus.trim())) {
      meta.googleStatus = rawStatus.trim();
    }

    const details = Array.isArray(parsed?.error?.details)
      ? parsed.error.details
      : [];

    for (const item of details) {
      const reason = item?.reason;
      if (typeof reason === 'string' && UPPER_TOKEN_RE.test(reason.trim())) {
        meta.googleReason = reason.trim();
        break;
      }
    }

    return meta;
  } catch {
    return {};
  }
}

function getFirestoreBaseUrl(env: WorkerEnv): { base: string; docRoot: string } {
  const cfg = getWorkerFirebaseConfig(env);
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
  env: WorkerEnv,
  collectionName: string,
  docId: string,
  bearerToken: string
): Promise<T | null> {
  const { base } = getFirestoreBaseUrl(env);

  const res = await fetch(
    `${base}/${collectionName}/${encodeURIComponent(docId)}`,
    {
      headers: { Authorization: `Bearer ${bearerToken}` },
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
  env: WorkerEnv,
  collectionName: string,
  docId: string,
  bearerToken: string
): Promise<Record<string, FirestoreValue> | null> {
  const { base } = getFirestoreBaseUrl(env);

  const res = await fetch(
    `${base}/${collectionName}/${encodeURIComponent(docId)}`,
    {
      headers: { Authorization: `Bearer ${bearerToken}` },
      signal: AbortSignal.timeout(FIRESTORE_FETCH_TIMEOUT_MS),
    }
  );

  if (res.status === 404) return null;
  if (!res.ok) return null;

  const doc = (await res.json()) as FirestoreDocument;
  return doc.fields || {};
}

export async function fsGetRawDocWithMeta(
  env: WorkerEnv,
  collectionName: string,
  docId: string,
  bearerToken: string
): Promise<{ fields: Record<string, FirestoreValue>; updateTime?: string } | null> {
  const { base } = getFirestoreBaseUrl(env);

  const res = await fetch(
    `${base}/${collectionName}/${encodeURIComponent(docId)}`,
    {
      headers: { Authorization: `Bearer ${bearerToken}` },
      signal: AbortSignal.timeout(FIRESTORE_FETCH_TIMEOUT_MS),
    }
  );

  if (res.status === 404) return null;
  if (res.status === 401 || res.status === 403) {
    throw new HttpError(403, 'Access denied by Firestore security rules.');
  }
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    const meta = parseFirestoreErrorMeta(errText);
    throw new FirestoreError(
      res.status,
      `Firestore read failed: ${errText.slice(0, 200)}`,
      meta
    );
  }

  const doc = (await res.json()) as FirestoreDocument;
  return {
    fields: doc.fields || {},
    ...(typeof doc.updateTime === 'string' && doc.updateTime ? { updateTime: doc.updateTime } : {}),
  };
}

export async function fsListDocs<T>(
  env: WorkerEnv,
  collectionName: string,
  bearerToken: string,
  pageSize = 200
): Promise<T[]> {
  const { base } = getFirestoreBaseUrl(env);

  const res = await fetch(`${base}/${collectionName}?pageSize=${pageSize}`, {
    headers: { Authorization: `Bearer ${bearerToken}` },
    signal: AbortSignal.timeout(FIRESTORE_FETCH_TIMEOUT_MS),
  });

  if (res.status === 401 || res.status === 403) {
    const errText = await res.text().catch(() => '');
    const meta = parseFirestoreErrorMeta(errText);
    throw new FirestoreError(
      403,
      'Access denied by Firestore security rules.',
      meta
    );
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    const meta = parseFirestoreErrorMeta(errText);
    throw new FirestoreError(
      res.status,
      `Firestore list failed: ${errText.slice(0, 200)}`,
      meta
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
  env: WorkerEnv,
  collectionName: string,
  bearerToken: string,
  pageSize = 200,
  maxPages = 50
): Promise<RawFirestoreListItem[]> {
  const { base } = getFirestoreBaseUrl(env);
  const items: RawFirestoreListItem[] = [];
  let pageToken = '';

  for (let page = 0; page < maxPages; page++) {
    const qs = new URLSearchParams({ pageSize: String(pageSize) });

    if (pageToken) qs.set('pageToken', pageToken);

    const res = await fetch(
      `${base}/${collectionName}?${qs.toString()}`,
      {
        headers: { Authorization: `Bearer ${bearerToken}` },
        signal: AbortSignal.timeout(FIRESTORE_FETCH_TIMEOUT_MS),
      }
    );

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
        items.push({ id, fields: doc.fields || {} });
      }
    }

    if (!payload.nextPageToken) break;
    pageToken = payload.nextPageToken;
  }

  return items;
}

export interface RawFirestorePageResult {
  items: RawFirestoreListItem[];
  nextPageToken: string;
}

/**
 * Fetches exactly one cursor-paginated page from Firestore REST API so large
 * historical backfills can resume safely without hitting Worker CPU or subrequest caps.
 */
export async function fsListPageRawDocs(
  env: WorkerEnv,
  collectionName: string,
  bearerToken: string,
  options?: { pageSize?: number; pageToken?: string }
): Promise<RawFirestorePageResult> {
  const { base } = getFirestoreBaseUrl(env);
  const pageSize = Math.max(1, Math.min(200, Math.round(options?.pageSize ?? 50)));
  const qs = new URLSearchParams({ pageSize: String(pageSize) });
  if (options?.pageToken) qs.set('pageToken', options.pageToken);

  const res = await fetch(`${base}/${collectionName}?${qs.toString()}`, {
    headers: { Authorization: `Bearer ${bearerToken}` },
    signal: AbortSignal.timeout(FIRESTORE_FETCH_TIMEOUT_MS),
  });

  if (res.status === 401 || res.status === 403) {
    throw new HttpError(403, 'Access denied by Firestore security rules.');
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new HttpError(res.status, `Firestore page list failed: ${errText.slice(0, 200)}`);
  }

  const payload = (await res.json()) as {
    documents?: FirestoreDocument[];
    nextPageToken?: string;
  };

  const items: RawFirestoreListItem[] = [];
  for (const doc of payload.documents || []) {
    const id = doc.name ? doc.name.split('/').pop() || '' : '';
    if (id) {
      items.push({ id, fields: doc.fields || {} });
    }
  }

  return {
    items,
    nextPageToken: typeof payload.nextPageToken === 'string' ? payload.nextPageToken : '',
  };
}

export async function fsQueryDocsByField<T>(
  env: WorkerEnv,
  collectionName: string,
  fieldPath: string,
  value: string,
  bearerToken: string,
  limitCount = 50
): Promise<T[]> {
  const { base } = getFirestoreBaseUrl(env);

  const res = await fetch(`${base}:runQuery`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${bearerToken}`,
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

export async function fsCommit(
  env: WorkerEnv,
  writes: CommitWriteInput[],
  bearerToken: string
): Promise<void> {
  const { base, docRoot } = getFirestoreBaseUrl(env);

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
        writeObj.currentDocument = { updateTime: w.currentUpdateTime };
      } else if (typeof w.mustExist === 'boolean') {
        writeObj.currentDocument = { exists: w.mustExist };
      }

      return writeObj;
    }),
  };

  // Debug only: log write paths, field names, field types and masks.
  // Never log bearer tokens or actual customer field values.
  console.log(
    '[MEMBERSHIP DECISION DEBUG]',
    JSON.stringify(
      writes.map((w) => ({
        collection: w.collection,
        docId: w.docId,
        updateMaskPaths: w.updateMaskPaths || [],
        serverTimestampFields: w.serverTimestampFields || [],
        mustExist: w.mustExist,
        fieldNames: Object.keys(w.fields),
        fieldTypes: Object.fromEntries(
          Object.entries(w.fields).map(([key, value]) => [
            key,
            value === null
              ? 'null'
              : value instanceof Date
                ? 'Date'
                : Array.isArray(value)
                  ? 'array'
                  : typeof value,
          ])
        ),
      }))
    )
  );

  const res = await fetch(`${base}:commit`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${bearerToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(FIRESTORE_FETCH_TIMEOUT_MS),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    const meta = parseFirestoreErrorMeta(errText);

    const targets = writes.map(
      (w) =>
        `${w.collection}/${w.docId}:${
          w.mustExist === false ? 'create' : 'update'
        }`
    );

    const compactDetail = errText
      .replace(/[\r\n\s]+/g, ' ')
      .trim()
      .slice(0, 260);

    if (res.status === 401 || res.status === 403) {
      throw new FirestoreError(
        403,
        `Permission denied while committing record (${targets
          .map(
            (t) =>
              t.split('/')[0] + ':' + t.split(':')[1]
          )
          .join(', ')}): ${compactDetail}`,
        meta
      );
    }

    if (
      res.status === 409 ||
      res.status === 412 ||
      meta.googleStatus === 'FAILED_PRECONDITION' ||
      meta.googleStatus === 'ABORTED' ||
      (res.status === 400 && compactDetail.includes('FAILED_PRECONDITION'))
    ) {
      throw new FirestoreError(
        409,
        'The record was modified concurrently. Please refresh and try again.',
        meta
      );
    }

    throw new FirestoreError(
      res.status,
      `Firestore commit failed: ${compactDetail}`,
      meta
    );
  }
}

export async function fsDeleteDoc(
  env: WorkerEnv,
  collectionName: string,
  docId: string,
  bearerToken: string
): Promise<void> {
  const { base } = getFirestoreBaseUrl(env);

  const res = await fetch(
    `${base}/${collectionName}/${encodeURIComponent(docId)}`,
    {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${bearerToken}` },
      signal: AbortSignal.timeout(FIRESTORE_FETCH_TIMEOUT_MS),
    }
  );

  if (res.status === 404) return;

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    const meta = parseFirestoreErrorMeta(errText);

    throw new FirestoreError(
      res.status === 401 ? 403 : res.status,
      `Firestore delete failed (${res.status}).`,
      meta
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
  env: WorkerEnv,
  caller: VerifiedFirebaseCaller
): Promise<ServerCallerMembership> {
  const adminEmail = getWorkerAdminEmail(env);

  const isAuthorizedGoogleAdmin =
    caller.emailVerified &&
    caller.email.trim().toLowerCase() === adminEmail &&
    (caller.signInProvider === 'google.com' ||
      (caller.signInProvider === 'custom' &&
        caller.deviceAuthProvider === 'google.com' &&
        Boolean(caller.deviceSessionId)));

  const hasAdminGrant = isAuthorizedGoogleAdmin;

  let hasTeacherGrant = hasAdminGrant;

  if (!hasTeacherGrant && caller.emailVerified) {
    try {
      const teacherDoc = await fsGetDoc<{ uid: string }>(
        env,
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
      env,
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