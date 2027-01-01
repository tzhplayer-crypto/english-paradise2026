import React, { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  onAuthStateChanged,
  signInWithCustomToken,
  signInWithEmailAndPassword,
  updateProfile,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { isProfileExpired } from '../utils/membershipExpiry';
import {
  resolvePaymentMethodsMap,
  type PaymentMethodsMap,
} from '../utils/paymentMethods';
import { BRAND_NAME } from '../constants/branding';
import {
  apiFetch,
  clearStoredDeviceSessionId,
  DEVICE_SESSION_REVOKED_EVENT,
  DEVICE_SESSION_STORAGE_PREFIX,
  getDeviceSessionHeaders,
  getStoredDeviceSessionId,
  installDeviceSessionFetchInterceptor,
  resolveApiUrl,
  setActiveDeviceSessionUidProvider,
  setStoredDeviceSessionId,
} from '../utils/apiClient';
import {
  classifyDeviceSessionRequestError,
  evaluateDeviceSessionVerification,
  isValidDeviceSessionClaim,
  logoutCurrentDeviceSessionOnServer,
  registerDeviceSessionForUser,
  sendDeviceSessionHeartbeat,
  type DeviceLimitState,
  type DeviceSessionRegistrationResult,
} from '../utils/deviceSessionClient';
import { checkForAppUpdate } from '../utils/appUpdater';
import {
  advanceStartupState,
  createInitialStartupState,
  setStartupError,
  type StartupProgressState,
} from '../utils/startupProgress';
import {
  auth,
  clearGoogleRedirectPending,
  completeGoogleRedirectSignInWithMeta,
  db,
  getAuthErrorCode,
  getAuthErrorMessage,
  handleFirestoreError,
  isUsingFirstPartyAuthDomain,
  OperationType,
  shouldPreferRedirectAuth,
  signInWithGoogle,
  signOutUser,
  testConnection,
  type GoogleSignInMode,
} from '../firebase';
import {
  ALL_SKILL_MODULES,
  DEFAULT_COURSES,
  DEFAULT_DARK_PALETTE,
  DEFAULT_LESSON_PREVIEWS,
  DEFAULT_LEVELS,
  DEFAULT_LIFETIME_PLAN,
  DEFAULT_LIGHT_PALETTE,
  DEFAULT_MEDIA_ITEMS,
  DEFAULT_MEMBERSHIP_PLANS,
  DEFAULT_NAV_ITEMS,
  DEFAULT_SITE_PAGES,
  DEFAULT_SITE_SETTINGS,
  DEFAULT_STANDARD_PLAN,
  DEFAULT_STARTER_PLAN,
  DEFAULT_THEME_CONFIG,
} from '../data/defaultSeed';
import {
  BURMESE_CMS_DOC_ID,
  createEmptyBurmeseStore,
  isBurmeseCmsDoc,
  parseBurmeseCmsDoc,
  serializeBurmeseStoreToSitePage,
} from '../i18n/burmeseCms';
import type {
  AppNotification,
  AppRoute,
  BurmeseContentStore,
  ContactMessage,
  Course,
  LearningLevel,
  Lesson,
  LessonPreview,
  MediaItem,
  MembershipPlan,
  MembershipStatus,
  MembershipSubscription,
  MembershipTier,
  NavItemConfig,
  NotificationReadState,
  NotificationType,
  AdminScreenshotUploadResult,
  PageSection,
  PaymentEmailRetryResult,
  PaymentSubmissionResult,
  ResolvedTheme,
  SavedMaterial,
  SavedMaterialCategory,
  SitePage,
  SiteSettings,
  SiteThemeConfig,
  SkillModule,
  StudentProgress,
  ThemeMode,
  ThemePalette,
  UserProfile,
  UserRole,
  WritingDailyQuota,
  WritingRubricScores,
  WritingSubmission,
} from '../types';

export interface AuthStatusErrorState {
  message: string;
  code?: string;
  httpStatus?: number;
}

interface AppContextValue {
  route: AppRoute;
  navigate: (route: AppRoute) => void;
  themePreference: ThemeMode;
  effectiveThemeMode: ThemeMode;
  resolvedTheme: ResolvedTheme;
  themeConfig: SiteThemeConfig;
  setThemePreference: (mode: ThemeMode) => Promise<void>;
  authReady: boolean;
  deviceSessionVerified: boolean;
  firebaseUser: User | null;
  userProfile: UserProfile | null;
  membershipStatus: MembershipStatus;
  isMembershipExpired: boolean;
  hasLessonAccess: boolean;
  allowedModules: SkillModule[];
  canAccessModule: (module: SkillModule) => boolean;
  isAdmin: boolean;
  isTeacher: boolean;
  authStatusError: AuthStatusErrorState | null;
  adminDataError: string | null;
  retryAuthStatusSync: () => Promise<void>;
  authModalOpen: boolean;
  setAuthModalOpen: (open: boolean) => void;
  redirectAuthError: string | null;
  clearRedirectAuthError: () => void;
  paymentModalOpen: boolean;
  setPaymentModalOpen: (open: boolean) => void;
  selectedPaymentPlanId: string | null;
  openPaymentModal: (plan?: MembershipPlan) => void;
  signIn: (mode?: GoogleSignInMode) => Promise<void>;
  signInWithEmail: (email: string, password: string) => Promise<void>;
  registerWithEmail: (displayName: string, email: string, password: string) => Promise<void>;
  completeOtpRegistration: (params: {
    uid: string;
    email: string;
    displayName: string;
    password: string;
    deviceSessionId?: string;
    customToken?: string;
  }) => Promise<void>;
  newlyRegisteredUid: string | null;
  clearNewlyRegisteredUid: () => void;
  signOut: () => Promise<void>;
  deviceLimitState: DeviceLimitState | null;
  retryDeviceRegistration: () => Promise<void>;
  deviceRevokedNotice: string | null;
  clearDeviceRevokedNotice: () => void;
  loadingPublic: boolean;
  publicDataError: string | null;
  startupProgress: StartupProgressState;
  retryStartup: () => void;
  continueOfflineStartup: () => void;
  levels: LearningLevel[];
  courses: Course[];
  lessonPreviews: LessonPreview[];
  lessons: Lesson[];
  fetchProtectedLesson: (lessonId: string) => Promise<Lesson>;
  downloadLessonWorksheet: (lessonId: string, filenameHint?: string) => Promise<void>;
  sitePages: SitePage[];
  burmeseContent: BurmeseContentStore;
  mediaItems: MediaItem[];
  membershipPlans: MembershipPlan[];
  lifetimePlan: MembershipPlan;
  siteSettings: SiteSettings;
  studentProgress: StudentProgress[];
  mySubmissions: WritingSubmission[];
  writingQuota: WritingDailyQuota | null;
  myPurchaseRequests: MembershipSubscription[];
  allSubmissions: WritingSubmission[];
  allUsers: UserProfile[];
  allSubscriptions: MembershipSubscription[];
  contactMessages: ContactMessage[];
  savedMaterials: SavedMaterial[];
  notifications: AppNotification[];
  notificationReads: NotificationReadState[];
  allNotifications: AppNotification[];
  unreadNotificationsCount: number;
  refreshPublicData: () => Promise<void>;
  refreshUserAndAdminData: () => Promise<void>;
  refreshWritingQuota: () => Promise<WritingDailyQuota | null>;
  refreshWritingSubmissions: () => Promise<void>;
  syncDefaultsToDatabase: () => Promise<void>;
  saveSitePage: (page: SitePage) => Promise<void>;
  saveBurmeseContent: (store: BurmeseContentStore) => Promise<void>;
  deleteSitePage: (pageId: string) => Promise<void>;
  saveCourse: (course: Course) => Promise<void>;
  deleteCourse: (courseId: string) => Promise<void>;
  saveLesson: (
    lesson: Lesson,
    options?: {
      notifyStudents?: boolean;
      notificationType?: 'lesson' | 'material';
      notificationNote?: string;
    }
  ) => Promise<void>;
  deleteLesson: (lessonId: string) => Promise<void>;
  saveLevel: (level: LearningLevel) => Promise<void>;
  deleteLevel: (levelId: string) => Promise<void>;
  saveMembershipPlan: (plan: MembershipPlan) => Promise<void>;
  saveSiteSettings: (settings: SiteSettings) => Promise<void>;
  applyPaymentMethodsUpdate: (methods: PaymentMethodsMap) => void;
  addMediaItem: (item: MediaItem) => Promise<void>;
  deleteMediaItem: (mediaId: string) => Promise<void>;
  recordProgress: (entry: Omit<StudentProgress, 'id' | 'userId' | 'updatedAt'>) => Promise<void>;
  updateStudentProfile: (updates: {
    displayName?: string;
    photoURL?: string;
    bio?: string;
    learningGoal?: string;
    preferredModule?: SkillModule | '';
    currentLevel?: string;
  }) => Promise<void>;
  changeCustomerDisplayName: (newDisplayName: string) => Promise<{
    displayName: string;
    updatedAt: string;
    sheetsSync: {
      status: 'synced' | 'pending' | 'skipped';
      displayName: string;
      eventId?: string;
      updatedAt: string;
      message?: string;
      lastError?: string;
    };
  }>;
  retryCustomerNameSheetsSync: () => Promise<{
    displayName: string;
    sheetsSync: {
      status: 'synced' | 'pending' | 'skipped';
      displayName: string;
      eventId?: string;
      updatedAt: string;
      message?: string;
      lastError?: string;
    };
  }>;
  getCustomerNameSyncStatus: () => Promise<{
    status: 'synced' | 'pending' | 'skipped';
    displayName: string;
    eventId?: string;
    updatedAt: string;
    message?: string;
    lastError?: string;
  } | null>;
  toggleBookmarkLesson: (lesson: {
    id: string;
    module: SkillModule;
    title: string;
    levelName: string;
    summary: string;
  }) => Promise<boolean>;
  saveMaterialItem: (item: {
    id?: string;
    category: SavedMaterialCategory;
    lessonId?: string;
    module?: SkillModule;
    title: string;
    subtitle?: string;
    content: string;
  }) => Promise<SavedMaterial | null>;
  deleteSavedMaterial: (savedId: string) => Promise<void>;
  markNotificationRead: (notificationId: string, isRead: boolean) => Promise<void>;
  markAllNotificationsRead: () => Promise<void>;
  sendAnnouncement: (payload: {
    type: NotificationType;
    title: string;
    message: string;
    targetMode: 'all' | 'selected';
    targetUserIds?: string[];
    actionRoute?: string;
  }) => Promise<number>;
  enrollInCourse: (courseId: string) => Promise<void>;
  saveLevelTestResult: (levelName: string, scorePct: number) => Promise<void>;
  submitWritingAssignment: (payload: {
    id?: string;
    lessonId: string;
    lessonTitle: string;
    writingType: string;
    promptTitle: string;
    content: string;
    attachmentUrl?: string;
    attachmentFilename?: string;
    attachmentMimeType?: string;
    attachmentSizeBytes?: number;
    attachmentStorageProvider?: 'imagekit' | 'cloudflare-r2' | 'server-private';
    status: 'draft' | 'submitted';
    idempotencyKey?: string;
  }) => Promise<{
    submissionId?: string;
    aiStatus?: string;
    deduplicated?: boolean;
    quota?: WritingDailyQuota;
  } | void>;
  reviewWritingSubmission: (
    submissionId: string,
    review: {
      teacherFeedback: string;
      overallScore: number;
      rubricScores: WritingRubricScores;
      status: 'reviewed' | 'needs_revision';
    }
  ) => Promise<{
    notification?: {
      ok?: boolean;
      alreadySent?: boolean;
      inAppCreated?: boolean;
      pushSentCount?: number;
      pushFailedCount?: number;
      pushSkippedReason?: string;
    };
  } | void>;
  requestLifetimeMembership: (plan: MembershipPlan, paymentReference?: string) => Promise<void>;
  submitLifetimePayment: (payload: {
    plan: MembershipPlan;
    fullName?: string;
    email?: string;
    transactionId?: string;
    paymentDate?: string;
    screenshotFile?: File;
    screenshotUrl?: string;
    paymentMethod?: string;
    preferredLanguage?: 'en' | 'my';
    idempotencyKey?: string;
    onProgress?: (stage: 'uploading' | 'submitting' | 'confirming') => void;
  }) => Promise<PaymentSubmissionResult>;
  retryPaymentNotificationEmail: (
    subscriptionId: string,
    screenshotFile: File
  ) => Promise<PaymentEmailRetryResult>;
  uploadAdminPaymentScreenshot: (
    subscriptionId: string,
    screenshotFile: File
  ) => Promise<AdminScreenshotUploadResult>;
  verifyLifetimePurchase: (
    purchaseId: string,
    userId: string,
    approve: boolean,
    userEmail?: string,
    rejectionReason?: string
  ) => Promise<{ activatedAccount: boolean }>;
  revokeMembership: (
    purchaseId: string,
    reason?: string,
    options?: { confirmReRevoke?: boolean }
  ) => Promise<void>;
  archiveMembershipRequest: (purchaseId: string) => Promise<void>;
  restoreMembershipRequest: (purchaseId: string) => Promise<void>;
  updateUserRoleAndTier: (
    uid: string,
    role: UserRole,
    tier: MembershipTier,
    options?: {
      roleOnly?: boolean;
      planId?: string;
      planName?: string;
      durationDays?: number;
      allowedModules?: SkillModule[];
    }
  ) => Promise<void>;
  sendContactMessage: (payload: { name: string; email: string; subject: string; message: string }) => Promise<void>;
  updateContactMessageStatus: (id: string, status: 'unread' | 'read' | 'replied') => Promise<void>;
}

const AppContext = createContext<AppContextValue | null>(null);

export function sanitizeId(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
  return cleaned || `item_${Date.now()}`;
}

function mergeById<T extends { id: string }>(defaults: T[], remote: T[]): T[] {
  if (remote.length === 0) return defaults;
  const map = new Map<string, T>();
  for (const item of defaults) map.set(item.id, item);
  for (const item of remote) map.set(item.id, item);
  return Array.from(map.values());
}

function sanitizeAllowedModules(raw?: unknown, fallback: SkillModule[] = ALL_SKILL_MODULES): SkillModule[] {
  if (!Array.isArray(raw)) return [...fallback];
  const valid = raw.filter(
    (m): m is SkillModule =>
      typeof m === 'string' && ALL_SKILL_MODULES.includes(m as SkillModule)
  );
  return valid.length > 0 ? Array.from(new Set(valid)) : [];
}

function normalizeMembershipPlanItem(
  plan: MembershipPlan,
  fallback?: MembershipPlan
): MembershipPlan {
  const base =
    fallback ||
    DEFAULT_MEMBERSHIP_PLANS.find((p) => p.id === plan.id) ||
    DEFAULT_LIFETIME_PLAN;
  const durationDays =
    typeof plan.durationDays === 'number' && !Number.isNaN(plan.durationDays)
      ? Math.max(0, Math.min(36500, Math.round(plan.durationDays)))
      : typeof base.durationDays === 'number'
        ? base.durationDays
        : 0;
  const durationLabel =
    typeof plan.durationLabel === 'string'
      ? plan.durationLabel.trim().slice(0, 100)
      : base.durationLabel || '';
  const priceSubtitle =
    typeof plan.priceSubtitle === 'string'
      ? plan.priceSubtitle.trim().slice(0, 140)
      : '';
  const summaryHeader =
    typeof plan.summaryHeader === 'string'
      ? plan.summaryHeader.trim().slice(0, 100)
      : base.summaryHeader ?? 'Selected Plan Summary';
  const billingLabel =
    typeof plan.billingLabel === 'string'
      ? plan.billingLabel.trim().slice(0, 100)
      : base.billingLabel || '';
  const allowedModules = Array.isArray(plan.allowedModules)
    ? sanitizeAllowedModules(plan.allowedModules, base.allowedModules || ALL_SKILL_MODULES)
    : [...(base.allowedModules || ALL_SKILL_MODULES)];
  return {
    ...base,
    ...plan,
    id: sanitizeId(plan.id || base.id),
    priceAmount:
      typeof plan.priceAmount === 'number' && !Number.isNaN(plan.priceAmount)
        ? Math.max(0, plan.priceAmount)
        : base.priceAmount,
    currency: plan.currency || base.currency || 'MMK',
    billingType: plan.billingType === 'recurring' ? 'recurring' : 'one_time',
    billingLabel,
    priceSubtitle,
    summaryHeader,
    durationDays,
    durationLabel,
    allowedModules,
    tierKey: plan.tierKey || base.tierKey || (durationDays === 0 ? 'lifetime' : 'pro'),
    buttonText: plan.buttonText || base.buttonText || 'Select Plan',
    cardStyles: {
      ...base.cardStyles,
      ...(plan.cardStyles || {}),
    },
    features:
      Array.isArray(plan.features) && plan.features.length > 0
        ? plan.features
        : base.features,
    order: typeof plan.order === 'number' ? plan.order : base.order,
    isPublished: plan.isPublished !== false,
  };
}

function normalizeMembershipPlans(
  remotePlans: MembershipPlan[],
  onlyPublished: boolean
): MembershipPlan[] {
  if (!onlyPublished) {
    // Admin always sees all 3 canonical plans merged with any remote customizations
    const byId = new Map<string, MembershipPlan>();
    for (const defPlan of DEFAULT_MEMBERSHIP_PLANS) {
      byId.set(defPlan.id, normalizeMembershipPlanItem(defPlan, defPlan));
    }
    for (const remote of remotePlans) {
      const defMatch = DEFAULT_MEMBERSHIP_PLANS.find((d) => d.id === remote.id);
      byId.set(remote.id, normalizeMembershipPlanItem(remote, defMatch));
    }
    return Array.from(byId.values()).sort((a, b) => (a.order ?? 1) - (b.order ?? 1));
  }

  if (remotePlans.length === 0) {
    return DEFAULT_MEMBERSHIP_PLANS.map((p) => normalizeMembershipPlanItem(p, p)).sort(
      (a, b) => (a.order ?? 1) - (b.order ?? 1)
    );
  }

  // Backward compatibility: pre-upgrade DB only had legacy single plan_lifetime without durationDays
  const isLegacySingleLifetimeOnly =
    remotePlans.length === 1 &&
    remotePlans[0].id === 'plan_lifetime' &&
    typeof remotePlans[0].durationDays !== 'number';

  if (isLegacySingleLifetimeOnly) {
    const legacyLifetime = normalizeMembershipPlanItem(remotePlans[0], DEFAULT_LIFETIME_PLAN);
    return [
      normalizeMembershipPlanItem(DEFAULT_STARTER_PLAN, DEFAULT_STARTER_PLAN),
      normalizeMembershipPlanItem(DEFAULT_STANDARD_PLAN, DEFAULT_STANDARD_PLAN),
      { ...legacyLifetime, order: 3 },
    ].sort((a, b) => (a.order ?? 1) - (b.order ?? 1));
  }

  return remotePlans
    .map((remote) => {
      const defMatch = DEFAULT_MEMBERSHIP_PLANS.find((d) => d.id === remote.id);
      return normalizeMembershipPlanItem(remote, defMatch);
    })
    .filter((p) => p.isPublished !== false)
    .sort((a, b) => (a.order ?? 1) - (b.order ?? 1));
}

function sanitizeNavItems(raw?: NavItemConfig[]): NavItemConfig[] {
  if (!Array.isArray(raw) || raw.length === 0) return DEFAULT_NAV_ITEMS;
  const cleaned = raw
    .filter((item) => item && typeof item.label === 'string' && item.label.trim().length > 0)
    .slice(0, 15)
    .map((item, idx) => ({
      id: sanitizeId(item.id || `nav_${idx + 1}`),
      label: item.label.trim().slice(0, 60),
      target: (item.target || '/').trim().slice(0, 200),
      kind:
        item.kind === 'skills_dropdown' || item.kind === 'about_dropdown'
          ? item.kind
          : ('link' as const),
      visible: item.visible !== false,
      order: typeof item.order === 'number' ? item.order : idx + 1,
    }))
    .sort((a, b) => a.order - b.order);
  return cleaned.length > 0 ? cleaned : DEFAULT_NAV_ITEMS;
}

const THEME_PREF_STORAGE_KEY = 'eclub4u_theme_preference';
const SITE_THEME_CACHE_KEY = 'eclub4u_site_theme_cache';
const HEX_COLOR_RE = /^#[0-9a-fA-F]{3,8}$/;

function isValidThemeMode(val: unknown): val is ThemeMode {
  return val === 'light' || val === 'dark' || val === 'system';
}

function sanitizeHexColor(val: unknown, fallback: string): string {
  return typeof val === 'string' && HEX_COLOR_RE.test(val.trim()) ? val.trim() : fallback;
}

function sanitizeThemePalette(
  raw: Partial<ThemePalette> | undefined,
  fallback: ThemePalette
): ThemePalette {
  return {
    pageBg: sanitizeHexColor(raw?.pageBg, fallback.pageBg),
    cardBg: sanitizeHexColor(raw?.cardBg, fallback.cardBg),
    navBg: sanitizeHexColor(raw?.navBg, fallback.navBg),
    textPrimary: sanitizeHexColor(raw?.textPrimary, fallback.textPrimary),
    textSecondary: sanitizeHexColor(raw?.textSecondary, fallback.textSecondary),
    borderColor: sanitizeHexColor(raw?.borderColor, fallback.borderColor),
    accentColor: sanitizeHexColor(raw?.accentColor, fallback.accentColor),
    buttonBg: sanitizeHexColor(raw?.buttonBg, fallback.buttonBg),
    buttonText: sanitizeHexColor(raw?.buttonText, fallback.buttonText),
    inputBg: sanitizeHexColor(raw?.inputBg, fallback.inputBg),
    hoverBg: sanitizeHexColor(raw?.hoverBg, fallback.hoverBg),
  };
}

export function sanitizeThemeConfig(raw?: Partial<SiteThemeConfig> | null): SiteThemeConfig {
  return {
    defaultTheme: isValidThemeMode(raw?.defaultTheme)
      ? raw.defaultTheme
      : DEFAULT_THEME_CONFIG.defaultTheme,
    allowUserThemeSwitch: raw?.allowUserThemeSwitch !== false,
    light: sanitizeThemePalette(raw?.light, DEFAULT_LIGHT_PALETTE),
    dark: sanitizeThemePalette(raw?.dark, DEFAULT_DARK_PALETTE),
  };
}

function readStoredThemePreference(): ThemeMode | null {
  try {
    const raw = window.localStorage.getItem(THEME_PREF_STORAGE_KEY);
    return isValidThemeMode(raw) ? raw : null;
  } catch {
    return null;
  }
}

function readCachedSiteThemeConfig(): SiteThemeConfig | null {
  try {
    const raw = window.localStorage.getItem(SITE_THEME_CACHE_KEY);
    if (!raw) return null;
    return sanitizeThemeConfig(JSON.parse(raw) as Partial<SiteThemeConfig>);
  } catch {
    return null;
  }
}

function stripUndefined<T>(value: T): T {
  if (Array.isArray(value)) {
    return value
      .filter((item) => item !== undefined)
      .map((item) => stripUndefined(item)) as unknown as T;
  }
  if (value && typeof value === 'object') {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) {
      return value;
    }
    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (v !== undefined) {
        clean[k] = stripUndefined(v);
      }
    }
    return clean as T;
  }
  return value;
}

function replaceLegacyBrandName(text: string): string {
  return text.replace(/\b(?:English Hub|EClub\s*4U|English\s*4U)\b/gi, BRAND_NAME);
}

function normalizePageBrandingAndSections(page: SitePage): SitePage {
  if (page.id !== 'home' && page.id !== 'about') return stripUndefined(page);
  const sections = page.sections
    .filter((sec) => !(page.id === 'home' && sec.id === 'sec_featured_courses'))
    .map((sec) => {
      const nextSec: PageSection = {
        ...sec,
        name: replaceLegacyBrandName(sec.name),
        elements: sec.elements.map((el) => {
          const nextEl = { ...el };
          if (typeof el.content === 'string') {
            let nextContent = replaceLegacyBrandName(el.content);
            if (
              sec.type === 'membership' &&
              /don['’]?t\s+know\s+how\s+to\s+buy\s+membership\s+plans/i.test(nextContent)
            ) {
              nextContent =
                'ဤစာကိုနှိပ်ပြီး membership plan များကို Telegram တွင်လွယ်ကူစွာ ဝယ်လိုက်ပါ';
              nextEl.href = 'https://t.me/EnglishParadiseSales_bot?start=membership';
            } else if (
              sec.type === 'membership' &&
              nextContent.trim() ===
                'ဤစာကိုနှိပ်ပြီး membership plan များကို Telegram တွင်လွယ်ကူစွာ ဝယ်လိုက်ပါ' &&
              !nextEl.href
            ) {
              nextEl.href = 'https://t.me/EnglishParadiseSales_bot?start=membership';
            }
            nextEl.content = nextContent;
          }
          if (el.href === '/courses') {
            nextEl.href = '/listening';
          }
          if (typeof el.alt === 'string') {
            nextEl.alt = replaceLegacyBrandName(el.alt);
          }
          return nextEl;
        }),
      };
      if (Array.isArray(sec.items)) {
        nextSec.items = sec.items.map((item) => ({
          ...item,
          title: replaceLegacyBrandName(item.title),
          description: replaceLegacyBrandName(item.description),
        }));
      }
      return nextSec;
    });
  const result: SitePage = {
    ...page,
    sections,
  };
  if (typeof page.description === 'string') {
    result.description = replaceLegacyBrandName(page.description);
  }
  return stripUndefined(result);
}

export function timestampToMillis(ts: unknown): number {
  if (!ts) return 0;
  if (typeof ts === 'number') return ts;
  if (typeof ts === 'string') {
    const parsed = Date.parse(ts);
    return Number.isNaN(parsed) ? 0 : parsed;
  }
  if (typeof ts === 'object') {
    const maybeObj = ts as { toMillis?: () => number; seconds?: number };
    if (typeof maybeObj.toMillis === 'function') return maybeObj.toMillis();
    if (typeof maybeObj.seconds === 'number') return maybeObj.seconds * 1000;
  }
  return 0;
}

export function routeToUrl(route: AppRoute): string {
  switch (route.name) {
    case 'home':
    case 'courses':
      return '/';
    case 'module':
      return route.lessonId ? `/${route.module}/${route.lessonId}` : `/${route.module}`;
    case 'level-test':
      return '/level-test';
    case 'membership':
      return '/membership';
    case 'about':
      return '/about';
    case 'contact':
      return '/contact';
    case 'portal':
      return route.tab ? `/portal/${route.tab}` : '/portal';
    case 'admin':
      return route.tab ? `/admin/${route.tab}` : '/admin';
    case 'editor':
      return route.pageId ? `/editor/${route.pageId}` : '/editor';
    case 'custom-page':
      return `/page/${route.slug}`;
  }
}

export function parseUrlToRoute(pathname: string): AppRoute {
  const parts = pathname.split('/').filter(Boolean);
  if (parts.length === 0) return { name: 'home' };
  const [first, second] = parts;
  if (first === 'courses') return { name: 'home' };
  if (['listening', 'reading', 'speaking', 'writing', 'grammar'].includes(first)) {
    return { name: 'module', module: first as SkillModule, lessonId: second };
  }
  if (first === 'level-test') return { name: 'level-test' };
  if (first === 'membership') return { name: 'membership' };
  if (first === 'about') return { name: 'about' };
  if (first === 'contact') return { name: 'contact' };
  if (first === 'portal') {
    const validTab =
      second === 'progress' ||
      second === 'writing' ||
      second === 'saved' ||
      second === 'notifications' ||
      second === 'profile'
        ? second
        : undefined;
    return { name: 'portal', tab: validTab };
  }
  if (first === 'admin') return { name: 'admin', tab: second };
  if (first === 'editor') return { name: 'editor', pageId: second };
  if (first === 'page' && second) return { name: 'custom-page', slug: second };
  return { name: 'home' };
}

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [route, setRoute] = useState<AppRoute>(() => parseUrlToRoute(window.location.pathname));
  const [authReady, setAuthReady] = useState(false);
  const [deviceSessionVerified, setDeviceSessionVerified] = useState(false);
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [userProfile, setUserProfile] = useState<UserProfile | null>(null);
  const [isAdminGrant, setIsAdminGrant] = useState(false);
  const [isTeacherGrant, setIsTeacherGrant] = useState(false);
  const [verifiedEmailClaimUid, setVerifiedEmailClaimUid] = useState<string>('');
  const [authStatusError, setAuthStatusError] = useState<AuthStatusErrorState | null>(null);
  const [adminDataError, setAdminDataError] = useState<string | null>(null);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [redirectAuthError, setRedirectAuthError] = useState<string | null>(null);
  const clearRedirectAuthError = useCallback(() => setRedirectAuthError(null), []);
  const [deviceLimitState, setDeviceLimitState] = useState<DeviceLimitState | null>(null);
  const [deviceRevokedNotice, setDeviceRevokedNotice] = useState<string | null>(null);
  const clearDeviceRevokedNotice = useCallback(() => setDeviceRevokedNotice(null), []);
  const [paymentModalOpen, setPaymentModalOpen] = useState(false);
  const [selectedPaymentPlanId, setSelectedPaymentPlanId] = useState<string | null>(null);

  const [loadingPublic, setLoadingPublic] = useState(true);
  const [publicDataError, setPublicDataError] = useState<string | null>(null);
  const [startupProgress, setStartupProgress] = useState<StartupProgressState>(() => {
    const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
    return advanceStartupState(createInitialStartupState(isOffline), ['app_shell', 'firebase_init'], {
      offline: isOffline,
    });
  });
  const startupVersionDoneRef = useRef(false);
  const [startupRetryTick, setStartupRetryTick] = useState(0);
  const [levels, setLevels] = useState<LearningLevel[]>(DEFAULT_LEVELS);
  const [courses, setCourses] = useState<Course[]>(DEFAULT_COURSES);
  const [lessonPreviews, setLessonPreviews] = useState<LessonPreview[]>(DEFAULT_LESSON_PREVIEWS);
  const [lessons, setLessons] = useState<Lesson[]>([]);
  const [sitePages, setSitePages] = useState<SitePage[]>(DEFAULT_SITE_PAGES);
  const [burmeseContent, setBurmeseContent] = useState<BurmeseContentStore>(() =>
    createEmptyBurmeseStore()
  );
  const [mediaItems, setMediaItems] = useState<MediaItem[]>(DEFAULT_MEDIA_ITEMS);
  const [membershipPlans, setMembershipPlans] = useState<MembershipPlan[]>(DEFAULT_MEMBERSHIP_PLANS);
  const [siteSettings, setSiteSettings] = useState<SiteSettings>(() => {
    const cachedTheme = readCachedSiteThemeConfig();
    return cachedTheme
      ? { ...DEFAULT_SITE_SETTINGS, themeConfig: cachedTheme }
      : DEFAULT_SITE_SETTINGS;
  });

  const [systemPrefersDark, setSystemPrefersDark] = useState<boolean>(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return false;
    return window.matchMedia('(prefers-color-scheme: dark)').matches;
  });
  const [hasExplicitThemeChoice, setHasExplicitThemeChoice] = useState<boolean>(
    () => readStoredThemePreference() !== null
  );
  const hasExplicitThemeChoiceRef = useRef<boolean>(hasExplicitThemeChoice);
  useEffect(() => {
    hasExplicitThemeChoiceRef.current = hasExplicitThemeChoice;
  }, [hasExplicitThemeChoice]);

  const [themePreference, setThemePreferenceState] = useState<ThemeMode>(() => {
    const stored = readStoredThemePreference();
    if (stored) return stored;
    const cachedTheme = readCachedSiteThemeConfig();
    return cachedTheme?.defaultTheme || DEFAULT_THEME_CONFIG.defaultTheme;
  });

  const [studentProgress, setStudentProgress] = useState<StudentProgress[]>([]);
  const [mySubmissions, setMySubmissions] = useState<WritingSubmission[]>([]);
  const [writingQuota, setWritingQuota] = useState<WritingDailyQuota | null>(null);
  const [myPurchaseRequests, setMyPurchaseRequests] = useState<MembershipSubscription[]>([]);
  const [allSubmissions, setAllSubmissions] = useState<WritingSubmission[]>([]);
  const [allUsers, setAllUsers] = useState<UserProfile[]>([]);
  const [allSubscriptions, setAllSubscriptions] = useState<MembershipSubscription[]>([]);
  const [contactMessages, setContactMessages] = useState<ContactMessage[]>([]);
  const [savedMaterials, setSavedMaterials] = useState<SavedMaterial[]>([]);
  const [notifications, setNotifications] = useState<AppNotification[]>([]);
  const [notificationReads, setNotificationReads] = useState<NotificationReadState[]>([]);
  const [allNotifications, setAllNotifications] = useState<AppNotification[]>([]);

  const isEmailVerifiedForSession = useMemo(() => {
    if (!firebaseUser) return false;
    return Boolean(firebaseUser.emailVerified || verifiedEmailClaimUid === firebaseUser.uid);
  }, [firebaseUser, verifiedEmailClaimUid]);

  const isAdmin = useMemo(() => {
    if (!firebaseUser || !isEmailVerifiedForSession) return false;
    return isAdminGrant;
  }, [firebaseUser, isEmailVerifiedForSession, isAdminGrant]);

  const isTeacher = useMemo(() => {
    if (!firebaseUser || !isEmailVerifiedForSession) return false;
    return isAdmin || isTeacherGrant || userProfile?.role === 'teacher';
  }, [firebaseUser, isEmailVerifiedForSession, isAdmin, isTeacherGrant, userProfile]);

  const themeConfig = useMemo<SiteThemeConfig>(
    () => sanitizeThemeConfig(siteSettings.themeConfig),
    [siteSettings.themeConfig]
  );

  const effectiveThemeMode = useMemo<ThemeMode>(() => {
    if (!isAdmin && themeConfig.allowUserThemeSwitch === false) {
      return themeConfig.defaultTheme;
    }
    if (hasExplicitThemeChoice) {
      return themePreference;
    }
    return themeConfig.defaultTheme;
  }, [hasExplicitThemeChoice, isAdmin, themeConfig.allowUserThemeSwitch, themeConfig.defaultTheme, themePreference]);

  const resolvedTheme = useMemo<ResolvedTheme>(() => {
    if (effectiveThemeMode === 'system') {
      return systemPrefersDark ? 'dark' : 'light';
    }
    return effectiveThemeMode;
  }, [effectiveThemeMode, systemPrefersDark]);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    setSystemPrefersDark(mq.matches);
    const onChange = (e: MediaQueryListEvent) => setSystemPrefersDark(e.matches);
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', onChange);
      return () => mq.removeEventListener('change', onChange);
    }
    mq.addListener(onChange);
    return () => mq.removeListener(onChange);
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onStorage = (e: StorageEvent) => {
      if (e.key === THEME_PREF_STORAGE_KEY) {
        if (isValidThemeMode(e.newValue)) {
          hasExplicitThemeChoiceRef.current = true;
          setHasExplicitThemeChoice(true);
          setThemePreferenceState(e.newValue);
        } else if (e.newValue === null) {
          hasExplicitThemeChoiceRef.current = false;
          setHasExplicitThemeChoice(false);
          setThemePreferenceState(themeConfig.defaultTheme);
        }
      } else if (e.key === SITE_THEME_CACHE_KEY && e.newValue) {
        try {
          const parsed = sanitizeThemeConfig(JSON.parse(e.newValue) as Partial<SiteThemeConfig>);
          setSiteSettings((prev) => ({ ...prev, themeConfig: parsed }));
        } catch {
          // Ignore malformed cache payload
        }
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [themeConfig.defaultTheme]);

  useLayoutEffect(() => {
    if (typeof document === 'undefined') return;
    const root = document.documentElement;
    if (resolvedTheme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    root.dataset.theme = resolvedTheme;
    root.style.colorScheme = resolvedTheme;

    const palette = resolvedTheme === 'dark' ? themeConfig.dark : themeConfig.light;
    root.style.setProperty('--theme-page-bg', palette.pageBg);
    root.style.setProperty('--theme-card-bg', palette.cardBg);
    root.style.setProperty('--theme-nav-bg', palette.navBg);
    root.style.setProperty('--theme-text-primary', palette.textPrimary);
    root.style.setProperty('--theme-text-secondary', palette.textSecondary);
    root.style.setProperty('--theme-border', palette.borderColor);
    root.style.setProperty('--theme-accent', palette.accentColor);
    root.style.setProperty('--theme-button-bg', palette.buttonBg);
    root.style.setProperty('--theme-button-text', palette.buttonText);
    root.style.setProperty('--theme-input-bg', palette.inputBg);
    root.style.setProperty('--theme-hover-bg', palette.hoverBg);
  }, [resolvedTheme, themeConfig]);

  useEffect(() => {
    try {
      window.localStorage.setItem(SITE_THEME_CACHE_KEY, JSON.stringify(themeConfig));
    } catch {
      // Ignore storage quota errors
    }
    if (!hasExplicitThemeChoice) {
      setThemePreferenceState(themeConfig.defaultTheme);
    }
  }, [themeConfig, hasExplicitThemeChoice]);

  const setThemePreference = useCallback(
    async (mode: ThemeMode) => {
      if (!isValidThemeMode(mode)) return;
      hasExplicitThemeChoiceRef.current = true;
      setHasExplicitThemeChoice(true);
      setThemePreferenceState(mode);
      try {
        window.localStorage.setItem(THEME_PREF_STORAGE_KEY, mode);
      } catch {
        // Ignore storage quota errors
      }
      if (firebaseUser) {
        setUserProfile((prev) => (prev ? { ...prev, themePreference: mode } : prev));
        try {
          await updateDoc(doc(db, 'users', firebaseUser.uid), {
            themePreference: mode,
            updatedAt: serverTimestamp(),
          });
        } catch {
          // Non-blocking: localStorage still retains preference even if offline
        }
      }
    },
    [firebaseUser]
  );

  const rawMembershipStatus = useMemo<MembershipStatus>(() => {
    if (!firebaseUser || !userProfile) return 'inactive';
    if (
      userProfile.membershipStatus === 'inactive' ||
      userProfile.membershipStatus === 'pending' ||
      userProfile.membershipStatus === 'approved' ||
      userProfile.membershipStatus === 'rejected'
    ) {
      return userProfile.membershipStatus;
    }
    if (userProfile.lifetimeAccess || userProfile.membershipTier === 'lifetime') {
      return 'approved';
    }
    return 'inactive';
  }, [firebaseUser, userProfile]);

  const isMembershipExpired = useMemo(() => {
    if (!firebaseUser || !userProfile || isAdmin || isTeacher) return false;
    if (rawMembershipStatus !== 'approved') return false;
    return isProfileExpired(userProfile);
  }, [firebaseUser, isAdmin, isTeacher, rawMembershipStatus, userProfile]);

  const membershipStatus = useMemo<MembershipStatus>(() => {
    if (isMembershipExpired) return 'inactive';
    return rawMembershipStatus;
  }, [isMembershipExpired, rawMembershipStatus]);

  const hasLessonAccess = useMemo(() => {
    return isAdmin || isTeacher || (membershipStatus === 'approved' && !isMembershipExpired);
  }, [isAdmin, isMembershipExpired, isTeacher, membershipStatus]);

  const allowedModules = useMemo<SkillModule[]>(() => {
    if (isAdmin || isTeacher) return [...ALL_SKILL_MODULES];
    if (!hasLessonAccess) return [];
    if (Array.isArray(userProfile?.allowedModules) && userProfile.allowedModules.length > 0) {
      const valid = userProfile.allowedModules.filter((m): m is SkillModule =>
        ALL_SKILL_MODULES.includes(m)
      );
      if (valid.length > 0) return valid;
    }
    return [...ALL_SKILL_MODULES];
  }, [hasLessonAccess, isAdmin, isTeacher, userProfile?.allowedModules]);

  const canAccessModule = useCallback(
    (module: SkillModule) => {
      if (isAdmin || isTeacher) return true;
      if (!hasLessonAccess) return false;
      return allowedModules.includes(module);
    },
    [allowedModules, hasLessonAccess, isAdmin, isTeacher]
  );

  const openPaymentModal = useCallback((plan?: MembershipPlan) => {
    if (plan?.id) {
      setSelectedPaymentPlanId(plan.id);
    }
    setPaymentModalOpen(true);
  }, []);

  const navigate = useCallback((next: AppRoute) => {
    setRoute(next);
    const targetUrl = routeToUrl(next);
    if (window.location.pathname !== targetUrl) {
      window.history.pushState({}, '', targetUrl);
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  useEffect(() => {
    const onPopState = () => setRoute(parseUrlToRoute(window.location.pathname));
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    let active = true;
    const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;

    const runStartupChecks = async () => {
      try {
        const result = await checkForAppUpdate();
        if (!active) return;
        startupVersionDoneRef.current = true;
        if (result.status === 'updating') {
          // Reloading into the latest build; keep splash screen visible and do not report 100%
          return;
        }
        setStartupProgress((prev) =>
          advanceStartupState(prev, 'version_check', {
            offline: result.status === 'offline' || isOffline,
          })
        );
      } catch {
        if (!active) return;
        startupVersionDoneRef.current = true;
        setStartupProgress((prev) => advanceStartupState(prev, 'version_check', { offline: isOffline }));
      }
    };

    void runStartupChecks();
    void testConnection();

    // Watchdog prevents infinite splash loading if auth/network hangs indefinitely
    const watchdog = window.setTimeout(() => {
      if (!active) return;
      setStartupProgress((prev) => {
        if (prev.isReady || prev.error) return prev;
        const nowOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
        if (nowOffline) {
          return advanceStartupState(
            prev,
            ['version_check', 'auth_restored', 'config_loaded', 'catalog_loaded', 'ready'],
            { offline: true, clearError: true }
          );
        }
        return setStartupError(
          prev,
          'Startup is taking longer than expected. Please check your connection and tap Retry.',
          false
        );
      });
    }, 15_000);

    return () => {
      active = false;
      window.clearTimeout(watchdog);
    };
  }, [startupRetryTick]);

  const refreshPublicData = useCallback(async () => {
    setLoadingPublic(true);
    setPublicDataError(null);
    const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
    try {
      const onlyPublished = !isAdmin;

      const levelsQ = onlyPublished
        ? query(collection(db, 'levels'), where('isPublished', '==', true), limit(50))
        : query(collection(db, 'levels'), limit(50));
      const coursesQ = onlyPublished
        ? query(collection(db, 'courses'), where('isPublished', '==', true), limit(60))
        : query(collection(db, 'courses'), limit(60));
      const catalogQ = onlyPublished
        ? query(collection(db, 'lessonCatalog'), where('isPublished', '==', true), limit(100))
        : query(collection(db, 'lessonCatalog'), limit(100));
      const pagesQ = onlyPublished
        ? query(collection(db, 'sitePages'), where('isPublished', '==', true), limit(40))
        : query(collection(db, 'sitePages'), limit(40));
      const mediaQ = onlyPublished
        ? query(collection(db, 'mediaItems'), where('isPublished', '==', true), limit(100))
        : query(collection(db, 'mediaItems'), limit(100));
      const plansQ = onlyPublished
        ? query(collection(db, 'membershipPlans'), where('isPublished', '==', true), limit(20))
        : query(collection(db, 'membershipPlans'), limit(20));

      // Split into two real startup milestones: config/plans (10%) and catalog/pages/media (20%)
      const configPromise = Promise.all([
        getDocs(plansQ),
        getDoc(doc(db, 'siteSettings', 'global')).catch(() => null),
      ]).then((res) => {
        setStartupProgress((prev) =>
          advanceStartupState(prev, 'config_loaded', { offline: isOffline })
        );
        return res;
      });

      const catalogPromise = Promise.all([
        getDocs(levelsQ),
        getDocs(coursesQ),
        getDocs(catalogQ).catch(() => null),
        getDocs(pagesQ),
        getDocs(mediaQ),
      ]).then((res) => {
        setStartupProgress((prev) =>
          advanceStartupState(prev, 'catalog_loaded', { offline: isOffline })
        );
        return res;
      });

      const [[plSnap, stSnap], [lvSnap, cSnap, catSnap, pgSnap, mdSnap]] = await Promise.all([
        configPromise,
        catalogPromise,
      ]);

      const remoteLevels = lvSnap.docs.map((d) => d.data() as LearningLevel);
      const remoteCourses = cSnap.docs.map((d) => d.data() as Course);
      const remoteCatalog = catSnap ? catSnap.docs.map((d) => d.data() as LessonPreview) : [];
      const remotePages = pgSnap.docs.map((d) => d.data() as SitePage);
      const remoteMedia = mdSnap.docs.map((d) => d.data() as MediaItem);
      const remotePlans = plSnap.docs.map((d) => d.data() as MembershipPlan);

      setLevels(mergeById(DEFAULT_LEVELS, remoteLevels).sort((a, b) => a.order - b.order));
      setCourses(mergeById(DEFAULT_COURSES, remoteCourses));
      setLessonPreviews(
        mergeById(DEFAULT_LESSON_PREVIEWS, remoteCatalog).sort((a, b) => a.order - b.order)
      );
      const burmeseCmsDoc = remotePages.find(isBurmeseCmsDoc);
      setBurmeseContent(burmeseCmsDoc ? parseBurmeseCmsDoc(burmeseCmsDoc) : createEmptyBurmeseStore());
      const normalizedRemotePages = remotePages
        .filter((p) => !isBurmeseCmsDoc(p))
        .map(normalizePageBrandingAndSections);
      setSitePages(mergeById(DEFAULT_SITE_PAGES, normalizedRemotePages));
      setMediaItems(mergeById(DEFAULT_MEDIA_ITEMS, remoteMedia));
      setMembershipPlans(normalizeMembershipPlans(remotePlans, onlyPublished));
      if (stSnap && stSnap.exists()) {
        const remoteSettings = stSnap.data() as SiteSettings;
        const resolvedBrand =
          !remoteSettings.brandName ||
          /^(?:English Hub|EClub\s*4U|English\s*4U)$/i.test(remoteSettings.brandName.trim())
            ? BRAND_NAME
            : remoteSettings.brandName;
        const resolvedContactEmail =
          !remoteSettings.contactEmail ||
          remoteSettings.contactEmail === 'admissions@englishhub.academy'
            ? 'admissions@eclub4u.com'
            : remoteSettings.contactEmail;
        const resolvedThemeConfig = sanitizeThemeConfig(remoteSettings.themeConfig);
        setSiteSettings({
          ...DEFAULT_SITE_SETTINGS,
          ...remoteSettings,
          brandName: resolvedBrand,
          contactEmail: resolvedContactEmail,
          navItems: sanitizeNavItems(remoteSettings.navItems),
          paymentConfig: {
            ...DEFAULT_SITE_SETTINGS.paymentConfig!,
            ...(remoteSettings.paymentConfig || {}),
            methods: resolvePaymentMethodsMap(remoteSettings.paymentConfig),
          },
          themeConfig: resolvedThemeConfig,
        });
      }
    } catch (error) {
      console.warn('Public data load fallback active:', error);
      const message =
        error instanceof Error ? error.message : 'Unable to load latest content from database.';
      setPublicDataError(message);
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        setStartupProgress((prev) =>
          prev.isReady
            ? prev
            : advanceStartupState(prev, ['config_loaded', 'catalog_loaded'], { offline: true })
        );
      } else {
        setStartupProgress((prev) =>
          prev.isReady
            ? prev
            : setStartupError(
                prev,
                'Could not load the latest English Paradise content. Please check your connection and try again.',
                false
              )
        );
      }
    } finally {
      setLoadingPublic(false);
    }
  }, [isAdmin]);

  useEffect(() => {
    refreshPublicData();
  }, [refreshPublicData]);

  useEffect(() => {
    if (!authReady) return;
    setStartupProgress((prev) =>
      advanceStartupState(prev, 'auth_restored', {
        offline: typeof navigator !== 'undefined' && navigator.onLine === false,
      })
    );
  }, [authReady]);

  useEffect(() => {
    const c = startupProgress.completed;
    if (
      startupProgress.error ||
      startupProgress.isReady ||
      !c.app_shell ||
      !c.version_check ||
      !c.firebase_init ||
      !c.auth_restored ||
      !c.config_loaded ||
      !c.catalog_loaded
    ) {
      return;
    }

    let cancelled = false;
    const finishReady = () => {
      if (cancelled) return;
      setStartupProgress((prev) => advanceStartupState(prev, 'ready'));
    };

    if (typeof document !== 'undefined' && 'fonts' in document && document.fonts?.ready) {
      const cap = window.setTimeout(finishReady, 1_500);
      document.fonts.ready
        .catch(() => {})
        .finally(() => {
          window.clearTimeout(cap);
          finishReady();
        });
      return () => {
        cancelled = true;
        window.clearTimeout(cap);
      };
    }

    finishReady();
    return () => {
      cancelled = true;
    };
  }, [startupProgress.completed, startupProgress.error, startupProgress.isReady]);

  const retryStartup = useCallback(() => {
    const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
    startupVersionDoneRef.current = false;
    setPublicDataError(null);
    setStartupProgress((prev) =>
      advanceStartupState(
        createInitialStartupState(isOffline),
        authReady ? ['app_shell', 'firebase_init', 'auth_restored'] : ['app_shell', 'firebase_init'],
        { offline: isOffline, clearError: true }
      )
    );
    setStartupRetryTick((n) => n + 1);
    void refreshPublicData();
  }, [authReady, refreshPublicData]);

  const continueOfflineStartup = useCallback(() => {
    setStartupProgress((prev) =>
      advanceStartupState(
        prev,
        ['version_check', 'auth_restored', 'config_loaded', 'catalog_loaded', 'ready'],
        { offline: true, clearError: true }
      )
    );
  }, []);

  const fetchProtectedLesson = useCallback(
    async (lessonId: string): Promise<Lesson> => {
      if (!firebaseUser) {
        throw new Error('Please sign in to access lesson content.');
      }
      const token = await firebaseUser.getIdToken();
      const res = await apiFetch(resolveApiUrl(`/api/lessons/${encodeURIComponent(lessonId)}`), {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.lesson) {
        throw new Error(data?.error || 'Lifetime Membership approval is required.');
      }
      const fetched = data.lesson as Lesson;
      setLessons((prev) =>
        prev.some((l) => l.id === fetched.id)
          ? prev.map((l) => (l.id === fetched.id ? fetched : l))
          : [...prev, fetched]
      );
      return fetched;
    },
    [firebaseUser]
  );

  const downloadLessonWorksheet = useCallback(
    async (lessonId: string, filenameHint?: string) => {
      if (!firebaseUser) {
        setAuthModalOpen(true);
        return;
      }
      const token = await firebaseUser.getIdToken();
      const res = await apiFetch(resolveApiUrl(`/api/lessons/${encodeURIComponent(lessonId)}/worksheet`), {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData?.error || 'Membership approval required to download worksheets.');
      }
      const blob = await res.blob();
      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = filenameHint || `${lessonId}-study-guide.txt`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(blobUrl), 1500);
    },
    [firebaseUser]
  );

  const refreshUserAndAdminData = useCallback(async () => {
    if (!authReady || !firebaseUser || !deviceSessionVerified) {
      setLessons([]);
      setStudentProgress([]);
      setMySubmissions([]);
      setWritingQuota(null);
      setMyPurchaseRequests([]);
      setAllSubmissions([]);
      setAllUsers([]);
      setAllSubscriptions([]);
      setContactMessages([]);
      setSavedMaterials([]);
      setNotifications([]);
      setNotificationReads([]);
      setAllNotifications([]);
      return;
    }

    const uid = firebaseUser.uid;
    try {
      // Refresh authoritative profile doc so newly approved/rejected statuses reflect immediately
      const freshUserDoc = await getDoc(doc(db, 'users', uid)).catch(() => null);
      if (freshUserDoc && freshUserDoc.exists()) {
        setUserProfile(freshUserDoc.data() as UserProfile);
      }

      const [progSnap, subSnap, purchaseSnap, savedSnap, allNotifSnap, userNotifSnap, readsSnap] =
        await Promise.all([
          getDocs(query(collection(db, 'studentProgress'), where('userId', '==', uid), limit(100))).catch(
            () => null
          ),
          getDocs(
            query(collection(db, 'writingSubmissions'), where('studentId', '==', uid), limit(50))
          ).catch(() => null),
          getDocs(
            query(
              collection(db, 'membershipSubscriptions'),
              where('userId', '==', uid),
              limit(25)
            )
          ).catch(() => null),
          getDocs(query(collection(db, 'savedMaterials'), where('userId', '==', uid), limit(150))).catch(
            () => null
          ),
          getDocs(
            query(collection(db, 'notifications'), where('targetType', '==', 'all'), limit(50))
          ).catch(() => null),
          getDocs(
            query(collection(db, 'notifications'), where('targetUserId', '==', uid), limit(50))
          ).catch(() => null),
          getDocs(
            query(collection(db, 'notificationReads'), where('userId', '==', uid), limit(100))
          ).catch(() => null),
        ]);
      if (progSnap) setStudentProgress(progSnap.docs.map((d) => d.data() as StudentProgress));
      if (subSnap) setMySubmissions(subSnap.docs.map((d) => d.data() as WritingSubmission));
      if (purchaseSnap) {
        setMyPurchaseRequests(purchaseSnap.docs.map((d) => d.data() as MembershipSubscription));
      }
      setSavedMaterials(
        (savedSnap ? savedSnap.docs.map((d) => d.data() as SavedMaterial) : []).sort(
          (a, b) => timestampToMillis(b.updatedAt || b.createdAt) - timestampToMillis(a.updatedAt || a.createdAt)
        )
      );

      const notifMap = new Map<string, AppNotification>();
      if (allNotifSnap) {
        for (const d of allNotifSnap.docs) {
          const item = d.data() as AppNotification;
          notifMap.set(item.id, item);
        }
      }
      if (userNotifSnap) {
        for (const d of userNotifSnap.docs) {
          const item = d.data() as AppNotification;
          notifMap.set(item.id, item);
        }
      }
      setNotifications(
        Array.from(notifMap.values()).sort(
          (a, b) => timestampToMillis(b.createdAt) - timestampToMillis(a.createdAt)
        )
      );
      setNotificationReads(
        readsSnap ? readsSnap.docs.map((d) => d.data() as NotificationReadState) : []
      );

      if (hasLessonAccess) {
        try {
          const token = await firebaseUser.getIdToken();
          const res = await apiFetch(resolveApiUrl('/api/lessons'), {
            headers: { Authorization: `Bearer ${token}` },
          });
          if (res.ok) {
            const payload = (await res.json()) as { lessons?: Lesson[] };
            if (Array.isArray(payload.lessons)) {
              setLessons(payload.lessons);
            }
          } else {
            setLessons([]);
          }
        } catch {
          setLessons([]);
        }
      } else {
        setLessons([]);
      }

      if (isTeacher) {
        const allSubSnap = await getDocs(
          query(collection(db, 'writingSubmissions'), orderBy('updatedAt', 'desc'), limit(100))
        ).catch(() =>
          getDocs(query(collection(db, 'writingSubmissions'), limit(100)))
        );
        setAllSubmissions(allSubSnap.docs.map((d) => d.data() as WritingSubmission));
      }

      if (isAdmin) {
        try {
          const [usersSnap, subsSnap, msgSnap, adminNotifSnap] = await Promise.all([
            getDocs(query(collection(db, 'users'), limit(200))),
            getDocs(
              query(collection(db, 'membershipSubscriptions'), orderBy('createdAt', 'desc'), limit(200))
            ).catch(() => getDocs(query(collection(db, 'membershipSubscriptions'), limit(200)))),
            getDocs(
              query(collection(db, 'contactMessages'), orderBy('createdAt', 'desc'), limit(200))
            ).catch(() => getDocs(query(collection(db, 'contactMessages'), limit(200)))),
            getDocs(query(collection(db, 'notifications'), limit(100))).catch(() => null),
          ]);
          setAllUsers(usersSnap.docs.map((d) => d.data() as UserProfile));
          setAllSubscriptions(
            subsSnap.docs
              .map((d) => d.data() as MembershipSubscription)
              .sort((a, b) => timestampToMillis(b.createdAt) - timestampToMillis(a.createdAt))
          );
          setContactMessages(
            msgSnap.docs
              .map((d) => d.data() as ContactMessage)
              .sort((a, b) => timestampToMillis(b.createdAt) - timestampToMillis(a.createdAt))
          );
          setAllNotifications(
            (adminNotifSnap ? adminNotifSnap.docs.map((d) => d.data() as AppNotification) : []).sort(
              (a, b) => timestampToMillis(b.createdAt) - timestampToMillis(a.createdAt)
            )
          );
          setAdminDataError(null);
        } catch (adminErr) {
          const errCode =
            typeof adminErr === 'object' &&
            adminErr !== null &&
            'code' in adminErr &&
            typeof (adminErr as { code?: unknown }).code === 'string'
              ? (adminErr as { code: string }).code
              : '';
          setAdminDataError(
            errCode === 'permission-denied'
              ? 'Unable to load admin records from Firestore (permission-denied). Confirm Firestore Security Rules and your active device session are up to date, then retry.'
              : 'Unable to load admin records from Firestore right now. Please retry in a moment.'
          );
          console.error('Admin Firestore data load error:', adminErr);
        }
      } else {
        setAdminDataError(null);
      }
    } catch (error) {
      console.error('Dashboard data load error:', error);
      if (isAdmin) {
        setAdminDataError('Unable to load dashboard records right now. Please retry in a moment.');
      }
    }
  }, [authReady, deviceSessionVerified, firebaseUser, hasLessonAccess, isAdmin, isTeacher]);

  useEffect(() => {
    setActiveDeviceSessionUidProvider(() => auth.currentUser?.uid || null);
    installDeviceSessionFetchInterceptor();
  }, []);

  const handleForcedDeviceSignOut = useCallback(async (message?: string) => {
    const uid = auth.currentUser?.uid;
    clearStoredDeviceSessionId(uid);
    setDeviceLimitState(null);
    setDeviceRevokedNotice(
      message || 'This device was signed out from another session. Please sign in again.'
    );
    setLessons([]);
    setUserProfile(null);
    setMySubmissions([]);
    setMyPurchaseRequests([]);
    setAllSubmissions([]);
    setAllUsers([]);
    setAllSubscriptions([]);
    setIsAdminGrant(false);
    setIsTeacherGrant(false);
    setDeviceSessionVerified(false);
    setVerifiedEmailClaimUid('');
    setAuthStatusError(null);
    setAdminDataError(null);
    await signOutUser().catch(() => {});
    setRoute({ name: 'home' });
    setAuthModalOpen(true);
    window.history.pushState({}, '', '/');
  }, []);

  useEffect(() => {
    const onRevoked = (evt: Event) => {
      const detail = (evt as CustomEvent<{ message?: string }>).detail;
      void handleForcedDeviceSignOut(detail?.message);
    };
    window.addEventListener(DEVICE_SESSION_REVOKED_EVENT, onRevoked);
    return () => window.removeEventListener(DEVICE_SESSION_REVOKED_EVENT, onRevoked);
  }, [handleForcedDeviceSignOut]);

  useEffect(() => {
    if (!firebaseUser) return;
    const uid = firebaseUser.uid;
    const sessionKey = `${DEVICE_SESSION_STORAGE_PREFIX}${uid}`;
    const onStorage = (e: StorageEvent) => {
      if (e.key === sessionKey && !e.newValue && auth.currentUser?.uid === uid) {
        void handleForcedDeviceSignOut('You were signed out on another tab.');
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [firebaseUser, handleForcedDeviceSignOut]);

  // Real-time Firestore listener on own deviceSessions doc for instant remote sign-out detection
  useEffect(() => {
    if (!firebaseUser || !authReady || !deviceSessionVerified || deviceLimitState?.exceeded) return;
    const sessionId = getStoredDeviceSessionId(firebaseUser.uid);
    if (!sessionId) return;

    const unsub = onSnapshot(
      doc(db, 'deviceSessions', sessionId),
      (snap) => {
        if (!snap.exists()) return;
        const data = snap.data() as { status?: string; userId?: string };
        if (data.userId === firebaseUser.uid && data.status === 'revoked') {
          void handleForcedDeviceSignOut(
            'This device was signed out from another session. Please sign in again.'
          );
        }
      },
      () => {
        // Ignore transient offline/permission errors; API interceptor remains authoritative
      }
    );
    return unsub;
  }, [authReady, deviceLimitState?.exceeded, deviceSessionVerified, firebaseUser, handleForcedDeviceSignOut]);

  // Low-write periodic heartbeat (every 5 minutes when tab is visible)
  useEffect(() => {
    if (!firebaseUser || !authReady || !deviceSessionVerified || deviceLimitState?.exceeded) return;
    const uid = firebaseUser.uid;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void sendDeviceSessionHeartbeat(uid);
      }
    }, 5 * 60 * 1000);
    return () => window.clearInterval(timer);
  }, [authReady, deviceLimitState?.exceeded, deviceSessionVerified, firebaseUser]);

  const upgradedCustomTokenAttemptRef = useRef<string>('');
  const verifiedAdminUidRef = useRef<string>('');
  const syncGenerationRef = useRef<number>(0);
  const pendingSignupDisplayNameRef = useRef<string>('');
  const redirectCheckStartedRef = useRef<boolean>(false);
  const redirectSyncedUidRef = useRef<string>('');
  const [newlyRegisteredUid, setNewlyRegisteredUid] = useState<string | null>(null);
  const clearNewlyRegisteredUid = useCallback(() => setNewlyRegisteredUid(null), []);

  const syncAuthUserSession = useCallback(
    async (user: User, forceTokenRefresh = false) => {
      const syncId = ++syncGenerationRef.current;
      const isStaleSync = () => syncGenerationRef.current !== syncId;
      let awaitingTokenUpgrade = false;
      try {
        if (forceTokenRefresh || !user.emailVerified) {
          await user.reload().catch(() => {});
          if (isStaleSync()) return;
        }
        const tokenResult = await user.getIdTokenResult(forceTokenRefresh);
        if (isStaleSync()) return;
        let token = tokenResult.token;
        let tokenEmailVerified = tokenResult.claims.email_verified === true;
        const boundClaimSessionId =
          typeof tokenResult.claims.deviceSessionId === 'string' &&
          tokenResult.claims.deviceSessionId.trim()
            ? tokenResult.claims.deviceSessionId.trim()
            : undefined;

        // Register/verify this device atomically against the 2-device cap before protected calls.
        // Never swallow exceptions into silent success.
        let reg: DeviceSessionRegistrationResult | null = null;
        let regErrorCode = '';
        let regErrorMessage = '';
        try {
          reg = await registerDeviceSessionForUser(user.uid, token, boundClaimSessionId);
        } catch (regErr) {
          const classified = classifyDeviceSessionRequestError(regErr);
          regErrorCode = classified.code;
          regErrorMessage = classified.message;
          console.warn('[auth] device session registration failed', {
            code: getAuthErrorCode(regErr) || classified.code,
          });
        }
        if (isStaleSync()) return;

        const attemptKey =
          reg && reg.ok
            ? `${user.uid}:${reg.sessionId}:${tokenResult.issuedAtTime || tokenResult.authTime || ''}:${tokenResult.signInProvider || ''}`
            : '';
        if (reg && reg.ok && tokenResult.claims.deviceSessionId === reg.sessionId) {
          upgradedCustomTokenAttemptRef.current = '';
        }

        let outcome = evaluateDeviceSessionVerification({
          reg,
          regErrorCode,
          regErrorMessage,
          boundClaimSessionId,
          attemptAlreadyMade: Boolean(attemptKey && upgradedCustomTokenAttemptRef.current === attemptKey),
        });

        // Silently upgrade any unbound token (initial sign-in OR Google re-login while already signed in)
        // to a device-bound Firebase Custom Token so Firestore Security Rules can enforce active device status.
        if (outcome.state === 'upgrade_needed') {
          upgradedCustomTokenAttemptRef.current = attemptKey;
          try {
            await signInWithCustomToken(auth, outcome.customToken);
            // onAuthStateChanged fires immediately with the upgraded token carrying deviceSessionId.
            // Do NOT mark deviceSessionVerified or authReady yet.
            awaitingTokenUpgrade = true;
            return;
          } catch (upgradeErr) {
            upgradedCustomTokenAttemptRef.current = '';
            console.warn('[auth] device session token upgrade failed', {
              code: getAuthErrorCode(upgradeErr) || 'upgrade_failed',
            });
            outcome = evaluateDeviceSessionVerification({
              reg,
              boundClaimSessionId,
              customTokenUpgradeFailed: true,
            });
          }
          if (isStaleSync()) return;
        }

        if (outcome.state === 'limit_exceeded') {
          setDeviceSessionVerified(false);
          setAuthStatusError(null);
          setDeviceLimitState({
            exceeded: true,
            maxDevices: outcome.maxDevices,
            message: outcome.message,
            activeDevices: outcome.activeDevices,
          });
          setAuthReady(true);
          return;
        }

        if (outcome.state === 'revoked') {
          setDeviceSessionVerified(false);
          await handleForcedDeviceSignOut(outcome.message);
          setAuthReady(true);
          return;
        }

        if (outcome.state !== 'verified') {
          // Keep protected Firestore operations blocked and surface a clear retryable state.
          setDeviceSessionVerified(false);
          setDeviceLimitState(null);
          setAuthStatusError(
            outcome.state === 'error'
              ? {
                  code: outcome.code,
                  httpStatus: outcome.httpStatus,
                  message: outcome.message,
                }
              : {
                  code: 'DEVICE_SESSION_CLAIM_MISSING',
                  message:
                    'Your sign-in session is missing device verification. Please retry or sign out and sign in again.',
                }
          );
          setAuthReady(true);
          return;
        }

        if (auth.currentUser) {
          const latestTokenResult = await auth.currentUser
            .getIdTokenResult(forceTokenRefresh)
            .catch(() => null);
          if (isStaleSync()) return;
          if (latestTokenResult?.token) {
            const latestClaim =
              typeof latestTokenResult.claims.deviceSessionId === 'string'
                ? latestTokenResult.claims.deviceSessionId.trim()
                : '';
            if (latestClaim !== outcome.sessionId) {
              setDeviceSessionVerified(false);
              setAuthStatusError({
                code: 'DEVICE_SESSION_CLAIM_MISSING',
                message:
                  'Your refreshed sign-in session is missing device verification. Please retry or sign in again.',
              });
              setAuthReady(true);
              return;
            }
            token = latestTokenResult.token;
            tokenEmailVerified =
              tokenEmailVerified || latestTokenResult.claims.email_verified === true;
          } else {
            token = await auth.currentUser.getIdToken(forceTokenRefresh);
            if (isStaleSync()) return;
          }
        }
        const effectiveEmailVerified = Boolean(user.emailVerified || tokenEmailVerified);
        setVerifiedEmailClaimUid(tokenEmailVerified ? user.uid : '');
        setDeviceLimitState(null);
        setDeviceRevokedNotice(null);
        setDeviceSessionVerified(true);

        const effectiveSessionId = outcome.sessionId;
        const statusHeaders: Record<string, string> = {
          Authorization: `Bearer ${token}`,
          ...(effectiveSessionId ? { 'X-Device-Session-Id': effectiveSessionId } : {}),
        };

        const [statusRes, teacherDoc, userDoc] = await Promise.all([
          apiFetch(resolveApiUrl('/api/membership/status'), {
            headers: statusHeaders,
          }).catch((err) => {
            console.warn('Membership status request failed:', err);
            return null;
          }),
          getDoc(doc(db, 'teachers', user.uid)).catch(() => null),
          getDoc(doc(db, 'users', user.uid)).catch(() => null),
        ]);
        if (isStaleSync()) return;

        let nextAuthError: AuthStatusErrorState | null = null;
        let statusPayload: {
          isAdmin?: boolean;
          isTeacher?: boolean;
          adminReauthRequired?: boolean;
          adminAuthReason?: 'email_mismatch' | 'email_unverified' | 'google_provider_required';
        } | null = null;

        if (!statusRes) {
          nextAuthError = {
            code: 'NETWORK_ERROR',
            message:
              'Unable to reach the verification API to confirm your account permissions. Please check your connection and retry.',
          };
        } else if (!statusRes.ok) {
          const errPayload = (await statusRes.json().catch(() => null)) as {
            code?: string;
            error?: string;
          } | null;
          const safeCode =
            typeof errPayload?.code === 'string' && errPayload.code.trim()
              ? errPayload.code.trim()
              : `HTTP_${statusRes.status}`;
          const safeMessage =
            typeof errPayload?.error === 'string' && errPayload.error.trim()
              ? errPayload.error.trim().slice(0, 220)
              : `Account permission verification returned HTTP ${statusRes.status}. Please retry or sign in again.`;
          if (safeCode === 'DEVICE_SESSION_REVOKED' || safeCode === 'DEVICE_SESSION_INACTIVE') {
            await handleForcedDeviceSignOut(safeMessage);
            return;
          }
          if (!forceTokenRefresh && statusRes.status === 401 && auth.currentUser?.uid === user.uid) {
            await syncAuthUserSession(auth.currentUser, true);
            return;
          }
          nextAuthError = {
            code: safeCode,
            httpStatus: statusRes.status,
            message: safeMessage,
          };
          console.warn(
            `Membership status request returned HTTP ${statusRes.status} (${safeCode}) from ${resolveApiUrl('/api/membership/status')}`
          );
        } else {
          statusPayload = (await statusRes.json().catch(() => null)) as {
            isAdmin?: boolean;
            isTeacher?: boolean;
            adminReauthRequired?: boolean;
            adminAuthReason?: 'email_mismatch' | 'email_unverified' | 'google_provider_required';
          } | null;
          if (!statusPayload) {
            nextAuthError = {
              code: 'INVALID_STATUS_RESPONSE',
              httpStatus: statusRes.status,
              message:
                'The verification API returned an unexpected response. Please retry or sign out and sign in again.',
            };
          } else if (
            !forceTokenRefresh &&
            (statusPayload.adminReauthRequired || statusPayload.adminAuthReason === 'email_unverified') &&
            auth.currentUser?.uid === user.uid
          ) {
            await syncAuthUserSession(auth.currentUser, true);
            return;
          } else if (statusPayload.adminAuthReason === 'email_unverified') {
            nextAuthError = {
              code: 'EMAIL_NOT_VERIFIED',
              message:
                'Your administrator email is not verified on this session. Please sign out and sign in with your verified Google account.',
            };
          } else if (statusPayload.adminReauthRequired) {
            nextAuthError = {
              code: 'GOOGLE_REAUTH_REQUIRED',
              message:
                'Please sign out and sign in with Google again to refresh your verified administrator session.',
            };
          } else if (statusPayload.isAdmin && !effectiveEmailVerified) {
            nextAuthError = {
              code: 'EMAIL_NOT_VERIFIED',
              message:
                'Your current session is missing a verified email flag. Please sign out and sign in with Google again.',
            };
          } else if (
            reg &&
            !reg.ok &&
            reg.httpStatus !== 404 &&
            (reg.code === 'DEVICE_SESSION_MISMATCH' ||
              reg.code === 'DEVICE_SESSION_INVALID' ||
              reg.code === 'DEVICE_SESSION_REQUIRED' ||
              reg.code === 'DEVICE_SESSION_CHECK_UNAVAILABLE')
          ) {
            nextAuthError = {
              code: reg.code,
              httpStatus: reg.httpStatus,
              message: reg.message,
            };
          }
        }

        const isTransientStatusFailure =
          !statusRes ||
          statusRes.status >= 500 ||
          nextAuthError?.code === 'INVALID_STATUS_RESPONSE';

        let hasAdminGrant = false;
        if (statusPayload) {
          hasAdminGrant = Boolean(effectiveEmailVerified && statusPayload?.isAdmin);
          if (hasAdminGrant) {
            verifiedAdminUidRef.current = user.uid;
          } else if (verifiedAdminUidRef.current === user.uid) {
            verifiedAdminUidRef.current = '';
          }
        } else if (
          isTransientStatusFailure &&
          effectiveEmailVerified &&
          verifiedAdminUidRef.current === user.uid
        ) {
          // Keep the previously server-verified grant for the exact same UID during transient outages.
          // Unverified sessions never receive admin privileges on failure.
          hasAdminGrant = true;
        } else {
          verifiedAdminUidRef.current = '';
        }

        const hasTeacherGrant = Boolean(
          effectiveEmailVerified &&
            (statusPayload?.isTeacher || teacherDoc?.exists() || hasAdminGrant)
        );
        if (isStaleSync()) return;
        setAuthStatusError(nextAuthError);
        setIsAdminGrant(hasAdminGrant);
        setIsTeacherGrant(hasTeacherGrant);

        if (userDoc && userDoc.exists()) {
          const loadedProfile = userDoc.data() as UserProfile;
          setUserProfile(loadedProfile);
          if (isValidThemeMode(loadedProfile.themePreference) && !hasExplicitThemeChoiceRef.current) {
            hasExplicitThemeChoiceRef.current = true;
            setHasExplicitThemeChoice(true);
            setThemePreferenceState(loadedProfile.themePreference);
            try {
              window.localStorage.setItem(THEME_PREF_STORAGE_KEY, loadedProfile.themePreference);
            } catch {
              // Ignore storage quota errors
            }
          }
        } else if (userDoc && !userDoc.exists() && user.email) {
          const pendingName = pendingSignupDisplayNameRef.current.trim();
          pendingSignupDisplayNameRef.current = '';
          const initialRole: UserRole = hasAdminGrant ? 'admin' : 'student';
          const newProfile: UserProfile = {
            uid: user.uid,
            displayName: (pendingName || user.displayName || user.email.split('@')[0]).slice(0, 120),
            email: user.email.slice(0, 200),
            photoURL: user.photoURL ? user.photoURL.slice(0, 500) : '',
            role: initialRole,
            membershipTier: 'free',
            membershipStatus: 'inactive',
            lifetimeAccess: false,
            currentLevel: 'Beginner',
            enrolledCourseIds: [],
          };
          await setDoc(doc(db, 'users', user.uid), {
            ...newProfile,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          setUserProfile(newProfile);
          setNewlyRegisteredUid(user.uid);
        }
      } catch (error) {
        console.error('Auth profile sync error:', error);
        if (!isStaleSync()) {
          setDeviceSessionVerified(false);
          setAuthStatusError({
            code: 'AUTH_SYNC_ERROR',
            message:
              'An error occurred while verifying your account permissions. Please retry or sign in again.',
          });
          setAuthReady(true);
        }
      } finally {
        if (!isStaleSync() && !awaitingTokenUpgrade) {
          setAuthReady(true);
        }
      }
    },
    [handleForcedDeviceSignOut]
  );

  const retryAuthStatusSync = useCallback(async () => {
    const user = auth.currentUser;
    if (!user) return;
    await syncAuthUserSession(user, true);
  }, [syncAuthUserSession]);

  const retryDeviceRegistration = useCallback(async () => {
    const user = auth.currentUser;
    if (!user) return;
    const tokenResult = await user.getIdTokenResult(true).catch(() => null);
    if (!tokenResult?.token) return;
    const boundClaimSessionId =
      typeof tokenResult.claims.deviceSessionId === 'string' &&
      tokenResult.claims.deviceSessionId.trim()
        ? tokenResult.claims.deviceSessionId.trim()
        : undefined;
    let reg: DeviceSessionRegistrationResult | null = null;
    let regErrorCode = '';
    let regErrorMessage = '';
    try {
      reg = await registerDeviceSessionForUser(user.uid, tokenResult.token, boundClaimSessionId);
    } catch (regErr) {
      const classified = classifyDeviceSessionRequestError(regErr);
      regErrorCode = classified.code;
      regErrorMessage = classified.message;
      console.warn('[auth] device session retry registration failed', {
        code: getAuthErrorCode(regErr) || classified.code,
      });
    }
    const attemptKey =
      reg && reg.ok
        ? `${user.uid}:${reg.sessionId}:${tokenResult.issuedAtTime || tokenResult.authTime || ''}:${tokenResult.signInProvider || ''}`
        : '';
    if (reg && reg.ok && tokenResult.claims.deviceSessionId === reg.sessionId) {
      upgradedCustomTokenAttemptRef.current = '';
    }
    let outcome = evaluateDeviceSessionVerification({
      reg,
      regErrorCode,
      regErrorMessage,
      boundClaimSessionId,
      attemptAlreadyMade: Boolean(attemptKey && upgradedCustomTokenAttemptRef.current === attemptKey),
    });
    if (outcome.state === 'upgrade_needed') {
      upgradedCustomTokenAttemptRef.current = attemptKey;
      try {
        await signInWithCustomToken(auth, outcome.customToken);
        return;
      } catch {
        upgradedCustomTokenAttemptRef.current = '';
        outcome = evaluateDeviceSessionVerification({
          reg,
          boundClaimSessionId,
          customTokenUpgradeFailed: true,
        });
      }
    }
    if (outcome.state === 'verified') {
      setDeviceLimitState(null);
      setDeviceRevokedNotice(null);
      setAuthStatusError(null);
      await syncAuthUserSession(user, true);
    } else if (outcome.state === 'limit_exceeded') {
      setDeviceSessionVerified(false);
      setDeviceLimitState({
        exceeded: true,
        maxDevices: outcome.maxDevices,
        message: outcome.message,
        activeDevices: outcome.activeDevices,
      });
    } else if (outcome.state === 'revoked') {
      setDeviceSessionVerified(false);
      await handleForcedDeviceSignOut(outcome.message);
    } else {
      setDeviceSessionVerified(false);
      setAuthStatusError(
        outcome.state === 'error'
          ? {
              code: outcome.code,
              httpStatus: outcome.httpStatus,
              message: outcome.message,
            }
          : {
              code: 'DEVICE_SESSION_CLAIM_MISSING',
              message:
                'Your sign-in session is missing device verification. Please retry or sign out and sign in again.',
            }
      );
    }
  }, [handleForcedDeviceSignOut, syncAuthUserSession]);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      setFirebaseUser(user);
      if (!user) {
        syncGenerationRef.current += 1;
        setUserProfile(null);
        setDeviceLimitState(null);
        setLessons([]);
        setStudentProgress([]);
        setMySubmissions([]);
        setMyPurchaseRequests([]);
        setAllSubmissions([]);
        setAllUsers([]);
        setAllSubscriptions([]);
        setIsAdminGrant(false);
        setVerifiedEmailClaimUid('');
        setAuthStatusError(null);
        setAdminDataError(null);
        upgradedCustomTokenAttemptRef.current = '';
        verifiedAdminUidRef.current = '';
        pendingSignupDisplayNameRef.current = '';
        setIsTeacherGrant(false);
        setDeviceSessionVerified(false);
        setAuthReady(true);
        return;
      }

      // Reset account-specific state immediately while syncing the active user
      setDeviceSessionVerified(false);
      if (verifiedAdminUidRef.current && verifiedAdminUidRef.current !== user.uid) {
        verifiedAdminUidRef.current = '';
        setIsAdminGrant(false);
        setIsTeacherGrant(false);
        setVerifiedEmailClaimUid('');
      }
      setUserProfile((prev) => (prev && prev.uid === user.uid ? prev : null));
      setMyPurchaseRequests((prev) => (prev.length > 0 && prev[0]?.userId === user.uid ? prev : []));

      await syncAuthUserSession(user, false);
    });
    return unsubscribe;
  }, [syncAuthUserSession]);

  useEffect(() => {
    if (authReady) {
      refreshUserAndAdminData();
    }
  }, [authReady, refreshUserAndAdminData]);

  useEffect(() => {
    if (redirectCheckStartedRef.current) return;
    redirectCheckStartedRef.current = true;
    let active = true;

    completeGoogleRedirectSignInWithMeta()
      .then(async ({ user: redirectUser, hadPendingRedirect, persistenceMode }) => {
        if (!active) return;
        if (redirectUser) {
          setRedirectAuthError(null);
          setAuthModalOpen(false);
          if (redirectSyncedUidRef.current !== redirectUser.uid) {
            redirectSyncedUidRef.current = redirectUser.uid;
            await syncAuthUserSession(redirectUser, true);
          }
          return;
        }

        if (!hadPendingRedirect) return;

        // Wait for Auth state restoration before treating a null redirect result
        // as an iOS Safari ITP / storage-blocked silent failure.
        if (typeof auth.authStateReady === 'function') {
          await auth.authStateReady().catch(() => undefined);
        }
        if (!active) return;

        clearGoogleRedirectPending();
        if (auth.currentUser) {
          setRedirectAuthError(null);
          setAuthModalOpen(false);
          return;
        }

        console.warn('[auth] redirect returned without user session', {
          firstPartyAuth: isUsingFirstPartyAuthDomain(),
          persistenceMode,
        });
        setRedirectAuthError(
          'Google Sign-In returned without keeping your session (this commonly happens on iPhone Safari when cross-site storage is blocked or the login was cancelled). Please try again, disable content blockers temporarily, or sign in with email and password.'
        );
        setAuthModalOpen(true);
      })
      .catch((error) => {
        if (!active) return;
        const code = getAuthErrorCode(error);
        if (code === 'auth/no-auth-event') return;
        console.warn('[auth] google redirect sign-in failed', {
          code: code || 'unknown',
          firstPartyAuth: isUsingFirstPartyAuthDomain(),
        });
        setRedirectAuthError(getAuthErrorMessage(error));
        setAuthModalOpen(true);
      });
    return () => {
      active = false;
    };
  }, [syncAuthUserSession]);

  const signIn = useCallback(
    async (mode?: GoogleSignInMode) => {
      setRedirectAuthError(null);
      const resolvedMode: GoogleSignInMode =
        mode ?? (shouldPreferRedirectAuth() ? 'redirect' : 'popup');
      const result = await signInWithGoogle({ mode: resolvedMode });
      if (result.mode === 'popup' && result.user) {
        setAuthModalOpen(false);
        await syncAuthUserSession(result.user, true);
      }
    },
    [syncAuthUserSession]
  );

  const signInWithEmail = useCallback(async (email: string, password: string) => {
    await signInWithEmailAndPassword(auth, email.trim(), password);
    setAuthModalOpen(false);
  }, []);

  const registerWithEmail = useCallback(
    async (_displayName: string, _email: string, _password: string) => {
      // Direct unverified client-side registration is disabled; callers must complete server-side
      // Gmail OTP verification before account creation (see completeOtpRegistration).
      throw new Error('Gmail OTP verification is required before creating an account.');
    },
    []
  );

  const completeOtpRegistration = useCallback(
    async (params: {
      uid: string;
      email: string;
      displayName: string;
      password: string;
      deviceSessionId?: string;
      customToken?: string;
    }) => {
      if (!params.customToken || !params.deviceSessionId) {
        throw new Error(
          'Could not complete secure device-bound sign-in. Please request a new code or sign in again.'
        );
      }
      const cleanName = params.displayName.trim().slice(0, 120) || params.email.split('@')[0];
      pendingSignupDisplayNameRef.current = cleanName;
      setStoredDeviceSessionId(params.uid, params.deviceSessionId);
      await signInWithCustomToken(auth, params.customToken);
      // Do NOT write users/{uid} before onAuthStateChanged confirms the active device-bound token.
      setNewlyRegisteredUid(params.uid);
      setAuthModalOpen(false);
    },
    []
  );

  const signOut = useCallback(async () => {
    const currentUid = auth.currentUser?.uid;
    if (currentUid) {
      await logoutCurrentDeviceSessionOnServer(currentUid).catch(() => {});
    }
    setNewlyRegisteredUid(null);
    setDeviceLimitState(null);
    setLessons([]);
    await signOutUser();
    setRoute({ name: 'home' });
    window.history.pushState({}, '', '/');
  }, []);

  const syncDefaultsToDatabase = useCallback(async () => {
    if (!isAdmin || !firebaseUser) return;
    try {
      const token = await firebaseUser.getIdToken();
      const seedRes = await apiFetch(resolveApiUrl('/api/admin/seed-lessons'), {
        headers: { Authorization: `Bearer ${token}` },
      });
      const seedData = (await seedRes.json().catch(() => ({}))) as { lessons?: Lesson[] };
      const seedLessons = Array.isArray(seedData.lessons) ? seedData.lessons : [];

      const batch = writeBatch(db);
      for (const lvl of DEFAULT_LEVELS) {
        batch.set(
          doc(db, 'levels', lvl.id),
          stripUndefined({
            ...lvl,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          })
        );
      }
      for (const course of DEFAULT_COURSES) {
        batch.set(
          doc(db, 'courses', course.id),
          stripUndefined({
            ...course,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          })
        );
      }
      for (const lesson of seedLessons) {
        batch.set(
          doc(db, 'lessons', lesson.id),
          stripUndefined({
            ...lesson,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          })
        );
        batch.set(doc(db, 'lessonCatalog', lesson.id), {
          id: lesson.id,
          courseId: lesson.courseId || '',
          module: lesson.module,
          title: lesson.title,
          levelId: lesson.levelId,
          levelName: lesson.levelName,
          order: lesson.order,
          summary: lesson.summary,
          durationMinutes: lesson.durationMinutes,
          thumbnailUrl: lesson.thumbnailUrl || '',
          isPopular: Boolean(lesson.isPopular),
          isFreePreview: Boolean(lesson.isFreePreview),
          isPublished: Boolean(lesson.isPublished),
          updatedAt: serverTimestamp(),
        });
      }
      for (const page of DEFAULT_SITE_PAGES) {
        batch.set(
          doc(db, 'sitePages', page.id),
          stripUndefined({
            ...page,
            updatedBy: firebaseUser?.uid || 'admin',
            updatedAt: serverTimestamp(),
          })
        );
      }
      for (const plan of DEFAULT_MEMBERSHIP_PLANS) {
        batch.set(
          doc(db, 'membershipPlans', plan.id),
          stripUndefined({
            ...plan,
            updatedAt: serverTimestamp(),
          })
        );
      }
      for (const media of DEFAULT_MEDIA_ITEMS) {
        batch.set(
          doc(db, 'mediaItems', media.id),
          stripUndefined({
            ...media,
            uploadedBy: firebaseUser?.uid || 'admin',
            createdAt: serverTimestamp(),
          })
        );
      }
      batch.set(
        doc(db, 'siteSettings', 'global'),
        stripUndefined({
          ...DEFAULT_SITE_SETTINGS,
          updatedAt: serverTimestamp(),
        })
      );
      await batch.commit();
      await refreshPublicData();
      await refreshUserAndAdminData();
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, 'syncDefaultsToDatabase');
    }
  }, [firebaseUser, isAdmin, refreshPublicData, refreshUserAndAdminData]);

  const saveSitePage = useCallback(
    async (page: SitePage) => {
      const id = sanitizeId(page.id);
      const pathStr = `sitePages/${id}`;
      try {
        const cleanSections = stripUndefined(page.sections.slice(0, 35));
        const payload: Record<string, unknown> = {
          id,
          slug: page.slug.slice(0, 100),
          title: page.title.slice(0, 160),
          isPublished: Boolean(page.isPublished),
          isSystemPage: Boolean(page.isSystemPage),
          sections: cleanSections,
          updatedBy: firebaseUser?.uid || 'admin',
          updatedAt: serverTimestamp(),
        };
        if (page.description) {
          payload.description = page.description.slice(0, 400);
        }
        await setDoc(doc(db, 'sitePages', id), stripUndefined(payload));
        setSitePages((prev) => {
          const exists = prev.some((p) => p.id === id);
          const nextPage = stripUndefined({ ...page, id, sections: cleanSections });
          return exists ? prev.map((p) => (p.id === id ? nextPage : p)) : [...prev, nextPage];
        });
      } catch (error) {
        handleFirestoreError(error, OperationType.WRITE, pathStr);
      }
    },
    [firebaseUser]
  );

  const saveBurmeseContent = useCallback(
    async (nextStore: BurmeseContentStore) => {
      if (!isAdmin) {
        throw new Error('Administrator permission is required to save Burmese content.');
      }
      const pathStr = `sitePages/${BURMESE_CMS_DOC_ID}`;
      try {
        const serialized = serializeBurmeseStoreToSitePage(nextStore, firebaseUser?.uid || 'admin');
        const payload = stripUndefined({
          ...serialized,
          id: BURMESE_CMS_DOC_ID,
          isPublished: true,
          isSystemPage: true,
          updatedBy: firebaseUser?.uid || 'admin',
          updatedAt: serverTimestamp(),
        });
        await setDoc(doc(db, 'sitePages', BURMESE_CMS_DOC_ID), payload);
        setBurmeseContent({
          ...nextStore,
          updatedAt: new Date().toISOString(),
          updatedBy: firebaseUser?.uid || 'admin',
        });
      } catch (error) {
        handleFirestoreError(error, OperationType.WRITE, pathStr);
        throw error;
      }
    },
    [firebaseUser, isAdmin]
  );

  const deleteSitePage = useCallback(async (pageId: string) => {
    const id = sanitizeId(pageId);
    try {
      await deleteDoc(doc(db, 'sitePages', id));
      setSitePages((prev) => prev.filter((p) => p.id !== id));
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, `sitePages/${id}`);
    }
  }, []);

  const saveCourse = useCallback(async (course: Course) => {
    const id = sanitizeId(course.id);
    const ref = doc(db, 'courses', id);
    try {
      const existingSnap = await getDoc(ref);
      const payload: Record<string, unknown> = {
        id,
        title: course.title.slice(0, 160),
        levelId: sanitizeId(course.levelId),
        levelName: course.levelName.slice(0, 80),
        instructorName: (course.instructorName || `${BRAND_NAME} Faculty`).slice(0, 120),
        durationLabel: (course.durationLabel || '4 Weeks').slice(0, 60),
        lessonCount: Number(course.lessonCount || 10),
        thumbnailUrl: (course.thumbnailUrl || '').slice(0, 500),
        description: course.description.slice(0, 1500),
        objectives: (course.objectives || []).slice(0, 20),
        isFeatured: Boolean(course.isFeatured),
        isPublished: Boolean(course.isPublished),
        membershipRequired: course.membershipRequired,
        createdAt: existingSnap.exists() ? existingSnap.data().createdAt : serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      if (course.category) {
        payload.category = course.category;
      }
      await setDoc(ref, payload);
      setCourses((prev) => {
        const next = { ...course, id };
        return prev.some((c) => c.id === id) ? prev.map((c) => (c.id === id ? next : c)) : [...prev, next];
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, `courses/${id}`);
    }
  }, []);

  const deleteCourse = useCallback(async (courseId: string) => {
    const id = sanitizeId(courseId);
    try {
      await deleteDoc(doc(db, 'courses', id));
      setCourses((prev) => prev.filter((c) => c.id !== id));
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, `courses/${id}`);
    }
  }, []);

  const saveLesson = useCallback(
    async (
      lesson: Lesson,
      options?: {
        notifyStudents?: boolean;
        notificationType?: 'lesson' | 'material';
        notificationNote?: string;
      }
    ) => {
      const id = sanitizeId(lesson.id);
      const ref = doc(db, 'lessons', id);
      try {
        const existingSnap = await getDoc(ref);
        const isNewLesson = !existingSnap.exists();
        const payload: Record<string, unknown> = {
          id,
          courseId: (lesson.courseId || '').slice(0, 128),
          module: lesson.module,
          title: lesson.title.slice(0, 200),
          levelId: sanitizeId(lesson.levelId),
          levelName: lesson.levelName.slice(0, 80),
          order: Number(lesson.order || 1),
          summary: lesson.summary.slice(0, 600),
          durationMinutes: Math.max(1, Math.min(600, Number(lesson.durationMinutes || 15))),
          thumbnailUrl: (lesson.thumbnailUrl || '').slice(0, 500),
          audioUrl: (lesson.audioUrl || '').slice(0, 500),
          videoUrl: (lesson.videoUrl || '').slice(0, 500),
          downloadableDocs: (lesson.downloadableDocs || []).slice(0, 20),
          contentBlocks: lesson.contentBlocks || {},
          exercises: (lesson.exercises || []).slice(0, 50),
          isPopular: Boolean(lesson.isPopular),
          isFreePreview: Boolean(lesson.isFreePreview),
          isPublished: Boolean(lesson.isPublished),
          createdAt: existingSnap.exists() ? existingSnap.data().createdAt : serverTimestamp(),
          updatedAt: serverTimestamp(),
        };
        const previewPayload: LessonPreview = {
          id,
          courseId: (lesson.courseId || '').slice(0, 128),
          module: lesson.module,
          title: lesson.title.slice(0, 200),
          levelId: sanitizeId(lesson.levelId),
          levelName: lesson.levelName.slice(0, 80),
          order: Number(lesson.order || 1),
          summary: lesson.summary.slice(0, 600),
          durationMinutes: Math.max(1, Math.min(600, Number(lesson.durationMinutes || 15))),
          thumbnailUrl: (lesson.thumbnailUrl || '').slice(0, 500),
          isPopular: Boolean(lesson.isPopular),
          isFreePreview: Boolean(lesson.isFreePreview),
          isPublished: Boolean(lesson.isPublished),
        };
        const batch = writeBatch(db);
        batch.set(ref, stripUndefined(payload));
        batch.set(
          doc(db, 'lessonCatalog', id),
          stripUndefined({
            ...previewPayload,
            updatedAt: serverTimestamp(),
          })
        );

        if (lesson.isPublished && (options?.notifyStudents || isNewLesson)) {
          const notifId = sanitizeId(`notif_${id}_${Date.now()}`).slice(0, 190);
          const notifType: NotificationType =
            options?.notificationType ||
            ((lesson.downloadableDocs || []).length > 0 && !isNewLesson ? 'material' : 'lesson');
          const notifTitle =
            notifType === 'material'
              ? `New Learning Material: ${lesson.title}`.slice(0, 160)
              : `New ${lesson.module.charAt(0).toUpperCase() + lesson.module.slice(1)} Lesson: ${lesson.title}`.slice(
                  0,
                  160
                );
          const notifMessage = (
            options?.notificationNote ||
            `${lesson.levelName} · ${lesson.durationMinutes} min — ${lesson.summary}`
          ).slice(0, 2000);
          batch.set(doc(db, 'notifications', notifId), {
            id: notifId,
            type: notifType,
            title: notifTitle,
            message: notifMessage,
            targetType: 'all',
            actionRoute: `/${lesson.module}/${id}`,
            createdBy: firebaseUser?.uid || 'admin',
            createdAt: serverTimestamp(),
          });
        }

        await batch.commit();

        setLessons((prev) => {
          const next = { ...lesson, id };
          return prev.some((l) => l.id === id)
            ? prev.map((l) => (l.id === id ? next : l))
            : [...prev, next];
        });
        setLessonPreviews((prev) =>
          prev.some((l) => l.id === id)
            ? prev.map((l) => (l.id === id ? previewPayload : l))
            : [...prev, previewPayload]
        );
      } catch (error) {
        handleFirestoreError(error, OperationType.WRITE, `lessons/${id}`);
      }
    },
    [firebaseUser]
  );

  const deleteLesson = useCallback(async (lessonId: string) => {
    const id = sanitizeId(lessonId);
    try {
      const batch = writeBatch(db);
      batch.delete(doc(db, 'lessons', id));
      batch.delete(doc(db, 'lessonCatalog', id));
      await batch.commit();
      setLessons((prev) => prev.filter((l) => l.id !== id));
      setLessonPreviews((prev) => prev.filter((l) => l.id !== id));
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, `lessons/${id}`);
    }
  }, []);

  const saveLevel = useCallback(async (level: LearningLevel) => {
    const id = sanitizeId(level.id);
    const ref = doc(db, 'levels', id);
    try {
      const existingSnap = await getDoc(ref);
      await setDoc(ref, {
        id,
        name: level.name.slice(0, 80),
        cefrCode: level.cefrCode.slice(0, 20),
        order: Number(level.order || 1),
        description: level.description.slice(0, 500),
        isPublished: Boolean(level.isPublished),
        createdAt: existingSnap.exists() ? existingSnap.data().createdAt : serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      setLevels((prev) => {
        const next = { ...level, id };
        const merged = prev.some((l) => l.id === id)
          ? prev.map((l) => (l.id === id ? next : l))
          : [...prev, next];
        return merged.sort((a, b) => a.order - b.order);
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, `levels/${id}`);
    }
  }, []);

  const deleteLevel = useCallback(async (levelId: string) => {
    const id = sanitizeId(levelId);
    try {
      await deleteDoc(doc(db, 'levels', id));
      setLevels((prev) => prev.filter((l) => l.id !== id));
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, `levels/${id}`);
    }
  }, []);

  const saveMembershipPlan = useCallback(
    async (plan: MembershipPlan) => {
      const id = sanitizeId(plan.id || 'plan_lifetime');
      try {
        const defaultMatch = DEFAULT_MEMBERSHIP_PLANS.find((p) => p.id === id);
        const normalized = normalizeMembershipPlanItem(
          {
            ...plan,
            id,
            name: plan.name.trim().slice(0, 100) || defaultMatch?.name || 'Membership Plan',
            tagline: (plan.tagline || '').slice(0, 200),
            description: (plan.description || '').slice(0, 600),
            priceAmount: Math.max(0, Number(plan.priceAmount ?? defaultMatch?.priceAmount ?? 10000)),
            currency: (plan.currency || 'MMK').slice(0, 16),
            billingType: plan.billingType === 'recurring' ? 'recurring' : 'one_time',
            billingLabel:
              typeof plan.billingLabel === 'string'
                ? plan.billingLabel.trim().slice(0, 100)
                : '',
            priceSubtitle:
              typeof plan.priceSubtitle === 'string'
                ? plan.priceSubtitle.trim().slice(0, 140)
                : '',
            summaryHeader:
              typeof plan.summaryHeader === 'string'
                ? plan.summaryHeader.trim().slice(0, 100)
                : '',
            durationDays:
              typeof plan.durationDays === 'number' && !Number.isNaN(plan.durationDays)
                ? Math.max(0, Math.min(36500, Math.round(plan.durationDays)))
                : defaultMatch?.durationDays ?? 0,
            durationLabel:
              typeof plan.durationLabel === 'string'
                ? plan.durationLabel.trim().slice(0, 100)
                : '',
            allowedModules: sanitizeAllowedModules(
              plan.allowedModules,
              defaultMatch?.allowedModules || ALL_SKILL_MODULES
            ),
            tierKey: plan.tierKey || defaultMatch?.tierKey || 'lifetime',
            buttonText: (plan.buttonText || defaultMatch?.buttonText || 'Select Plan').slice(0, 80),
            cardStyles: plan.cardStyles || defaultMatch?.cardStyles || DEFAULT_LIFETIME_PLAN.cardStyles,
            monthlyPrice: 0,
            annualPrice: 0,
            features: plan.features.slice(0, 30),
            highlighted: Boolean(plan.highlighted),
            order: Number(plan.order || defaultMatch?.order || 1),
            isPublished: Boolean(plan.isPublished),
          },
          defaultMatch
        );

        const existingSnap = await getDocs(query(collection(db, 'membershipPlans'), limit(20))).catch(
          () => null
        );
        const existingMap = new Map<string, MembershipPlan>();
        if (existingSnap) {
          for (const d of existingSnap.docs) {
            existingMap.set(d.id, d.data() as MembershipPlan);
          }
        }

        const batch = writeBatch(db);
        batch.set(
          doc(db, 'membershipPlans', id),
          stripUndefined({
            ...normalized,
            updatedAt: serverTimestamp(),
          })
        );

        // Ensure all 3 canonical plans exist in Firestore once admin edits/toggles any plan
        // so enabling/disabling a plan persists cleanly across refreshes.
        const nextListById = new Map<string, MembershipPlan>();
        for (const p of membershipPlans) nextListById.set(p.id, p);
        nextListById.set(id, normalized);

        for (const defPlan of DEFAULT_MEMBERSHIP_PLANS) {
          if (defPlan.id === id) continue;
          const remoteDoc = existingMap.get(defPlan.id);
          if (!remoteDoc || typeof remoteDoc.durationDays !== 'number') {
            const candidate = normalizeMembershipPlanItem(
              remoteDoc || nextListById.get(defPlan.id) || defPlan,
              defPlan
            );
            nextListById.set(defPlan.id, candidate);
            batch.set(
              doc(db, 'membershipPlans', defPlan.id),
              stripUndefined({
                ...candidate,
                updatedAt: serverTimestamp(),
              })
            );
          }
        }

        await batch.commit();
        setMembershipPlans(
          Array.from(nextListById.values()).sort((a, b) => (a.order ?? 1) - (b.order ?? 1))
        );
      } catch (error) {
        handleFirestoreError(error, OperationType.WRITE, `membershipPlans/${id}`);
      }
    },
    [membershipPlans]
  );

  const saveSiteSettings = useCallback(async (settings: SiteSettings) => {
    const id = 'global';
    const paymentConfig = settings.paymentConfig
      ? {
          methodName: (settings.paymentConfig.methodName || '').trim().slice(0, 120),
          accountNumber: (settings.paymentConfig.accountNumber || '').trim().slice(0, 120),
          accountHolderName: (settings.paymentConfig.accountHolderName || '').trim().slice(0, 120),
          qrImageUrl: (settings.paymentConfig.qrImageUrl || '').trim().slice(0, 500),
          instructions: (settings.paymentConfig.instructions || '').trim().slice(0, 1500),
          methods: resolvePaymentMethodsMap(settings.paymentConfig),
        }
      : DEFAULT_SITE_SETTINGS.paymentConfig;
    const navItems = sanitizeNavItems(settings.navItems);
    const sanitizedTheme = sanitizeThemeConfig(settings.themeConfig);
    try {
      await setDoc(
        doc(db, 'siteSettings', id),
        stripUndefined({
          id,
          brandName: settings.brandName.slice(0, 80),
          footerSummary: (settings.footerSummary || '').slice(0, 400),
          contactEmail: (settings.contactEmail || '').slice(0, 200),
          contactPhone: (settings.contactPhone || '').slice(0, 60),
          contactAddress: (settings.contactAddress || '').slice(0, 240),
          navItems,
          paymentConfig,
          themeConfig: sanitizedTheme,
          isPublic: true,
          updatedAt: serverTimestamp(),
        })
      );
      setSiteSettings({
        ...settings,
        id,
        navItems,
        paymentConfig,
        themeConfig: sanitizedTheme,
        isPublic: true,
      });
      try {
        window.localStorage.setItem(SITE_THEME_CACHE_KEY, JSON.stringify(sanitizedTheme));
      } catch {
        // Ignore storage quota errors
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, 'siteSettings/global');
    }
  }, []);

  const applyPaymentMethodsUpdate = useCallback((methods: PaymentMethodsMap) => {
    setSiteSettings((prev) => ({
      ...prev,
      paymentConfig: {
        ...(prev.paymentConfig || DEFAULT_SITE_SETTINGS.paymentConfig!),
        methods: resolvePaymentMethodsMap({ methods }),
      },
    }));
  }, []);

  const addMediaItem = useCallback(
    async (item: MediaItem) => {
      const id = sanitizeId(item.id);
      try {
        const payload = {
          id,
          name: item.name.slice(0, 200),
          url: item.url.slice(0, 500),
          category: item.category,
          mimeType: (item.mimeType || 'image/jpeg').slice(0, 120),
          sizeBytes: Number(item.sizeBytes || 0),
          altText: (item.altText || item.name).slice(0, 240),
          isPublished: true,
          uploadedBy: firebaseUser?.uid || 'admin',
          createdAt: serverTimestamp(),
        };
        await setDoc(doc(db, 'mediaItems', id), payload);
        setMediaItems((prev) => [{ ...item, id, isPublished: true }, ...prev]);
      } catch (error) {
        handleFirestoreError(error, OperationType.CREATE, `mediaItems/${id}`);
      }
    },
    [firebaseUser]
  );

  const deleteMediaItem = useCallback(async (mediaId: string) => {
    const id = sanitizeId(mediaId);
    try {
      await deleteDoc(doc(db, 'mediaItems', id));
      setMediaItems((prev) => prev.filter((m) => m.id !== id));
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, `mediaItems/${id}`);
    }
  }, []);

  const recordProgress = useCallback(
    async (entry: Omit<StudentProgress, 'id' | 'userId' | 'updatedAt'>) => {
      if (!firebaseUser) return;
      const uid = firebaseUser.uid;
      const docId = sanitizeId(`${uid}_${entry.lessonId}`).slice(0, 190);
      const completedAt = entry.completed
        ? entry.completedAt || new Date().toISOString()
        : entry.completedAt;
      const matchedPreview = lessonPreviews.find((l) => l.id === entry.lessonId);
      const lessonTitle = (entry.lessonTitle || matchedPreview?.title || '').slice(0, 200);
      const durationMinutes =
        typeof entry.durationMinutes === 'number'
          ? Math.max(0, Math.min(600, Math.round(entry.durationMinutes)))
          : matchedPreview?.durationMinutes || 0;
      try {
        const writePayload = stripUndefined({
          id: docId,
          userId: uid,
          lessonId: sanitizeId(entry.lessonId),
          lessonTitle: lessonTitle || undefined,
          module: entry.module,
          completed: Boolean(entry.completed),
          score: Number(entry.score),
          totalQuestions: Number(entry.totalQuestions),
          durationMinutes,
          completedAt,
          updatedAt: serverTimestamp(),
        });
        await setDoc(doc(db, 'studentProgress', docId), writePayload);
        setStudentProgress((prev) => {
          const item: StudentProgress = {
            ...entry,
            id: docId,
            userId: uid,
            lessonTitle: lessonTitle || entry.lessonTitle,
            durationMinutes,
            completedAt,
            updatedAt: completedAt || new Date().toISOString(),
          };
          return prev.some((p) => p.id === docId)
            ? prev.map((p) => (p.id === docId ? item : p))
            : [...prev, item];
        });
      } catch (error) {
        handleFirestoreError(error, OperationType.WRITE, `studentProgress/${docId}`);
      }
    },
    [firebaseUser, lessonPreviews]
  );

  const updateStudentProfile = useCallback(
    async (updates: {
      displayName?: string;
      photoURL?: string;
      bio?: string;
      learningGoal?: string;
      preferredModule?: SkillModule | '';
      currentLevel?: string;
    }) => {
      if (!firebaseUser || !userProfile) {
        setAuthModalOpen(true);
        return;
      }
      const nextNameRaw =
        typeof updates.displayName === 'string'
          ? updates.displayName
          : userProfile.displayName;
      const cleanName = nextNameRaw.trim().slice(0, 120);
      if (!cleanName) {
        throw new Error('Display name cannot be empty.');
      }
      const cleanPhoto = (updates.photoURL ?? userProfile.photoURL ?? '').trim().slice(0, 500);
      const cleanBio = (updates.bio ?? userProfile.bio ?? '').trim().slice(0, 300);
      const cleanGoal = (updates.learningGoal ?? userProfile.learningGoal ?? '').trim().slice(0, 160);
      const cleanLevel = (updates.currentLevel ?? userProfile.currentLevel ?? 'Beginner')
        .trim()
        .slice(0, 80);

      const firestoreUpdates: Record<string, unknown> = {
        photoURL: cleanPhoto,
        bio: cleanBio,
        learningGoal: cleanGoal,
        currentLevel: cleanLevel,
        updatedAt: serverTimestamp(),
      };
      if (typeof updates.displayName === 'string' && updates.displayName.trim()) {
        firestoreUpdates.displayName = cleanName;
      }
      const validMod =
        updates.preferredModule &&
        ['listening', 'reading', 'speaking', 'writing', 'grammar'].includes(updates.preferredModule)
          ? updates.preferredModule
          : undefined;
      if (validMod) {
        firestoreUpdates.preferredModule = validMod;
      }

      try {
        await updateDoc(doc(db, 'users', firebaseUser.uid), firestoreUpdates);
        if (cleanPhoto.startsWith('http://') || cleanPhoto.startsWith('https://')) {
          await updateProfile(firebaseUser, {
            ...(typeof updates.displayName === 'string' ? { displayName: cleanName } : {}),
            photoURL: cleanPhoto,
          }).catch(() => null);
        } else if (typeof updates.displayName === 'string') {
          await updateProfile(firebaseUser, { displayName: cleanName }).catch(() => null);
        }
        setUserProfile((prev) =>
          prev
            ? {
                ...prev,
                ...(typeof updates.displayName === 'string' ? { displayName: cleanName } : {}),
                photoURL: cleanPhoto,
                bio: cleanBio,
                learningGoal: cleanGoal,
                currentLevel: cleanLevel,
                preferredModule: validMod ?? prev.preferredModule,
              }
            : prev
        );
      } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, `users/${firebaseUser.uid}`);
      }
    },
    [firebaseUser, userProfile]
  );

  const changeCustomerDisplayName = useCallback(
    async (newDisplayName: string) => {
      if (!firebaseUser || !userProfile) {
        setAuthModalOpen(true);
        throw new Error('Please sign in to update your display name.');
      }
      const token = await firebaseUser.getIdToken();
      const res = await apiFetch(resolveApiUrl('/api/profile/display-name'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ displayName: newDisplayName }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        displayName?: string;
        updatedAt?: string;
        sheetsSync?: {
          status: 'synced' | 'pending' | 'skipped';
          displayName: string;
          eventId?: string;
          updatedAt: string;
          message?: string;
          lastError?: string;
        };
      };
      if (!res.ok || !data.ok || !data.displayName) {
        throw new Error(data.error || 'Unable to update your display name.');
      }

      const savedName = data.displayName;
      // Keep Firebase Auth profile and ID token claims synchronized without losing the Firestore save.
      await updateProfile(firebaseUser, { displayName: savedName }).catch((err) => {
        console.warn('[profile] Firebase Auth displayName refresh failed (non-fatal)', {
          code: getAuthErrorCode(err) || 'unknown',
        });
      });
      await firebaseUser.getIdToken(true).catch(() => null);

      setUserProfile((prev) =>
        prev
          ? {
              ...prev,
              displayName: savedName,
            }
          : prev
      );

      return {
        displayName: savedName,
        updatedAt: data.updatedAt || new Date().toISOString(),
        sheetsSync: data.sheetsSync || {
          status: 'synced' as const,
          displayName: savedName,
          updatedAt: new Date().toISOString(),
        },
      };
    },
    [firebaseUser, userProfile]
  );

  const retryCustomerNameSheetsSync = useCallback(async () => {
    if (!firebaseUser) {
      setAuthModalOpen(true);
      throw new Error('Please sign in to retry spreadsheet sync.');
    }
    const token = await firebaseUser.getIdToken();
    const res = await apiFetch(resolveApiUrl('/api/profile/display-name/retry-sync'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({}),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      error?: string;
      displayName?: string;
      sheetsSync?: {
        status: 'synced' | 'pending' | 'skipped';
        displayName: string;
        eventId?: string;
        updatedAt: string;
        message?: string;
        lastError?: string;
      };
    };
    if (!res.ok || !data.ok) {
      throw new Error(data.error || 'Unable to retry spreadsheet sync.');
    }
    return {
      displayName: data.displayName || userProfile?.displayName || '',
      sheetsSync: data.sheetsSync || {
        status: 'pending' as const,
        displayName: data.displayName || userProfile?.displayName || '',
        updatedAt: new Date().toISOString(),
      },
    };
  }, [firebaseUser, userProfile?.displayName]);

  const getCustomerNameSyncStatus = useCallback(async () => {
    if (!firebaseUser) return null;
    try {
      const token = await firebaseUser.getIdToken();
      const res = await apiFetch(resolveApiUrl('/api/profile/display-name/sync-status'), {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
        },
      });
      if (!res.ok) return null;
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        sheetsSync?: {
          status: 'synced' | 'pending' | 'skipped';
          displayName: string;
          eventId?: string;
          updatedAt: string;
          message?: string;
          lastError?: string;
        } | null;
      };
      return data.sheetsSync ?? null;
    } catch {
      return null;
    }
  }, [firebaseUser]);

  const toggleBookmarkLesson = useCallback(
    async (lesson: {
      id: string;
      module: SkillModule;
      title: string;
      levelName: string;
      summary: string;
    }): Promise<boolean> => {
      if (!firebaseUser) {
        setAuthModalOpen(true);
        return false;
      }
      const uid = firebaseUser.uid;
      const existing = savedMaterials.find(
        (m) => m.category === 'lesson' && m.lessonId === lesson.id
      );
      if (existing) {
        try {
          await deleteDoc(doc(db, 'savedMaterials', existing.id));
          setSavedMaterials((prev) => prev.filter((m) => m.id !== existing.id));
          return false;
        } catch (error) {
          handleFirestoreError(error, OperationType.DELETE, `savedMaterials/${existing.id}`);
          return true;
        }
      }

      const id = sanitizeId(`bm_${uid.slice(0, 12)}_${lesson.id}`).slice(0, 190);
      const record: SavedMaterial = {
        id,
        userId: uid,
        category: 'lesson',
        lessonId: sanitizeId(lesson.id),
        module: lesson.module,
        title: lesson.title.slice(0, 200),
        subtitle: lesson.levelName.slice(0, 160),
        content: lesson.summary.slice(0, 4000),
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      try {
        await setDoc(
          doc(db, 'savedMaterials', id),
          stripUndefined({
            id: record.id,
            userId: uid,
            category: 'lesson',
            lessonId: record.lessonId,
            module: record.module,
            title: record.title,
            subtitle: record.subtitle,
            content: record.content,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          })
        );
        setSavedMaterials((prev) => [record, ...prev.filter((m) => m.id !== id)]);
        return true;
      } catch (error) {
        handleFirestoreError(error, OperationType.CREATE, `savedMaterials/${id}`);
        return false;
      }
    },
    [firebaseUser, savedMaterials]
  );

  const saveMaterialItem = useCallback(
    async (item: {
      id?: string;
      category: SavedMaterialCategory;
      lessonId?: string;
      module?: SkillModule;
      title: string;
      subtitle?: string;
      content: string;
    }): Promise<SavedMaterial | null> => {
      if (!firebaseUser) {
        setAuthModalOpen(true);
        return null;
      }
      const uid = firebaseUser.uid;
      const slug = sanitizeId(item.title.toLowerCase()).slice(0, 48);
      const id = sanitizeId(
        item.id || `${item.category}_${uid.slice(0, 10)}_${slug}_${Date.now()}`
      ).slice(0, 190);
      const ref = doc(db, 'savedMaterials', id);
      try {
        const existingSnap = await getDoc(ref).catch(() => null);
        const nowIso = new Date().toISOString();
        await setDoc(
          ref,
          stripUndefined({
            id,
            userId: uid,
            category: item.category,
            lessonId: item.lessonId ? sanitizeId(item.lessonId) : undefined,
            module: item.module,
            title: item.title.trim().slice(0, 200),
            subtitle: item.subtitle ? item.subtitle.trim().slice(0, 160) : undefined,
            content: item.content.trim().slice(0, 4000),
            createdAt:
              existingSnap && existingSnap.exists()
                ? existingSnap.data().createdAt
                : serverTimestamp(),
            updatedAt: serverTimestamp(),
          })
        );
        const saved: SavedMaterial = {
          id,
          userId: uid,
          category: item.category,
          lessonId: item.lessonId ? sanitizeId(item.lessonId) : undefined,
          module: item.module,
          title: item.title.trim().slice(0, 200),
          subtitle: item.subtitle ? item.subtitle.trim().slice(0, 160) : undefined,
          content: item.content.trim().slice(0, 4000),
          createdAt: nowIso,
          updatedAt: nowIso,
        };
        setSavedMaterials((prev) => [saved, ...prev.filter((m) => m.id !== id)]);
        return saved;
      } catch (error) {
        handleFirestoreError(error, OperationType.WRITE, `savedMaterials/${id}`);
        return null;
      }
    },
    [firebaseUser]
  );

  const deleteSavedMaterial = useCallback(
    async (savedId: string) => {
      if (!firebaseUser) return;
      const id = sanitizeId(savedId);
      try {
        await deleteDoc(doc(db, 'savedMaterials', id));
        setSavedMaterials((prev) => prev.filter((m) => m.id !== id));
      } catch (error) {
        handleFirestoreError(error, OperationType.DELETE, `savedMaterials/${id}`);
      }
    },
    [firebaseUser]
  );

  const markNotificationRead = useCallback(
    async (notificationId: string, isRead: boolean) => {
      if (!firebaseUser) return;
      const uid = firebaseUser.uid;
      const cleanNotifId = sanitizeId(notificationId);
      const readId = sanitizeId(`${uid.slice(0, 14)}_${cleanNotifId}`).slice(0, 190);
      const readAt = isRead ? new Date().toISOString() : '';
      try {
        await setDoc(doc(db, 'notificationReads', readId), {
          id: readId,
          userId: uid,
          notificationId: cleanNotifId,
          isRead: Boolean(isRead),
          readAt,
          updatedAt: serverTimestamp(),
        });
        const nextState: NotificationReadState = {
          id: readId,
          userId: uid,
          notificationId: cleanNotifId,
          isRead: Boolean(isRead),
          readAt,
          updatedAt: new Date().toISOString(),
        };
        setNotificationReads((prev) => [
          nextState,
          ...prev.filter((r) => r.notificationId !== cleanNotifId),
        ]);
      } catch (error) {
        handleFirestoreError(error, OperationType.WRITE, `notificationReads/${readId}`);
      }
    },
    [firebaseUser]
  );

  const markAllNotificationsRead = useCallback(async () => {
    if (!firebaseUser || notifications.length === 0) return;
    const uid = firebaseUser.uid;
    const readMap = new Map(notificationReads.map((r) => [r.notificationId, r.isRead]));
    const unread = notifications.filter((n) => readMap.get(n.id) !== true);
    if (unread.length === 0) return;

    const nowIso = new Date().toISOString();
    try {
      const batch = writeBatch(db);
      const newStates: NotificationReadState[] = [];
      for (const n of unread.slice(0, 200)) {
        const readId = sanitizeId(`${uid.slice(0, 14)}_${n.id}`).slice(0, 190);
        batch.set(doc(db, 'notificationReads', readId), {
          id: readId,
          userId: uid,
          notificationId: n.id,
          isRead: true,
          readAt: nowIso,
          updatedAt: serverTimestamp(),
        });
        newStates.push({
          id: readId,
          userId: uid,
          notificationId: n.id,
          isRead: true,
          readAt: nowIso,
          updatedAt: nowIso,
        });
      }
      await batch.commit();
      setNotificationReads((prev) => {
        const map = new Map(prev.map((r) => [r.notificationId, r]));
        for (const s of newStates) map.set(s.notificationId, s);
        return Array.from(map.values());
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, 'notificationReads/batch');
    }
  }, [firebaseUser, notificationReads, notifications]);

  const sendAnnouncement = useCallback(
    async (payload: {
      type: NotificationType;
      title: string;
      message: string;
      targetMode: 'all' | 'selected';
      targetUserIds?: string[];
      actionRoute?: string;
    }): Promise<number> => {
      if (!isAdmin || !firebaseUser) return 0;
      const title = payload.title.trim().slice(0, 160);
      const message = payload.message.trim().slice(0, 2000);
      const actionRoute = (payload.actionRoute || '').trim().slice(0, 160);
      if (!title || !message) {
        throw new Error('Notification title and message are required.');
      }

      const now = Date.now();
      const createdList: AppNotification[] = [];
      try {
        const batch = writeBatch(db);
        if (payload.targetMode === 'all') {
          const id = sanitizeId(`notif_all_${now}`).slice(0, 190);
          batch.set(
            doc(db, 'notifications', id),
            stripUndefined({
              id,
              type: payload.type,
              title,
              message,
              targetType: 'all',
              actionRoute: actionRoute || undefined,
              createdBy: firebaseUser.uid,
              createdAt: serverTimestamp(),
            })
          );
          createdList.push({
            id,
            type: payload.type,
            title,
            message,
            targetType: 'all',
            actionRoute: actionRoute || undefined,
            createdBy: firebaseUser.uid,
            createdAt: new Date(now).toISOString(),
          });
        } else {
          const targets = Array.from(new Set((payload.targetUserIds || []).filter(Boolean))).slice(
            0,
            100
          );
          if (targets.length === 0) {
            throw new Error('Select at least one student to send a targeted announcement.');
          }
          targets.forEach((targetUid, idx) => {
            const cleanTarget = sanitizeId(targetUid);
            const id = sanitizeId(`notif_${cleanTarget.slice(0, 12)}_${now}_${idx}`).slice(0, 190);
            batch.set(
              doc(db, 'notifications', id),
              stripUndefined({
                id,
                type: payload.type,
                title,
                message,
                targetType: 'user',
                targetUserId: cleanTarget,
                actionRoute: actionRoute || undefined,
                createdBy: firebaseUser.uid,
                createdAt: serverTimestamp(),
              })
            );
            createdList.push({
              id,
              type: payload.type,
              title,
              message,
              targetType: 'user',
              targetUserId: cleanTarget,
              actionRoute: actionRoute || undefined,
              createdBy: firebaseUser.uid,
              createdAt: new Date(now).toISOString(),
            });
          });
        }
        await batch.commit();
        setAllNotifications((prev) => [...createdList, ...prev]);
        setNotifications((prev) => [
          ...createdList.filter(
            (n) => n.targetType === 'all' || n.targetUserId === firebaseUser.uid
          ),
          ...prev,
        ]);
        return createdList.length;
      } catch (error) {
        handleFirestoreError(error, OperationType.WRITE, 'notifications/send');
        return 0;
      }
    },
    [firebaseUser, isAdmin]
  );

  const enrollInCourse = useCallback(
    async (courseId: string) => {
      if (!firebaseUser || !userProfile) {
        setAuthModalOpen(true);
        return;
      }
      const existing = userProfile.enrolledCourseIds || [];
      if (existing.includes(courseId)) return;
      const updated = [...existing, courseId].slice(0, 50);
      try {
        await updateDoc(doc(db, 'users', firebaseUser.uid), {
          enrolledCourseIds: updated,
          updatedAt: serverTimestamp(),
        });
        setUserProfile({ ...userProfile, enrolledCourseIds: updated });
      } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, `users/${firebaseUser.uid}`);
      }
    },
    [firebaseUser, userProfile]
  );

  const saveLevelTestResult = useCallback(
    async (levelName: string, scorePct: number) => {
      if (!firebaseUser || !userProfile) return;
      try {
        await updateDoc(doc(db, 'users', firebaseUser.uid), {
          currentLevel: levelName.slice(0, 80),
          levelTestScore: Math.max(0, Math.min(100, Math.round(scorePct))),
          updatedAt: serverTimestamp(),
        });
        setUserProfile({
          ...userProfile,
          currentLevel: levelName,
          levelTestScore: Math.round(scorePct),
        });
        await recordProgress({
          lessonId: 'cefr_placement_test',
          module: 'level_test',
          completed: true,
          score: Math.round(scorePct),
          totalQuestions: 100,
        });
      } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, `users/${firebaseUser.uid}`);
      }
    },
    [firebaseUser, recordProgress, userProfile]
  );

  const submitWritingAssignment = useCallback(
    async (payload: {
      id?: string;
      lessonId: string;
      lessonTitle: string;
      writingType: string;
      promptTitle: string;
      content: string;
      attachmentUrl?: string;
      attachmentFilename?: string;
      attachmentMimeType?: string;
      attachmentSizeBytes?: number;
      attachmentStorageProvider?: 'imagekit' | 'cloudflare-r2' | 'server-private';
      status: 'draft' | 'submitted';
      idempotencyKey?: string;
    }) => {
      if (!firebaseUser) {
        setAuthModalOpen(true);
        return;
      }

      // Require a verified device-bound session from syncAuthUserSession() and confirm
      // the live Firebase ID token carries a valid `deviceSessionId` claim before writing.
      const activeUser: User = auth.currentUser || firebaseUser;
      const tokenResult = await activeUser.getIdTokenResult().catch(() => null);
      const claimSessionId = isValidDeviceSessionClaim(tokenResult?.claims?.deviceSessionId)
        ? tokenResult.claims.deviceSessionId.trim()
        : '';

      if (!deviceSessionVerified || !claimSessionId) {
        throw new Error(
          'Your device session has not finished verifying yet. Please click Retry at the top of the page or sign out and sign in again.'
        );
      }

      const isExistingDraft = Boolean(payload.id && payload.id.trim());
      const id = sanitizeId(
        isExistingDraft
          ? payload.id!.trim()
          : `ws_${activeUser.uid.slice(0, 8)}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
      );
      const safeContent = payload.content.trim().slice(0, 20000);
      if (!safeContent) {
        throw new Error('Please write your response before saving or submitting.');
      }
      if (payload.status === 'submitted' && safeContent.length > 12000) {
        throw new Error(
          'Your writing exceeds the 12,000-character limit for AI feedback. Please shorten it and try again.'
        );
      }
      const wordCount = safeContent.split(/\s+/).length;
      const safeName = (
        userProfile?.displayName ||
        activeUser.displayName ||
        activeUser.email?.split('@')[0] ||
        'Student'
      )
        .trim()
        .slice(0, 120) || 'Student';
      const safeEmail = (userProfile?.email || activeUser.email || '').trim().slice(0, 200);
      if (safeEmail.length < 3) {
        throw new Error('Your account is missing a valid email address. Please sign in again.');
      }

      const safeAttachmentUrl = (payload.attachmentUrl || '').trim().slice(0, 1000);
      const attachmentFields: Record<string, string | number> = {};
      if (safeAttachmentUrl) {
        attachmentFields.attachmentUrl = safeAttachmentUrl;
        if (payload.attachmentFilename) {
          attachmentFields.attachmentFilename = payload.attachmentFilename.trim().slice(0, 255);
        }
        if (payload.attachmentMimeType) {
          attachmentFields.attachmentMimeType = payload.attachmentMimeType.trim().slice(0, 120);
        }
        if (
          typeof payload.attachmentSizeBytes === 'number' &&
          Number.isFinite(payload.attachmentSizeBytes) &&
          payload.attachmentSizeBytes >= 0
        ) {
          attachmentFields.attachmentSizeBytes = Math.round(payload.attachmentSizeBytes);
        }
        if (payload.attachmentStorageProvider) {
          attachmentFields.attachmentStorageProvider = payload.attachmentStorageProvider;
        }
      }

      if (payload.status === 'submitted') {
        const idempotencyKey = (
          payload.idempotencyKey || `web_${id}_${safeContent.length}`
        )
          .trim()
          .slice(0, 120);
        const token = await activeUser.getIdToken();
        const res = await apiFetch(resolveApiUrl('/api/writing/submissions'), {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
            'X-Idempotency-Key': idempotencyKey,
            ...getDeviceSessionHeaders(activeUser.uid),
          },
          body: JSON.stringify({
            submissionId: id,
            idempotencyKey,
            lessonId: sanitizeId(payload.lessonId),
            lessonTitle: payload.lessonTitle.trim().slice(0, 200) || 'Writing Lesson',
            writingType: payload.writingType.trim().slice(0, 80) || 'essay',
            promptTitle: payload.promptTitle.trim().slice(0, 240) || 'Writing Assignment',
            content: safeContent,
            ...attachmentFields,
          }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          error?: string;
          submissionId?: string;
          aiStatus?: string;
          deduplicated?: boolean;
          quota?: WritingDailyQuota;
        };
        if (!res.ok) {
          if (data?.quota) setWritingQuota(data.quota);
          throw new Error(
            data?.error || 'Unable to submit your writing assignment right now. Please try again.'
          );
        }
        if (data?.quota) {
          setWritingQuota(data.quota);
        }
        await refreshUserAndAdminData();
        return {
          submissionId: data?.submissionId || id,
          aiStatus: data?.aiStatus || 'pending',
          deduplicated: Boolean(data?.deduplicated),
          quota: data?.quota,
        };
      }

      const ref = doc(db, 'writingSubmissions', id);
      try {
        if (isExistingDraft) {
          const existingSnap = await getDoc(ref);
          if (existingSnap.exists()) {
            const existingStatus = String(existingSnap.data()?.status || '');
            if (existingStatus !== 'draft' && existingStatus !== 'needs_revision') {
              throw new Error(
                'This writing assignment has already been submitted or reviewed and cannot be overwritten.'
              );
            }
            await updateDoc(ref, {
              content: safeContent,
              wordCount,
              attachmentUrl: safeAttachmentUrl,
              ...(safeAttachmentUrl
                ? {
                    ...(attachmentFields.attachmentFilename
                      ? { attachmentFilename: attachmentFields.attachmentFilename }
                      : {}),
                    ...(attachmentFields.attachmentMimeType
                      ? { attachmentMimeType: attachmentFields.attachmentMimeType }
                      : {}),
                    ...(attachmentFields.attachmentSizeBytes !== undefined
                      ? { attachmentSizeBytes: attachmentFields.attachmentSizeBytes }
                      : {}),
                    ...(attachmentFields.attachmentStorageProvider
                      ? { attachmentStorageProvider: attachmentFields.attachmentStorageProvider }
                      : {}),
                  }
                : {
                    attachmentFilename: '',
                    attachmentMimeType: '',
                    attachmentSizeBytes: 0,
                  }),
              status: payload.status,
              updatedAt: serverTimestamp(),
            });
            await refreshUserAndAdminData();
            return;
          }
        }

        await setDoc(ref, {
          id,
          lessonId: sanitizeId(payload.lessonId),
          lessonTitle: payload.lessonTitle.trim().slice(0, 200) || 'Writing Lesson',
          studentId: activeUser.uid,
          userId: activeUser.uid,
          studentName: safeName,
          studentEmail: safeEmail,
          writingType: payload.writingType.trim().slice(0, 80) || 'essay',
          promptTitle: payload.promptTitle.trim().slice(0, 240) || 'Writing Assignment',
          content: safeContent,
          wordCount,
          ...attachmentFields,
          status: payload.status,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        await refreshUserAndAdminData();
      } catch (error) {
        if (
          error instanceof Error &&
          error.message.includes('already been submitted or reviewed')
        ) {
          throw error;
        }
        console.warn('[writing] submission firestore write failed', {
          code: getAuthErrorCode(error) || 'unknown',
          operation: isExistingDraft ? 'update' : 'create',
          hasDeviceSessionClaim: Boolean(claimSessionId),
          signInProvider: tokenResult?.signInProvider || 'unknown',
        });
        handleFirestoreError(
          error,
          isExistingDraft ? OperationType.UPDATE : OperationType.CREATE,
          `writingSubmissions/${id}`
        );
      }
    },
    [deviceSessionVerified, firebaseUser, refreshUserAndAdminData, userProfile]
  );

  const refreshWritingQuota = useCallback(async (): Promise<WritingDailyQuota | null> => {
    const activeUser = auth.currentUser || firebaseUser;
    if (!activeUser || !deviceSessionVerified) {
      setWritingQuota(null);
      return null;
    }
    try {
      const token = await activeUser.getIdToken();
      const res = await apiFetch(resolveApiUrl('/api/writing/quota'), {
        headers: {
          Authorization: `Bearer ${token}`,
          ...getDeviceSessionHeaders(activeUser.uid),
        },
      });
      if (!res.ok) return null;
      const data = (await res.json().catch(() => ({}))) as {
        quota?: WritingDailyQuota;
      };
      if (data?.quota) {
        setWritingQuota(data.quota);
        return data.quota;
      }
      return null;
    } catch {
      return null;
    }
  }, [deviceSessionVerified, firebaseUser]);

  const refreshWritingSubmissions = useCallback(async (): Promise<void> => {
    const activeUser = auth.currentUser || firebaseUser;
    if (!activeUser || !deviceSessionVerified) return;
    try {
      const token = await activeUser.getIdToken();
      const res = await apiFetch(resolveApiUrl('/api/writing/submissions'), {
        headers: {
          Authorization: `Bearer ${token}`,
          ...getDeviceSessionHeaders(activeUser.uid),
        },
      });
      if (!res.ok) return;
      const data = (await res.json().catch(() => ({}))) as {
        submissions?: WritingSubmission[];
        quota?: WritingDailyQuota;
      };
      if (Array.isArray(data?.submissions)) {
        setMySubmissions(data.submissions);
      }
      if (data?.quota) {
        setWritingQuota(data.quota);
      }
    } catch {
      // Keep current submission list on transient refresh failure.
    }
  }, [deviceSessionVerified, firebaseUser]);

  const reviewWritingSubmission = useCallback(
    async (
      submissionId: string,
      review: {
        teacherFeedback: string;
        overallScore: number;
        rubricScores: WritingRubricScores;
        status: 'reviewed' | 'needs_revision';
      }
    ) => {
      if (!firebaseUser || !userProfile) return;
      const id = sanitizeId(submissionId);
      try {
        await updateDoc(doc(db, 'writingSubmissions', id), {
          teacherFeedback: review.teacherFeedback.slice(0, 5000),
          overallScore: Math.max(0, Math.min(100, Number(review.overallScore))),
          rubricScores: review.rubricScores,
          status: review.status,
          reviewedBy: userProfile.displayName.slice(0, 120),
          updatedAt: serverTimestamp(),
        });
      } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, `writingSubmissions/${id}`);
      }

      // Only trigger student notification AFTER feedback save succeeds in Firestore.
      let notification:
        | {
            ok?: boolean;
            alreadySent?: boolean;
            inAppCreated?: boolean;
            pushSentCount?: number;
            pushFailedCount?: number;
            pushSkippedReason?: string;
          }
        | undefined;
      try {
        const token = await firebaseUser.getIdToken();
        const res = await apiFetch(resolveApiUrl('/api/writing/notify-feedback'), {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ submissionId: id }),
        });
        if (res.ok) {
          notification = await res.json().catch(() => undefined);
        }
      } catch {
        // Non-fatal: feedback is already persisted in Firestore.
      }

      await refreshUserAndAdminData();
      return { notification };
    },
    [firebaseUser, refreshUserAndAdminData, userProfile]
  );

  const submitLifetimePayment = useCallback(
    async (payload: {
      plan: MembershipPlan;
      fullName?: string;
      email?: string;
      transactionId?: string;
      paymentDate?: string;
      screenshotFile?: File;
      screenshotUrl?: string;
      paymentMethod?: string;
      preferredLanguage?: 'en' | 'my';
      idempotencyKey?: string;
      onProgress?: (stage: 'uploading' | 'submitting' | 'confirming') => void;
    }): Promise<PaymentSubmissionResult> => {
      if (!firebaseUser) {
        setAuthModalOpen(true);
        throw new Error('Please log in or register before submitting payment verification.');
      }

      const token = await firebaseUser.getIdToken();
      const planId = sanitizeId(payload.plan.id || 'plan_lifetime');
      const planName = (payload.plan.name || 'Lifetime Membership').slice(0, 100);
      const amount = Math.max(0, Number(payload.plan.priceAmount ?? 10000));
      const currency = (payload.plan.currency || 'MMK').slice(0, 16);
      const cleanTx = (payload.transactionId || '').trim().slice(0, 200);
      const cleanPaymentDate = (payload.paymentDate || '').trim().slice(0, 40);
      const cleanIdempotencyKey = (payload.idempotencyKey || '').trim().slice(0, 80);
      const authenticatedFullName = (
        userProfile?.displayName ||
        firebaseUser.displayName ||
        payload.fullName ||
        ''
      )
        .trim()
        .slice(0, 120);
      const authenticatedEmail = (
        firebaseUser.email ||
        userProfile?.email ||
        payload.email ||
        ''
      )
        .trim()
        .slice(0, 200);

      const controller = new AbortController();
      const timeoutId = window.setTimeout(() => controller.abort(), 65_000);
      let res: Response;
      try {
        payload.onProgress?.(payload.screenshotFile ? 'uploading' : 'submitting');
        if (payload.screenshotFile) {
          const fd = new FormData();
          if (authenticatedFullName) {
            fd.append('fullName', authenticatedFullName);
          }
          if (authenticatedEmail) {
            fd.append('email', authenticatedEmail);
          }
          if (cleanTx) {
            fd.append('transactionId', cleanTx);
          }
          if (cleanPaymentDate) {
            fd.append('paymentDate', cleanPaymentDate);
          }
          if (payload.paymentMethod) {
            fd.append('paymentMethod', payload.paymentMethod.trim().slice(0, 120));
          }
          if (cleanIdempotencyKey) {
            fd.append('idempotencyKey', cleanIdempotencyKey);
          }
          fd.append('planId', planId);
          if (payload.preferredLanguage === 'en' || payload.preferredLanguage === 'my') {
            fd.append('preferredLanguage', payload.preferredLanguage);
          }
          fd.append('screenshot', payload.screenshotFile);
          payload.onProgress?.('submitting');
          res = await apiFetch(resolveApiUrl('/api/payments/submit'), {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${token}`,
            },
            body: fd,
            signal: controller.signal,
          });
        } else {
          payload.onProgress?.('submitting');
          res = await apiFetch(resolveApiUrl('/api/payments/submit'), {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({
              ...(authenticatedFullName ? { fullName: authenticatedFullName } : {}),
              ...(authenticatedEmail ? { email: authenticatedEmail } : {}),
              ...(cleanTx ? { transactionId: cleanTx } : {}),
              ...(cleanPaymentDate ? { paymentDate: cleanPaymentDate } : {}),
              screenshotUrl: (payload.screenshotUrl || '').trim().slice(0, 500),
              paymentMethod: (payload.paymentMethod || '').trim().slice(0, 120),
              ...(cleanIdempotencyKey ? { idempotencyKey: cleanIdempotencyKey } : {}),
              ...(payload.preferredLanguage === 'en' || payload.preferredLanguage === 'my'
                ? { preferredLanguage: payload.preferredLanguage }
                : {}),
              planId,
            }),
            signal: controller.signal,
          });
        }
      } catch (fetchErr) {
        if (fetchErr instanceof DOMException && fetchErr.name === 'AbortError') {
          payload.onProgress?.('confirming');
          const statusController = new AbortController();
          const statusTimeout = window.setTimeout(() => statusController.abort(), 8_000);
          try {
            const statusRes = await apiFetch(resolveApiUrl('/api/membership/status'), {
              method: 'GET',
              headers: {
                Authorization: `Bearer ${token}`,
              },
              signal: statusController.signal,
            });
            if (statusRes.ok) {
              const statusData = await statusRes.json().catch(() => ({}));
              const recoveredSubId =
                typeof statusData?.pendingSubscriptionId === 'string'
                  ? statusData.pendingSubscriptionId.trim()
                  : '';
              if (recoveredSubId) {
                setUserProfile((prev) =>
                  prev
                    ? {
                        ...prev,
                        membershipStatus:
                          (statusData.membershipStatus as MembershipStatus) || 'pending',
                        pendingSubscriptionId: recoveredSubId,
                      }
                    : prev
                );
                void refreshUserAndAdminData().catch(() => {});
                return {
                  subscriptionId: recoveredSubId,
                  membershipStatus:
                    (statusData.membershipStatus as MembershipStatus) || 'pending',
                  planId,
                  planName,
                  paymentOcrStatus: 'processing',
                  paymentOcrApproved: false,
                  idempotentReplay: true,
                  telegramNotificationStatus: 'pending',
                  telegramNotificationSent: false,
                  emailNotificationStatus: 'pending',
                  emailNotificationSent: false,
                };
              }
            }
          } catch {
            // Fall through to safe timeout error without claiming failure or success
          } finally {
            window.clearTimeout(statusTimeout);
          }

          throw new Error(
            payload.preferredLanguage === 'my'
              ? 'ဆာဗာမှ ပြန်ကြားချက် ရယူရန် မျှော်မှန်းထားသည်ထက် ကြာမြင့်နေပါသည်။ တောင်းဆိုချက် ထပ်မံမပို့မီ သင်၏ ငွေပေးချေမှု အခြေအနေကို အရင်စစ်ဆေးပေးပါ။'
              : 'The request took longer than expected to respond. Please check your pending payment status before retrying so you do not submit a duplicate request.'
          );
        }
        throw new Error(
          fetchErr instanceof Error
            ? `Network error while submitting payment: ${fetchErr.message}`
            : 'Network error while submitting payment. Please try again.'
        );
      } finally {
        window.clearTimeout(timeoutId);
      }

      payload.onProgress?.('confirming');
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.subscriptionId) {
        throw new Error(
          data?.error || `Unable to submit payment verification (HTTP ${res.status}).`
        );
      }

      const newSubId = String(data.subscriptionId);
      const ocrApproved = Boolean(data.paymentOcrApproved);
      const nextStatus: MembershipStatus =
        (data.membershipStatus as MembershipStatus) || (ocrApproved ? 'approved' : 'pending');
      const resolvedStorageMode =
        data.screenshotStorageMode === 'imagekit' ? 'imagekit' : 'telegram-group';
      const resolvedTgStatus: 'pending' | 'sent' | 'failed' =
        data.telegramNotificationStatus === 'sent'
          ? 'sent'
          : data.telegramNotificationStatus === 'failed'
            ? 'failed'
            : 'pending';
      const tgSent = resolvedTgStatus === 'sent' || Boolean(data.telegramNotificationSent);
      const finalName =
        typeof data.customerName === 'string' && data.customerName.trim()
          ? data.customerName.trim()
          : authenticatedFullName;
      const finalEmail =
        typeof data.customerEmail === 'string' && data.customerEmail.trim()
          ? data.customerEmail.trim()
          : authenticatedEmail;

      setUserProfile((prev) =>
        prev
          ? {
              ...prev,
              membershipStatus: nextStatus || prev.membershipStatus || 'pending',
              pendingSubscriptionId: ocrApproved ? undefined : newSubId,
            }
          : prev
      );
      setMyPurchaseRequests((prev) => {
        if (prev.some((r) => r.id === newSubId)) return prev;
        const resolvedPaymentDate =
          typeof data.paymentDate === 'string' && data.paymentDate.trim()
            ? data.paymentDate.trim()
            : cleanPaymentDate || new Date().toISOString().slice(0, 10);
        const optimistic: MembershipSubscription = {
          id: newSubId,
          userId: firebaseUser.uid,
          userEmail: finalEmail,
          userName: finalName,
          fullName: finalName,
          planId: String(data.planId || planId),
          planName: String(data.planName || planName),
          billingType: 'one_time',
          billingCycle: 'one_time',
          durationDays: Number(payload.plan.durationDays ?? 0),
          durationLabel: (payload.plan.durationLabel || '').trim(),
          allowedModules: payload.plan.allowedModules,
          amount,
          currency,
          paymentVerified: ocrApproved,
          ...(cleanTx ? { paymentReference: cleanTx, transactionId: cleanTx } : {}),
          paymentDate: resolvedPaymentDate,
          paymentMethod: payload.paymentMethod?.trim().slice(0, 120),
          screenshotStorageMode: resolvedStorageMode,
          ...(resolvedStorageMode === 'imagekit'
            ? { screenshotUrl: `/api/private/payment-proofs/ik-${encodeURIComponent(newSubId)}` }
            : {}),
          screenshotFilename: payload.screenshotFile?.name,
          screenshotAttached:
            resolvedStorageMode === 'imagekit' || tgSent,
          telegramNotificationStatus: resolvedTgStatus,
          telegramMessageId: typeof data.telegramMessageId === 'string' ? data.telegramMessageId : undefined,
          telegramNotificationError: typeof data.telegramError === 'string' ? data.telegramError : undefined,
          ...(typeof data.paymentOcrStatus === 'string' && data.paymentOcrStatus !== 'disabled'
            ? {
                paymentOcrStatus: data.paymentOcrStatus as MembershipSubscription['paymentOcrStatus'],
                paymentOcrProvider: 'gemini' as const,
              }
            : {}),
          status: ocrApproved ? 'verified' : 'pending_verification',
          createdAt: new Date().toISOString(),
        };
        return [optimistic, ...prev];
      });

      // Refresh user/admin collections non-blocking so confirmation renders immediately
      void refreshUserAndAdminData().catch(() => {});

      return {
        subscriptionId: newSubId,
        membershipStatus: nextStatus,
        planId: String(data.planId || planId),
        planName: String(data.planName || planName),
        paymentOcrStatus:
          typeof data.paymentOcrStatus === 'string'
            ? (data.paymentOcrStatus as PaymentSubmissionResult['paymentOcrStatus'])
            : undefined,
        paymentOcrApproved: ocrApproved,
        idempotentReplay: Boolean(data.idempotentReplay),
        telegramNotificationStatus: resolvedTgStatus,
        telegramNotificationSent: tgSent,
        telegramMessageId: typeof data.telegramMessageId === 'string' ? data.telegramMessageId : undefined,
        telegramError: typeof data.telegramError === 'string' ? data.telegramError : undefined,
        emailNotificationStatus: resolvedTgStatus,
        emailNotificationSent: tgSent,
        emailError: typeof data.telegramError === 'string' ? data.telegramError : undefined,
        missingEnvVars: Array.isArray(data.missingEnvVars) ? data.missingEnvVars : undefined,
        setupSteps: Array.isArray(data.setupSteps) ? data.setupSteps : undefined,
      };
    },
    [firebaseUser, refreshUserAndAdminData, userProfile?.displayName, userProfile?.email]
  );

  const retryPaymentNotificationEmail = useCallback(
    async (subscriptionId: string, screenshotFile: File): Promise<PaymentEmailRetryResult> => {
      if (!firebaseUser) {
        setAuthModalOpen(true);
        throw new Error('Please sign in to retry screenshot delivery.');
      }
      const token = await firebaseUser.getIdToken();
      const fd = new FormData();
      fd.append('screenshot', screenshotFile);
      const controller = new AbortController();
      const timeoutId = window.setTimeout(() => controller.abort(), 35_000);
      let res: Response;
      try {
        res = await apiFetch(
          resolveApiUrl(`/api/payments/${encodeURIComponent(sanitizeId(subscriptionId))}/retry-telegram`),
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${token}`,
            },
            body: fd,
            signal: controller.signal,
          }
        );
      } catch (fetchErr) {
        if (fetchErr instanceof DOMException && fetchErr.name === 'AbortError') {
          return {
            ok: false,
            telegramNotificationStatus: 'failed',
            telegramNotificationSent: false,
            emailNotificationStatus: 'failed',
            emailNotificationSent: false,
            error:
              'Screenshot delivery retry timed out waiting for the server. Your payment request remains saved as Pending Verification.',
          };
        }
        throw fetchErr;
      } finally {
        window.clearTimeout(timeoutId);
      }
      const data = await res.json().catch(() => ({}));
      await refreshUserAndAdminData().catch(() => {});
      if (!res.ok) {
        return {
          ok: false,
          telegramNotificationStatus: 'failed',
          telegramNotificationSent: false,
          emailNotificationStatus: 'failed',
          emailNotificationSent: false,
          error: data?.error || `Unable to deliver payment screenshot (HTTP ${res.status}).`,
          missingEnvVars: Array.isArray(data?.missingEnvVars) ? data.missingEnvVars : undefined,
          setupSteps: Array.isArray(data?.setupSteps) ? data.setupSteps : undefined,
        };
      }
      return {
        ok: true,
        telegramNotificationStatus: 'sent',
        telegramNotificationSent: true,
        telegramMessageId: typeof data?.telegramMessageId === 'string' ? data.telegramMessageId : undefined,
        emailNotificationStatus: 'sent',
        emailNotificationSent: true,
      };
    },
    [firebaseUser, refreshUserAndAdminData]
  );

  const uploadAdminPaymentScreenshot = useCallback(
    async (
      subscriptionId: string,
      screenshotFile: File
    ): Promise<AdminScreenshotUploadResult> => {
      if (!firebaseUser) {
        setAuthModalOpen(true);
        throw new Error('Please sign in as an administrator to upload a payment screenshot.');
      }
      const token = await firebaseUser.getIdToken();
      const fd = new FormData();
      fd.append('screenshot', screenshotFile);
      const controller = new AbortController();
      const timeoutId = window.setTimeout(() => controller.abort(), 35_000);
      let res: Response;
      try {
        res = await apiFetch(
          resolveApiUrl(
            `/api/admin/memberships/${encodeURIComponent(sanitizeId(subscriptionId))}/screenshot`
          ),
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${token}`,
            },
            body: fd,
            signal: controller.signal,
          }
        );
      } catch (fetchErr) {
        if (fetchErr instanceof DOMException && fetchErr.name === 'AbortError') {
          throw new Error(
            'Screenshot upload timed out waiting for the server. Please try again.'
          );
        }
        throw fetchErr;
      } finally {
        window.clearTimeout(timeoutId);
      }

      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok || !data?.screenshotUrl) {
        throw new Error(
          data?.error || `Unable to upload payment screenshot (HTTP ${res.status}).`
        );
      }

      await refreshUserAndAdminData().catch(() => {});

      return {
        ok: true,
        subscriptionId: String(data.subscriptionId || subscriptionId),
        storageProvider:
          data.storageProvider === 'cloudflare-r2' ? 'cloudflare-r2' : 'imagekit',
        screenshotUrl: String(data.screenshotUrl),
        screenshotFilename: String(data.screenshotFilename || screenshotFile.name),
        screenshotMimeType: String(data.screenshotMimeType || screenshotFile.type),
        screenshotSizeBytes: Number(data.screenshotSizeBytes || screenshotFile.size),
        screenshotSha256: String(data.screenshotSha256 || ''),
        screenshotStorageMode:
          data.screenshotStorageMode === 'cloudflare-r2' ? 'cloudflare-r2' : 'imagekit',
        ...(typeof data.screenshotStorageFileId === 'string' && data.screenshotStorageFileId
          ? { screenshotStorageFileId: data.screenshotStorageFileId }
          : {}),
        ...(typeof data.screenshotStorageFilePath === 'string' && data.screenshotStorageFilePath
          ? { screenshotStorageFilePath: data.screenshotStorageFilePath }
          : {}),
      };
    },
    [firebaseUser, refreshUserAndAdminData]
  );

  const requestLifetimeMembership = useCallback(
    async (plan: MembershipPlan, paymentReference?: string) => {
      if (!firebaseUser || !userProfile) {
        setAuthModalOpen(true);
        return;
      }
      await submitLifetimePayment({
        plan,
        fullName: userProfile.displayName || firebaseUser.displayName || '',
        email: firebaseUser.email || userProfile.email,
        transactionId: (paymentReference || '').trim() || undefined,
      });
    },
    [firebaseUser, submitLifetimePayment, userProfile]
  );

  const verifyLifetimePurchase = useCallback(
    async (
      purchaseId: string,
      _userId: string,
      approve: boolean,
      _userEmail?: string,
      rejectionReason?: string
    ): Promise<{ activatedAccount: boolean }> => {
      if (!isAdmin || !firebaseUser) return { activatedAccount: false };
      const token = await firebaseUser.getIdToken();
      const res = await apiFetch(
        resolveApiUrl(`/api/admin/memberships/${encodeURIComponent(sanitizeId(purchaseId))}/decision`),
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ approve, rejectionReason }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.error || 'Unable to save membership verification decision.');
      }
      await refreshUserAndAdminData();
      return { activatedAccount: approve && Boolean(data?.userId && data.userId !== 'guest') };
    },
    [firebaseUser, isAdmin, refreshUserAndAdminData]
  );

  const revokeMembership = useCallback(
    async (
      purchaseId: string,
      reason?: string,
      options?: { confirmReRevoke?: boolean }
    ): Promise<void> => {
      if (!isAdmin || !firebaseUser) return;
      const token = await firebaseUser.getIdToken();
      const res = await apiFetch(
        resolveApiUrl(`/api/admin/memberships/${encodeURIComponent(sanitizeId(purchaseId))}/revoke`),
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            confirmRevoke: true,
            reason: (reason || '').trim(),
            confirmReRevoke: options?.confirmReRevoke === true,
          }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.error || 'Unable to revoke membership.');
      }
      await refreshUserAndAdminData();
    },
    [firebaseUser, isAdmin, refreshUserAndAdminData]
  );

  const archiveMembershipRequest = useCallback(
    async (purchaseId: string): Promise<void> => {
      if (!isAdmin || !firebaseUser) return;
      const token = await firebaseUser.getIdToken();
      const res = await apiFetch(
        resolveApiUrl(`/api/admin/memberships/${encodeURIComponent(sanitizeId(purchaseId))}/archive`),
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ confirmArchive: true }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.error || 'Unable to archive membership request.');
      }
      await refreshUserAndAdminData();
    },
    [firebaseUser, isAdmin, refreshUserAndAdminData]
  );

  const restoreMembershipRequest = useCallback(
    async (purchaseId: string): Promise<void> => {
      if (!isAdmin || !firebaseUser) return;
      const token = await firebaseUser.getIdToken();
      const res = await apiFetch(
        resolveApiUrl(`/api/admin/memberships/${encodeURIComponent(sanitizeId(purchaseId))}/restore`),
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({}),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.error || 'Unable to restore membership request.');
      }
      await refreshUserAndAdminData();
    },
    [firebaseUser, isAdmin, refreshUserAndAdminData]
  );

  const updateUserRoleAndTier = useCallback(
    async (
      uid: string,
      role: UserRole,
      tier: MembershipTier,
      options?: {
        roleOnly?: boolean;
        planId?: string;
        planName?: string;
        durationDays?: number;
        allowedModules?: SkillModule[];
      }
    ) => {
      if (!isAdmin || !firebaseUser) return;
      const targetUser = allUsers.find((u) => u.uid === uid);
      // Single-admin enforcement: other accounts can only be student or teacher, never promoted to admin
      const effectiveRole: UserRole =
        uid === firebaseUser.uid ? 'admin' : role === 'teacher' ? 'teacher' : 'student';

      if (options?.roleOnly) {
        try {
          const batch = writeBatch(db);
          batch.update(doc(db, 'users', uid), {
            role: effectiveRole,
            approvedByAdminId: firebaseUser.uid,
            updatedAt: serverTimestamp(),
          });
          if (effectiveRole === 'teacher') {
            batch.set(doc(db, 'teachers', uid), {
              uid,
              email: targetUser?.email || '',
              displayName: targetUser?.displayName || '',
              grantedBy: firebaseUser.uid,
              createdAt: serverTimestamp(),
            });
          } else {
            batch.delete(doc(db, 'teachers', uid));
          }
          await batch.commit();
          setAllUsers((prev) =>
            prev.map((u) =>
              u.uid === uid
                ? {
                    ...u,
                    role: effectiveRole,
                    approvedByAdminId: firebaseUser.uid,
                  }
                : u
            )
          );
        } catch (error) {
          handleFirestoreError(error, OperationType.WRITE, `users/${uid}`);
        }
        return;
      }

      const isPaidTier = tier !== 'free';
      const isLifetime = tier === 'lifetime';
      const nextStatus: MembershipStatus = isPaidTier ? 'approved' : 'inactive';
      const nowIso = new Date().toISOString();
      const activatedAt = isPaidTier ? targetUser?.lifetimeActivatedAt || nowIso : '';

      const matchedPlan =
        (options?.planId && membershipPlans.find((p) => p.id === options.planId)) ||
        membershipPlans.find((p) => p.tierKey === tier) ||
        (tier === 'lifetime'
          ? membershipPlans.find((p) => p.id === 'plan_lifetime') || DEFAULT_LIFETIME_PLAN
          : tier === 'pro'
            ? membershipPlans.find((p) => p.id === 'plan_standard') || DEFAULT_STANDARD_PLAN
            : tier === 'plus'
              ? membershipPlans.find((p) => p.id === 'plan_starter') || DEFAULT_STARTER_PLAN
              : undefined);

      const durationDays =
        typeof options?.durationDays === 'number'
          ? options.durationDays
          : matchedPlan?.durationDays ?? (isLifetime ? 0 : tier === 'pro' ? 180 : tier === 'plus' ? 30 : 0);

      const expiresAtDate =
        isPaidTier && durationDays > 0
          ? new Date(Date.now() + durationDays * 86400000)
          : null;
      const expiresAt = expiresAtDate ? expiresAtDate.toISOString() : '';
      const expiresAtTs = expiresAtDate ? Timestamp.fromDate(expiresAtDate) : null;
      const activePlanId = isPaidTier ? options?.planId || matchedPlan?.id || '' : '';
      const activePlanName = isPaidTier ? options?.planName || matchedPlan?.name || '' : '';
      const nextAllowedModules = isPaidTier
        ? sanitizeAllowedModules(
            options?.allowedModules || matchedPlan?.allowedModules,
            ALL_SKILL_MODULES
          )
        : [];

      try {
        const batch = writeBatch(db);
        batch.update(doc(db, 'users', uid), {
          role: effectiveRole,
          membershipTier: tier,
          membershipStatus: nextStatus,
          lifetimeAccess: isLifetime,
          lifetimeActivatedAt: activatedAt,
          membershipExpiresAt: expiresAt,
          membershipExpiresAtTs: expiresAtTs,
          activePlanId,
          activePlanName,
          allowedModules: nextAllowedModules,
          approvedByAdminId: firebaseUser.uid,
          updatedAt: serverTimestamp(),
        });
        if (effectiveRole === 'teacher') {
          batch.set(doc(db, 'teachers', uid), {
            uid,
            email: targetUser?.email || '',
            displayName: targetUser?.displayName || '',
            grantedBy: firebaseUser.uid,
            createdAt: serverTimestamp(),
          });
        } else {
          batch.delete(doc(db, 'teachers', uid));
        }
        await batch.commit();
        setAllUsers((prev) =>
          prev.map((u) =>
            u.uid === uid
              ? {
                  ...u,
                  role: effectiveRole,
                  membershipTier: tier,
                  membershipStatus: nextStatus,
                  lifetimeAccess: isLifetime,
                  lifetimeActivatedAt: activatedAt,
                  membershipExpiresAt: expiresAt,
                  membershipExpiresAtTs: expiresAtTs,
                  activePlanId,
                  activePlanName,
                  allowedModules: nextAllowedModules,
                  approvedByAdminId: firebaseUser.uid,
                }
              : u
          )
        );
      } catch (error) {
        handleFirestoreError(error, OperationType.WRITE, `users/${uid}`);
      }
    },
    [allUsers, firebaseUser, isAdmin, membershipPlans]
  );

  const sendContactMessage = useCallback(
    async (payload: { name: string; email: string; subject: string; message: string }) => {
      const id = sanitizeId(`msg_${Date.now()}`);
      try {
        await setDoc(doc(db, 'contactMessages', id), {
          id,
          name: payload.name.slice(0, 120),
          email: payload.email.slice(0, 200),
          subject: payload.subject.slice(0, 200),
          message: payload.message.slice(0, 4000),
          status: 'unread',
          createdAt: serverTimestamp(),
        });
      } catch (error) {
        handleFirestoreError(error, OperationType.CREATE, `contactMessages/${id}`);
      }
    },
    []
  );

  const updateContactMessageStatus = useCallback(
    async (id: string, status: 'unread' | 'read' | 'replied') => {
      if (!isAdmin) return;
      try {
        await updateDoc(doc(db, 'contactMessages', id), { status });
        setContactMessages((prev) => prev.map((m) => (m.id === id ? { ...m, status } : m)));
      } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, `contactMessages/${id}`);
      }
    },
    [isAdmin]
  );

  const lifetimePlan =
    membershipPlans.find((p) => p.id === 'plan_lifetime') ||
    membershipPlans.find((p) => p.highlighted) ||
    membershipPlans[0] ||
    DEFAULT_LIFETIME_PLAN;

  const unreadNotificationsCount = useMemo(() => {
    if (!firebaseUser) return 0;
    const readMap = new Map(notificationReads.map((r) => [r.notificationId, r.isRead]));
    return notifications.filter((n) => readMap.get(n.id) !== true).length;
  }, [firebaseUser, notificationReads, notifications]);

  const value: AppContextValue = {
    route,
    navigate,
    themePreference,
    effectiveThemeMode,
    resolvedTheme,
    themeConfig,
    setThemePreference,
    authReady,
    deviceSessionVerified,
    firebaseUser,
    userProfile,
    membershipStatus,
    isMembershipExpired,
    hasLessonAccess,
    allowedModules,
    canAccessModule,
    isAdmin,
    isTeacher,
    authStatusError,
    adminDataError,
    retryAuthStatusSync,
    authModalOpen,
    setAuthModalOpen,
    redirectAuthError,
    clearRedirectAuthError,
    paymentModalOpen,
    setPaymentModalOpen,
    selectedPaymentPlanId,
    openPaymentModal,
    signIn,
    signInWithEmail,
    registerWithEmail,
    completeOtpRegistration,
    newlyRegisteredUid,
    clearNewlyRegisteredUid,
    signOut,
    deviceLimitState,
    retryDeviceRegistration,
    deviceRevokedNotice,
    clearDeviceRevokedNotice,
    loadingPublic,
    publicDataError,
    startupProgress,
    retryStartup,
    continueOfflineStartup,
    levels,
    courses,
    lessonPreviews,
    lessons,
    fetchProtectedLesson,
    downloadLessonWorksheet,
    sitePages,
    burmeseContent,
    mediaItems,
    membershipPlans,
    lifetimePlan,
    siteSettings,
    studentProgress,
    mySubmissions,
    writingQuota,
    myPurchaseRequests,
    allSubmissions,
    allUsers,
    allSubscriptions,
    contactMessages,
    savedMaterials,
    notifications,
    notificationReads,
    allNotifications,
    unreadNotificationsCount,
    refreshPublicData,
    refreshUserAndAdminData,
    refreshWritingQuota,
    refreshWritingSubmissions,
    syncDefaultsToDatabase,
    saveSitePage,
    saveBurmeseContent,
    deleteSitePage,
    saveCourse,
    deleteCourse,
    saveLesson,
    deleteLesson,
    saveLevel,
    deleteLevel,
    saveMembershipPlan,
    saveSiteSettings,
    applyPaymentMethodsUpdate,
    addMediaItem,
    deleteMediaItem,
    recordProgress,
    updateStudentProfile,
    changeCustomerDisplayName,
    retryCustomerNameSheetsSync,
    getCustomerNameSyncStatus,
    toggleBookmarkLesson,
    saveMaterialItem,
    deleteSavedMaterial,
    markNotificationRead,
    markAllNotificationsRead,
    sendAnnouncement,
    enrollInCourse,
    saveLevelTestResult,
    submitWritingAssignment,
    reviewWritingSubmission,
    requestLifetimeMembership,
    submitLifetimePayment,
    retryPaymentNotificationEmail,
    uploadAdminPaymentScreenshot,
    verifyLifetimePurchase,
    revokeMembership,
    archiveMembershipRequest,
    restoreMembershipRequest,
    updateUserRoleAndTier,
    sendContactMessage,
    updateContactMessageStatus,
  };

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp() {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used inside AppProvider');
  return ctx;
}
