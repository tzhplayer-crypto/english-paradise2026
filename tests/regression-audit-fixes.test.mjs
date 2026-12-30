import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const read = (rel) => fs.readFileSync(rel, 'utf8');

test('AdminGoogleSheetsCard resolves API URL, sends Bearer + device session headers, and guards non-JSON responses', () => {
  const src = read('src/components/admin/AdminGoogleSheetsCard.tsx');
  assert.ok(src.includes("import { useApp } from '../../context/AppContext'"), 'Must read auth state from AppContext');
  assert.ok(src.includes('resolveApiUrl('), 'Every Sheets API request must go through resolveApiUrl');
  assert.ok(src.includes('Authorization: `Bearer ${token}`'), 'Must send Firebase Bearer token on all admin Sheets routes');
  assert.ok(src.includes('getDeviceSessionHeaders(firebaseUser.uid)'), 'Must send X-Device-Session-Id header');
  assert.ok(src.includes("contentType.includes('application/json')"), 'Must reject HTML/non-JSON responses cleanly');
  assert.ok(src.includes('if (!isAdmin || !firebaseUser) return null;'), 'Must never render for non-admins');
  assert.ok(src.includes("resolveApiUrl('/api/admin/sheets/status')"));
  assert.ok(src.includes("resolveApiUrl('/api/admin/sheets/inspect')"));
  assert.ok(src.includes("resolveApiUrl('/api/admin/sheets/sync')"));
  assert.ok(src.includes("resolveApiUrl('/api/admin/sheets/backfill')"));
});

test('AdminDashboardPage mounts AdminGoogleSheetsCard on both Integrations and Settings tabs', () => {
  const dash = read('src/pages/AdminDashboardPage.tsx');
  const intStart = dash.indexOf("{tab === 'integrations' && isAdmin && (");
  const intEnd = dash.indexOf("{/* TAB: WEBSITE SECTIONS MANAGER */}", intStart);
  assert.ok(intStart > 0 && intEnd > intStart, 'Integrations tab block must exist');
  const intBlock = dash.slice(intStart, intEnd);
  assert.ok(intBlock.includes('<AdminIntegrationsStatusPanel />'));
  assert.ok(intBlock.includes('<AdminGoogleSheetsCard onToast={showToast} />'), 'Integrations tab must render AdminGoogleSheetsCard');

  const settingsStart = dash.indexOf("{tab === 'settings' && isAdmin && (");
  const settingsEnd = dash.indexOf("{/* TAB: ANNOUNCEMENTS & STUDENT NOTIFICATIONS */}", settingsStart);
  assert.ok(settingsStart > 0 && settingsEnd > settingsStart, 'Settings tab block must exist');
  const settingsBlock = dash.slice(settingsStart, settingsEnd);
  assert.ok(settingsBlock.includes('<AdminIntegrationsStatusPanel />'));
  assert.ok(settingsBlock.includes('<AdminGoogleSheetsCard onToast={showToast} />'), 'Settings tab must render AdminGoogleSheetsCard');
});

test('Student Portal Profile renders ManageDevicesSection unconditionally for signed-in users with EN/MY translations', () => {
  const portal = read('src/pages/StudentPortalPage.tsx');
  assert.ok(portal.includes("{tab === 'profile' && <StudentProfilePanel />}"));

  const profile = read('src/components/portal/StudentProfilePanel.tsx');
  assert.ok(profile.includes('<ManageDevicesSection />'));

  const devices = read('src/components/portal/ManageDevicesSection.tsx');
  assert.ok(devices.includes('fetchActiveDeviceSessions()'));
  assert.ok(devices.includes('revokeDeviceSessionRemote(target.deviceSessionId)'));

  const en = read('src/i18n/en.ts');
  const my = read('src/i18n/my.ts');
  for (const key of [
    'devices.sectionTitle',
    'devices.sectionSubtitle',
    'devices.currentBadge',
    'devices.signOutBtn',
    'devices.confirmTitle',
    'devices.confirmBody',
    'devices.confirmBtn',
    'devices.cancelBtn',
  ]) {
    assert.ok(en.includes(`'${key}':`), `Missing EN key: ${key}`);
    assert.ok(my.includes(`'${key}':`), `Missing MY key: ${key}`);
  }
});

test('CFO auto-decision exposes userId so Telegram extensions and auto-approvals sync Customers tab', () => {
  const cfo = read('server/cfoAutoApproval.ts');
  assert.ok(cfo.includes('userId?: string;'), 'CfoAutoDecisionResult must include optional userId');
  assert.ok(cfo.includes('userId: targetUserId,'), 'Telegram extension return must include userId');
  assert.ok(cfo.includes('userId: loadedSubDoc.userId,'), 'Web app auto-approval return must include userId');

  const workerIdx = read('worker/index.ts');
  const start = workerIdx.indexOf('if (result.approved) {');
  const block = workerIdx.slice(start, start + 500);
  assert.ok(block.includes('userId: result.userId,'), 'Worker must forward result.userId to enqueueSheetsSubscriptionSync');
});

test('Manual approval duplicate check and revoke subscription recalculation fail closed (503) on Firestore errors', () => {
  const workerIdx = read('worker/index.ts');
  assert.ok(
    workerIdx.includes("code: 'DUPLICATE_CHECK_UNAVAILABLE'"),
    'Manual approval must return 503 when all global duplicate queries fail'
  );
  assert.ok(
    workerIdx.includes('if (normMatches === null && exactMatches === null && refMatches === null)'),
    'Manual approval must distinguish query failure (null) from empty result ([])'
  );
  assert.ok(
    workerIdx.includes("code: 'MEMBERSHIP_RECALC_UNAVAILABLE'"),
    'Revocation must return 503 when remainingSubscriptions query fails instead of wiping other valid plans'
  );
});

test('Google Sheets loadTabIndex avoids fixed 5000-row cap and API Worker CI watches shared src/utils modules', () => {
  const sheets = read('worker/googleSheets.ts');
  assert.ok(!sheets.includes(':${keyColLetter}5000'), 'Must not cap key column scan at row 5000');
  assert.ok(sheets.includes('`${keyColLetter}${startDataRow}:${keyColLetter}`'), 'Must use open-ended key column range');

  const wf = read('.github/workflows/deploy-api-worker.yml');
  for (const p of [
    'src/utils/membershipExpiry.ts',
    'src/utils/membershipRecalc.ts',
    'src/utils/yangonTime.ts',
    'src/utils/googleSheetsMapping.ts',
    'src/utils/paymentMethods.ts',
  ]) {
    assert.ok(wf.includes(p), `deploy-api-worker.yml must trigger on changes to ${p}`);
  }
});
