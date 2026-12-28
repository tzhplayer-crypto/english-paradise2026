import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RULES_PATH = path.resolve(__dirname, '../firestore.rules');
const PROJECT_ID = 'demo-english-paradise';
const ADMIN_EMAIL = 'tzhplayer6@gmail.com';

function resolveEmulatorHostPort() {
  const raw = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:18080';
  const lastColon = raw.lastIndexOf(':');
  if (lastColon === -1) {
    return { host: raw, port: 18080 };
  }
  const host = raw.slice(0, lastColon).replace(/^\[|\]$/g, '');
  const port = Number(raw.slice(lastColon + 1)) || 18080;
  return { host, port };
}

const ADMIN_UID = 'uid_admin_01';
const ADMIN_SESSION = 'ds_admin_active_session_0001';
const ADMIN_REVOKED_SESSION = 'ds_admin_revoked_session_0002';

const STUDENT_A_UID = 'uid_student_a';
const STUDENT_A_SESSION = 'ds_student_a_active_0001';
const STUDENT_A_SECOND_SESSION = 'ds_student_a_active_0002';
const STUDENT_A_REVOKED_SESSION = 'ds_student_a_revoked_0003';
const STUDENT_A_LOGGED_OUT_SESSION = 'ds_student_a_loggedout_0004';

const STUDENT_B_UID = 'uid_student_b';
const STUDENT_B_SESSION = 'ds_student_b_active_0001';

const TEACHER_UID = 'uid_teacher_01';
const TEACHER_SESSION = 'ds_teacher_active_0001';

const EXPIRED_UID = 'uid_student_expired';
const EXPIRED_SESSION = 'ds_expired_active_0001';

const UNMIGRATED_UID = 'uid_student_unmigrated';
const UNMIGRATED_SESSION = 'ds_unmigrated_active_0001';

const LIFETIME_UID = 'uid_student_lifetime';
const LIFETIME_SESSION = 'ds_lifetime_active_0001';

const FREE_UID = 'uid_student_free';
const FREE_SESSION = 'ds_free_active_0001';

const VALID_ENDPOINT_HASH = 'a'.repeat(64);
const VALID_P256DH = 'B' + 'c'.repeat(86);
const VALID_AUTH_KEY = 'd'.repeat(22);

let testEnv;

function googleAdminCtx(sessionId = ADMIN_SESSION, overrides = {}) {
  return testEnv.authenticatedContext(ADMIN_UID, {
    email: ADMIN_EMAIL,
    email_verified: true,
    firebase: { sign_in_provider: 'google.com' },
    deviceSessionId: sessionId,
    ...overrides,
  });
}

function customGoogleAdminCtx(sessionId = ADMIN_SESSION, overrides = {}) {
  return testEnv.authenticatedContext(ADMIN_UID, {
    email: ADMIN_EMAIL,
    email_verified: true,
    firebase: { sign_in_provider: 'custom' },
    deviceAuthProvider: 'google.com',
    deviceSessionId: sessionId,
    ...overrides,
  });
}

function studentCtx(uid, sessionId, overrides = {}) {
  return testEnv.authenticatedContext(uid, {
    email: `${uid}@example.com`,
    email_verified: true,
    firebase: { sign_in_provider: 'google.com' },
    deviceSessionId: sessionId,
    ...overrides,
  });
}

function customStudentCtx(uid, sessionId, overrides = {}) {
  return testEnv.authenticatedContext(uid, {
    email: `${uid}@example.com`,
    email_verified: true,
    firebase: { sign_in_provider: 'custom' },
    deviceAuthProvider: 'google.com',
    deviceSessionId: sessionId,
    ...overrides,
  });
}

async function seedDeviceSession(db, sessionId, userId, status = 'active') {
  await setDoc(doc(db, 'deviceSessions', sessionId), {
    deviceSessionId: sessionId,
    userId,
    deviceName: 'Test Device · Chrome',
    deviceType: 'desktop',
    browserName: 'Chrome',
    status,
    createdAt: new Date().toISOString(),
    lastActiveAt: new Date().toISOString(),
    ...(status === 'revoked' ? { revokedAt: new Date().toISOString() } : {}),
  });
}

async function seedBaseFixtures() {
  const now = Date.now();
  const futureTs = Timestamp.fromMillis(now + 30 * 24 * 60 * 60 * 1000);
  const pastTs = Timestamp.fromMillis(now - 24 * 60 * 60 * 1000);
  const nowTs = Timestamp.fromMillis(now);

  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();

    // Device sessions
    await seedDeviceSession(db, ADMIN_SESSION, ADMIN_UID, 'active');
    await seedDeviceSession(db, ADMIN_REVOKED_SESSION, ADMIN_UID, 'revoked');
    await seedDeviceSession(db, STUDENT_A_SESSION, STUDENT_A_UID, 'active');
    await seedDeviceSession(db, STUDENT_A_SECOND_SESSION, STUDENT_A_UID, 'active');
    await seedDeviceSession(db, STUDENT_A_REVOKED_SESSION, STUDENT_A_UID, 'revoked');
    await seedDeviceSession(db, STUDENT_A_LOGGED_OUT_SESSION, STUDENT_A_UID, 'logged_out');
    await seedDeviceSession(db, STUDENT_B_SESSION, STUDENT_B_UID, 'active');
    await seedDeviceSession(db, TEACHER_SESSION, TEACHER_UID, 'active');
    await seedDeviceSession(db, EXPIRED_SESSION, EXPIRED_UID, 'active');
    await seedDeviceSession(db, UNMIGRATED_SESSION, UNMIGRATED_UID, 'active');
    await seedDeviceSession(db, LIFETIME_SESSION, LIFETIME_UID, 'active');
    await seedDeviceSession(db, FREE_SESSION, FREE_UID, 'active');

    // Users
    await setDoc(doc(db, 'users', ADMIN_UID), {
      uid: ADMIN_UID,
      displayName: 'Primary Admin',
      email: ADMIN_EMAIL,
      role: 'admin',
      membershipTier: 'lifetime',
      membershipStatus: 'approved',
      lifetimeAccess: true,
      createdAt: nowTs,
      updatedAt: nowTs,
    });

    await setDoc(doc(db, 'users', STUDENT_A_UID), {
      uid: STUDENT_A_UID,
      displayName: 'Student A',
      email: `${STUDENT_A_UID}@example.com`,
      role: 'student',
      membershipTier: 'pro',
      membershipStatus: 'approved',
      lifetimeAccess: false,
      membershipExpiresAt: futureTs.toDate().toISOString(),
      membershipExpiresAtTs: futureTs,
      createdAt: nowTs,
      updatedAt: nowTs,
    });

    await setDoc(doc(db, 'users', STUDENT_B_UID), {
      uid: STUDENT_B_UID,
      displayName: 'Student B',
      email: `${STUDENT_B_UID}@example.com`,
      role: 'student',
      membershipTier: 'free',
      membershipStatus: 'inactive',
      lifetimeAccess: false,
      createdAt: nowTs,
      updatedAt: nowTs,
    });

    await setDoc(doc(db, 'users', FREE_UID), {
      uid: FREE_UID,
      displayName: 'Free Student',
      email: `${FREE_UID}@example.com`,
      role: 'student',
      membershipTier: 'free',
      membershipStatus: 'inactive',
      lifetimeAccess: false,
      createdAt: nowTs,
      updatedAt: nowTs,
    });

    await setDoc(doc(db, 'users', EXPIRED_UID), {
      uid: EXPIRED_UID,
      displayName: 'Expired Student',
      email: `${EXPIRED_UID}@example.com`,
      role: 'student',
      membershipTier: 'pro',
      membershipStatus: 'approved',
      lifetimeAccess: false,
      membershipExpiresAt: pastTs.toDate().toISOString(),
      membershipExpiresAtTs: pastTs,
      createdAt: nowTs,
      updatedAt: nowTs,
    });

    await setDoc(doc(db, 'users', UNMIGRATED_UID), {
      uid: UNMIGRATED_UID,
      displayName: 'Unmigrated Expiry Student',
      email: `${UNMIGRATED_UID}@example.com`,
      role: 'student',
      membershipTier: 'pro',
      membershipStatus: 'approved',
      lifetimeAccess: false,
      // Legacy ISO string only, missing authoritative membershipExpiresAtTs
      membershipExpiresAt: futureTs.toDate().toISOString(),
      createdAt: nowTs,
      updatedAt: nowTs,
    });

    await setDoc(doc(db, 'users', LIFETIME_UID), {
      uid: LIFETIME_UID,
      displayName: 'Lifetime Student',
      email: `${LIFETIME_UID}@example.com`,
      role: 'student',
      membershipTier: 'lifetime',
      membershipStatus: 'approved',
      lifetimeAccess: true,
      membershipExpiresAt: '',
      membershipExpiresAtTs: null,
      createdAt: nowTs,
      updatedAt: nowTs,
    });

    // Teacher grant
    await setDoc(doc(db, 'teachers', TEACHER_UID), {
      uid: TEACHER_UID,
      email: `${TEACHER_UID}@example.com`,
      displayName: 'Teacher One',
      grantedBy: ADMIN_UID,
      createdAt: nowTs,
    });

    // Legacy admins doc (client cannot create/update/delete)
    await setDoc(doc(db, 'admins', 'legacy_admin_doc'), {
      uid: 'legacy_admin_doc',
      email: 'attacker@example.com',
      grantedBy: 'system',
      createdAt: nowTs,
    });

    // Catalog collections
    await setDoc(doc(db, 'levels', 'lvl_a2'), {
      id: 'lvl_a2',
      name: 'Elementary',
      cefrCode: 'A2',
      order: 1,
      description: 'Elementary level',
      isPublished: true,
      createdAt: nowTs,
      updatedAt: nowTs,
    });
    await setDoc(doc(db, 'levels', 'lvl_draft'), {
      id: 'lvl_draft',
      name: 'Draft Level',
      cefrCode: 'C2',
      order: 99,
      description: 'Hidden draft level',
      isPublished: false,
      createdAt: nowTs,
      updatedAt: nowTs,
    });
    await setDoc(doc(db, 'courses', 'course_pub'), {
      id: 'course_pub',
      title: 'Public Course',
      levelId: 'lvl_a2',
      levelName: 'Elementary',
      description: 'Published course',
      isFeatured: false,
      isPublished: true,
      membershipRequired: 'free',
      createdAt: nowTs,
      updatedAt: nowTs,
    });
    await setDoc(doc(db, 'membershipPlans', 'plan_pro'), {
      id: 'plan_pro',
      name: 'Pro Plan',
      features: ['All modules'],
      highlighted: true,
      order: 1,
      isPublished: true,
      updatedAt: nowTs,
    });
    await setDoc(doc(db, 'membershipPlans', 'plan_draft'), {
      id: 'plan_draft',
      name: 'Hidden Plan',
      features: ['Internal'],
      highlighted: false,
      order: 2,
      isPublished: false,
      updatedAt: nowTs,
    });

    // Lessons (paid & free preview) and public catalog
    await setDoc(doc(db, 'lessons', 'lesson_paid_1'), {
      id: 'lesson_paid_1',
      module: 'listening',
      title: 'Urban Design Listening',
      levelId: 'lvl_b2',
      levelName: 'Upper Intermediate',
      order: 1,
      summary: 'Paid lesson summary',
      durationMinutes: 30,
      contentBlocks: { transcript: 'Secret paid content' },
      exercises: [],
      isFreePreview: false,
      isPublished: true,
      createdAt: nowTs,
      updatedAt: nowTs,
    });

    await setDoc(doc(db, 'lessons', 'lesson_free_1'), {
      id: 'lesson_free_1',
      module: 'reading',
      title: 'Free Preview Reading',
      levelId: 'lvl_a2',
      levelName: 'Elementary',
      order: 1,
      summary: 'Preview lesson',
      durationMinutes: 15,
      contentBlocks: { passage: 'Public preview' },
      exercises: [],
      isFreePreview: true,
      isPublished: true,
      createdAt: nowTs,
      updatedAt: nowTs,
    });

    await setDoc(doc(db, 'lessons', 'lesson_draft_1'), {
      id: 'lesson_draft_1',
      module: 'reading',
      title: 'Draft Unpublished Lesson',
      levelId: 'lvl_a2',
      levelName: 'Elementary',
      order: 2,
      summary: 'Draft',
      durationMinutes: 15,
      contentBlocks: {},
      exercises: [],
      isFreePreview: true,
      isPublished: false,
      createdAt: nowTs,
      updatedAt: nowTs,
    });

    await setDoc(doc(db, 'lessonCatalog', 'lesson_free_1'), {
      id: 'lesson_free_1',
      module: 'reading',
      title: 'Free Preview Reading',
      levelId: 'lvl_a2',
      levelName: 'Elementary',
      order: 1,
      summary: 'Preview metadata',
      durationMinutes: 15,
      isFreePreview: true,
      isPublished: true,
      updatedAt: nowTs,
    });
    await setDoc(doc(db, 'lessonCatalog', 'lesson_paid_1'), {
      id: 'lesson_paid_1',
      module: 'listening',
      title: 'Urban Design Listening',
      levelId: 'lvl_b2',
      levelName: 'Upper Intermediate',
      order: 1,
      summary: 'Paid metadata',
      durationMinutes: 30,
      isFreePreview: false,
      isPublished: true,
      updatedAt: nowTs,
    });

    // Public settings & site pages
    await setDoc(doc(db, 'siteSettings', 'global'), {
      id: 'global',
      brandName: 'English Paradise',
      isPublic: true,
      updatedAt: nowTs,
    });
    await setDoc(doc(db, 'sitePages', 'home'), {
      id: 'home',
      slug: 'home',
      title: 'Home',
      isPublished: true,
      isSystemPage: true,
      sections: [],
      updatedAt: nowTs,
    });

    // Admin-only settings & contact message
    await setDoc(doc(db, 'adminSettings', 'email'), {
      id: 'email',
      notificationEmail: ADMIN_EMAIL,
      enabled: true,
      updatedAt: nowTs,
    });
    await setDoc(doc(db, 'contactMessages', 'msg_1'), {
      id: 'msg_1',
      name: 'Alice',
      email: 'alice@example.com',
      subject: 'Question',
      message: 'Hello',
      status: 'unread',
      createdAt: nowTs,
    });

    // Saved materials & writing submissions
    await setDoc(doc(db, 'savedMaterials', 'mat_a'), {
      id: 'mat_a',
      userId: STUDENT_A_UID,
      category: 'vocabulary',
      title: 'Private Vocab A',
      content: 'Serendipity',
      createdAt: nowTs,
      updatedAt: nowTs,
    });
    await setDoc(doc(db, 'writingSubmissions', 'ws_a_draft'), {
      id: 'ws_a_draft',
      lessonId: 'lesson_paid_1',
      lessonTitle: 'Writing Task 1',
      studentId: STUDENT_A_UID,
      studentName: 'Student A',
      studentEmail: `${STUDENT_A_UID}@example.com`,
      writingType: 'essay',
      promptTitle: 'Technology',
      content: 'My draft essay content.',
      wordCount: 4,
      status: 'draft',
      createdAt: nowTs,
      updatedAt: nowTs,
    });
    await setDoc(doc(db, 'writingTelegramLogs', 'ws_a_draft'), {
      id: 'ws_a_draft',
      submissionId: 'ws_a_draft',
      status: 'sent',
      updatedAt: nowTs,
    });

    // Membership subscription
    await setDoc(doc(db, 'membershipSubscriptions', 'sub_a_1'), {
      id: 'sub_a_1',
      userId: STUDENT_A_UID,
      userEmail: `${STUDENT_A_UID}@example.com`,
      planId: 'plan_pro',
      planName: 'Pro Plan',
      billingType: 'one_time',
      amount: 30000,
      currency: 'MMK',
      paymentVerified: false,
      status: 'pending_verification',
      createdAt: nowTs,
      updatedAt: nowTs,
    });

    // Push subscription & preferences
    await setDoc(doc(db, 'pushSubscriptions', 'ps_sub_a'), {
      id: 'ps_sub_a',
      userId: STUDENT_A_UID,
      endpoint: 'https://fcm.googleapis.com/fcm/send/student-a-endpoint',
      endpointHash: VALID_ENDPOINT_HASH,
      keys: { p256dh: VALID_P256DH, auth: VALID_AUTH_KEY },
      enabled: true,
      revokedByDeviceSession: false,
      createdAt: nowTs,
      updatedAt: nowTs,
    });
    await setDoc(doc(db, 'pushPreferences', STUDENT_A_UID), {
      userId: STUDENT_A_UID,
      enabled: true,
      categories: {
        new_lesson: true,
        daily_reminder: true,
        membership_update: true,
        admin_announcement: true,
        platform_update: true,
      },
      updatedAt: nowTs,
    });
    await setDoc(doc(db, 'pushNotifications', 'camp_1'), {
      id: 'camp_1',
      title: 'Campaign',
      message: 'Body text',
      category: 'admin_announcement',
      destinationUrl: '/portal',
      targetAudience: 'all_opted_in',
      status: 'draft',
      createdAt: nowTs,
      updatedAt: nowTs,
    });
    await setDoc(doc(db, 'paymentAiRetryJobs', 'pair_sub_a_1'), {
      id: 'pair_sub_a_1',
      paymentId: 'sub_a_1',
      status: 'waiting_retry',
      createdAt: nowTs,
      updatedAt: nowTs,
    });

    // Notifications
    await setDoc(doc(db, 'notifications', 'notif_all'), {
      id: 'notif_all',
      type: 'announcement',
      title: 'Welcome All',
      message: 'Broadcast message',
      targetType: 'all',
      createdAt: nowTs,
    });
    await setDoc(doc(db, 'notifications', 'notif_a'), {
      id: 'notif_a',
      type: 'announcement',
      title: 'For Student A',
      message: 'Private feedback notice',
      targetType: 'user',
      targetUserId: STUDENT_A_UID,
      actionRoute: '/portal',
      createdBy: ADMIN_UID,
      createdAt: nowTs,
    });
    await setDoc(doc(db, 'notifications', 'notif_admin_ai'), {
      id: 'notif_admin_ai',
      type: 'announcement',
      title: 'Payment AI Alert: API Authentication Failed',
      message: 'Automatic payment verification paused.',
      targetType: 'user',
      targetUserId: ADMIN_UID,
      actionRoute: '/admin',
      createdBy: 'system:payment-ai',
      createdAt: nowTs,
    });
  });
}

before(async () => {
  const { host, port } = resolveEmulatorHostPort();
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules: fs.readFileSync(RULES_PATH, 'utf8'),
      host,
      port,
    },
  });
});

beforeEach(async () => {
  await testEnv.clearFirestore();
  await seedBaseFixtures();
});

after(async () => {
  if (testEnv) {
    await testEnv.cleanup();
  }
});

// ---------------------------------------------------------------------------
// A. Authentication and User Isolation
// ---------------------------------------------------------------------------

test('A1: unauthenticated users cannot read protected collections or write data', async () => {
  const db = testEnv.unauthenticatedContext().firestore();
  await assertFails(getDoc(doc(db, 'users', STUDENT_A_UID)));
  await assertFails(getDoc(doc(db, 'savedMaterials', 'mat_a')));
  await assertFails(getDoc(doc(db, 'writingSubmissions', 'ws_a_draft')));
  await assertFails(getDoc(doc(db, 'membershipSubscriptions', 'sub_a_1')));
  await assertFails(getDoc(doc(db, 'pushSubscriptions', 'ps_sub_a')));
  await assertFails(getDoc(doc(db, 'deviceSessions', STUDENT_A_SESSION)));
  await assertFails(getDoc(doc(db, 'lessons', 'lesson_paid_1')));
  await assertFails(getDoc(doc(db, 'adminSettings', 'email')));
  await assertFails(getDoc(doc(db, 'contactMessages', 'msg_1')));
});

test('A2: unauthenticated users can read published public catalog and submit valid unread contact message', async () => {
  const db = testEnv.unauthenticatedContext().firestore();
  await assertSucceeds(getDoc(doc(db, 'lessonCatalog', 'lesson_free_1')));
  await assertSucceeds(getDoc(doc(db, 'siteSettings', 'global')));
  await assertSucceeds(getDoc(doc(db, 'sitePages', 'home')));
  await assertSucceeds(getDoc(doc(db, 'lessons', 'lesson_free_1')));
  await assertFails(getDoc(doc(db, 'lessons', 'lesson_draft_1')));
  await assertSucceeds(
    setDoc(doc(db, 'contactMessages', 'msg_new'), {
      id: 'msg_new',
      name: 'Visitor',
      email: 'visitor@example.com',
      subject: 'Info',
      message: 'Tell me about courses',
      status: 'unread',
      createdAt: serverTimestamp(),
    })
  );
  await assertFails(
    setDoc(doc(db, 'contactMessages', 'msg_spoof'), {
      id: 'msg_spoof',
      name: 'Visitor',
      email: 'visitor@example.com',
      subject: 'Info',
      message: 'Spoofed status',
      status: 'replied',
      createdAt: serverTimestamp(),
    })
  );
});

test('A3: student can read own profile and private records, cannot read/list/modify another student records', async () => {
  const dbA = studentCtx(STUDENT_A_UID, STUDENT_A_SESSION).firestore();
  const dbB = studentCtx(STUDENT_B_UID, STUDENT_B_SESSION).firestore();

  await assertSucceeds(getDoc(doc(dbA, 'users', STUDENT_A_UID)));
  await assertSucceeds(getDoc(doc(dbA, 'savedMaterials', 'mat_a')));
  await assertSucceeds(getDoc(doc(dbA, 'writingSubmissions', 'ws_a_draft')));
  await assertSucceeds(
    updateDoc(doc(dbA, 'users', STUDENT_A_UID), {
      bio: 'Updated bio',
      themePreference: 'dark',
      updatedAt: serverTimestamp(),
    })
  );
  await assertFails(
    updateDoc(doc(dbA, 'users', STUDENT_A_UID), {
      themePreference: 'neon_purple',
      updatedAt: serverTimestamp(),
    })
  );

  // Cross-student isolation
  await assertFails(getDoc(doc(dbB, 'users', STUDENT_A_UID)));
  await assertFails(getDocs(collection(dbB, 'users')));
  await assertFails(getDoc(doc(dbB, 'savedMaterials', 'mat_a')));
  await assertFails(updateDoc(doc(dbB, 'savedMaterials', 'mat_a'), { title: 'Hijack', updatedAt: serverTimestamp() }));
  await assertFails(deleteDoc(doc(dbB, 'savedMaterials', 'mat_a')));
  await assertFails(getDoc(doc(dbB, 'writingSubmissions', 'ws_a_draft')));
  await assertFails(getDoc(doc(dbB, 'membershipSubscriptions', 'sub_a_1')));
  await assertFails(
    updateDoc(doc(dbB, 'users', STUDENT_A_UID), {
      bio: 'Hijacked',
      updatedAt: serverTimestamp(),
    })
  );
});

test('A4: student cannot self-escalate role/membership on registration or inject shadow fields', async () => {
  const newUid = 'uid_new_attacker';
  const newSid = 'ds_new_attacker_0001';
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await seedDeviceSession(ctx.firestore(), newSid, newUid, 'active');
  });
  const db = studentCtx(newUid, newSid).firestore();

  // DD-01: role/membership escalation denied
  await assertFails(
    setDoc(doc(db, 'users', newUid), {
      uid: newUid,
      displayName: 'Attacker',
      email: `${newUid}@example.com`,
      role: 'admin',
      membershipTier: 'lifetime',
      membershipStatus: 'approved',
      lifetimeAccess: true,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    })
  );

  // Valid student registration succeeds
  await assertSucceeds(
    setDoc(doc(db, 'users', newUid), {
      uid: newUid,
      displayName: 'Legit Student',
      email: `${newUid}@example.com`,
      role: 'student',
      membershipTier: 'free',
      membershipStatus: 'inactive',
      lifetimeAccess: false,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    })
  );

  // DD-06: shadow field injection on writing submission denied
  await assertFails(
    setDoc(doc(db, 'writingSubmissions', 'ws_shadow'), {
      id: 'ws_shadow',
      lessonId: 'lesson_paid_1',
      lessonTitle: 'Task',
      studentId: newUid,
      studentName: 'Legit',
      studentEmail: `${newUid}@example.com`,
      writingType: 'essay',
      promptTitle: 'Prompt',
      content: 'Essay body',
      wordCount: 2,
      status: 'submitted',
      isApproved: true,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    })
  );
});

// ---------------------------------------------------------------------------
// B. Admin Authorization
// ---------------------------------------------------------------------------

test('B1: verified Google-origin admin (and custom token with Google origin + active session) can perform admin operations', async () => {
  const dbGoogle = googleAdminCtx(ADMIN_SESSION).firestore();
  const dbCustomGoogle = customGoogleAdminCtx(ADMIN_SESSION).firestore();

  await assertSucceeds(getDocs(collection(dbGoogle, 'users')));
  await assertSucceeds(getDoc(doc(dbGoogle, 'adminSettings', 'email')));
  await assertSucceeds(getDoc(doc(dbGoogle, 'contactMessages', 'msg_1')));
  await assertSucceeds(getDocs(collection(dbGoogle, 'membershipSubscriptions')));
  await assertSucceeds(getDoc(doc(dbGoogle, 'paymentAiRetryJobs', 'pair_sub_a_1')));

  // Custom-token device-bound admin retains full admin access
  await assertSucceeds(getDocs(collection(dbCustomGoogle, 'users')));
  await assertSucceeds(getDoc(doc(dbCustomGoogle, 'adminSettings', 'email')));
  await assertSucceeds(
    setDoc(doc(dbCustomGoogle, 'notifications', 'notif_admin_create'), {
      id: 'notif_admin_create',
      type: 'announcement',
      title: 'Payment AI Alert: Billing Limit or Disabled',
      message: 'Verified admin notification',
      targetType: 'user',
      targetUserId: ADMIN_UID,
      actionRoute: '/admin',
      createdBy: 'system:payment-ai',
      createdAt: serverTimestamp(),
    })
  );
});

test('B2: email/password, unverified admin email, non-Google custom token, and legacy admins doc cannot bypass admin rules', async () => {
  const passwordAdminDb = testEnv
    .authenticatedContext(ADMIN_UID, {
      email: ADMIN_EMAIL,
      email_verified: true,
      firebase: { sign_in_provider: 'password' },
      deviceSessionId: ADMIN_SESSION,
    })
    .firestore();

  const unverifiedAdminDb = testEnv
    .authenticatedContext(ADMIN_UID, {
      email: ADMIN_EMAIL,
      email_verified: false,
      firebase: { sign_in_provider: 'google.com' },
      deviceSessionId: ADMIN_SESSION,
    })
    .firestore();

  const customPasswordAdminDb = testEnv
    .authenticatedContext(ADMIN_UID, {
      email: ADMIN_EMAIL,
      email_verified: true,
      firebase: { sign_in_provider: 'custom' },
      deviceAuthProvider: 'password',
      deviceSessionId: ADMIN_SESSION,
    })
    .firestore();

  const forgedFlagStudentDb = studentCtx(STUDENT_A_UID, STUDENT_A_SESSION, {
    admin: true,
    role: 'admin',
  }).firestore();

  for (const db of [passwordAdminDb, unverifiedAdminDb, customPasswordAdminDb, forgedFlagStudentDb]) {
    await assertFails(getDoc(doc(db, 'adminSettings', 'email')));
    await assertFails(getDoc(doc(db, 'contactMessages', 'msg_1')));
    await assertFails(getDocs(collection(db, 'users')));
    await assertFails(
      updateDoc(doc(db, 'siteSettings', 'global'), {
        brandName: 'Hacked Brand',
        updatedAt: serverTimestamp(),
      })
    );
  }

  // Client cannot write /admins grants even as real admin
  await assertFails(
    setDoc(doc(googleAdminCtx(ADMIN_SESSION).firestore(), 'admins', 'new_admin'), {
      uid: 'new_admin',
      email: 'new@example.com',
      grantedBy: ADMIN_UID,
      createdAt: serverTimestamp(),
    })
  );
});

// ---------------------------------------------------------------------------
// C. Device Session Security
// ---------------------------------------------------------------------------

test('C1: valid device-bound custom token claims accepted; missing/malformed/foreign deviceSessionId denied', async () => {
  // Valid device-bound custom token
  const validCustomDb = customStudentCtx(STUDENT_A_UID, STUDENT_A_SESSION).firestore();
  await assertSucceeds(getDoc(doc(validCustomDb, 'users', STUDENT_A_UID)));
  await assertSucceeds(getDoc(doc(validCustomDb, 'savedMaterials', 'mat_a')));

  // Second independent active device on same account also succeeds
  const secondDeviceDb = customStudentCtx(STUDENT_A_UID, STUDENT_A_SECOND_SESSION).firestore();
  await assertSucceeds(getDoc(doc(secondDeviceDb, 'users', STUDENT_A_UID)));

  // Missing deviceSessionId claim denied
  const missingClaimDb = testEnv
    .authenticatedContext(STUDENT_A_UID, {
      email: `${STUDENT_A_UID}@example.com`,
      email_verified: true,
      firebase: { sign_in_provider: 'google.com' },
    })
    .firestore();
  await assertFails(getDoc(doc(missingClaimDb, 'users', STUDENT_A_UID)));
  await assertFails(getDoc(doc(missingClaimDb, 'savedMaterials', 'mat_a')));

  // Malformed/too-short deviceSessionId claim denied
  const shortClaimDb = customStudentCtx(STUDENT_A_UID, 'ds_short').firestore();
  await assertFails(getDoc(doc(shortClaimDb, 'users', STUDENT_A_UID)));

  // Spoofing another user's active deviceSessionId denied
  const foreignClaimDb = customStudentCtx(STUDENT_B_UID, STUDENT_A_SESSION).firestore();
  await assertFails(getDoc(doc(foreignClaimDb, 'users', STUDENT_B_UID)));
});

test('C2: revoked and logged-out device sessions lose access to protected collections immediately', async () => {
  const revokedStudentDb = customStudentCtx(STUDENT_A_UID, STUDENT_A_REVOKED_SESSION).firestore();
  const loggedOutStudentDb = customStudentCtx(STUDENT_A_UID, STUDENT_A_LOGGED_OUT_SESSION).firestore();
  const revokedAdminDb = customGoogleAdminCtx(ADMIN_REVOKED_SESSION).firestore();

  // Revoked student can read ONLY their own deviceSessions/{sid} doc to observe status == 'revoked'
  await assertSucceeds(getDoc(doc(revokedStudentDb, 'deviceSessions', STUDENT_A_REVOKED_SESSION)));
  // Revoked student cannot list deviceSessions or read/write any protected collection
  await assertFails(getDocs(collection(revokedStudentDb, 'deviceSessions')));
  await assertFails(getDoc(doc(revokedStudentDb, 'users', STUDENT_A_UID)));
  await assertFails(getDoc(doc(revokedStudentDb, 'savedMaterials', 'mat_a')));
  await assertFails(getDoc(doc(revokedStudentDb, 'lessons', 'lesson_paid_1')));
  await assertFails(getDoc(doc(revokedStudentDb, 'pushSubscriptions', 'ps_sub_a')));
  await assertFails(
    updateDoc(doc(revokedStudentDb, 'pushSubscriptions', 'ps_sub_a'), {
      enabled: false,
      updatedAt: serverTimestamp(),
    })
  );
  await assertFails(getDoc(doc(revokedStudentDb, 'writingSubmissions', 'ws_a_draft')));

  // Logged-out student denied protected access
  await assertFails(getDoc(doc(loggedOutStudentDb, 'users', STUDENT_A_UID)));
  await assertFails(getDoc(doc(loggedOutStudentDb, 'savedMaterials', 'mat_a')));

  // Revoked admin immediately loses admin access
  await assertFails(getDocs(collection(revokedAdminDb, 'users')));
  await assertFails(getDoc(doc(revokedAdminDb, 'adminSettings', 'email')));
  await assertFails(getDoc(doc(revokedAdminDb, 'contactMessages', 'msg_1')));
});

test('C3: deviceSessions are strictly server-managed (no client create/update/delete, no cross-user read)', async () => {
  const dbA = studentCtx(STUDENT_A_UID, STUDENT_A_SESSION).firestore();
  const dbB = studentCtx(STUDENT_B_UID, STUDENT_B_SESSION).firestore();
  const dbAdmin = googleAdminCtx(ADMIN_SESSION).firestore();

  // Student A can read own deviceSession, cannot read Student B's
  await assertSucceeds(getDoc(doc(dbA, 'deviceSessions', STUDENT_A_SESSION)));
  await assertFails(getDoc(doc(dbB, 'deviceSessions', STUDENT_A_SESSION)));

  // Even admin cannot mutate deviceSessions directly from client SDK
  for (const db of [dbA, dbAdmin]) {
    await assertFails(
      setDoc(doc(db, 'deviceSessions', 'ds_forged_session_0001'), {
        deviceSessionId: 'ds_forged_session_0001',
        userId: STUDENT_A_UID,
        status: 'active',
      })
    );
    await assertFails(
      updateDoc(doc(db, 'deviceSessions', STUDENT_A_SESSION), { status: 'revoked' })
    );
    await assertFails(deleteDoc(doc(db, 'deviceSessions', STUDENT_A_SESSION)));
  }

  // Admin can inspect Student A's device session doc
  await assertSucceeds(getDoc(doc(dbAdmin, 'deviceSessions', STUDENT_A_SESSION)));
});

// ---------------------------------------------------------------------------
// D. Payment and Membership Security
// ---------------------------------------------------------------------------

test('D1: students cannot approve own payments, mutate verified status, or grant themselves membership', async () => {
  const dbA = studentCtx(STUDENT_A_UID, STUDENT_A_SESSION).firestore();
  const dbB = studentCtx(STUDENT_B_UID, STUDENT_B_SESSION).firestore();

  // Cannot create pre-approved payment subscription (DD-13)
  await assertFails(
    setDoc(doc(dbB, 'membershipSubscriptions', 'sub_fake_verified'), {
      id: 'sub_fake_verified',
      userId: STUDENT_B_UID,
      userEmail: `${STUDENT_B_UID}@example.com`,
      planId: 'plan_life',
      planName: 'Lifetime',
      billingType: 'one_time',
      amount: 50000,
      currency: 'MMK',
      paymentVerified: true,
      status: 'verified',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    })
  );

  // Cannot update existing pending payment subscription to verified
  await assertFails(
    updateDoc(doc(dbA, 'membershipSubscriptions', 'sub_a_1'), {
      paymentVerified: true,
      status: 'verified',
      updatedAt: serverTimestamp(),
    })
  );

  // Cannot self-approve or alter membershipTier/lifetimeAccess/expiry on /users (DD-02, DD-17, DD-23)
  await assertFails(
    updateDoc(doc(dbB, 'users', STUDENT_B_UID), {
      membershipStatus: 'approved',
      membershipTier: 'lifetime',
      lifetimeAccess: true,
      updatedAt: serverTimestamp(),
    })
  );
  await assertFails(
    updateDoc(doc(dbA, 'users', STUDENT_A_UID), {
      membershipExpiresAtTs: Timestamp.fromMillis(Date.now() + 999_999_999_999),
      updatedAt: serverTimestamp(),
    })
  );

  // DD-03: Cannot set membershipStatus='pending' without atomic pending_verification payment doc
  await assertFails(
    updateDoc(doc(dbB, 'users', STUDENT_B_UID), {
      membershipStatus: 'pending',
      pendingSubscriptionId: 'sub_nonexistent',
      updatedAt: serverTimestamp(),
    })
  );

  // Atomic batch creating valid pending_verification sub + updating user pendingStatus succeeds
  const batch = writeBatch(dbB);
  batch.set(doc(dbB, 'membershipSubscriptions', 'sub_b_valid'), {
    id: 'sub_b_valid',
    userId: STUDENT_B_UID,
    userEmail: `${STUDENT_B_UID}@example.com`,
    planId: 'plan_pro',
    planName: 'Pro Plan',
    billingType: 'one_time',
    amount: 30000,
    currency: 'MMK',
    paymentVerified: false,
    status: 'pending_verification',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  batch.update(doc(dbB, 'users', STUDENT_B_UID), {
    membershipStatus: 'pending',
    pendingSubscriptionId: 'sub_b_valid',
    updatedAt: serverTimestamp(),
  });
  await assertSucceeds(batch.commit());

  // Admin retains approval permission on payment subscription & user membership
  const dbAdmin = googleAdminCtx(ADMIN_SESSION).firestore();
  await assertSucceeds(
    updateDoc(doc(dbAdmin, 'membershipSubscriptions', 'sub_a_1'), {
      paymentVerified: true,
      status: 'verified',
      verifiedBy: ADMIN_EMAIL,
      verifiedByUid: ADMIN_UID,
      verifiedAt: new Date().toISOString(),
      updatedAt: serverTimestamp(),
    })
  );
  await assertSucceeds(
    updateDoc(doc(dbAdmin, 'users', STUDENT_B_UID), {
      membershipStatus: 'approved',
      membershipTier: 'pro',
      lifetimeAccess: false,
      approvedByAdminId: ADMIN_UID,
      updatedAt: serverTimestamp(),
    })
  );
});

test('D2: paid lesson access respects active, lifetime, free, expired, and unmigrated string-only expiry memberships', async () => {
  const activeDb = studentCtx(STUDENT_A_UID, STUDENT_A_SESSION).firestore();
  const lifetimeDb = studentCtx(LIFETIME_UID, LIFETIME_SESSION).firestore();
  const freeDb = studentCtx(FREE_UID, FREE_SESSION).firestore();
  const expiredDb = studentCtx(EXPIRED_UID, EXPIRED_SESSION).firestore();
  const unmigratedDb = studentCtx(UNMIGRATED_UID, UNMIGRATED_SESSION).firestore();
  const teacherDb = studentCtx(TEACHER_UID, TEACHER_SESSION).firestore();

  await assertSucceeds(getDoc(doc(activeDb, 'lessons', 'lesson_paid_1')));
  await assertSucceeds(getDoc(doc(lifetimeDb, 'lessons', 'lesson_paid_1')));
  await assertSucceeds(getDoc(doc(teacherDb, 'lessons', 'lesson_paid_1')));

  // Free, expired, and unmigrated string-only expiry (DD-24) denied paid lessons, allowed free preview
  for (const db of [freeDb, expiredDb, unmigratedDb]) {
    await assertFails(getDoc(doc(db, 'lessons', 'lesson_paid_1')));
    await assertSucceeds(getDoc(doc(db, 'lessons', 'lesson_free_1')));
  }
});

test('D3: active member can queue a renewal payment batch while keeping approved status intact', async () => {
  const dbA = studentCtx(STUDENT_A_UID, STUDENT_A_SESSION).firestore();
  const renewalBatch = writeBatch(dbA);
  renewalBatch.set(doc(dbA, 'membershipSubscriptions', 'sub_a_renewal'), {
    id: 'sub_a_renewal',
    userId: STUDENT_A_UID,
    userEmail: `${STUDENT_A_UID}@example.com`,
    planId: 'plan_pro',
    planName: 'Pro Plan',
    billingType: 'one_time',
    amount: 30000,
    currency: 'MMK',
    paymentVerified: false,
    status: 'pending_verification',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  renewalBatch.update(doc(dbA, 'users', STUDENT_A_UID), {
    pendingSubscriptionId: 'sub_a_renewal',
    updatedAt: serverTimestamp(),
  });
  await assertSucceeds(renewalBatch.commit());

  // Cannot piggyback lifetimeAccess/expiry mutation onto renewal batch
  const evilBatch = writeBatch(dbA);
  evilBatch.set(doc(dbA, 'membershipSubscriptions', 'sub_a_evil'), {
    id: 'sub_a_evil',
    userId: STUDENT_A_UID,
    userEmail: `${STUDENT_A_UID}@example.com`,
    planId: 'plan_pro',
    planName: 'Pro Plan',
    billingType: 'one_time',
    amount: 30000,
    currency: 'MMK',
    paymentVerified: false,
    status: 'pending_verification',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  evilBatch.update(doc(dbA, 'users', STUDENT_A_UID), {
    pendingSubscriptionId: 'sub_a_evil',
    lifetimeAccess: true,
    updatedAt: serverTimestamp(),
  });
  await assertFails(evilBatch.commit());
});

// ---------------------------------------------------------------------------
// E. Push Notifications, Notifications, Writing & Other Protected Collections
// ---------------------------------------------------------------------------

test('E1: push subscription ownership enforced and cross-account manipulation denied', async () => {
  const dbA = studentCtx(STUDENT_A_UID, STUDENT_A_SESSION).firestore();
  const dbB = studentCtx(STUDENT_B_UID, STUDENT_B_SESSION).firestore();

  // Owner reads and updates own subscription cleanly (userId immutable)
  await assertSucceeds(getDoc(doc(dbA, 'pushSubscriptions', 'ps_sub_a')));
  await assertSucceeds(
    updateDoc(doc(dbA, 'pushSubscriptions', 'ps_sub_a'), {
      enabled: true,
      revokedByDeviceSession: false,
      updatedAt: serverTimestamp(),
    })
  );

  // Owner cannot reassign userId to another account
  await assertFails(
    updateDoc(doc(dbA, 'pushSubscriptions', 'ps_sub_a'), {
      userId: STUDENT_B_UID,
      updatedAt: serverTimestamp(),
    })
  );

  // Student B cannot read, update, or delete Student A's push subscription or preferences
  await assertFails(getDoc(doc(dbB, 'pushSubscriptions', 'ps_sub_a')));
  await assertFails(
    updateDoc(doc(dbB, 'pushSubscriptions', 'ps_sub_a'), {
      enabled: false,
      updatedAt: serverTimestamp(),
    })
  );
  await assertFails(deleteDoc(doc(dbB, 'pushSubscriptions', 'ps_sub_a')));
  await assertFails(getDoc(doc(dbB, 'pushPreferences', STUDENT_A_UID)));
  await assertFails(
    setDoc(doc(dbB, 'pushSubscriptions', 'ps_spoof_b'), {
      id: 'ps_spoof_b',
      userId: STUDENT_A_UID,
      endpoint: 'https://fcm.googleapis.com/fcm/send/spoof-endpoint',
      endpointHash: 'b'.repeat(64),
      keys: { p256dh: VALID_P256DH, auth: VALID_AUTH_KEY },
      enabled: true,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    })
  );

  // Non-admin cannot access pushNotifications campaigns or paymentAiRetryJobs
  await assertFails(getDoc(doc(dbA, 'pushNotifications', 'camp_1')));
  await assertFails(getDoc(doc(dbA, 'paymentAiRetryJobs', 'pair_sub_a_1')));
  await assertFails(
    updateDoc(doc(googleAdminCtx(ADMIN_SESSION).firestore(), 'paymentAiRetryJobs', 'pair_sub_a_1'), {
      status: 'succeeded',
    })
  );
});

test('E2: notifications follow targetType/targetUserId rules, notificationReads isolated, and admin AI alert query succeeds', async () => {
  const dbA = studentCtx(STUDENT_A_UID, STUDENT_A_SESSION).firestore();
  const dbB = studentCtx(STUDENT_B_UID, STUDENT_B_SESSION).firestore();
  const dbAdmin = googleAdminCtx(ADMIN_SESSION).firestore();

  // Broadcast & own targeted notification readable by Student A
  await assertSucceeds(getDoc(doc(dbA, 'notifications', 'notif_all')));
  await assertSucceeds(getDoc(doc(dbA, 'notifications', 'notif_a')));
  await assertSucceeds(
    getDocs(query(collection(dbA, 'notifications'), where('targetUserId', '==', STUDENT_A_UID)))
  );

  // Student A can mark existing notification as read; Student B cannot read/modify Student A's read receipt
  await assertSucceeds(
    setDoc(doc(dbA, 'notificationReads', 'read_a_all'), {
      id: 'read_a_all',
      userId: STUDENT_A_UID,
      notificationId: 'notif_all',
      isRead: true,
      updatedAt: serverTimestamp(),
    })
  );
  await assertFails(getDoc(doc(dbB, 'notificationReads', 'read_a_all')));
  await assertFails(
    setDoc(doc(dbB, 'notificationReads', 'read_b_missing'), {
      id: 'read_b_missing',
      userId: STUDENT_B_UID,
      notificationId: 'notif_does_not_exist',
      isRead: true,
      updatedAt: serverTimestamp(),
    })
  );

  // Student B cannot read Student A's targeted notification or create broadcast notifications (DD-16)
  await assertFails(getDoc(doc(dbB, 'notifications', 'notif_a')));
  await assertFails(getDoc(doc(dbB, 'notifications', 'notif_admin_ai')));
  await assertFails(
    setDoc(doc(dbB, 'notifications', 'notif_spoof'), {
      id: 'notif_spoof',
      type: 'announcement',
      title: 'Fake',
      message: 'Fake broadcast',
      targetType: 'all',
      createdAt: serverTimestamp(),
    })
  );

  // Admin query matching AppContext.tsx returns the Payment AI permanent error alert
  const adminSnap = await assertSucceeds(
    getDocs(query(collection(dbAdmin, 'notifications'), where('targetUserId', '==', ADMIN_UID)))
  );
  assert.ok(adminSnap.docs.some((d) => d.id === 'notif_admin_ai'));
});

test('E3: writingSubmissions prevents student self-grading while allowing teacher review and blocking student Telegram log writes', async () => {
  const dbA = studentCtx(STUDENT_A_UID, STUDENT_A_SESSION).firestore();
  const dbTeacher = studentCtx(TEACHER_UID, TEACHER_SESSION).firestore();

  // DD-07: student cannot self-grade
  await assertFails(
    updateDoc(doc(dbA, 'writingSubmissions', 'ws_a_draft'), {
      overallScore: 100,
      teacherFeedback: 'Great!',
      status: 'reviewed',
      updatedAt: serverTimestamp(),
    })
  );

  // Student can edit own draft content and submit it
  await assertSucceeds(
    updateDoc(doc(dbA, 'writingSubmissions', 'ws_a_draft'), {
      content: 'Revised draft essay content.',
      wordCount: 4,
      status: 'submitted',
      updatedAt: serverTimestamp(),
    })
  );

  // Teacher can read and grade submission, read Telegram log, cannot mutate Telegram log
  await assertSucceeds(getDoc(doc(dbTeacher, 'writingSubmissions', 'ws_a_draft')));
  await assertSucceeds(
    updateDoc(doc(dbTeacher, 'writingSubmissions', 'ws_a_draft'), {
      overallScore: 88,
      teacherFeedback: 'Strong structure.',
      reviewedBy: TEACHER_UID,
      status: 'reviewed',
      updatedAt: serverTimestamp(),
    })
  );
  await assertSucceeds(getDoc(doc(dbTeacher, 'writingTelegramLogs', 'ws_a_draft')));
  await assertFails(getDoc(doc(dbA, 'writingTelegramLogs', 'ws_a_draft')));
  await assertFails(
    updateDoc(doc(dbTeacher, 'writingTelegramLogs', 'ws_a_draft'), {
      status: 'failed',
    })
  );
});

test('E4: studentProgress enforces membership/free-preview rules and public catalog writes are admin-only', async () => {
  const freeDb = studentCtx(FREE_UID, FREE_SESSION).firestore();
  const expiredDb = studentCtx(EXPIRED_UID, EXPIRED_SESSION).firestore();
  const activeDb = studentCtx(STUDENT_A_UID, STUDENT_A_SESSION).firestore();
  const anonDb = testEnv.unauthenticatedContext().firestore();
  const adminDb = googleAdminCtx(ADMIN_SESSION).firestore();

  // Free student can record level_test and free preview progress, denied paid lesson progress
  await assertSucceeds(
    setDoc(doc(freeDb, 'studentProgress', 'prog_free_test'), {
      id: 'prog_free_test',
      userId: FREE_UID,
      lessonId: 'level_test_1',
      module: 'level_test',
      completed: true,
      score: 75,
      totalQuestions: 100,
      updatedAt: serverTimestamp(),
    })
  );
  await assertSucceeds(
    setDoc(doc(freeDb, 'studentProgress', 'prog_free_prev'), {
      id: 'prog_free_prev',
      userId: FREE_UID,
      lessonId: 'lesson_free_1',
      module: 'reading',
      completed: true,
      score: 8,
      totalQuestions: 10,
      updatedAt: serverTimestamp(),
    })
  );
  await assertFails(
    setDoc(doc(freeDb, 'studentProgress', 'prog_free_paid'), {
      id: 'prog_free_paid',
      userId: FREE_UID,
      lessonId: 'lesson_paid_1',
      module: 'listening',
      completed: true,
      score: 9,
      totalQuestions: 10,
      updatedAt: serverTimestamp(),
    })
  );
  await assertFails(
    setDoc(doc(expiredDb, 'studentProgress', 'prog_exp_paid'), {
      id: 'prog_exp_paid',
      userId: EXPIRED_UID,
      lessonId: 'lesson_paid_1',
      module: 'listening',
      completed: true,
      score: 9,
      totalQuestions: 10,
      updatedAt: serverTimestamp(),
    })
  );
  await assertSucceeds(
    setDoc(doc(activeDb, 'studentProgress', 'prog_active_paid'), {
      id: 'prog_active_paid',
      userId: STUDENT_A_UID,
      lessonId: 'lesson_paid_1',
      module: 'listening',
      completed: true,
      score: 10,
      totalQuestions: 10,
      updatedAt: serverTimestamp(),
    })
  );

  // Public catalog readable when published, hidden when draft, admin-only writes
  await assertSucceeds(getDoc(doc(anonDb, 'levels', 'lvl_a2')));
  await assertFails(getDoc(doc(anonDb, 'levels', 'lvl_draft')));
  await assertSucceeds(getDoc(doc(anonDb, 'courses', 'course_pub')));
  await assertSucceeds(getDoc(doc(anonDb, 'membershipPlans', 'plan_pro')));
  await assertFails(getDoc(doc(anonDb, 'membershipPlans', 'plan_draft')));
  await assertFails(
    updateDoc(doc(activeDb, 'membershipPlans', 'plan_pro'), {
      name: 'Free Hacked',
      updatedAt: serverTimestamp(),
    })
  );
  await assertSucceeds(
    updateDoc(doc(adminDb, 'membershipPlans', 'plan_pro'), {
      name: 'Pro Plan Plus',
      updatedAt: serverTimestamp(),
    })
  );
});
