# Security Specification — EClub4U

## 1. Data Invariants
1. **User Profiles, Registration & Membership Status**: New `/users/{userId}` documents must start strictly with `role == 'student'` (unless created by admin), `membershipStatus == 'inactive'`, `membershipTier == 'free'`, and `lifetimeAccess == false`. Students can never self-approve membership (`membershipStatus == 'approved'`), modify `lifetimeAccess`, or change `role`. Transitioning `membershipStatus` from `'inactive'` or `'rejected'` to `'pending'` requires an atomic batch creating a matching `pending_verification` record in `/membershipSubscriptions/{pendingSubscriptionId}`.
2. **PII Isolation**: User emails, membership verification requests, payment screenshots, and contact messages are never exposed in public `list` queries. Only the record owner or a verified admin (`email_verified == true`) can read user profiles or their own `/membershipSubscriptions`; only admins can list all `/membershipSubscriptions` or `/contactMessages`.
3. **Paid Lesson Content Protection**: Full `/lessons/{lessonId}` documents (video URLs, audio URLs, PDFs, transcripts, passages, exercises) are denied by default to unauthenticated, `inactive`, `pending`, and `rejected` accounts. Only admins, teachers, or verified users with `membershipStatus == 'approved'` can read `/lessons`. Public navigation reads only metadata-only `/lessonCatalog/{lessonId}`.
4. **Writing Submissions & Progress Integrity**: Students can submit `/writingSubmissions/{submissionId}` and lesson `/studentProgress` only when `isApprovedMember()` (or teacher/admin). Placement level test progress (`module == 'level_test'`) remains available to verified signed-in students.
5. **CMS & Visual Editor Governance**: Only verified admins (`isAdmin()`) can create, edit, publish, or delete `/sitePages`, `/courses`, `/lessons`, `/lessonCatalog`, `/levels`, `/membershipPlans`, `/mediaItems`, and `/siteSettings`.
6. **Temporal & ID Integrity**: All document IDs are validated against `^[a-zA-Z0-9_\-]+$` (max 128 chars). All `createdAt` and `updatedAt` timestamps on protected writes enforce `request.time`.
7. **Saved Materials Privacy**: `/savedMaterials/{savedId}` documents are strictly isolated per student (`userId == request.auth.uid` for read, list, create, update, delete).
8. **Notification Isolation**: Only admins can create or manage `/notifications/{notificationId}`. Students can only read notifications where `targetType == 'all'` or `targetUserId == request.auth.uid`, and manage only their own `/notificationReads/{readId}` documents.

## 2. The "Dirty Dozen+" Attack Payloads
1. **Role & Membership Self-Escalation on Registration**: `POST /users/attacker` with `{ role: "admin", membershipStatus: "approved", membershipTier: "lifetime", lifetimeAccess: true }` -> `PERMISSION_DENIED`.
2. **Self-Approval Update Bypass**: `PATCH /users/student_uid` with `{ membershipStatus: "approved", lifetimeAccess: true }` -> `PERMISSION_DENIED`.
3. **Fake Pending Status Without Payment Submission**: `PATCH /users/student_uid` with `{ membershipStatus: "pending" }` without atomic `membershipSubscriptions` creation -> `PERMISSION_DENIED`.
4. **Direct Paid Lesson Scraping (Inactive / Pending / Logged-Out)**: `GET /lessons/lesson_listening_urban_design` or `LIST /lessons` as `inactive` or `pending` student -> `PERMISSION_DENIED`.
5. **Unverified Admin Email Spoof**: Request with `email: "tzhplayer6@gmail.com"` and `email_verified: false` -> `PERMISSION_DENIED`.
6. **Shadow Field Injection on Submission**: `POST /writingSubmissions/sub1` adding `{ isApproved: true, bonusPoints: 999 }` -> `PERMISSION_DENIED`.
7. **Student Self-Grading**: `PATCH /writingSubmissions/sub1` by student changing `overallScore` or `teacherFeedback` -> `PERMISSION_DENIED`.
8. **Cross-User Submission & Payment Screenshot Read**: Student B reading Student A's `/writingSubmissions/subA` or `/membershipSubscriptions/subA` -> `PERMISSION_DENIED`.
9. **ID Poisoning**: Creating `/courses/` with 500-char ID or `../evil` -> `PERMISSION_DENIED`.
10. **Resource Exhaustion (1MB String)**: Creating `/lessons/l1` or `/writingSubmissions/s1` with oversized `title` (5000 chars) -> `PERMISSION_DENIED`.
11. **Unauthenticated Visual Editor Mutation**: Anonymous user writing `/sitePages/home` -> `PERMISSION_DENIED`.
12. **Blanket User & Contact Scraping**: Non-admin running `list` on `/users` or `/contactMessages` -> `PERMISSION_DENIED`.
13. **Unverified Lifetime Payment Auto-Approval**: Student submitting `/membershipSubscriptions/sub1` with `{ paymentVerified: true, status: "verified" }` or updating `status` -> `PERMISSION_DENIED`.
14. **Cross-Student Saved Material Read/Write**: Student B reading or creating `/savedMaterials/bm_other` with `userId: studentA` -> `PERMISSION_DENIED`.
15. **Student Broadcast Announcement Spoof**: Student creating `/notifications/fake_alert` with `targetType: "all"` -> `PERMISSION_DENIED`.
16. **Targeted Notification Cross-User Read**: Student B reading a targeted notification belonging to Student A -> `PERMISSION_DENIED`.
17. **Invalid Theme Preference or Cross-User Theme Tampering**: Setting `themePreference: "neon"` on `/users/{uid}` or modifying `/siteSettings/global.themeConfig` as a non-admin -> `PERMISSION_DENIED`.

