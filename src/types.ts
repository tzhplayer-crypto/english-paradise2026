import type {
  PaymentMethodConfig,
  PaymentMethodId,
  PaymentMethodsMap,
} from './utils/paymentMethods.ts';

export type { PaymentMethodConfig, PaymentMethodId, PaymentMethodsMap };

export type UserRole = 'student' | 'teacher' | 'admin';
export type MembershipTier = 'free' | 'lifetime' | 'plus' | 'pro';
export type MembershipStatus = 'inactive' | 'pending' | 'approved' | 'rejected';
export type SkillModule = 'listening' | 'reading' | 'speaking' | 'writing' | 'grammar';
export type ThemeMode = 'light' | 'dark' | 'system';
export type ResolvedTheme = 'light' | 'dark';

export interface ThemePalette {
  pageBg: string;
  cardBg: string;
  navBg: string;
  textPrimary: string;
  textSecondary: string;
  borderColor: string;
  accentColor: string;
  buttonBg: string;
  buttonText: string;
  inputBg: string;
  hoverBg: string;
}

export interface SiteThemeConfig {
  defaultTheme: ThemeMode;
  allowUserThemeSwitch: boolean;
  light: ThemePalette;
  dark: ThemePalette;
}

export interface UserProfile {
  uid: string;
  displayName: string;
  email: string;
  photoURL?: string;
  role: UserRole;
  membershipStatus: MembershipStatus;
  membershipTier: MembershipTier;
  lifetimeAccess?: boolean;
  lifetimeActivatedAt?: string;
  membershipExpiresAt?: string;
  membershipExpiresAtTs?: unknown;
  activePlanId?: string;
  activePlanName?: string;
  allowedModules?: SkillModule[];
  pendingSubscriptionId?: string;
  approvedByAdminId?: string;
  currentLevel?: string;
  bio?: string;
  learningGoal?: string;
  preferredModule?: SkillModule;
  levelTestScore?: number;
  enrolledCourseIds?: string[];
  themePreference?: ThemeMode;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface LearningLevel {
  id: string;
  name: string;
  cefrCode: string;
  order: number;
  description: string;
  isPublished: boolean;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface Course {
  id: string;
  title: string;
  category?: SkillModule | 'comprehensive';
  levelId: string;
  levelName: string;
  instructorName?: string;
  durationLabel?: string;
  lessonCount?: number;
  thumbnailUrl?: string;
  description: string;
  objectives?: string[];
  isFeatured: boolean;
  isPublished: boolean;
  membershipRequired: MembershipTier;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface DownloadableDoc {
  title: string;
  url: string;
  fileType: string;
}

export interface ExerciseQuestion {
  id: string;
  type: 'multiple_choice' | 'true_false' | 'fill_blank';
  prompt: string;
  options?: string[];
  correctAnswer: string;
  explanation: string;
}

export interface LessonContentBlocks {
  transcript?: string;
  passage?: string;
  vocabulary?: { term: string; partOfSpeech: string; definition: string; example: string }[];
  speakingPrompt?: string;
  sampleConversation?: { speaker: string; line: string }[];
  sampleAnswers?: { question: string; answer: string }[];
  pronunciationFocus?: string;
  tips?: string[];
  writingType?: 'paragraph' | 'essay' | 'email' | 'letter' | 'academic' | 'ielts';
  writingPrompt?: string;
  writingStructure?: { step: string; guidance: string }[];
  sampleEssay?: string;
  grammarSupport?: string[];
  grammarRuleTitle?: string;
  grammarExplanation?: string;
  grammarExamples?: { sentence: string; note: string }[];
}

export interface Lesson {
  id: string;
  courseId?: string;
  module: SkillModule;
  title: string;
  levelId: string;
  levelName: string;
  order: number;
  summary: string;
  durationMinutes: number;
  thumbnailUrl?: string;
  audioUrl?: string;
  videoUrl?: string;
  downloadableDocs?: DownloadableDoc[];
  contentBlocks: LessonContentBlocks;
  exercises: ExerciseQuestion[];
  isPopular?: boolean;
  isFreePreview?: boolean;
  isPublished: boolean;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface LessonPreview {
  id: string;
  courseId?: string;
  module: SkillModule;
  title: string;
  levelId: string;
  levelName: string;
  order: number;
  summary: string;
  durationMinutes: number;
  thumbnailUrl?: string;
  isPopular?: boolean;
  isFreePreview?: boolean;
  isPublished: boolean;
}

export interface WritingRubricScores {
  taskAchievement: number;
  coherence: number;
  lexicalResource: number;
  grammar: number;
}

export type WritingAiStatus = 'pending' | 'processing' | 'completed' | 'needs_attention';

export interface WritingDailyQuota {
  yangonDate: string;
  limit: number;
  used: number;
  remaining: number;
}

export interface WritingSubmission {
  id: string;
  lessonId: string;
  lessonTitle: string;
  studentId: string;
  userId?: string;
  studentName: string;
  studentEmail: string;
  writingType: string;
  promptTitle: string;
  content: string;
  wordCount: number;
  attachmentUrl?: string;
  attachmentFilename?: string;
  attachmentMimeType?: string;
  attachmentSizeBytes?: number;
  attachmentStorageProvider?: 'imagekit' | 'cloudflare-r2' | 'server-private';
  status: 'draft' | 'submitted' | 'reviewed' | 'needs_revision';
  source?: 'web' | 'telegram';
  yangonDate?: string;
  aiStatus?: WritingAiStatus;
  aiFeedback?: string;
  aiCorrectedVersion?: string;
  aiExplanationsBurmese?: string;
  aiCoherenceComment?: string;
  aiStrengths?: string[];
  aiImprovementPriorities?: string[];
  aiIsIeltsTask?: boolean;
  aiIeltsNote?: string;
  aiNeedsClearerSubmission?: boolean;
  aiModel?: string;
  aiAttemptCount?: number;
  aiMaxAttempts?: number;
  aiErrorCode?: string;
  aiErrorMessage?: string;
  aiNextRetryAt?: string;
  aiCompletedAt?: string;
  teacherFeedback?: string;
  overallScore?: number;
  rubricScores?: WritingRubricScores;
  reviewedBy?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface StudentProgress {
  id: string;
  userId: string;
  lessonId: string;
  lessonTitle?: string;
  module: SkillModule | 'level_test';
  completed: boolean;
  score: number;
  totalQuestions: number;
  durationMinutes?: number;
  completedAt?: string;
  updatedAt?: unknown;
}

export type SavedMaterialCategory = 'lesson' | 'vocabulary' | 'grammar';

export interface SavedMaterial {
  id: string;
  userId: string;
  category: SavedMaterialCategory;
  lessonId?: string;
  module?: SkillModule;
  title: string;
  subtitle?: string;
  content: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export type NotificationType = 'lesson' | 'material' | 'expiry' | 'announcement';

export interface AppNotification {
  id: string;
  type: NotificationType;
  title: string;
  message: string;
  targetType: 'all' | 'user';
  targetUserId?: string;
  actionRoute?: string;
  createdBy?: string;
  createdAt?: unknown;
}

export interface NotificationReadState {
  id: string;
  userId: string;
  notificationId: string;
  isRead: boolean;
  readAt?: string;
  updatedAt?: unknown;
}

export interface ElementStyles {
  fontFamily?: string;
  fontSize?: number;
  fontWeight?: string;
  color?: string;
  backgroundColor?: string;
  textAlign?: 'left' | 'center' | 'right' | 'justify';
  lineHeight?: number;
  letterSpacing?: number;
  textDecoration?: 'none' | 'underline' | 'line-through';
  width?: string;
  height?: string;
  borderRadius?: number;
  objectFit?: 'cover' | 'contain' | 'fill';
  objectPosition?: string;
  paddingX?: number;
  paddingY?: number;
  hoverEffect?: 'none' | 'darken' | 'lift' | 'outline';
  hoverBgColor?: string;
  hoverTextColor?: string;
}

export type CanvasElementType =
  | 'heading'
  | 'text'
  | 'button'
  | 'image'
  | 'card'
  | 'divider'
  | 'spacer'
  | 'video';

export interface CanvasElement {
  id: string;
  type: CanvasElementType;
  role?: string;
  content?: string;
  secondaryContent?: string;
  href?: string;
  src?: string;
  alt?: string;
  styles: ElementStyles;
}

export interface SectionStyles {
  backgroundColor?: string;
  backgroundImage?: string;
  overlayOpacity?: number;
  maxWidth?: string;
  paddingTop?: number;
  paddingBottom?: number;
  textAlign?: 'left' | 'center' | 'right';
  borderRadius?: number;
  borderColor?: string;
}

export type PageSectionType =
  | 'hero'
  | 'categories'
  | 'featured_courses'
  | 'popular_lessons'
  | 'levels'
  | 'why_choose'
  | 'membership'
  | 'testimonials'
  | 'faq'
  | 'cta_banner'
  | 'rich_content'
  | 'media_showcase'
  | 'custom_grid';

export interface PageSection {
  id: string;
  type: PageSectionType;
  name: string;
  visible: boolean;
  styles: SectionStyles;
  elements: CanvasElement[];
  items?: {
    id: string;
    title: string;
    subtitle?: string;
    description: string;
    meta?: string;
    imageUrl?: string;
    href?: string;
  }[];
}

export interface SitePage {
  id: string;
  slug: string;
  title: string;
  description?: string;
  isPublished: boolean;
  isSystemPage: boolean;
  sections: PageSection[];
  updatedBy?: string;
  updatedAt?: unknown;
}

export interface MediaItem {
  id: string;
  name: string;
  url: string;
  category: 'image' | 'audio' | 'video' | 'document';
  mimeType?: string;
  sizeBytes?: number;
  altText?: string;
  isPublished: boolean;
  uploadedBy: string;
  createdAt?: unknown;
}

export interface MembershipCardStyles {
  backgroundColor?: string;
  textColor?: string;
  accentColor?: string;
  buttonColor?: string;
  buttonTextColor?: string;
  borderColor?: string;
  borderRadius?: number;
  imageUrl?: string;
  imageAlt?: string;
  imageWidth?: string;
  imageHeight?: string;
  imageFit?: 'cover' | 'contain' | 'fill';
  imagePosition?: 'center' | 'top' | 'bottom' | 'left' | 'right';
  imageBorderRadius?: number;
}

export interface PaymentConfig {
  methodName: string;
  accountNumber: string;
  accountHolderName: string;
  qrImageUrl?: string;
  instructions: string;
  methods?: PaymentMethodsMap;
}

export interface MembershipPlan {
  id: string;
  name: string;
  tagline?: string;
  description?: string;
  priceAmount: number;
  currency: string;
  billingType: 'one_time' | 'recurring';
  billingLabel?: string;
  priceSubtitle?: string;
  summaryHeader?: string;
  durationDays?: number;
  durationLabel?: string;
  allowedModules?: SkillModule[];
  tierKey?: MembershipTier;
  buttonText?: string;
  cardStyles?: MembershipCardStyles;
  monthlyPrice?: number;
  annualPrice?: number;
  features: string[];
  highlighted: boolean;
  order: number;
  isPublished: boolean;
  updatedAt?: unknown;
}

export interface MembershipSubscription {
  id: string;
  userId: string;
  userEmail: string;
  userName?: string;
  fullName?: string;
  planId: string;
  planName: string;
  billingType: 'one_time' | 'recurring';
  billingCycle?: 'one_time' | 'monthly' | 'annual';
  durationDays?: number;
  durationLabel?: string;
  allowedModules?: SkillModule[];
  amount: number;
  currency: string;
  paymentVerified: boolean;
  paymentReference?: string;
  transactionId?: string;
  paymentDate?: string;

  // Screenshot evidence
  screenshotUrl?: string;
  screenshotFilename?: string;
  screenshotMimeType?: string;
  screenshotSizeBytes?: number;
  screenshotAttached?: boolean;
  screenshotSha256?: string;
  screenshotStorageMode?:
    | 'telegram-group'
    | 'email-attachment'
    | 'cloudflare-r2'
    | 'imagekit'
    | 'server-private'
    | 'none';

  // Private ImageKit storage
  screenshotStorageFileId?: string;
  screenshotStorageFilePath?: string;
  imagekitStorageStatus?: 'pending' | 'stored' | 'failed';
  imagekitStorageError?: string;

  // Telegram notification
  telegramNotificationStatus?: 'pending' | 'sent' | 'failed';
  telegramNotificationSentAt?: string;
  telegramMessageId?: string;
  telegramNotificationError?: string;
  telegramChatType?: string;

  // Email notification
  emailNotificationStatus?: 'pending' | 'sent' | 'failed';
  emailNotificationSentAt?: string;
  emailNotificationId?: string;
  emailNotificationError?: string;
  emailNotificationRecipient?: string;

  // Payment OCR
  paymentOcrStatus?:
    | 'pending'
    | 'processing'
    | 'completed'
    | 'failed'
    | 'manual_review';
  paymentOcrProvider?: 'gemini';
  paymentOcrModel?: string;
  paymentOcrResult?: Record<string, unknown>;
  paymentOcrError?: string;
  paymentOcrProcessedAt?: string;
  paymentOcrMatchedEventId?: string;

  // Verification
  paymentMethod?: string;
  normalizedTransactionId?: string;
  source?: 'web_app' | 'telegram' | 'admin_manual';
  telegramChatId?: string;
  extensionEventId?: string;
  approvalDateYangon?: string;
  effectiveStartDate?: string;
  effectiveEndDate?: string;
  verifiedBy?: string;
  verifiedByUid?: string;
  verifiedAt?: string;
  rejectionReason?: string;

  // Revocation audit (separate from Approve/Reject)
  revocationStatus?: 'revoked';
  revokedAt?: string;
  revokedBy?: string;
  revokedByUid?: string;
  revocationReason?: string;
  previousStatus?: string;

  // Soft delete / archive audit (never permanently deletes records)
  archived?: boolean;
  archivedAt?: string;
  archivedBy?: string;
  archivedByUid?: string;
  restoredAt?: string;
  restoredBy?: string;
  restoredByUid?: string;

  status:
    | 'pending_verification'
    | 'verified'
    | 'rejected'
    | 'active'
    | 'cancelled';
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface AdminEmailSettings {
  id: string;
  notificationEmail: string;
  enabled: boolean;
  updatedBy?: string;
  updatedAt?: unknown;
}

export interface PaymentSubmissionResult {
  subscriptionId: string;
  membershipStatus: MembershipStatus;
  planId: string;
  planName: string;
  paymentOcrStatus?: 'disabled' | 'processing' | 'completed' | 'failed' | 'manual_review';
  paymentOcrApproved?: boolean;
  idempotentReplay?: boolean;
  telegramNotificationStatus?: 'pending' | 'sent' | 'failed';
  telegramNotificationSent?: boolean;
  telegramMessageId?: string;
  telegramError?: string;
  emailNotificationStatus: 'pending' | 'sent' | 'failed';
  emailNotificationSent: boolean;
  emailError?: string;
  missingEnvVars?: string[];
  setupSteps?: string[];
}

export interface PaymentEmailRetryResult {
  ok: boolean;
  telegramNotificationStatus?: 'sent' | 'failed';
  telegramNotificationSent?: boolean;
  telegramMessageId?: string;
  emailNotificationStatus: 'sent' | 'failed';
  emailNotificationSent?: boolean;
  error?: string;
  missingEnvVars?: string[];
  setupSteps?: string[];
}

export interface AdminScreenshotUploadResult {
  ok: true;
  subscriptionId: string;
  storageProvider: 'imagekit' | 'cloudflare-r2';
  screenshotUrl: string;
  screenshotFilename: string;
  screenshotMimeType: string;
  screenshotSizeBytes: number;
  screenshotSha256: string;
  screenshotStorageMode: 'imagekit' | 'cloudflare-r2';
  screenshotStorageFileId?: string;
  screenshotStorageFilePath?: string;
}

export interface AdminEmailDiagnostics {
  deliveryProvider: 'gmail-api';
  gmailSendConfigured: boolean;
  gmailConnected: boolean;
  gmailSendScopeGranted: boolean;
  gmailReconnectRequired: boolean;
  connectedEmail?: string;
  adminNotificationEmail: string;
  enabled: boolean;
  fromEmail: string;
  requiredScopes: string[];
  missingEnvVars: string[];
  setupSteps: string[];
}

export interface AdminIntegrationsStatus {
  startupBlocked: boolean;
  r2: {
    temporarilyDisabled: boolean;
    enabled: boolean;
    hasCredentials: boolean;
    active: boolean;
    status: 'active' | 'temporarily_disabled' | 'missing_credentials';
    label: string;
    requiredForPreview: boolean;
    optionalEnvVars: string[];
    note: string;
  };
  resend: AdminEmailDiagnostics & {
    status: 'configured' | 'reconnect_required' | 'optional_unconfigured';
    label: string;
    requiredForPreview: boolean;
    note: string;
  };
  gmail: {
    status: 'connected' | 'ready_to_authorize' | 'not_configured';
    label: string;
    credentialsConfigured: boolean;
    clientIdConfigured: boolean;
    clientSecretConfigured: boolean;
    redirectUriConfigured: boolean;
    redirectUri: string;
    scope: string;
    requiredScopes: string[];
    grantedScope?: string;
    readScopeGranted: boolean;
    sendScopeGranted: boolean;
    refreshTokenEnvConfigured: boolean;
    refreshTokenSavedServerSide: boolean;
    oauthSessionConnected: boolean;
    connectedEmail?: string;
    connectedAt?: string;
    readyToRead: boolean;
    readyToSend: boolean;
    reconnectRequired: boolean;
    tokenExpired?: boolean;
    lastRefreshError?: string;
    lastRefreshErrorAt?: string;
    missingEnvVars: string[];
    setupSteps: string[];
    requiredForPreview: boolean;
    note: string;
    lastOAuthError?: { error: string; at: string };
  };
  paymentVerification: {
    operational: boolean;
    label: string;
    mode: string;
    note: string;
  };
}

export interface ContactMessage {
  id: string;
  name: string;
  email: string;
  subject: string;
  message: string;
  status: 'unread' | 'read' | 'replied';
  createdAt?: unknown;
}

export interface NavItemConfig {
  id: string;
  label: string;
  target: string;
  kind?: 'link' | 'skills_dropdown' | 'about_dropdown';
  visible: boolean;
  order: number;
}

export interface SiteSettings {
  id: string;
  brandName: string;
  footerSummary?: string;
  contactEmail?: string;
  contactPhone?: string;
  contactAddress?: string;
  navItems?: NavItemConfig[];
  paymentConfig?: PaymentConfig;
  themeConfig?: SiteThemeConfig;
  isPublic: boolean;
  updatedAt?: unknown;
}

export type AppRoute =
  | { name: 'home' }
  | { name: 'courses' }
  | { name: 'module'; module: SkillModule; lessonId?: string }
  | { name: 'level-test' }
  | { name: 'membership' }
  | { name: 'about' }
  | { name: 'contact' }
  | { name: 'portal'; tab?: 'progress' | 'writing' | 'saved' | 'notifications' | 'profile' }
  | { name: 'admin'; tab?: string }
  | { name: 'editor'; pageId?: string }
  | { name: 'custom-page'; slug: string };

export type PushNotificationCategory =
  | 'new_lesson'
  | 'daily_reminder'
  | 'membership_update'
  | 'admin_announcement'
  | 'platform_update';

export type PushCategoryPreferences = Record<PushNotificationCategory, boolean>;

export interface PushPreferences {
  userId: string;
  enabled: boolean;
  categories: PushCategoryPreferences;
  updatedAt?: unknown;
}

export type PushPlatform =
  | 'android'
  | 'ios'
  | 'ipados'
  | 'windows'
  | 'macos'
  | 'linux'
  | 'unknown';

export type PushCampaignTargetAudience =
  | 'all_opted_in'
  | 'specific_users'
  | 'membership_group';

export type PushMembershipGroup =
  | 'all'
  | 'approved'
  | 'inactive'
  | 'pending'
  | 'rejected';

export type PushCampaignStatus =
  | 'draft'
  | 'scheduled'
  | 'sending'
  | 'sent'
  | 'partially_sent'
  | 'failed'
  | 'cancelled';

export interface PushDeliveryStats {
  targetedCount: number;
  sentCount: number;
  skippedPreferenceCount: number;
  failedCount: number;
  expiredCleanedCount: number;
}

export interface PushCampaign {
  id: string;
  title: string;
  message: string;
  category: PushNotificationCategory;
  destinationUrl: string;
  targetAudience: PushCampaignTargetAudience;
  targetUserIds?: string[];
  targetMembershipGroup?: PushMembershipGroup;
  status: PushCampaignStatus;
  scheduledAt?: string;
  sentAt?: string;
  cancelledAt?: string;
  deliveryStats?: PushDeliveryStats;
  lastError?: string;
  createdByUid?: string;
  createdByEmail?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface PushPublicConfig {
  configured: boolean;
  vapidPublicKey: string;
  vapidPublicKeyConfigured: boolean;
  vapidPrivateKeyConfigured: boolean;
  vapidSubjectConfigured: boolean;
  cronServiceAccountConfigured: boolean;
  missingSecrets: string[];
  invalidConfig?: string[];
  reason?: string;
}

export interface AdminPushStatus {
  configured: boolean;
  vapidPublicKeyConfigured: boolean;
  vapidPrivateKeyConfigured: boolean;
  vapidSubjectConfigured: boolean;
  cronServiceAccountConfigured: boolean;
  missingSecrets: string[];
  invalidConfig?: string[];
  reason?: string;
  firestoreError?: string;
  totalSubscriptions: number;
  activeSubscriptions: number;
  uniqueSubscribers: number;
  setupInstructions: string[];
}

export interface BurmeseElementOverride {
  content?: string;
  secondaryContent?: string;
  alt?: string;
}

export interface BurmeseItemOverride {
  title?: string;
  subtitle?: string;
  description?: string;
  meta?: string;
}

export interface BurmeseSectionOverride {
  elements?: Record<string, BurmeseElementOverride>;
  items?: Record<string, BurmeseItemOverride>;
}

export interface BurmesePageOverride {
  title?: string;
  description?: string;
  sections?: Record<string, BurmeseSectionOverride>;
}

export interface BurmesePlanOverride {
  name?: string;
  tagline?: string;
  description?: string;
  billingLabel?: string;
  priceSubtitle?: string;
  summaryHeader?: string;
  durationLabel?: string;
  buttonText?: string;
  features?: string[];
}

export interface BurmeseModuleOverride {
  title?: string;
  subtitle?: string;
}

export interface BurmeseContactOverride {
  kicker?: string;
  title?: string;
  subtitle?: string;
  officeAddress?: string;
  receivedTitle?: string;
  receivedDesc?: string;
}

export interface BurmeseSettingsOverride {
  footerSummary?: string;
  navLabels?: Record<string, string>;
}

export interface BurmeseContentStore {
  pages: Record<string, BurmesePageOverride>;
  membershipPlans: Record<string, BurmesePlanOverride>;
  modules: Partial<Record<SkillModule, BurmeseModuleOverride>>;
  contact: BurmeseContactOverride;
  settings: BurmeseSettingsOverride;
  updatedAt?: string;
  updatedBy?: string;
}

// ── Advertisement Management System ──────────────────────────────────────────

export type AdPlacement =
  | 'homepage_hero'
  | 'homepage_promo_card'
  | 'learning_dashboard_banner'
  | 'sidebar_ad';

export type AdType = 'banner' | 'promotional_card' | 'sponsored_notice' | 'event';

export type AdStatus =
  | 'draft'
  | 'pending_review'
  | 'approved'
  | 'scheduled'
  | 'active'
  | 'paused'
  | 'expired'
  | 'rejected'
  | 'archived';

export type AdPaymentStatus = 'unpaid' | 'partially_paid' | 'paid' | 'refunded';

export type AdPaymentMethod =
  | 'kpay'
  | 'wavepay'
  | 'cbpay'
  | 'ayapay'
  | 'bank_transfer'
  | 'cash'
  | 'other';

export type AdTransitionAction =
  | 'submit_review'
  | 'approve'
  | 'reject'
  | 'schedule'
  | 'publish'
  | 'pause'
  | 'archive'
  | 'restore'
  | 'expire';

export interface Advertiser {
  id: string;
  companyName: string;
  contactPerson: string;
  phone: string;
  email: string;
  facebookUrl: string;
  telegram: string;
  viber: string;
  internalNotes: string;
  createdAt: string;
  updatedAt: string;
  createdByUid?: string;
  createdByEmail?: string;
  campaignCount?: number;
  activeCount?: number;
  totalAgreedMmk?: number;
  totalPaidMmk?: number;
  outstandingMmk?: number;
}

export interface Advertisement {
  id: string;
  advertiserId: string;
  advertiserName: string;
  title: string;
  description: string;
  adType: AdType;
  desktopBannerUrl: string;
  desktopBannerFileId: string;
  desktopBannerFilePath: string;
  desktopBannerWidth: number;
  desktopBannerHeight: number;
  mobileBannerUrl: string;
  mobileBannerFileId: string;
  mobileBannerFilePath: string;
  mobileBannerWidth: number;
  mobileBannerHeight: number;
  destinationUrl: string;
  placements: AdPlacement[];
  startAt: string;
  endAt: string;
  startAtMs: number;
  endAtMs: number;
  priority: number;
  displayOrder: number;
  status: AdStatus;
  approved: boolean;
  approvedAt: string;
  approvedByUid: string;
  approvedByEmail: string;
  rejectionReason: string;
  previousStatus: AdStatus | '';
  agreedPriceMmk: number;
  amountPaidMmk: number;
  paymentMethod: AdPaymentMethod | '';
  paymentDate: string;
  paymentReference: string;
  paymentStatus: AdPaymentStatus;
  paymentVerified: boolean;
  paymentVerifiedAt: string;
  paymentVerifiedByUid: string;
  paymentVerifiedByEmail: string;
  internalNotes: string;
  impressionsCount: number;
  clicksCount: number;
  createdAt: string;
  updatedAt: string;
  createdByUid: string;
  createdByEmail: string;
}

export interface PublicAdvertisement {
  id: string;
  title: string;
  description: string;
  shortDescription: string;
  adType: AdType;
  sponsorName: string;
  desktopBannerUrl: string;
  mobileBannerUrl: string;
  desktopBannerWidth: number;
  desktopBannerHeight: number;
  mobileBannerWidth: number;
  mobileBannerHeight: number;
  destinationUrl: string;
  placements: AdPlacement[];
  priority: number;
  displayOrder: number;
  startAt: string;
  endAt: string;
}

export interface AdOverviewMetrics {
  totalCampaigns: number;
  activeAds: number;
  pendingReview: number;
  scheduledAds: number;
  expiredCampaigns: number;
  totalAdvertisers: number;
  totalAgreedMmk: number;
  totalRevenueMmk: number;
  outstandingMmk: number;
  totalImpressions: number;
  totalClicks: number;
  ctr: number;
}

export interface AdPlacementStatRow {
  placement: AdPlacement;
  impressions: number;
  clicks: number;
  ctr: number;
}

export interface AdCampaignStatRow {
  adId: string;
  title: string;
  advertiserName: string;
  status: AdStatus;
  startAt: string;
  endAt: string;
  impressions: number;
  clicks: number;
  ctr: number;
}

export interface AdDailyStatRow {
  dateKey: string;
  impressions: number;
  clicks: number;
  ctr: number;
}

export interface AdAnalyticsReport {
  totalImpressions: number;
  totalClicks: number;
  ctr: number;
  byPlacement: AdPlacementStatRow[];
  byCampaign: AdCampaignStatRow[];
  daily: AdDailyStatRow[];
}

export interface AdOverlapConflict {
  adId: string;
  title: string;
  placements: AdPlacement[];
  startAt: string;
  endAt: string;
}

