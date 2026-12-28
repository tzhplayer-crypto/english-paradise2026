import type { Context, Hono } from 'hono';
import {
  getWorkerAdminEmail,
  HttpError,
  isValidFirestoreId,
  type VerifiedFirebaseCaller,
  type WorkerEnv,
} from './types.ts';
import {
  hasServiceAccountSecret,
  mintServiceAccountFirestoreToken,
  verifyBearerHeader,
} from './firebaseAuth.ts';
import {
  fromFirestoreDoc,
  fsCommit,
  fsDeleteDoc,
  fsGetDoc,
  fsListAllRawDocs,
  fsListDocs,
  fsQueryDocsByField,
  resolveCallerMembership,
} from './firestoreClient.ts';
import {
  acquireInFlightLock,
  heartbeatDeviceSessionAtomic,
  hitRateLimit,
  releaseInFlightLock,
  stateKvGet,
  stateKvSet,
} from './stateClient.ts';
import {
  enforceDeviceSessionForRequest,
  sanitizeDeviceSessionId,
} from './deviceSessionRoutes.ts';
import {
  base64UrlDecode,
  getVapidConfigStatus,
  getVapidPublicKey,
  sendWebPushNotification,
  sha256Hex,
  validatePushEndpoint,
  verifyVapidKeyPairMatches,
} from './webPush.ts';
import type {
  PushCampaign,
  PushCampaignStatus,
  PushCampaignTargetAudience,
  PushCategoryPreferences,
  PushDeliveryStats,
  PushMembershipGroup,
  PushNotificationCategory,
  PushPlatform,
  PushPreferences,
  UserProfile,
} from '../src/types.ts';

export const ALLOWED_PUSH_CATEGORIES: readonly PushNotificationCategory[] = [
  'new_lesson',
  'daily_reminder',
  'membership_update',
  'admin_announcement',
  'platform_update',
] as const;

const ALLOWED_PLATFORMS: readonly PushPlatform[] = [
  'android',
  'ios',
  'ipados',
  'windows',
  'macos',
  'linux',
  'unknown',
] as const;

const ALLOWED_AUDIENCES: readonly PushCampaignTargetAudience[] = [
  'all_opted_in',
  'specific_users',
  'membership_group',
] as const;

const ALLOWED_GROUPS: readonly PushMembershipGroup[] = [
  'all',
  'approved',
  'inactive',
  'pending',
  'rejected',
] as const;

const DEFAULT_PUSH_CATEGORIES: PushCategoryPreferences = {
  new_lesson: true,
  daily_reminder: true,
  membership_update: true,
  admin_announcement: true,
  platform_update: true,
};

const PUSH_SCHEDULE_QUEUE_KEY = 'push:schedule_queue_v1';
const PUSH_SENT_DEDUPE_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const MAX_TITLE_LEN = 80;
const MAX_MESSAGE_LEN = 240;
const MAX_DEST_URL_LEN = 200;
const PUSH_ICON_URL = '/icons/icon-192x192.png?v=ep20261226';

export type NotificationLanguage = 'en' | 'my';

export const RENEWAL_NOTIFICATION_MESSAGES: Record<
  NotificationLanguage,
  { title: string; body: string }
> = {
  en: {
    title: 'Membership Renewed',
    body: 'Your membership has been successfully renewed. Thank you for continuing to learn with English Paradise!',
  },
  my: {
    title: 'Membership သက်တမ်းတိုးပြီးပါပြီ',
    body: 'သင့် Membership သက်တမ်းတိုးခြင်း အောင်မြင်ပါပြီ။ English Paradise ကို ဆက်လက်အသုံးပြုပေးသည့်အတွက် ကျေးဇူးတင်ပါသည်။',
  },
};

export function normalizeNotificationLanguage(raw: unknown): NotificationLanguage {
  return raw === 'my' ? 'my' : 'en';
}

export async function getSavedUserLanguage(
  env: WorkerEnv,
  userId: string
): Promise<NotificationLanguage> {
  if (!userId || !isValidFirestoreId(userId)) return 'en';
  const stored = await stateKvGet<string>(env, `user_lang:${userId}`).catch(() => null);
  return normalizeNotificationLanguage(stored);
}

export async function setSavedUserLanguage(
  env: WorkerEnv,
  userId: string,
  lang: unknown
): Promise<NotificationLanguage> {
  const normalized = normalizeNotificationLanguage(lang);
  if (userId && isValidFirestoreId(userId)) {
    await stateKvSet(env, `user_lang:${userId}`, normalized, null).catch(() => {});
  }
  return normalized;
}

export interface MembershipRenewalNotificationResult {
  language: NotificationLanguage;
  alreadySent: boolean;
  inAppCreated: boolean;
  inAppNotificationId: string;
  pushSentCount: number;
  pushTargetedCount: number;
  pushFailedCount: number;
  pushExpiredCount: number;
  pushSkippedReason?: string;
}

/**
 * Automatically send an idempotent membership renewal/extension notification
 * via BOTH in-app Firestore `notifications` and the existing Web Push system
 * (`pushSubscriptions`, `pushPreferences`, category `membership_update`).
 *
 * Call ONLY AFTER the membership approval/extension has successfully committed to Firestore.
 */
export async function sendMembershipRenewalNotification(
  env: WorkerEnv,
  options: {
    subscriptionId: string;
    userId: string;
    actorEmailOrId?: string;
    adminBearerToken?: string;
    preferredLanguage?: NotificationLanguage;
  }
): Promise<MembershipRenewalNotificationResult> {
  const { subscriptionId, userId, actorEmailOrId, adminBearerToken } = options;
  const inAppNotificationId = `notif_renew_${subscriptionId}`;
  const defaultResult: MembershipRenewalNotificationResult = {
    language: 'en',
    alreadySent: false,
    inAppCreated: false,
    inAppNotificationId,
    pushSentCount: 0,
    pushTargetedCount: 0,
    pushFailedCount: 0,
    pushExpiredCount: 0,
  };

  if (
    !subscriptionId ||
    !isValidFirestoreId(subscriptionId) ||
    !userId ||
    userId === 'guest' ||
    !isValidFirestoreId(userId)
  ) {
    return { ...defaultResult, pushSkippedReason: 'invalid_target' };
  }

  const language = options.preferredLanguage
    ? normalizeNotificationLanguage(options.preferredLanguage)
    : await getSavedUserLanguage(env, userId);
  const copy = RENEWAL_NOTIFICATION_MESSAGES[language];

  const lockKey = `push:renewal_lock:${subscriptionId}`;
  const acquired = await acquireInFlightLock(env, lockKey, 30_000).catch(() => false);
  if (!acquired) {
    return {
      ...defaultResult,
      language,
      alreadySent: true,
      pushSkippedReason: 'already_in_flight',
    };
  }

  try {
    const dedupeEventKey = `push:renewal_done:${subscriptionId}`;
    const alreadyDone = await stateKvGet<boolean>(env, dedupeEventKey).catch(() => null);
    if (alreadyDone) {
      return {
        ...defaultResult,
        language,
        alreadySent: true,
        pushSkippedReason: 'duplicate_event',
      };
    }

    const saToken = await mintServiceAccountFirestoreToken(env).catch(() => null);
    const token = saToken || adminBearerToken || '';
    if (!token) {
      return {
        ...defaultResult,
        language,
        pushSkippedReason: 'firestore_token_unavailable',
      };
    }

    // Double-check Firestore for an existing deterministic notification doc (survives DO restarts)
    const existingInApp = await fsGetDoc<{ id: string }>(
      env,
      'notifications',
      inAppNotificationId,
      token
    ).catch(() => null);
    if (existingInApp) {
      await stateKvSet(env, dedupeEventKey, true, null).catch(() => {});
      return {
        ...defaultResult,
        language,
        alreadySent: true,
        inAppCreated: false,
        pushSkippedReason: 'duplicate_notification_doc',
      };
    }

    // 1. Create in-app notification in `notifications` (matches firestore.rules isValidAppNotification)
    let inAppCreated = false;
    try {
      await fsCommit(
        env,
        [
          {
            collection: 'notifications',
            docId: inAppNotificationId,
            fields: {
              id: inAppNotificationId,
              type: 'expiry',
              title: copy.title,
              message: copy.body,
              targetType: 'user',
              targetUserId: userId,
              actionRoute: '/portal',
              createdBy: (actorEmailOrId || 'system').slice(0, 128),
            },
            serverTimestampFields: ['createdAt'],
          },
        ],
        token
      );
      inAppCreated = true;
    } catch (err) {
      console.warn('[push:renewal] in-app notification create failed', subscriptionId, err);
    }

    // 2. Deliver Web Push respecting VAPID configuration, user preferences, and active subscriptions
    let pushSentCount = 0;
    let pushTargetedCount = 0;
    let pushFailedCount = 0;
    let pushExpiredCount = 0;
    let pushSkippedReason: string | undefined;

    const vapid = getVapidConfigStatus(env);
    if (!vapid.configured) {
      pushSkippedReason = 'vapid_not_configured';
    } else {
      const pref = await fsGetDoc<PushPreferences>(
        env,
        'pushPreferences',
        userId,
        token
      ).catch(() => null);
      const globallyEnabled = pref ? pref.enabled !== false : true;
      const categoryEnabled = pref?.categories
        ? pref.categories.membership_update !== false
        : true;

      if (!globallyEnabled) {
        pushSkippedReason = 'push_disabled_by_user';
      } else if (!categoryEnabled) {
        pushSkippedReason = 'category_disabled_by_user';
      } else {
        const userSubs = await fsQueryDocsByField<StoredPushSubscription>(
          env,
          'pushSubscriptions',
          'userId',
          userId,
          token,
          30
        ).catch(() => [] as StoredPushSubscription[]);

        const activeSubs = userSubs.filter(
          (sub) => sub && sub.enabled && sub.endpoint && sub.keys?.p256dh && sub.keys?.auth
        );
        pushTargetedCount = activeSubs.length;

        if (activeSubs.length === 0) {
          pushSkippedReason = 'no_active_subscriptions';
        } else {
          const campaignTag = `ep_renew_${subscriptionId}`.slice(0, 64);
          const expiredSubIds: string[] = [];

          for (const sub of activeSubs) {
            const devDedupeKey = `push:renewal_sent:${subscriptionId}:${sub.endpointHash}`;
            const sentBefore = await stateKvGet<boolean>(env, devDedupeKey).catch(() => null);
            if (sentBefore) {
              pushSentCount += 1;
              continue;
            }

            const logId = `renew_${subscriptionId}_${sub.endpointHash.slice(0, 20)}`;
            const sendRes = await sendWebPushNotification(
              env,
              {
                endpoint: sub.endpoint,
                p256dh: sub.keys.p256dh,
                auth: sub.keys.auth,
              },
              {
                title: copy.title,
                body: copy.body,
                url: '/portal',
                category: 'membership_update',
                campaignId: campaignTag,
                tag: campaignTag,
                icon: PUSH_ICON_URL,
                badge: PUSH_ICON_URL,
              }
            );

            if (sendRes.outcome === 'sent') {
              pushSentCount += 1;
              await stateKvSet(env, devDedupeKey, true, null).catch(() => {});
              await fsCommit(
                env,
                [
                  {
                    collection: 'pushDeliveryLogs',
                    docId: logId,
                    fields: {
                      id: logId,
                      campaignId: campaignTag,
                      userId: sub.userId,
                      subscriptionId: sub.id,
                      endpointHash: sub.endpointHash,
                      status: 'sent',
                      ...(sendRes.httpStatus ? { httpStatus: sendRes.httpStatus } : {}),
                    },
                    serverTimestampFields: ['attemptedAt'],
                  },
                ],
                token
              ).catch(() => {});
            } else if (sendRes.outcome === 'expired') {
              pushExpiredCount += 1;
              expiredSubIds.push(sub.id);
              await fsCommit(
                env,
                [
                  {
                    collection: 'pushDeliveryLogs',
                    docId: logId,
                    fields: {
                      id: logId,
                      campaignId: campaignTag,
                      userId: sub.userId,
                      subscriptionId: sub.id,
                      endpointHash: sub.endpointHash,
                      status: 'expired',
                      ...(sendRes.httpStatus ? { httpStatus: sendRes.httpStatus } : {}),
                      ...(sendRes.error ? { error: sendRes.error.slice(0, 280) } : {}),
                    },
                    serverTimestampFields: ['attemptedAt'],
                  },
                ],
                token
              ).catch(() => {});
            } else {
              pushFailedCount += 1;
              await fsCommit(
                env,
                [
                  {
                    collection: 'pushDeliveryLogs',
                    docId: logId,
                    fields: {
                      id: logId,
                      campaignId: campaignTag,
                      userId: sub.userId,
                      subscriptionId: sub.id,
                      endpointHash: sub.endpointHash,
                      status: 'failed',
                      ...(sendRes.httpStatus ? { httpStatus: sendRes.httpStatus } : {}),
                      ...(sendRes.error ? { error: sendRes.error.slice(0, 280) } : {}),
                    },
                    serverTimestampFields: ['attemptedAt'],
                  },
                ],
                token
              ).catch(() => {});
            }
          }

          for (const subId of expiredSubIds) {
            await fsDeleteDoc(env, 'pushSubscriptions', subId, token).catch(() => {});
          }
        }
      }
    }

    // Mark event processed persistently for idempotency when at least in-app creation or push handling completed
    await stateKvSet(env, dedupeEventKey, true, null).catch(() => {});

    return {
      language,
      alreadySent: false,
      inAppCreated,
      inAppNotificationId,
      pushSentCount,
      pushTargetedCount,
      pushFailedCount,
      pushExpiredCount,
      ...(pushSkippedReason ? { pushSkippedReason } : {}),
    };
  } finally {
    await releaseInFlightLock(env, lockKey).catch(() => {});
  }
}

export interface WritingFeedbackNotificationResult {
  language: NotificationLanguage;
  alreadySent: boolean;
  inAppCreated: boolean;
  inAppNotificationId: string;
  pushSentCount: number;
  pushTargetedCount: number;
  pushFailedCount: number;
  pushExpiredCount: number;
  pushCampaignRecorded: boolean;
  pushCampaignId: string;
  pushSkippedReason?: string;
}

function buildWritingFeedbackCopy(
  language: NotificationLanguage,
  status: 'reviewed' | 'needs_revision',
  rawLessonTitle?: string
): {
  inAppTitle: string;
  inAppBody: string;
  pushTitle: string;
  pushBody: string;
} {
  const safeTitle = (rawLessonTitle || 'Writing Assignment')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100) || 'Writing Assignment';

  if (language === 'my') {
    if (status === 'needs_revision') {
      return {
        inAppTitle: 'Writing ပြန်လည်ပြင်ဆင်ရန်',
        inAppBody: `"${safeTitle}" အတွက် ဆရာ၏ မှတ်ချက်ကို ကြည့်ရှုပြီး ပြန်လည်ပြင်ဆင်ပေးပါ။`,
        pushTitle: 'Writing ပြန်လည်ပြင်ဆင်ရန်'.slice(0, MAX_TITLE_LEN),
        pushBody: `"${safeTitle}" အတွက် ဆရာ၏ မှတ်ချက်ကို ကြည့်ရှုပြီး ပြန်လည်ပြင်ဆင်ပေးပါ။`.slice(
          0,
          MAX_MESSAGE_LEN
        ),
      };
    }
    return {
      inAppTitle: 'Writing စစ်ဆေးချက် ရရှိပါပြီ',
      inAppBody: `"${safeTitle}" အတွက် ဆရာ၏ စစ်ဆေးချက်နှင့် အမှတ်များကို ကြည့်ရှုနိုင်ပါပြီ။`,
      pushTitle: 'Writing စစ်ဆေးချက် ရရှိပါပြီ'.slice(0, MAX_TITLE_LEN),
      pushBody: `"${safeTitle}" အတွက် ဆရာ၏ စစ်ဆေးချက်နှင့် အမှတ်များကို ကြည့်ရှုနိုင်ပါပြီ။`.slice(
        0,
        MAX_MESSAGE_LEN
      ),
    };
  }

  if (status === 'needs_revision') {
    return {
      inAppTitle: 'Revision Requested on Writing',
      inAppBody: `Your teacher left feedback requesting a revision for "${safeTitle}". Open to view comments.`,
      pushTitle: 'Revision Requested on Writing'.slice(0, MAX_TITLE_LEN),
      pushBody: `Teacher feedback is available for "${safeTitle}". Open to review and revise.`.slice(
        0,
        MAX_MESSAGE_LEN
      ),
    };
  }
  return {
    inAppTitle: 'Writing Feedback Ready',
    inAppBody: `Teacher feedback is now available for "${safeTitle}". Open to view your score and comments.`,
    pushTitle: 'Writing Feedback Ready'.slice(0, MAX_TITLE_LEN),
    pushBody: `Teacher feedback is now available for "${safeTitle}". Open to view your feedback.`.slice(
      0,
      MAX_MESSAGE_LEN
    ),
  };
}

/**
 * Send an idempotent student notification after a teacher/admin saves writing feedback.
 * Uses:
 *   - In-app Firestore `notifications` (targeted strictly to `studentId`)
 *   - Existing Web Push infrastructure (`pushSubscriptions`, `pushPreferences`,
 *     `pushNotifications`, `pushDeliveryLogs`) using category `admin_announcement`
 *     so existing preference documents stay 100% compatible.
 * Never includes private teacher feedback text or scores in push payloads or history.
 */
export async function sendWritingFeedbackNotification(
  env: WorkerEnv,
  options: {
    submissionId: string;
    studentId: string;
    lessonId?: string;
    lessonTitle?: string;
    status: 'reviewed' | 'needs_revision';
    actorUid?: string;
    actorEmailOrId?: string;
    adminBearerToken?: string;
    preferredLanguage?: NotificationLanguage;
  }
): Promise<WritingFeedbackNotificationResult> {
  const { submissionId, studentId, lessonId, lessonTitle, status, actorUid, actorEmailOrId, adminBearerToken } =
    options;
  const safeSubSlug = submissionId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48);
  const campaignId = `wfb_${safeSubSlug}_${status}`.slice(0, 64);
  const inAppNotificationId = `notif_${campaignId}`;
  const defaultResult: WritingFeedbackNotificationResult = {
    language: 'en',
    alreadySent: false,
    inAppCreated: false,
    inAppNotificationId,
    pushSentCount: 0,
    pushTargetedCount: 0,
    pushFailedCount: 0,
    pushExpiredCount: 0,
    pushCampaignRecorded: false,
    pushCampaignId: campaignId,
  };

  if (
    !submissionId ||
    !isValidFirestoreId(submissionId) ||
    !studentId ||
    studentId === 'guest' ||
    !isValidFirestoreId(studentId) ||
    (status !== 'reviewed' && status !== 'needs_revision')
  ) {
    return { ...defaultResult, pushSkippedReason: 'invalid_target' };
  }

  const language = options.preferredLanguage
    ? normalizeNotificationLanguage(options.preferredLanguage)
    : await getSavedUserLanguage(env, studentId);
  const copy = buildWritingFeedbackCopy(language, status, lessonTitle);
  const rawRoute =
    lessonId && isValidFirestoreId(lessonId) ? `/writing/${lessonId}` : '/writing';
  const destinationUrl = sanitizePushDestinationUrl(rawRoute) || '/writing';

  const lockKey = `push:wfb_lock:${submissionId}:${status}`;
  const acquired = await acquireInFlightLock(env, lockKey, 30_000).catch(() => false);
  if (!acquired) {
    return {
      ...defaultResult,
      language,
      alreadySent: true,
      pushSkippedReason: 'already_in_flight',
    };
  }

  try {
    const dedupeEventKey = `push:wfb_done:${submissionId}:${status}`;
    const alreadyDone = await stateKvGet<boolean>(env, dedupeEventKey).catch(() => null);
    if (alreadyDone) {
      return {
        ...defaultResult,
        language,
        alreadySent: true,
        pushSkippedReason: 'duplicate_event',
      };
    }

    const saToken = await mintServiceAccountFirestoreToken(env).catch(() => null);
    const token = saToken || adminBearerToken || '';
    if (!token) {
      return {
        ...defaultResult,
        language,
        pushSkippedReason: 'firestore_token_unavailable',
      };
    }

    // Double-check Firestore for an existing deterministic notification doc (survives DO restarts)
    const existingInApp = await fsGetDoc<{ id: string }>(
      env,
      'notifications',
      inAppNotificationId,
      token
    ).catch(() => null);
    if (existingInApp) {
      await stateKvSet(env, dedupeEventKey, true, null).catch(() => {});
      return {
        ...defaultResult,
        language,
        alreadySent: true,
        pushSkippedReason: 'duplicate_notification_doc',
      };
    }

    // 1. In-app notification targeted STRICTLY to the student (`targetUserId: studentId`)
    let inAppCreated = false;
    try {
      await fsCommit(
        env,
        [
          {
            collection: 'notifications',
            docId: inAppNotificationId,
            fields: {
              id: inAppNotificationId,
              type: 'announcement',
              title: copy.inAppTitle.slice(0, 160),
              message: copy.inAppBody.slice(0, 2000),
              targetType: 'user',
              targetUserId: studentId,
              actionRoute: destinationUrl.slice(0, 160),
              createdBy: (actorEmailOrId || 'instructor').slice(0, 128),
            },
            serverTimestampFields: ['createdAt'],
          },
        ],
        token
      );
      inAppCreated = true;
    } catch (err) {
      console.warn('[push:writing-feedback] in-app notification create failed', submissionId, err);
    }

    // 2. Web Push delivery (independent of in-app notification result)
    let pushSentCount = 0;
    let pushTargetedCount = 0;
    let pushFailedCount = 0;
    let pushExpiredCount = 0;
    let pushSkippedPreferenceCount = 0;
    let pushSkippedReason: string | undefined;
    let pushCampaignRecorded = false;
    let lastPushError = '';

    try {
      const vapid = getVapidConfigStatus(env);
      if (!vapid.configured) {
        pushSkippedReason = 'vapid_not_configured';
      } else {
        const pref = await fsGetDoc<PushPreferences>(
          env,
          'pushPreferences',
          studentId,
          token
        ).catch(() => null);
        const globallyEnabled = pref ? pref.enabled !== false : true;
        const categoryEnabled = pref?.categories
          ? pref.categories.admin_announcement !== false
          : true;

        if (!globallyEnabled) {
          pushSkippedReason = 'push_disabled_by_user';
          pushSkippedPreferenceCount = 1;
        } else if (!categoryEnabled) {
          pushSkippedReason = 'category_disabled_by_user';
          pushSkippedPreferenceCount = 1;
        } else {
          const userSubs = await fsQueryDocsByField<StoredPushSubscription>(
            env,
            'pushSubscriptions',
            'userId',
            studentId,
            token,
            30
          ).catch(() => [] as StoredPushSubscription[]);

          const activeSubs = userSubs.filter(
            (sub) => sub && sub.enabled && sub.endpoint && sub.keys?.p256dh && sub.keys?.auth
          );
          pushTargetedCount = activeSubs.length;

          if (activeSubs.length === 0) {
            pushSkippedReason = 'no_active_subscriptions';
          } else {
            const expiredSubIds: string[] = [];

            for (const sub of activeSubs) {
              const devDedupeKey = `push:wfb_sent:${submissionId}:${status}:${sub.endpointHash}`;
              const sentBefore = await stateKvGet<boolean>(env, devDedupeKey).catch(() => null);
              if (sentBefore) {
                pushSentCount += 1;
                continue;
              }

              const logId = `${campaignId}_${sub.endpointHash.slice(0, 20)}`;
              const sendRes = await sendWebPushNotification(
                env,
                {
                  endpoint: sub.endpoint,
                  p256dh: sub.keys.p256dh,
                  auth: sub.keys.auth,
                },
                {
                  title: copy.pushTitle,
                  body: copy.pushBody,
                  url: destinationUrl,
                  category: 'admin_announcement',
                  campaignId,
                  tag: campaignId,
                  icon: PUSH_ICON_URL,
                  badge: PUSH_ICON_URL,
                }
              );

              if (sendRes.outcome === 'sent') {
                pushSentCount += 1;
                await stateKvSet(env, devDedupeKey, true, null).catch(() => {});
                await fsCommit(
                  env,
                  [
                    {
                      collection: 'pushDeliveryLogs',
                      docId: logId,
                      fields: {
                        id: logId,
                        campaignId,
                        userId: sub.userId,
                        subscriptionId: sub.id,
                        endpointHash: sub.endpointHash,
                        status: 'sent',
                        ...(sendRes.httpStatus ? { httpStatus: sendRes.httpStatus } : {}),
                      },
                      serverTimestampFields: ['attemptedAt'],
                    },
                  ],
                  token
                ).catch(() => {});
              } else if (sendRes.outcome === 'expired') {
                pushExpiredCount += 1;
                expiredSubIds.push(sub.id);
                lastPushError = sendRes.error || lastPushError;
                await fsCommit(
                  env,
                  [
                    {
                      collection: 'pushDeliveryLogs',
                      docId: logId,
                      fields: {
                        id: logId,
                        campaignId,
                        userId: sub.userId,
                        subscriptionId: sub.id,
                        endpointHash: sub.endpointHash,
                        status: 'expired',
                        ...(sendRes.httpStatus ? { httpStatus: sendRes.httpStatus } : {}),
                        ...(sendRes.error ? { error: sendRes.error.slice(0, 280) } : {}),
                      },
                      serverTimestampFields: ['attemptedAt'],
                    },
                  ],
                  token
                ).catch(() => {});
              } else {
                pushFailedCount += 1;
                lastPushError = sendRes.error || lastPushError;
                await fsCommit(
                  env,
                  [
                    {
                      collection: 'pushDeliveryLogs',
                      docId: logId,
                      fields: {
                        id: logId,
                        campaignId,
                        userId: sub.userId,
                        subscriptionId: sub.id,
                        endpointHash: sub.endpointHash,
                        status: 'failed',
                        ...(sendRes.httpStatus ? { httpStatus: sendRes.httpStatus } : {}),
                        ...(sendRes.error ? { error: sendRes.error.slice(0, 280) } : {}),
                      },
                      serverTimestampFields: ['attemptedAt'],
                    },
                  ],
                  token
                ).catch(() => {});
              }
            }

            for (const subId of expiredSubIds) {
              await fsDeleteDoc(env, 'pushSubscriptions', subId, token).catch(() => {});
            }
          }
        }
      }

      // Record a compact campaign audit doc in `pushNotifications` (without private feedback text)
      if (pushTargetedCount > 0 || pushSkippedPreferenceCount > 0) {
        const campaignStatus: PushCampaignStatus =
          pushSentCount > 0 && pushFailedCount === 0 && pushExpiredCount === 0
            ? 'sent'
            : pushSentCount > 0
              ? 'partially_sent'
              : pushSkippedPreferenceCount > 0
                ? 'cancelled'
                : 'failed';
        const nowIso = new Date().toISOString();
        const campaignFields: Record<string, unknown> = {
          id: campaignId,
          title: copy.pushTitle,
          message: copy.pushBody,
          category: 'admin_announcement',
          destinationUrl,
          targetAudience: 'specific_users',
          targetUserIds: [studentId],
          status: campaignStatus,
          deliveryStats: {
            targetedCount: pushTargetedCount,
            sentCount: pushSentCount,
            failedCount: pushFailedCount,
            expiredCount: pushExpiredCount,
            skippedPreferenceCount: pushSkippedPreferenceCount,
          },
          ...(pushSentCount > 0 ? { sentAt: nowIso } : {}),
          ...(lastPushError ? { lastError: lastPushError.slice(0, 400) } : {}),
          ...(actorUid ? { createdByUid: actorUid.slice(0, 128) } : {}),
          ...(actorEmailOrId ? { createdByEmail: actorEmailOrId.slice(0, 200) } : {}),
        };
        try {
          await fsCommit(
            env,
            [
              {
                collection: 'pushNotifications',
                docId: campaignId,
                fields: campaignFields,
                serverTimestampFields: ['createdAt', 'updatedAt'],
              },
            ],
            token
          );
          pushCampaignRecorded = true;
        } catch (err) {
          console.warn('[push:writing-feedback] campaign audit write failed', campaignId, err);
        }
      }
    } catch (err) {
      pushFailedCount += 1;
      pushSkippedReason = pushSkippedReason || 'push_delivery_error';
      console.warn('[push:writing-feedback] push delivery error', submissionId, err);
    }

    // Mark event processed when in-app succeeded, push succeeded, or user opted out via preferences.
    // Leave unmarked on total transient failure so a retry can succeed.
    if (
      inAppCreated ||
      pushSentCount > 0 ||
      pushSkippedReason === 'push_disabled_by_user' ||
      pushSkippedReason === 'category_disabled_by_user'
    ) {
      await stateKvSet(env, dedupeEventKey, true, null).catch(() => {});
    }

    return {
      language,
      alreadySent: false,
      inAppCreated,
      inAppNotificationId,
      pushSentCount,
      pushTargetedCount,
      pushFailedCount,
      pushExpiredCount,
      pushCampaignRecorded,
      pushCampaignId: campaignId,
      ...(pushSkippedReason ? { pushSkippedReason } : {}),
    };
  } finally {
    await releaseInFlightLock(env, lockKey).catch(() => {});
  }
}

async function fsListAllDocs<T>(
  env: WorkerEnv,
  collectionName: string,
  bearerToken: string,
  pageSize = 200,
  maxPages = 50
): Promise<T[]> {
  const raw = await fsListAllRawDocs(env, collectionName, bearerToken, pageSize, maxPages);
  return raw.map((item) =>
    fromFirestoreDoc<T>({
      name: `projects/_/databases/_/documents/${collectionName}/${item.id}`,
      fields: item.fields,
    })
  );
}

interface StoredPushSubscription {
  id: string;
  userId: string;
  endpoint: string;
  endpointHash: string;
  keys: {
    p256dh: string;
    auth: string;
  };
  platform?: PushPlatform;
  browser?: string;
  deviceLabel?: string;
  isStandalone?: boolean;
  deviceSessionId?: string;
  revokedByDeviceSession?: boolean;
  enabled: boolean;
  failureCount?: number;
  lastSuccessAt?: string;
  lastErrorAt?: string;
  lastErrorCode?: number;
  createdAt?: string;
  updatedAt?: string;
}

interface ScheduledQueueEntry {
  campaignId: string;
  scheduledAtMs: number;
}

function isPushCategory(raw: unknown): raw is PushNotificationCategory {
  return (
    typeof raw === 'string' &&
    (ALLOWED_PUSH_CATEGORIES as readonly string[]).includes(raw)
  );
}

function isPushPlatform(raw: unknown): raw is PushPlatform {
  return (
    typeof raw === 'string' && (ALLOWED_PLATFORMS as readonly string[]).includes(raw)
  );
}

function isTargetAudience(raw: unknown): raw is PushCampaignTargetAudience {
  return (
    typeof raw === 'string' && (ALLOWED_AUDIENCES as readonly string[]).includes(raw)
  );
}

function isMembershipGroup(raw: unknown): raw is PushMembershipGroup {
  return (
    typeof raw === 'string' && (ALLOWED_GROUPS as readonly string[]).includes(raw)
  );
}

/**
 * Strictly validates destination URL to prevent open redirects or javascript:/data: injection.
 */
export function sanitizePushDestinationUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_DEST_URL_LEN) return null;
  if (!trimmed.startsWith('/')) return null;
  if (trimmed.startsWith('//')) return null;
  if (/\\/.test(trimmed)) return null;
  if (/[\u0000-\u001F\u007F]/.test(trimmed)) return null;
  if (/^\/[a-z]+:/i.test(trimmed)) return null;
  return trimmed;
}

function normalizeCategories(raw: unknown): PushCategoryPreferences {
  const input = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return {
    new_lesson: typeof input.new_lesson === 'boolean' ? input.new_lesson : true,
    daily_reminder:
      typeof input.daily_reminder === 'boolean' ? input.daily_reminder : true,
    membership_update:
      typeof input.membership_update === 'boolean' ? input.membership_update : true,
    admin_announcement:
      typeof input.admin_announcement === 'boolean' ? input.admin_announcement : true,
    platform_update:
      typeof input.platform_update === 'boolean' ? input.platform_update : true,
  };
}

function generateCampaignId(): string {
  const buf = new Uint8Array(6);
  crypto.getRandomValues(buf);
  const rand = Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join('');
  return `pc_${Date.now()}_${rand}`;
}

function isAdminCaller(env: WorkerEnv, caller: VerifiedFirebaseCaller): boolean {
  const adminEmail = getWorkerAdminEmail(env);
  return (
    caller.emailVerified === true &&
    caller.email.trim().toLowerCase() === adminEmail &&
    (caller.signInProvider === 'google.com' ||
      (caller.signInProvider === 'custom' &&
        caller.deviceAuthProvider === 'google.com' &&
        Boolean(caller.deviceSessionId)))
  );
}

async function resolveAdminFirestoreToken(
  env: WorkerEnv,
  caller: VerifiedFirebaseCaller
): Promise<string> {
  if (hasServiceAccountSecret(env)) {
    try {
      const saToken = await mintServiceAccountFirestoreToken(env);
      if (saToken) return saToken;
    } catch {
      // Fall back to verified Admin ID token when SA token minting fails
    }
  }
  return caller.idToken;
}

async function resolveUserFirestoreToken(
  env: WorkerEnv,
  caller: VerifiedFirebaseCaller
): Promise<string> {
  if (hasServiceAccountSecret(env)) {
    try {
      const saToken = await mintServiceAccountFirestoreToken(env);
      if (saToken) return saToken;
    } catch {
      // Fall back to caller ID token
    }
  }
  return caller.idToken;
}

async function upsertScheduleQueueEntry(
  env: WorkerEnv,
  campaignId: string,
  scheduledAtMs: number | null
): Promise<void> {
  const current =
    (await stateKvGet<ScheduledQueueEntry[]>(env, PUSH_SCHEDULE_QUEUE_KEY).catch(() => null)) ||
    [];
  const filtered = current.filter((item) => item && item.campaignId !== campaignId);
  if (scheduledAtMs !== null && Number.isFinite(scheduledAtMs)) {
    filtered.push({ campaignId, scheduledAtMs });
    filtered.sort((a, b) => a.scheduledAtMs - b.scheduledAtMs);
  }
  await stateKvSet(env, PUSH_SCHEDULE_QUEUE_KEY, filtered.slice(0, 200));
}

function toTimestampMs(val: unknown): number {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string') {
    const ms = Date.parse(val);
    return Number.isNaN(ms) ? 0 : ms;
  }
  return 0;
}

function validateCampaignInput(body: Record<string, unknown>, isEdit: boolean): {
  title: string;
  message: string;
  category: PushNotificationCategory;
  destinationUrl: string;
  targetAudience: PushCampaignTargetAudience;
  targetUserIds: string[];
  targetMembershipGroup: PushMembershipGroup;
  scheduledAt?: string;
} {
  const title = typeof body.title === 'string' ? body.title.trim() : '';
  if (!title || title.length > MAX_TITLE_LEN) {
    throw new HttpError(400, `Title is required (1–${MAX_TITLE_LEN} characters).`);
  }

  const message = typeof body.message === 'string' ? body.message.trim() : '';
  if (!message || message.length > MAX_MESSAGE_LEN) {
    throw new HttpError(400, `Message is required (1–${MAX_MESSAGE_LEN} characters).`);
  }

  if (!isPushCategory(body.category)) {
    throw new HttpError(
      400,
      'Invalid category. Allowed: new_lesson, daily_reminder, membership_update, admin_announcement, platform_update.'
    );
  }

  const destinationUrl = sanitizePushDestinationUrl(body.destinationUrl || '/');
  if (!destinationUrl) {
    throw new HttpError(
      400,
      'Destination URL must be a safe relative English Paradise path starting with /.'
    );
  }

  const targetAudience: PushCampaignTargetAudience = isTargetAudience(body.targetAudience)
    ? body.targetAudience
    : 'all_opted_in';

  let targetUserIds: string[] = [];
  if (targetAudience === 'specific_users') {
    if (!Array.isArray(body.targetUserIds)) {
      throw new HttpError(400, 'Please select at least one recipient user.');
    }
    const cleaned = Array.from(
      new Set(
        body.targetUserIds
          .filter((id): id is string => typeof id === 'string')
          .map((id) => id.trim())
          .filter((id) => isValidFirestoreId(id))
      )
    );
    if (cleaned.length === 0) {
      throw new HttpError(400, 'Please select at least one valid recipient user.');
    }
    if (cleaned.length > 200) {
      throw new HttpError(400, 'A single campaign can target up to 200 specific users.');
    }
    targetUserIds = cleaned;
  }

  const targetMembershipGroup: PushMembershipGroup = isMembershipGroup(
    body.targetMembershipGroup
  )
    ? body.targetMembershipGroup
    : 'all';

  let scheduledAt: string | undefined;
  if (typeof body.scheduledAt === 'string' && body.scheduledAt.trim()) {
    const parsedMs = Date.parse(body.scheduledAt.trim());
    if (Number.isNaN(parsedMs)) {
      throw new HttpError(400, 'Scheduled date/time is invalid.');
    }
    if (!isEdit && parsedMs < Date.now() + 30_000) {
      throw new HttpError(400, 'Scheduled time must be at least 1 minute in the future.');
    }
    scheduledAt = new Date(parsedMs).toISOString();
  }

  return {
    title,
    message,
    category: body.category,
    destinationUrl,
    targetAudience,
    targetUserIds,
    targetMembershipGroup,
    scheduledAt,
  };
}

function matchesMembershipGroup(
  profile: UserProfile | undefined,
  group: PushMembershipGroup
): boolean {
  if (group === 'all') return true;
  const status = profile?.membershipStatus || 'inactive';
  if (group === 'approved') {
    return (
      status === 'approved' ||
      profile?.lifetimeAccess === true ||
      profile?.membershipTier === 'lifetime'
    );
  }
  return status === group;
}

async function dispatchCampaignCore(
  env: WorkerEnv,
  campaignId: string,
  bearerToken: string,
  options?: { onlyUserId?: string; forceImmediate?: boolean }
): Promise<{ campaign: PushCampaign; stats: PushDeliveryStats; vapidMissing?: boolean }> {
  const lockKey = `push:send:${campaignId}`;
  const acquired = await acquireInFlightLock(env, lockKey, 60_000);
  if (!acquired) {
    throw new HttpError(409, 'This notification campaign is already being sent.');
  }

  try {
    const existing = await fsGetDoc<PushCampaign>(
      env,
      'pushNotifications',
      campaignId,
      bearerToken
    );
    if (!existing) {
      throw new HttpError(404, 'Notification campaign not found.');
    }
    if (existing.status === 'cancelled') {
      throw new HttpError(409, 'Cancelled campaigns cannot be sent.');
    }
    if (existing.status === 'sent' && !options?.forceImmediate) {
      return {
        campaign: existing,
        stats: existing.deliveryStats || {
          targetedCount: 0,
          sentCount: 0,
          skippedPreferenceCount: 0,
          failedCount: 0,
          expiredCleanedCount: 0,
        },
      };
    }

    const vapid = getVapidConfigStatus(env);
    if (!vapid.configured) {
      const errMsg =
        vapid.reason ||
        `Missing Web Push secrets: ${vapid.missingSecrets.join(', ')}.`;
      const nowIso = new Date().toISOString();
      await fsCommit(
        env,
        [
          {
            collection: 'pushNotifications',
            docId: campaignId,
            fields: {
              status: 'failed',
              lastError: errMsg,
            },
            updateMaskPaths: ['status', 'lastError', 'updatedAt'],
            serverTimestampFields: ['updatedAt'],
            mustExist: true,
          },
        ],
        bearerToken
      );
      await upsertScheduleQueueEntry(env, campaignId, null);
      return {
        campaign: { ...existing, status: 'failed', lastError: errMsg, updatedAt: nowIso },
        stats: {
          targetedCount: 0,
          sentCount: 0,
          skippedPreferenceCount: 0,
          failedCount: 0,
          expiredCleanedCount: 0,
        },
        vapidMissing: true,
      };
    }

    // Mark as sending
    await fsCommit(
      env,
      [
        {
          collection: 'pushNotifications',
          docId: campaignId,
          fields: { status: 'sending', lastError: '' },
          updateMaskPaths: ['status', 'lastError', 'updatedAt'],
          serverTimestampFields: ['updatedAt'],
          mustExist: true,
        },
      ],
      bearerToken
    );

    const [allSubs, allPrefs, allUsers] = await Promise.all([
      fsListAllDocs<StoredPushSubscription>(env, 'pushSubscriptions', bearerToken),
      fsListAllDocs<PushPreferences>(env, 'pushPreferences', bearerToken).catch(() => []),
      existing.targetAudience === 'membership_group'
        ? fsListAllDocs<UserProfile>(env, 'users', bearerToken).catch(() => [])
        : Promise.resolve([] as UserProfile[]),
    ]);

    const prefMap = new Map<string, PushPreferences>();
    for (const p of allPrefs) {
      if (p && p.userId) prefMap.set(p.userId, p);
    }

    const userMap = new Map<string, UserProfile>();
    for (const u of allUsers) {
      if (u && u.uid) userMap.set(u.uid, u);
    }

    const targetUidSet =
      existing.targetAudience === 'specific_users'
        ? new Set(existing.targetUserIds || [])
        : null;

    const candidateSubs = allSubs.filter((sub) => {
      if (!sub || !sub.enabled || !sub.endpoint || !sub.keys?.p256dh || !sub.keys?.auth) {
        return false;
      }
      if (options?.onlyUserId && sub.userId !== options.onlyUserId) return false;
      if (targetUidSet && !targetUidSet.has(sub.userId)) return false;
      if (existing.targetAudience === 'membership_group') {
        const group = existing.targetMembershipGroup || 'all';
        if (!matchesMembershipGroup(userMap.get(sub.userId), group)) return false;
      }
      return true;
    });

    const stats: PushDeliveryStats = {
      targetedCount: candidateSubs.length,
      sentCount: 0,
      skippedPreferenceCount: 0,
      failedCount: 0,
      expiredCleanedCount: 0,
    };

    let lastError = '';
    const expiredSubIds: string[] = [];

    for (const sub of candidateSubs) {
      const pref = prefMap.get(sub.userId);
      const globallyEnabled = pref ? pref.enabled !== false : true;
      const categoryEnabled = pref?.categories
        ? pref.categories[existing.category] !== false
        : true;

      if (!globallyEnabled || !categoryEnabled) {
        stats.skippedPreferenceCount += 1;
        continue;
      }

      const dedupeKey = `push_sent:${campaignId}:${sub.endpointHash}`;
      const alreadySent = await stateKvGet<boolean>(env, dedupeKey).catch(() => null);
      if (alreadySent) {
        stats.sentCount += 1;
        continue;
      }

      const logId = `${campaignId}_${sub.endpointHash.slice(0, 24)}`;
      const sendRes = await sendWebPushNotification(
        env,
        {
          endpoint: sub.endpoint,
          p256dh: sub.keys.p256dh,
          auth: sub.keys.auth,
        },
        {
          title: existing.title,
          body: existing.message,
          url: existing.destinationUrl,
          category: existing.category,
          campaignId,
          tag: campaignId,
          icon: PUSH_ICON_URL,
          badge: PUSH_ICON_URL,
        }
      );

      if (sendRes.outcome === 'sent') {
        stats.sentCount += 1;
        await stateKvSet(env, dedupeKey, true, PUSH_SENT_DEDUPE_TTL_MS).catch(() => {});
        await fsCommit(
          env,
          [
            {
              collection: 'pushDeliveryLogs',
              docId: logId,
              fields: {
                id: logId,
                campaignId,
                userId: sub.userId,
                subscriptionId: sub.id,
                endpointHash: sub.endpointHash,
                status: 'sent',
                ...(sendRes.httpStatus ? { httpStatus: sendRes.httpStatus } : {}),
              },
              serverTimestampFields: ['attemptedAt'],
            },
            {
              collection: 'pushSubscriptions',
              docId: sub.id,
              fields: {
                failureCount: 0,
                lastSuccessAt: new Date().toISOString(),
              },
              updateMaskPaths: ['failureCount', 'lastSuccessAt', 'updatedAt'],
              serverTimestampFields: ['updatedAt'],
              mustExist: true,
            },
          ],
          bearerToken
        ).catch(() => {});
      } else if (sendRes.outcome === 'expired') {
        stats.expiredCleanedCount += 1;
        expiredSubIds.push(sub.id);
        await fsCommit(
          env,
          [
            {
              collection: 'pushDeliveryLogs',
              docId: logId,
              fields: {
                id: logId,
                campaignId,
                userId: sub.userId,
                subscriptionId: sub.id,
                endpointHash: sub.endpointHash,
                status: 'expired',
                ...(sendRes.httpStatus ? { httpStatus: sendRes.httpStatus } : {}),
                ...(sendRes.error ? { error: sendRes.error.slice(0, 280) } : {}),
              },
              serverTimestampFields: ['attemptedAt'],
            },
          ],
          bearerToken
        ).catch(() => {});
      } else {
        stats.failedCount += 1;
        lastError = sendRes.error || lastError;
        const nextFailureCount = Math.min((sub.failureCount || 0) + 1, 1000);
        await fsCommit(
          env,
          [
            {
              collection: 'pushDeliveryLogs',
              docId: logId,
              fields: {
                id: logId,
                campaignId,
                userId: sub.userId,
                subscriptionId: sub.id,
                endpointHash: sub.endpointHash,
                status: 'failed',
                ...(sendRes.httpStatus ? { httpStatus: sendRes.httpStatus } : {}),
                ...(sendRes.error ? { error: sendRes.error.slice(0, 280) } : {}),
              },
              serverTimestampFields: ['attemptedAt'],
            },
            {
              collection: 'pushSubscriptions',
              docId: sub.id,
              fields: {
                failureCount: nextFailureCount,
                lastErrorAt: new Date().toISOString(),
                ...(sendRes.httpStatus ? { lastErrorCode: sendRes.httpStatus } : {}),
              },
              updateMaskPaths: [
                'failureCount',
                'lastErrorAt',
                ...(sendRes.httpStatus ? ['lastErrorCode'] : []),
                'updatedAt',
              ],
              serverTimestampFields: ['updatedAt'],
              mustExist: true,
            },
          ],
          bearerToken
        ).catch(() => {});
      }
    }

    // Clean up expired/unsubscribed device tokens (404 / 410)
    for (const subId of expiredSubIds) {
      await fsDeleteDoc(env, 'pushSubscriptions', subId, bearerToken).catch(() => {});
    }

    let finalStatus: PushCampaignStatus = 'sent';
    if (stats.failedCount > 0 && stats.sentCount > 0) {
      finalStatus = 'partially_sent';
    } else if (stats.failedCount > 0 && stats.sentCount === 0) {
      finalStatus = 'failed';
    } else if (!lastError && stats.sentCount === 0 && stats.expiredCleanedCount === 0) {
      if (stats.targetedCount === 0) {
        lastError = 'No active subscribed devices matched this audience.';
      } else if (stats.skippedPreferenceCount === stats.targetedCount) {
        lastError = 'All targeted subscribers have this notification category disabled.';
      }
    }

    const sentAtIso = new Date().toISOString();
    await fsCommit(
      env,
      [
        {
          collection: 'pushNotifications',
          docId: campaignId,
          fields: {
            status: finalStatus,
            sentAt: sentAtIso,
            deliveryStats: stats,
            lastError: lastError.slice(0, 380),
          },
          updateMaskPaths: ['status', 'sentAt', 'deliveryStats', 'lastError', 'updatedAt'],
          serverTimestampFields: ['updatedAt'],
          mustExist: true,
        },
      ],
      bearerToken
    );

    await upsertScheduleQueueEntry(env, campaignId, null);

    return {
      campaign: {
        ...existing,
        status: finalStatus,
        sentAt: sentAtIso,
        deliveryStats: stats,
        lastError: lastError.slice(0, 380),
        updatedAt: sentAtIso,
      },
      stats,
    };
  } finally {
    await releaseInFlightLock(env, lockKey).catch(() => {});
  }
}

/**
 * Reliable Cloudflare Cron Trigger handler that dispatches due scheduled Web Push campaigns.
 * Never depends on browser timers or an open admin tab.
 */
export async function handleScheduledPush(env: WorkerEnv): Promise<void> {
  const vapid = getVapidConfigStatus(env);
  if (!vapid.configured) return;
  if (!hasServiceAccountSecret(env)) return;

  const acquired = await acquireInFlightLock(env, 'push:cron_dispatch', 55_000);
  if (!acquired) return;

  try {
    const nowMs = Date.now();
    const queue =
      (await stateKvGet<ScheduledQueueEntry[]>(env, PUSH_SCHEDULE_QUEUE_KEY).catch(() => null)) ||
      [];
    const dueIds = new Set(
      queue.filter((item) => item && item.scheduledAtMs <= nowMs).map((item) => item.campaignId)
    );

    const token = await mintServiceAccountFirestoreToken(env);
    if (!token) return;

    // Periodically reconcile scheduled campaigns from Firestore every ~5 minutes
    // even if a previous due campaign is still queued, so stuck items never starve new schedules.
    const lastReconcile =
      (await stateKvGet<number>(env, 'push:last_cron_reconcile').catch(() => 0)) || 0;
    if (nowMs - lastReconcile > 5 * 60 * 1000) {
      await stateKvSet(env, 'push:last_cron_reconcile', nowMs, 10 * 60 * 1000).catch(() => {});
      const scheduledDocs = await fsQueryDocsByField<PushCampaign>(
        env,
        'pushNotifications',
        'status',
        'scheduled',
        token,
        100
      ).catch(() => [] as PushCampaign[]);

      const rebuiltQueue: ScheduledQueueEntry[] = [];
      for (const doc of scheduledDocs) {
        const ms = doc.scheduledAt ? Date.parse(doc.scheduledAt) : NaN;
        if (Number.isFinite(ms)) {
          rebuiltQueue.push({ campaignId: doc.id, scheduledAtMs: ms });
          if (ms <= nowMs) {
            dueIds.add(doc.id);
          }
        }
      }
      rebuiltQueue.sort((a, b) => a.scheduledAtMs - b.scheduledAtMs);
      await stateKvSet(env, PUSH_SCHEDULE_QUEUE_KEY, rebuiltQueue.slice(0, 200)).catch(() => {});
    }

    for (const campaignId of dueIds) {
      try {
        const fresh = await fsGetDoc<PushCampaign>(
          env,
          'pushNotifications',
          campaignId,
          token
        );
        if (!fresh || fresh.status !== 'scheduled') {
          await upsertScheduleQueueEntry(env, campaignId, null);
          continue;
        }
        const schedMs = fresh.scheduledAt ? Date.parse(fresh.scheduledAt) : 0;
        if (schedMs > nowMs) {
          await upsertScheduleQueueEntry(env, campaignId, schedMs);
          continue;
        }
        await dispatchCampaignCore(env, campaignId, token);
      } catch (err) {
        console.error('[push:cron] failed dispatching campaign', campaignId, err);
      }
    }
  } finally {
    await releaseInFlightLock(env, 'push:cron_dispatch').catch(() => {});
  }
}

type PushHonoEnv = {
  Bindings: WorkerEnv;
  Variables: { verifiedCaller: VerifiedFirebaseCaller };
};
type PushHonoApp = Hono<PushHonoEnv>;
type PushHonoContext = Context<PushHonoEnv>;

function jsonErr(c: Context, err: unknown, fallback: string) {
  if (err instanceof HttpError) {
    return c.json({ error: err.message, ...(err.code ? { code: err.code } : {}) }, err.status as 400 | 401 | 403 | 404 | 409 | 429 | 500 | 503);
  }
  const msg = err instanceof Error ? err.message : fallback;
  return c.json({ error: msg || fallback }, 500);
}

async function requireUser(c: PushHonoContext): Promise<VerifiedFirebaseCaller> {
  const caller = await verifyBearerHeader(c.req.header('Authorization'), c.env);
  const check = await enforceDeviceSessionForRequest(
    c.env,
    caller.uid,
    c.req.header('X-Device-Session-Id'),
    caller.deviceSessionId,
    { failClosed: true }
  );
  if (!check.ok) {
    throw new HttpError(check.status, check.error, check.code);
  }
  return caller;
}

async function requireAdmin(c: PushHonoContext): Promise<{
  caller: VerifiedFirebaseCaller;
  token: string;
}> {
  const caller = await verifyBearerHeader(c.req.header('Authorization'), c.env);
  const check = await enforceDeviceSessionForRequest(
    c.env,
    caller.uid,
    c.req.header('X-Device-Session-Id'),
    caller.deviceSessionId,
    { failClosed: true }
  );
  if (!check.ok) {
    throw new HttpError(check.status, check.error, check.code);
  }
  if (!isAdminCaller(c.env, caller)) {
    throw new HttpError(403, 'Administrator access is required.');
  }
  const token = await resolveAdminFirestoreToken(c.env, caller);
  return { caller, token };
}

export function registerPushRoutes(app: PushHonoApp): void {
  // Public non-secret Web Push config (returns VAPID public key only — NEVER private key)
  app.get('/api/push/config', (c) => {
    const status = getVapidConfigStatus(c.env);
    return c.json({
      configured: status.configured,
      vapidPublicKey: status.configured ? getVapidPublicKey(c.env) : '',
      vapidPublicKeyConfigured: status.vapidPublicKeyConfigured,
      vapidPrivateKeyConfigured: status.vapidPrivateKeyConfigured,
      vapidSubjectConfigured: status.vapidSubjectConfigured,
      cronServiceAccountConfigured: status.cronServiceAccountConfigured,
      missingSecrets: status.missingSecrets,
      invalidConfig: status.invalidConfig,
      reason: status.reason,
    });
  });

  // Save authenticated user's preferred notification language ('en' | 'my')
  app.post('/api/push/language', async (c) => {
    try {
      const caller = await requireUser(c);
      const rl = await hitRateLimit(c.env, {
        bucket: `push_lang:${caller.uid}`,
        windowMs: 60_000,
        maxCount: 30,
      });
      if (!rl.allowed) {
        return c.json({ error: 'Too many language preference updates. Please wait.' }, 429);
      }
      const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
      if (body.language !== 'en' && body.language !== 'my') {
        return c.json({ error: 'Language must be "en" or "my".' }, 400);
      }
      const saved = await setSavedUserLanguage(c.env, caller.uid, body.language);
      return c.json({ ok: true, language: saved });
    } catch (err) {
      return jsonErr(c, err, 'Unable to save language preference.');
    }
  });

  // Subscribe current authenticated user's device
  app.post('/api/push/subscribe', async (c) => {
    try {
      const caller = await requireUser(c);
      const rl = await hitRateLimit(c.env, {
        bucket: `push_sub:${caller.uid}`,
        windowMs: 60_000,
        maxCount: 20,
      });
      if (!rl.allowed) {
        return c.json({ error: 'Too many subscription updates. Please wait a moment.' }, 429);
      }

      const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
      const subObj = (body.subscription && typeof body.subscription === 'object'
        ? body.subscription
        : body) as Record<string, unknown>;
      const endpoint = typeof subObj.endpoint === 'string' ? subObj.endpoint.trim() : '';
      const keysObj = (subObj.keys && typeof subObj.keys === 'object'
        ? subObj.keys
        : {}) as Record<string, unknown>;
      const p256dh = typeof keysObj.p256dh === 'string' ? keysObj.p256dh.trim() : '';
      const auth = typeof keysObj.auth === 'string' ? keysObj.auth.trim() : '';

      const endpointCheck = validatePushEndpoint(endpoint);
      if (!endpointCheck.valid) {
        throw new HttpError(400, endpointCheck.reason || 'Invalid push endpoint.');
      }
      if (p256dh.length < 16 || p256dh.length > 256 || auth.length < 8 || auth.length > 128) {
        throw new HttpError(400, 'Invalid Web Push subscription encryption keys.');
      }
      // Verify key byte lengths strictly
      try {
        const p256dhBytes = base64UrlDecode(p256dh);
        const authBytes = base64UrlDecode(auth);
        if (p256dhBytes.byteLength !== 65 || p256dhBytes[0] !== 0x04 || authBytes.byteLength !== 16) {
          throw new Error('Unexpected key length');
        }
      } catch {
        throw new HttpError(400, 'Subscription encryption keys are malformed.');
      }

      const endpointHash = await sha256Hex(endpoint);
      const subscriptionId = `ps_${endpointHash.slice(0, 24)}`;
      const platform: PushPlatform = isPushPlatform(body.platform) ? body.platform : 'unknown';
      const browser =
        typeof body.browser === 'string' ? body.browser.trim().slice(0, 64) : '';
      const deviceLabel =
        typeof body.deviceLabel === 'string' ? body.deviceLabel.trim().slice(0, 120) : '';
      const isStandalone = Boolean(body.isStandalone);
      const rawHeaderSessionId = (c.req.header('X-Device-Session-Id') || '').trim();
      const rawBodySessionId =
        typeof body.deviceSessionId === 'string' ? body.deviceSessionId.trim() : '';
      if (caller.deviceSessionId && rawBodySessionId && rawBodySessionId !== caller.deviceSessionId) {
        throw new HttpError(
          403,
          'Device session body does not match your authenticated session.',
          'DEVICE_SESSION_MISMATCH'
        );
      }
      if (rawHeaderSessionId && rawBodySessionId && rawHeaderSessionId !== rawBodySessionId) {
        throw new HttpError(
          403,
          'Device session header and request body do not match.',
          'DEVICE_SESSION_MISMATCH'
        );
      }
      const deviceSessionId =
        caller.deviceSessionId || sanitizeDeviceSessionId(rawHeaderSessionId) || '';

      const writeToken = await resolveUserFirestoreToken(c.env, caller);

      // Do not swallow non-404 errors (e.g. 403/500) so ownership checks fail closed.
      const existingSub = await fsGetDoc<StoredPushSubscription>(
        c.env,
        'pushSubscriptions',
        subscriptionId,
        writeToken
      );

      if (existingSub && existingSub.userId !== caller.uid) {
        throw new HttpError(
          409,
          'This browser subscription belongs to another account. Please sign out of that account or reset notifications in browser settings.',
          'PUSH_SUBSCRIPTION_OWNED_BY_ANOTHER_ACCOUNT'
        );
      }

      if (
        existingSub &&
        existingSub.enabled === true &&
        existingSub.revokedByDeviceSession !== true &&
        existingSub.deviceSessionId &&
        existingSub.deviceSessionId !== deviceSessionId
      ) {
        throw new HttpError(
          409,
          'This push subscription is actively bound to another device session.',
          'DEVICE_SUBSCRIPTION_CONFLICT'
        );
      }

      const subFields: Record<string, unknown> = {
        id: subscriptionId,
        userId: caller.uid,
        endpoint,
        endpointHash,
        keys: { p256dh, auth },
        platform,
        browser,
        deviceLabel,
        isStandalone,
        ...(deviceSessionId ? { deviceSessionId } : {}),
        enabled: true,
        revokedByDeviceSession: false,
        failureCount: 0,
      };

      const writes = [
        existingSub
          ? {
              collection: 'pushSubscriptions',
              docId: subscriptionId,
              fields: subFields,
              updateMaskPaths: [
                'endpoint',
                'endpointHash',
                'keys',
                'platform',
                'browser',
                'deviceLabel',
                'isStandalone',
                ...(deviceSessionId ? ['deviceSessionId'] : []),
                'enabled',
                'revokedByDeviceSession',
                'failureCount',
                'updatedAt',
              ],
              serverTimestampFields: ['updatedAt'],
              mustExist: true,
            }
          : {
              collection: 'pushSubscriptions',
              docId: subscriptionId,
              fields: subFields,
              serverTimestampFields: ['createdAt', 'updatedAt'],
              mustExist: false,
            },
      ];

      // Initialize default preferences if user has none yet
      const existingPref = await fsGetDoc<PushPreferences>(
        c.env,
        'pushPreferences',
        caller.uid,
        writeToken
      ).catch(() => null);

      if (!existingPref) {
        writes.push({
          collection: 'pushPreferences',
          docId: caller.uid,
          fields: {
            userId: caller.uid,
            enabled: true,
            categories: DEFAULT_PUSH_CATEGORIES,
          },
          serverTimestampFields: ['updatedAt'],
          mustExist: false,
        });
      }

      await fsCommit(c.env, writes, writeToken);

      if (deviceSessionId && c.env.CFO_STATE) {
        await heartbeatDeviceSessionAtomic(c.env, {
          userId: caller.uid,
          sessionId: deviceSessionId,
          pushSubscriptionId: subscriptionId,
        }).catch(() => {});
      }

      return c.json({
        ok: true,
        subscriptionId,
        enabled: true,
      });
    } catch (err) {
      return jsonErr(c, err, 'Unable to save push subscription.');
    }
  });

  // Unsubscribe current authenticated user's device
  app.post('/api/push/unsubscribe', async (c) => {
    try {
      const caller = await requireUser(c);
      const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
      const endpoint = typeof body.endpoint === 'string' ? body.endpoint.trim() : '';
      const subscriptionIdInput =
        typeof body.subscriptionId === 'string' ? body.subscriptionId.trim() : '';
      const writeToken = await resolveUserFirestoreToken(c.env, caller);

      if (subscriptionIdInput) {
        if (!isValidFirestoreId(subscriptionIdInput) || !subscriptionIdInput.startsWith('ps_')) {
          throw new HttpError(400, 'Invalid subscription identifier.');
        }
        const existingSub = await fsGetDoc<StoredPushSubscription>(
          c.env,
          'pushSubscriptions',
          subscriptionIdInput,
          writeToken
        ).catch(() => null);
        if (existingSub && existingSub.userId === caller.uid) {
          await fsDeleteDoc(c.env, 'pushSubscriptions', subscriptionIdInput, writeToken);
          return c.json({ ok: true, removed: true, subscriptionId: subscriptionIdInput });
        }
        return c.json({ ok: true, removed: false, subscriptionId: subscriptionIdInput });
      }

      if (endpoint) {
        const endpointHash = await sha256Hex(endpoint);
        const subscriptionId = `ps_${endpointHash.slice(0, 24)}`;
        const existingSub = await fsGetDoc<StoredPushSubscription>(
          c.env,
          'pushSubscriptions',
          subscriptionId,
          writeToken
        ).catch(() => null);
        if (existingSub && existingSub.userId === caller.uid) {
          await fsDeleteDoc(c.env, 'pushSubscriptions', subscriptionId, writeToken);
        }
        return c.json({ ok: true, removed: Boolean(existingSub && existingSub.userId === caller.uid) });
      }

      if (body.allDevices === true) {
        const subs = await fsQueryDocsByField<StoredPushSubscription>(
          c.env,
          'pushSubscriptions',
          'userId',
          caller.uid,
          writeToken,
          50
        ).catch(() => [] as StoredPushSubscription[]);
        for (const sub of subs) {
          await fsDeleteDoc(c.env, 'pushSubscriptions', sub.id, writeToken).catch(() => {});
        }
        return c.json({ ok: true, removedCount: subs.length });
      }

      throw new HttpError(
        400,
        'Provide a subscription endpoint, subscriptionId, or set allDevices=true.'
      );
    } catch (err) {
      return jsonErr(c, err, 'Unable to remove push subscription.');
    }
  });

  // Get authenticated user's push preferences & device summary (never returns endpoints/keys)
  app.get('/api/push/preferences', async (c) => {
    try {
      const caller = await requireUser(c);
      const readToken = await resolveUserFirestoreToken(c.env, caller);

      let firestoreError = '';
      const [pref, subs] = await Promise.all([
        fsGetDoc<PushPreferences>(c.env, 'pushPreferences', caller.uid, readToken).catch((err) => {
          firestoreError = err instanceof Error ? err.message : 'Unable to read push preferences.';
          return null;
        }),
        fsQueryDocsByField<StoredPushSubscription>(
          c.env,
          'pushSubscriptions',
          'userId',
          caller.uid,
          readToken,
          50
        ).catch((err) => {
          firestoreError =
            firestoreError ||
            (err instanceof Error ? err.message : 'Unable to read push subscriptions.');
          return [] as StoredPushSubscription[];
        }),
      ]);

      return c.json({
        preferences: pref || {
          userId: caller.uid,
          enabled: true,
          categories: DEFAULT_PUSH_CATEGORIES,
        },
        deviceCount: subs.filter((s) => s && s.enabled).length,
        devices: subs.map((s) => ({
          id: s.id,
          platform: s.platform || 'unknown',
          browser: s.browser || '',
          deviceLabel: s.deviceLabel || '',
          isStandalone: Boolean(s.isStandalone),
          enabled: Boolean(s.enabled),
          updatedAt: s.updatedAt || s.createdAt || '',
        })),
        ...(firestoreError ? { firestoreError } : {}),
      });
    } catch (err) {
      return jsonErr(c, err, 'Unable to load notification preferences.');
    }
  });

  // Update authenticated user's notification category preferences
  app.put('/api/push/preferences', async (c) => {
    try {
      const caller = await requireUser(c);
      const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
      const enabled = typeof body.enabled === 'boolean' ? body.enabled : true;
      const categories = normalizeCategories(body.categories);

      const writeToken = await resolveUserFirestoreToken(c.env, caller);

      await fsCommit(
        c.env,
        [
          {
            collection: 'pushPreferences',
            docId: caller.uid,
            fields: {
              userId: caller.uid,
              enabled,
              categories,
            },
            serverTimestampFields: ['updatedAt'],
          },
        ],
        writeToken
      );

      return c.json({
        ok: true,
        preferences: {
          userId: caller.uid,
          enabled,
          categories,
        },
      });
    } catch (err) {
      return jsonErr(c, err, 'Unable to update notification preferences.');
    }
  });

  // Admin: Web Push configuration & subscriber counts (NEVER exposes endpoints/keys or private secrets)
  app.get('/api/admin/push/status', async (c) => {
    try {
      const { token } = await requireAdmin(c);
      const status = getVapidConfigStatus(c.env);
      let firestoreError = '';
      const subs = await fsListAllDocs<StoredPushSubscription>(
        c.env,
        'pushSubscriptions',
        token
      ).catch((err) => {
        firestoreError = err instanceof Error ? err.message : 'Unable to read pushSubscriptions.';
        return [] as StoredPushSubscription[];
      });
      const activeSubs = subs.filter((s) => s && s.enabled);
      const uniqueSubscribers = new Set(activeSubs.map((s) => s.userId)).size;

      let keyPairCheck: { matches: boolean; error?: string } | null = null;
      if (status.configured) {
        keyPairCheck = await verifyVapidKeyPairMatches(
          getVapidPublicKey(c.env),
          (c.env.VAPID_PRIVATE_KEY || '').trim()
        );
      }

      const invalidConfig = [...status.invalidConfig];
      if (keyPairCheck && !keyPairCheck.matches && keyPairCheck.error) {
        invalidConfig.push(keyPairCheck.error);
      }

      return c.json({
        ...status,
        configured: status.configured && (keyPairCheck ? keyPairCheck.matches : true),
        invalidConfig,
        reason:
          status.reason ||
          (keyPairCheck && !keyPairCheck.matches ? keyPairCheck.error : undefined),
        totalSubscriptions: subs.length,
        activeSubscriptions: activeSubs.length,
        uniqueSubscribers,
        ...(firestoreError ? { firestoreError } : {}),
      });
    } catch (err) {
      return jsonErr(c, err, 'Unable to load Web Push status.');
    }
  });

  // Admin: List campaigns
  app.get('/api/admin/push/campaigns', async (c) => {
    try {
      const { token } = await requireAdmin(c);
      const campaigns = await fsListDocs<PushCampaign>(
        c.env,
        'pushNotifications',
        token,
        200
      );
      campaigns.sort((a, b) => toTimestampMs(b.createdAt) - toTimestampMs(a.createdAt));
      return c.json({ campaigns });
    } catch (err) {
      return jsonErr(c, err, 'Unable to load push campaigns.');
    }
  });

  // Admin: Create campaign (draft, scheduled, or immediate send)
  app.post('/api/admin/push/campaigns', async (c) => {
    try {
      const { caller, token } = await requireAdmin(c);
      const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
      const mode =
        body.mode === 'send_now' || body.mode === 'scheduled' || body.mode === 'draft'
          ? body.mode
          : 'draft';

      const validated = validateCampaignInput(body, false);
      if (mode === 'scheduled' && !validated.scheduledAt) {
        throw new HttpError(400, 'Please choose a future date and time to schedule this notification.');
      }

      const campaignId = generateCampaignId();
      const initialStatus: PushCampaignStatus =
        mode === 'scheduled' ? 'scheduled' : 'draft';

      const fields: Record<string, unknown> = {
        id: campaignId,
        title: validated.title,
        message: validated.message,
        category: validated.category,
        destinationUrl: validated.destinationUrl,
        targetAudience: validated.targetAudience,
        targetUserIds: validated.targetUserIds,
        targetMembershipGroup: validated.targetMembershipGroup,
        status: initialStatus,
        ...(validated.scheduledAt ? { scheduledAt: validated.scheduledAt } : {}),
        createdByUid: caller.uid,
        createdByEmail: caller.email,
      };

      await fsCommit(
        c.env,
        [
          {
            collection: 'pushNotifications',
            docId: campaignId,
            fields,
            serverTimestampFields: ['createdAt', 'updatedAt'],
          },
        ],
        token
      );

      if (mode === 'scheduled' && validated.scheduledAt) {
        await upsertScheduleQueueEntry(
          c.env,
          campaignId,
          Date.parse(validated.scheduledAt)
        );
      }

      if (mode === 'send_now') {
        const result = await dispatchCampaignCore(c.env, campaignId, token);
        return c.json({
          ok: true,
          campaign: result.campaign,
          stats: result.stats,
          vapidMissing: Boolean(result.vapidMissing),
        });
      }

      const nowIso = new Date().toISOString();
      return c.json({
        ok: true,
        campaign: { ...fields, createdAt: nowIso, updatedAt: nowIso },
      });
    } catch (err) {
      return jsonErr(c, err, 'Unable to create push campaign.');
    }
  });

  // Admin: Edit draft or scheduled campaign before sending
  app.put('/api/admin/push/campaigns/:id', async (c) => {
    try {
      const { token } = await requireAdmin(c);
      const campaignId = c.req.param('id') || '';
      if (!isValidFirestoreId(campaignId)) {
        throw new HttpError(400, 'Invalid campaign ID.');
      }

      const existing = await fsGetDoc<PushCampaign>(
        c.env,
        'pushNotifications',
        campaignId,
        token
      );
      if (!existing) {
        throw new HttpError(404, 'Campaign not found.');
      }
      if (existing.status !== 'draft' && existing.status !== 'scheduled') {
        throw new HttpError(
          409,
          'Only draft or scheduled notifications can be edited before sending.'
        );
      }

      const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
      const validated = validateCampaignInput(body, true);

      let nextStatus: PushCampaignStatus = existing.status;
      if (body.mode === 'scheduled') {
        if (!validated.scheduledAt) {
          throw new HttpError(400, 'Please specify a scheduled date and time.');
        }
        nextStatus = 'scheduled';
      } else if (body.mode === 'draft') {
        nextStatus = 'draft';
      }

      const fields: Record<string, unknown> = {
        title: validated.title,
        message: validated.message,
        category: validated.category,
        destinationUrl: validated.destinationUrl,
        targetAudience: validated.targetAudience,
        targetUserIds: validated.targetUserIds,
        targetMembershipGroup: validated.targetMembershipGroup,
        status: nextStatus,
        scheduledAt: validated.scheduledAt || '',
      };

      await fsCommit(
        c.env,
        [
          {
            collection: 'pushNotifications',
            docId: campaignId,
            fields,
            updateMaskPaths: [
              'title',
              'message',
              'category',
              'destinationUrl',
              'targetAudience',
              'targetUserIds',
              'targetMembershipGroup',
              'status',
              'scheduledAt',
              'updatedAt',
            ],
            serverTimestampFields: ['updatedAt'],
            mustExist: true,
          },
        ],
        token
      );

      if (nextStatus === 'scheduled' && validated.scheduledAt) {
        await upsertScheduleQueueEntry(
          c.env,
          campaignId,
          Date.parse(validated.scheduledAt)
        );
      } else {
        await upsertScheduleQueueEntry(c.env, campaignId, null);
      }

      return c.json({
        ok: true,
        campaign: { ...existing, ...fields, updatedAt: new Date().toISOString() },
      });
    } catch (err) {
      return jsonErr(c, err, 'Unable to update push campaign.');
    }
  });

  // Admin: Send an existing draft or scheduled campaign immediately
  app.post('/api/admin/push/campaigns/:id/send', async (c) => {
    try {
      const { token } = await requireAdmin(c);
      const campaignId = c.req.param('id') || '';
      if (!isValidFirestoreId(campaignId)) {
        throw new HttpError(400, 'Invalid campaign ID.');
      }
      const result = await dispatchCampaignCore(c.env, campaignId, token);
      return c.json({
        ok: true,
        campaign: result.campaign,
        stats: result.stats,
        vapidMissing: Boolean(result.vapidMissing),
      });
    } catch (err) {
      return jsonErr(c, err, 'Unable to send push campaign.');
    }
  });

  // Admin: Cancel a scheduled campaign
  app.post('/api/admin/push/campaigns/:id/cancel', async (c) => {
    try {
      const { token } = await requireAdmin(c);
      const campaignId = c.req.param('id') || '';
      if (!isValidFirestoreId(campaignId)) {
        throw new HttpError(400, 'Invalid campaign ID.');
      }
      const existing = await fsGetDoc<PushCampaign>(
        c.env,
        'pushNotifications',
        campaignId,
        token
      );
      if (!existing) {
        throw new HttpError(404, 'Campaign not found.');
      }
      if (existing.status !== 'scheduled' && existing.status !== 'draft') {
        throw new HttpError(409, 'Only draft or scheduled campaigns can be cancelled.');
      }

      const cancelledAt = new Date().toISOString();
      await fsCommit(
        c.env,
        [
          {
            collection: 'pushNotifications',
            docId: campaignId,
            fields: {
              status: 'cancelled',
              cancelledAt,
            },
            updateMaskPaths: ['status', 'cancelledAt', 'updatedAt'],
            serverTimestampFields: ['updatedAt'],
            mustExist: true,
          },
        ],
        token
      );
      await upsertScheduleQueueEntry(c.env, campaignId, null);

      return c.json({
        ok: true,
        campaign: { ...existing, status: 'cancelled', cancelledAt, updatedAt: cancelledAt },
      });
    } catch (err) {
      return jsonErr(c, err, 'Unable to cancel push campaign.');
    }
  });

  // Admin: Delete a campaign (not currently sending)
  app.delete('/api/admin/push/campaigns/:id', async (c) => {
    try {
      const { token } = await requireAdmin(c);
      const campaignId = c.req.param('id') || '';
      if (!isValidFirestoreId(campaignId)) {
        throw new HttpError(400, 'Invalid campaign ID.');
      }
      const existing = await fsGetDoc<PushCampaign>(
        c.env,
        'pushNotifications',
        campaignId,
        token
      );
      if (existing?.status === 'sending') {
        throw new HttpError(409, 'Cannot delete a campaign while it is sending.');
      }
      await fsDeleteDoc(c.env, 'pushNotifications', campaignId, token);
      await upsertScheduleQueueEntry(c.env, campaignId, null);
      return c.json({ ok: true });
    } catch (err) {
      return jsonErr(c, err, 'Unable to delete push campaign.');
    }
  });

  // Admin: Send a real test Web Push notification strictly to the Admin's own devices
  app.post('/api/admin/push/test-self', async (c) => {
    try {
      const { caller, token } = await requireAdmin(c);
      const vapid = getVapidConfigStatus(c.env);
      if (!vapid.configured) {
        return c.json(
          {
            ok: false,
            vapidMissing: true,
            missingSecrets: vapid.missingSecrets,
            invalidConfig: vapid.invalidConfig,
            error:
              vapid.reason ||
              `Missing Web Push secrets: ${vapid.missingSecrets.join(', ')}.`,
            setupInstructions: vapid.setupInstructions,
          },
          503
        );
      }

      const keyPairCheck = await verifyVapidKeyPairMatches(
        getVapidPublicKey(c.env),
        (c.env.VAPID_PRIVATE_KEY || '').trim()
      );
      if (!keyPairCheck.matches) {
        return c.json(
          {
            ok: false,
            vapidMissing: false,
            invalidConfig: [keyPairCheck.error || 'VAPID keypair mismatch.'],
            error: keyPairCheck.error || 'VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY do not match.',
            setupInstructions: vapid.setupInstructions,
          },
          503
        );
      }

      const subs = await fsQueryDocsByField<StoredPushSubscription>(
        c.env,
        'pushSubscriptions',
        'userId',
        caller.uid,
        token,
        20
      );
      const active = subs.filter((s) => s && s.enabled);
      if (active.length === 0) {
        return c.json(
          {
            ok: false,
            error:
              'No active push subscription found on your admin account. Enable push notifications in your Student Portal Notifications tab first.',
          },
          404
        );
      }

      let sent = 0;
      let expired = 0;
      let failed = 0;
      let lastError = '';

      for (const sub of active) {
        const res = await sendWebPushNotification(
          c.env,
          {
            endpoint: sub.endpoint,
            p256dh: sub.keys.p256dh,
            auth: sub.keys.auth,
          },
          {
            title: 'English Paradise Test Alert',
            body: 'Web Push delivery is active and working on this device.',
            url: '/admin/push',
            category: 'admin_announcement',
            tag: `ep-test-${Date.now()}`,
            icon: PUSH_ICON_URL,
            badge: PUSH_ICON_URL,
          }
        );
        if (res.outcome === 'sent') {
          sent += 1;
        } else if (res.outcome === 'expired') {
          expired += 1;
          await fsDeleteDoc(c.env, 'pushSubscriptions', sub.id, token).catch(() => {});
        } else {
          failed += 1;
          lastError = res.error || lastError;
        }
      }

      return c.json({
        ok: sent > 0,
        sent,
        expired,
        failed,
        ...(lastError ? { error: lastError } : {}),
      });
    } catch (err) {
      return jsonErr(c, err, 'Unable to send test push notification.');
    }
  });

  // Trigger student notification (in-app + Web Push) AFTER a teacher/admin saves writing feedback.
  app.post('/api/writing/notify-feedback', async (c) => {
    try {
      const caller = await requireUser(c);
      const rl = await hitRateLimit(c.env, {
        bucket: `writing-fb-notify:${caller.uid}`,
        windowMs: 60_000,
        maxCount: 20,
      });
      if (!rl.allowed) {
        return c.json(
          { error: 'Too many notification attempts. Please wait a moment and try again.' },
          429
        );
      }

      const membership = await resolveCallerMembership(c.env, caller);
      if (!membership.isTeacher && !membership.isAdmin) {
        return c.json(
          { error: 'Only authorized teachers or administrators can send feedback notifications.' },
          403
        );
      }

      const body = (await c.req.json().catch(() => ({}))) as { submissionId?: unknown };
      const submissionId = typeof body.submissionId === 'string' ? body.submissionId.trim() : '';
      if (!submissionId || !isValidFirestoreId(submissionId)) {
        return c.json({ error: 'A valid submissionId is required.' }, 400);
      }

      // Always read the authoritative saved submission from Firestore (never trust client fields)
      const submission = await fsGetDoc<{
        id?: string;
        studentId?: string;
        lessonId?: string;
        lessonTitle?: string;
        status?: string;
      }>(c.env, 'writingSubmissions', submissionId, caller.idToken);
      if (!submission) {
        return c.json({ error: 'Writing submission not found.' }, 404);
      }

      if (submission.status !== 'reviewed' && submission.status !== 'needs_revision') {
        return c.json({
          ok: false,
          skipped: true,
          reason: 'Feedback has not been saved as reviewed or needs_revision yet.',
        });
      }

      const studentId = typeof submission.studentId === 'string' ? submission.studentId.trim() : '';
      if (!studentId || !isValidFirestoreId(studentId)) {
        return c.json({ error: 'Submission is missing a valid studentId.' }, 400);
      }

      const result = await sendWritingFeedbackNotification(c.env, {
        submissionId,
        studentId,
        lessonId: submission.lessonId,
        lessonTitle: submission.lessonTitle,
        status: submission.status,
        actorUid: caller.uid,
        actorEmailOrId: caller.email || caller.uid,
        adminBearerToken: caller.idToken,
      });

      const ok =
        result.alreadySent ||
        result.inAppCreated ||
        result.pushSentCount > 0 ||
        result.pushSkippedReason === 'push_disabled_by_user' ||
        result.pushSkippedReason === 'category_disabled_by_user';

      return c.json({
        ok,
        ...result,
      });
    } catch (err) {
      return jsonErr(c, err, 'Unable to send writing feedback notification.');
    }
  });
}
