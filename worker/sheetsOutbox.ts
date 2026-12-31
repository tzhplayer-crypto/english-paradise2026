import { DEFAULT_MEMBERSHIP_PLANS } from '../src/data/defaultSeed.ts';
import {
  buildMembershipHistoryEventId,
  type MembershipHistoryEventPayload,
  type MembershipHistoryEventType,
} from '../src/utils/googleSheetsMapping.ts';
import { computeEffectiveMembershipFromSubscriptions } from '../src/utils/membershipRecalc.ts';
import { getYangonDateTimeString } from '../src/utils/yangonTime.ts';
import type { MembershipSubscription, UserProfile } from '../src/types.ts';
import { mintServiceAccountFirestoreToken } from './firebaseAuth.ts';
import {
  fromFirestoreDoc,
  fsGetDoc,
  fsListPageRawDocs,
  fsQueryDocsByField,
} from './firestoreClient.ts';
import {
  createGoogleSheetsClient,
  getGoogleSheetsSpreadsheetId,
  inspectGoogleSheetsConfig,
  mintGoogleSheetsAccessToken,
  SheetsApiError,
  updateCustomerNameOnlyInSheet,
  upsertCustomerToSheet,
  upsertMembershipHistoryEventToSheet,
  upsertPaymentToSheet,
} from './googleSheets.ts';
import {
  claimSheetsOutboxBatch,
  completeSheetsOutboxEvent,
  enqueueSheetsOutboxAtomic,
  failSheetsOutboxEvent,
  manageSheetsBackfillState,
  stateKvGet,
  stateKvSet,
  type SheetsBackfillCursorState,
  type SheetsOutboxItem,
} from './stateClient.ts';
import type { WorkerEnv } from './types.ts';

export interface EnqueueSubscriptionSyncInput {
  subscriptionId: string;
  userId?: string;
  eventType: MembershipHistoryEventType;
  previousStatus?: string;
  newStatus: string;
  actor?: string;
  source?: string;
  notes?: string;
  eventKey?: string;
}

/**
 * Safely enqueues a durable Google Sheets sync bundle (payment upsert, customer upsert,
 * and idempotent membership history event). NEVER throws into payment or membership flows.
 */
export async function enqueueSheetsSubscriptionSync(
  env: WorkerEnv,
  input: EnqueueSubscriptionSyncInput
): Promise<void> {
  try {
    const subId = (input.subscriptionId || '').trim();
    if (!subId) return;
    const keySuffix = (input.eventKey || input.newStatus || 'update')
      .replace(/[^a-zA-Z0-9_-]/g, '_')
      .slice(0, 32);

    await enqueueSheetsOutboxAtomic(env, {
      eventId: `pay_${subId}_${keySuffix}`,
      entityType: 'subscription',
      entityId: subId,
      operation: 'upsert_payment',
      payload: {
        subscriptionId: subId,
        userId: input.userId || '',
      },
    });

    if (input.userId && input.userId !== 'guest') {
      await enqueueSheetsOutboxAtomic(env, {
        eventId: `cust_${input.userId}_${subId}_${keySuffix}`,
        entityType: 'user',
        entityId: input.userId,
        operation: 'upsert_customer',
        payload: {
          userId: input.userId,
        },
      });
    }

    const historyEventId = buildMembershipHistoryEventId(subId, input.eventType, input.eventKey);
    await enqueueSheetsOutboxAtomic(env, {
      eventId: historyEventId,
      entityType: 'history',
      entityId: subId,
      operation: 'append_history',
      payload: {
        eventId: historyEventId,
        subscriptionId: subId,
        userId: input.userId || '',
        eventType: input.eventType,
        previousStatus: input.previousStatus || '',
        newStatus: input.newStatus,
        actor: input.actor || '',
        source: input.source || 'web_app',
        notes: input.notes || '',
        eventDateIso: new Date().toISOString(),
      },
    });
  } catch (err) {
    console.warn('[sheetsOutbox] enqueue failed (non-blocking)', {
      subscriptionId: input.subscriptionId,
      reason: err instanceof Error ? err.message.slice(0, 140) : 'Unknown error',
    });
  }
}

export async function enqueueSheetsCustomerSync(
  env: WorkerEnv,
  userId: string,
  reason = 'profile_update'
): Promise<void> {
  try {
    const cleanUid = (userId || '').trim();
    if (!cleanUid || cleanUid === 'guest') return;
    await enqueueSheetsOutboxAtomic(env, {
      eventId: `cust_${cleanUid}_${reason}_${Math.floor(Date.now() / 5000)}`,
      entityType: 'user',
      entityId: cleanUid,
      operation: 'upsert_customer',
      payload: { userId: cleanUid },
    });
  } catch (err) {
    console.warn('[sheetsOutbox] customer enqueue failed (non-blocking)', {
      userId,
      reason: err instanceof Error ? err.message.slice(0, 140) : 'Unknown error',
    });
  }
}

export interface CustomerNameSheetsSyncState {
  status: 'synced' | 'pending' | 'skipped';
  displayName: string;
  eventId?: string;
  updatedAt: string;
  message?: string;
  lastError?: string;
}

const NAME_SYNC_KV_PREFIX = 'profile_name_sheets_sync:';

export async function getCustomerNameSheetsSyncState(
  env: WorkerEnv,
  userId: string
): Promise<CustomerNameSheetsSyncState | null> {
  const cleanUid = (userId || '').trim();
  if (!cleanUid) return null;
  try {
    return await stateKvGet<CustomerNameSheetsSyncState>(env, `${NAME_SYNC_KV_PREFIX}${cleanUid}`);
  } catch {
    return null;
  }
}

export async function setCustomerNameSheetsSyncState(
  env: WorkerEnv,
  userId: string,
  state: CustomerNameSheetsSyncState
): Promise<void> {
  const cleanUid = (userId || '').trim();
  if (!cleanUid) return;
  try {
    // Keep status for 30 days so reload shows pending sync banners reliably.
    await stateKvSet(env, `${NAME_SYNC_KV_PREFIX}${cleanUid}`, state, 30 * 24 * 60 * 60 * 1000);
  } catch (err) {
    console.warn('[sheetsOutbox] name sync state write failed (non-blocking)', {
      reason: err instanceof Error ? err.message.slice(0, 140) : 'Unknown error',
    });
  }
}

/**
 * Enqueues a name-only Google Sheets Customers update. Always uses the latest
 * saved Firestore displayName when processed and NEVER appends a duplicate row.
 */
export async function enqueueSheetsCustomerNameSync(
  env: WorkerEnv,
  params: { userId: string; displayName: string; eventKey?: string; lastError?: string }
): Promise<{ ok: boolean; eventId: string }> {
  const cleanUid = (params.userId || '').trim();
  const cleanKey = (params.eventKey || `${Date.now()}`).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 32);
  const eventId = `custname_${cleanUid}_${cleanKey}`.slice(0, 120);
  if (!cleanUid || cleanUid === 'guest') {
    return { ok: false, eventId };
  }
  try {
    const res = await enqueueSheetsOutboxAtomic(env, {
      eventId,
      entityType: 'user',
      entityId: cleanUid,
      operation: 'update_customer_name',
      payload: {
        userId: cleanUid,
        displayName: params.displayName,
      },
    });
    await setCustomerNameSheetsSyncState(env, cleanUid, {
      status: 'pending',
      displayName: params.displayName,
      eventId,
      updatedAt: new Date().toISOString(),
      message: 'Your name was saved. Spreadsheet sync is queued and will retry automatically.',
      ...(params.lastError ? { lastError: params.lastError.slice(0, 220) } : {}),
    });
    return { ok: res.ok, eventId };
  } catch (err) {
    console.warn('[sheetsOutbox] customer name enqueue failed (non-blocking)', {
      reason: err instanceof Error ? err.message.slice(0, 140) : 'Unknown error',
    });
    return { ok: false, eventId };
  }
}

async function processSingleOutboxItem(
  env: WorkerEnv,
  sheetsClient: ReturnType<typeof createGoogleSheetsClient>,
  firestoreToken: string,
  item: SheetsOutboxItem
): Promise<void> {
  const op = item.operation;

  if (op === 'upsert_payment') {
    const subId = String(item.payload.subscriptionId || item.entityId || '').trim();
    if (!subId) return;
    const subDoc = await fsGetDoc<MembershipSubscription>(
      env,
      'membershipSubscriptions',
      subId,
      firestoreToken
    );
    if (!subDoc) {
      throw new SheetsApiError(404, `Subscription ${subId} not found in Firestore.`, false);
    }
    await upsertPaymentToSheet(sheetsClient, subDoc, { now: new Date() });
    return;
  }

  if (op === 'upsert_customer') {
    const uid = String(item.payload.userId || item.entityId || '').trim();
    if (!uid || uid === 'guest') return;
    const [userDoc, userSubs] = await Promise.all([
      fsGetDoc<UserProfile>(env, 'users', uid, firestoreToken),
      fsQueryDocsByField<MembershipSubscription>(
        env,
        'membershipSubscriptions',
        'userId',
        uid,
        firestoreToken,
        200
      ).catch(() => [] as MembershipSubscription[]),
    ]);
    if (!userDoc) {
      throw new SheetsApiError(404, `User ${uid} not found in Firestore.`, false);
    }
    await upsertCustomerToSheet(sheetsClient, userDoc, userSubs, {
      now: new Date(),
      fallbackPlans: DEFAULT_MEMBERSHIP_PLANS,
    });
    return;
  }

  if (op === 'update_customer_name') {
    const uid = String(item.payload.userId || item.entityId || '').trim();
    if (!uid || uid === 'guest') return;
    // Always read the latest authoritative displayName from Firestore source of truth.
    const userDoc = await fsGetDoc<UserProfile>(env, 'users', uid, firestoreToken);
    if (!userDoc) {
      throw new SheetsApiError(404, `User ${uid} not found in Firestore.`, false);
    }
    const latestName = String(userDoc.displayName || item.payload.displayName || '').trim();
    if (!latestName) {
      await setCustomerNameSheetsSyncState(env, uid, {
        status: 'skipped',
        displayName: '',
        eventId: item.eventId,
        updatedAt: new Date().toISOString(),
        message: 'No display name available to sync.',
      });
      return;
    }
    const result = await updateCustomerNameOnlyInSheet(sheetsClient, uid, latestName);
    await setCustomerNameSheetsSyncState(env, uid, {
      status: result.status === 'updated' ? 'synced' : 'skipped',
      displayName: latestName,
      eventId: item.eventId,
      updatedAt: new Date().toISOString(),
      message:
        result.status === 'updated'
          ? 'Spreadsheet name updated.'
          : result.status === 'skipped_not_found'
            ? 'No existing customer row found in spreadsheet (no duplicate row created).'
            : 'Spreadsheet name column was not writable; skipped safely.',
    });
    return;
  }

  if (op === 'append_history') {
    const subId = String(item.payload.subscriptionId || item.entityId || '').trim();
    const subDoc = subId
      ? await fsGetDoc<MembershipSubscription>(env, 'membershipSubscriptions', subId, firestoreToken)
      : null;
    const uid = String(item.payload.userId || subDoc?.userId || '').trim();
    const userSubs =
      uid && uid !== 'guest'
        ? await fsQueryDocsByField<MembershipSubscription>(
            env,
            'membershipSubscriptions',
            'userId',
            uid,
            firestoreToken,
            200
          ).catch(() => [] as MembershipSubscription[])
        : [];
    const summary = computeEffectiveMembershipFromSubscriptions(userSubs, {
      fallbackPlans: DEFAULT_MEMBERSHIP_PLANS,
    });

    const eventPayload: MembershipHistoryEventPayload = {
      eventId: String(item.payload.eventId || item.eventId),
      eventDate: String(item.payload.eventDateIso || new Date().toISOString()),
      userId: uid,
      userEmail: subDoc?.userEmail || '',
      userName: subDoc?.fullName || subDoc?.userName || '',
      subscriptionId: subId,
      eventType: (item.payload.eventType as MembershipHistoryEventType) || 'Payment Submitted',
      planName: subDoc?.planName || '',
      previousStatus: String(item.payload.previousStatus || ''),
      newStatus: String(item.payload.newStatus || subDoc?.status || ''),
      startDate: summary.startDateYangon,
      expiryDate: summary.expiryDateYangon,
      actor: String(item.payload.actor || subDoc?.verifiedBy || ''),
      source: String(item.payload.source || (subDoc as { source?: string } | null)?.source || 'web_app'),
      notes: String(item.payload.notes || subDoc?.revocationReason || subDoc?.rejectionReason || ''),
    };
    await upsertMembershipHistoryEventToSheet(sheetsClient, eventPayload);
    return;
  }
}

export interface ProcessOutboxResult {
  skipped: boolean;
  reason?: string;
  claimed: number;
  completed: number;
  retried: number;
  deadLettered: number;
}

/**
 * Scheduled & manual processor for the durable Google Sheets sync outbox.
 * Uses exponential backoff and never crashes the Worker cron handler.
 */
export async function processDueSheetsOutbox(
  env: WorkerEnv,
  options?: { limit?: number }
): Promise<ProcessOutboxResult> {
  const cfg = inspectGoogleSheetsConfig(env);
  if (!cfg.configured || !cfg.syncEnabled) {
    return {
      skipped: true,
      reason: cfg.configured ? 'Sync disabled via GOOGLE_SHEETS_SYNC_ENABLED=false' : 'GOOGLE_SHEETS_SERVICE_ACCOUNT_JSON not configured',
      claimed: 0,
      completed: 0,
      retried: 0,
      deadLettered: 0,
    };
  }

  const claimedItems = await claimSheetsOutboxBatch(env, { limit: options?.limit ?? 10 });
  if (claimedItems.length === 0) {
    return { skipped: false, claimed: 0, completed: 0, retried: 0, deadLettered: 0 };
  }

  let sheetsToken: string | null = null;
  let firestoreToken: string | null = null;
  try {
    [sheetsToken, firestoreToken] = await Promise.all([
      mintGoogleSheetsAccessToken(env),
      mintServiceAccountFirestoreToken(env),
    ]);
  } catch (authErr) {
    const msg = authErr instanceof Error ? authErr.message : 'Auth token mint failed';
    const permanent = authErr instanceof SheetsApiError && !authErr.retryable;
    for (const item of claimedItems) {
      await failSheetsOutboxEvent(env, { eventId: item.eventId, error: msg, permanent });
    }
    return {
      skipped: false,
      reason: msg,
      claimed: claimedItems.length,
      completed: 0,
      retried: permanent ? 0 : claimedItems.length,
      deadLettered: permanent ? claimedItems.length : 0,
    };
  }

  if (!sheetsToken || !firestoreToken) {
    const msg = !sheetsToken
      ? 'Google Sheets OAuth access token unavailable.'
      : 'Firebase service account token unavailable for reading Firestore source of truth.';
    for (const item of claimedItems) {
      await failSheetsOutboxEvent(env, { eventId: item.eventId, error: msg, permanent: false });
    }
    return {
      skipped: false,
      reason: msg,
      claimed: claimedItems.length,
      completed: 0,
      retried: claimedItems.length,
      deadLettered: 0,
    };
  }

  const sheetsClient = createGoogleSheetsClient(getGoogleSheetsSpreadsheetId(env), sheetsToken);
  let completed = 0;
  let retried = 0;
  let deadLettered = 0;

  for (const item of claimedItems) {
    try {
      await processSingleOutboxItem(env, sheetsClient, firestoreToken, item);
      await completeSheetsOutboxEvent(env, item.eventId);
      completed++;
    } catch (err) {
      const permanent = err instanceof SheetsApiError && !err.retryable;
      const outcome = await failSheetsOutboxEvent(env, {
        eventId: item.eventId,
        error: err instanceof Error ? err.message : 'Unknown Sheets sync error',
        permanent,
      });
      if (outcome.status === 'dead_letter') deadLettered++;
      else retried++;
    }
  }

  return { skipped: false, claimed: claimedItems.length, completed, retried, deadLettered };
}

export interface HistoricalBackfillResult {
  ok: boolean;
  dryRun: boolean;
  done: boolean;
  phase: SheetsBackfillCursorState['phase'];
  processedThisBatch: number;
  summary: {
    toCreate: number;
    toUpdate: number;
    skipped: number;
    failed: number;
  };
  totals: {
    processedUsers: number;
    processedSubscriptions: number;
  };
  nextPageToken: string;
  errors: Array<{ id: string; entity: string; error: string }>;
}

/**
 * Resumable cursor-paginated historical backfill across ALL Firestore `users`
 * and `membershipSubscriptions` (never capped at frontend limit 200).
 * Supports `dryRun: true` to preview counts safely without writing to Google Sheets.
 */
export async function runSheetsHistoricalBackfill(
  env: WorkerEnv,
  options: {
    firestoreToken: string;
    dryRun?: boolean;
    resume?: boolean;
    batchSize?: number;
  }
): Promise<HistoricalBackfillResult> {
  const dryRun = options.dryRun === true;
  const batchSize = Math.max(1, Math.min(50, Math.round(options.batchSize ?? 20)));

  const cfg = inspectGoogleSheetsConfig(env);
  if (!cfg.configured) {
    throw new SheetsApiError(
      503,
      'GOOGLE_SHEETS_SERVICE_ACCOUNT_JSON is not configured on this Worker.',
      false
    );
  }
  const sheetsToken = await mintGoogleSheetsAccessToken(env);
  if (!sheetsToken) {
    throw new SheetsApiError(503, 'Unable to mint Google Sheets access token.', false);
  }
  const sheetsClient = createGoogleSheetsClient(getGoogleSheetsSpreadsheetId(env), sheetsToken);

  let state = options.resume ? await manageSheetsBackfillState(env, 'get') : null;
  if (!state || state.phase === 'done') {
    state = {
      phase: 'users',
      usersPageToken: '',
      subscriptionsPageToken: '',
      processedUsers: 0,
      processedSubscriptions: 0,
      summary: { toCreate: 0, toUpdate: 0, skipped: 0, failed: 0 },
      dryRun,
      updatedAt: getYangonDateTimeString(new Date()),
    };
  }

  let processedThisBatch = 0;
  const errors: Array<{ id: string; entity: string; error: string }> = [];

  if (state.phase === 'users') {
    const page = await fsListPageRawDocs(env, 'users', options.firestoreToken, {
      pageSize: batchSize,
      pageToken: state.usersPageToken || undefined,
    });
    for (const item of page.items) {
      processedThisBatch++;
      try {
        const userDoc = fromFirestoreDoc<UserProfile>({
          name: `users/${item.id}`,
          fields: item.fields,
        });
        if (!userDoc.uid) userDoc.uid = item.id;
        const userSubs = await fsQueryDocsByField<MembershipSubscription>(
          env,
          'membershipSubscriptions',
          'userId',
          userDoc.uid,
          options.firestoreToken,
          200
        ).catch(() => [] as MembershipSubscription[]);
        const outcome = await upsertCustomerToSheet(sheetsClient, userDoc, userSubs, {
          now: new Date(),
          fallbackPlans: DEFAULT_MEMBERSHIP_PLANS,
          dryRun,
        });
        if (outcome === 'created') state.summary.toCreate++;
        else if (outcome === 'updated') state.summary.toUpdate++;
        else state.summary.skipped++;
      } catch (err) {
        state.summary.failed++;
        errors.push({
          id: item.id,
          entity: 'user',
          error: err instanceof Error ? err.message.slice(0, 180) : 'Error',
        });
      }
      state.processedUsers++;
    }

    if (page.nextPageToken) {
      state.usersPageToken = page.nextPageToken;
    } else {
      state.usersPageToken = '';
      state.phase = 'subscriptions';
    }
  } else if (state.phase === 'subscriptions') {
    const page = await fsListPageRawDocs(env, 'membershipSubscriptions', options.firestoreToken, {
      pageSize: batchSize,
      pageToken: state.subscriptionsPageToken || undefined,
    });
    for (const item of page.items) {
      processedThisBatch++;
      try {
        const subDoc = fromFirestoreDoc<MembershipSubscription>({
          name: `membershipSubscriptions/${item.id}`,
          fields: item.fields,
        });
        if (!subDoc.id) subDoc.id = item.id;
        const outcome = await upsertPaymentToSheet(sheetsClient, subDoc, {
          now: new Date(),
          dryRun,
        });
        if (outcome === 'created') state.summary.toCreate++;
        else if (outcome === 'updated') state.summary.toUpdate++;
        else state.summary.skipped++;
      } catch (err) {
        state.summary.failed++;
        errors.push({
          id: item.id,
          entity: 'subscription',
          error: err instanceof Error ? err.message.slice(0, 180) : 'Error',
        });
      }
      state.processedSubscriptions++;
    }

    if (page.nextPageToken) {
      state.subscriptionsPageToken = page.nextPageToken;
    } else {
      state.subscriptionsPageToken = '';
      state.phase = 'done';
    }
  }

  state.dryRun = dryRun;
  state.updatedAt = getYangonDateTimeString(new Date());
  await manageSheetsBackfillState(env, 'set', state);

  return {
    ok: true,
    dryRun,
    done: state.phase === 'done',
    phase: state.phase,
    processedThisBatch,
    summary: state.summary,
    totals: {
      processedUsers: state.processedUsers,
      processedSubscriptions: state.processedSubscriptions,
    },
    nextPageToken:
      state.phase === 'users'
        ? state.usersPageToken
        : state.phase === 'subscriptions'
          ? state.subscriptionsPageToken
          : '',
    errors,
  };
}
