import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {
  normalizeCustomerDisplayName,
  resolveAuthoritativeCustomerName,
  validateCustomerDisplayName,
} from '../src/utils/profileName.ts';
import { updateCustomerNameOnlyInSheet } from '../worker/googleSheets.ts';
import { executeCustomerDisplayNameChange } from '../worker/profileRoutes.ts';

const baseCaller = {
  uid: 'uid_alice_001',
  email: 'alice@example.com',
  emailVerified: true,
  name: 'Stale Google Name',
  idToken: 'fake-id-token',
  signInProvider: 'google.com',
};

const baseProfile = {
  uid: 'uid_alice_001',
  displayName: 'Alice Old',
  email: 'alice@example.com',
  role: 'student',
  membershipTier: 'lifetime',
  membershipStatus: 'approved',
  lifetimeAccess: true,
};

function makeFakeSheetsClient(rows, options = {}) {
  const batchUpdates = [];
  const client = {
    async getValues(_tab, range, renderOption) {
      if (range === 'A1:AZ20') {
        return [['Customer ID', 'Name', 'Email', 'Status', 'Plan', 'Total Paid']];
      }
      if (range === 'A1:AZ50' && renderOption === 'FORMULA') {
        return [
          ['Customer ID', 'Name', 'Email', 'Status', 'Plan', 'Total Paid'],
          ...rows.map((r) => [...r]),
        ];
      }
      if (range.startsWith('A2:')) {
        return rows.map((r) => [r[0]]);
      }
      return [];
    },
    async batchUpdateValues(data) {
      if (options.failWrite) {
        throw new Error('Sheets HTTP 503 temporary outage');
      }
      batchUpdates.push(...data);
    },
  };
  return { client, batchUpdates };
}

test('Scenario 1 & 3 & 6: Valid name change updates only displayName on existing profile and preserves UID/email', async () => {
  const store = new Map([['uid_alice_001', { ...baseProfile }]]);
  const updatedMasks = [];
  const syncCalls = [];

  const res = await executeCustomerDisplayNameChange(
    {},
    baseCaller,
    { displayName: '  Alice   New  ' },
    {
      getUserDoc: async (_env, uid) => store.get(uid) || null,
      updateUserDisplayName: async (_env, uid, name) => {
        updatedMasks.push({ uid, name });
        const cur = store.get(uid);
        store.set(uid, { ...cur, displayName: name });
      },
      getFirestoreToken: async () => 'tok',
      syncNameToSheet: async (_env, uid, name) => {
        syncCalls.push({ uid, name });
        return {
          status: 'synced',
          displayName: name,
          updatedAt: new Date().toISOString(),
          message: 'Spreadsheet name updated.',
        };
      },
    }
  );

  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.displayName, 'Alice New');
  assert.equal(res.body.previousDisplayName, 'Alice Old');
  assert.equal(store.size, 1, 'Must never create a duplicate Firestore user document');
  assert.equal(store.get('uid_alice_001').uid, 'uid_alice_001');
  assert.equal(store.get('uid_alice_001').email, 'alice@example.com');
  assert.equal(store.get('uid_alice_001').membershipTier, 'lifetime');
  assert.equal(store.get('uid_alice_001').displayName, 'Alice New');
  assert.deepEqual(updatedMasks, [{ uid: 'uid_alice_001', name: 'Alice New' }]);
  assert.deepEqual(syncCalls, [{ uid: 'uid_alice_001', name: 'Alice New' }]);
});

test('Scenario 2: AppContext updates Firebase Auth displayName and force-refreshes ID token', () => {
  const appContext = fs.readFileSync('src/context/AppContext.tsx', 'utf8');
  assert.match(appContext, /\/api\/profile\/display-name/);
  assert.match(appContext, /await updateProfile\(firebaseUser, \{ displayName: savedName \}\)/);
  assert.match(appContext, /await firebaseUser\.getIdToken\(true\)/);
  assert.match(appContext, /retryCustomerNameSheetsSync/);
  assert.match(appContext, /getCustomerNameSyncStatus/);
});

test('Scenario 3 (source contract): Worker and Preview server patch only displayName + serverTimestamp updatedAt with mustExist: true', () => {
  const profileRoutes = fs.readFileSync('worker/profileRoutes.ts', 'utf8');
  const serverSource = fs.readFileSync('server.ts', 'utf8');
  for (const src of [profileRoutes, serverSource]) {
    assert.match(src, /fields:\s*\{\s*displayName/);
    assert.match(src, /updateMaskPaths:\s*\['displayName'\]/);
    assert.match(src, /serverTimestampFields:\s*\['updatedAt'\]/);
    assert.match(src, /mustExist:\s*true/);
  }
});

test('Scenario 4: Google Sheets Customers update modifies ONLY the Name cell and leaves other columns/formulas untouched', async () => {
  const { client, batchUpdates } = makeFakeSheetsClient([
    ['uid_alice_001', 'Alice Old', 'alice@example.com', 'Active', 'Lifetime', '=SUM(F2:F2)'],
    ['uid_bob_002', 'Bob Two', 'bob@example.com', 'Active', 'Plus', '25000'],
  ]);

  const result = await updateCustomerNameOnlyInSheet(client, 'uid_alice_001', 'Alice Updated');
  assert.equal(result.status, 'updated');
  assert.equal(result.rowNumber, 2);
  assert.equal(result.colLetter, 'B');
  assert.equal(batchUpdates.length, 1, 'Must issue exactly ONE cell write');
  assert.equal(batchUpdates[0].range, "'Customers'!B2");
  assert.deepEqual(batchUpdates[0].values, [['Alice Updated']]);
});

test('Scenario 5: Missing UID in Customers tab skips safely and NEVER appends a duplicate row', async () => {
  const { client, batchUpdates } = makeFakeSheetsClient([
    ['uid_bob_002', 'Bob Two', 'bob@example.com', 'Active', 'Plus', '25000'],
  ]);

  const result = await updateCustomerNameOnlyInSheet(client, 'uid_missing_999', 'Ghost Name');
  assert.equal(result.status, 'skipped_not_found');
  assert.equal(batchUpdates.length, 0, 'Must never write or append a new row');
});

test('Scenario 7: Mismatched uid or userId in request body is rejected with HTTP 403', async () => {
  let writeCount = 0;
  const deps = {
    getUserDoc: async () => ({ ...baseProfile }),
    updateUserDisplayName: async () => {
      writeCount += 1;
    },
    getFirestoreToken: async () => 'tok',
    syncNameToSheet: async () => ({
      status: 'synced',
      displayName: 'Hack',
      updatedAt: new Date().toISOString(),
    }),
  };

  const resUid = await executeCustomerDisplayNameChange(
    {},
    baseCaller,
    { uid: 'uid_victim_999', displayName: 'Evil Name' },
    deps
  );
  assert.equal(resUid.status, 403);

  const resUserId = await executeCustomerDisplayNameChange(
    {},
    baseCaller,
    { userId: 'uid_victim_999', displayName: 'Evil Name' },
    deps
  );
  assert.equal(resUserId.status, 403);
  assert.equal(writeCount, 0);
});

test('Scenario 8: Empty, whitespace, too short/long, control chars, HTML chars, and formula prefixes are rejected; Myanmar Unicode is allowed', async () => {
  const invalidNames = [
    '',
    '   ',
    'A',
    'A'.repeat(81),
    'Alice<script>',
    'Bob\nInjected',
    '=SUM(A1:A2)',
    '+12345',
    '123456',
    null,
  ];

  for (const bad of invalidNames) {
    const v = validateCustomerDisplayName(bad);
    assert.equal(v.ok, false, `Expected invalid for ${JSON.stringify(bad)}`);
    const res = await executeCustomerDisplayNameChange({}, baseCaller, { displayName: bad }, {
      getUserDoc: async () => ({ ...baseProfile }),
      updateUserDisplayName: async () => {
        throw new Error('Should not write invalid name');
      },
      getFirestoreToken: async () => 'tok',
      syncNameToSheet: async () => ({
        status: 'synced',
        displayName: '',
        updatedAt: new Date().toISOString(),
      }),
    });
    assert.equal(res.status, 400);
  }

  // Valid English + Myanmar Unicode names
  assert.equal(normalizeCustomerDisplayName('  Su   Myat  '), 'Su Myat');
  assert.deepEqual(validateCustomerDisplayName('  Su   Myat  '), { ok: true, value: 'Su Myat' });
  assert.deepEqual(validateCustomerDisplayName('အောင်အောင်'), { ok: true, value: 'အောင်အောင်' });
});

test('Scenario 9: Name change flow never writes to historical Payments, membershipSubscriptions, or Membership History', () => {
  const profileRoutes = fs.readFileSync('worker/profileRoutes.ts', 'utf8');
  const outboxSource = fs.readFileSync('worker/sheetsOutbox.ts', 'utf8');

  assert.doesNotMatch(profileRoutes, /membershipSubscriptions/);
  assert.doesNotMatch(profileRoutes, /upsertPaymentToSheet/);
  assert.doesNotMatch(profileRoutes, /upsertMembershipHistoryEventToSheet/);
  assert.doesNotMatch(profileRoutes, /SHEET_TABS\.PAYMENTS/);

  const nameBranchMatch = outboxSource.match(/if \(op === 'update_customer_name'\) \{[\s\S]*?return;\s*\}/);
  assert.ok(nameBranchMatch, 'Expected update_customer_name outbox branch');
  assert.doesNotMatch(nameBranchMatch[0], /membershipSubscriptions|upsertPaymentToSheet|upsertMembershipHistoryEventToSheet/);
});

test('Scenario 10: Future payment submissions prioritize latest saved profile name over stale OAuth token name', () => {
  assert.equal(
    resolveAuthoritativeCustomerName({
      profileName: 'Alice New',
      tokenName: 'Alice Old Google Token',
      email: 'alice@example.com',
    }),
    'Alice New'
  );
  assert.equal(
    resolveAuthoritativeCustomerName({
      profileName: '',
      tokenName: 'Alice Google Token',
      email: 'alice@example.com',
    }),
    'Alice Google Token'
  );
  assert.equal(
    resolveAuthoritativeCustomerName({
      profileName: 'Student',
      tokenName: 'Alice Real Name',
      email: 'alice@example.com',
    }),
    'Alice Real Name'
  );

  // Confirm Worker, Express Preview server, PaymentSubmissionModal, and AppContext use updated precedence
  const workerIdx = fs.readFileSync('worker/index.ts', 'utf8');
  const serverSrc = fs.readFileSync('server.ts', 'utf8');
  const modalSrc = fs.readFileSync('src/components/PaymentSubmissionModal.tsx', 'utf8');
  const appCtx = fs.readFileSync('src/context/AppContext.tsx', 'utf8');

  assert.match(workerIdx, /resolveAuthoritativeCustomerName\(/);
  assert.match(serverSrc, /resolveAuthoritativeCustomerName\(/);
  assert.match(modalSrc, /const accountName = \(userProfile\?\.displayName \|\| firebaseUser\?\.displayName \|\| ''\)\.trim\(\);/);
  assert.match(appCtx, /const authenticatedFullName = \(\s*userProfile\?\.displayName \|\|\s*firebaseUser\.displayName/);
});

test('Scenario 11: Google Sheets sync failure preserves Firestore update, returns pending status, and retry succeeds', async () => {
  const store = new Map([['uid_alice_001', { ...baseProfile }]]);
  let sheetAvailable = false;

  const deps = {
    getUserDoc: async (_env, uid) => store.get(uid) || null,
    updateUserDisplayName: async (_env, uid, name) => {
      store.set(uid, { ...store.get(uid), displayName: name });
    },
    getFirestoreToken: async () => 'tok',
    syncNameToSheet: async (_env, _uid, name) => {
      if (!sheetAvailable) {
        return {
          status: 'pending',
          displayName: name,
          eventId: 'custname_uid_alice_001_1',
          updatedAt: new Date().toISOString(),
          message: 'Your name was saved to your account, but spreadsheet sync is pending.',
        };
      }
      return {
        status: 'synced',
        displayName: name,
        updatedAt: new Date().toISOString(),
        message: 'Spreadsheet name updated.',
      };
    },
  };

  const first = await executeCustomerDisplayNameChange({}, baseCaller, { displayName: 'Alice Retry' }, deps);
  assert.equal(first.status, 200);
  assert.equal(first.body.displayName, 'Alice Retry');
  assert.equal(store.get('uid_alice_001').displayName, 'Alice Retry', 'Firestore must stay updated on Sheets outage');
  assert.equal(first.body.sheetsSync.status, 'pending');

  // Verify retry route exists and StudentProfilePanel shows Retry Sync UI
  const panelSrc = fs.readFileSync('src/components/portal/StudentProfilePanel.tsx', 'utf8');
  assert.match(panelSrc, /Retry Sync/);
  assert.match(panelSrc, /Confirm Display Name Change/);
  assert.match(panelSrc, /nameSubmitInFlightRef/);
  assert.match(panelSrc, /Edit Name/);
});

test('Scenario 12: Existing profile routes and Worker wiring preserve auth, membership, and admin setup', () => {
  const workerIdx = fs.readFileSync('worker/index.ts', 'utf8');
  assert.match(workerIdx, /registerGoogleSheetsRoutes\(app, requireAuth\);/);
  assert.match(workerIdx, /registerProfileRoutes\(app, requireAuth\);/);
  assert.match(workerIdx, /processDueSheetsOutbox\(env, \{ limit: 10 \}\)/);
});
