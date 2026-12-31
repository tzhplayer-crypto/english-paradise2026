import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const rulesSource = fs.readFileSync('firestore.rules', 'utf8');
const appContextSource = fs.readFileSync('src/context/AppContext.tsx', 'utf8');
const deviceRoutesSource = fs.readFileSync('worker/deviceSessionRoutes.ts', 'utf8');
const deviceClientSource = fs.readFileSync('src/utils/deviceSessionClient.ts', 'utf8');

const ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;
const SESSION_RE = /^[a-zA-Z0-9_-]{16,96}$/;
const ALLOWED_WS_KEYS = new Set([
  'id',
  'lessonId',
  'lessonTitle',
  'studentId',
  'userId',
  'studentName',
  'studentEmail',
  'writingType',
  'promptTitle',
  'content',
  'wordCount',
  'attachmentUrl',
  'attachmentFilename',
  'attachmentMimeType',
  'attachmentSizeBytes',
  'attachmentStorageProvider',
  'status',
  'teacherFeedback',
  'overallScore',
  'rubricScores',
  'reviewedBy',
  'createdAt',
  'updatedAt',
]);
const REQUIRED_WS_KEYS = [
  'id',
  'lessonId',
  'lessonTitle',
  'studentId',
  'studentName',
  'studentEmail',
  'writingType',
  'promptTitle',
  'content',
  'wordCount',
  'status',
  'createdAt',
  'updatedAt',
];
const STUDENT_EDITABLE_KEYS = new Set([
  'content',
  'wordCount',
  'attachmentUrl',
  'attachmentFilename',
  'attachmentMimeType',
  'attachmentSizeBytes',
  'attachmentStorageProvider',
  'status',
  'updatedAt',
]);
const ALLOWED_PROVIDERS = new Set(['imagekit', 'cloudflare-r2', 'server-private']);
const REQUEST_TIME = '2026-12-31T00:00:00.000Z';

function hasActiveDeviceSession(auth, deviceSessions) {
  if (!auth) return false;
  const sid = auth.token?.deviceSessionId;
  if (typeof sid !== 'string' || !SESSION_RE.test(sid)) return false;
  const doc = deviceSessions.get(sid);
  return Boolean(doc && doc.userId === auth.uid && doc.status === 'active');
}

function isTeacher(auth, teachers, deviceSessions) {
  if (!hasActiveDeviceSession(auth, deviceSessions)) return false;
  const isAdmin =
    typeof auth.token?.email === 'string' &&
    auth.token.email.toLowerCase() === 'tzhplayer6@gmail.com' &&
    auth.token.email_verified === true &&
    (auth.token.firebase?.sign_in_provider === 'google.com' ||
      (auth.token.firebase?.sign_in_provider === 'custom' &&
        auth.token.deviceAuthProvider === 'google.com'));
  return isAdmin || (auth.token?.email_verified === true && teachers.has(auth.uid));
}

function isValidWritingSubmission(data) {
  const keys = Object.keys(data);
  if (!REQUIRED_WS_KEYS.every((k) => k in data)) return false;
  if (!keys.every((k) => ALLOWED_WS_KEYS.has(k))) return false;
  if (typeof data.id !== 'string' || !ID_RE.test(data.id)) return false;
  if (typeof data.lessonId !== 'string' || !ID_RE.test(data.lessonId)) return false;
  if (typeof data.lessonTitle !== 'string' || data.lessonTitle.length < 1 || data.lessonTitle.length > 200) return false;
  if (typeof data.studentId !== 'string' || !ID_RE.test(data.studentId)) return false;
  if ('userId' in data && (typeof data.userId !== 'string' || !ID_RE.test(data.userId) || data.userId !== data.studentId)) return false;
  if (typeof data.studentName !== 'string' || data.studentName.length < 1 || data.studentName.length > 120) return false;
  if (typeof data.studentEmail !== 'string' || data.studentEmail.length < 3 || data.studentEmail.length > 200) return false;
  if (typeof data.writingType !== 'string' || data.writingType.length < 1 || data.writingType.length > 80) return false;
  if (typeof data.promptTitle !== 'string' || data.promptTitle.length < 1 || data.promptTitle.length > 240) return false;
  if (typeof data.content !== 'string' || data.content.length < 1 || data.content.length > 20000) return false;
  if (typeof data.wordCount !== 'number' || data.wordCount < 0 || data.wordCount > 20000) return false;
  if ('attachmentUrl' in data && (typeof data.attachmentUrl !== 'string' || data.attachmentUrl.length > 1000)) return false;
  if ('attachmentFilename' in data && (typeof data.attachmentFilename !== 'string' || data.attachmentFilename.length > 255)) return false;
  if ('attachmentMimeType' in data && (typeof data.attachmentMimeType !== 'string' || data.attachmentMimeType.length > 120)) return false;
  if ('attachmentSizeBytes' in data && (typeof data.attachmentSizeBytes !== 'number' || data.attachmentSizeBytes < 0 || data.attachmentSizeBytes > 26214400)) return false;
  if ('attachmentStorageProvider' in data && !ALLOWED_PROVIDERS.has(data.attachmentStorageProvider)) return false;
  if (!['draft', 'submitted', 'reviewed', 'needs_revision'].includes(data.status)) return false;
  if ('teacherFeedback' in data && (typeof data.teacherFeedback !== 'string' || data.teacherFeedback.length > 5000)) return false;
  if ('overallScore' in data && (typeof data.overallScore !== 'number' || data.overallScore < 0 || data.overallScore > 100)) return false;
  if ('rubricScores' in data && (typeof data.rubricScores !== 'object' || data.rubricScores === null || Array.isArray(data.rubricScores))) return false;
  if ('reviewedBy' in data && (typeof data.reviewedBy !== 'string' || data.reviewedBy.length > 120)) return false;
  return typeof data.createdAt === 'string' && typeof data.updatedAt === 'string';
}

function evalCreateWritingSubmission(submissionId, incoming, auth, ctx) {
  return (
    ID_RE.test(submissionId) &&
    hasActiveDeviceSession(auth, ctx.deviceSessions) &&
    isValidWritingSubmission(incoming) &&
    incoming.id === submissionId &&
    incoming.studentId === auth.uid &&
    (!('userId' in incoming) || incoming.userId === auth.uid) &&
    ['draft', 'submitted'].includes(incoming.status) &&
    !('teacherFeedback' in incoming) &&
    !('overallScore' in incoming) &&
    !('rubricScores' in incoming) &&
    !('reviewedBy' in incoming) &&
    incoming.createdAt === REQUEST_TIME &&
    incoming.updatedAt === REQUEST_TIME
  );
}

function evalUpdateWritingSubmission(submissionId, existing, incoming, auth, ctx) {
  if (
    !ID_RE.test(submissionId) ||
    !hasActiveDeviceSession(auth, ctx.deviceSessions) ||
    !isValidWritingSubmission(incoming) ||
    incoming.id !== existing.id ||
    incoming.studentId !== existing.studentId ||
    ('userId' in existing && (!('userId' in incoming) || incoming.userId !== existing.userId)) ||
    incoming.createdAt !== existing.createdAt ||
    incoming.updatedAt !== REQUEST_TIME
  ) {
    return false;
  }
  if (isTeacher(auth, ctx.teachers, ctx.deviceSessions)) return true;
  const changedKeys = Array.from(new Set([...Object.keys(existing), ...Object.keys(incoming)])).filter(
    (k) => existing[k] !== incoming[k]
  );
  return (
    existing.studentId === auth.uid &&
    ['draft', 'needs_revision'].includes(existing.status) &&
    ['draft', 'submitted'].includes(incoming.status) &&
    changedKeys.every((k) => STUDENT_EDITABLE_KEYS.has(k))
  );
}

const STUDENT_SID = 'ds_student_active_0001';
const TEACHER_SID = 'ds_teacher_active_0002';
const OTHER_SID = 'ds_other_active_000003';
const ctx = {
  deviceSessions: new Map([
    [STUDENT_SID, { userId: 'dfr0CSYG1gZUGzBFIBrmBq36nnb2', status: 'active' }],
    [OTHER_SID, { userId: 'uid_other_student_999', status: 'active' }],
    [TEACHER_SID, { userId: 'uid_teacher_001', status: 'active' }],
  ]),
  teachers: new Set(['uid_teacher_001']),
};

const studentAuth = {
  uid: 'dfr0CSYG1gZUGzBFIBrmBq36nnb2',
  token: {
    email: 'smartitmobile7@gmail.com',
    email_verified: true,
    deviceSessionId: STUDENT_SID,
    firebase: { sign_in_provider: 'custom' },
    deviceAuthProvider: 'google.com',
  },
};

const teacherAuth = {
  uid: 'uid_teacher_001',
  token: {
    email: 'teacher@example.com',
    email_verified: true,
    deviceSessionId: TEACHER_SID,
    firebase: { sign_in_provider: 'google.com' },
  },
};

function makeValidPayload(overrides = {}) {
  return {
    id: 'ws_dfr0CSYG_1798706645704_nxpd',
    lessonId: 'lesson_writing_01',
    lessonTitle: 'Opinion Essay Basics',
    studentId: 'dfr0CSYG1gZUGzBFIBrmBq36nnb2',
    userId: 'dfr0CSYG1gZUGzBFIBrmBq36nnb2',
    studentName: 'Smart IT',
    studentEmail: 'smartitmobile7@gmail.com',
    writingType: 'essay',
    promptTitle: 'Technology in Daily Life',
    content: 'Technology helps learners practice English every day.',
    wordCount: 7,
    status: 'submitted',
    createdAt: REQUEST_TIME,
    updatedAt: REQUEST_TIME,
    ...overrides,
  };
}

test('firestore.rules writingSubmissions contract contains ownership, id match, device session, and teacher protections', () => {
  const start = rulesSource.indexOf('match /writingSubmissions/{submissionId}');
  assert.ok(start > 0);
  const block = rulesSource.slice(start, start + 2400);
  assert.match(block, /allow create:[\s\S]*?isSignedIn\(\)/);
  assert.match(block, /&& incoming\(\)\.id == submissionId/);
  assert.match(block, /&& incoming\(\)\.studentId == request\.auth\.uid/);
  assert.match(block, /&& \(!\('userId' in incoming\(\)\) \|\| incoming\(\)\.userId == request\.auth\.uid\)/);
  assert.match(block, /allow delete: if isValidId\(submissionId\) && isAdmin\(\);/);
  assert.doesNotMatch(rulesSource, /match \/writingSubmissions\/\{submissionId\}[\s\S]*?allow write:\s*if true/);
});

test('1. Valid student submission with active device session: ALLOWED', () => {
  const doc = makeValidPayload();
  assert.equal(evalCreateWritingSubmission(doc.id, doc, studentAuth, ctx), true);
  // Also allowed with valid ImageKit attachment metadata
  const withAttachment = makeValidPayload({
    attachmentUrl: '/api/private/writing-attachments/ik-12345',
    attachmentFilename: 'essay.pdf',
    attachmentMimeType: 'application/pdf',
    attachmentSizeBytes: 120000,
    attachmentStorageProvider: 'imagekit',
  });
  assert.equal(evalCreateWritingSubmission(withAttachment.id, withAttachment, studentAuth, ctx), true);
});

test('2. Unauthenticated submission or missing deviceSessionId claim: DENIED', () => {
  const doc = makeValidPayload();
  assert.equal(evalCreateWritingSubmission(doc.id, doc, null, ctx), false);
  const rawGoogleNoClaim = {
    uid: 'dfr0CSYG1gZUGzBFIBrmBq36nnb2',
    token: {
      email: 'smartitmobile7@gmail.com',
      email_verified: true,
      firebase: { sign_in_provider: 'google.com' },
    },
  };
  assert.equal(evalCreateWritingSubmission(doc.id, doc, rawGoogleNoClaim, ctx), false);
});

test('3. Submission using another student UID or mismatched doc ID: DENIED', () => {
  const spoofStudentId = makeValidPayload({ studentId: 'uid_other_student_999' });
  assert.equal(evalCreateWritingSubmission(spoofStudentId.id, spoofStudentId, studentAuth, ctx), false);
  const spoofUserId = makeValidPayload({ userId: 'uid_other_student_999' });
  assert.equal(evalCreateWritingSubmission(spoofUserId.id, spoofUserId, studentAuth, ctx), false);
  const mismatchedId = makeValidPayload({ id: 'ws_different_id_0001' });
  assert.equal(evalCreateWritingSubmission('ws_dfr0CSYG_1798706645704_nxpd', mismatchedId, studentAuth, ctx), false);
});

test('4. Unauthorized modification by student or other user: DENIED', () => {
  const submitted = makeValidPayload({ status: 'submitted', createdAt: '2026-12-30T00:00:00.000Z' });
  const draft = makeValidPayload({ status: 'draft', createdAt: '2026-12-30T00:00:00.000Z' });
  const otherAuth = {
    uid: 'uid_other_student_999',
    token: { email: 'other@example.com', email_verified: true, deviceSessionId: OTHER_SID, firebase: { sign_in_provider: 'google.com' } },
  };
  // Student cannot edit already submitted work
  assert.equal(
    evalUpdateWritingSubmission(submitted.id, submitted, { ...submitted, content: 'Tampered', updatedAt: REQUEST_TIME }, studentAuth, ctx),
    false
  );
  // Student cannot self-grade own draft
  assert.equal(
    evalUpdateWritingSubmission(draft.id, draft, { ...draft, overallScore: 100, teacherFeedback: 'A+', status: 'reviewed', updatedAt: REQUEST_TIME }, studentAuth, ctx),
    false
  );
  // Another student cannot edit student's draft
  assert.equal(
    evalUpdateWritingSubmission(draft.id, draft, { ...draft, content: 'Hijacked', updatedAt: REQUEST_TIME }, otherAuth, ctx),
    false
  );
  // Student can still edit own draft content and submit it
  assert.equal(
    evalUpdateWritingSubmission(draft.id, draft, { ...draft, content: 'Updated draft', wordCount: 2, status: 'submitted', updatedAt: REQUEST_TIME }, studentAuth, ctx),
    true
  );
});

test('5. Invalid or missing required fields: DENIED', () => {
  const missingContent = makeValidPayload();
  delete missingContent.content;
  assert.equal(evalCreateWritingSubmission(missingContent.id, missingContent, studentAuth, ctx), false);

  const emptyContent = makeValidPayload({ content: '' });
  assert.equal(evalCreateWritingSubmission(emptyContent.id, emptyContent, studentAuth, ctx), false);

  const withScoreOnCreate = makeValidPayload({ overallScore: 95 });
  assert.equal(evalCreateWritingSubmission(withScoreOnCreate.id, withScoreOnCreate, studentAuth, ctx), false);

  const withFeedbackOnCreate = makeValidPayload({ teacherFeedback: 'Nice!' });
  assert.equal(evalCreateWritingSubmission(withFeedbackOnCreate.id, withFeedbackOnCreate, studentAuth, ctx), false);

  const badProvider = makeValidPayload({ attachmentStorageProvider: 'dropbox' });
  assert.equal(evalCreateWritingSubmission(badProvider.id, badProvider, studentAuth, ctx), false);

  const extraField = makeValidPayload({ isAdmin: true });
  assert.equal(evalCreateWritingSubmission(extraField.id, extraField, studentAuth, ctx), false);

  const badLessonId = makeValidPayload({ lessonId: '../hack' });
  assert.equal(evalCreateWritingSubmission(badLessonId.id, badLessonId, studentAuth, ctx), false);
});

test('6. Authorized teacher/admin review: PRESERVED', () => {
  const submitted = makeValidPayload({ status: 'submitted', createdAt: '2026-12-30T00:00:00.000Z' });
  const reviewed = {
    ...submitted,
    teacherFeedback: 'Clear argument and strong grammar.',
    overallScore: 90,
    rubricScores: { grammar: 9, vocabulary: 9, coherence: 9, taskResponse: 9 },
    reviewedBy: 'Teacher One',
    status: 'reviewed',
    updatedAt: REQUEST_TIME,
  };
  assert.equal(evalUpdateWritingSubmission(submitted.id, submitted, reviewed, teacherAuth, ctx), true);
});

test('AppContext, AppShell, and Worker enforce deviceSessionVerified without redundant submit registration', () => {
  const appShellSource = fs.readFileSync('src/App.tsx', 'utf8');
  assert.match(appContextSource, /evaluateDeviceSessionVerification\(/);
  assert.match(appContextSource, /if \(!authReady \|\| !firebaseUser \|\| !deviceSessionVerified\)/);
  assert.match(appContextSource, /if \(!deviceSessionVerified \|\| !claimSessionId\)/);
  assert.match(appContextSource, /awaitingTokenUpgrade = true;/);
  assert.match(appContextSource, /if \(!isStaleSync\(\) && !awaitingTokenUpgrade\)/);
  assert.match(appContextSource, /already been submitted or reviewed and cannot be overwritten/);
  assert.match(appContextSource, /hasDeviceSessionClaim: Boolean\(claimSessionId\)/);
  // Ensure submitWritingAssignment does NOT redundantly register device sessions
  const submitStart = appContextSource.indexOf('const submitWritingAssignment = useCallback');
  const submitEnd = appContextSource.indexOf('const reviewWritingSubmission = useCallback', submitStart);
  assert.ok(submitStart > 0 && submitEnd > submitStart);
  const submitBody = appContextSource.slice(submitStart, submitEnd);
  assert.equal(submitBody.includes('registerDeviceSessionForUser('), false);
  // Ensure global student-facing retry banner exists in AppShell
  assert.match(appShellSource, /firebaseUser && !deviceSessionVerified && authStatusError/);
  assert.match(appShellSource, /retryAuthStatusSync/);
  // Ensure Worker and client expose firestoreSynced
  assert.match(deviceRoutesSource, /firestoreSynced: syncedToFirestore/);
  assert.match(deviceClientSource, /firestoreSynced\?: boolean;/);
  // Ensure syncAuthUserSession no longer swallows registration failures into .catch(() => null)
  const syncStart = appContextSource.indexOf('const syncAuthUserSession = useCallback');
  const syncEnd = appContextSource.indexOf('const retryAuthStatusSync = useCallback', syncStart);
  assert.ok(syncStart > 0 && syncEnd > syncStart);
  const syncBody = appContextSource.slice(syncStart, syncEnd);
  assert.match(syncBody, /catch\s*\(regErr\)/);
  assert.equal(
    /registerDeviceSessionForUser\([^)]*\)\.catch\(\(\) => null\)/.test(syncBody),
    false,
    'syncAuthUserSession must not silently swallow registerDeviceSessionForUser errors into null'
  );
});

test('Regression: evaluateDeviceSessionVerification handles API failure, missing claim, upgrade failure, missing/inactive Firestore doc, limit, revocation, and verified flow', async () => {
  const { evaluateDeviceSessionVerification, isValidDeviceSessionClaim } = await import(
    '../src/utils/deviceSessionClient.ts'
  );

  // 1. Registration API network failure (reg === null) -> retryable error, NEVER ready
  const netFail = evaluateDeviceSessionVerification({
    reg: null,
    regErrorMessage: 'Network offline',
    boundClaimSessionId: undefined,
  });
  assert.equal(netFail.state, 'error');
  assert.equal(netFail.code, 'DEVICE_SESSION_NETWORK_ERROR');
  assert.equal(netFail.retryable, true);

  // 1b. Registration API HTTP 503 / error JSON -> retryable error, NEVER ready
  const apiFail = evaluateDeviceSessionVerification({
    reg: {
      ok: false,
      code: 'DEVICE_SESSION_CHECK_UNAVAILABLE',
      httpStatus: 503,
      message: 'Service temporarily unavailable',
    },
    boundClaimSessionId: undefined,
  });
  assert.equal(apiFail.state, 'error');
  assert.equal(apiFail.code, 'DEVICE_SESSION_CHECK_UNAVAILABLE');
  assert.equal(apiFail.httpStatus, 503);
  assert.equal(apiFail.retryable, true);

  // 2. Missing or invalid deviceSessionId claim with no customToken -> retryable error
  assert.equal(isValidDeviceSessionClaim(undefined), false);
  assert.equal(isValidDeviceSessionClaim('short'), false);
  assert.equal(isValidDeviceSessionClaim('bad session id!'), false);
  assert.equal(isValidDeviceSessionClaim('ds_valid_session_123456789'), true);

  const missingClaim = evaluateDeviceSessionVerification({
    reg: {
      ok: true,
      sessionId: 'ds_valid_session_123456789',
      maxDevices: 2,
      activeCount: 1,
      firestoreSynced: true,
      customToken: null,
    },
    boundClaimSessionId: undefined,
  });
  assert.equal(missingClaim.state, 'error');
  assert.equal(missingClaim.code, 'DEVICE_SESSION_CLAIM_MISSING');

  // 3. Unbound token with customToken triggers upgrade_needed; failed upgrade returns error
  const needsUpgrade = evaluateDeviceSessionVerification({
    reg: {
      ok: true,
      sessionId: 'ds_valid_session_123456789',
      maxDevices: 2,
      activeCount: 1,
      firestoreSynced: true,
      customToken: 'signed_custom_token',
    },
    boundClaimSessionId: undefined,
  });
  assert.equal(needsUpgrade.state, 'upgrade_needed');
  assert.equal(needsUpgrade.customToken, 'signed_custom_token');

  const upgradeFail = evaluateDeviceSessionVerification({
    reg: {
      ok: true,
      sessionId: 'ds_valid_session_123456789',
      maxDevices: 2,
      activeCount: 1,
      firestoreSynced: true,
      customToken: 'signed_custom_token',
    },
    boundClaimSessionId: undefined,
    customTokenUpgradeFailed: true,
  });
  assert.equal(upgradeFail.state, 'error');
  assert.equal(upgradeFail.code, 'DEVICE_SESSION_UPGRADE_FAILED');

  const attemptExhausted = evaluateDeviceSessionVerification({
    reg: {
      ok: true,
      sessionId: 'ds_valid_session_123456789',
      maxDevices: 2,
      activeCount: 1,
      firestoreSynced: true,
      customToken: 'signed_custom_token',
    },
    boundClaimSessionId: undefined,
    attemptAlreadyMade: true,
  });
  assert.equal(attemptExhausted.state, 'error');
  assert.equal(attemptExhausted.code, 'DEVICE_SESSION_CLAIM_MISSING');

  // 4. Missing Firestore deviceSessions mirror (firestoreSynced: false) -> error even if claim matches
  const syncFail = evaluateDeviceSessionVerification({
    reg: {
      ok: true,
      sessionId: 'ds_valid_session_123456789',
      maxDevices: 2,
      activeCount: 1,
      firestoreSynced: false,
      customToken: null,
    },
    boundClaimSessionId: 'ds_valid_session_123456789',
  });
  assert.equal(syncFail.state, 'error');
  assert.equal(syncFail.code, 'DEVICE_SESSION_SYNC_FAILED');

  // 4b. Firestore rules evaluator denies missing or inactive/revoked deviceSessions doc
  const missingDocCtx = { deviceSessions: new Map(), teachers: new Set() };
  assert.equal(evalCreateWritingSubmission(makeValidPayload().id, makeValidPayload(), studentAuth, missingDocCtx), false);
  const inactiveDocCtx = {
    deviceSessions: new Map([[STUDENT_SID, { userId: 'dfr0CSYG1gZUGzBFIBrmBq36nnb2', status: 'logged_out' }]]),
    teachers: new Set(),
  };
  assert.equal(evalCreateWritingSubmission(makeValidPayload().id, makeValidPayload(), studentAuth, inactiveDocCtx), false);

  // 5. Successful device-bound session followed by Writing Assignment creation -> verified & ALLOWED
  const verified = evaluateDeviceSessionVerification({
    reg: {
      ok: true,
      sessionId: STUDENT_SID,
      maxDevices: 2,
      activeCount: 1,
      firestoreSynced: true,
      customToken: null,
    },
    boundClaimSessionId: STUDENT_SID,
  });
  assert.equal(verified.state, 'verified');
  assert.equal(verified.sessionId, STUDENT_SID);
  assert.equal(evalCreateWritingSubmission(makeValidPayload().id, makeValidPayload(), studentAuth, ctx), true);

  // 6. Two-device limit and remote revocation preserved
  const limitExceeded = evaluateDeviceSessionVerification({
    reg: {
      ok: false,
      code: 'DEVICE_LIMIT_EXCEEDED',
      httpStatus: 409,
      message: 'Maximum 2 devices allowed.',
      maxDevices: 2,
      activeDevices: [
        { deviceName: 'iPhone', deviceType: 'mobile', browserName: 'Safari', lastActiveAt: REQUEST_TIME },
        { deviceName: 'Windows PC', deviceType: 'desktop', browserName: 'Chrome', lastActiveAt: REQUEST_TIME },
      ],
    },
    boundClaimSessionId: undefined,
  });
  assert.equal(limitExceeded.state, 'limit_exceeded');
  assert.equal(limitExceeded.maxDevices, 2);
  assert.equal(limitExceeded.activeDevices.length, 2);

  const revoked = evaluateDeviceSessionVerification({
    reg: {
      ok: false,
      code: 'DEVICE_SESSION_REVOKED',
      httpStatus: 401,
      message: 'Signed out remotely.',
    },
    boundClaimSessionId: STUDENT_SID,
  });
  assert.equal(revoked.state, 'revoked');
  assert.equal(revoked.code, 'DEVICE_SESSION_REVOKED');
});

