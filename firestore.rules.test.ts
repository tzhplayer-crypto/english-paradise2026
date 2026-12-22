/**
 * Security Rule Verification Suite — EClub4U
 * Documents adversarial payload checks against DRAFT_firestore.rules / firestore.rules.
 */
export interface DirtyDozenCheck {
  id: string;
  targetPath: string;
  attackName: string;
  payload: Record<string, unknown>;
  expectedResult: 'PERMISSION_DENIED';
  enforcedBy: string;
}

export const dirtyDozenChecks: DirtyDozenCheck[] = [
  {
    id: 'DD-01',
    targetPath: '/users/attacker_uid',
    attackName: 'Role & Membership Self-Escalation on Registration',
    payload: {
      uid: 'attacker_uid',
      role: 'admin',
      membershipStatus: 'approved',
      membershipTier: 'lifetime',
      lifetimeAccess: true,
    },
    expectedResult: 'PERMISSION_DENIED',
    enforcedBy:
      "incoming().role == 'student' && incoming().membershipStatus == 'inactive' && incoming().membershipTier == 'free' && incoming().lifetimeAccess == false",
  },
  {
    id: 'DD-02',
    targetPath: '/users/student_uid',
    attackName: 'Student Self-Approval Update',
    payload: { membershipStatus: 'approved', lifetimeAccess: true, membershipTier: 'lifetime' },
    expectedResult: 'PERMISSION_DENIED',
    enforcedBy: 'Only isAdmin() can set membershipStatus to approved/rejected or modify membershipTier/lifetimeAccess',
  },
  {
    id: 'DD-03',
    targetPath: '/users/student_uid',
    attackName: 'Pending Status Without Atomic Payment Record',
    payload: { membershipStatus: 'pending', pendingSubscriptionId: 'nonexistent_sub' },
    expectedResult: 'PERMISSION_DENIED',
    enforcedBy: 'existsAfter() + getAfter() requires atomic pending_verification record in /membershipSubscriptions',
  },
  {
    id: 'DD-04',
    targetPath: '/lessons/lesson_listening_urban_design',
    attackName: 'Direct Paid Lesson Read by Inactive or Pending Student',
    payload: { action: 'get', callerMembershipStatus: 'pending' },
    expectedResult: 'PERMISSION_DENIED',
    enforcedBy: 'isApprovedMember() checks users/$(uid).membershipStatus == approved',
  },
  {
    id: 'DD-05',
    targetPath: '/sitePages/home',
    attackName: 'Unverified Admin Email Spoof',
    payload: { email: 'tzhplayer6@gmail.com', email_verified: false },
    expectedResult: 'PERMISSION_DENIED',
    enforcedBy: 'isVerified() requires request.auth.token.email_verified == true',
  },
  {
    id: 'DD-06',
    targetPath: '/writingSubmissions/sub_1',
    attackName: 'Shadow Field Injection',
    payload: { id: 'sub_1', isApproved: true, bonusPoints: 999 },
    expectedResult: 'PERMISSION_DENIED',
    enforcedBy: 'isValidWritingSubmission() strict data.keys().hasOnly(...)',
  },
  {
    id: 'DD-07',
    targetPath: '/writingSubmissions/sub_1',
    attackName: 'Student Self-Grading',
    payload: { overallScore: 100, teacherFeedback: 'A+', status: 'reviewed' },
    expectedResult: 'PERMISSION_DENIED',
    enforcedBy: 'Student create blocks teacherFeedback/overallScore; update restricts affectedKeys to content/wordCount/attachmentUrl/status',
  },
  {
    id: 'DD-08',
    targetPath: '/writingSubmissions/sub_other',
    attackName: 'Cross-User Submission Read',
    payload: { studentId: 'other_student_uid' },
    expectedResult: 'PERMISSION_DENIED',
    enforcedBy: 'existing().studentId == request.auth.uid || isTeacher()',
  },
  {
    id: 'DD-09',
    targetPath: '/courses/invalid..path',
    attackName: 'ID Poisoning',
    payload: { id: 'invalid..path' },
    expectedResult: 'PERMISSION_DENIED',
    enforcedBy: "isValidId(courseId) regex '^[a-zA-Z0-9_\\\\-]+$'",
  },
  {
    id: 'DD-10',
    targetPath: '/lessons/lesson_1',
    attackName: 'Resource Exhaustion Oversized Title',
    payload: { title: 'A'.repeat(5000) },
    expectedResult: 'PERMISSION_DENIED',
    enforcedBy: 'data.title.size() <= 200',
  },
  {
    id: 'DD-11',
    targetPath: '/users',
    attackName: 'Blanket User PII Scraping',
    payload: { query: 'all users' },
    expectedResult: 'PERMISSION_DENIED',
    enforcedBy: 'allow list: if isAdmin() || (isSignedIn() && existing().uid == request.auth.uid)',
  },
  {
    id: 'DD-12',
    targetPath: '/contactMessages/msg_1',
    attackName: 'Contact Message PII Leak',
    payload: { action: 'get' },
    expectedResult: 'PERMISSION_DENIED',
    enforcedBy: 'allow get, list: if isAdmin()',
  },
  {
    id: 'DD-13',
    targetPath: '/membershipSubscriptions/sub_bypass',
    attackName: 'Unverified Lifetime Payment Auto-Approval',
    payload: { paymentVerified: true, status: 'verified', membershipTier: 'lifetime' },
    expectedResult: 'PERMISSION_DENIED',
    enforcedBy: "incoming().paymentVerified == false && incoming().status == 'pending_verification' && owner cannot update approval",
  },
  {
    id: 'DD-14',
    targetPath: '/membershipSubscriptions',
    attackName: 'Unauthorized Listing of Private Payment Screenshots & Records',
    payload: { action: 'list' },
    expectedResult: 'PERMISSION_DENIED',
    enforcedBy: 'isSignedIn() && (existing().userId == request.auth.uid || isAdmin())',
  },
  {
    id: 'DD-15',
    targetPath: '/savedMaterials/bm_other',
    attackName: 'Cross-Student Saved Lesson & Note Access',
    payload: { userId: 'other_student_uid', category: 'vocabulary', title: 'Private note' },
    expectedResult: 'PERMISSION_DENIED',
    enforcedBy: 'existing().userId == request.auth.uid && incoming().userId == request.auth.uid',
  },
  {
    id: 'DD-16',
    targetPath: '/notifications/notif_spoof',
    attackName: 'Student Broadcast Notification Injection',
    payload: { type: 'announcement', targetType: 'all', title: 'Fake Notice' },
    expectedResult: 'PERMISSION_DENIED',
    enforcedBy: 'allow create: if isAdmin() && isValidAppNotification(incoming())',
  },
  {
    id: 'DD-17',
    targetPath: '/users/student_uid',
    attackName: 'Student Self-Modifying Membership Expiry Date',
    payload: { membershipExpiresAt: '2099-12-31T00:00:00Z' },
    expectedResult: 'PERMISSION_DENIED',
    enforcedBy: 'Owner affectedKeys allowlist excludes membershipExpiresAt and membershipStatus',
  },
  {
    id: 'DD-18',
    targetPath: '/users/student_uid',
    attackName: 'Invalid User Theme Preference Value',
    payload: { themePreference: 'neon_purple' },
    expectedResult: 'PERMISSION_DENIED',
    enforcedBy: "isValidUserProfile checks themePreference in ['light', 'dark', 'system']",
  },
  {
    id: 'DD-19',
    targetPath: '/siteSettings/global',
    attackName: 'Non-Admin Global Theme Palette Tampering',
    payload: { themeConfig: { defaultTheme: 'dark' } },
    expectedResult: 'PERMISSION_DENIED',
    enforcedBy: 'siteSettings write requires isAdmin()',
  },
  {
    id: 'DD-20',
    targetPath: '/lessons/lesson_listening_urban_design',
    attackName: 'Expired Member Direct Paid Lesson Read (membershipExpiresAtTs <= request.time)',
    payload: { membershipStatus: 'approved', membershipExpiresAtTs: '2020-01-01T00:00:00Z' },
    expectedResult: 'PERMISSION_DENIED',
    enforcedBy: 'hasApprovedUserDoc() requires isExplicitLifetime || (membershipExpiresAtTs is timestamp && membershipExpiresAtTs > request.time) || hasNoFiniteExpiry',
  },
  {
    id: 'DD-21',
    targetPath: '/writingSubmissions/sub_expired',
    attackName: 'Expired Member Writing Submission Create/Update',
    payload: { membershipStatus: 'approved', membershipExpiresAtTs: '2020-01-01T00:00:00Z' },
    expectedResult: 'PERMISSION_DENIED',
    enforcedBy: 'writingSubmissions create & student update require isApprovedMember()',
  },
  {
    id: 'DD-22',
    targetPath: '/studentProgress/prog_expired',
    attackName: 'Expired Member Paid Lesson Progress Write',
    payload: { module: 'listening', membershipStatus: 'approved', membershipExpiresAtTs: '2020-01-01T00:00:00Z' },
    expectedResult: 'PERMISSION_DENIED',
    enforcedBy: 'studentProgress create/update require level_test, free preview, or isApprovedMember()',
  },
  {
    id: 'DD-23',
    targetPath: '/users/student_uid',
    attackName: 'Student Self-Modifying membershipExpiresAtTs Timestamp',
    payload: { membershipExpiresAtTs: '2099-12-31T00:00:00Z' },
    expectedResult: 'PERMISSION_DENIED',
    enforcedBy: 'Owner create blocks non-null membershipExpiresAtTs; owner update affectedKeys allowlist excludes membershipExpiresAtTs',
  },
  {
    id: 'DD-24',
    targetPath: '/lessons/lesson_listening_urban_design',
    attackName: 'Unmigrated Finite-Term Member With String Expiry Only (No Timestamp)',
    payload: { membershipStatus: 'approved', lifetimeAccess: false, membershipExpiresAt: '2020-01-01T00:00:00Z' },
    expectedResult: 'PERMISSION_DENIED',
    enforcedBy: 'hasNoFiniteExpiry() rejects non-empty membershipExpiresAt when membershipExpiresAtTs is absent/null',
  },
  {
    id: 'DD-25',
    targetPath: '/users/student_uid',
    attackName: 'Non-Timestamp Type Injection Into membershipExpiresAtTs',
    payload: { membershipExpiresAtTs: 'not-a-timestamp' },
    expectedResult: 'PERMISSION_DENIED',
    enforcedBy: 'isValidUserProfile() requires membershipExpiresAtTs == null || membershipExpiresAtTs is timestamp',
  },
];

export interface ExpiryAccessCase {
  name: string;
  role: 'student' | 'teacher' | 'admin';
  userData: Record<string, unknown> | null;
  expectedApproved: boolean;
}

/**
 * Mirrors firestore.rules isExplicitLifetime / hasUnexpiredTimestamp /
 * hasNoFiniteExpiry / hasApprovedUserDoc / isApprovedMember semantics for
 * deterministic unit verification alongside ESLint rules checking.
 */
export function evaluateApprovedAccessMirror(
  role: 'student' | 'teacher' | 'admin',
  userData: Record<string, unknown> | null,
  requestTimeMs: number
): boolean {
  if (role === 'admin' || role === 'teacher') return true;
  if (!userData) return false;

  const hasLifetimeFlag = userData.lifetimeAccess === true;
  const legacyExpStr =
    typeof userData.membershipExpiresAt === 'string' ? userData.membershipExpiresAt : '';
  const tsVal = userData.membershipExpiresAtTs;
  const hasTs = tsVal instanceof Date && !Number.isNaN(tsVal.getTime());

  const isExplicitLifetime =
    hasLifetimeFlag ||
    (userData.membershipTier === 'lifetime' && legacyExpStr === '' && (tsVal === null || tsVal === undefined));
  const hasUnexpiredTimestamp = hasTs && tsVal.getTime() > requestTimeMs;
  const hasNoFiniteExpiry = legacyExpStr === '' && (tsVal === null || tsVal === undefined);

  if (userData.membershipStatus === 'approved') {
    return isExplicitLifetime || hasUnexpiredTimestamp || hasNoFiniteExpiry;
  }
  if (!('membershipStatus' in userData)) {
    return isExplicitLifetime;
  }
  return false;
}

export function canOwnerStartRenewalMirror(existing: Record<string, unknown>): boolean {
  const status = existing.membershipStatus;
  if (status === undefined || status === 'inactive' || status === 'rejected') return true;
  if (status !== 'approved') return false;
  const legacyExp = existing.membershipExpiresAt;
  const tsExp = existing.membershipExpiresAtTs;
  return (typeof legacyExp === 'string' && legacyExp !== '') || (tsExp instanceof Date && !Number.isNaN(tsExp.getTime()));
}

export function buildExpiryAccessMatrix(nowMs: number): ExpiryAccessCase[] {
  const future = new Date(nowMs + 86_400_000 * 30);
  const past = new Date(nowMs - 1_000);
  const exact = new Date(nowMs);
  return [
    {
      name: 'Active timed member (future Timestamp)',
      role: 'student',
      userData: {
        membershipStatus: 'approved',
        membershipTier: 'pro',
        lifetimeAccess: false,
        membershipExpiresAt: future.toISOString(),
        membershipExpiresAtTs: future,
      },
      expectedApproved: true,
    },
    {
      name: 'Expired timed member (past Timestamp)',
      role: 'student',
      userData: {
        membershipStatus: 'approved',
        membershipTier: 'pro',
        lifetimeAccess: false,
        membershipExpiresAt: past.toISOString(),
        membershipExpiresAtTs: past,
      },
      expectedApproved: false,
    },
    {
      name: 'Boundary timed member (Timestamp == request.time)',
      role: 'student',
      userData: {
        membershipStatus: 'approved',
        membershipTier: 'plus',
        lifetimeAccess: false,
        membershipExpiresAt: exact.toISOString(),
        membershipExpiresAtTs: exact,
      },
      expectedApproved: false,
    },
    {
      name: 'Lifetime member (lifetimeAccess: true, null Timestamp)',
      role: 'student',
      userData: {
        membershipStatus: 'approved',
        membershipTier: 'lifetime',
        lifetimeAccess: true,
        membershipExpiresAt: '',
        membershipExpiresAtTs: null,
      },
      expectedApproved: true,
    },
    {
      name: 'Legacy lifetime member (no membershipStatus, lifetimeAccess: true)',
      role: 'student',
      userData: {
        lifetimeAccess: true,
      },
      expectedApproved: true,
    },
    {
      name: 'Lifetime member with stale past Timestamp',
      role: 'student',
      userData: {
        membershipStatus: 'approved',
        membershipTier: 'lifetime',
        lifetimeAccess: true,
        membershipExpiresAt: '',
        membershipExpiresAtTs: past,
      },
      expectedApproved: true,
    },
    {
      name: 'Unmigrated finite member (string expiry only, no Timestamp)',
      role: 'student',
      userData: {
        membershipStatus: 'approved',
        membershipTier: 'pro',
        lifetimeAccess: false,
        membershipExpiresAt: future.toISOString(),
      },
      expectedApproved: false,
    },
    {
      name: 'Pending student denied',
      role: 'student',
      userData: {
        membershipStatus: 'pending',
        membershipTier: 'free',
        lifetimeAccess: false,
      },
      expectedApproved: false,
    },
    {
      name: 'Inactive student denied',
      role: 'student',
      userData: {
        membershipStatus: 'inactive',
        membershipTier: 'free',
        lifetimeAccess: false,
      },
      expectedApproved: false,
    },
    {
      name: 'Admin always allowed (even with expired doc)',
      role: 'admin',
      userData: {
        membershipStatus: 'approved',
        membershipExpiresAtTs: past,
      },
      expectedApproved: true,
    },
    {
      name: 'Teacher always allowed (even without user doc)',
      role: 'teacher',
      userData: null,
      expectedApproved: true,
    },
  ];
}

