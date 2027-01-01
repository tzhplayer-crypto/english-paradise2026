import React, { useState } from 'react';
import {
  AlertTriangle,
  Archive,
  Bell,
  Check,
  Compass,
  CreditCard,
  Database,
  Edit3,
  Eye,
  FileText,
  FolderOpen,
  GraduationCap,
  HardDrive,
  Languages,
  Layers,
  LayoutTemplate,
  Link2,
  Mail,
  Megaphone,
  Palette,
  PenTool,
  Plus,
  RefreshCw,
  RotateCcw,
  Send,
  Settings,
  ShieldCheck,
  Smartphone,
  Trash2,
  Upload,
  Users,
  UserX,
  X,
} from 'lucide-react';
import { sanitizeId, timestampToMillis, useApp } from '../context/AppContext';
import { useLanguage } from '../context/LanguageContext';
import { LessonVideoPlayer } from '../components/LessonVideoPlayer';
import { BrandLogo } from '../components/BrandLogo';
import { AdminPushNotificationsPanel } from '../components/admin/AdminPushNotificationsPanel';
import { AdminAdvertisementsPanel } from '../components/admin/AdminAdvertisementsPanel';
import { AdminStudentDevicesModal } from '../components/admin/AdminStudentDevicesModal';
import { PaymentAiRetryQueueCard } from '../components/admin/PaymentAiRetryQueueCard';
import { AdminGoogleSheetsCard } from '../components/admin/AdminGoogleSheetsCard';
import { AdminWritingAiQueuePanel } from '../components/admin/AdminWritingAiQueuePanel';
import { SectionManagerPanel } from '../components/admin/SectionManagerPanel';
import { BilingualContentEditorPanel } from '../components/admin/BilingualContentEditorPanel';
import { NavigationManagerPanel } from '../components/admin/NavigationManagerPanel';
import { ThemeCustomizerPanel } from '../components/admin/ThemeCustomizerPanel';
import { ALL_SKILL_MODULES, GENERATED_IMAGES } from '../data/defaultSeed';
import {
  sanitizeDisplayUrl,
  uploadImageAsset,
  uploadPaymentMethodQrAsset,
  uploadScopedFile,
  validatePaymentQrFile,
  validatePaymentScreenshotFile,
  type UploadScope,
} from '../utils/mediaUpload';
import {
  PAYMENT_METHOD_IDS,
  PAYMENT_METHOD_META,
  getPaymentMethodLabel,
  resolvePaymentMethodsMap,
  type PaymentMethodConfig,
  type PaymentMethodId,
  type PaymentMethodsMap,
} from '../utils/paymentMethods';
import { parseVideoSource } from '../utils/youtube';
import { apiFetch, isBackendProtectedApiUrl, resolveApiUrl } from '../utils/apiClient';
import { auth } from '../firebase';
import { resolveEffectiveExpiryMs } from '../utils/membershipExpiry';
import type {
  AdminIntegrationsStatus,
  AppNotification,
  ExerciseQuestion,
  LearningLevel,
  Lesson,
  MembershipPlan,
  MembershipSubscription,
  MembershipTier,
  NotificationType,
  PaymentConfig,
  SkillModule,
  UserProfile,
  UserRole,
  WritingRubricScores,
  WritingSubmission,
} from '../types';

type AdminTab =
  | 'overview'
  | 'integrations'
  | 'sections'
  | 'bilingual'
  | 'navigation'
  | 'editor'
  | 'requests'
  | 'announcements'
  | 'advertisements'
  | 'push'
  | 'lessons'
  | 'writing'
  | 'media'
  | 'students'
  | 'memberships'
  | 'settings';

export function AdminDashboardPage({ initialTab }: { initialTab?: string }) {
  const { t } = useLanguage();
  const {
    authReady,
    firebaseUser,
    isAdmin,
    isTeacher,
    authStatusError,
    adminDataError,
    retryAuthStatusSync,
    refreshUserAndAdminData,
    signIn,
    signOut,
    setAuthModalOpen,
    navigate,
    levels,
    lessons,
    sitePages,
    mediaItems,
    membershipPlans,
    loadingPublic,
    siteSettings,
    allUsers,
    allSubmissions,
    allSubscriptions,
    allNotifications,
    contactMessages,
    syncDefaultsToDatabase,
    saveLesson,
    deleteLesson,
    saveLevel,
    deleteLevel,
    saveMembershipPlan,
    saveSiteSettings,
    applyPaymentMethodsUpdate,
    addMediaItem,
    deleteMediaItem,
    reviewWritingSubmission,
    verifyLifetimePurchase,
    revokeMembership,
    archiveMembershipRequest,
    restoreMembershipRequest,
    uploadAdminPaymentScreenshot,
    updateUserRoleAndTier,
    updateContactMessageStatus,
    sendAnnouncement,
  } = useApp();

  const [tab, setTab] = useState<AdminTab>(
    (initialTab as AdminTab) || (isAdmin ? 'overview' : 'writing')
  );
  const [syncing, setSyncing] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const [authError, setAuthError] = useState('');
  const [toast, setToast] = useState('');
  const [toastTone, setToastTone] = useState<'success' | 'error'>('success');

  const [selectedPlanId, setSelectedPlanId] = useState<string>('plan_lifetime');
  const activeEditorPlan =
    membershipPlans.find((p) => p.id === selectedPlanId) || membershipPlans[0];

  React.useEffect(() => {
    if (initialTab && (isAdmin || initialTab === 'writing')) {
      setTab(initialTab as AdminTab);
    } else if (isAdmin && !initialTab) {
      setTab((prev) => (prev === 'writing' ? 'overview' : prev));
    }
  }, [isAdmin, initialTab]);

  // Level Form
  const [levelForm, setLevelForm] = useState<LearningLevel>({
    id: '',
    name: '',
    cefrCode: '',
    order: levels.length + 1,
    description: '',
    isPublished: true,
  });

  // Lesson Form
  const [lessonForm, setLessonForm] = useState<Lesson>({
    id: '',
    module: 'listening',
    title: '',
    levelId: levels[0]?.id || 'level_beginner',
    levelName: levels[0]?.name || 'Beginner',
    order: 1,
    summary: '',
    durationMinutes: 15,
    thumbnailUrl: GENERATED_IMAGES.listening,
    audioUrl: '',
    videoUrl: '',
    downloadableDocs: [],
    contentBlocks: {},
    exercises: [],
    isPopular: false,
    isPublished: true,
  });
  const [newExercise, setNewExercise] = useState<ExerciseQuestion>({
    id: 'q1',
    type: 'multiple_choice',
    prompt: '',
    options: ['', '', '', ''],
    correctAnswer: '',
    explanation: '',
  });

  // Writing Review State
  const [activeSub, setActiveSub] = useState<WritingSubmission | null>(null);
  const [rubric, setRubric] = useState<WritingRubricScores>({
    taskAchievement: 20,
    coherence: 20,
    lexicalResource: 20,
    grammar: 20,
  });
  const [teacherFeedback, setTeacherFeedback] = useState('');
  const [reviewStatus, setReviewStatus] = useState<'reviewed' | 'needs_revision'>('reviewed');
  const [writingTgStatus, setWritingTgStatus] = useState<{
    configured: boolean;
    botTokenConfigured: boolean;
    writingGroupIdConfigured: boolean;
    configError?: string;
  } | null>(null);
  const [writingTgLogs, setWritingTgLogs] = useState<
    Record<
      string,
      {
        submissionId: string;
        status: 'pending' | 'sending' | 'sent' | 'partial' | 'failed';
        textStatus: string;
        attachmentStatus: string;
        attemptCount: number;
        lastError?: string;
        attachmentError?: string;
      }
    >
  >({});
  const [retryingWritingTgId, setRetryingWritingTgId] = useState<string | null>(null);
  const [writingTgActionMsg, setWritingTgActionMsg] = useState<{
    type: 'ok' | 'err';
    text: string;
  } | null>(null);

  const loadWritingTelegramOverview = React.useCallback(async () => {
    if (!firebaseUser || (!isAdmin && !isTeacher)) return;
    try {
      const token = await firebaseUser.getIdToken();
      const [statusRes, logsRes] = await Promise.all([
        apiFetch(resolveApiUrl('/api/admin/writing/telegram-status'), {
          headers: { Authorization: `Bearer ${token}` },
        }),
        apiFetch(resolveApiUrl('/api/admin/writing/telegram-logs'), {
          headers: { Authorization: `Bearer ${token}` },
        }),
      ]);
      if (statusRes.ok) {
        const sJson = (await statusRes.json()) as {
          configured: boolean;
          botTokenConfigured: boolean;
          writingGroupIdConfigured: boolean;
          configError?: string;
        };
        setWritingTgStatus(sJson);
      }
      if (logsRes.ok) {
        const lJson = (await logsRes.json()) as {
          logs?: Array<{
            submissionId: string;
            status: 'pending' | 'sending' | 'sent' | 'partial' | 'failed';
            textStatus: string;
            attachmentStatus: string;
            attemptCount: number;
            lastError?: string;
            attachmentError?: string;
          }>;
        };
        const map: Record<string, NonNullable<typeof lJson.logs>[number]> = {};
        for (const item of lJson.logs || []) {
          if (item?.submissionId) map[item.submissionId] = item;
        }
        setWritingTgLogs(map);
      }
    } catch {
      // Non-fatal UI status refresh error
    }
  }, [firebaseUser, isAdmin, isTeacher]);

  const handleRetryWritingTelegram = React.useCallback(
    async (submissionId: string) => {
      if (!firebaseUser || (!isAdmin && !isTeacher) || retryingWritingTgId) return;
      setRetryingWritingTgId(submissionId);
      setWritingTgActionMsg(null);
      try {
        const token = await firebaseUser.getIdToken();
        const res = await apiFetch(resolveApiUrl('/api/admin/writing/telegram-retry'), {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ submissionId }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          status?: string;
          duplicatePrevented?: boolean;
          error?: string;
          log?: {
            submissionId: string;
            status: 'pending' | 'sending' | 'sent' | 'partial' | 'failed';
            textStatus: string;
            attachmentStatus: string;
            attemptCount: number;
            lastError?: string;
            attachmentError?: string;
          };
        };
        if (data.log?.submissionId) {
          setWritingTgLogs((prev) => ({
            ...prev,
            [data.log!.submissionId]: data.log!,
          }));
        }
        if (res.ok && (data.status === 'sent' || data.status === 'already_sent')) {
          setWritingTgActionMsg({
            type: 'ok',
            text:
              data.status === 'already_sent'
                ? 'Already delivered to Writing Telegram group.'
                : 'Delivered to Writing Telegram group.',
          });
        } else {
          setWritingTgActionMsg({
            type: 'err',
            text:
              data.error ||
              (data.status === 'partial'
                ? 'Text was delivered, but attachment could not be sent.'
                : 'Unable to deliver to Writing Telegram group.'),
          });
        }
      } catch {
        setWritingTgActionMsg({
          type: 'err',
          text: 'Network error while retrying Telegram delivery.',
        });
      } finally {
        setRetryingWritingTgId(null);
      }
    },
    [firebaseUser, isAdmin, isTeacher, retryingWritingTgId]
  );

  React.useEffect(() => {
    if (tab === 'writing' && firebaseUser && (isAdmin || isTeacher)) {
      void loadWritingTelegramOverview();
    }
  }, [tab, firebaseUser, isAdmin, isTeacher, loadWritingTelegramOverview]);

  // Settings Form
  const [settingsForm, setSettingsForm] = useState(siteSettings);
  const [settingsDirty, setSettingsDirty] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);
  const [settingsError, setSettingsError] = useState('');
  React.useEffect(() => {
    if (!settingsDirty) {
      setSettingsForm(siteSettings);
    }
  }, [siteSettings, settingsDirty]);

  // Media Upload
  const [uploading, setUploading] = useState(false);
  const [notifyOnLessonSave, setNotifyOnLessonSave] = useState(false);

  // Membership Requests & Private Screenshot Viewer State
  const [requestFilter, setRequestFilter] = useState<
    'all' | 'pending_verification' | 'verified' | 'rejected' | 'revoked' | 'archived'
  >('all');
  const [pendingDecision, setPendingDecision] = useState<{
    subscription: MembershipSubscription;
    approve: boolean;
  } | null>(null);
  const [rejectionReason, setRejectionReason] = useState('');
  const [submittingDecision, setSubmittingDecision] = useState(false);
  const [pendingRevoke, setPendingRevoke] = useState<MembershipSubscription | null>(null);
  const [revokeReason, setRevokeReason] = useState('');
  const [submittingRevoke, setSubmittingRevoke] = useState(false);
  const [pendingArchive, setPendingArchive] = useState<MembershipSubscription | null>(null);
  const [submittingArchive, setSubmittingArchive] = useState(false);
  const [restoringSubId, setRestoringSubId] = useState<string | null>(null);
  const [screenshotPreview, setScreenshotPreview] = useState<{
    url: string;
    objectUrl?: string;
    title: string;
  } | null>(null);
  const [loadingScreenshot, setLoadingScreenshot] = useState(false);
  const [uploadingScreenshotSubId, setUploadingScreenshotSubId] = useState<string | null>(null);
  const [selectedDevicesUser, setSelectedDevicesUser] = useState<UserProfile | null>(null);

  const showToast = (msg: string, tone: 'success' | 'error' = 'success') => {
    setToastTone(tone);
    setToast(msg);
    setTimeout(() => setToast(''), 4500);
  };

  const handleAdminScreenshotUpload = async (
    subscription: MembershipSubscription,
    file: File
  ) => {
    if (!firebaseUser || !isAdmin || uploadingScreenshotSubId) return;
    try {
      validatePaymentScreenshotFile(file);
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Invalid payment screenshot file.',
        'error'
      );
      return;
    }

    setUploadingScreenshotSubId(subscription.id);
    try {
      const result = await uploadAdminPaymentScreenshot(subscription.id, file);
      const providerLabel =
        result.storageProvider === 'imagekit' ? 'ImageKit' : 'Cloudflare R2';
      showToast(
        `${subscription.screenshotUrl ? 'Replaced' : 'Uploaded'} private payment screenshot (${providerLabel}) for ${subscription.fullName || subscription.userEmail}.`,
        'success'
      );
    } catch (err) {
      showToast(
        err instanceof Error
          ? err.message
          : 'Unable to upload payment screenshot. Existing request was not changed.',
        'error'
      );
    } finally {
      setUploadingScreenshotSubId(null);
    }
  };

  const closeScreenshotPreview = () => {
    if (screenshotPreview?.objectUrl) {
      URL.revokeObjectURL(screenshotPreview.objectUrl);
    }
    setScreenshotPreview(null);
  };

  const openProtectedImageOrFile = async (rawUrl: string, title: string, openInTab = false) => {
    const safeUrl = sanitizeDisplayUrl(rawUrl);
    if (!safeUrl || !firebaseUser) return;
    if (!isBackendProtectedApiUrl(safeUrl)) {
      if (openInTab) {
        window.open(safeUrl, '_blank', 'noopener,noreferrer');
      } else {
        setScreenshotPreview({ url: safeUrl, title });
      }
      return;
    }

    setLoadingScreenshot(true);
    try {
      const token = await firebaseUser.getIdToken();
      const resolvedUrl = resolveApiUrl(safeUrl);
      const fetchUrl =
        (resolvedUrl.includes('/api/private/payment-proofs/ik-') ||
          resolvedUrl.includes('/api/private/writing-attachments/ik-')) &&
        !resolvedUrl.includes('delivery=')
          ? `${resolvedUrl}${resolvedUrl.includes('?') ? '&' : '?'}delivery=stream`
          : resolvedUrl;
      const res = await apiFetch(fetchUrl, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData?.error || 'Unable to load private file.');
      }
      const blob = await res.blob();
      const objectUrl = URL.createObjectURL(blob);
      if (openInTab) {
        const link = document.createElement('a');
        link.href = objectUrl;
        link.download = title.replace(/[^a-zA-Z0-9._-]/g, '_') || 'attachment';
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(objectUrl), 10000);
      } else {
        setScreenshotPreview({ url: objectUrl, objectUrl, title });
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to load private file.', 'error');
    } finally {
      setLoadingScreenshot(false);
    }
  };

  if (!authReady) {
    return (
      <main className="max-w-[560px] mx-auto px-4 sm:px-6 py-16 text-center">
        <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-8 text-sm text-[var(--theme-text-secondary)]">
          {t('admin.verifyingSession')}
        </div>
      </main>
    );
  }

  if (!firebaseUser) {
    return (
      <main className="max-w-[560px] mx-auto px-4 sm:px-6 py-12 sm:py-20">
        <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-6 sm:p-8 text-center space-y-4">
          <div className="flex justify-center">
            <BrandLogo className="w-14 h-14 object-contain bg-transparent" width={56} height={56} />
          </div>
          <p className="text-xs font-semibold text-[var(--theme-accent)]">{t('admin.protectedConsole')}</p>
          <h1 className="font-display text-2xl sm:text-3xl font-semibold text-[var(--theme-text-primary)]">
            {t('admin.signInTitle')}
          </h1>
          <p className="text-sm text-[var(--theme-text-secondary)] leading-relaxed">
            {t('admin.signInDesc')}
          </p>
          {authError && (
            <div className="p-3 rounded-lg bg-rose-50 dark:bg-rose-950/45 border border-rose-200 dark:border-rose-800/70 text-xs text-rose-700 dark:text-rose-200 space-y-2">
              <p>{authError}</p>
              <button
                type="button"
                disabled={signingIn}
                onClick={async () => {
                  setSigningIn(true);
                  setAuthError('');
                  try {
                    await signIn('redirect');
                  } catch (err) {
                    setAuthError(
                      err instanceof Error ? err.message : 'Unable to start Google redirect sign-in.'
                    );
                  } finally {
                    setSigningIn(false);
                  }
                }}
                className="px-3 py-1.5 rounded-md bg-[#0F2342] dark:bg-amber-600 text-white text-[11px] font-semibold hover:opacity-90 disabled:opacity-60"
              >
                {t('admin.useRedirect')}
              </button>
            </div>
          )}
          <button
            type="button"
            disabled={signingIn}
            onClick={async () => {
              if (signingIn) return;
              setSigningIn(true);
              setAuthError('');
              try {
                await signIn();
              } catch (err) {
                setAuthError(
                  err instanceof Error ? err.message : 'Unable to open Google sign-in.'
                );
              } finally {
                setSigningIn(false);
              }
            }}
            className="w-full py-3 px-5 bg-[var(--theme-button-bg)] hover:opacity-90 text-[var(--theme-button-text)] text-sm font-semibold rounded-lg disabled:opacity-60 transition-opacity"
          >
            {signingIn ? t('admin.openingGoogle') : t('admin.signInBtn')}
          </button>
        </div>
      </main>
    );
  }

  if (!isTeacher) {
    const hasVerificationError = Boolean(authStatusError);
    return (
      <main className="max-w-[640px] mx-auto px-4 sm:px-6 py-12 sm:py-20 text-center space-y-4">
        <h1 className="font-display text-2xl sm:text-3xl font-semibold text-[var(--theme-text-primary)]">
          {t(hasVerificationError ? 'admin.verificationRequiredTitle' : 'admin.accessRestrictedTitle')}
        </h1>
        <p className="text-sm text-[var(--theme-text-secondary)]">
          {t(
            hasVerificationError ? 'admin.verificationRequiredDesc' : 'admin.accessRestrictedDesc',
            { email: firebaseUser.email || '' }
          )}
        </p>
        {authStatusError && (
          <div
            role="alert"
            className="text-left p-4 rounded-xl border border-amber-300 dark:border-amber-700/70 bg-amber-50 dark:bg-amber-950/40 text-amber-950 dark:text-amber-100 space-y-3"
          >
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="w-5 h-5 shrink-0 text-amber-600 dark:text-amber-400 mt-0.5" />
              <div className="space-y-1 min-w-0">
                <p className="text-sm font-semibold">
                  Permission verification could not complete
                  {authStatusError.code ? ` (${authStatusError.code})` : ''}
                </p>
                <p className="text-xs leading-relaxed text-amber-900 dark:text-amber-200">
                  {authStatusError.message}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap gap-2 pl-7">
              <button
                type="button"
                disabled={signingIn}
                onClick={async () => {
                  setSigningIn(true);
                  try {
                    await retryAuthStatusSync();
                  } finally {
                    setSigningIn(false);
                  }
                }}
                className="px-3.5 py-2 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-60"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${signingIn ? 'animate-spin' : ''}`} />
                <span>{signingIn ? 'Retrying...' : 'Retry verification'}</span>
              </button>
              <button
                type="button"
                disabled={signingIn}
                onClick={async () => {
                  setSigningIn(true);
                  try {
                    await signOut();
                    setAuthModalOpen(true);
                  } finally {
                    setSigningIn(false);
                  }
                }}
                className="px-3.5 py-2 rounded-lg border border-amber-400 dark:border-amber-700 text-amber-950 dark:text-amber-100 hover:bg-amber-100 dark:hover:bg-amber-900/40 text-xs font-semibold disabled:opacity-60"
              >
                Sign out &amp; sign in with Google
              </button>
            </div>
          </div>
        )}
        <div className="flex flex-wrap items-center justify-center gap-3">
          <button
            type="button"
            onClick={() => navigate({ name: 'portal' })}
            className="px-5 py-2.5 bg-[var(--theme-button-bg)] hover:opacity-90 text-[var(--theme-button-text)] text-sm font-semibold rounded-lg"
          >
            {t('admin.openPortal')}
          </button>
          <button
            type="button"
            onClick={() => navigate({ name: 'home' })}
            className="px-5 py-2.5 border border-[var(--theme-border)] text-[var(--theme-text-primary)] hover:bg-[var(--theme-hover-bg)] text-sm font-semibold rounded-lg"
          >
            {t('admin.returnHome')}
          </button>
        </div>
      </main>
    );
  }

  const handleUploadAsset = async (
    e: React.ChangeEvent<HTMLInputElement>,
    onUrl?: (url: string, fileName: string) => void,
    scope: UploadScope = 'public'
  ) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setUploading(true);
    try {
      const data = await uploadScopedFile(file, scope);

      await addMediaItem({
        id: sanitizeId(`media_${Date.now()}`),
        name: file.name,
        url: data.url,
        category: data.category,
        mimeType: data.mimeType,
        sizeBytes: data.sizeBytes,
        altText: file.name,
        isPublished: scope === 'public',
        uploadedBy: firebaseUser.uid,
      });
      if (onUrl) onUrl(data.url, file.name);
      showToast(
        scope === 'lesson-media'
          ? `Uploaded private lesson asset: ${file.name}.`
          : `Uploaded ${file.name} to Media Library.`
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Upload failed.');
    } finally {
      setUploading(false);
    }
  };

  const pendingReviews = allSubmissions.filter((s) => s.status === 'submitted').length;
  const activeSubscriptions = allSubscriptions.filter((s) => s.archived !== true);
  const archivedSubscriptions = allSubscriptions.filter((s) => s.archived === true);
  const pendingPurchases = activeSubscriptions.filter(
    (s) => s.status === 'pending_verification'
  ).length;
  const approvedPurchases = activeSubscriptions.filter(
    (s) => s.status === 'verified' || s.status === 'active'
  ).length;
  const rejectedPurchases = activeSubscriptions.filter((s) => s.status === 'rejected').length;
  const revokedPurchases = activeSubscriptions.filter(
    (s) => s.revocationStatus === 'revoked'
  ).length;
  const unreadMessages = contactMessages.filter((m) => m.status === 'unread').length;

  const totalSections = sitePages.reduce((sum, pg) => sum + pg.sections.length, 0);

  const tabs: { id: AdminTab; label: string; icon: React.ReactNode; adminOnly?: boolean }[] = [
    { id: 'overview', label: t('admin.tab.overview'), icon: <Layers className="w-4 h-4" />, adminOnly: true },
    { id: 'integrations', label: t('admin.tab.integrations'), icon: <Link2 className="w-4 h-4" />, adminOnly: true },
    { id: 'sections', label: t('admin.tab.sections'), icon: <LayoutTemplate className="w-4 h-4" />, adminOnly: true },
    { id: 'bilingual', label: 'English / မြန်မာ Content', icon: <Languages className="w-4 h-4" />, adminOnly: true },
    { id: 'navigation', label: t('admin.tab.navigation'), icon: <Compass className="w-4 h-4" />, adminOnly: true },
    { id: 'editor', label: t('admin.tab.editor'), icon: <Palette className="w-4 h-4" />, adminOnly: true },
    {
      id: 'requests',
      label: `${t('admin.tab.requests')} (${pendingPurchases})`,
      icon: <CreditCard className="w-4 h-4" />,
      adminOnly: true,
    },
    { id: 'announcements', label: t('admin.tab.announcements'), icon: <Megaphone className="w-4 h-4" />, adminOnly: true },
    { id: 'advertisements', label: t('admin.tab.advertisements'), icon: <Megaphone className="w-4 h-4" />, adminOnly: true },
    { id: 'push', label: t('admin.tab.push'), icon: <Bell className="w-4 h-4" />, adminOnly: true },
    { id: 'lessons', label: t('admin.tab.lessons'), icon: <Database className="w-4 h-4" />, adminOnly: true },
    { id: 'writing', label: `${t('admin.tab.writing')} (${pendingReviews})`, icon: <PenTool className="w-4 h-4" /> },
    { id: 'media', label: t('admin.tab.media'), icon: <FolderOpen className="w-4 h-4" />, adminOnly: true },
    { id: 'students', label: t('admin.tab.students'), icon: <Users className="w-4 h-4" />, adminOnly: true },
    { id: 'memberships', label: `${t('admin.tab.memberships')} (${unreadMessages})`, icon: <Mail className="w-4 h-4" />, adminOnly: true },
    { id: 'settings', label: t('admin.tab.settings'), icon: <Settings className="w-4 h-4" />, adminOnly: true },
  ];

  return (
    <main className="max-w-[1360px] mx-auto px-4 sm:px-6 py-6 sm:py-10 space-y-6 sm:space-y-8">
      {/* Top Admin Header with Dedicated EDIT WEBSITE Button */}
      <div className="bg-[#0F2342] dark:bg-[#111C33] dark:border dark:border-[var(--theme-border)] text-white rounded-2xl p-5 sm:p-8 flex flex-col lg:flex-row lg:items-center justify-between gap-5 sm:gap-6">
        <div className="flex items-start gap-4">
          <BrandLogo surface="dark" className="w-12 h-12 object-contain bg-transparent shrink-0 mt-0.5" width={48} height={48} />
          <div>
            <p className="text-xs font-semibold text-amber-400 mb-1">
              {isAdmin ? t('admin.consoleSubtitleAdmin') : t('admin.consoleSubtitleTeacher')}
            </p>
            <h1 className="font-display text-2xl sm:text-3xl font-semibold">
              {t('admin.dashboardTitle')}
            </h1>
            <p className="text-sm text-slate-300 mt-1">
              {t('admin.dashboardDesc')}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 shrink-0">
          {isAdmin && (
            <button
              type="button"
              onClick={() => navigate({ name: 'editor', pageId: 'home' })}
              className="px-6 py-3.5 bg-amber-600 hover:bg-amber-500 text-white text-sm font-bold rounded-xl inline-flex items-center gap-2.5 shadow-lg transition-colors whitespace-nowrap"
            >
              <Edit3 className="w-4 h-4" />
              <span>{t('nav.editWebsite')}</span>
            </button>
          )}
        </div>
      </div>

      {adminDataError && (
        <div
          role="alert"
          className="p-4 rounded-xl border border-amber-300 dark:border-amber-700/70 bg-amber-50 dark:bg-amber-950/40 text-amber-950 dark:text-amber-100 flex flex-wrap items-center justify-between gap-3"
        >
          <div className="flex items-start gap-2.5 min-w-0">
            <AlertTriangle className="w-5 h-5 shrink-0 text-amber-600 dark:text-amber-400 mt-0.5" />
            <p className="text-sm">{adminDataError}</p>
          </div>
          <button
            type="button"
            onClick={() => {
              void refreshUserAndAdminData();
            }}
            className="px-3.5 py-2 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 shrink-0"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Retry</span>
          </button>
        </div>
      )}

      {toast && (
        <div
          className={`p-3.5 rounded-xl border text-sm flex items-center gap-2 ${
            toastTone === 'error'
              ? 'bg-rose-50 dark:bg-rose-950/45 border-rose-200 dark:border-rose-800/70 text-rose-900 dark:text-rose-200'
              : 'bg-emerald-50 dark:bg-emerald-950/45 border-emerald-200 dark:border-emerald-800/70 text-emerald-900 dark:text-emerald-200'
          }`}
        >
          {toastTone === 'error' ? (
            <AlertTriangle className="w-4 h-4 shrink-0" />
          ) : (
            <Check className="w-4 h-4 shrink-0" />
          )}
          <span>{toast}</span>
        </div>
      )}

      {/* Navigation Tabs */}
      <div className="flex flex-wrap gap-1.5 p-1.5 bg-[var(--theme-hover-bg)] border border-[var(--theme-border)] rounded-xl">
        {tabs
          .filter((t) => !t.adminOnly || isAdmin)
          .map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`px-3.5 py-2 rounded-lg text-xs font-semibold inline-flex items-center gap-2 transition-colors whitespace-nowrap ${
                tab === t.id
                  ? 'bg-[var(--theme-card-bg)] text-[var(--theme-text-primary)] shadow-xs'
                  : 'text-[var(--theme-text-secondary)] hover:text-[var(--theme-text-primary)]'
              }`}
            >
              {t.icon}
              <span>{t.label}</span>
            </button>
          ))}
      </div>

      {/* TAB 1: OVERVIEW */}
      {tab === 'overview' && isAdmin && (
        <div className="space-y-8">
          <div className="grid grid-cols-2 md:grid-cols-4 gap-5">
            <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-xl p-5">
              <div className="text-xs text-[var(--theme-text-secondary)]">Website Sections</div>
              <div className="text-3xl font-bold font-mono-tabular text-[var(--theme-text-primary)] mt-1">
                {totalSections}
              </div>
            </div>
            <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-xl p-5">
              <div className="text-xs text-[var(--theme-text-secondary)]">Module Lessons</div>
              <div className="text-3xl font-bold font-mono-tabular text-[var(--theme-text-primary)] mt-1">
                {lessons.length}
              </div>
            </div>
            <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-xl p-5">
              <div className="text-xs text-[var(--theme-text-secondary)]">Writing Pending Review</div>
              <div className="text-3xl font-bold font-mono-tabular text-[var(--theme-accent)] mt-1">
                {pendingReviews}
              </div>
            </div>
            <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-xl p-5">
              <div className="text-xs text-[var(--theme-text-secondary)]">Registered Users</div>
              <div className="text-3xl font-bold font-mono-tabular text-[var(--theme-text-primary)] mt-1">
                {allUsers.length}
              </div>
            </div>
          </div>

          <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <h2 className="text-lg font-semibold text-[var(--theme-text-primary)]">
                Database Content & Curriculum Synchronization
              </h2>
              <p className="text-sm text-[var(--theme-text-secondary)]">
                Persist all default levels, lessons, visual website pages, navigation items, theme settings, and membership plans into Firestore.
              </p>
            </div>
            <button
              type="button"
              disabled={syncing}
              onClick={async () => {
                setSyncing(true);
                try {
                  await syncDefaultsToDatabase();
                  showToast('All curriculum, levels, navigation, themes, and pages synced to Firestore.');
                } finally {
                  setSyncing(false);
                }
              }}
              className="px-5 py-2.5 bg-[var(--theme-button-bg)] hover:opacity-90 text-[var(--theme-button-text)] text-xs font-semibold rounded-lg whitespace-nowrap disabled:opacity-60"
            >
              {syncing ? 'Syncing...' : 'Sync Default Data to Database'}
            </button>
          </div>

          <AdminIntegrationsStatusPanel />
        </div>
      )}

      {/* TAB: ADMIN INTEGRATIONS */}
      {tab === 'integrations' && isAdmin && (
        <div className="space-y-6">
          <AdminIntegrationsStatusPanel />
          <AdminGoogleSheetsCard onToast={showToast} />
        </div>
      )}

      {/* TAB: WEBSITE SECTIONS MANAGER */}
      {tab === 'sections' && isAdmin && <SectionManagerPanel onToast={showToast} />}

      {/* TAB: BILINGUAL ENGLISH / BURMESE CONTENT EDITOR */}
      {tab === 'bilingual' && isAdmin && <BilingualContentEditorPanel onToast={showToast} />}

      {/* TAB: NAVIGATION MENU MANAGER */}
      {tab === 'navigation' && isAdmin && <NavigationManagerPanel onToast={showToast} />}

      {/* TAB: THEME & VISUAL WEBSITE EDITOR */}
      {tab === 'editor' && isAdmin && (
        <div className="space-y-6">
          <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <h2 className="text-lg font-semibold text-[var(--theme-text-primary)]">
                Visual Website Canvas Studio
              </h2>
              <p className="text-xs text-[var(--theme-text-secondary)] mt-0.5">
                Launch the drag-and-drop full-screen editor to customize layouts, typography, images, and preview both Light and Dark modes.
              </p>
            </div>
            <button
              type="button"
              onClick={() => navigate({ name: 'editor', pageId: 'home' })}
              className="px-5 py-2.5 bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold rounded-xl inline-flex items-center gap-2 whitespace-nowrap shrink-0"
            >
              <Edit3 className="w-4 h-4" />
              <span>Launch Visual Website Editor</span>
            </button>
          </div>
          <ThemeCustomizerPanel onToast={showToast} />
        </div>
      )}

      {/* TAB: MEMBERSHIP REQUESTS */}
      {tab === 'requests' && isAdmin && (
        <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-4 sm:p-6 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-[var(--theme-border)] pb-4">
            <div>
              <h2 className="text-lg font-semibold text-[var(--theme-text-primary)]">
                Membership Verification Requests
              </h2>
              <p className="text-xs text-[var(--theme-text-secondary)] mt-0.5">
                Students register with inactive access. Inspect selected plan, payment reference &amp; private screenshot before approving access.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              <button
                type="button"
                onClick={() => setTab('memberships')}
                className="px-3 py-1.5 rounded-lg font-semibold border border-[var(--theme-border)] bg-[var(--theme-card-bg)] text-[var(--theme-text-primary)] hover:bg-[var(--theme-hover-bg)] inline-flex items-center gap-1.5"
              >
                <Mail className="w-3.5 h-3.5 text-[var(--theme-accent)]" />
                <span>Admin Email Settings</span>
              </button>
              {(
                [
                  { id: 'all', label: `All (${activeSubscriptions.length})` },
                  { id: 'pending_verification', label: `Pending (${pendingPurchases})` },
                  { id: 'verified', label: `Approved (${approvedPurchases})` },
                  { id: 'rejected', label: `Rejected (${rejectedPurchases})` },
                  { id: 'revoked', label: `Revoked (${revokedPurchases})` },
                  { id: 'archived', label: `Archived (${archivedSubscriptions.length})` },
                ] as const
              ).map((pill) => (
                <button
                  key={pill.id}
                  type="button"
                  onClick={() => setRequestFilter(pill.id)}
                  className={`px-3 py-1.5 rounded-lg font-semibold border transition-colors inline-flex items-center gap-1.5 ${
                    requestFilter === pill.id
                      ? 'bg-[var(--theme-button-bg)] text-[var(--theme-button-text)] border-[var(--theme-button-bg)]'
                      : 'bg-[var(--theme-hover-bg)] text-[var(--theme-text-secondary)] border-[var(--theme-border)] hover:text-[var(--theme-text-primary)]'
                  }`}
                >
                  {pill.id === 'archived' && <Archive className="w-3.5 h-3.5" />}
                  <span>{pill.label}</span>
                </button>
              ))}
            </div>
          </div>

          {requestFilter !== 'archived' && <CfoAutoApprovalCard onToast={showToast} />}
          {requestFilter !== 'archived' && <PaymentAiRetryQueueCard onToast={showToast} />}

          {requestFilter === 'archived' && (
            <div className="p-3 rounded-xl bg-[var(--theme-hover-bg)] border border-[var(--theme-border)] text-xs text-[var(--theme-text-secondary)] flex items-start gap-2">
              <Archive className="w-4 h-4 shrink-0 mt-0.5 text-[var(--theme-text-primary)]" />
              <span>
                <strong className="text-[var(--theme-text-primary)]">Archived Requests:</strong>{' '}
                These completed requests are soft-deleted and hidden from the main verification list.
                Payment screenshots, OCR results, transaction metadata, and audit history are preserved.
                Archiving never revokes or modifies an active membership.
              </span>
            </div>
          )}

          {(() => {
            const visibleRequests =
              requestFilter === 'archived'
                ? archivedSubscriptions
                : activeSubscriptions.filter((s) => {
                    if (requestFilter === 'all') return true;
                    if (requestFilter === 'verified') {
                      return s.status === 'verified' || s.status === 'active';
                    }
                    if (requestFilter === 'revoked') {
                      return s.revocationStatus === 'revoked';
                    }
                    return s.status === requestFilter;
                  });
            if (visibleRequests.length === 0) {
              return (
                <div className="py-10 text-center text-sm text-[var(--theme-text-secondary)]">
                  {requestFilter === 'archived'
                    ? 'No archived membership requests.'
                    : 'No membership verification requests match this filter.'}
                </div>
              );
            }
            return (
              <div className="divide-y divide-[var(--theme-border)]">
                {visibleRequests.map((s) => {
                  const safeShot = sanitizeDisplayUrl(s.screenshotUrl);
                  const createdLabel =
                    typeof s.createdAt === 'string' && s.createdAt
                      ? new Date(s.createdAt).toLocaleString()
                      : s.paymentDate || 'Recently submitted';
                  return (
                    <div
                      key={s.id}
                      className="py-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4 text-xs"
                    >
                      <div className="space-y-1.5 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-semibold text-[var(--theme-text-primary)]">
                            {s.fullName || s.userName || 'Student'}
                          </span>
                          <span className="text-[var(--theme-text-secondary)] break-all">({s.userEmail})</span>
                          <span
                            className={`px-2 py-0.5 rounded font-semibold capitalize ${
                              s.revocationStatus === 'revoked'
                                ? 'bg-slate-100 dark:bg-slate-800/80 text-slate-800 dark:text-slate-200 border border-slate-300 dark:border-slate-600'
                                : s.status === 'verified' || s.status === 'active'
                                  ? 'bg-emerald-50 dark:bg-emerald-950/45 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/70'
                                  : s.status === 'rejected'
                                    ? 'bg-rose-50 dark:bg-rose-950/45 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800/70'
                                    : 'bg-amber-50 dark:bg-amber-950/45 text-amber-800 dark:text-amber-200 border border-amber-200 dark:border-amber-800/70'
                            }`}
                          >
                            {s.revocationStatus === 'revoked'
                              ? 'Revoked'
                              : s.status === 'verified' || s.status === 'active'
                                ? 'Approved'
                                : s.status === 'rejected'
                                  ? 'Rejected'
                                  : 'Waiting for Approval'}
                          </span>
                          {s.archived === true && (
                            <span className="px-2 py-0.5 rounded font-semibold bg-slate-100 dark:bg-slate-800/70 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700 inline-flex items-center gap-1">
                              <Archive className="w-3 h-3" />
                              <span>Archived</span>
                            </span>
                          )}
                          {s.telegramNotificationStatus === 'sent' && (
                            <span className="px-2 py-0.5 rounded font-semibold bg-emerald-50 dark:bg-emerald-950/45 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/70 inline-flex items-center gap-1">
                              <span>Telegram Sent</span>
                            </span>
                          )}
                          {s.telegramNotificationStatus === 'failed' && (
                            <span className="px-2 py-0.5 rounded font-semibold bg-rose-50 dark:bg-rose-950/45 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800/70 inline-flex items-center gap-1">
                              <AlertTriangle className="w-3 h-3" />
                              <span>Telegram Failed</span>
                            </span>
                          )}
                          {s.telegramNotificationStatus === 'pending' && (
                            <span className="px-2 py-0.5 rounded font-semibold bg-amber-50 dark:bg-amber-950/45 text-amber-800 dark:text-amber-200 border border-amber-200 dark:border-amber-800/70">
                              Telegram Pending
                            </span>
                          )}
                          {!s.telegramNotificationStatus && s.emailNotificationStatus === 'sent' && (
                            <span className="px-2 py-0.5 rounded font-semibold bg-emerald-50 dark:bg-emerald-950/45 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/70 inline-flex items-center gap-1">
                              <Mail className="w-3 h-3" />
                              <span>Gmail Notified</span>
                            </span>
                          )}
                          {!s.telegramNotificationStatus && s.emailNotificationStatus === 'failed' && (
                            <span className="px-2 py-0.5 rounded font-semibold bg-rose-50 dark:bg-rose-950/45 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800/70 inline-flex items-center gap-1">
                              <AlertTriangle className="w-3 h-3" />
                              <span>Email Failed</span>
                            </span>
                          )}
                          {!s.telegramNotificationStatus && s.emailNotificationStatus === 'pending' && (
                            <span className="px-2 py-0.5 rounded font-semibold bg-amber-50 dark:bg-amber-950/45 text-amber-800 dark:text-amber-200 border border-amber-200 dark:border-amber-800/70">
                              Email Pending
                            </span>
                          )}
                          {safeShot ? (
                            <span
                              className={`px-2 py-0.5 rounded font-semibold border ${
                                s.screenshotStorageMode === 'imagekit' ||
                                s.screenshotStorageMode === 'cloudflare-r2'
                                  ? 'bg-emerald-50 dark:bg-emerald-950/45 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/70'
                                  : 'bg-slate-100 dark:bg-slate-800/70 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                              }`}
                            >
                              {s.screenshotStorageMode === 'imagekit'
                                ? 'Private ImageKit Screenshot'
                                : s.screenshotStorageMode === 'cloudflare-r2'
                                  ? 'Private R2 Screenshot'
                                  : 'Legacy Stored Screenshot'}
                            </span>
                          ) : s.screenshotStorageMode === 'telegram-group' && s.screenshotAttached ? (
                            <span className="px-2 py-0.5 rounded font-semibold bg-blue-50 dark:bg-blue-950/45 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-800/70">
                              Sent to Telegram Group
                            </span>
                          ) : s.screenshotStorageMode === 'email-attachment' && s.screenshotAttached ? (
                            <span className="px-2 py-0.5 rounded font-semibold bg-blue-50 dark:bg-blue-950/45 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-800/70">
                              In-Memory Email Attachment
                            </span>
                          ) : !safeShot &&
                            (s.telegramNotificationStatus === 'failed' ||
                              (!s.telegramNotificationStatus && s.emailNotificationStatus === 'failed')) ? (
                            <span className="px-2 py-0.5 rounded font-semibold bg-amber-50 dark:bg-amber-950/45 text-amber-800 dark:text-amber-200 border border-amber-200 dark:border-amber-800/70">
                              No Server Copy (Awaiting Student Retry)
                            </span>
                          ) : null}
                        </div>

                        <div className="text-[var(--theme-text-secondary)] flex flex-wrap items-center gap-x-3 gap-y-1">
                          <span className="px-2 py-0.5 rounded bg-[var(--theme-hover-bg)] border border-[var(--theme-border)] font-semibold text-[var(--theme-text-primary)]">
                            {s.planName || 'Lifetime Membership'}
                          </span>
                          <span className="font-mono-tabular font-semibold text-[var(--theme-text-primary)]">
                            {Number(s.amount || 10000).toLocaleString()} {s.currency || 'MMK'} ·{' '}
                            {s.durationLabel ||
                              ((s.durationDays ?? 0) === 0
                                ? 'Lifetime (No expiration)'
                                : `${s.durationDays} Days`)}
                          </span>
                          {(s.transactionId || s.paymentReference) && (
                            <span>
                              Transaction ID:{' '}
                              <span className="font-mono-tabular font-semibold text-[var(--theme-text-primary)]">
                                {s.transactionId || s.paymentReference}
                              </span>
                            </span>
                          )}
                          {s.paymentMethod && (
                            <span>Method: {getPaymentMethodLabel(s.paymentMethod)}</span>
                          )}
                          <span>Submitted: {createdLabel}</span>
                          {s.paymentDate && <span>Payment Date: {s.paymentDate}</span>}
                          {s.screenshotFilename && (
                            <span>
                              Screenshot: <span className="font-medium text-[var(--theme-text-primary)]">{s.screenshotFilename}</span>
                            </span>
                          )}
                          {s.emailNotificationRecipient && s.emailNotificationStatus === 'sent' && (
                            <span>Emailed to: {s.emailNotificationRecipient}</span>
                          )}
                        </div>

                        {s.telegramNotificationStatus === 'failed' && (
                          <div className="p-2.5 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/70 text-[11px] text-rose-800 dark:text-rose-200">
                            <span className="min-w-0 break-words">
                              <strong>Telegram Delivery Failed:</strong>{' '}
                              {s.telegramNotificationError ||
                                'Screenshot could not be delivered to the Telegram group.'}
                            </span>
                          </div>
                        )}
                        {!s.telegramNotificationStatus && s.emailNotificationStatus === 'failed' && (
                          <div className="p-2.5 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/70 text-[11px] text-rose-800 dark:text-rose-200">
                            <span className="min-w-0 break-words">
                              <strong>Gmail Delivery Failed:</strong>{' '}
                              {s.emailNotificationError ||
                                'Email could not be delivered via Gmail API.'}
                            </span>
                          </div>
                        )}

                        {s.paymentOcrStatus && (() => {
                          const ocr = (s.paymentOcrResult || {}) as {
                            selectedPaymentMethod?: string | null;
                            detectedProvider?: string | null;
                            receiverName?: string | null;
                            receiverPhone?: string | null;
                            phoneMatchMode?: 'full' | 'masked_last4' | 'none';
                            amount?: number | null;
                            currency?: string | null;
                            transactionId?: string | null;
                            transactionDate?: string | null;
                            dateValidation?: {
                              valid?: boolean;
                              status?: string;
                              parsedIso?: string | null;
                              reason?: string;
                            };
                            confidence?: string;
                            reason?: string;
                            matches?: {
                              paymentProvider?: boolean;
                              receiverName?: boolean;
                              receiverPhone?: boolean;
                              amount?: boolean;
                              currency?: boolean;
                              paymentDate?: boolean;
                            };
                          };
                          const isApproved = s.paymentOcrStatus === 'completed';
                          const isFailed = s.paymentOcrStatus === 'failed';
                          const detectedProviderLabel = ocr.detectedProvider
                            ? ocr.detectedProvider === 'unknown'
                              ? 'Unknown'
                              : getPaymentMethodLabel(ocr.detectedProvider)
                            : '';
                          return (
                            <div
                              className={`p-2.5 rounded-lg border text-[11px] space-y-1 ${
                                isApproved
                                  ? 'bg-emerald-50 dark:bg-emerald-950/35 border-emerald-200 dark:border-emerald-800/70 text-emerald-900 dark:text-emerald-100'
                                  : isFailed
                                    ? 'bg-rose-50 dark:bg-rose-950/35 border-rose-200 dark:border-rose-800/70 text-rose-900 dark:text-rose-100'
                                    : 'bg-amber-50 dark:bg-amber-950/35 border-amber-200 dark:border-amber-800/70 text-amber-900 dark:text-amber-100'
                              }`}
                            >
                              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-semibold">
                                <span>
                                  Gemini OCR:{' '}
                                  {isApproved
                                    ? 'Matched & Auto-Approved'
                                    : isFailed
                                      ? 'Failed (Manual Review)'
                                      : 'Manual Review Required'}
                                </span>
                                {ocr.confidence && (
                                  <span className="opacity-80">· Confidence: {ocr.confidence}</span>
                                )}
                                {s.paymentOcrModel && (
                                  <span className="font-mono-tabular opacity-70">
                                    · {s.paymentOcrModel}
                                  </span>
                                )}
                              </div>
                              {(detectedProviderLabel || ocr.receiverName || ocr.receiverPhone || typeof ocr.amount === 'number' || ocr.transactionId || ocr.transactionDate || ocr.dateValidation) && (
                                <div className="flex flex-wrap gap-x-3 gap-y-0.5">
                                  {detectedProviderLabel && (
                                    <span>
                                      Provider: <strong>{detectedProviderLabel}</strong>
                                      {ocr.matches?.paymentProvider === true
                                        ? ' (Match)'
                                        : ocr.matches?.paymentProvider === false
                                          ? ' (Mismatch)'
                                          : ''}
                                    </span>
                                  )}
                                  {ocr.receiverName && (
                                    <span>
                                      Receiver: <strong>{ocr.receiverName}</strong>
                                      {ocr.matches?.receiverName === true
                                        ? ' (Match)'
                                        : ocr.matches?.receiverName === false
                                          ? ' (Mismatch)'
                                          : ''}
                                    </span>
                                  )}
                                  {ocr.receiverPhone && (
                                    <span>
                                      Phone: <strong className="font-mono-tabular">{ocr.receiverPhone}</strong>
                                      {ocr.matches?.receiverPhone === true
                                        ? ocr.phoneMatchMode === 'masked_last4'
                                          ? ' (Match - Masked Last 4)'
                                          : ' (Match - Full)'
                                        : ocr.matches?.receiverPhone === false
                                          ? ocr.phoneMatchMode === 'masked_last4'
                                            ? ' (Mismatch - Masked Last 4)'
                                            : ' (Mismatch)'
                                          : ''}
                                    </span>
                                  )}
                                  {typeof ocr.amount === 'number' && (
                                    <span>
                                      Amount:{' '}
                                      <strong className="font-mono-tabular">
                                        {ocr.amount.toLocaleString()} {ocr.currency || ''}
                                      </strong>
                                      {ocr.matches?.amount === true
                                        ? ' (Match)'
                                        : ocr.matches?.amount === false
                                          ? ' (Mismatch)'
                                          : ''}
                                    </span>
                                  )}
                                  {ocr.transactionId && (
                                    <span>
                                      TxID: <strong className="font-mono-tabular">{ocr.transactionId}</strong>
                                    </span>
                                  )}
                                  {(ocr.transactionDate || ocr.dateValidation?.status) && (
                                    <span>
                                      Date: {ocr.transactionDate || 'Missing'}
                                      {ocr.dateValidation?.status
                                        ? ocr.dateValidation.valid
                                          ? ' (Valid ≤ 24h)'
                                          : ` (${ocr.dateValidation.status.replace(/_/g, ' ')})`
                                        : ''}
                                    </span>
                                  )}
                                </div>
                              )}
                              {(s.paymentOcrError || ocr.reason) && (
                                <div className="opacity-90 break-words">
                                  {s.paymentOcrError || ocr.reason}
                                </div>
                              )}
                            </div>
                          );
                        })()}

                        {s.verifiedAt && (
                          <div className="text-[11px] text-[var(--theme-text-secondary)]">
                            Decision recorded by{' '}
                            <span className="font-semibold text-[var(--theme-text-primary)]">
                              {s.verifiedBy || 'Admin'}
                            </span>{' '}
                            on {new Date(s.verifiedAt).toLocaleString()}
                            {s.rejectionReason ? ` · Reason: ${s.rejectionReason}` : ''}
                          </div>
                        )}
                        {s.revocationStatus === 'revoked' && s.revokedAt && (
                          <div className="text-[11px] text-rose-700 dark:text-rose-300">
                            Membership revoked by{' '}
                            <span className="font-semibold">{s.revokedBy || 'Admin'}</span> on{' '}
                            {new Date(s.revokedAt).toLocaleString()}
                            {s.revocationReason ? ` · Reason: ${s.revocationReason}` : ''}
                          </div>
                        )}
                        {s.archived === true && s.archivedAt && (
                          <div className="text-[11px] text-[var(--theme-text-secondary)]">
                            Archived by{' '}
                            <span className="font-semibold text-[var(--theme-text-primary)]">
                              {s.archivedBy || 'Admin'}
                            </span>{' '}
                            on {new Date(s.archivedAt).toLocaleString()}
                          </div>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        {safeShot ? (
                          <button
                            type="button"
                            disabled={loadingScreenshot}
                            onClick={() =>
                              openProtectedImageOrFile(
                                safeShot,
                                `Payment Proof — ${s.fullName || s.userEmail}`
                              )
                            }
                            className="px-3 py-2 border border-[var(--theme-border)] hover:bg-[var(--theme-hover-bg)] text-[var(--theme-text-primary)] font-semibold rounded-lg inline-flex items-center gap-1.5"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            <span>{loadingScreenshot ? 'Loading...' : 'View Screenshot'}</span>
                          </button>
                        ) : s.screenshotAttached ? (
                          <span className="px-3 py-2 border border-[var(--theme-border)] bg-[var(--theme-hover-bg)] text-[var(--theme-text-secondary)] font-semibold rounded-lg inline-flex items-center gap-1.5">
                            {s.screenshotStorageMode === 'telegram-group' ? (
                              <>
                                <Send className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400" />
                                <span>Screenshot in Telegram Group</span>
                              </>
                            ) : (
                              <>
                                <Mail className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400" />
                                <span>Screenshot in Admin Gmail</span>
                              </>
                            )}
                          </span>
                        ) : null}

                        <label
                          className={`px-3 py-2 border border-[var(--theme-border)] font-semibold rounded-lg inline-flex items-center gap-1.5 transition-colors ${
                            uploadingScreenshotSubId
                              ? 'opacity-60 cursor-not-allowed bg-[var(--theme-hover-bg)] text-[var(--theme-text-secondary)]'
                              : 'cursor-pointer hover:bg-[var(--theme-hover-bg)] text-[var(--theme-text-primary)]'
                          }`}
                        >
                          <Upload className="w-3.5 h-3.5" />
                          <span>
                            {uploadingScreenshotSubId === s.id
                              ? 'Uploading...'
                              : safeShot
                                ? 'Replace Screenshot'
                                : 'Upload Screenshot'}
                          </span>
                          <input
                            type="file"
                            accept="image/jpeg,image/png,image/webp"
                            className="sr-only"
                            disabled={Boolean(uploadingScreenshotSubId)}
                            onChange={(e) => {
                              const file = e.target.files?.[0];
                              e.target.value = '';
                              if (!file) return;
                              void handleAdminScreenshotUpload(s, file);
                            }}
                          />
                        </label>

                        {s.archived !== true ? (
                          <>
                            {s.status !== 'verified' &&
                              s.status !== 'active' &&
                              s.revocationStatus !== 'revoked' && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setRejectionReason('');
                                    setPendingDecision({ subscription: s, approve: true });
                                  }}
                                  className="px-3.5 py-2 bg-emerald-700 hover:bg-emerald-600 text-white font-semibold rounded-lg inline-flex items-center gap-1.5"
                                >
                                  <Check className="w-3.5 h-3.5" />
                                  <span>Approve</span>
                                </button>
                              )}

                            {s.status === 'pending_verification' && (
                              <button
                                type="button"
                                onClick={() => {
                                  setRejectionReason('');
                                  setPendingDecision({ subscription: s, approve: false });
                                }}
                                className="px-3.5 py-2 border border-rose-200 dark:border-rose-800/70 text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/40 font-semibold rounded-lg inline-flex items-center gap-1.5"
                              >
                                <X className="w-3.5 h-3.5" />
                                <span>Reject</span>
                              </button>
                            )}

                            {(s.status === 'verified' || s.status === 'active') && (
                              <button
                                type="button"
                                onClick={() => {
                                  setRevokeReason('');
                                  setPendingRevoke(s);
                                }}
                                className="px-3.5 py-2 border border-rose-300 dark:border-rose-800/80 text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/40 font-semibold rounded-lg inline-flex items-center gap-1.5"
                              >
                                <UserX className="w-3.5 h-3.5" />
                                <span>Revoke Membership</span>
                              </button>
                            )}

                            {s.status !== 'pending_verification' && (
                              <button
                                type="button"
                                aria-label={`Archive request for ${s.fullName || s.userEmail}`}
                                title="Archive completed request (soft delete — does not revoke active membership)"
                                onClick={() => setPendingArchive(s)}
                                className="p-2 border border-[var(--theme-border)] text-[var(--theme-text-secondary)] hover:text-rose-700 dark:hover:text-rose-300 hover:border-rose-200 dark:hover:border-rose-800/70 hover:bg-rose-50 dark:hover:bg-rose-950/30 rounded-lg inline-flex items-center justify-center transition-colors"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            )}
                          </>
                        ) : (
                          <button
                            type="button"
                            disabled={restoringSubId === s.id}
                            onClick={async () => {
                              setRestoringSubId(s.id);
                              try {
                                await restoreMembershipRequest(s.id);
                                showToast(
                                  `Restored membership request for ${s.fullName || s.userEmail}.`
                                );
                              } catch (err) {
                                showToast(
                                  err instanceof Error
                                    ? err.message
                                    : 'Unable to restore membership request.',
                                  'error'
                                );
                              } finally {
                                setRestoringSubId(null);
                              }
                            }}
                            className="px-3.5 py-2 bg-[var(--theme-button-bg)] text-[var(--theme-button-text)] hover:opacity-90 font-semibold rounded-lg inline-flex items-center gap-1.5 disabled:opacity-60"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                            <span>{restoringSubId === s.id ? 'Restoring...' : 'Restore'}</span>
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            );
          })()}
        </div>
      )}

      {/* TAB 3: LESSONS & LEVELS */}
      {tab === 'lessons' && isAdmin && (
        <div className="space-y-8">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
          <div className="lg:col-span-7 bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-4 sm:p-6 space-y-5">
            <h2 className="text-lg font-semibold text-[var(--theme-text-primary)]">
              Create / Edit Lesson & Exercises
            </h2>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <select
                value={lessonForm.module}
                onChange={(e) =>
                  setLessonForm({ ...lessonForm, module: e.target.value as SkillModule })
                }
                className="px-3 py-2 text-sm bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg"
              >
                <option value="listening">Listening</option>
                <option value="reading">Reading</option>
                <option value="speaking">Speaking</option>
                <option value="writing">Writing</option>
                <option value="grammar">Grammar</option>
              </select>

              <select
                value={lessonForm.levelId}
                onChange={(e) => {
                  const lvl = levels.find((l) => l.id === e.target.value);
                  setLessonForm({
                    ...lessonForm,
                    levelId: e.target.value,
                    levelName: lvl?.name || 'Intermediate',
                  });
                }}
                className="px-3 py-2 text-sm bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg"
              >
                {levels.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
              </select>

              <input
                type="number"
                placeholder="Minutes"
                value={lessonForm.durationMinutes}
                onChange={(e) =>
                  setLessonForm({ ...lessonForm, durationMinutes: Number(e.target.value) })
                }
                className="px-3 py-2 text-sm bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg"
              />
            </div>

            <input
              type="text"
              placeholder="Lesson Title"
              value={lessonForm.title}
              onChange={(e) => setLessonForm({ ...lessonForm, title: e.target.value })}
              className="w-full px-3 py-2 text-sm bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg"
            />
            <textarea
              rows={2}
              placeholder="Lesson Summary..."
              value={lessonForm.summary}
              onChange={(e) => setLessonForm({ ...lessonForm, summary: e.target.value })}
              className="w-full px-3 py-2 text-sm bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg"
            />

            {/* Media attachments (stored privately under lesson-media) */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div>
                <label className="block font-semibold text-[var(--theme-text-primary)] mb-1">
                  Audio URL / Private Upload
                </label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={lessonForm.audioUrl || ''}
                    onChange={(e) => setLessonForm({ ...lessonForm, audioUrl: e.target.value })}
                    placeholder="r2://... or /api/private/..."
                    className="flex-1 px-2.5 py-1.5 bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg min-w-0"
                  />
                  <label className="px-2.5 py-1.5 bg-[var(--theme-hover-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg cursor-pointer font-semibold shrink-0">
                    Upload
                    <input
                      type="file"
                      accept="audio/*"
                      onChange={(e) =>
                        handleUploadAsset(
                          e,
                          (url) => setLessonForm((prev) => ({ ...prev, audioUrl: url })),
                          'lesson-media'
                        )
                      }
                      className="hidden"
                    />
                  </label>
                </div>
              </div>
              <div>
                <label className="block font-semibold text-[var(--theme-text-primary)] mb-1">
                  Video URL (YouTube link or Private Upload)
                </label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={lessonForm.videoUrl || ''}
                    onChange={(e) => setLessonForm({ ...lessonForm, videoUrl: e.target.value })}
                    placeholder="https://www.youtube.com/watch?v=... or r2://..."
                    className="flex-1 px-2.5 py-1.5 bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg min-w-0"
                  />
                  <label className="px-2.5 py-1.5 bg-[var(--theme-hover-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg cursor-pointer font-semibold shrink-0">
                    Upload
                    <input
                      type="file"
                      accept="video/*"
                      onChange={(e) =>
                        handleUploadAsset(
                          e,
                          (url) => setLessonForm((prev) => ({ ...prev, videoUrl: url })),
                          'lesson-media'
                        )
                      }
                      className="hidden"
                    />
                  </label>
                </div>
                {(() => {
                  const parsed = parseVideoSource(lessonForm.videoUrl);
                  if (parsed.kind === 'youtube') {
                    return (
                      <div className="mt-2 space-y-2">
                        <div className="text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                          YouTube video detected (ID: {parsed.videoId})
                        </div>
                        <LessonVideoPlayer
                          url={lessonForm.videoUrl}
                          title={lessonForm.title || 'Lesson video preview'}
                          compact
                        />
                      </div>
                    );
                  }
                  if (parsed.kind === 'youtube_invalid' || parsed.kind === 'unsupported') {
                    return (
                      <div className="mt-2">
                        <LessonVideoPlayer url={lessonForm.videoUrl} compact />
                      </div>
                    );
                  }
                  return null;
                })()}
              </div>
            </div>

            {/* Downloadable PDF / Worksheet Upload */}
            <div className="p-3 rounded-xl bg-[var(--theme-hover-bg)] border border-[var(--theme-border)] space-y-2 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-[var(--theme-text-primary)]">
                  Protected Downloadable Worksheets / PDFs ({lessonForm.downloadableDocs?.length || 0})
                </span>
                <label className="px-2.5 py-1.5 bg-[var(--theme-card-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] hover:bg-[var(--theme-hover-bg)] rounded-lg cursor-pointer font-semibold inline-flex items-center gap-1.5">
                  <FileText className="w-3.5 h-3.5" />
                  <span>Upload PDF / Worksheet</span>
                  <input
                    type="file"
                    accept=".pdf,.doc,.docx,.txt"
                    onChange={(e) =>
                      handleUploadAsset(
                        e,
                        (url, fileName) =>
                          setLessonForm((prev) => ({
                            ...prev,
                            downloadableDocs: [
                              ...(prev.downloadableDocs || []),
                              {
                                title: fileName,
                                url,
                                fileType: (fileName.split('.').pop() || 'PDF').toUpperCase(),
                              },
                            ],
                          })),
                        'lesson-media'
                      )
                    }
                    className="hidden"
                  />
                </label>
              </div>
              {lessonForm.downloadableDocs && lessonForm.downloadableDocs.length > 0 && (
                <div className="space-y-1">
                  {lessonForm.downloadableDocs.map((docItem, idx) => (
                    <div
                      key={idx}
                      className="flex items-center justify-between gap-2 bg-[var(--theme-card-bg)] px-2.5 py-1.5 rounded-lg border border-[var(--theme-border)]"
                    >
                      <span className="truncate text-[var(--theme-text-primary)] font-medium">{docItem.title}</span>
                      <button
                        type="button"
                        onClick={() =>
                          setLessonForm((prev) => ({
                            ...prev,
                            downloadableDocs: (prev.downloadableDocs || []).filter(
                              (_, i) => i !== idx
                            ),
                          }))
                        }
                        className="text-rose-600 dark:text-rose-400 text-[11px] font-semibold shrink-0"
                      >
                        Remove
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Module-specific primary content */}
            {lessonForm.module === 'listening' && (
              <textarea
                rows={4}
                placeholder="Listening Transcript..."
                value={lessonForm.contentBlocks.transcript || ''}
                onChange={(e) =>
                  setLessonForm({
                    ...lessonForm,
                    contentBlocks: { ...lessonForm.contentBlocks, transcript: e.target.value },
                  })
                }
                className="w-full px-3 py-2 text-sm bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg"
              />
            )}
            {lessonForm.module === 'reading' && (
              <textarea
                rows={5}
                placeholder="Reading Passage..."
                value={lessonForm.contentBlocks.passage || ''}
                onChange={(e) =>
                  setLessonForm({
                    ...lessonForm,
                    contentBlocks: { ...lessonForm.contentBlocks, passage: e.target.value },
                  })
                }
                className="w-full px-3 py-2 text-sm bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg"
              />
            )}
            {lessonForm.module === 'speaking' && (
              <textarea
                rows={3}
                placeholder="Speaking Assignment Prompt..."
                value={lessonForm.contentBlocks.speakingPrompt || ''}
                onChange={(e) =>
                  setLessonForm({
                    ...lessonForm,
                    contentBlocks: { ...lessonForm.contentBlocks, speakingPrompt: e.target.value },
                  })
                }
                className="w-full px-3 py-2 text-sm bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg"
              />
            )}
            {lessonForm.module === 'writing' && (
              <div className="space-y-3">
                <textarea
                  rows={3}
                  placeholder="Writing Assignment Prompt..."
                  value={lessonForm.contentBlocks.writingPrompt || ''}
                  onChange={(e) =>
                    setLessonForm({
                      ...lessonForm,
                      contentBlocks: { ...lessonForm.contentBlocks, writingPrompt: e.target.value },
                    })
                  }
                  className="w-full px-3 py-2 text-sm bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg"
                />
                <textarea
                  rows={4}
                  placeholder="Sample Essay / Model Response..."
                  value={lessonForm.contentBlocks.sampleEssay || ''}
                  onChange={(e) =>
                    setLessonForm({
                      ...lessonForm,
                      contentBlocks: { ...lessonForm.contentBlocks, sampleEssay: e.target.value },
                    })
                  }
                  className="w-full px-3 py-2 text-sm bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg"
                />
              </div>
            )}
            {lessonForm.module === 'grammar' && (
              <textarea
                rows={4}
                placeholder="Grammar Rule Explanation..."
                value={lessonForm.contentBlocks.grammarExplanation || ''}
                onChange={(e) =>
                  setLessonForm({
                    ...lessonForm,
                    contentBlocks: {
                      ...lessonForm.contentBlocks,
                      grammarExplanation: e.target.value,
                    },
                  })
                }
                className="w-full px-3 py-2 text-sm bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg"
              />
            )}

            {/* Add Exercise Question */}
            <div className="border-t border-[var(--theme-border)] pt-4 space-y-3">
              <div className="text-xs font-semibold text-[var(--theme-text-primary)]">
                Quiz Questions ({lessonForm.exercises.length})
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <select
                  value={newExercise.type}
                  onChange={(e) =>
                    setNewExercise({
                      ...newExercise,
                      type: e.target.value as ExerciseQuestion['type'],
                    })
                  }
                  className="px-2.5 py-1.5 text-xs bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg"
                >
                  <option value="multiple_choice">Multiple Choice</option>
                  <option value="true_false">True / False</option>
                  <option value="fill_blank">Fill in the Blank</option>
                </select>
                <input
                  type="text"
                  placeholder="Correct Answer"
                  value={newExercise.correctAnswer}
                  onChange={(e) =>
                    setNewExercise({ ...newExercise, correctAnswer: e.target.value })
                  }
                  className="px-2.5 py-1.5 text-xs bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg"
                />
              </div>
              <input
                type="text"
                placeholder="Question Prompt..."
                value={newExercise.prompt}
                onChange={(e) => setNewExercise({ ...newExercise, prompt: e.target.value })}
                className="w-full px-2.5 py-1.5 text-xs bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg"
              />
              {newExercise.type === 'multiple_choice' && (
                <div className="grid grid-cols-2 gap-2">
                  {(newExercise.options || ['', '', '', '']).map((opt, idx) => (
                    <input
                      key={idx}
                      type="text"
                      placeholder={`Option ${idx + 1}`}
                      value={opt}
                      onChange={(e) => {
                        const copy = [...(newExercise.options || ['', '', '', ''])];
                        copy[idx] = e.target.value;
                        setNewExercise({ ...newExercise, options: copy });
                      }}
                      className="px-2.5 py-1.5 text-xs bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg"
                    />
                  ))}
                </div>
              )}
              <button
                type="button"
                onClick={() => {
                  if (!newExercise.prompt.trim() || !newExercise.correctAnswer.trim()) return;
                  const opts =
                    newExercise.type === 'true_false'
                      ? ['True', 'False']
                      : newExercise.type === 'multiple_choice'
                        ? (newExercise.options || []).filter(Boolean)
                        : undefined;
                  setLessonForm((prev) => ({
                    ...prev,
                    exercises: [
                      ...prev.exercises,
                      { ...newExercise, id: `q_${Date.now()}`, options: opts },
                    ],
                  }));
                  setNewExercise({
                    id: 'q',
                    type: 'multiple_choice',
                    prompt: '',
                    options: ['', '', '', ''],
                    correctAnswer: '',
                    explanation: '',
                  });
                }}
                className="px-3 py-1.5 text-xs font-semibold text-[var(--theme-text-primary)] border border-[var(--theme-border)] hover:bg-[var(--theme-hover-bg)] rounded-lg inline-flex items-center gap-1"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add Question to Lesson</span>
              </button>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-[var(--theme-border)]">
              <div className="flex flex-wrap items-center gap-4 text-xs text-[var(--theme-text-primary)]">
                <label className="inline-flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={lessonForm.isPublished}
                    onChange={(e) =>
                      setLessonForm({ ...lessonForm, isPublished: e.target.checked })
                    }
                  />
                  <span>Published</span>
                </label>
                <label className="inline-flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={Boolean(lessonForm.isFreePreview)}
                    onChange={(e) =>
                      setLessonForm({ ...lessonForm, isFreePreview: e.target.checked })
                    }
                  />
                  <span>Free Public Preview</span>
                </label>
                <label className="inline-flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={notifyOnLessonSave}
                    onChange={(e) => setNotifyOnLessonSave(e.target.checked)}
                  />
                  <span>Notify students on save</span>
                </label>
              </div>

              <button
                type="button"
                onClick={async () => {
                  if (!lessonForm.title.trim()) return;
                  const id = lessonForm.id || sanitizeId(`lesson_${Date.now()}`);
                  await saveLesson(
                    {
                      ...lessonForm,
                      id,
                      audioUrl: (lessonForm.audioUrl || '').trim(),
                      videoUrl: (lessonForm.videoUrl || '').trim(),
                    },
                    { notifyStudents: notifyOnLessonSave }
                  );
                  setLessonForm({
                    ...lessonForm,
                    id: '',
                    title: '',
                    summary: '',
                    audioUrl: '',
                    videoUrl: '',
                    downloadableDocs: [],
                    contentBlocks: {},
                    exercises: [],
                    isFreePreview: false,
                  });
                  setNotifyOnLessonSave(false);
                  showToast('Lesson saved to Firestore.');
                }}
                className="px-5 py-2.5 bg-[var(--theme-button-bg)] text-[var(--theme-button-text)] text-xs font-semibold rounded-lg hover:opacity-90"
              >
                Save Lesson
              </button>
            </div>
          </div>

          <div className="lg:col-span-5 bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-6 space-y-3">
            <h3 className="text-sm font-semibold text-[var(--theme-text-primary)]">
              All Lessons ({lessons.length})
            </h3>
            <div className="divide-y divide-[var(--theme-border)] max-h-[680px] overflow-y-auto editor-scroll">
              {lessons.map((l) => (
                <div key={l.id} className="py-3 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-[var(--theme-text-primary)] truncate">{l.title}</div>
                    <div className="text-xs text-[var(--theme-text-secondary)] capitalize">
                      {l.module} · {l.levelName} · {l.exercises.length} questions
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => setLessonForm(l)}
                      className="text-xs font-semibold text-[#1D4ED8] dark:text-blue-400"
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      onClick={() => deleteLesson(l.id)}
                      className="text-rose-600 dark:text-rose-400 p-1"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>

          {/* Learning Levels Management */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
            <div className="lg:col-span-5 bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-4 sm:p-6 space-y-4">
              <div className="flex items-center gap-2">
                <GraduationCap className="w-4 h-4 text-[var(--theme-text-primary)]" />
                <h2 className="text-base font-semibold text-[var(--theme-text-primary)]">
                  Create / Edit Learning Level
                </h2>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <input
                  type="text"
                  placeholder="Level Name (e.g. Mastery)"
                  value={levelForm.name}
                  onChange={(e) => setLevelForm({ ...levelForm, name: e.target.value })}
                  className="px-3 py-2 text-sm bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg"
                />
                <input
                  type="text"
                  placeholder="CEFR (e.g. C2)"
                  value={levelForm.cefrCode}
                  onChange={(e) => setLevelForm({ ...levelForm, cefrCode: e.target.value })}
                  className="px-3 py-2 text-sm bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg"
                />
              </div>
              <input
                type="number"
                placeholder="Order"
                value={levelForm.order}
                onChange={(e) => setLevelForm({ ...levelForm, order: Number(e.target.value) })}
                className="w-full px-3 py-2 text-sm bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg"
              />
              <textarea
                rows={2}
                placeholder="Level description..."
                value={levelForm.description}
                onChange={(e) => setLevelForm({ ...levelForm, description: e.target.value })}
                className="w-full px-3 py-2 text-sm bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg"
              />
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={async () => {
                    if (!levelForm.name.trim()) return;
                    const id =
                      levelForm.id ||
                      sanitizeId(`level_${levelForm.name.toLowerCase()}_${Date.now()}`);
                    await saveLevel({ ...levelForm, id });
                    setLevelForm({
                      id: '',
                      name: '',
                      cefrCode: '',
                      order: levels.length + 1,
                      description: '',
                      isPublished: true,
                    });
                    showToast('Learning level saved.');
                  }}
                  className="px-4 py-2 bg-[var(--theme-button-bg)] text-[var(--theme-button-text)] text-xs font-semibold rounded-lg hover:opacity-90"
                >
                  Save Level
                </button>
                {levelForm.id && (
                  <button
                    type="button"
                    onClick={() =>
                      setLevelForm({
                        id: '',
                        name: '',
                        cefrCode: '',
                        order: levels.length + 1,
                        description: '',
                        isPublished: true,
                      })
                    }
                    className="px-3 py-2 text-xs text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg hover:bg-[var(--theme-hover-bg)]"
                  >
                    Cancel
                  </button>
                )}
              </div>
            </div>

            <div className="lg:col-span-7 bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-4 sm:p-6 space-y-3">
              <h3 className="text-sm font-semibold text-[var(--theme-text-primary)]">
                Active Levels ({levels.length})
              </h3>
              <div className="divide-y divide-[var(--theme-border)]">
                {levels.map((lvl) => (
                  <div key={lvl.id} className="py-2.5 flex items-center justify-between gap-2">
                    <div>
                      <div className="text-sm font-semibold text-[var(--theme-text-primary)]">
                        {lvl.name} ({lvl.cefrCode})
                      </div>
                      <div className="text-xs text-[var(--theme-text-secondary)] line-clamp-1">{lvl.description}</div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => setLevelForm(lvl)}
                        className="text-xs font-semibold text-[#1D4ED8] dark:text-blue-400"
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => deleteLevel(lvl.id)}
                        className="text-rose-600 dark:text-rose-400 p-1"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: WRITING REVIEW */}
      {tab === 'writing' && (
        <div className="space-y-4">
          <AdminWritingAiQueuePanel />
          {writingTgStatus && (
            <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 rounded-xl bg-[var(--theme-card-bg)] border border-[var(--theme-border)] text-xs">
              <div className="flex items-center gap-2 text-[var(--theme-text-secondary)]">
                <Send className="w-3.5 h-3.5 shrink-0" />
                <span className="font-semibold text-[var(--theme-text-primary)]">
                  Writing Telegram Group:
                </span>
                {writingTgStatus.configured ? (
                  <span className="text-emerald-700 dark:text-emerald-400 font-medium">
                    Connected (dedicated group)
                  </span>
                ) : (
                  <span className="text-amber-700 dark:text-amber-400 font-medium">
                    {writingTgStatus.configError || 'TELEGRAM_WRITING_GROUP_ID not configured'}
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() => void loadWritingTelegramOverview()}
                className="inline-flex items-center gap-1 text-[var(--theme-text-secondary)] hover:text-[var(--theme-text-primary)] font-medium"
              >
                <RefreshCw className="w-3 h-3" />
                Refresh
              </button>
            </div>
          )}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
            <div className="lg:col-span-5 bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-4 sm:p-6 space-y-3">
              <h2 className="text-lg font-semibold text-[var(--theme-text-primary)]">
                Student Writing Submissions ({allSubmissions.length})
              </h2>
              {allSubmissions.length === 0 ? (
                <p className="text-sm text-[var(--theme-text-secondary)]">No student writing assignments submitted yet.</p>
              ) : (
                <div className="divide-y divide-[var(--theme-border)]">
                  {allSubmissions.map((sub) => {
                    const tgLog = writingTgLogs[sub.id];
                    return (
                      <button
                        key={sub.id}
                        type="button"
                        onClick={() => {
                          setActiveSub(sub);
                          setWritingTgActionMsg(null);
                          setTeacherFeedback(sub.teacherFeedback || '');
                          setRubric(
                            sub.rubricScores || {
                              taskAchievement: 20,
                              coherence: 20,
                              lexicalResource: 20,
                              grammar: 20,
                            }
                          );
                          setReviewStatus(sub.status === 'needs_revision' ? 'needs_revision' : 'reviewed');
                        }}
                        className={`w-full text-left py-3 px-3 rounded-lg transition-colors ${
                          activeSub?.id === sub.id ? 'bg-[var(--theme-hover-bg)]' : 'hover:bg-[var(--theme-hover-bg)]/60'
                        }`}
                      >
                        <div className="flex items-center justify-between text-xs mb-1 gap-2">
                          <span className="font-semibold text-[var(--theme-text-primary)] truncate">{sub.studentName}</span>
                          <span className="capitalize font-mono-tabular text-amber-700 dark:text-amber-300 shrink-0">
                            {sub.status.replace('_', ' ')}
                          </span>
                        </div>
                        <div className="text-xs text-[var(--theme-text-secondary)] truncate">{sub.lessonTitle}</div>
                        <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--theme-text-secondary)] opacity-80 font-mono-tabular">
                          <span>{sub.wordCount} words</span>
                          {tgLog && (
                            <span
                              className={
                                tgLog.status === 'sent'
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : tgLog.status === 'partial'
                                    ? 'text-amber-700 dark:text-amber-400'
                                    : 'text-red-600 dark:text-red-400'
                              }
                            >
                              TG: {tgLog.status}
                            </span>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="lg:col-span-7 bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-4 sm:p-6 space-y-5">
              {!activeSub ? (
                <p className="text-sm text-[var(--theme-text-secondary)]">
                  Select a student writing submission on the left to review, score across the four rubric criteria, and post feedback.
                </p>
              ) : (
                <>
                  <div className="border-b border-[var(--theme-border)] pb-3 flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <div className="text-xs text-[var(--theme-text-secondary)]">
                        {activeSub.studentName} ({activeSub.studentEmail}) · {activeSub.wordCount} words
                      </div>
                      <h3 className="text-lg font-semibold text-[var(--theme-text-primary)] mt-1">
                        {activeSub.lessonTitle}
                      </h3>
                    </div>
                    {activeSub.status !== 'draft' && (() => {
                      const activeTgLog = writingTgLogs[activeSub.id];
                      const needsRetry = !activeTgLog || activeTgLog.status !== 'sent';
                      return (
                        <div className="flex flex-col items-end gap-1">
                          <div className="flex items-center gap-2 text-xs">
                            {activeTgLog && (
                              <span
                                className={`font-medium capitalize ${
                                  activeTgLog.status === 'sent'
                                    ? 'text-emerald-700 dark:text-emerald-400'
                                    : activeTgLog.status === 'partial'
                                      ? 'text-amber-700 dark:text-amber-400'
                                      : 'text-red-600 dark:text-red-400'
                                }`}
                              >
                                Telegram: {activeTgLog.status}
                              </span>
                            )}
                            {needsRetry && (
                              <button
                                type="button"
                                disabled={retryingWritingTgId === activeSub.id}
                                onClick={() => void handleRetryWritingTelegram(activeSub.id)}
                                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-[var(--theme-border)] bg-[var(--theme-hover-bg)] text-[var(--theme-text-primary)] hover:opacity-90 disabled:opacity-50 font-semibold"
                              >
                                <Send className="w-3 h-3" />
                                {retryingWritingTgId === activeSub.id
                                  ? 'Sending...'
                                  : activeTgLog?.status === 'partial'
                                    ? 'Retry Attachment'
                                    : 'Retry Telegram'}
                              </button>
                            )}
                          </div>
                          {writingTgActionMsg && (
                            <span
                              className={`text-[11px] ${
                                writingTgActionMsg.type === 'ok'
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : 'text-red-600 dark:text-red-400'
                              }`}
                            >
                              {writingTgActionMsg.text}
                            </span>
                          )}
                          {!writingTgActionMsg && (activeTgLog?.attachmentError || activeTgLog?.lastError) && activeTgLog.status !== 'sent' && (
                            <span className="text-[11px] text-amber-700 dark:text-amber-400 max-w-xs text-right">
                              {activeTgLog.attachmentError || activeTgLog.lastError}
                            </span>
                          )}
                        </div>
                      );
                    })()}
                  </div>

                  <div className="p-4 bg-[var(--theme-hover-bg)] border border-[var(--theme-border)] rounded-xl text-sm text-[var(--theme-text-primary)] whitespace-pre-line leading-relaxed max-h-64 overflow-y-auto">
                    {activeSub.content}
                  </div>

                {activeSub.attachmentUrl && (
                  <button
                    type="button"
                    onClick={() =>
                      openProtectedImageOrFile(
                        activeSub.attachmentUrl || '',
                        activeSub.attachmentFilename ||
                          `Writing Attachment - ${activeSub.studentName}`,
                        true
                      )
                    }
                    className="inline-flex items-center gap-2 text-xs font-semibold text-[#1D4ED8] dark:text-blue-400 hover:underline"
                  >
                    <span>
                      Open / Download Student Attachment
                      {activeSub.attachmentFilename ? `: ${activeSub.attachmentFilename}` : ''}
                    </span>
                    {typeof activeSub.attachmentSizeBytes === 'number' &&
                      activeSub.attachmentSizeBytes > 0 && (
                        <span className="font-mono-tabular text-[var(--theme-text-secondary)] font-normal">
                          ({Math.max(1, Math.round(activeSub.attachmentSizeBytes / 1024))} KB)
                        </span>
                      )}
                  </button>
                )}

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                  {(
                    [
                      { key: 'taskAchievement', label: 'Task Achievement' },
                      { key: 'coherence', label: 'Coherence' },
                      { key: 'lexicalResource', label: 'Lexical Resource' },
                      { key: 'grammar', label: 'Grammar' },
                    ] as const
                  ).map((crit) => (
                    <div key={crit.key} className="p-3 rounded-lg bg-[var(--theme-hover-bg)] border border-[var(--theme-border)]">
                      <label className="block font-semibold text-[var(--theme-text-primary)] mb-1">
                        {crit.label}: {rubric[crit.key]}/25
                      </label>
                      <input
                        type="range"
                        min={0}
                        max={25}
                        value={rubric[crit.key]}
                        onChange={(e) =>
                          setRubric({ ...rubric, [crit.key]: Number(e.target.value) })
                        }
                        className="w-full"
                      />
                    </div>
                  ))}
                </div>

                <div className="flex items-center justify-between text-sm font-semibold text-[var(--theme-text-primary)]">
                  <span>Total Score</span>
                  <span className="font-mono-tabular text-xl">
                    {rubric.taskAchievement +
                      rubric.coherence +
                      rubric.lexicalResource +
                      rubric.grammar}
                    /100
                  </span>
                </div>

                <textarea
                  rows={4}
                  value={teacherFeedback}
                  onChange={(e) => setTeacherFeedback(e.target.value)}
                  placeholder="Write constructive feedback on structure, vocabulary, and grammar..."
                  className="w-full p-3 text-sm bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-xl"
                />

                <div className="flex flex-wrap items-center justify-between gap-3">
                  <select
                    value={reviewStatus}
                    onChange={(e) =>
                      setReviewStatus(e.target.value as 'reviewed' | 'needs_revision')
                    }
                    className="px-3 py-2 text-xs font-semibold bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg"
                  >
                    <option value="reviewed">Mark as Reviewed</option>
                    <option value="needs_revision">Request Revision</option>
                  </select>

                  <button
                    type="button"
                    onClick={async () => {
                      const total =
                        rubric.taskAchievement +
                        rubric.coherence +
                        rubric.lexicalResource +
                        rubric.grammar;
                      try {
                        const result = await reviewWritingSubmission(activeSub.id, {
                          teacherFeedback,
                          overallScore: total,
                          rubricScores: rubric,
                          status: reviewStatus,
                        });
                        const notify = result?.notification;
                        if (notify?.inAppCreated && (notify.pushSentCount || 0) > 0) {
                          showToast('Feedback published. Student notified (in-app + push).');
                        } else if (notify?.alreadySent) {
                          showToast('Feedback updated. Notification was already sent for this review.');
                        } else if (notify?.inAppCreated) {
                          showToast('Feedback published and student notified in-app.');
                        } else {
                          showToast('Feedback published to student portal.');
                        }
                      } catch (err) {
                        showToast(
                          err instanceof Error ? err.message : 'Unable to save teacher feedback.'
                        );
                      }
                    }}
                    className="px-5 py-2.5 bg-[var(--theme-button-bg)] text-[var(--theme-button-text)] text-xs font-semibold rounded-lg hover:opacity-90"
                  >
                    Publish Teacher Feedback
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
        </div>
      )}

      {/* TAB 5: MEDIA LIBRARY */}
      {tab === 'media' && isAdmin && (
        <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-4 sm:p-6 space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="text-lg font-semibold text-[var(--theme-text-primary)]">Media Library</h2>
              <p className="text-xs text-[var(--theme-text-secondary)]">
                Upload images, audio lessons, video clips, and PDF worksheets for use across courses and the Visual Website Editor.
              </p>
            </div>
            <label className="px-4 py-2.5 bg-[var(--theme-button-bg)] text-[var(--theme-button-text)] text-xs font-semibold rounded-lg inline-flex items-center gap-2 cursor-pointer hover:opacity-90">
              <Upload className="w-4 h-4" />
              <span>{uploading ? 'Uploading...' : 'Upload File'}</span>
              <input
                type="file"
                accept="image/*,audio/*,video/*,.pdf,.doc,.docx,.txt"
                onChange={(e) => handleUploadAsset(e)}
                className="hidden"
              />
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
            {mediaItems.map((m) => (
              <div key={m.id} className="border border-[var(--theme-border)] bg-[var(--theme-card-bg)] rounded-xl overflow-hidden flex flex-col">
                <div className="h-36 bg-[var(--theme-hover-bg)] flex items-center justify-center overflow-hidden">
                  {m.category === 'image' ? (
                    <img
                      src={sanitizeDisplayUrl(m.url)}
                      alt={m.name}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <span className="text-xs font-mono-tabular uppercase text-[var(--theme-text-secondary)]">
                      {m.category}
                    </span>
                  )}
                </div>
                <div className="p-3 space-y-2 flex-1 flex flex-col justify-between">
                  <div>
                    <div className="text-xs font-semibold text-[var(--theme-text-primary)] truncate">{m.name}</div>
                    <div className="text-[11px] text-[var(--theme-text-secondary)] truncate font-mono-tabular">
                      {m.url}
                    </div>
                  </div>
                  <div className="flex items-center justify-between pt-2 border-t border-[var(--theme-border)]">
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard?.writeText(m.url);
                        showToast('Copied asset URL.');
                      }}
                      className="text-xs font-semibold text-[#1D4ED8] dark:text-blue-400"
                    >
                      Copy URL
                    </button>
                    <button
                      type="button"
                      onClick={() => deleteMediaItem(m.id)}
                      className="text-rose-600 dark:text-rose-400 p-1"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* TAB 6: STUDENTS & ROLES */}
      {tab === 'students' && isAdmin && (() => {
        const getUserPlanValue = (u: UserProfile) => {
          if (u.membershipTier === 'free' || u.membershipStatus !== 'approved') {
            return 'free';
          }
          if (u.activePlanId && membershipPlans.some((p) => p.id === u.activePlanId)) {
            return `plan:${u.activePlanId}`;
          }
          const byTier =
            membershipPlans.find((p) => p.tierKey === u.membershipTier) ||
            (u.membershipTier === 'lifetime'
              ? membershipPlans.find((p) => p.id === 'plan_lifetime')
              : u.membershipTier === 'pro'
                ? membershipPlans.find((p) => p.id === 'plan_standard')
                : membershipPlans.find((p) => p.id === 'plan_starter'));
          return byTier ? `plan:${byTier.id}` : 'free';
        };

        const handleUserPlanChange = (u: UserProfile, val: string) => {
          if (val === 'free') {
            updateUserRoleAndTier(u.uid, u.role, 'free', {
              planId: '',
              planName: '',
              durationDays: 0,
              allowedModules: [],
            });
            return;
          }
          const planId = val.replace(/^plan:/, '');
          const chosen = membershipPlans.find((p) => p.id === planId);
          if (!chosen) return;
          const mappedTier: MembershipTier =
            chosen.tierKey ||
            (chosen.id === 'plan_lifetime'
              ? 'lifetime'
              : chosen.id === 'plan_standard'
                ? 'pro'
                : 'plus');
          updateUserRoleAndTier(u.uid, u.role, mappedTier, {
            planId: chosen.id,
            planName: chosen.name,
            durationDays: chosen.durationDays ?? 0,
            allowedModules: chosen.allowedModules,
          });
        };

        const formatExpiryMeta = (u: UserProfile) => {
          if (u.membershipTier === 'free' || u.membershipStatus !== 'approved') {
            return u.membershipStatus === 'pending' ? 'Pending approval' : 'Free';
          }
          const ms = resolveEffectiveExpiryMs(u);
          if (ms !== null) {
            const dateLabel = new Date(ms).toLocaleDateString();
            return ms <= Date.now()
              ? `Expired (${dateLabel})`
              : `Until ${dateLabel}`;
          }
          if (u.membershipExpiresAt) {
            return `Until ${u.membershipExpiresAt}`;
          }
          return 'Lifetime';
        };

        return (
        <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-4 sm:p-6 space-y-4">
          <h2 className="text-lg font-semibold text-[var(--theme-text-primary)]">
            Users, Students & Role Permissions ({allUsers.length})
          </h2>

          {/* Mobile card view */}
          <div className="space-y-3 md:hidden">
            {allUsers.map((u) => (
              <div key={u.uid} className="p-4 rounded-xl border border-[var(--theme-border)] space-y-3 text-xs">
                <div>
                  <div className="text-sm font-semibold text-[var(--theme-text-primary)]">{u.displayName}</div>
                  <div className="text-[var(--theme-text-secondary)] break-all">{u.email}</div>
                  <div className="text-[var(--theme-text-secondary)] opacity-80 mt-0.5">
                    Level: {u.currentLevel || 'Beginner'} · {formatExpiryMeta(u)}
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-[11px] text-[var(--theme-text-secondary)] mb-1">Membership</label>
                    <select
                      value={getUserPlanValue(u)}
                      onChange={(e) => handleUserPlanChange(u, e.target.value)}
                      className="w-full px-2 py-2 text-xs border border-[var(--theme-border)] rounded-lg bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)]"
                    >
                      <option value="free">Free</option>
                      {membershipPlans.map((p) => (
                        <option key={p.id} value={`plan:${p.id}`}>
                          {p.name} ({(p.durationDays ?? 0) === 0 ? 'Lifetime' : `${p.durationDays}d`})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] text-[var(--theme-text-secondary)] mb-1">Role</label>
                    {u.uid === firebaseUser.uid && isAdmin ? (
                      <div className="px-2.5 py-2 text-xs font-semibold bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800 rounded-lg">
                        Primary Admin
                      </div>
                    ) : (
                      <select
                        value={u.role === 'teacher' ? 'teacher' : 'student'}
                        onChange={(e) =>
                          updateUserRoleAndTier(
                            u.uid,
                            e.target.value as UserRole,
                            u.membershipTier,
                            { roleOnly: true }
                          )
                        }
                        className="w-full px-2 py-2 text-xs border border-[var(--theme-border)] rounded-lg bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)]"
                      >
                        <option value="student">Student</option>
                        <option value="teacher">Teacher (Reviewer)</option>
                      </select>
                    )}
                  </div>
                </div>
                <div className="pt-1 flex justify-end">
                  <button
                    type="button"
                    onClick={() => setSelectedDevicesUser(u)}
                    className="min-h-[36px] px-3 py-1.5 rounded-lg border border-[var(--theme-border)] hover:bg-[var(--theme-hover-bg)] text-xs font-semibold text-[var(--theme-text-primary)] inline-flex items-center gap-1.5"
                  >
                    <Smartphone className="w-3.5 h-3.5" />
                    <span>Devices</span>
                  </button>
                </div>
              </div>
            ))}
          </div>

          {/* Desktop/Tablet table view */}
          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-left text-sm min-w-[740px]">
              <thead className="border-b border-[var(--theme-border)] text-xs text-[var(--theme-text-secondary)]">
                <tr>
                  <th className="py-2.5 pr-4">Name</th>
                  <th className="py-2.5 pr-4">Email</th>
                  <th className="py-2.5 pr-4">Level</th>
                  <th className="py-2.5 pr-4">Membership Plan</th>
                  <th className="py-2.5 pr-4">Role</th>
                  <th className="py-2.5 text-right">Devices</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--theme-border)]">
                {allUsers.map((u) => (
                  <tr key={u.uid}>
                    <td className="py-3 pr-4 font-semibold text-[var(--theme-text-primary)]">{u.displayName}</td>
                    <td className="py-3 pr-4 text-[var(--theme-text-secondary)]">{u.email}</td>
                    <td className="py-3 pr-4 text-[var(--theme-text-secondary)]">{u.currentLevel || 'Beginner'}</td>
                    <td className="py-3 pr-4 space-y-1">
                      <select
                        value={getUserPlanValue(u)}
                        onChange={(e) => handleUserPlanChange(u, e.target.value)}
                        className="px-2.5 py-1.5 text-xs border border-[var(--theme-border)] rounded-lg bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)]"
                      >
                        <option value="free">Free</option>
                        {membershipPlans.map((p) => (
                          <option key={p.id} value={`plan:${p.id}`}>
                            {p.name} ({(p.durationDays ?? 0) === 0 ? 'Lifetime' : `${p.durationDays}d`})
                          </option>
                        ))}
                      </select>
                      <div className="text-[11px] text-[var(--theme-text-secondary)]">
                        {formatExpiryMeta(u)}
                      </div>
                    </td>
                    <td className="py-3 pr-4">
                      {u.uid === firebaseUser.uid && isAdmin ? (
                        <span className="inline-block px-2.5 py-1 text-xs font-semibold bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800 rounded-lg">
                          Primary Admin
                        </span>
                      ) : (
                        <select
                          value={u.role === 'teacher' ? 'teacher' : 'student'}
                          onChange={(e) =>
                            updateUserRoleAndTier(
                              u.uid,
                              e.target.value as UserRole,
                              u.membershipTier,
                              { roleOnly: true }
                            )
                          }
                          className="px-2.5 py-1.5 text-xs border border-[var(--theme-border)] rounded-lg bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)]"
                        >
                          <option value="student">Student</option>
                          <option value="teacher">Teacher (Reviewer)</option>
                        </select>
                      )}
                    </td>
                    <td className="py-3 text-right">
                      <button
                        type="button"
                        onClick={() => setSelectedDevicesUser(u)}
                        className="min-h-[34px] px-3 py-1.5 rounded-lg border border-[var(--theme-border)] hover:bg-[var(--theme-hover-bg)] text-xs font-semibold text-[var(--theme-text-primary)] inline-flex items-center gap-1.5"
                      >
                        <Smartphone className="w-3.5 h-3.5" />
                        <span>Devices</span>
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <AdminStudentDevicesModal
            student={selectedDevicesUser}
            onClose={() => setSelectedDevicesUser(null)}
            onToast={showToast}
          />
        </div>
        );
      })()}

      {/* TAB 7: MEMBERSHIP PLANS & INBOX */}
      {tab === 'memberships' && isAdmin && activeEditorPlan && (
        <div className="space-y-8">
          <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-4 sm:p-6 space-y-5">
            <div>
              <h2 className="text-lg font-semibold text-[var(--theme-text-primary)]">
                Membership Plans &amp; Card Visuals ({membershipPlans.length} Plans)
              </h2>
              <p className="text-xs text-[var(--theme-text-secondary)] mt-0.5">
                Configure up to 3 membership plans shown on the Membership page and Homepage. Adjust pricing, duration, included skill modules, visibility, and custom card images.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              {membershipPlans.map((p) => {
                const isSelected = p.id === activeEditorPlan.id;
                const isEnabled = p.isPublished !== false;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => setSelectedPlanId(p.id)}
                    className={`p-3.5 rounded-xl border text-left transition-all space-y-1 ${
                      isSelected
                        ? 'border-[var(--theme-accent)] bg-[var(--theme-hover-bg)] ring-2 ring-[var(--theme-accent)]/25'
                        : 'border-[var(--theme-border)] bg-[var(--theme-card-bg)] hover:bg-[var(--theme-hover-bg)]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-[var(--theme-text-primary)] truncate">
                        {p.name}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded text-[10px] font-semibold shrink-0 ${
                          isEnabled
                            ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300'
                            : 'bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                        }`}
                      >
                        {isEnabled ? 'Enabled' : 'Hidden'}
                      </span>
                    </div>
                    <div className="text-xs font-mono-tabular text-[var(--theme-accent)] font-semibold">
                      {p.priceAmount.toLocaleString()} {p.currency}
                    </div>
                    <div className="text-[11px] text-[var(--theme-text-secondary)] truncate">
                      {p.priceSubtitle?.trim() ||
                        p.durationLabel ||
                        ((p.durationDays ?? 0) === 0 ? 'Lifetime' : `${p.durationDays} Days`)}
                    </div>
                  </button>
                );
              })}
            </div>

            <MembershipPlanEditor
              key={activeEditorPlan.id}
              plan={activeEditorPlan}
              loadingPublic={loadingPublic}
              onUploadImage={async (file) => {
                const res = await uploadImageAsset(file, 'membership');
                await addMediaItem({
                  id: sanitizeId(`media_membership_${Date.now()}`),
                  name: file.name,
                  url: res.url,
                  category: 'image',
                  mimeType: res.mimeType,
                  sizeBytes: res.sizeBytes,
                  altText: `${activeEditorPlan.name} card visual`,
                  isPublished: true,
                  uploadedBy: firebaseUser.uid,
                });
                return res;
              }}
              onSave={async (updated) => {
                await saveMembershipPlan(updated);
                showToast(
                  `Saved ${updated.name} (${updated.priceAmount.toLocaleString()} ${updated.currency}).`
                );
              }}
            />
          </div>

          <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-4 sm:p-6 space-y-4">
            <div>
              <h2 className="text-lg font-semibold text-[var(--theme-text-primary)]">
                Payment Account & Transfer Instructions
              </h2>
              <p className="text-xs text-[var(--theme-text-secondary)] mt-0.5">
                Independently configure KBZPay, WavePay, and AYA Pay. Only enabled providers are
                shown to customers inside the payment modal.
              </p>
            </div>
            <PaymentConfigEditor
              initialConfig={
                siteSettings.paymentConfig || {
                  methodName: '',
                  accountNumber: '',
                  accountHolderName: '',
                  qrImageUrl: '',
                  instructions: '',
                }
              }
              onMethodsUpdated={(methods) => {
                applyPaymentMethodsUpdate(methods);
              }}
              onToast={(msg) => showToast(msg)}
            />
          </div>

          <AdminIntegrationsStatusPanel />

          <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-4 sm:p-6 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-base font-semibold text-[var(--theme-text-primary)]">
                Contact Us Inbox ({contactMessages.length})
              </h3>
              {pendingPurchases > 0 && (
                <button
                  type="button"
                  onClick={() => setTab('requests')}
                  className="text-xs font-semibold text-[#1D4ED8] dark:text-blue-400 hover:underline"
                >
                  Open {pendingPurchases} Pending Membership Request{pendingPurchases > 1 ? 's' : ''} →
                </button>
              )}
            </div>
            {contactMessages.length === 0 ? (
              <p className="text-xs text-[var(--theme-text-secondary)] py-3">No contact messages yet.</p>
            ) : (
              <div className="divide-y divide-[var(--theme-border)] text-xs">
                {contactMessages.map((msg) => (
                  <div key={msg.id} className="py-3 space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-[var(--theme-text-primary)] break-all">
                        {msg.name} ({msg.email})
                      </span>
                      <select
                        value={msg.status}
                        onChange={(e) =>
                          updateContactMessageStatus(
                            msg.id,
                            e.target.value as 'unread' | 'read' | 'replied'
                          )
                        }
                        className="px-2 py-1 border border-[var(--theme-border)] rounded bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)]"
                      >
                        <option value="unread">Unread</option>
                        <option value="read">Read</option>
                        <option value="replied">Replied</option>
                      </select>
                    </div>
                    <div className="font-semibold text-[var(--theme-text-primary)]">{msg.subject}</div>
                    <p className="text-[var(--theme-text-secondary)]">{msg.message}</p>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 8: SITE SETTINGS & THEME SYSTEM */}
      {tab === 'settings' && isAdmin && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-8 items-start">
          <div className="xl:col-span-5 bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-4 sm:p-6 space-y-4">
            <h2 className="text-lg font-semibold text-[var(--theme-text-primary)]">Global Website Settings</h2>
            <div>
              <label className="block text-xs font-semibold text-[var(--theme-text-primary)] mb-1">Brand Name</label>
              <input
                type="text"
                value={settingsForm.brandName}
                onChange={(e) => {
                  setSettingsDirty(true);
                  setSettingsForm({ ...settingsForm, brandName: e.target.value });
                }}
                className="w-full px-3 py-2 text-sm bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[var(--theme-text-primary)] mb-1">Footer Summary</label>
              <textarea
                rows={3}
                value={settingsForm.footerSummary || ''}
                onChange={(e) => {
                  setSettingsDirty(true);
                  setSettingsForm({ ...settingsForm, footerSummary: e.target.value });
                }}
                className="w-full px-3 py-2 text-sm bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg"
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-[var(--theme-text-primary)] mb-1">Contact Email</label>
                <input
                  type="email"
                  value={settingsForm.contactEmail || ''}
                  onChange={(e) => {
                    setSettingsDirty(true);
                    setSettingsForm({ ...settingsForm, contactEmail: e.target.value });
                  }}
                  className="w-full px-3 py-2 text-sm bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[var(--theme-text-primary)] mb-1">Contact Phone</label>
                <input
                  type="text"
                  value={settingsForm.contactPhone || ''}
                  onChange={(e) => {
                    setSettingsDirty(true);
                    setSettingsForm({ ...settingsForm, contactPhone: e.target.value });
                  }}
                  className="w-full px-3 py-2 text-sm bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs font-semibold text-[var(--theme-text-primary)] mb-1">Campus Address</label>
              <input
                type="text"
                value={settingsForm.contactAddress || ''}
                onChange={(e) => {
                  setSettingsDirty(true);
                  setSettingsForm({ ...settingsForm, contactAddress: e.target.value });
                }}
                className="w-full px-3 py-2 text-sm bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg"
              />
            </div>
            {settingsError && (
              <div className="p-2.5 rounded-lg bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-200">
                {settingsError}
              </div>
            )}
            <button
              type="button"
              disabled={savingSettings || loadingPublic}
              onClick={async () => {
                setSavingSettings(true);
                setSettingsError('');
                try {
                  await saveSiteSettings(settingsForm);
                  setSettingsDirty(false);
                  showToast('Global site settings updated.');
                } catch (err) {
                  setSettingsError(
                    err instanceof Error ? err.message : 'Unable to save site settings.'
                  );
                } finally {
                  setSavingSettings(false);
                }
              }}
              className="px-5 py-2.5 bg-[var(--theme-button-bg)] text-[var(--theme-button-text)] text-xs font-semibold rounded-lg hover:opacity-90 disabled:opacity-60"
            >
              {savingSettings ? 'Saving Settings...' : 'Save Settings'}
            </button>
          </div>

          <div className="xl:col-span-7 bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-4 sm:p-6">
            <ThemeCustomizerPanel onToast={showToast} />
          </div>

          <div className="xl:col-span-12 space-y-6">
            <AdminIntegrationsStatusPanel />
            <AdminGoogleSheetsCard onToast={showToast} />
          </div>
        </div>
      )}

      {/* TAB: ANNOUNCEMENTS & STUDENT NOTIFICATIONS */}
      {tab === 'announcements' && isAdmin && (
        <AdminAnnouncementsTab
          users={allUsers}
          history={allNotifications}
          onSend={async (payload) => {
            const count = await sendAnnouncement(payload);
            showToast(`Notification delivered to ${count} recipient record(s).`);
          }}
        />
      )}

      {/* TAB: ADVERTISEMENT MANAGEMENT */}
      {tab === 'advertisements' && isAdmin && (
        <AdminAdvertisementsPanel onToast={showToast} />
      )}

      {/* TAB: WEB PUSH NOTIFICATIONS */}
      {tab === 'push' && isAdmin && (
        <AdminPushNotificationsPanel
          users={allUsers}
          onToast={showToast}
        />
      )}

      {/* Confirmation Modal for Membership Approval / Rejection */}
      {pendingDecision && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl max-w-md w-full p-6 space-y-4 shadow-2xl">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div
                  className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 ${
                    pendingDecision.approve
                      ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300'
                      : 'bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300'
                  }`}
                >
                  {pendingDecision.approve ? (
                    <Check className="w-4 h-4" />
                  ) : (
                    <AlertTriangle className="w-4 h-4" />
                  )}
                </div>
                <div>
                  <h3 className="text-base font-semibold text-[var(--theme-text-primary)]">
                    {pendingDecision.approve
                      ? 'Confirm Membership Approval'
                      : 'Confirm Payment Rejection'}
                  </h3>
                  <p className="text-xs text-[var(--theme-text-secondary)]">
                    {pendingDecision.approve
                      ? (pendingDecision.subscription.durationDays ?? 0) === 0
                        ? `This will unlock ${pendingDecision.subscription.planName || 'Lifetime Membership'} with no expiration.`
                        : `This will unlock ${pendingDecision.subscription.planName || 'the selected plan'} for ${pendingDecision.subscription.durationLabel || `${pendingDecision.subscription.durationDays} Days`}.`
                      : 'The student will see a rejected status and will not gain access.'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setPendingDecision(null)}
                className="p-1 text-[var(--theme-text-secondary)] hover:text-[var(--theme-text-primary)]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="bg-[var(--theme-hover-bg)] border border-[var(--theme-border)] rounded-xl p-3.5 text-xs space-y-1">
              <div>
                <span className="text-[var(--theme-text-secondary)]">Student:</span>{' '}
                <span className="font-semibold text-[var(--theme-text-primary)]">
                  {pendingDecision.subscription.fullName ||
                    pendingDecision.subscription.userName ||
                    'Student'}
                </span>
              </div>
              <div>
                <span className="text-[var(--theme-text-secondary)]">Email:</span>{' '}
                <span className="font-medium text-[var(--theme-text-primary)]">
                  {pendingDecision.subscription.userEmail}
                </span>
              </div>
              <div>
                <span className="text-[var(--theme-text-secondary)]">Selected Plan:</span>{' '}
                <span className="font-semibold text-[var(--theme-text-primary)]">
                  {pendingDecision.subscription.planName || 'Lifetime Membership'}
                </span>
              </div>
              <div>
                <span className="text-[var(--theme-text-secondary)]">Duration:</span>{' '}
                <span className="font-medium text-[var(--theme-text-primary)]">
                  {pendingDecision.subscription.durationLabel ||
                    ((pendingDecision.subscription.durationDays ?? 0) === 0
                      ? 'Lifetime (No expiration)'
                      : `${pendingDecision.subscription.durationDays} Days`)}
                </span>
              </div>
              {(pendingDecision.subscription.transactionId ||
                pendingDecision.subscription.paymentReference) && (
                <div>
                  <span className="text-[var(--theme-text-secondary)]">Transaction ID:</span>{' '}
                  <span className="font-mono-tabular font-semibold text-[var(--theme-text-primary)]">
                    {pendingDecision.subscription.transactionId ||
                      pendingDecision.subscription.paymentReference}
                  </span>
                </div>
              )}
              <div>
                <span className="text-[var(--theme-text-secondary)]">Amount:</span>{' '}
                <span className="font-mono-tabular font-semibold text-[var(--theme-text-primary)]">
                  {Number(pendingDecision.subscription.amount || 10000).toLocaleString()}{' '}
                  {pendingDecision.subscription.currency || 'MMK'}
                </span>
              </div>
            </div>

            {!pendingDecision.approve && (
              <div>
                <label className="block text-xs font-semibold text-[var(--theme-text-primary)] mb-1">
                  Reason for Rejection (Optional)
                </label>
                <textarea
                  rows={2}
                  value={rejectionReason}
                  onChange={(e) => setRejectionReason(e.target.value)}
                  placeholder="e.g. Payment amount could not be matched or payment screenshot was unclear."
                  className="w-full p-2.5 text-xs bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg"
                />
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={submittingDecision}
                onClick={() => setPendingDecision(null)}
                className="px-4 py-2 text-xs font-semibold border border-[var(--theme-border)] rounded-lg text-[var(--theme-text-primary)] hover:bg-[var(--theme-hover-bg)]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={submittingDecision}
                onClick={async () => {
                  setSubmittingDecision(true);
                  try {
                    const sub = pendingDecision.subscription;
                    const res = await verifyLifetimePurchase(
                      sub.id,
                      sub.userId,
                      pendingDecision.approve,
                      sub.userEmail,
                      pendingDecision.approve ? undefined : rejectionReason.trim()
                    );
                    showToast(
                      pendingDecision.approve
                        ? res.activatedAccount
                          ? `Approved ${sub.planName || 'Membership'} for ${sub.fullName || sub.userEmail}.`
                          : `Marked payment approved for ${sub.userEmail}.`
                        : `Rejected payment request for ${sub.fullName || sub.userEmail}.`
                    );
                    setPendingDecision(null);
                  } catch (err) {
                    showToast(
                      err instanceof Error ? err.message : 'Unable to complete verification.'
                    );
                  } finally {
                    setSubmittingDecision(false);
                  }
                }}
                className={`px-4 py-2 text-xs font-semibold text-white rounded-lg disabled:opacity-60 ${
                  pendingDecision.approve
                    ? 'bg-emerald-700 hover:bg-emerald-600'
                    : 'bg-rose-700 hover:bg-rose-600'
                }`}
              >
                {submittingDecision
                  ? 'Saving Decision...'
                  : pendingDecision.approve
                    ? 'Confirm Approve'
                    : 'Confirm Reject'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Revoke Membership Confirmation Modal (separate from Approve/Reject & Archive) */}
      {pendingRevoke && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl max-w-md w-full p-6 space-y-4 shadow-2xl">
            <div className="flex items-start gap-3">
              <div className="p-2 rounded-xl bg-rose-50 dark:bg-rose-950/45 border border-rose-200 dark:border-rose-800/70 text-rose-700 dark:text-rose-300 shrink-0">
                <UserX className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-semibold text-[var(--theme-text-primary)]">
                  Revoke Membership Access
                </h3>
                <p className="text-xs text-[var(--theme-text-secondary)] mt-1">
                  This immediately removes active paid access (including expiry or lifetime access)
                  for this member. Payment screenshots, OCR results, transaction history, and their
                  user account are preserved, and they may submit a new request later.
                </p>
              </div>
            </div>

            <div className="p-3.5 rounded-xl bg-[var(--theme-hover-bg)] border border-[var(--theme-border)] text-xs space-y-1">
              <div>
                <span className="text-[var(--theme-text-secondary)]">Member:</span>{' '}
                <span className="font-semibold text-[var(--theme-text-primary)]">
                  {pendingRevoke.fullName || pendingRevoke.userName || 'Student'}
                </span>
              </div>
              <div>
                <span className="text-[var(--theme-text-secondary)]">Email:</span>{' '}
                <span className="font-medium text-[var(--theme-text-primary)] break-all">
                  {pendingRevoke.userEmail}
                </span>
              </div>
              <div>
                <span className="text-[var(--theme-text-secondary)]">Plan:</span>{' '}
                <span className="font-semibold text-[var(--theme-text-primary)]">
                  {pendingRevoke.planName || 'Membership'}
                </span>
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-[var(--theme-text-primary)] mb-1">
                Revocation Reason (Audit Log)
              </label>
              <textarea
                rows={2}
                value={revokeReason}
                onChange={(e) => setRevokeReason(e.target.value)}
                placeholder="e.g. Refund issued, payment reversed, or policy violation."
                className="w-full p-2.5 text-xs bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={submittingRevoke}
                onClick={() => setPendingRevoke(null)}
                className="px-4 py-2 text-xs font-semibold border border-[var(--theme-border)] rounded-lg text-[var(--theme-text-primary)] hover:bg-[var(--theme-hover-bg)]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={submittingRevoke}
                onClick={async () => {
                  setSubmittingRevoke(true);
                  try {
                    await revokeMembership(pendingRevoke.id, revokeReason.trim());
                    showToast(
                      `Revoked membership access for ${pendingRevoke.fullName || pendingRevoke.userEmail}.`
                    );
                    setPendingRevoke(null);
                  } catch (err) {
                    showToast(
                      err instanceof Error ? err.message : 'Unable to revoke membership.',
                      'error'
                    );
                  } finally {
                    setSubmittingRevoke(false);
                  }
                }}
                className="px-4 py-2 text-xs font-semibold text-white bg-rose-700 hover:bg-rose-600 rounded-lg disabled:opacity-60"
              >
                {submittingRevoke ? 'Revoking...' : 'Confirm Revoke Membership'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Archive Completed Request Confirmation Modal (soft delete — never revokes access) */}
      {pendingArchive && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl max-w-md w-full p-6 space-y-4 shadow-2xl">
            <div className="flex items-start gap-3">
              <div className="p-2 rounded-xl bg-[var(--theme-hover-bg)] border border-[var(--theme-border)] text-[var(--theme-text-primary)] shrink-0">
                <Archive className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-semibold text-[var(--theme-text-primary)]">
                  Archive Completed Request
                </h3>
                <p className="text-xs text-[var(--theme-text-secondary)] mt-1">
                  This hides the request from the main Membership Verification Requests list and
                  moves it to Archived Requests. It is a soft delete — all screenshots, OCR data,
                  and audit records are kept, and any active membership stays untouched.
                </p>
              </div>
            </div>

            <div className="p-3.5 rounded-xl bg-[var(--theme-hover-bg)] border border-[var(--theme-border)] text-xs space-y-1">
              <div>
                <span className="text-[var(--theme-text-secondary)]">Student:</span>{' '}
                <span className="font-semibold text-[var(--theme-text-primary)]">
                  {pendingArchive.fullName || pendingArchive.userName || 'Student'}
                </span>
              </div>
              <div>
                <span className="text-[var(--theme-text-secondary)]">Email:</span>{' '}
                <span className="font-medium text-[var(--theme-text-primary)] break-all">
                  {pendingArchive.userEmail}
                </span>
              </div>
              <div>
                <span className="text-[var(--theme-text-secondary)]">Status:</span>{' '}
                <span className="font-semibold text-[var(--theme-text-primary)] capitalize">
                  {pendingArchive.revocationStatus === 'revoked'
                    ? 'Revoked'
                    : pendingArchive.status === 'verified' || pendingArchive.status === 'active'
                      ? 'Approved'
                      : pendingArchive.status}
                </span>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={submittingArchive}
                onClick={() => setPendingArchive(null)}
                className="px-4 py-2 text-xs font-semibold border border-[var(--theme-border)] rounded-lg text-[var(--theme-text-primary)] hover:bg-[var(--theme-hover-bg)]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={submittingArchive}
                onClick={async () => {
                  setSubmittingArchive(true);
                  try {
                    await archiveMembershipRequest(pendingArchive.id);
                    showToast(
                      `Archived request for ${pendingArchive.fullName || pendingArchive.userEmail}.`
                    );
                    setPendingArchive(null);
                  } catch (err) {
                    showToast(
                      err instanceof Error ? err.message : 'Unable to archive request.',
                      'error'
                    );
                  } finally {
                    setSubmittingArchive(false);
                  }
                }}
                className="px-4 py-2 text-xs font-semibold text-white bg-slate-800 dark:bg-slate-700 hover:bg-slate-700 dark:hover:bg-slate-600 rounded-lg disabled:opacity-60"
              >
                {submittingArchive ? 'Archiving...' : 'Confirm Archive'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Private Screenshot Preview Modal */}
      {screenshotPreview && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl max-w-2xl w-full p-4 sm:p-6 space-y-4 shadow-2xl max-h-[90vh] flex flex-col">
            <div className="flex items-center justify-between gap-2 border-b border-[var(--theme-border)] pb-3">
              <h3 className="text-sm font-semibold text-[var(--theme-text-primary)] truncate">
                {screenshotPreview.title}
              </h3>
              <button
                type="button"
                onClick={closeScreenshotPreview}
                className="p-1.5 rounded-lg text-[var(--theme-text-secondary)] hover:bg-[var(--theme-hover-bg)] hover:text-[var(--theme-text-primary)]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="flex-1 overflow-auto bg-[var(--theme-hover-bg)] rounded-xl p-3 flex items-center justify-center">
              <img
                src={screenshotPreview.url}
                alt={screenshotPreview.title}
                className="max-h-[68vh] w-auto rounded-lg object-contain"
              />
            </div>
          </div>
        </div>
      )}
    </main>
  );
}

function MembershipPlanEditor({
  plan,
  loadingPublic,
  onUploadImage,
  onSave,
}: {
  plan: MembershipPlan;
  loadingPublic?: boolean;
  onUploadImage: (
    file: File
  ) => Promise<{ url: string; firebaseStorageError?: string }>;
  onSave: (p: MembershipPlan) => Promise<void>;
}) {
  const [draft, setDraft] = useState<MembershipPlan>(plan);
  const [dirty, setDirty] = useState(false);
  const prevPlanIdRef = React.useRef(plan.id);
  const [uploadingImg, setUploadingImg] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [imgErr, setImgErr] = useState('');
  const [storageDiag, setStorageDiag] = useState('');

  React.useEffect(() => {
    if (prevPlanIdRef.current !== plan.id) {
      prevPlanIdRef.current = plan.id;
      setDraft(plan);
      setDirty(false);
      setSaveError('');
      return;
    }
    if (!dirty) {
      setDraft(plan);
    }
  }, [plan, dirty]);

  const card = draft.cardStyles || {};
  const previewImageUrl = sanitizeDisplayUrl(card.imageUrl);
  const rawImgHeight = parseInt(card.imageHeight || '240', 10) || 240;
  const activeModules =
    draft.allowedModules && draft.allowedModules.length > 0
      ? draft.allowedModules
      : ALL_SKILL_MODULES;

  const updateDraft = (updater: (prev: MembershipPlan) => MembershipPlan) => {
    setDirty(true);
    setSaveError('');
    setDraft(updater);
  };

  const updateCardStyle = (patch: Partial<NonNullable<MembershipPlan['cardStyles']>>) => {
    updateDraft((prev) => ({
      ...prev,
      cardStyles: {
        ...(prev.cardStyles || {}),
        ...patch,
      },
    }));
  };

  const toggleAllowedModule = (mod: SkillModule) => {
    const exists = activeModules.includes(mod);
    if (exists && activeModules.length <= 1) {
      setSaveError('At least one skill module must stay enabled on a plan.');
      return;
    }
    const nextMods = exists
      ? activeModules.filter((m) => m !== mod)
      : [...activeModules, mod];
    updateDraft((prev) => ({ ...prev, allowedModules: nextMods }));
  };

  const handleImagePick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setImgErr('');
    setStorageDiag('');
    setUploadingImg(true);
    try {
      const res = await onUploadImage(file);
      updateCardStyle({ imageUrl: res.url });
      if (res.firebaseStorageError) {
        setStorageDiag(res.firebaseStorageError);
      }
    } catch (err) {
      setImgErr(err instanceof Error ? err.message : 'Failed to upload membership image.');
    } finally {
      setUploadingImg(false);
    }
  };

  return (
    <div className="p-4 sm:p-6 rounded-xl border border-[var(--theme-border)] space-y-5 text-xs bg-[var(--theme-hover-bg)]">
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[var(--theme-border)]">
        <div className="flex flex-wrap items-center gap-4">
          <label className="inline-flex items-center gap-2 font-semibold text-[var(--theme-text-primary)] cursor-pointer">
            <input
              type="checkbox"
              checked={draft.isPublished !== false}
              onChange={(e) =>
                updateDraft((prev) => ({ ...prev, isPublished: e.target.checked }))
              }
              className="rounded"
            />
            <span>Enabled (Visible on Public Site)</span>
          </label>
          <label className="inline-flex items-center gap-2 font-semibold text-[var(--theme-text-primary)] cursor-pointer">
            <input
              type="checkbox"
              checked={Boolean(draft.highlighted)}
              onChange={(e) =>
                updateDraft((prev) => ({ ...prev, highlighted: e.target.checked }))
              }
              className="rounded"
            />
            <span>Highlight as Recommended Plan</span>
          </label>
        </div>
        <span className="text-[11px] font-mono-tabular text-[var(--theme-text-secondary)]">
          ID: {draft.id}
        </span>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
        <div className="sm:col-span-2">
          <label className="block font-semibold text-[var(--theme-text-primary)] mb-1">Plan Name</label>
          <input
            type="text"
            value={draft.name}
            onChange={(e) => updateDraft((prev) => ({ ...prev, name: e.target.value }))}
            className="w-full min-h-[40px] px-3 py-2 font-semibold border border-[var(--theme-border)] rounded-lg bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)]"
          />
        </div>
        <div>
          <label className="block font-semibold text-[var(--theme-text-primary)] mb-1">Price Amount</label>
          <input
            type="number"
            min={0}
            value={draft.priceAmount}
            onChange={(e) =>
              updateDraft((prev) => ({ ...prev, priceAmount: Math.max(0, Number(e.target.value)) }))
            }
            className="w-full min-h-[40px] px-3 py-2 border border-[var(--theme-border)] rounded-lg bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] font-mono-tabular"
          />
        </div>
        <div>
          <label className="block font-semibold text-[var(--theme-text-primary)] mb-1">Currency</label>
          <input
            type="text"
            value={draft.currency}
            onChange={(e) => updateDraft((prev) => ({ ...prev, currency: e.target.value }))}
            className="w-full min-h-[40px] px-3 py-2 border border-[var(--theme-border)] rounded-lg bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] font-mono-tabular"
          />
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
        <div>
          <label className="block font-semibold text-[var(--theme-text-primary)] mb-1">Tagline</label>
          <input
            type="text"
            value={draft.tagline || ''}
            onChange={(e) => updateDraft((prev) => ({ ...prev, tagline: e.target.value }))}
            className="w-full min-h-[40px] px-3 py-2 border border-[var(--theme-border)] rounded-lg bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)]"
          />
        </div>
        <div>
          <label className="block font-semibold text-[var(--theme-text-primary)] mb-1">Billing Label</label>
          <input
            type="text"
            value={draft.billingLabel ?? ''}
            onChange={(e) => updateDraft((prev) => ({ ...prev, billingLabel: e.target.value }))}
            placeholder="Leave blank to hide"
            className="w-full min-h-[40px] px-3 py-2 border border-[var(--theme-border)] rounded-lg bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)]"
          />
        </div>
        <div>
          <label className="block font-semibold text-[var(--theme-text-primary)] mb-1">
            Duration Days (0 = Lifetime)
          </label>
          <input
            type="number"
            min={0}
            value={draft.durationDays ?? 0}
            onChange={(e) =>
              updateDraft((prev) => ({
                ...prev,
                durationDays: Math.max(0, Math.round(Number(e.target.value) || 0)),
              }))
            }
            className="w-full min-h-[40px] px-3 py-2 border border-[var(--theme-border)] rounded-lg bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] font-mono-tabular"
          />
        </div>
        <div>
          <label className="block font-semibold text-[var(--theme-text-primary)] mb-1">Duration Label</label>
          <input
            type="text"
            value={draft.durationLabel || ''}
            onChange={(e) => updateDraft((prev) => ({ ...prev, durationLabel: e.target.value }))}
            placeholder="Leave blank to hide"
            className="w-full min-h-[40px] px-3 py-2 border border-[var(--theme-border)] rounded-lg bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)]"
          />
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label className="block font-semibold text-[var(--theme-text-primary)] mb-1">
            Price Subtitle / Billing Note (Shown below card price)
          </label>
          <input
            type="text"
            maxLength={140}
            value={draft.priceSubtitle || ''}
            onChange={(e) => updateDraft((prev) => ({ ...prev, priceSubtitle: e.target.value }))}
            placeholder="e.g. One-time 30-day pass (leave blank to hide)"
            className="w-full min-h-[40px] px-3 py-2 border border-[var(--theme-border)] rounded-lg bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)]"
          />
        </div>
        <div>
          <label className="block font-semibold text-[var(--theme-text-primary)] mb-1">
            Payment Modal Summary Card Header
          </label>
          <input
            type="text"
            maxLength={100}
            value={draft.summaryHeader ?? ''}
            onChange={(e) => updateDraft((prev) => ({ ...prev, summaryHeader: e.target.value }))}
            placeholder="e.g. Selected Plan Summary (leave blank to hide)"
            className="w-full min-h-[40px] px-3 py-2 border border-[var(--theme-border)] rounded-lg bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)]"
          />
        </div>
      </div>

      {/* Included Skill Modules */}
      <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-xl p-4 space-y-2">
        <div className="font-semibold text-[var(--theme-text-primary)]">
          Included Skill Modules ({activeModules.length}/{ALL_SKILL_MODULES.length})
        </div>
        <div className="flex flex-wrap gap-2">
          {ALL_SKILL_MODULES.map((mod) => {
            const checked = activeModules.includes(mod);
            return (
              <label
                key={mod}
                className={`px-3 py-1.5 rounded-lg border text-xs font-semibold capitalize cursor-pointer inline-flex items-center gap-2 transition-colors ${
                  checked
                    ? 'border-[var(--theme-accent)] bg-[var(--theme-hover-bg)] text-[var(--theme-text-primary)]'
                    : 'border-[var(--theme-border)] text-[var(--theme-text-secondary)]'
                }`}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => toggleAllowedModule(mod)}
                  className="rounded"
                />
                <span>{mod}</span>
              </label>
            );
          })}
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label className="block font-semibold text-[var(--theme-text-primary)] mb-1">Description</label>
          <textarea
            rows={4}
            value={draft.description || ''}
            onChange={(e) => updateDraft((prev) => ({ ...prev, description: e.target.value }))}
            className="w-full p-3 border border-[var(--theme-border)] rounded-lg bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)]"
          />
        </div>
        <div>
          <label className="block font-semibold text-[var(--theme-text-primary)] mb-1">
            Benefits (one per line)
          </label>
          <textarea
            rows={4}
            value={draft.features.join('\n')}
            onChange={(e) =>
              updateDraft((prev) => ({
                ...prev,
                features: e.target.value.split('\n').filter(Boolean),
              }))
            }
            className="w-full p-3 border border-[var(--theme-border)] rounded-lg bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)]"
          />
        </div>
      </div>

      {/* Card Appearance Colors */}
      <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-xl p-4 space-y-3">
        <div className="font-semibold text-[var(--theme-text-primary)]">Card Appearance Colors</div>
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
          {(
            [
              { key: 'backgroundColor', label: 'Card Background' },
              { key: 'textColor', label: 'Card Text' },
              { key: 'accentColor', label: 'Accent / Price' },
              { key: 'buttonColor', label: 'Button Fill' },
              { key: 'buttonTextColor', label: 'Button Text' },
            ] as const
          ).map((field) => (
            <div key={field.key}>
              <label className="block text-[11px] font-semibold text-[var(--theme-text-secondary)] mb-1">
                {field.label}
              </label>
              <div className="flex items-center gap-1.5">
                <input
                  type="color"
                  value={card[field.key] || '#0F2342'}
                  onChange={(e) => updateCardStyle({ [field.key]: e.target.value })}
                  className="w-8 h-8 rounded border border-[var(--theme-border)] cursor-pointer bg-transparent"
                />
                <input
                  type="text"
                  value={card[field.key] || ''}
                  onChange={(e) => updateCardStyle({ [field.key]: e.target.value })}
                  placeholder="Default"
                  className="w-full px-2 py-1 text-[11px] border border-[var(--theme-border)] rounded bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] font-mono-tabular min-w-0"
                />
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Custom Membership Image Upload & Positioning */}
      <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-xl p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="font-semibold text-[var(--theme-text-primary)] text-sm">
              Custom Membership Card Image
            </div>
            <p className="text-[11px] text-[var(--theme-text-secondary)]">
              Upload any image from phone or computer, preview it, adjust sizing/framing, and click
              Save Plan to persist.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label className="px-3.5 py-2 bg-[var(--theme-button-bg)] hover:opacity-90 text-[var(--theme-button-text)] font-semibold rounded-lg inline-flex items-center gap-1.5 cursor-pointer">
              <Upload className="w-3.5 h-3.5" />
              <span>
                {uploadingImg
                  ? 'Uploading...'
                  : previewImageUrl
                    ? 'Replace Image'
                    : 'Upload Image'}
              </span>
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp,image/gif"
                disabled={uploadingImg}
                onChange={handleImagePick}
                className="hidden"
              />
            </label>
            {previewImageUrl && (
              <button
                type="button"
                onClick={() => updateCardStyle({ imageUrl: '' })}
                className="px-3 py-2 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/40 font-semibold rounded-lg inline-flex items-center gap-1"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Remove</span>
              </button>
            )}
          </div>
        </div>

        {imgErr && (
          <div className="p-2.5 rounded-lg bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300">
            {imgErr}
          </div>
        )}
        {storageDiag && (
          <div className="p-2.5 rounded-lg bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-800 text-[11px] text-amber-900 dark:text-amber-200 leading-relaxed">
            {storageDiag}
          </div>
        )}

        {previewImageUrl && (
          <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-start">
            <div className="md:col-span-5 bg-[var(--theme-hover-bg)] rounded-xl p-3 flex justify-center overflow-hidden">
              <img
                src={previewImageUrl}
                alt={card.imageAlt || `${draft.name} preview`}
                style={{
                  width: card.imageWidth || '100%',
                  maxWidth: '100%',
                  height: `${Math.min(260, rawImgHeight)}px`,
                  objectFit: card.imageFit || 'cover',
                  objectPosition: card.imagePosition || 'center',
                  borderRadius: `${card.imageBorderRadius ?? 14}px`,
                }}
                className="block"
              />
            </div>

            <div className="md:col-span-7 grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block font-semibold text-[var(--theme-text-primary)] mb-1">Width</label>
                <select
                  value={card.imageWidth || '100%'}
                  onChange={(e) => updateCardStyle({ imageWidth: e.target.value })}
                  className="w-full px-2.5 py-2 border border-[var(--theme-border)] rounded-lg bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)]"
                >
                  <option value="100%">Full Card Width (100%)</option>
                  <option value="85%">Wide (85%)</option>
                  <option value="70%">Medium (70%)</option>
                  <option value="50%">Compact (50%)</option>
                </select>
              </div>
              <div>
                <label className="block font-semibold text-[var(--theme-text-primary)] mb-1">
                  Max Height ({rawImgHeight}px)
                </label>
                <input
                  type="range"
                  min={140}
                  max={420}
                  step={10}
                  value={rawImgHeight}
                  onChange={(e) => updateCardStyle({ imageHeight: `${e.target.value}px` })}
                  className="w-full"
                />
              </div>
              <div>
                <label className="block font-semibold text-[var(--theme-text-primary)] mb-1">Image Fit</label>
                <select
                  value={card.imageFit || 'cover'}
                  onChange={(e) =>
                    updateCardStyle({ imageFit: e.target.value as 'cover' | 'contain' | 'fill' })
                  }
                  className="w-full px-2.5 py-2 border border-[var(--theme-border)] rounded-lg bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)]"
                >
                  <option value="cover">Cover (Fill frame)</option>
                  <option value="contain">Contain (Show entire image)</option>
                  <option value="fill">Stretch</option>
                </select>
              </div>
              <div>
                <label className="block font-semibold text-[var(--theme-text-primary)] mb-1">Focal Position</label>
                <select
                  value={card.imagePosition || 'center'}
                  onChange={(e) =>
                    updateCardStyle({
                      imagePosition: e.target.value as
                        | 'center'
                        | 'top'
                        | 'bottom'
                        | 'left'
                        | 'right',
                    })
                  }
                  className="w-full px-2.5 py-2 border border-[var(--theme-border)] rounded-lg bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)]"
                >
                  <option value="center">Center</option>
                  <option value="top">Top</option>
                  <option value="bottom">Bottom</option>
                  <option value="left">Left</option>
                  <option value="right">Right</option>
                </select>
              </div>
              <div>
                <label className="block font-semibold text-[var(--theme-text-primary)] mb-1">
                  Corner Radius ({card.imageBorderRadius ?? 14}px)
                </label>
                <input
                  type="range"
                  min={0}
                  max={32}
                  value={card.imageBorderRadius ?? 14}
                  onChange={(e) => updateCardStyle({ imageBorderRadius: Number(e.target.value) })}
                  className="w-full"
                />
              </div>
              <div>
                <label className="block font-semibold text-[var(--theme-text-primary)] mb-1">Alt Text</label>
                <input
                  type="text"
                  value={card.imageAlt || ''}
                  onChange={(e) => updateCardStyle({ imageAlt: e.target.value })}
                  placeholder="Describe membership image"
                  className="w-full px-2.5 py-2 border border-[var(--theme-border)] rounded-lg bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)]"
                />
              </div>
            </div>
          </div>
        )}
      </div>

      {saveError && (
        <div className="p-2.5 rounded-lg bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-200">
          {saveError}
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-end">
        <div>
          <label className="block font-semibold text-[var(--theme-text-primary)] mb-1">Button Text</label>
          <input
            type="text"
            value={draft.buttonText || 'Get Membership'}
            onChange={(e) => updateDraft((prev) => ({ ...prev, buttonText: e.target.value }))}
            className="w-full min-h-[40px] px-3 py-2 border border-[var(--theme-border)] rounded-lg bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)]"
          />
        </div>
        <button
          type="button"
          disabled={saving || uploadingImg || Boolean(loadingPublic)}
          onClick={async () => {
            setSaving(true);
            setSaveError('');
            try {
              await onSave({
                ...draft,
                allowedModules: activeModules,
              });
              setDirty(false);
            } catch (err) {
              setSaveError(
                err instanceof Error ? err.message : 'Unable to save membership plan.'
              );
            } finally {
              setSaving(false);
            }
          }}
          className="w-full sm:w-auto min-h-[44px] px-6 py-2.5 bg-[var(--theme-button-bg)] hover:opacity-90 text-[var(--theme-button-text)] font-semibold rounded-lg disabled:opacity-60"
        >
          {saving ? 'Saving...' : `Save ${draft.name || 'Plan'}`}
        </button>
      </div>
    </div>
  );
}

function SinglePaymentMethodCard({
  methodId,
  value,
  imagekitConfigured,
  onSaved,
  onToast,
}: {
  methodId: PaymentMethodId;
  value: PaymentMethodConfig;
  imagekitConfigured: boolean | null;
  onSaved: (nextMethods: PaymentMethodsMap) => void;
  onToast: (msg: string) => void;
}) {
  const meta = PAYMENT_METHOD_META[methodId];
  const [draft, setDraft] = useState<PaymentMethodConfig>(value);
  const [previewUrl, setPreviewUrl] = useState('');
  const [uploadingQr, setUploadingQr] = useState(false);
  const [saving, setSaving] = useState(false);
  const [qrError, setQrError] = useState('');
  const [saveError, setSaveError] = useState('');
  const [saveSuccess, setSaveSuccess] = useState('');

  React.useEffect(() => {
    setDraft(value);
  }, [value]);

  React.useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  const clearPreview = () => {
    setPreviewUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return '';
    });
  };

  const displayQrUrl = previewUrl || sanitizeDisplayUrl(draft.qrImageUrl);

  const handleQrFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setQrError('');
    setSaveSuccess('');
    setSaveError('');

    try {
      validatePaymentQrFile(file);
    } catch (err) {
      setQrError(err instanceof Error ? err.message : 'Invalid QR image file.');
      return;
    }

    const objectUrl = URL.createObjectURL(file);
    setPreviewUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return objectUrl;
    });

    setUploadingQr(true);
    try {
      const uploaded = await uploadPaymentMethodQrAsset(methodId, file);
      setDraft((prev) => ({
        ...prev,
        qrImageUrl: uploaded.url,
        qrImageFileId: uploaded.fileId || undefined,
      }));
      clearPreview();
      setSaveSuccess('QR code uploaded. Click Save to apply changes.');
    } catch (err) {
      clearPreview();
      setQrError(err instanceof Error ? err.message : 'Unable to upload QR code image.');
    } finally {
      setUploadingQr(false);
    }
  };

  const handleSave = async () => {
    setSaving(true);
    setSaveError('');
    setSaveSuccess('');
    try {
      const user = auth.currentUser;
      if (!user) {
        throw new Error('Please sign in as Administrator before saving.');
      }
      const token = await user.getIdToken();
      const payload: PaymentMethodConfig = {
        enabled: draft.enabled === true,
        qrImageUrl: draft.qrImageUrl.trim(),
        accountName: draft.accountName.trim(),
        accountNumber: draft.accountNumber.trim(),
        instructions: draft.instructions.trim(),
        ...(draft.qrImageUrl.trim() && draft.qrImageFileId
          ? { qrImageFileId: draft.qrImageFileId.trim() }
          : {}),
      };
      const res = await apiFetch(
        resolveApiUrl(`/api/admin/payment-methods/${encodeURIComponent(methodId)}`),
        {
          method: 'PUT',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(payload),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.error || `Unable to save ${meta.label} settings.`);
      }
      if (data?.methods) {
        onSaved(resolvePaymentMethodsMap({ methods: data.methods }));
      }
      setSaveSuccess(`${meta.label} settings saved.`);
      onToast(`Saved ${meta.label} payment configuration.`);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : `Unable to save ${meta.label} settings.`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      data-testid={`admin-payment-method-${methodId}`}
      className="p-4 sm:p-5 rounded-xl border border-[var(--theme-border)] space-y-4 text-xs bg-[var(--theme-hover-bg)]"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[var(--theme-border)]">
        <div className="flex items-center gap-2.5">
          <span
            className={`px-2.5 py-1 rounded-md text-[11px] font-bold uppercase tracking-wide ${meta.badgeBgClass} ${meta.badgeTextClass}`}
          >
            {meta.shortLabel}
          </span>
          <div>
            <h3 className="text-sm font-semibold text-[var(--theme-text-primary)]">{meta.label}</h3>
            <p className="text-[11px] text-[var(--theme-text-secondary)]">
              {draft.enabled ? 'Visible to customers' : 'Hidden from customers'}
            </p>
          </div>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={draft.enabled}
          aria-label={`Enable ${meta.label}`}
          data-testid={`toggle-payment-method-${methodId}`}
          onClick={() => {
            setDraft((prev) => ({ ...prev, enabled: !prev.enabled }));
            setSaveSuccess('');
          }}
          className={`min-h-[36px] px-3.5 py-1.5 rounded-lg border font-semibold inline-flex items-center gap-2 transition-colors ${
            draft.enabled
              ? 'bg-emerald-600 border-emerald-600 text-white'
              : 'bg-[var(--theme-card-bg)] border-[var(--theme-border)] text-[var(--theme-text-secondary)]'
          }`}
        >
          <span>{draft.enabled ? 'Enabled' : 'Disabled'}</span>
        </button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label className="block font-semibold text-[var(--theme-text-primary)] mb-1">
            Account Holder Name
          </label>
          <input
            type="text"
            maxLength={120}
            placeholder="Registered account owner name"
            value={draft.accountName}
            onChange={(e) => {
              setDraft((prev) => ({ ...prev, accountName: e.target.value }));
              setSaveSuccess('');
            }}
            className="w-full min-h-[40px] px-3 py-2 border border-[var(--theme-border)] rounded-lg bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)]"
          />
        </div>
        <div>
          <label className="block font-semibold text-[var(--theme-text-primary)] mb-1">
            Wallet Phone / Account ID
          </label>
          <input
            type="text"
            maxLength={120}
            placeholder="e.g. 09xxxxxxxxx"
            value={draft.accountNumber}
            onChange={(e) => {
              setDraft((prev) => ({ ...prev, accountNumber: e.target.value }));
              setSaveSuccess('');
            }}
            className="w-full min-h-[40px] px-3 py-2 border border-[var(--theme-border)] rounded-lg bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] font-mono-tabular"
          />
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-start">
        <div>
          <label className="block font-semibold text-[var(--theme-text-primary)] mb-1">
            Payment Instructions
          </label>
          <textarea
            rows={4}
            maxLength={1500}
            placeholder={`Instructions shown to learners who choose ${meta.label}...`}
            value={draft.instructions}
            onChange={(e) => {
              setDraft((prev) => ({ ...prev, instructions: e.target.value }));
              setSaveSuccess('');
            }}
            className="w-full p-3 border border-[var(--theme-border)] rounded-lg bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)]"
          />
        </div>

        <div className="space-y-2.5 bg-[var(--theme-card-bg)] p-3.5 rounded-xl border border-[var(--theme-border)]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-[var(--theme-text-primary)]">
              {meta.label} QR Code
            </span>
            <div className="flex items-center gap-2">
              <label className="px-3 py-1.5 bg-[var(--theme-button-bg)] text-[var(--theme-button-text)] font-semibold rounded-lg cursor-pointer inline-flex items-center gap-1.5 hover:opacity-90">
                <Upload className="w-3.5 h-3.5" />
                <span>
                  {uploadingQr ? 'Uploading...' : displayQrUrl ? 'Replace QR' : 'Upload QR'}
                </span>
                <input
                  type="file"
                  accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp"
                  disabled={uploadingQr || saving}
                  onChange={handleQrFile}
                  className="hidden"
                />
              </label>
              {displayQrUrl && (
                <button
                  type="button"
                  disabled={uploadingQr || saving}
                  onClick={() => {
                    clearPreview();
                    setDraft((prev) => ({ ...prev, qrImageUrl: '', qrImageFileId: undefined }));
                    setQrError('');
                    setSaveSuccess('QR code removed. Click Save to apply changes.');
                  }}
                  className="px-2.5 py-1.5 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 font-semibold rounded-lg disabled:opacity-50"
                >
                  Remove
                </button>
              )}
            </div>
          </div>

          {displayQrUrl ? (
            <div className="space-y-1">
              <img
                src={displayQrUrl}
                alt={`${meta.label} QR preview`}
                className="max-h-40 w-auto rounded-lg border border-[var(--theme-border)] object-contain bg-white p-1"
              />
              {previewUrl && (
                <div className="text-[11px] text-[var(--theme-text-secondary)]">
                  Previewing selected image (uploading to ImageKit)...
                </div>
              )}
            </div>
          ) : (
            <p className="text-[11px] text-[var(--theme-text-secondary)]">
              JPG, PNG, or WebP (max 5 MB). Uploaded securely via ImageKit.
            </p>
          )}
          {imagekitConfigured === false && (
            <div className="p-2 rounded bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-800 text-[11px] text-amber-900 dark:text-amber-200">
              ImageKit is not configured on this server yet. QR uploads require
              IMAGEKIT_URL_ENDPOINT, IMAGEKIT_PUBLIC_KEY, and IMAGEKIT_PRIVATE_KEY.
            </div>
          )}
          {qrError && (
            <div className="text-rose-700 dark:text-rose-300 font-medium">{qrError}</div>
          )}
        </div>
      </div>

      {saveError && (
        <div className="p-2.5 rounded-lg bg-rose-50 dark:bg-rose-950/45 border border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-200">
          {saveError}
        </div>
      )}
      {saveSuccess && (
        <div className="p-2.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200">
          {saveSuccess}
        </div>
      )}

      <div className="flex justify-end">
        <button
          type="button"
          data-testid={`save-payment-method-${methodId}`}
          disabled={saving || uploadingQr}
          onClick={handleSave}
          className="w-full sm:w-auto min-h-[42px] px-5 py-2 bg-[var(--theme-button-bg)] hover:opacity-90 text-[var(--theme-button-text)] font-semibold rounded-lg disabled:opacity-60"
        >
          {saving ? `Saving ${meta.label}...` : `Save ${meta.label}`}
        </button>
      </div>
    </div>
  );
}

function PaymentConfigEditor({
  initialConfig,
  onMethodsUpdated,
  onToast,
}: {
  initialConfig: PaymentConfig;
  onMethodsUpdated: (methods: PaymentMethodsMap) => void;
  onToast: (msg: string) => void;
}) {
  const [methods, setMethods] = useState<PaymentMethodsMap>(() =>
    resolvePaymentMethodsMap(initialConfig)
  );
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [imagekitConfigured, setImagekitConfigured] = useState<boolean | null>(null);

  React.useEffect(() => {
    setMethods(resolvePaymentMethodsMap(initialConfig));
  }, [initialConfig]);

  React.useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const user = auth.currentUser;
        if (!user) {
          setLoading(false);
          return;
        }
        const token = await user.getIdToken();
        const res = await apiFetch(resolveApiUrl('/api/admin/payment-methods'), {
          method: 'GET',
          headers: { Authorization: `Bearer ${token}` },
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data?.error || 'Unable to load payment method settings from server.');
        }
        if (!cancelled) {
          if (data?.methods) {
            setMethods(resolvePaymentMethodsMap({ methods: data.methods }));
          }
          if (typeof data?.imagekitConfigured === 'boolean') {
            setImagekitConfigured(data.imagekitConfigured);
          }
          setLoadError('');
        }
      } catch (err) {
        if (!cancelled) {
          setLoadError(
            err instanceof Error
              ? err.message
              : 'Unable to load latest payment method settings.'
          );
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="space-y-4">
      {loading && (
        <div className="text-xs text-[var(--theme-text-secondary)]">
          Loading latest payment method configurations...
        </div>
      )}
      {loadError && (
        <div className="p-3 rounded-lg bg-amber-50 dark:bg-amber-950/45 border border-amber-200 dark:border-amber-800 text-xs text-amber-900 dark:text-amber-100">
          {loadError}
        </div>
      )}
      <div className="space-y-4">
        {PAYMENT_METHOD_IDS.map((methodId) => (
          <SinglePaymentMethodCard
            key={methodId}
            methodId={methodId}
            value={methods[methodId]}
            imagekitConfigured={imagekitConfigured}
            onSaved={(nextMethods) => {
              setMethods(nextMethods);
              onMethodsUpdated(nextMethods);
            }}
            onToast={onToast}
          />
        ))}
      </div>
    </div>
  );
}

interface FirestoreDiagnosticState {
  ok: boolean;
  checkedAt?: string;
  documentCount?: number;
  readDocumentCount?: number;
  cleanupOk?: boolean;
  stage?: string;
  code?: string;
  httpStatus?: number;
  googleStatus?: string;
  googleReason?: string;
  googleMessage?: string;
}

function CfoAutoApprovalCard({ onToast }: { onToast: (msg: string) => void }) {
  const { firebaseUser, isAdmin } = useApp();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [persisted, setPersisted] = useState(false);
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [serverAutoWriteReady, setServerAutoWriteReady] = useState(false);
  const [blocker, setBlocker] = useState<string | null>(null);
  const [readDiagnostic, setReadDiagnostic] = useState<FirestoreDiagnosticState | null>(null);
  const [writeDiagnostic, setWriteDiagnostic] = useState<FirestoreDiagnosticState | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [diagnosticLoading, setDiagnosticLoading] = useState<'read' | 'write' | null>(null);
  const [diagnosticResult, setDiagnosticResult] = useState<{
    mode: 'read' | 'write';
    ok: boolean;
    status?: number;
    payload: string;
  } | null>(null);

  const applySettingsResponse = (data: Record<string, unknown>) => {
    setEnabled(data?.enabled === true);
    setPersisted(Boolean(data?.persistedInFirestore));
    setUpdatedAt(typeof data?.updatedAt === 'string' ? data.updatedAt : null);
    setServerAutoWriteReady(data?.serverAutoWriteReady === true);
    setBlocker(typeof data?.blocker === 'string' ? data.blocker : null);
    if (data && 'firestoreReadDiagnostic' in data) {
      setReadDiagnostic(
        data.firestoreReadDiagnostic && typeof data.firestoreReadDiagnostic === 'object'
          ? (data.firestoreReadDiagnostic as FirestoreDiagnosticState)
          : null
      );
    }
    if (data && 'firestoreWriteDiagnostic' in data) {
      setWriteDiagnostic(
        data.firestoreWriteDiagnostic && typeof data.firestoreWriteDiagnostic === 'object'
          ? (data.firestoreWriteDiagnostic as FirestoreDiagnosticState)
          : null
      );
    }
  };

  const loadSetting = React.useCallback(async () => {
    if (!firebaseUser || !isAdmin) return;
    setLoading(true);
    setErrorMessage(null);
    try {
      const token = await firebaseUser.getIdToken();
      const res = await apiFetch(resolveApiUrl('/api/admin/cfo/auto-approval'), {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.error || 'Unable to load CFO Auto Approval setting.');
      }
      applySettingsResponse(data);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Unable to load CFO Auto Approval setting.'
      );
    } finally {
      setLoading(false);
    }
  }, [firebaseUser, isAdmin]);

  React.useEffect(() => {
    loadSetting();
  }, [loadSetting]);

  const handleToggle = async () => {
    if (!firebaseUser || !isAdmin) return;
    const nextValue = !enabled;
    setSaving(true);
    setErrorMessage(null);
    try {
      const token = await firebaseUser.getIdToken();
      const res = await apiFetch(resolveApiUrl('/api/admin/cfo/auto-approval'), {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ enabled: nextValue }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.error || 'Unable to update CFO Auto Approval setting.');
      }
      applySettingsResponse(data);
      onToast(
        nextValue
          ? 'CFO Auto Approval turned ON (saved in Firestore).'
          : 'CFO Auto Approval turned OFF. Payments remain Pending for manual review.'
      );
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Unable to update CFO Auto Approval setting.'
      );
    } finally {
      setSaving(false);
    }
  };

  const runFirestoreDiagnostic = async (mode: 'read' | 'write') => {
    setDiagnosticLoading(mode);
    setDiagnosticResult(null);
    try {
      const currentUser = auth.currentUser ?? firebaseUser;
      if (!currentUser) {
        throw new Error('No authenticated Firebase session found.');
      }
      const token = await currentUser.getIdToken();
      const endpoint =
        mode === 'write'
          ? '/api/admin/cfo/firestore-write-diagnostic'
          : '/api/admin/cfo/firestore-diagnostic';
      const res = await apiFetch(resolveApiUrl(endpoint), {
        method: mode === 'write' ? 'POST' : 'GET',
        headers: { Authorization: `Bearer ${token}` },
        cache: 'no-store',
      });
      const rawText = await res.text();
      let payload = rawText;
      let parsedOk = false;
      let parsedData: Record<string, unknown> | null = null;
      try {
        parsedData = JSON.parse(rawText) as Record<string, unknown>;
        parsedOk = Boolean(parsedData?.ok);
        payload = JSON.stringify(parsedData, null, 2);
      } catch {
        payload = rawText || `Empty response (HTTP ${res.status}).`;
      }
      const diagnosticOk =
        mode === 'write'
          ? Boolean(
              res.ok &&
                parsedOk &&
                parsedData?.firestoreRead === true &&
                parsedData?.firestoreWrite === true &&
                parsedData?.cleanupOk === true
            )
          : Boolean(res.ok && parsedOk && parsedData?.firestoreRead === true);

      const summary: FirestoreDiagnosticState = {
        ok: diagnosticOk,
        checkedAt:
          typeof parsedData?.checkedAt === 'string'
            ? parsedData.checkedAt
            : new Date().toISOString(),
        ...(typeof parsedData?.documentCount === 'number'
          ? { documentCount: parsedData.documentCount }
          : {}),
        ...(typeof parsedData?.readDocumentCount === 'number'
          ? { readDocumentCount: parsedData.readDocumentCount }
          : {}),
        ...(typeof parsedData?.cleanupOk === 'boolean'
          ? { cleanupOk: parsedData.cleanupOk }
          : {}),
        ...(typeof parsedData?.stage === 'string' ? { stage: parsedData.stage } : {}),
        ...(typeof parsedData?.code === 'string' ? { code: parsedData.code } : {}),
        ...(typeof parsedData?.httpStatus === 'number'
          ? { httpStatus: parsedData.httpStatus }
          : {}),
        ...(typeof parsedData?.googleStatus === 'string'
          ? { googleStatus: parsedData.googleStatus }
          : {}),
        ...(typeof parsedData?.googleReason === 'string'
          ? { googleReason: parsedData.googleReason }
          : {}),
        ...(typeof parsedData?.googleMessage === 'string'
          ? { googleMessage: parsedData.googleMessage }
          : typeof parsedData?.error === 'string'
            ? { googleMessage: parsedData.error }
            : {}),
      };

      if (mode === 'write') {
        setWriteDiagnostic(summary);
        setServerAutoWriteReady(diagnosticOk);
        setBlocker(diagnosticOk ? null : summary.code || 'FIRESTORE_WRITE_DIAGNOSTIC_FAILED');
      } else {
        setReadDiagnostic(summary);
      }

      setDiagnosticResult({
        mode,
        ok: diagnosticOk,
        status: res.status,
        payload,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Diagnostic request failed.';
      const failSummary: FirestoreDiagnosticState = {
        ok: false,
        checkedAt: new Date().toISOString(),
        code: 'NETWORK_ERROR',
        googleMessage: msg,
      };
      if (mode === 'write') {
        setWriteDiagnostic(failSummary);
        setServerAutoWriteReady(false);
        setBlocker('NETWORK_ERROR');
      } else {
        setReadDiagnostic(failSummary);
      }
      setDiagnosticResult({
        mode,
        ok: false,
        payload: msg,
      });
    } finally {
      setDiagnosticLoading(null);
    }
  };
  const handleFirestoreDiagnostic = () => runFirestoreDiagnostic('read');
  const handleFirestoreWriteDiagnostic = () => runFirestoreDiagnostic('write');

  const statusBadgeClass = (state: FirestoreDiagnosticState | null) =>
    !state
      ? 'bg-slate-100 dark:bg-slate-800/70 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700'
      : state.ok
        ? 'bg-emerald-50 dark:bg-emerald-950/45 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/70'
        : 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800/70';

  const statusLabel = (state: FirestoreDiagnosticState | null, kind: 'Read' | 'Write') => {
    if (!state) return `${kind} Access: Not tested`;
    if (state.ok) return `${kind} Access: Verified`;
    const code = state.googleStatus || state.code || (state.httpStatus ? `HTTP ${state.httpStatus}` : 'Failed');
    return `${kind} Access: Failed (${code})`;
  };

  return (
    <div className="rounded-xl border border-[var(--theme-border)] bg-[var(--theme-hover-bg)]/60 p-4 space-y-2.5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-start gap-2.5 min-w-0">
          <ShieldCheck className="w-4 h-4 text-[var(--theme-accent)] mt-0.5 shrink-0" />
          <div className="space-y-0.5 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-semibold text-[var(--theme-text-primary)]">
                CFO Automatic Payment Approval
              </span>
              <span
                className={`px-2 py-0.5 rounded text-[11px] font-semibold border ${
                  enabled
                    ? 'bg-emerald-50 dark:bg-emerald-950/45 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/70'
                    : 'bg-slate-100 dark:bg-slate-800/70 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                }`}
              >
                {loading ? 'Loading...' : enabled ? 'ON' : 'OFF (Default)'}
              </span>
            </div>
            <p className="text-xs text-[var(--theme-text-secondary)]">
              {enabled
                ? 'Eligible CFO-verified Web App and Telegram payments are marked for automatic approval. Manual Admin Approve/Reject buttons remain available below.'
                : 'Payments stay Pending and require manual Admin approval using the Approve/Reject buttons below.'}
            </p>
            <p className="text-[11px] text-[var(--theme-text-secondary)]">
              Separate from Gemini OCR screenshot auto-approval.
            </p>
            {updatedAt && persisted && (
              <p className="text-[11px] text-[var(--theme-text-secondary)]">
                Saved in Firestore · Last updated {new Date(updatedAt).toLocaleString()}
              </p>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={loadSetting}
            disabled={loading || saving}
            aria-label="Refresh Auto Approval status"
            className="p-2 rounded-lg border border-[var(--theme-border)] bg-[var(--theme-card-bg)] text-[var(--theme-text-secondary)] hover:text-[var(--theme-text-primary)] disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
          <button
            type="button"
            role="switch"
            aria-checked={enabled}
            aria-label="Toggle CFO Automatic Payment Approval"
            onClick={handleToggle}
            disabled={loading || saving}
            className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors disabled:opacity-50 ${
              enabled
                ? 'bg-emerald-600'
                : 'bg-slate-300 dark:bg-slate-600'
            }`}
          >
            <span
              className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                enabled ? 'translate-x-6' : 'translate-x-1'
              }`}
            />
          </button>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className={`px-2 py-0.5 rounded text-[11px] font-semibold border ${statusBadgeClass(readDiagnostic)}`}>
          {statusLabel(readDiagnostic, 'Read')}
        </span>
        <span className={`px-2 py-0.5 rounded text-[11px] font-semibold border ${statusBadgeClass(writeDiagnostic)}`}>
          {statusLabel(writeDiagnostic, 'Write')}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={handleFirestoreDiagnostic}
          disabled={diagnosticLoading !== null}
          className="px-3 py-2 rounded-lg border border-[var(--theme-border)] bg-[var(--theme-card-bg)] text-[var(--theme-text-primary)] hover:bg-[var(--theme-hover-bg)] text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${diagnosticLoading === 'read' ? 'animate-spin' : ''}`} />
          <span>
            {diagnosticLoading === 'read' ? 'Testing Read...' : 'Test Firestore Read Access'}
          </span>
        </button>
        <button
          type="button"
          onClick={handleFirestoreWriteDiagnostic}
          disabled={diagnosticLoading !== null}
          className="px-3 py-2 rounded-lg border border-[var(--theme-border)] bg-[var(--theme-card-bg)] text-[var(--theme-text-primary)] hover:bg-[var(--theme-hover-bg)] text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
        >
          <Database className={`w-3.5 h-3.5 ${diagnosticLoading === 'write' ? 'animate-pulse' : ''}`} />
          <span>
            {diagnosticLoading === 'write' ? 'Testing Write...' : 'Test Firestore Write Access'}
          </span>
        </button>
        {diagnosticResult && (
          <button
            type="button"
            onClick={() => setDiagnosticResult(null)}
            className="px-2.5 py-2 rounded-lg text-[11px] font-semibold text-[var(--theme-text-secondary)] hover:text-[var(--theme-text-primary)]"
          >
            Clear
          </button>
        )}
      </div>
      {diagnosticResult && (
        <div
          className={`rounded-lg border px-3 py-2 text-[11px] space-y-1 ${
            diagnosticResult.ok
              ? 'border-emerald-200 dark:border-emerald-800/70 bg-emerald-50 dark:bg-emerald-950/35 text-emerald-900 dark:text-emerald-200'
              : 'border-rose-200 dark:border-rose-800/70 bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-200'
          }`}
        >
          <div className="font-semibold">
            {diagnosticResult.mode === 'write'
              ? diagnosticResult.ok
                ? 'Firestore Write Check Passed'
                : 'Firestore Write Check Failed'
              : diagnosticResult.ok
                ? 'Firestore Read Check Passed'
                : 'Firestore Read Check Failed'}
            {typeof diagnosticResult.status === 'number' ? ` (HTTP ${diagnosticResult.status})` : ''}
          </div>
          <pre className="whitespace-pre-wrap break-all font-mono text-[11px] leading-relaxed">
            {diagnosticResult.payload}
          </pre>
        </div>
      )}
      {!serverAutoWriteReady && (
        <div className="flex items-start gap-2 rounded-lg border border-amber-200 dark:border-amber-800/70 bg-amber-50 dark:bg-amber-950/35 px-3 py-2 text-[11px] text-amber-800 dark:text-amber-200">
          <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
          <span>
            {writeDiagnostic && !writeDiagnostic.ok
              ? `Server Firestore write check failed (${writeDiagnostic.googleStatus || writeDiagnostic.code || 'ERROR'}${writeDiagnostic.httpStatus ? `, HTTP ${writeDiagnostic.httpStatus}` : ''})${writeDiagnostic.googleMessage ? `: ${writeDiagnostic.googleMessage}` : '.'}`
              : blocker === 'SERVER_FIRESTORE_AUTH_REQUIRED'
                ? 'FIREBASE_SERVICE_ACCOUNT_JSON is not configured on the Preview server, so server Firestore writes cannot run.'
                : enabled
                  ? 'Setting is saved as ON in Firestore, but server Firestore write access has not been verified by a live write test yet. Click "Test Firestore Write Access" to verify. CFO Auto Approval execution remains disabled in Preview.'
                  : 'Server Firestore write access has not been verified yet. Run "Test Firestore Write Access" above to check live read, write, and cleanup access.'}
          </span>
        </div>
      )}

      {errorMessage && (
        <div className="rounded-lg border border-rose-200 dark:border-rose-800/70 bg-rose-50 dark:bg-rose-950/40 px-3 py-2 text-[11px] text-rose-800 dark:text-rose-200">
          {errorMessage}
        </div>
      )}
    </div>
  );
}

function AdminIntegrationsStatusPanel() {
  const { firebaseUser, isAdmin } = useApp();
  const [loading, setLoading] = useState(true);
  const [statusData, setStatusData] = useState<AdminIntegrationsStatus | null>(null);
  const [gmailDetails, setGmailDetails] = useState<
    (AdminIntegrationsStatus['gmail'] & { error?: string }) | null
  >(null);
  const [errorMsg, setErrorMsg] = useState('');
  const [gmailActionBusy, setGmailActionBusy] = useState(false);
  const [gmailActionError, setGmailActionError] = useState('');
  const [gmailActionNotice, setGmailActionNotice] = useState('');
  const [gmailHandoffUrl, setGmailHandoffUrl] = useState('');
  const [gmailDisconnectConfirm, setGmailDisconnectConfirm] = useState(false);

  const loadStatus = React.useCallback(async () => {
    if (!firebaseUser || !isAdmin) return;
    setLoading(true);
    setErrorMsg('');
    try {
      const token = await firebaseUser.getIdToken();
      const headers = { Authorization: `Bearer ${token}` };
      const [res, gmailRes] = await Promise.all([
        apiFetch(resolveApiUrl('/api/admin/integrations/status'), {
          headers,
          cache: 'no-store',
        }),
        apiFetch(resolveApiUrl('/api/admin/gmail/status'), {
          headers,
          cache: 'no-store',
        }).catch(() => null),
      ]);
      const contentType = (res.headers.get('content-type') || '').toLowerCase();
      if (!contentType.includes('application/json')) {
        throw new Error(
          res.status === 404
            ? 'Integration status endpoint returned 404. Please refresh or open the Development App URL.'
            : `Unexpected response (HTTP ${res.status}) while checking integration status.`
        );
      }
      const data = (await res.json().catch(() => ({}))) as Partial<AdminIntegrationsStatus> & {
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data?.error || 'Unable to load integration status.');
      }
      setStatusData(data as AdminIntegrationsStatus);

      if (gmailRes && gmailRes.ok) {
        const gmailJson = (await gmailRes.json().catch(() => null)) as
          | (AdminIntegrationsStatus['gmail'] & { error?: string })
          | null;
        if (gmailJson) {
          setGmailDetails(gmailJson);
        }
      } else if (data.gmail) {
        setGmailDetails(data.gmail);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load integration status.');
    } finally {
      setLoading(false);
    }
  }, [firebaseUser, isAdmin]);

  React.useEffect(() => {
    loadStatus();
  }, [loadStatus]);

  React.useEffect(() => {
    if (!isAdmin || !firebaseUser) return;
    const params = new URLSearchParams(window.location.search);
    const gmailStatusParam = params.get('gmail');
    const gmailErrorParam = params.get('gmail_error');
    if (!gmailStatusParam && !gmailErrorParam) return;

    if (gmailStatusParam === 'connected') {
      setGmailActionError('');
      setGmailActionNotice(
        'Gmail OAuth callback succeeded and tokens were persisted. Refreshing status...'
      );
      void loadStatus();
    } else if (gmailErrorParam) {
      const errorLabels: Record<string, string> = {
        oauth_error: 'Google authorization was cancelled or returned an error.',
        missing_code_or_state: 'Gmail callback was missing the authorization code or state.',
        invalid_state:
          'Gmail OAuth state expired or did not match this browser session. Click Connect Gmail to restart.',
        missing_credentials:
          'GMAIL_CLIENT_ID or GMAIL_CLIENT_SECRET is missing on the API Worker.',
        redirect_uri_mismatch:
          'Google rejected the redirect URI. Verify https://english-paradise-api.tzhplayer6.workers.dev/api/gmail/oauth/callback is listed in Google Cloud Console.',
        invalid_grant:
          'Google rejected the authorization code (expired, already used, or client/redirect mismatch). Click Reconnect Gmail to retry.',
        missing_scopes:
          'Both gmail.readonly and gmail.send permissions are required. Click Reconnect Gmail and approve both.',
        missing_refresh_token:
          'Google did not return an offline refresh token. Remove prior app access at myaccount.google.com/permissions and reconnect with consent.',
        persistence_failed:
          'Gmail tokens could not be confirmed after saving on the API Worker. Please retry.',
        token_exchange_failed:
          'Gmail authorization code exchange failed on the API Worker. Please retry.',
      };
      setGmailActionNotice('');
      setGmailActionError(
        errorLabels[gmailErrorParam] || 'Gmail authorization did not complete. Please retry.'
      );
      void loadStatus();
    }

    params.delete('gmail');
    params.delete('gmail_error');
    const nextSearch = params.toString();
    const nextUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}${window.location.hash}`;
    window.history.replaceState(null, '', nextUrl);
  }, [firebaseUser, isAdmin, loadStatus]);

  React.useEffect(() => {
    if (!isAdmin || !firebaseUser) return;
    const handleOAuthEvent = (payload: unknown) => {
      if (!payload || typeof payload !== 'object') return;
      const msg = payload as { type?: string; provider?: string; error?: string };
      if (msg.provider !== 'gmail') return;
      if (msg.type === 'OAUTH_AUTH_SUCCESS') {
        setGmailHandoffUrl('');
        setGmailActionError('');
        setGmailActionNotice('Gmail OAuth authorization completed. Verifying connection...');
        void loadStatus();
      } else if (msg.type === 'OAUTH_AUTH_ERROR') {
        setGmailHandoffUrl('');
        setGmailActionNotice('');
        setGmailActionError(msg.error || 'Gmail authorization did not complete.');
        void loadStatus();
      }
    };

    const onWindowMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) {
        try {
          const apiOrigin = new URL(resolveApiUrl('/api/admin/gmail/status'), window.location.origin).origin;
          if (event.origin !== apiOrigin) return;
        } catch {
          return;
        }
      }
      handleOAuthEvent(event.data);
    };

    window.addEventListener('message', onWindowMessage);
    let channel: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== 'undefined') {
      try {
        channel = new BroadcastChannel('eclub4u_gmail_oauth');
        channel.onmessage = (event) => handleOAuthEvent(event.data);
      } catch {
        channel = null;
      }
    }
    return () => {
      window.removeEventListener('message', onWindowMessage);
      try {
        channel?.close();
      } catch {
        // Ignore close errors
      }
    };
  }, [firebaseUser, isAdmin, loadStatus]);

  const handlePrepareGmailOAuth = React.useCallback(async () => {
    if (!firebaseUser || !isAdmin) return;
    setGmailActionBusy(true);
    setGmailActionError('');
    setGmailActionNotice('');
    setGmailHandoffUrl('');
    try {
      const token = await firebaseUser.getIdToken();
      const res = await apiFetch(resolveApiUrl('/api/admin/gmail/oauth/url'), {
        headers: { Authorization: `Bearer ${token}` },
        cache: 'no-store',
      });
      const data = (await res.json().catch(() => ({}))) as {
        url?: string;
        expiresInSeconds?: number;
        error?: string;
      };
      if (!res.ok || !data.url) {
        throw new Error(data.error || 'Unable to start Gmail OAuth authorization.');
      }
      setGmailHandoffUrl(data.url);
      setGmailActionNotice(
        `Authorization link ready (expires in ${data.expiresInSeconds || 90}s). Click "Open Google Authorization" below to grant gmail.readonly and gmail.send.`
      );
    } catch (err) {
      setGmailActionError(
        err instanceof Error ? err.message : 'Unable to start Gmail OAuth authorization.'
      );
    } finally {
      setGmailActionBusy(false);
    }
  }, [firebaseUser, isAdmin]);

  const handleDisconnectGmail = React.useCallback(async () => {
    if (!firebaseUser || !isAdmin) return;
    setGmailActionBusy(true);
    setGmailActionError('');
    setGmailActionNotice('');
    setGmailHandoffUrl('');
    try {
      const token = await firebaseUser.getIdToken();
      const res = await apiFetch(resolveApiUrl('/api/admin/gmail/oauth/disconnect'), {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        throw new Error(data.error || 'Unable to disconnect Gmail.');
      }
      setGmailDisconnectConfirm(false);
      setGmailActionNotice('Gmail OAuth session disconnected.');
      await loadStatus();
    } catch (err) {
      setGmailActionError(err instanceof Error ? err.message : 'Unable to disconnect Gmail.');
    } finally {
      setGmailActionBusy(false);
    }
  }, [firebaseUser, isAdmin, loadStatus]);

  if (!isAdmin || !firebaseUser) return null;

  const gmail = gmailDetails || statusData?.gmail;
  const gmailStateKey = !gmail
    ? 'loading'
    : gmail.tokenExpired
      ? 'token_expired'
      : !gmail.credentialsConfigured
        ? 'not_configured'
        : gmail.readyToSend && gmail.readyToRead
          ? 'connected'
          : gmail.oauthSessionConnected || gmail.refreshTokenEnvConfigured
            ? 'missing_scope'
            : 'ready_to_authorize';

  const gmailBadge = (() => {
    switch (gmailStateKey) {
      case 'connected':
        return {
          label: 'Connected (Ready for OTP)',
          cls: 'bg-emerald-50 dark:bg-emerald-950/45 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/70',
        };
      case 'missing_scope':
        return {
          label: 'Missing gmail.send — Reconnect',
          cls: 'bg-amber-50 dark:bg-amber-950/45 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-800/70',
        };
      case 'token_expired':
        return {
          label: 'Token Expired — Reconnect',
          cls: 'bg-rose-50 dark:bg-rose-950/45 text-rose-800 dark:text-rose-200 border-rose-200 dark:border-rose-800/70',
        };
      case 'ready_to_authorize':
        return {
          label: 'Ready to Connect',
          cls: 'bg-sky-50 dark:bg-sky-950/45 text-sky-800 dark:text-sky-200 border-sky-200 dark:border-sky-800/70',
        };
      case 'not_configured':
        return {
          label: 'Not Configured',
          cls: 'bg-rose-50 dark:bg-rose-950/45 text-rose-800 dark:text-rose-200 border-rose-200 dark:border-rose-800/70',
        };
      default:
        return {
          label: 'Checking...',
          cls: 'bg-slate-100 dark:bg-slate-800/80 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700',
        };
    }
  })();

  const canLaunchOAuth = Boolean(gmail?.credentialsConfigured);
  const showReconnect =
    gmailStateKey === 'missing_scope' ||
    gmailStateKey === 'token_expired' ||
    gmailStateKey === 'connected';

  return (
    <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-4 sm:p-6 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-[var(--theme-text-primary)]">
            Integration Configuration Status
          </h2>
          <p className="text-xs text-[var(--theme-text-secondary)] mt-0.5">
            Manage Gmail OTP delivery and review backend service readiness. Secrets and tokens are never shown in the browser.
          </p>
        </div>
        <button
          type="button"
          onClick={() => loadStatus()}
          disabled={loading}
          className="px-3 py-1.5 rounded-lg text-xs font-semibold border border-[var(--theme-border)] bg-[var(--theme-hover-bg)] text-[var(--theme-text-primary)] hover:opacity-90 inline-flex items-center gap-1.5 disabled:opacity-60"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>Refresh Status</span>
        </button>
      </div>

      {errorMsg && (
        <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/45 border border-rose-200 dark:border-rose-800/70 text-xs text-rose-900 dark:text-rose-100">
          {errorMsg}
        </div>
      )}

      {loading && !statusData ? (
        <div className="text-xs text-[var(--theme-text-secondary)] py-2">
          Checking backend integration readiness...
        </div>
      ) : statusData ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
          {/* 1. Gmail API & OTP Delivery */}
          <div className="md:col-span-2 p-4 rounded-xl border border-[var(--theme-border)] bg-[var(--theme-hover-bg)] space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 font-semibold text-[var(--theme-text-primary)]">
                <Mail className="w-4 h-4 text-[var(--theme-accent)] shrink-0" />
                <span>Gmail API &amp; OTP Email Delivery</span>
              </div>
              <span className={`px-2 py-0.5 rounded-md font-semibold border ${gmailBadge.cls}`}>
                {gmailBadge.label}
              </span>
            </div>

            {gmail && (
              <div className="space-y-2 text-[var(--theme-text-secondary)] leading-relaxed">
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 text-[11px]">
                  <div className="p-2 rounded-lg bg-[var(--theme-card-bg)] border border-[var(--theme-border)]">
                    <div className="opacity-75">OAuth Credentials</div>
                    <div className="font-semibold text-[var(--theme-text-primary)] mt-0.5">
                      {gmail.credentialsConfigured ? 'Configured' : 'Missing Secret(s)'}
                    </div>
                  </div>
                  <div className="p-2 rounded-lg bg-[var(--theme-card-bg)] border border-[var(--theme-border)]">
                    <div className="opacity-75">gmail.send Scope</div>
                    <div className="font-semibold text-[var(--theme-text-primary)] mt-0.5">
                      {gmail.sendScopeGranted ? 'Granted' : 'Not Granted'}
                    </div>
                  </div>
                  <div className="p-2 rounded-lg bg-[var(--theme-card-bg)] border border-[var(--theme-border)]">
                    <div className="opacity-75">gmail.readonly Scope</div>
                    <div className="font-semibold text-[var(--theme-text-primary)] mt-0.5">
                      {gmail.readScopeGranted ? 'Granted' : 'Not Granted'}
                    </div>
                  </div>
                  <div className="p-2 rounded-lg bg-[var(--theme-card-bg)] border border-[var(--theme-border)]">
                    <div className="opacity-75">Connected Account</div>
                    <div className="font-semibold text-[var(--theme-text-primary)] mt-0.5 truncate">
                      {gmail.connectedEmail ||
                        (gmail.refreshTokenEnvConfigured
                          ? 'Configured via Server Secret'
                          : 'Not connected')}
                    </div>
                  </div>
                </div>

                {gmail.lastRefreshError && (
                  <div className="p-2.5 rounded-lg bg-rose-50 dark:bg-rose-950/45 border border-rose-200 dark:border-rose-800/70 text-[11px] text-rose-900 dark:text-rose-100">
                    {gmail.lastRefreshError}
                  </div>
                )}

                {gmail.lastOAuthError?.error && (
                  <div className="p-2.5 rounded-lg bg-amber-50 dark:bg-amber-950/45 border border-amber-200 dark:border-amber-800/70 text-[11px] text-amber-900 dark:text-amber-100">
                    Last authorization issue: {gmail.lastOAuthError.error}
                  </div>
                )}

                {gmail.missingEnvVars && gmail.missingEnvVars.length > 0 && (
                  <div className="text-[11px]">
                    <span className="font-semibold text-[var(--theme-text-primary)]">Missing: </span>
                    <span className="font-mono-tabular">{gmail.missingEnvVars.join(', ')}</span>
                  </div>
                )}

                {gmail.setupSteps && gmail.setupSteps.length > 0 && gmailStateKey !== 'connected' && (
                  <ul className="list-disc pl-4 space-y-1 text-[11px]">
                    {gmail.setupSteps.map((step) => (
                      <li key={step}>{step}</li>
                    ))}
                  </ul>
                )}

                {gmail.redirectUri && (
                  <div className="space-y-1 text-[11px]">
                    <div>
                      <span className="opacity-75">API Callback (Authorized Redirect URI): </span>
                      <span className="font-mono-tabular break-all text-[var(--theme-text-primary)]">
                        {gmail.redirectUri}
                      </span>
                    </div>
                    {gmail.redirectUri.startsWith(`${window.location.origin}/`) &&
                      window.location.hostname === 'english-paradise.tzhplayer6.workers.dev' && (
                        <div className="p-2 rounded-lg bg-amber-50 dark:bg-amber-950/45 border border-amber-200 dark:border-amber-800/70 text-amber-900 dark:text-amber-100">
                          This callback points to the frontend Worker instead of the API Worker. Deploy the updated <span className="font-mono-tabular">english-paradise-api</span> Worker so it uses <span className="font-mono-tabular">https://english-paradise-api.tzhplayer6.workers.dev/api/gmail/oauth/callback</span>.
                        </div>
                      )}
                  </div>
                )}
              </div>
            )}

            {gmailActionError && (
              <div className="p-2.5 rounded-lg bg-rose-50 dark:bg-rose-950/45 border border-rose-200 dark:border-rose-800/70 text-[11px] text-rose-900 dark:text-rose-100">
                {gmailActionError}
              </div>
            )}

            {gmailActionNotice && (
              <div className="p-2.5 rounded-lg bg-sky-50 dark:bg-sky-950/45 border border-sky-200 dark:border-sky-800/70 text-[11px] text-sky-900 dark:text-sky-100">
                {gmailActionNotice}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2 pt-1">
              {canLaunchOAuth && (
                <button
                  type="button"
                  onClick={() => void handlePrepareGmailOAuth()}
                  disabled={gmailActionBusy}
                  className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-[var(--theme-accent)] text-white hover:opacity-90 inline-flex items-center gap-1.5 disabled:opacity-60"
                >
                  <Link2 className="w-3.5 h-3.5" />
                  <span>{showReconnect ? 'Reconnect Gmail' : 'Connect Gmail'}</span>
                </button>
              )}

              {gmailHandoffUrl && (
                <a
                  href={gmailHandoffUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-emerald-600 text-white hover:bg-emerald-700 inline-flex items-center gap-1.5"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>Open Google Authorization</span>
                </a>
              )}

              {gmail?.oauthSessionConnected && !gmailDisconnectConfirm && (
                <button
                  type="button"
                  onClick={() => setGmailDisconnectConfirm(true)}
                  disabled={gmailActionBusy}
                  className="px-3 py-1.5 rounded-lg text-xs font-semibold border border-rose-300 dark:border-rose-800 text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/40 disabled:opacity-60"
                >
                  Disconnect
                </button>
              )}

              {gmail?.oauthSessionConnected && gmailDisconnectConfirm && (
                <div className="inline-flex items-center gap-1.5">
                  <span className="text-[11px] text-rose-700 dark:text-rose-300 font-semibold">
                    Disconnect Gmail OTP?
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleDisconnectGmail()}
                    disabled={gmailActionBusy}
                    className="px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-rose-600 text-white hover:bg-rose-700 disabled:opacity-60"
                  >
                    Confirm
                  </button>
                  <button
                    type="button"
                    onClick={() => setGmailDisconnectConfirm(false)}
                    disabled={gmailActionBusy}
                    className="px-2.5 py-1 rounded-lg text-[11px] font-semibold border border-[var(--theme-border)] text-[var(--theme-text-primary)]"
                  >
                    Cancel
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* 2. Payment Verification Core */}
          <div className="p-4 rounded-xl border border-[var(--theme-border)] bg-[var(--theme-hover-bg)] space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 font-semibold text-[var(--theme-text-primary)]">
                <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                <span>Membership Payment Verification</span>
              </div>
              <span className="px-2 py-0.5 rounded-md font-semibold bg-emerald-50 dark:bg-emerald-950/45 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/70">
                {statusData.paymentVerification.label}
              </span>
            </div>
            <p className="text-[var(--theme-text-secondary)] leading-relaxed">
              {statusData.paymentVerification.note}
            </p>
          </div>

          {/* 3. Cloudflare R2 */}
          <div className="p-4 rounded-xl border border-[var(--theme-border)] bg-[var(--theme-hover-bg)] space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 font-semibold text-[var(--theme-text-primary)]">
                <HardDrive className="w-4 h-4 text-[var(--theme-accent)] shrink-0" />
                <span>Cloudflare R2 Storage</span>
              </div>
              <span
                className={`px-2 py-0.5 rounded-md font-semibold border ${
                  statusData.r2.active
                    ? 'bg-emerald-50 dark:bg-emerald-950/45 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/70'
                    : 'bg-slate-100 dark:bg-slate-800/80 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                }`}
              >
                {statusData.r2.label}
              </span>
            </div>
            <p className="text-[var(--theme-text-secondary)] leading-relaxed">{statusData.r2.note}</p>
            {!statusData.r2.active && (
              <div className="text-[11px] text-[var(--theme-text-secondary)]">
                Optional later: <span className="font-mono-tabular">R2_ENABLED=true</span> with{' '}
                <span className="font-mono-tabular">R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET_NAME</span>
              </div>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function AdminAnnouncementsTab({
  users,
  history,
  onSend,
}: {
  users: UserProfile[];
  history: AppNotification[];
  onSend: (payload: {
    type: NotificationType;
    title: string;
    message: string;
    targetMode: 'all' | 'selected';
    targetUserIds?: string[];
    actionRoute?: string;
  }) => Promise<void>;
}) {
  const [notifType, setNotifType] = useState<NotificationType>('announcement');
  const [title, setTitle] = useState('');
  const [message, setMessage] = useState('');
  const [actionRoute, setActionRoute] = useState('');
  const [targetMode, setTargetMode] = useState<'all' | 'selected'>('all');
  const [selectedUserIds, setSelectedUserIds] = useState<string[]>([]);
  const [studentSearch, setStudentSearch] = useState('');
  const [sending, setSending] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const studentAccounts = users.filter((u) => u.role !== 'admin');
  const filteredStudents = studentAccounts.filter((u) => {
    const q = studentSearch.trim().toLowerCase();
    if (!q) return true;
    return (
      u.displayName.toLowerCase().includes(q) ||
      u.email.toLowerCase().includes(q)
    );
  });

  const userByUid = new Map(users.map((u) => [u.uid, u]));

  const toggleUserSelection = (uid: string) => {
    setSelectedUserIds((prev) =>
      prev.includes(uid) ? prev.filter((id) => id !== uid) : [...prev, uid]
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    if (!title.trim() || !message.trim()) {
      setErrorMsg('Please enter both a title and message.');
      return;
    }
    if (targetMode === 'selected' && selectedUserIds.length === 0) {
      setErrorMsg('Please select at least one student.');
      return;
    }
    setSending(true);
    try {
      await onSend({
        type: notifType,
        title,
        message,
        targetMode,
        targetUserIds: targetMode === 'selected' ? selectedUserIds : undefined,
        actionRoute: actionRoute.trim() || undefined,
      });
      setTitle('');
      setMessage('');
      setActionRoute('');
      setSelectedUserIds([]);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to send notification.');
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
      <form
        onSubmit={handleSubmit}
        className="lg:col-span-6 bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-5 sm:p-6 space-y-4"
      >
        <div>
          <h2 className="text-lg font-semibold text-[var(--theme-text-primary)]">Send Student Announcement</h2>
          <p className="text-xs text-[var(--theme-text-secondary)] mt-0.5">
            Broadcast announcements, new lesson alerts, material uploads, or membership reminders to all students or selected individuals.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-semibold text-[var(--theme-text-primary)] mb-1">
              Notification Category
            </label>
            <select
              value={notifType}
              onChange={(e) => setNotifType(e.target.value as NotificationType)}
              className="w-full min-h-[40px] px-3 py-2 text-sm bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg"
            >
              <option value="announcement">Admin Announcement</option>
              <option value="lesson">New Lesson Announcement</option>
              <option value="material">New Learning Material</option>
              <option value="expiry">Membership Expiry Reminder</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-semibold text-[var(--theme-text-primary)] mb-1">
              Link Route (Optional)
            </label>
            <input
              type="text"
              maxLength={160}
              placeholder="e.g. /listening or /membership"
              value={actionRoute}
              onChange={(e) => setActionRoute(e.target.value)}
              className="w-full min-h-[40px] px-3 py-2 text-sm bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg"
            />
          </div>
        </div>

        <div>
          <label className="block text-xs font-semibold text-[var(--theme-text-primary)] mb-1">Title</label>
          <input
            type="text"
            maxLength={160}
            required
            placeholder="e.g., Live Speaking Workshop This Saturday"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className="w-full min-h-[40px] px-3 py-2 text-sm bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg"
          />
        </div>

        <div>
          <label className="block text-xs font-semibold text-[var(--theme-text-primary)] mb-1">Message</label>
          <textarea
            rows={4}
            maxLength={2000}
            required
            placeholder="Write the full announcement details for your students..."
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            className="w-full p-3 text-sm bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg"
          />
        </div>

        <div className="space-y-3 pt-2 border-t border-[var(--theme-border)]">
          <label className="block text-xs font-semibold text-[var(--theme-text-primary)]">Recipients</label>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setTargetMode('all')}
              className={`min-h-[38px] px-4 py-1.5 rounded-lg text-xs font-semibold border ${
                targetMode === 'all'
                  ? 'bg-[var(--theme-button-bg)] text-[var(--theme-button-text)] border-[var(--theme-button-bg)]'
                  : 'bg-[var(--theme-card-bg)] text-[var(--theme-text-primary)] border-[var(--theme-border)]'
              }`}
            >
              All Students
            </button>
            <button
              type="button"
              onClick={() => setTargetMode('selected')}
              className={`min-h-[38px] px-4 py-1.5 rounded-lg text-xs font-semibold border ${
                targetMode === 'selected'
                  ? 'bg-[var(--theme-button-bg)] text-[var(--theme-button-text)] border-[var(--theme-button-bg)]'
                  : 'bg-[var(--theme-card-bg)] text-[var(--theme-text-primary)] border-[var(--theme-border)]'
              }`}
            >
              Selected Students ({selectedUserIds.length})
            </button>
          </div>

          {targetMode === 'selected' && (
            <div className="p-3 rounded-xl bg-[var(--theme-hover-bg)] border border-[var(--theme-border)] space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <input
                  type="search"
                  value={studentSearch}
                  onChange={(e) => setStudentSearch(e.target.value)}
                  placeholder="Search students by name or email..."
                  className="flex-1 min-w-[180px] min-h-[36px] px-3 py-1.5 text-xs bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg"
                />
                <div className="flex items-center gap-2 text-xs">
                  <button
                    type="button"
                    onClick={() => setSelectedUserIds(filteredStudents.map((s) => s.uid))}
                    className="font-semibold text-[#1D4ED8] dark:text-blue-400 hover:underline"
                  >
                    Select Filtered
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedUserIds([])}
                    className="font-semibold text-[var(--theme-text-secondary)] hover:underline"
                  >
                    Clear
                  </button>
                </div>
              </div>
              <div className="max-h-48 overflow-y-auto divide-y divide-[var(--theme-border)] bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-lg">
                {filteredStudents.length === 0 ? (
                  <div className="p-3 text-xs text-[var(--theme-text-secondary)]">No matching students found.</div>
                ) : (
                  filteredStudents.map((u) => {
                    const checked = selectedUserIds.includes(u.uid);
                    return (
                      <label
                        key={u.uid}
                        className="flex items-center justify-between gap-2 px-3 py-2 text-xs cursor-pointer hover:bg-[var(--theme-hover-bg)]"
                      >
                        <span className="inline-flex items-center gap-2 min-w-0">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleUserSelection(u.uid)}
                          />
                          <span className="font-semibold text-[var(--theme-text-primary)] truncate">
                            {u.displayName}
                          </span>
                          <span className="text-[var(--theme-text-secondary)] truncate">({u.email})</span>
                        </span>
                        <span className="text-[11px] font-mono-tabular text-[var(--theme-text-secondary)] capitalize shrink-0">
                          {u.membershipStatus}
                        </span>
                      </label>
                    );
                  })
                )}
              </div>
            </div>
          )}
        </div>

        {errorMsg && (
          <div className="p-3 rounded-lg bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-xs text-rose-800 dark:text-rose-200">
            {errorMsg}
          </div>
        )}

        <button
          type="submit"
          disabled={sending}
          className="min-h-[44px] px-5 py-2.5 bg-[var(--theme-button-bg)] hover:opacity-90 text-[var(--theme-button-text)] text-xs font-semibold rounded-lg inline-flex items-center gap-2 disabled:opacity-60"
        >
          <Send className="w-3.5 h-3.5" />
          <span>{sending ? 'Sending...' : 'Send Notification'}</span>
        </button>
      </form>

      <div className="lg:col-span-6 bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-5 sm:p-6 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-lg font-semibold text-[var(--theme-text-primary)]">
            Sent Notification History ({history.length})
          </h2>
        </div>

        {history.length === 0 ? (
          <p className="text-sm text-[var(--theme-text-secondary)]">
            No announcements sent yet. Use the form on the left to notify all students or selected accounts.
          </p>
        ) : (
          <div className="divide-y divide-[var(--theme-border)] max-h-[600px] overflow-y-auto editor-scroll">
            {history.map((item) => {
              const recipientUser = item.targetUserId ? userByUid.get(item.targetUserId) : undefined;
              const ms = timestampToMillis(item.createdAt);
              const dateLabel =
                ms > 0
                  ? new Date(ms).toLocaleDateString(undefined, {
                      month: 'short',
                      day: 'numeric',
                    })
                  : '';
              return (
                <div key={item.id} className="py-3.5 space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--theme-text-secondary)]">
                    <span className="capitalize font-semibold text-[var(--theme-accent)]">{item.type}</span>
                    <span className="font-mono-tabular">
                      {item.targetType === 'all'
                        ? 'All Students'
                        : recipientUser
                          ? `To: ${recipientUser.displayName}`
                          : 'Selected Student'}
                      {dateLabel ? ` · ${dateLabel}` : ''}
                    </span>
                  </div>
                  <div className="text-sm font-semibold text-[var(--theme-text-primary)]">{item.title}</div>
                  <p className="text-xs text-[var(--theme-text-secondary)] line-clamp-2">{item.message}</p>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
