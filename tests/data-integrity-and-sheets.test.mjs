import assert from 'node:assert/strict';
import test from 'node:test';

import {
  getYangonDateString,
  getYangonMonthKey,
  getYangonYear,
  resolveBusinessPaymentDate,
} from '../src/utils/yangonTime.ts';
import {
  computeEffectiveMembershipFromSubscriptions,
  deriveCustomerSheetStatus,
  findNormalizedDuplicateSubscriptions,
  normalizeTransactionIdCanonical,
} from '../src/utils/membershipRecalc.ts';
import {
  buildDynamicColumnMap,
  buildMembershipHistoryEventId,
  buildPaymentSheetRowWrites,
  computeIncomeSummaryByYangonDate,
  formatPaymentMethodSheetLabel,
  isRevenueCountedPayment,
  mapPaymentSheetStatus,
  PAYMENTS_PAYMENT_METHOD_COL_INDEX,
  sanitizeSheetText,
  SHEET_TABS,
} from '../src/utils/googleSheetsMapping.ts';
import {
  buildDirectMembershipExtensionWrite,
  buildMembershipRevokeWrites,
} from '../server/membershipDecision.ts';
import {
  processCfoAutoDecision,
  resetCfoAutoApprovalCachesForTest,
} from '../server/cfoAutoApproval.ts';
import {
  createGoogleSheetsClient,
  inspectWorkbookStructure,
  upsertCustomerToSheet,
  upsertMembershipHistoryEventToSheet,
  upsertPaymentToSheet,
} from '../worker/googleSheets.ts';
import {
  processDueSheetsOutbox,
  runSheetsHistoricalBackfill,
} from '../worker/sheetsOutbox.ts';
import { CfoStateDurableObject } from '../worker/cfoStateDO.ts';

// Minimal SQLite mock matching Cloudflare DO storage.sql API for testing outbox state transitions
function createMockSql() {
  const tables = new Map();
  const kv = new Map();
  const outbox = new Map();
  return {
    exec(query, ...params) {
      const q = String(query).replace(/\s+/g, ' ').trim();
      if (q.startsWith('CREATE TABLE') || q.startsWith('CREATE INDEX')) {
        tables.set(q, true);
        return { toArray: () => [] };
      }
      if (q.startsWith('DELETE FROM nonces') || q.startsWith('DELETE FROM processed_txs') || q.startsWith('DELETE FROM cfo_sent') || q.startsWith('DELETE FROM kv_state WHERE expires_at') || q.startsWith('DELETE FROM rate_limits') || q.startsWith('DELETE FROM inflight_locks') || q.startsWith('DELETE FROM otp_challenges')) {
        return { toArray: () => [] };
      }
      if (q.startsWith('SELECT status FROM sheets_sync_outbox WHERE event_id = ?')) {
        const row = outbox.get(params[0]);
        return { toArray: () => (row ? [{ status: row.status }] : []) };
      }
      if (q.startsWith('UPDATE sheets_sync_outbox SET payload_json = ?')) {
        const row = outbox.get(params[2]);
        if (row) {
          row.payload_json = params[0];
          row.updated_at = params[1];
        }
        return { toArray: () => [] };
      }
      if (q.startsWith('INSERT INTO sheets_sync_outbox')) {
        const [event_id, entity_type, entity_id, operation, payload_json, max_attempts, next_retry_at, created_at, updated_at] = params;
        outbox.set(event_id, {
          event_id,
          entity_type,
          entity_id,
          operation,
          payload_json,
          status: 'pending',
          attempts: 0,
          max_attempts,
          next_retry_at,
          lease_expires_at: null,
          last_error: null,
          created_at,
          updated_at,
          completed_at: null,
        });
        return { toArray: () => [] };
      }
      if (q.includes("SET status = 'retry', lease_expires_at = NULL")) {
        const [now] = params;
        for (const r of outbox.values()) {
          if (r.status === 'processing' && r.lease_expires_at !== null && r.lease_expires_at <= now) {
            r.status = 'retry';
            r.lease_expires_at = null;
            r.updated_at = now;
          }
        }
        return { toArray: () => [] };
      }
      if (q.includes("WHERE status IN ('pending', 'retry') AND next_retry_at <= ?")) {
        const [now, limit] = params;
        const rows = Array.from(outbox.values())
          .filter((r) => (r.status === 'pending' || r.status === 'retry') && r.next_retry_at <= now)
          .sort((a, b) => a.created_at - b.created_at)
          .slice(0, limit);
        return { toArray: () => rows.map((r) => ({ ...r })) };
      }
      if (q.includes("SET status = 'processing', lease_expires_at = ?")) {
        const [lease_expires_at, updated_at, event_id] = params;
        const r = outbox.get(event_id);
        if (r) {
          r.status = 'processing';
          r.lease_expires_at = lease_expires_at;
          r.updated_at = updated_at;
        }
        return { toArray: () => [] };
      }
      if (q.includes("SET status = 'completed'")) {
        const [completed_at, updated_at, event_id] = params;
        const r = outbox.get(event_id);
        if (r) {
          r.status = 'completed';
          r.lease_expires_at = null;
          r.last_error = null;
          r.completed_at = completed_at;
          r.updated_at = updated_at;
        }
        return { toArray: () => [] };
      }
      if (q.startsWith('SELECT attempts, max_attempts FROM sheets_sync_outbox WHERE event_id = ?')) {
        const r = outbox.get(params[0]);
        return { toArray: () => (r ? [{ attempts: r.attempts, max_attempts: r.max_attempts }] : []) };
      }
      if (q.includes('SET status = ?, attempts = ?, next_retry_at = ?')) {
        const [status, attempts, next_retry_at, last_error, updated_at, event_id] = params;
        const r = outbox.get(event_id);
        if (r) {
          r.status = status;
          r.attempts = attempts;
          r.next_retry_at = next_retry_at;
          r.lease_expires_at = null;
          r.last_error = last_error;
          r.updated_at = updated_at;
        }
        return { toArray: () => [] };
      }
      if (q.startsWith('SELECT status, COUNT(*) as cnt FROM sheets_sync_outbox GROUP BY status')) {
        const counts = new Map();
        for (const r of outbox.values()) {
          counts.set(r.status, (counts.get(r.status) || 0) + 1);
        }
        return { toArray: () => Array.from(counts.entries()).map(([status, cnt]) => ({ status, cnt })) };
      }
      if (q.startsWith('SELECT event_id, entity_type, entity_id, operation, status')) {
        const limit = params[0];
        const rows = Array.from(outbox.values())
          .sort((a, b) => b.updated_at - a.updated_at)
          .slice(0, limit);
        return { toArray: () => rows.map((r) => ({ ...r })) };
      }
      if (q.startsWith("SELECT COUNT(*) as cnt FROM sheets_sync_outbox WHERE status IN ('retry', 'dead_letter')")) {
        const cnt = Array.from(outbox.values()).filter((r) => r.status === 'retry' || r.status === 'dead_letter').length;
        return { toArray: () => [{ cnt }] };
      }
      if (q.includes("SET status = 'pending', next_retry_at = ?, lease_expires_at = NULL, updated_at = ? WHERE event_id = ?")) {
        const [next_retry_at, updated_at, event_id] = params;
        const r = outbox.get(event_id);
        if (r && ['retry', 'dead_letter', 'pending'].includes(r.status)) {
          r.status = 'pending';
          r.next_retry_at = next_retry_at;
          r.lease_expires_at = null;
          r.updated_at = updated_at;
        }
        return { toArray: () => [] };
      }
      if (q.includes("SET status = 'pending', next_retry_at = ?, lease_expires_at = NULL, updated_at = ? WHERE status IN ('retry', 'dead_letter')")) {
        const [next_retry_at, updated_at] = params;
        for (const r of outbox.values()) {
          if (r.status === 'retry' || r.status === 'dead_letter') {
            r.status = 'pending';
            r.next_retry_at = next_retry_at;
            r.lease_expires_at = null;
            r.updated_at = updated_at;
          }
        }
        return { toArray: () => [] };
      }
      if (q.startsWith('SELECT value_json FROM kv_state WHERE key = ?')) {
        const v = kv.get(params[0]);
        return { toArray: () => (v !== undefined ? [{ value_json: v }] : []) };
      }
      if (q.startsWith('INSERT OR REPLACE INTO kv_state')) {
        kv.set(params[0], params[1]);
        return { toArray: () => [] };
      }
      if (q.startsWith('DELETE FROM kv_state WHERE key = ?')) {
        kv.delete(params[0]);
        return { toArray: () => [] };
      }
      throw new Error(`Unhandled mock SQL: ${q}`);
    },
  };
}

function createMockEnv(overrides = {}) {
  const doInstance = new CfoStateDurableObject({ storage: { sql: createMockSql() } });
  const stub = { fetch: (url, init) => doInstance.fetch(new Request(url, init)) };
  return {
    CFO_STATE: {
      idFromName: () => 'global',
      get: () => stub,
    },
    FIREBASE_PROJECT_ID: 'gen-lang-client-0307998828',
    FIREBASE_FIRESTORE_DATABASE_ID: 'ai-studio-47e56bec-009f-4b38-90d4-91910b935708',
    GOOGLE_SHEETS_SPREADSHEET_ID: '1MaEpCkGT5qIPXmDZanV6z1y5nplIlWmA',
    ...overrides,
  };
}

// ── 1. Asia/Yangon Timezone Boundary Tests ─────────────────────────────────

test('Asia/Yangon converts UTC timestamps accurately including midnight and year rollover', () => {
  // 2026-12-31 17:29:59 UTC == 2026-12-31 23:59:59 Yangon
  assert.equal(getYangonDateString('2026-12-31T17:29:59.000Z'), '2026-12-31');
  // 2026-12-31 17:30:00 UTC == 2027-01-01 00:00:00 Yangon
  assert.equal(getYangonDateString('2026-12-31T17:30:00.000Z'), '2027-01-01');
  assert.equal(getYangonMonthKey('2026-12-31T17:30:00.000Z'), '2027-01');
  assert.equal(getYangonYear('2026-12-31T17:30:00.000Z'), 2027);
  assert.equal(resolveBusinessPaymentDate('', '2026-06-15T18:00:00.000Z'), '2026-06-16');
  assert.equal(resolveBusinessPaymentDate('2080-05-20', '2026-01-01T00:00:00.000Z'), '2080-05-20');
});

// ── 2. Global Normalized Duplicate Transaction Protection ──────────────────

test('Global duplicate txID normalization collides case, spacing, and punctuation variants across users', () => {
  assert.equal(normalizeTransactionIdCanonical(' KBZ-2026 001/99 '), 'kbz202600199');
  assert.equal(normalizeTransactionIdCanonical('kbz_2026-00199'), 'kbz202600199');

  const records = [
    { id: 'sub_a', userId: 'u1', transactionId: 'KBZ-2026 00199', status: 'verified' },
    { id: 'sub_b', userId: 'u2', paymentReference: 'WAVE-999888', status: 'pending_verification' },
    { id: 'sub_c', userId: 'u3', transactionId: 'AYA-777666', status: 'rejected' },
    { id: 'sub_d', userId: 'u4', normalizedTransactionId: 'kbzrevoked123', status: 'cancelled', revocationStatus: 'revoked' },
  ];

  assert.equal(findNormalizedDuplicateSubscriptions(records, 'kbz202600199').length, 1);
  assert.equal(findNormalizedDuplicateSubscriptions(records, 'wave 999-888').length, 1);
  assert.equal(findNormalizedDuplicateSubscriptions(records, 'aya777666').length, 0);
  assert.equal(findNormalizedDuplicateSubscriptions(records, 'KBZ-REVOKED-123').length, 1);
  assert.equal(findNormalizedDuplicateSubscriptions(records, 'kbz202600199', { excludeSubId: 'sub_a' }).length, 0);
});

// ── 3. Multiple Active Membership Recalculation & Revocation ───────────────

test('Revoking one subscription preserves another valid active timed or lifetime subscription', () => {
  const now = new Date('2026-06-01T00:00:00.000Z');
  const targetUser = {
    uid: 'user_multi',
    email: 'multi@example.com',
    displayName: 'Multi Student',
    role: 'student',
    membershipStatus: 'approved',
    membershipTier: 'pro',
    lifetimeAccess: false,
  };

  const subRevoked = {
    id: 'sub_1',
    userId: 'user_multi',
    userEmail: 'multi@example.com',
    planId: 'plan_1month',
    planName: '1 Month Plan',
    billingType: 'one_time',
    durationDays: 30,
    allowedModules: ['reading'],
    amount: 10000,
    currency: 'MMK',
    paymentVerified: true,
    verifiedAt: '2026-05-20T00:00:00.000Z',
    status: 'verified',
  };

  const subRemainingActive = {
    id: 'sub_2',
    userId: 'user_multi',
    userEmail: 'multi@example.com',
    planId: 'plan_3months',
    planName: '3 Months Plan',
    billingType: 'one_time',
    durationDays: 90,
    allowedModules: ['listening', 'reading', 'speaking', 'writing', 'grammar'],
    amount: 25000,
    currency: 'MMK',
    paymentVerified: true,
    verifiedAt: '2026-05-25T00:00:00.000Z',
    status: 'verified',
  };

  const planKeepActive = buildMembershipRevokeWrites({
    subId: 'sub_1',
    subDoc: subRevoked,
    targetUser,
    remainingSubscriptions: [subRevoked, subRemainingActive],
    actorEmailOrId: 'admin@example.com',
    actorUid: 'admin_1',
    now,
  });

  assert.equal(planKeepActive.ok, true);
  assert.equal(planKeepActive.remainingActiveAccess, true);
  const userWrite = planKeepActive.writes.find((w) => w.collection === 'users');
  assert.equal(userWrite.fields.membershipStatus, 'approved');
  assert.equal(userWrite.fields.activePlanId, 'plan_3months');
  assert.equal(userWrite.fields.lifetimeAccess, false);

  // When lifetime subscription remains, preserve lifetime access
  const subLifetime = {
    id: 'sub_life',
    userId: 'user_multi',
    userEmail: 'multi@example.com',
    planId: 'plan_lifetime',
    planName: 'Lifetime Plan',
    billingType: 'one_time',
    durationDays: 0,
    allowedModules: ['listening', 'reading', 'speaking', 'writing', 'grammar'],
    amount: 50000,
    currency: 'MMK',
    paymentVerified: true,
    verifiedAt: '2026-01-01T00:00:00.000Z',
    status: 'verified',
  };
  const planKeepLifetime = buildMembershipRevokeWrites({
    subId: 'sub_1',
    subDoc: subRevoked,
    targetUser,
    remainingSubscriptions: [subRevoked, subLifetime],
    actorEmailOrId: 'admin@example.com',
    actorUid: 'admin_1',
    now,
  });
  const lifeUserWrite = planKeepLifetime.writes.find((w) => w.collection === 'users');
  assert.equal(lifeUserWrite.fields.membershipStatus, 'approved');
  assert.equal(lifeUserWrite.fields.lifetimeAccess, true);
  assert.equal(lifeUserWrite.fields.membershipTier, 'lifetime');

  // When NO valid subscription remains, deactivate user cleanly and mark Sheet status Revoked
  const planDeactivate = buildMembershipRevokeWrites({
    subId: 'sub_1',
    subDoc: subRevoked,
    targetUser,
    remainingSubscriptions: [subRevoked],
    actorEmailOrId: 'admin@example.com',
    actorUid: 'admin_1',
    now,
  });
  assert.equal(planDeactivate.remainingActiveAccess, false);
  const inactiveUserWrite = planDeactivate.writes.find((w) => w.collection === 'users');
  assert.equal(inactiveUserWrite.fields.membershipStatus, 'inactive');
  assert.equal(
    deriveCustomerSheetStatus(
      targetUser,
      [{ ...subRevoked, status: 'cancelled', revocationStatus: 'revoked' }],
      now
    ),
    'Revoked'
  );
  assert.equal(deriveCustomerSheetStatus({ membershipStatus: 'inactive' }, [], now), 'Non-Member');

  const expiredSub = {
    ...subRevoked,
    verifiedAt: '2025-01-01T00:00:00.000Z',
    durationDays: 30,
  };
  assert.equal(
    computeEffectiveMembershipFromSubscriptions([expiredSub], { now }).sheetStatus,
    'Expired'
  );
});

// ── 4. Telegram CFO Extension Creates Ledger Record Atomically ────────────

test('Telegram CFO extension creates deterministic membershipSubscriptions ledger doc alongside user update', async () => {
  resetCfoAutoApprovalCachesForTest();
  const committedWrites = [];
  const targetUser = {
    uid: 'u_tg_1',
    id: 'u_tg_1',
    email: 'tgstudent@example.com',
    displayName: 'TG Student',
    role: 'student',
    membershipStatus: 'inactive',
    membershipTier: 'free',
    lifetimeAccess: false,
  };

  const result = await processCfoAutoDecision(
    {
      source: 'telegram',
      telegramChatId: '123456789',
      studentEmail: 'tgstudent@example.com',
      studentName: 'TG Student',
      planId: 'plan_1month',
      planName: '1 Month',
      expectedAmount: 10000,
      paidAmount: 10000,
      currency: 'MMK',
      paymentMethod: 'wavepay',
      paymentDate: '2026-12-31T18:00:00.000Z',
      transactionId: 'WAVE-TX-778899',
      receiverName: 'Thein Zaw Hein',
      receiverPhone: '09688453575',
      cfoVerified: true,
      timestamp: Date.now(),
      nonce: 'nonce_tg_001',
      signature: 'ignored_in_direct_call',
    },
    {
      autoApprovalEnabled: true,
      isServerWriteAvailable: true,
      now: new Date('2026-12-31T18:05:00.000Z'),
      plans: [
        {
          id: 'plan_1month',
          name: '1 Month',
          priceAmount: 10000,
          currency: 'MMK',
          billingType: 'one_time',
          durationDays: 30,
          allowedModules: ['listening', 'reading', 'speaking', 'writing', 'grammar'],
          features: [],
          highlighted: false,
          order: 1,
          isPublished: true,
        },
      ],
      findUsersByEmail: async () => [targetUser],
      commitWrites: async (writes) => {
        committedWrites.push(...writes);
      },
    }
  );

  assert.equal(result.approved, true);
  assert.ok(result.ledgerSubscriptionId?.startsWith('sub_tg_'));
  assert.equal(committedWrites.length, 2);

  const ledgerWrite = committedWrites.find((w) => w.collection === 'membershipSubscriptions');
  assert.ok(ledgerWrite);
  assert.equal(ledgerWrite.docId, result.ledgerSubscriptionId);
  assert.equal(ledgerWrite.mustExist, false);
  assert.equal(ledgerWrite.fields.source, 'telegram');
  assert.equal(ledgerWrite.fields.telegramChatId, '123456789');
  assert.equal(ledgerWrite.fields.normalizedTransactionId, 'wavetx778899');
  assert.equal(ledgerWrite.fields.paymentDate, '2027-01-01'); // Asia/Yangon boundary!
  assert.equal(ledgerWrite.fields.status, 'verified');
  assert.equal(ledgerWrite.fields.paymentVerified, true);

  // Direct helper test with ledgerMeta
  const direct = buildDirectMembershipExtensionWrite({
    targetUserId: 'u_tg_1',
    targetUser,
    plan: {
      id: 'plan_1month',
      name: '1 Month',
      priceAmount: 10000,
      currency: 'MMK',
      billingType: 'one_time',
      durationDays: 30,
      features: [],
      highlighted: false,
      order: 1,
      isPublished: true,
    },
    actorUid: 'cfo_ai_auto',
    ledgerMeta: {
      subscriptionId: 'sub_tg_fixed',
      source: 'telegram',
      transactionId: 'KBZ-123',
      paymentMethod: 'kbzpay',
      amount: 10000,
      currency: 'MMK',
    },
  });
  assert.equal(direct.writes.length, 2);
});

// ── 5. Payment Methods, Column J Preservation, Formula Protection & Income ──

test('Payments sheet preserves column J, maps all 3 payment methods, neutralizes formula injection, and excludes revoked revenue', () => {
  assert.equal(formatPaymentMethodSheetLabel('kbzpay'), 'KBZPay');
  assert.equal(formatPaymentMethodSheetLabel('wavepay'), 'WavePay');
  assert.equal(formatPaymentMethodSheetLabel('ayapay'), 'AYA Pay');
  assert.equal(sanitizeSheetText('=IMPORTXML("http://evil")'), `"'=IMPORTXML(\"http://evil\")`.slice(1));
  assert.equal(sanitizeSheetText('+SUM(A1:A5)'), "'+SUM(A1:A5)");
  assert.equal(sanitizeSheetText('@cmd'), "'@cmd");

  const headers = [
    'Subscription ID',
    'Payment Date',
    'Firebase UID',
    'Customer Name',
    'Email',
    'Plan Name',
    'Amount',
    'Currency',
    'Approved Date',
    'Payment Method', // Column J (index 9)
    'Transaction ID',
    'Status',
    'Calculated Total', // Formula column (index 12)
  ];
  const formulaRows = [
    headers,
    ['sub_1', '2026-06-01', 'u1', 'Alice', 'a@b.com', '1 Month', 10000, 'MMK', '2026-06-02', 'KBZPay', 'TX1', 'Approved', '=G2*1'],
  ];
  const colMap = buildDynamicColumnMap(SHEET_TABS.PAYMENTS, formulaRows, formulaRows);
  assert.equal(colMap.fieldToCol.paymentMethod, PAYMENTS_PAYMENT_METHOD_COL_INDEX);
  assert.deepEqual(colMap.formulaColumns, [12]);

  const { writes } = buildPaymentSheetRowWrites(colMap, {
    id: 'sub_aya',
    userId: 'u2',
    userEmail: 'bob@example.com',
    fullName: '=Bob',
    planName: '3 Months',
    amount: 25000,
    currency: 'MMK',
    paymentMethod: 'ayapay',
    transactionId: 'AYA-111',
    paymentDate: '2026-12-31T18:00:00.000Z',
    status: 'verified',
    paymentVerified: true,
  });

  const methodWrite = writes.find((w) => w.colIndex === PAYMENTS_PAYMENT_METHOD_COL_INDEX);
  assert.equal(methodWrite?.value, 'AYA Pay');
  const dateWrite = writes.find((w) => w.colIndex === 1);
  assert.equal(dateWrite?.value, '2027-01-01');
  const nameWrite = writes.find((w) => w.colIndex === 3);
  assert.equal(nameWrite?.value, "'=Bob");
  // Formula column 12 MUST NEVER be written
  assert.equal(writes.some((w) => w.colIndex === 12), false);

  const revokedSub = {
    id: 'sub_rev',
    amount: 50000,
    paymentDate: '2027-01-01',
    status: 'cancelled',
    revocationStatus: 'revoked',
    paymentVerified: true,
  };
  assert.equal(mapPaymentSheetStatus(revokedSub), 'Revoked');
  assert.equal(isRevenueCountedPayment(revokedSub), false);

  const summary = computeIncomeSummaryByYangonDate([
    { id: 's1', amount: 10000, paymentDate: '2026-12-31T18:00:00.000Z', status: 'verified', paymentVerified: true },
    { id: 's2', amount: 50000, paymentDate: '2027-01-01', status: 'cancelled', revocationStatus: 'revoked', paymentVerified: true },
    { id: 's3', amount: 25000, paymentDate: '2080-03-10', status: 'verified', paymentVerified: true },
  ]);
  assert.equal(summary.yearly[2027].approvedCount, 1);
  assert.equal(summary.yearly[2027].totalRevenue, 10000);
  assert.equal(summary.yearly[2027].totalSubmissions, 2);
  assert.equal(summary.yearly[2080].totalRevenue, 25000);

  assert.equal(
    buildMembershipHistoryEventId('sub_1', 'Revocation', '20270101'),
    'evt_sub_1_revocation_20270101'
  );
});

// ── 6. Google Sheets API v4 Client Upsert & Formula Preservation ──────────

test('Google Sheets client updates existing rows without duplicates and protects formula columns', async () => {
  const sheetData = {
    Customers: [
      ['Firebase UID', 'Full Name', 'Email', 'Membership Status', 'Plan', 'Total Formula'],
      ['u_existing', 'Old Name', 'old@example.com', 'Active', '1 Month', '=ROW()'],
    ],
    Payments: [
      ['Payment ID', 'Customer ID', 'Customer Name', 'Email', 'Plan', 'Amount (MMK)', 'Payment Status', 'Payment Date', 'Approved Date', 'Payment Method'],
      ['sub_existing', 'u_existing', 'Old Name', 'old@example.com', '1 Month', 10000, 'Approved', '2026-06-01', '2026-06-02', 'KBZPay'],
    ],
    'Membership History': [
      ['Event ID', 'Event Date', 'Firebase UID', 'Email', 'Customer Name', 'Subscription ID', 'Event Type', 'Plan', 'New Status'],
      ['evt_existing', '2026-06-01 10:00:00', 'u_existing', 'old@example.com', 'Old Name', 'sub_existing', 'New Subscription', '1 Month', 'approved'],
    ],
  };

  const batchWrites = [];
  const mockFetch = async (url, init) => {
    const u = String(url);
    if (u.includes('fields=properties.title')) {
      return new Response(
        JSON.stringify({
          properties: { title: 'English Paradise Workbook' },
          sheets: [
            'Dashboard', 'Customers', 'Plans', 'Daily Income',
            'Monthly Summary', 'Yearly', 'Payments', 'Membership History',
          ].map((title) => ({ properties: { title } })),
        }),
        { status: 200 }
      );
    }
    if (u.includes('values:batchUpdate')) {
      const body = JSON.parse(init.body);
      batchWrites.push(...body.data);
      return new Response(JSON.stringify({ totalUpdatedCells: body.data.length }), { status: 200 });
    }
    const decoded = decodeURIComponent(u);
    const matchedTab = Object.keys(sheetData).find((t) => decoded.includes(`'${t}'`));
    if (matchedTab) {
      const rows = sheetData[matchedTab];
      // If requesting key column A2:A return col A values starting row 2
      if (decoded.includes('!A2:A')) {
        return new Response(
          JSON.stringify({ values: rows.slice(1).map((r) => [r[0]]) }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ values: rows }), { status: 200 });
    }
    return new Response(JSON.stringify({ values: [] }), { status: 200 });
  };

  const client = createGoogleSheetsClient('sheet_id', 'fake_token', mockFetch);
  const info = await inspectWorkbookStructure(client);
  assert.equal(info.missingTabs.length, 0);
  const paymentsMeta = info.tabs.find((t) => t.tabName === 'Payments');
  assert.equal(paymentsMeta.paymentsColumnJPreserved, true);
  assert.equal(paymentsMeta.paymentsColumnIPreserved, true);
  assert.equal(paymentsMeta.mappedFields?.approvalDate, 'I');
  assert.equal(paymentsMeta.mappedFields?.paymentMethod, 'J');

  // Update existing customer -> MUST target row 2 and skip formula column F!
  const custOutcome = await upsertCustomerToSheet(
    client,
    { uid: 'u_existing', displayName: 'New Name', email: 'new@example.com', membershipStatus: 'approved', activePlanName: '3 Months' },
    [],
    { now: new Date('2026-07-01T00:00:00.000Z') }
  );
  assert.equal(custOutcome, 'updated');
  assert.ok(batchWrites.every((w) => w.range.includes('!A2') || w.range.includes('!B2') || w.range.includes('!C2') || w.range.includes('!D2') || w.range.includes('!E2')));
  assert.equal(batchWrites.some((w) => w.range.includes('F2')), false);

  // Insert new payment -> targets row 3 and writes column J ('WavePay')
  batchWrites.length = 0;
  const payOutcome = await upsertPaymentToSheet(client, {
    id: 'sub_new',
    userId: 'u_new',
    userEmail: 'new@example.com',
    fullName: 'New User',
    planName: '1 Month',
    amount: 10000,
    currency: 'MMK',
    paymentMethod: 'wavepay',
    transactionId: 'WAVE-1',
    status: 'pending_verification',
  });
  assert.equal(payOutcome, 'created');
  const colJWrite = batchWrites.find((w) => w.range === "'Payments'!J3");
  assert.equal(colJWrite?.values?.[0]?.[0], 'WavePay');

  // Idempotent history event skip
  const skipped = await upsertMembershipHistoryEventToSheet(client, {
    eventId: 'evt_existing',
    userId: 'u_existing',
    subscriptionId: 'sub_existing',
    eventType: 'New Subscription',
    newStatus: 'approved',
  });
  assert.equal(skipped, 'skipped');
});

test('inspectWorkbookStructure reports false for both paymentsColumnJPreserved and deprecated alias when Payment Method is not in column J', async () => {
  const shiftedHeaders = [
    'Payment ID', 'Customer ID', 'Customer Name', 'Email', 'Plan', 'Amount (MMK)',
    'Payment Status', 'Payment Date', 'Payment Method', 'Approved Date',
  ];
  const mockFetch = async (url) => {
    const u = String(url);
    if (u.includes('fields=properties.title')) {
      return new Response(
        JSON.stringify({
          properties: { title: 'Shifted Workbook' },
          sheets: [
            'Dashboard', 'Customers', 'Plans', 'Daily Income',
            'Monthly Summary', 'Yearly', 'Payments', 'Membership History',
          ].map((title) => ({ properties: { title } })),
        }),
        { status: 200 }
      );
    }
    if (decodeURIComponent(u).includes("'Payments'")) {
      return new Response(JSON.stringify({ values: [shiftedHeaders] }), { status: 200 });
    }
    return new Response(JSON.stringify({ values: [] }), { status: 200 });
  };

  const client = createGoogleSheetsClient('sheet_id', 'fake_token', mockFetch);
  const info = await inspectWorkbookStructure(client);
  const paymentsMeta = info.tabs.find((t) => t.tabName === 'Payments');
  assert.equal(paymentsMeta.mappedFields?.paymentMethod, 'I');
  assert.equal(paymentsMeta.mappedFields?.approvalDate, 'J');
  assert.equal(paymentsMeta.paymentsColumnJPreserved, false);
  assert.equal(paymentsMeta.paymentsColumnIPreserved, false);
});

// ── 7. Outbox Retry/Backoff & Graceful Unconfigured Handling ───────────────

test('Outbox DO handles idempotent enqueue, exponential backoff retries, dead-letter, and manual retry', async () => {
  const env = createMockEnv();
  const {
    enqueueSheetsOutboxAtomic,
    claimSheetsOutboxBatch,
    failSheetsOutboxEvent,
    listSheetsOutboxStatus,
    retrySheetsOutboxEvents,
  } = await import('../worker/stateClient.ts');

  const first = await enqueueSheetsOutboxAtomic(env, {
    eventId: 'evt_outbox_1',
    entityType: 'subscription',
    entityId: 'sub_1',
    operation: 'upsert_payment',
    payload: { subscriptionId: 'sub_1' },
    maxAttempts: 2,
  });
  assert.equal(first.enqueued, true);

  // Duplicate enqueue updates payload without creating a second row
  const dup = await enqueueSheetsOutboxAtomic(env, {
    eventId: 'evt_outbox_1',
    entityType: 'subscription',
    entityId: 'sub_1',
    operation: 'upsert_payment',
    payload: { subscriptionId: 'sub_1', extra: true },
    maxAttempts: 2,
  });
  assert.equal(dup.enqueued, false);

  const claimed = await claimSheetsOutboxBatch(env, { limit: 5 });
  assert.equal(claimed.length, 1);

  const fail1 = await failSheetsOutboxEvent(env, { eventId: 'evt_outbox_1', error: 'HTTP 503' });
  assert.equal(fail1.status, 'retry');
  assert.equal(fail1.attempts, 1);
  assert.equal(fail1.backoffMs, 60_000);

  const fail2 = await failSheetsOutboxEvent(env, { eventId: 'evt_outbox_1', error: 'HTTP 503' });
  assert.equal(fail2.status, 'dead_letter');
  assert.equal(fail2.attempts, 2);

  const retryRes = await retrySheetsOutboxEvents(env, { retryAllFailed: true });
  assert.equal(retryRes.resetCount, 1);

  const status = await listSheetsOutboxStatus(env);
  assert.equal(status.counts.pending, 1);
  assert.equal(status.counts.dead_letter, 0);

  // Unconfigured Worker gracefully skips processing without throwing
  const skipped = await processDueSheetsOutbox(env);
  assert.equal(skipped.skipped, true);
});

// ── 8. Backfill Missing Secret & Cursor Pagination / Dry-Run ──────────────

test('Historical backfill refuses cleanly when GOOGLE_SHEETS_SERVICE_ACCOUNT_JSON is missing', async () => {
  const env = createMockEnv();
  await assert.rejects(
    () => runSheetsHistoricalBackfill(env, { firestoreToken: 'tok', dryRun: true }),
    /GOOGLE_SHEETS_SERVICE_ACCOUNT_JSON is not configured/
  );
});

test('Historical backfill cursor-paginates across multiple Firestore pages in dryRun mode without writing to Sheets', async () => {
  // Generate a temporary RSA keypair via Web Crypto so mintGoogleSheetsAccessToken runs cleanly
  const kp = await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify']
  );
  const pkcs8 = await crypto.subtle.exportKey('pkcs8', kp.privateKey);
  const b64 = Buffer.from(pkcs8).toString('base64').match(/.{1,64}/g).join('\n');
  const pem = `-----BEGIN PRIVATE KEY-----\n${b64}\n-----END PRIVATE KEY-----\n`;

  const env = createMockEnv({
    GOOGLE_SHEETS_SERVICE_ACCOUNT_JSON: JSON.stringify({
      client_email: 'sheets-bot@example.iam.gserviceaccount.com',
      private_key: pem,
    }),
  });

  const sheetsWriteCalls = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (u.includes('oauth2.googleapis.com/token')) {
      return new Response(JSON.stringify({ access_token: 'mock_sheets_tok', expires_in: 3600 }), { status: 200 });
    }
    if (u.includes('/users?')) {
      if (u.includes('pageToken=page2')) {
        return new Response(
          JSON.stringify({
            documents: [
              {
                name: 'projects/p/databases/d/documents/users/u2',
                fields: { uid: { stringValue: 'u2' }, email: { stringValue: 'u2@example.com' }, displayName: { stringValue: 'U2' } },
              },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify({
          documents: [
            {
              name: 'projects/p/databases/d/documents/users/u1',
              fields: { uid: { stringValue: 'u1' }, email: { stringValue: 'u1@example.com' }, displayName: { stringValue: 'U1' } },
            },
          ],
          nextPageToken: 'page2',
        }),
        { status: 200 }
      );
    }
    if (u.includes('/membershipSubscriptions?')) {
      return new Response(
        JSON.stringify({
          documents: [
            {
              name: 'projects/p/databases/d/documents/membershipSubscriptions/sub_1',
              fields: {
                id: { stringValue: 'sub_1' },
                userId: { stringValue: 'u1' },
                userEmail: { stringValue: 'u1@example.com' },
                planName: { stringValue: '1 Month' },
                amount: { integerValue: '10000' },
                currency: { stringValue: 'MMK' },
                paymentMethod: { stringValue: 'kbzpay' },
                status: { stringValue: 'verified' },
                paymentVerified: { booleanValue: true },
              },
            },
          ],
        }),
        { status: 200 }
      );
    }
    if (u.includes(':runQuery')) {
      return new Response(JSON.stringify([]), { status: 200 });
    }
    if (u.includes('values:batchUpdate')) {
      sheetsWriteCalls.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ totalUpdatedCells: 1 }), { status: 200 });
    }
    if (u.includes('sheets.googleapis.com')) {
      const dec = decodeURIComponent(u);
      if (dec.includes('!A2:A')) {
        return new Response(JSON.stringify({ values: [['u1']] }), { status: 200 });
      }
      if (dec.includes("'Customers'")) {
        return new Response(
          JSON.stringify({
            values: [['Firebase UID', 'Full Name', 'Email', 'Membership Status', 'Plan']],
          }),
          { status: 200 }
        );
      }
      if (dec.includes("'Payments'")) {
        return new Response(
          JSON.stringify({
            values: [['Subscription ID', 'Payment Date', 'Firebase UID', 'Customer Name', 'Email', 'Plan', 'Amount', 'Currency', 'Payment Method', 'Transaction ID', 'Status']],
          }),
          { status: 200 }
        );
      }
    }
    return origFetch(url, init);
  };

  try {
    const b1 = await runSheetsHistoricalBackfill(env, { firestoreToken: 'fs_tok', dryRun: true, resume: false, batchSize: 1 });
    assert.equal(b1.phase, 'users');
    assert.equal(b1.done, false);
    assert.equal(b1.nextPageToken, 'page2');
    assert.equal(b1.summary.toUpdate, 1);

    const b2 = await runSheetsHistoricalBackfill(env, { firestoreToken: 'fs_tok', dryRun: true, resume: true, batchSize: 1 });
    assert.equal(b2.phase, 'subscriptions');
    assert.equal(b2.done, false);
    assert.equal(b2.totals.processedUsers, 2);
    assert.equal(b2.summary.toCreate, 1);

    const b3 = await runSheetsHistoricalBackfill(env, { firestoreToken: 'fs_tok', dryRun: true, resume: true, batchSize: 1 });
    assert.equal(b3.phase, 'done');
    assert.equal(b3.done, true);
    assert.equal(b3.totals.processedSubscriptions, 1);
    assert.equal(sheetsWriteCalls.length, 0, 'dryRun must never write to Google Sheets');
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('Worker /api/admin/sheets/* routes reject unauthenticated callers with 401', async () => {
  const { default: worker } = await import('../worker/index.ts');
  const env = createMockEnv();
  for (const [method, path] of [
    ['GET', '/api/admin/sheets/status'],
    ['GET', '/api/admin/sheets/inspect'],
    ['POST', '/api/admin/sheets/sync'],
    ['POST', '/api/admin/sheets/backfill'],
  ]) {
    const res = await worker.fetch(new Request(`https://english-paradise-api.tzhplayer6.workers.dev${path}`, { method }), env, { waitUntil() {} });
    assert.equal(res.status, 401, `${method} ${path} must return 401 without auth`);
  }
});

test('Google Sheets config defaults match wrangler.jsonc, expose zero-secret client_email, and preserve HTTP 403 error details', async () => {
  const { readFileSync } = await import('node:fs');
  const {
    createGoogleSheetsClient,
    inspectGoogleSheetsConfig,
    SheetsApiError,
  } = await import('../worker/googleSheets.ts');
  const {
    DEFAULT_GOOGLE_SHEETS_SPREADSHEET_ID,
    GOOGLE_SHEETS_API_SCOPE,
  } = await import('../src/utils/googleSheetsMapping.ts');

  const wranglerRaw = readFileSync('wrangler.jsonc', 'utf8');
  const stripped = wranglerRaw.replace(/^\s*\/\/.*$/gm, '');
  const wranglerCfg = JSON.parse(stripped);
  assert.equal(
    DEFAULT_GOOGLE_SHEETS_SPREADSHEET_ID,
    wranglerCfg.vars.GOOGLE_SHEETS_SPREADSHEET_ID
  );
  assert.equal(
    DEFAULT_GOOGLE_SHEETS_SPREADSHEET_ID,
    '12IZEyEtGIAGuUL1bVbJRptMuVpfDOfwJoKHZK6QeNrU'
  );

  const fakePrivateKey = '-----BEGIN PRIVATE KEY-----\nNEVER_EXPOSE_THIS\n-----END PRIVATE KEY-----';
  const cfg = inspectGoogleSheetsConfig({
    GOOGLE_SHEETS_SERVICE_ACCOUNT_JSON: JSON.stringify({
      client_email: ' sheets-bot@demo-project.iam.gserviceaccount.com ',
      project_id: 'demo-project',
      private_key_id: 'SHOULD_NOT_APPEAR',
      private_key: fakePrivateKey,
    }),
  });
  assert.equal(cfg.configured, true);
  assert.equal(cfg.spreadsheetId, '12IZEyEtGIAGuUL1bVbJRptMuVpfDOfwJoKHZK6QeNrU');
  assert.equal(cfg.spreadsheetIdSource, 'default');
  assert.equal(cfg.serviceAccountEmail, 'sheets-bot@demo-project.iam.gserviceaccount.com');
  assert.equal(cfg.projectId, 'demo-project');
  assert.equal(cfg.scope, GOOGLE_SHEETS_API_SCOPE);
  assert.equal(JSON.stringify(cfg).includes('NEVER_EXPOSE_THIS'), false);
  assert.equal(JSON.stringify(cfg).includes('SHOULD_NOT_APPEAR'), false);

  const client = createGoogleSheetsClient(
    '12IZEyEtGIAGuUL1bVbJRptMuVpfDOfwJoKHZK6QeNrU',
    'fake-token',
    async () =>
      new Response(
        JSON.stringify({
          error: {
            code: 403,
            status: 'PERMISSION_DENIED',
            message: 'The caller does not have permission to access this spreadsheet resource.',
            details: [
              {
                '@type': 'type.googleapis.com/google.rpc.ErrorInfo',
                reason: 'ACCESS_DENIED_TEST_REASON',
              },
            ],
          },
        }),
        { status: 403, headers: { 'Content-Type': 'application/json' } }
      )
  );
  await assert.rejects(
    () => client.getSpreadsheetMeta(),
    (err) => {
      assert.ok(err instanceof SheetsApiError);
      assert.equal(err.status, 403);
      assert.match(err.message, /PERMISSION_DENIED/);
      assert.match(err.message, /reason=ACCESS_DENIED_TEST_REASON/);
      assert.match(err.message, /The caller does not have permission/);
      return true;
    }
  );
});

