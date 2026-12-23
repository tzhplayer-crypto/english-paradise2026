import React, { useState } from 'react';
import {
  AlertTriangle,
  Archive,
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
  Trash2,
  Upload,
  Users,
  UserX,
  X,
} from 'lucide-react';
import { sanitizeId, timestampToMillis, useApp } from '../context/AppContext';
import { LessonVideoPlayer } from '../components/LessonVideoPlayer';
import { SectionManagerPanel } from '../components/admin/SectionManagerPanel';
import { NavigationManagerPanel } from '../components/admin/NavigationManagerPanel';
import { ThemeCustomizerPanel } from '../components/admin/ThemeCustomizerPanel';
import { ALL_SKILL_MODULES, GENERATED_IMAGES } from '../data/defaultSeed';
import {
  sanitizeDisplayUrl,
  uploadImageAsset,
  uploadPaymentQrAsset,
  uploadScopedFile,
  validatePaymentScreenshotFile,
  type UploadScope,
} from '../utils/mediaUpload';
import { parseVideoSource } from '../utils/youtube';
import { getApiBaseUrl, isBackendProtectedApiUrl, resolveApiUrl } from '../utils/apiClient';
import { auth } from '../firebase';
import { resolveEffectiveExpiryMs } from '../utils/membershipExpiry';
import type {
  AdminEmailDiagnostics,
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
  | 'navigation'
  | 'editor'
  | 'requests'
  | 'announcements'
  | 'lessons'
  | 'writing'
  | 'media'
  | 'students'
  | 'memberships'
  | 'settings';

export function AdminDashboardPage({ initialTab }: { initialTab?: string }) {
  const {
    authReady,
    firebaseUser,
    isAdmin,
    isTeacher,
    signIn,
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
  const [gmailQueryError, setGmailQueryError] = useState('');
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

  React.useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const gmailStatus = params.get('gmail');
    const gmailErr = params.get('gmail_error');
    if (gmailStatus === 'connected') {
      setTab('integrations');
      setGmailQueryError('');
      setToast('Gmail API read & send permissions connected.');
      params.delete('gmail');
      const nextUrl =
        window.location.pathname + (params.toString() ? `?${params.toString()}` : '');
      window.history.replaceState({}, '', nextUrl);
    } else if (gmailErr) {
      setTab('integrations');
      setGmailQueryError(gmailErr);
      params.delete('gmail_error');
      const nextUrl =
        window.location.pathname + (params.toString() ? `?${params.toString()}` : '');
      window.history.replaceState({}, '', nextUrl);
    }
  }, []);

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
        resolvedUrl.includes('/api/private/payment-proofs/ik-') &&
        !resolvedUrl.includes('delivery=')
          ? `${resolvedUrl}${resolvedUrl.includes('?') ? '&' : '?'}delivery=stream`
          : resolvedUrl;
      const res = await fetch(fetchUrl, {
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
          Verifying administrator session...
        </div>
      </main>
    );
  }

  if (!firebaseUser) {
    return (
      <main className="max-w-[560px] mx-auto px-4 sm:px-6 py-12 sm:py-20">
        <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-6 sm:p-8 text-center space-y-4">
          <p className="text-xs font-semibold text-[var(--theme-accent)]">Protected Management Console</p>
          <h1 className="font-display text-2xl sm:text-3xl font-semibold text-[var(--theme-text-primary)]">
            Administrator Sign-In
          </h1>
          <p className="text-sm text-[var(--theme-text-secondary)] leading-relaxed">
            Sign in with the authorized Google administrator account to manage EClub4U navigation, sections, lessons, and membership verifications.
          </p>
          {authError && (
            <div className="p-3 rounded-lg bg-rose-50 dark:bg-rose-950/45 border border-rose-200 dark:border-rose-800/70 text-xs text-rose-700 dark:text-rose-200">
              {authError}
            </div>
          )}
          <button
            type="button"
            disabled={signingIn}
            onClick={async () => {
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
            {signingIn ? 'Opening Google Sign-In...' : 'Sign In with Google'}
          </button>
        </div>
      </main>
    );
  }

  if (!isTeacher) {
    return (
      <main className="max-w-[640px] mx-auto px-4 sm:px-6 py-12 sm:py-20 text-center space-y-4">
        <h1 className="font-display text-2xl sm:text-3xl font-semibold text-[var(--theme-text-primary)]">
          Access Restricted
        </h1>
        <p className="text-sm text-[var(--theme-text-secondary)]">
          Your account ({firebaseUser.email}) is a standard student account and does not have administrator permissions.
        </p>
        <div className="flex flex-wrap items-center justify-center gap-3">
          <button
            type="button"
            onClick={() => navigate({ name: 'portal' })}
            className="px-5 py-2.5 bg-[var(--theme-button-bg)] hover:opacity-90 text-[var(--theme-button-text)] text-sm font-semibold rounded-lg"
          >
            Open Student Portal
          </button>
          <button
            type="button"
            onClick={() => navigate({ name: 'home' })}
            className="px-5 py-2.5 border border-[var(--theme-border)] text-[var(--theme-text-primary)] hover:bg-[var(--theme-hover-bg)] text-sm font-semibold rounded-lg"
          >
            Return Home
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
    { id: 'overview', label: 'Overview', icon: <Layers className="w-4 h-4" />, adminOnly: true },
    { id: 'integrations', label: 'Integrations', icon: <Link2 className="w-4 h-4" />, adminOnly: true },
    { id: 'sections', label: 'Website Sections', icon: <LayoutTemplate className="w-4 h-4" />, adminOnly: true },
    { id: 'navigation', label: 'Navigation Menu', icon: <Compass className="w-4 h-4" />, adminOnly: true },
    { id: 'editor', label: 'Theme & Editor', icon: <Palette className="w-4 h-4" />, adminOnly: true },
    {
      id: 'requests',
      label: `Membership Requests (${pendingPurchases})`,
      icon: <CreditCard className="w-4 h-4" />,
      adminOnly: true,
    },
    { id: 'announcements', label: 'Announcements', icon: <Megaphone className="w-4 h-4" />, adminOnly: true },
    { id: 'lessons', label: 'Lessons & Levels', icon: <Database className="w-4 h-4" />, adminOnly: true },
    { id: 'writing', label: `Writing Review (${pendingReviews})`, icon: <PenTool className="w-4 h-4" /> },
    { id: 'media', label: 'Media Library', icon: <FolderOpen className="w-4 h-4" />, adminOnly: true },
    { id: 'students', label: 'Users & Roles', icon: <Users className="w-4 h-4" />, adminOnly: true },
    { id: 'memberships', label: `Plan & Inbox (${unreadMessages})`, icon: <Mail className="w-4 h-4" />, adminOnly: true },
    { id: 'settings', label: 'Site Settings', icon: <Settings className="w-4 h-4" />, adminOnly: true },
  ];

  return (
    <main className="max-w-[1360px] mx-auto px-4 sm:px-6 py-6 sm:py-10 space-y-6 sm:space-y-8">
      {/* Top Admin Header with Dedicated EDIT WEBSITE Button */}
      <div className="bg-[#0F2342] dark:bg-[#111C33] dark:border dark:border-[var(--theme-border)] text-white rounded-2xl p-5 sm:p-8 flex flex-col lg:flex-row lg:items-center justify-between gap-5 sm:gap-6">
        <div>
          <p className="text-xs font-semibold text-amber-400 mb-1">
            {isAdmin ? 'Administrator & Visual CMS' : 'Teacher Review Console'}
          </p>
          <h1 className="font-display text-2xl sm:text-3xl font-semibold">
            EClub4U Management Dashboard
          </h1>
          <p className="text-sm text-slate-300 mt-1">
            Customize navigation, add or edit website sections, manage themes, verify payments, and review student writing without writing code.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 shrink-0">
          {isAdmin && (
            <button
              type="button"
              onClick={() => navigate({ name: 'editor', pageId: 'home' })}
              className="px-6 py-3.5 bg-amber-600 hover:bg-amber-500 text-white text-sm font-bold rounded-xl inline-flex items-center gap-2.5 shadow-lg transition-colors whitespace-nowrap"
            >
              <Edit3 className="w-4 h-4" />
              <span>EDIT WEBSITE</span>
            </button>
          )}
        </div>
      </div>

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

          <AdminIntegrationsStatusPanel onToast={showToast} initialGmailError={gmailQueryError} />
        </div>
      )}

      {/* TAB: ADMIN INTEGRATIONS */}
      {tab === 'integrations' && isAdmin && (
        <div className="space-y-6">
          <AdminIntegrationsStatusPanel onToast={showToast} initialGmailError={gmailQueryError} />
          <AdminEmailNotificationSettings onToast={showToast} />
        </div>
      )}

      {/* TAB: WEBSITE SECTIONS MANAGER */}
      {tab === 'sections' && isAdmin && <SectionManagerPanel onToast={showToast} />}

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
                          {s.paymentMethod && <span>Method: {s.paymentMethod}</span>}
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
                          <div className="p-2.5 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/70 text-[11px] text-rose-800 dark:text-rose-200 flex flex-wrap items-center justify-between gap-2">
                            <span className="min-w-0 break-words">
                              <strong>Gmail Delivery Failed:</strong>{' '}
                              {s.emailNotificationError ||
                                'Email could not be delivered via Gmail API.'}
                            </span>
                            <button
                              type="button"
                              onClick={() => setTab('integrations')}
                              className="px-2.5 py-1 rounded bg-white dark:bg-slate-900 border border-rose-300 dark:border-rose-700 text-rose-800 dark:text-rose-200 font-semibold hover:opacity-90 shrink-0"
                            >
                              Check Gmail Integrations
                            </button>
                          </div>
                        )}

                        {s.paymentOcrStatus && (() => {
                          const ocr = (s.paymentOcrResult || {}) as {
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
                              receiverName?: boolean;
                              receiverPhone?: boolean;
                              amount?: boolean;
                              currency?: boolean;
                              paymentDate?: boolean;
                            };
                          };
                          const isApproved = s.paymentOcrStatus === 'completed';
                          const isFailed = s.paymentOcrStatus === 'failed';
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
                              {(ocr.receiverName || ocr.receiverPhone || typeof ocr.amount === 'number' || ocr.transactionId || ocr.transactionDate || ocr.dateValidation) && (
                                <div className="flex flex-wrap gap-x-3 gap-y-0.5">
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
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
          <div className="lg:col-span-5 bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-4 sm:p-6 space-y-3">
            <h2 className="text-lg font-semibold text-[var(--theme-text-primary)]">
              Student Writing Submissions ({allSubmissions.length})
            </h2>
            {allSubmissions.length === 0 ? (
              <p className="text-sm text-[var(--theme-text-secondary)]">No student writing assignments submitted yet.</p>
            ) : (
              <div className="divide-y divide-[var(--theme-border)]">
                {allSubmissions.map((sub) => (
                  <button
                    key={sub.id}
                    type="button"
                    onClick={() => {
                      setActiveSub(sub);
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
                    <div className="flex items-center justify-between text-xs mb-1">
                      <span className="font-semibold text-[var(--theme-text-primary)]">{sub.studentName}</span>
                      <span className="capitalize font-mono-tabular text-amber-700 dark:text-amber-300">
                        {sub.status.replace('_', ' ')}
                      </span>
                    </div>
                    <div className="text-xs text-[var(--theme-text-secondary)] truncate">{sub.lessonTitle}</div>
                    <div className="text-[11px] text-[var(--theme-text-secondary)] opacity-80 font-mono-tabular">
                      {sub.wordCount} words
                    </div>
                  </button>
                ))}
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
                <div className="border-b border-[var(--theme-border)] pb-3">
                  <div className="text-xs text-[var(--theme-text-secondary)]">
                    {activeSub.studentName} ({activeSub.studentEmail}) · {activeSub.wordCount} words
                  </div>
                  <h3 className="text-lg font-semibold text-[var(--theme-text-primary)] mt-1">
                    {activeSub.lessonTitle}
                  </h3>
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
                        `Writing Attachment - ${activeSub.studentName}`,
                        true
                      )
                    }
                    className="inline-block text-xs font-semibold text-[#1D4ED8] dark:text-blue-400 hover:underline"
                  >
                    Open / Download Student Attachment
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
                      await reviewWritingSubmission(activeSub.id, {
                        teacherFeedback,
                        overallScore: total,
                        rubricScores: rubric,
                        status: reviewStatus,
                      });
                      showToast('Feedback published to student portal.');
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
              </div>
            ))}
          </div>

          {/* Desktop/Tablet table view */}
          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-left text-sm min-w-[680px]">
              <thead className="border-b border-[var(--theme-border)] text-xs text-[var(--theme-text-secondary)]">
                <tr>
                  <th className="py-2.5 pr-4">Name</th>
                  <th className="py-2.5 pr-4">Email</th>
                  <th className="py-2.5 pr-4">Level</th>
                  <th className="py-2.5 pr-4">Membership Plan</th>
                  <th className="py-2.5">Role</th>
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
                    <td className="py-3">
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
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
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
                Configure the payment method, account holder, account number, QR code image, and
                instructions shown inside the “Get Lifetime Access” payment submission modal.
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
              onUploadQr={async (file) => {
                const res = await uploadPaymentQrAsset(file);
                await addMediaItem({
                  id: sanitizeId(`media_qr_${Date.now()}`),
                  name: file.name,
                  url: res.url,
                  category: 'image',
                  mimeType: res.mimeType,
                  sizeBytes: res.sizeBytes,
                  altText: 'Payment QR code',
                  isPublished: true,
                  uploadedBy: firebaseUser.uid,
                });
                return res;
              }}
              onSave={async (paymentConfig) => {
                await saveSiteSettings({ ...siteSettings, paymentConfig });
                showToast('Saved payment account and transfer instructions.');
              }}
            />
          </div>

          <AdminIntegrationsStatusPanel onToast={showToast} initialGmailError={gmailQueryError} />

          <AdminEmailNotificationSettings onToast={showToast} />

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

          <div className="xl:col-span-12">
            <AdminIntegrationsStatusPanel onToast={showToast} initialGmailError={gmailQueryError} />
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

function PaymentConfigEditor({
  initialConfig,
  onUploadQr,
  onSave,
}: {
  initialConfig: PaymentConfig;
  onUploadQr: (
    file: File
  ) => Promise<{ url: string; firebaseStorageError?: string }>;
  onSave: (cfg: PaymentConfig) => Promise<void>;
}) {
  const [cfg, setCfg] = useState<PaymentConfig>(initialConfig);
  const [uploadingQr, setUploadingQr] = useState(false);
  const [saving, setSaving] = useState(false);
  const [qrErr, setQrErr] = useState('');
  const [storageDiag, setStorageDiag] = useState('');

  React.useEffect(() => {
    setCfg(initialConfig);
  }, [initialConfig]);

  const safeQr = sanitizeDisplayUrl(cfg.qrImageUrl);

  const handleQrFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setQrErr('');
    setStorageDiag('');
    setUploadingQr(true);
    try {
      const res = await onUploadQr(file);
      setCfg((prev) => ({ ...prev, qrImageUrl: res.url }));
      if (res.firebaseStorageError) setStorageDiag(res.firebaseStorageError);
    } catch (err) {
      setQrErr(err instanceof Error ? err.message : 'Unable to upload QR image.');
    } finally {
      setUploadingQr(false);
    }
  };

  return (
    <div className="p-4 sm:p-6 rounded-xl border border-[var(--theme-border)] space-y-4 text-xs bg-[var(--theme-hover-bg)]">
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div>
          <label className="block font-semibold text-[var(--theme-text-primary)] mb-1">Payment Method Name</label>
          <input
            type="text"
            placeholder="e.g. KBZPay / Bank Transfer"
            value={cfg.methodName}
            onChange={(e) => setCfg({ ...cfg, methodName: e.target.value })}
            className="w-full min-h-[40px] px-3 py-2 border border-[var(--theme-border)] rounded-lg bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)]"
          />
        </div>
        <div>
          <label className="block font-semibold text-[var(--theme-text-primary)] mb-1">Account Holder Name</label>
          <input
            type="text"
            placeholder="Registered account owner name"
            value={cfg.accountHolderName}
            onChange={(e) => setCfg({ ...cfg, accountHolderName: e.target.value })}
            className="w-full min-h-[40px] px-3 py-2 border border-[var(--theme-border)] rounded-lg bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)]"
          />
        </div>
        <div>
          <label className="block font-semibold text-[var(--theme-text-primary)] mb-1">Account Number / Phone</label>
          <input
            type="text"
            placeholder="Account or wallet number"
            value={cfg.accountNumber}
            onChange={(e) => setCfg({ ...cfg, accountNumber: e.target.value })}
            className="w-full min-h-[40px] px-3 py-2 border border-[var(--theme-border)] rounded-lg bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] font-mono-tabular"
          />
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-start">
        <div>
          <label className="block font-semibold text-[var(--theme-text-primary)] mb-1">
            Clear Payment Instructions
          </label>
          <textarea
            rows={4}
            placeholder="Step-by-step instructions shown to learners before submitting their payment screenshot..."
            value={cfg.instructions}
            onChange={(e) => setCfg({ ...cfg, instructions: e.target.value })}
            className="w-full p-3 border border-[var(--theme-border)] rounded-lg bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)]"
          />
        </div>

        <div className="space-y-2.5 bg-[var(--theme-card-bg)] p-3.5 rounded-xl border border-[var(--theme-border)]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-[var(--theme-text-primary)]">Payment QR / Scan Image</span>
            <div className="flex items-center gap-2">
              <label className="px-3 py-1.5 bg-[var(--theme-button-bg)] text-[var(--theme-button-text)] font-semibold rounded-lg cursor-pointer inline-flex items-center gap-1.5 hover:opacity-90">
                <Upload className="w-3.5 h-3.5" />
                <span>{uploadingQr ? 'Uploading...' : safeQr ? 'Replace QR' : 'Upload QR'}</span>
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp,image/gif"
                  disabled={uploadingQr}
                  onChange={handleQrFile}
                  className="hidden"
                />
              </label>
              {safeQr && (
                <button
                  type="button"
                  onClick={() => setCfg((prev) => ({ ...prev, qrImageUrl: '' }))}
                  className="px-2.5 py-1.5 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 font-semibold rounded-lg"
                >
                  Remove
                </button>
              )}
            </div>
          </div>

          {safeQr ? (
            <img
              src={safeQr}
              alt="Payment QR preview"
              className="max-h-36 w-auto rounded-lg border border-[var(--theme-border)] object-contain"
            />
          ) : (
            <p className="text-[11px] text-[var(--theme-text-secondary)]">
              No QR code uploaded yet. Upload your QR image or leave blank if using account number
              only.
            </p>
          )}
          {qrErr && <div className="text-rose-700 dark:text-rose-300">{qrErr}</div>}
          {storageDiag && (
            <div className="p-2 rounded bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-800 text-[11px] text-amber-900 dark:text-amber-200">
              {storageDiag}
            </div>
          )}
        </div>
      </div>

      <div className="flex justify-end">
        <button
          type="button"
          disabled={saving || uploadingQr}
          onClick={async () => {
            setSaving(true);
            try {
              await onSave(cfg);
            } finally {
              setSaving(false);
            }
          }}
          className="w-full sm:w-auto min-h-[44px] px-6 py-2.5 bg-[var(--theme-button-bg)] hover:opacity-90 text-[var(--theme-button-text)] font-semibold rounded-lg disabled:opacity-60"
        >
          {saving ? 'Saving Payment Settings...' : 'Save Payment Settings'}
        </button>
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
      const res = await fetch(resolveApiUrl('/api/admin/cfo/auto-approval'), {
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
      const res = await fetch(resolveApiUrl('/api/admin/cfo/auto-approval'), {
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
      const res = await fetch(resolveApiUrl(endpoint), {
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

function AdminEmailNotificationSettings({ onToast }: { onToast: (msg: string) => void }) {
  const { firebaseUser, isAdmin } = useApp();
  const [loading, setLoading] = useState(true);
  const [notificationEmail, setNotificationEmail] = useState('');
  const [enabled, setEnabled] = useState(true);
  const [diagnostics, setDiagnostics] = useState<AdminEmailDiagnostics | null>(null);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [statusFeedback, setStatusFeedback] = useState<{
    ok: boolean;
    message: string;
    missingEnvVars?: string[];
    setupSteps?: string[];
  } | null>(null);

  const loadSettings = React.useCallback(async () => {
    if (!firebaseUser || !isAdmin) return;
    setLoading(true);
    try {
      const token = await firebaseUser.getIdToken();
      const res = await fetch(resolveApiUrl('/api/admin/email-settings'), {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.error || 'Unable to load admin email settings.');
      }
      const diag = data as AdminEmailDiagnostics;
      setDiagnostics(diag);
      setNotificationEmail(diag.adminNotificationEmail || '');
      setEnabled(diag.enabled !== false);
    } catch (err) {
      setStatusFeedback({
        ok: false,
        message: err instanceof Error ? err.message : 'Unable to load admin email settings.',
      });
    } finally {
      setLoading(false);
    }
  }, [firebaseUser, isAdmin]);

  React.useEffect(() => {
    loadSettings();
  }, [loadSettings]);

  if (!isAdmin || !firebaseUser) return null;

  const handleSave = async () => {
    setStatusFeedback(null);
    setSaving(true);
    try {
      const token = await firebaseUser.getIdToken();
      const res = await fetch(resolveApiUrl('/api/admin/email-settings'), {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          notificationEmail: notificationEmail.trim(),
          enabled,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.error || 'Unable to save admin notification email.');
      }
      const diag = data as AdminEmailDiagnostics;
      setDiagnostics(diag);
      setNotificationEmail(diag.adminNotificationEmail || notificationEmail.trim());
      setEnabled(diag.enabled !== false);
      onToast(`Saved Admin Gmail recipient: ${diag.adminNotificationEmail}`);
    } catch (err) {
      setStatusFeedback({
        ok: false,
        message: err instanceof Error ? err.message : 'Unable to save notification email settings.',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleSendTestEmail = async () => {
    setStatusFeedback(null);
    setTesting(true);
    try {
      const token = await firebaseUser.getIdToken();
      const res = await fetch(resolveApiUrl('/api/admin/email-settings/test'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          notificationEmail: notificationEmail.trim(),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok) {
        setStatusFeedback({
          ok: false,
          message:
            data?.error ||
            'Unable to send test notification email. Check email service configuration below.',
          missingEnvVars: Array.isArray(data?.missingEnvVars) ? data.missingEnvVars : undefined,
          setupSteps: Array.isArray(data?.setupSteps) ? data.setupSteps : undefined,
        });
        return;
      }
      setStatusFeedback({
        ok: true,
        message: `Test notification email with sample payment screenshot sent via Gmail API to ${data.recipient || notificationEmail.trim()}${data.emailId ? ` (Gmail Message ID: ${data.emailId})` : ''}. Check your Gmail inbox.`,
      });
    } catch (err) {
      setStatusFeedback({
        ok: false,
        message: err instanceof Error ? err.message : 'Unable to send test notification email.',
      });
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-4 sm:p-6 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-[var(--theme-text-primary)]">
            Admin Gmail Payment Notification Settings
          </h2>
          <p className="text-xs text-[var(--theme-text-secondary)] mt-0.5">
            Receive student membership payment details and attached transfer screenshots directly in your Admin Gmail inbox via Gmail API (processed in memory with zero disk, R2, or Firebase storage).
          </p>
        </div>
        {diagnostics && (
          <span
            className={`px-2.5 py-1 rounded-lg text-xs font-semibold border shrink-0 ${
              diagnostics.gmailSendConfigured
                ? 'bg-emerald-50 dark:bg-emerald-950/45 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/70'
                : 'bg-amber-50 dark:bg-amber-950/45 text-amber-800 dark:text-amber-200 border-amber-200 dark:border-amber-800/70'
            }`}
          >
            {diagnostics.gmailSendConfigured
              ? 'Gmail API Send Ready'
              : diagnostics.gmailReconnectRequired
                ? 'Reconnect Gmail Required'
                : 'Gmail OAuth Required'}
          </span>
        )}
      </div>

      {loading ? (
        <div className="text-xs text-[var(--theme-text-secondary)] py-2">
          Checking Gmail API delivery configuration...
        </div>
      ) : (
        <div className="p-4 sm:p-5 rounded-xl bg-[var(--theme-hover-bg)] border border-[var(--theme-border)] space-y-4 text-xs">
          {diagnostics && !diagnostics.gmailSendConfigured && (
            <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/45 border border-amber-200 dark:border-amber-800/70 text-amber-950 dark:text-amber-100 space-y-1.5">
              <div className="font-semibold flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0" />
                <span>
                  {diagnostics.gmailReconnectRequired
                    ? 'Gmail reconnection required — missing gmail.send permission'
                    : `Direct Gmail delivery is not active yet — ${diagnostics.missingEnvVars.join(', ') || 'Connect Gmail in Integrations'}`}
                </span>
              </div>
              {diagnostics.setupSteps.length > 0 && (
                <ul className="list-disc pl-5 space-y-1 text-[11px] leading-relaxed">
                  {diagnostics.setupSteps.map((step, idx) => (
                    <li key={idx}>{step}</li>
                  ))}
                </ul>
              )}
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            <div>
              <label
                htmlFor="admin-notif-email"
                className="block font-semibold text-[var(--theme-text-primary)] mb-1"
              >
                Admin Notification Gmail Address
              </label>
              <input
                id="admin-notif-email"
                type="email"
                value={notificationEmail}
                onChange={(e) => setNotificationEmail(e.target.value)}
                placeholder="tzhplayer6@gmail.com"
                className="w-full min-h-[42px] px-3 py-2 border border-[var(--theme-border)] rounded-lg bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] text-sm"
              />
            </div>

            <div className="flex flex-col justify-between gap-2">
              <span className="block font-semibold text-[var(--theme-text-primary)]">
                Delivery Preferences
              </span>
              <label className="min-h-[42px] px-3 py-2 rounded-lg border border-[var(--theme-border)] bg-[var(--theme-card-bg)] inline-flex items-center gap-2.5 cursor-pointer text-[var(--theme-text-primary)] font-semibold">
                <input
                  type="checkbox"
                  checked={enabled}
                  onChange={(e) => setEnabled(e.target.checked)}
                  className="rounded"
                />
                <span>Send Gmail alerts with screenshot attachments for new payments</span>
              </label>
            </div>
          </div>

          {diagnostics && (
            <div className="text-[11px] text-[var(--theme-text-secondary)] flex flex-wrap gap-x-4 gap-y-1">
              <span>
                Gmail Sender Account:{' '}
                <span className="font-mono-tabular text-[var(--theme-text-primary)]">
                  {diagnostics.connectedEmail || diagnostics.fromEmail}
                </span>
              </span>
              <span>
                gmail.send Permission:{' '}
                <span
                  className={`font-semibold ${
                    diagnostics.gmailSendScopeGranted
                      ? 'text-emerald-700 dark:text-emerald-300'
                      : 'text-amber-700 dark:text-amber-300'
                  }`}
                >
                  {diagnostics.gmailSendScopeGranted ? 'Granted' : 'Missing'}
                </span>
              </span>
              <span>
                Current Saved Recipient:{' '}
                <span className="font-mono-tabular text-[var(--theme-text-primary)]">
                  {diagnostics.adminNotificationEmail}
                </span>
              </span>
            </div>
          )}

          {statusFeedback && (
            <div
              className={`p-3 rounded-lg border space-y-1.5 ${
                statusFeedback.ok
                  ? 'bg-emerald-50 dark:bg-emerald-950/45 border-emerald-200 dark:border-emerald-800/70 text-emerald-900 dark:text-emerald-100'
                  : 'bg-rose-50 dark:bg-rose-950/45 border-rose-200 dark:border-rose-800/70 text-rose-900 dark:text-rose-100'
              }`}
            >
              <div className="font-semibold">{statusFeedback.message}</div>
              {statusFeedback.missingEnvVars && statusFeedback.missingEnvVars.length > 0 && (
                <div className="text-[11px]">
                  Missing: <span className="font-mono-tabular">{statusFeedback.missingEnvVars.join(', ')}</span>
                </div>
              )}
              {statusFeedback.setupSteps && statusFeedback.setupSteps.length > 0 && (
                <ul className="list-disc pl-4 space-y-0.5 text-[11px]">
                  {statusFeedback.setupSteps.map((step, i) => (
                    <li key={i}>{step}</li>
                  ))}
                </ul>
              )}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-end gap-3 pt-1">
            <button
              type="button"
              disabled={testing || saving || !notificationEmail.trim()}
              onClick={handleSendTestEmail}
              className="min-h-[42px] px-4 py-2 border border-[var(--theme-border)] bg-[var(--theme-card-bg)] hover:bg-[var(--theme-page-bg)] text-[var(--theme-text-primary)] font-semibold rounded-lg inline-flex items-center gap-2 disabled:opacity-50"
            >
              <Send className="w-3.5 h-3.5" />
              <span>{testing ? 'Sending Test Email...' : 'Send Test Notification Email'}</span>
            </button>
            <button
              type="button"
              disabled={saving || testing || !notificationEmail.trim()}
              onClick={handleSave}
              className="min-h-[42px] px-5 py-2 bg-[var(--theme-button-bg)] hover:opacity-90 text-[var(--theme-button-text)] font-semibold rounded-lg inline-flex items-center gap-2 disabled:opacity-50"
            >
              <Mail className="w-3.5 h-3.5" />
              <span>{saving ? 'Saving...' : 'Save Notification Email'}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function AdminIntegrationsStatusPanel({
  onToast,
  initialGmailError = '',
}: {
  onToast: (msg: string) => void;
  initialGmailError?: string;
}) {
  const { firebaseUser, isAdmin } = useApp();
  const [loading, setLoading] = useState(true);
  const [statusData, setStatusData] = useState<AdminIntegrationsStatus | null>(null);
  const [errorMsg, setErrorMsg] = useState(initialGmailError);
  const [gmailCardError, setGmailCardError] = useState(initialGmailError);
  const [oauthConnecting, setOauthConnecting] = useState(false);
  const popupRef = React.useRef<Window | null>(null);
  const popupPollTimerRef = React.useRef<number | null>(null);

  React.useEffect(() => {
    if (initialGmailError) {
      setErrorMsg(initialGmailError);
      setGmailCardError(initialGmailError);
    }
  }, [initialGmailError]);

  React.useEffect(() => {
    return () => {
      if (popupPollTimerRef.current !== null) {
        window.clearInterval(popupPollTimerRef.current);
        popupPollTimerRef.current = null;
      }
    };
  }, []);

  const loadStatus = React.useCallback(
    async (options?: { preserveError?: boolean }) => {
      if (!firebaseUser || !isAdmin) return;
      setLoading(true);
      if (!options?.preserveError) {
        setErrorMsg('');
        setGmailCardError('');
      }
      try {
        const token = await firebaseUser.getIdToken();
        const res = await fetch(resolveApiUrl('/api/admin/integrations/status'), {
          headers: { Authorization: `Bearer ${token}` },
          cache: 'no-store',
        });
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
        const typedData = data as AdminIntegrationsStatus;
        setStatusData(typedData);
        if (typedData.gmail?.readyToSend && typedData.gmail?.readyToRead) {
          setErrorMsg('');
          setGmailCardError('');
        } else if (typedData.gmail?.lastOAuthError?.error) {
          const serverOAuthError = typedData.gmail.lastOAuthError.error;
          setErrorMsg(serverOAuthError);
          setGmailCardError(serverOAuthError);
        }
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Unable to load integration status.');
      } finally {
        setLoading(false);
      }
    },
    [firebaseUser, isAdmin]
  );

  React.useEffect(() => {
    loadStatus({ preserveError: Boolean(initialGmailError) });
  }, [loadStatus, initialGmailError]);

  React.useEffect(() => {
    const applyOAuthPayload = (
      payload: { type?: string; provider?: string; error?: string } | null
    ) => {
      if (!payload || payload.provider !== 'gmail') return;
      if (popupPollTimerRef.current !== null) {
        window.clearInterval(popupPollTimerRef.current);
        popupPollTimerRef.current = null;
      }
      if (payload.type === 'OAUTH_AUTH_SUCCESS') {
        setOauthConnecting(false);
        setErrorMsg('');
        setGmailCardError('');
        onToast('Gmail API read & send permissions connected.');
        loadStatus();
      } else if (payload.type === 'OAUTH_AUTH_ERROR') {
        const msg = payload.error || 'Gmail OAuth authorization failed.';
        setOauthConnecting(false);
        setErrorMsg(msg);
        setGmailCardError(msg);
      }
    };

    const handleMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (popupRef.current && event.source && event.source !== popupRef.current) return;
      applyOAuthPayload(event.data as { type?: string; provider?: string; error?: string } | null);
    };

    window.addEventListener('message', handleMessage);

    let bc: BroadcastChannel | null = null;
    try {
      if (typeof BroadcastChannel !== 'undefined') {
        bc = new BroadcastChannel('eclub4u_gmail_oauth');
        bc.onmessage = (event) => {
          applyOAuthPayload(
            event.data as { type?: string; provider?: string; error?: string } | null
          );
        };
      }
    } catch {
      bc = null;
    }

    return () => {
      window.removeEventListener('message', handleMessage);
      if (bc) {
        try {
          bc.close();
        } catch {
          // Ignore
        }
      }
    };
  }, [loadStatus, onToast]);

  const handleConnectGmail = async () => {
    if (!firebaseUser) return;
    setErrorMsg('');
    setGmailCardError('');

    // Open popup synchronously inside user click gesture so Chrome Incognito & Edge never block it after async fetch
    const width = 600;
    const height = 720;
    const left = Math.max(0, Math.round((window.screen?.width || 1200) / 2 - width / 2));
    const top = Math.max(0, Math.round((window.screen?.height || 800) / 2 - height / 2));
    const authWin = window.open(
      'about:blank',
      'eclub4u_gmail_oauth',
      `width=${width},height=${height},left=${left},top=${top},resizable=yes,scrollbars=yes`
    );

    if (!authWin) {
      setOauthConnecting(false);
      const blockedMsg =
        'Popup blocked by your browser. Please allow popups for this site in Chrome/Incognito/Edge settings and click Reconnect Gmail again.';
      setErrorMsg(blockedMsg);
      setGmailCardError(blockedMsg);
      return;
    }

    try {
      authWin.document.title = 'Connecting Gmail — EClub4U';
      authWin.document.body.innerHTML =
        '<div style="font-family:-apple-system,BlinkMacSystemFont,Segoe UI,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;background:#f8fafc;color:#0f172a;text-align:center;padding:24px;"><div><h2 style="margin:0 0 8px;font-size:18px;">Preparing Gmail Authorization...</h2><p style="margin:0;font-size:13px;color:#475569;">Please wait while we securely redirect you to Google.</p></div></div>';
    } catch {
      // Ignore cross-origin error if reusing an existing window handle
    }

    setOauthConnecting(true);
    popupRef.current = authWin;

    try {
      const token = await firebaseUser.getIdToken();
      const res = await fetch(resolveApiUrl('/api/admin/gmail/oauth/url'), {
        headers: { Authorization: `Bearer ${token}` },
        cache: 'no-store',
      });
      const contentType = (res.headers.get('content-type') || '').toLowerCase();
      if (!contentType.includes('application/json')) {
        throw new Error(
          res.status === 404
            ? 'Gmail OAuth endpoint returned 404. Please refresh or use the Development App URL.'
            : `Unexpected non-JSON response (HTTP ${res.status}) while starting Gmail OAuth.`
        );
      }
      const data = (await res.json().catch(() => ({}))) as {
        url?: string;
        startPath?: string;
        error?: string;
      };
      const apiBaseUrl = getApiBaseUrl();
      const hasCrossOriginApi = Boolean(apiBaseUrl);
      const targetPathOrUrl = hasCrossOriginApi
        ? data?.url || data?.startPath
        : data?.startPath || data?.url;
      if (!res.ok || !targetPathOrUrl) {
        throw new Error(
          data?.error || `Gmail OAuth initialization failed (HTTP ${res.status}).`
        );
      }

      const resolutionBase = apiBaseUrl
        ? new URL(apiBaseUrl, window.location.origin).toString()
        : window.location.origin;
      const expectedOrigin = new URL(resolutionBase).origin;
      const resolved = new URL(targetPathOrUrl, resolutionBase);
      if (
        (resolved.protocol !== 'https:' && resolved.protocol !== 'http:') ||
        resolved.origin !== expectedOrigin
      ) {
        throw new Error('Gmail OAuth URL did not match the expected API origin.');
      }
      const resolvedUrl = resolved.toString();
      if (authWin.closed) {
        throw new Error('The Gmail authorization window was closed before authorization could begin.');
      }

      try {
        authWin.location.replace(resolvedUrl);
      } catch {
        authWin.location.href = resolvedUrl;
      }

      if (popupPollTimerRef.current !== null) {
        window.clearInterval(popupPollTimerRef.current);
      }
      popupPollTimerRef.current = window.setInterval(() => {
        if (authWin.closed) {
          if (popupPollTimerRef.current !== null) {
            window.clearInterval(popupPollTimerRef.current);
            popupPollTimerRef.current = null;
          }
          popupRef.current = null;
          setOauthConnecting(false);
          loadStatus({ preserveError: true });
        }
      }, 600);
    } catch (err) {
      try {
        if (!authWin.closed) authWin.close();
      } catch {
        // Ignore close errors
      }
      popupRef.current = null;
      setOauthConnecting(false);
      const msg = err instanceof Error ? err.message : 'Unable to start Gmail OAuth.';
      setErrorMsg(msg);
      setGmailCardError(msg);
    }
  };

  const handleDisconnectGmail = async () => {
    if (!firebaseUser) return;
    try {
      const token = await firebaseUser.getIdToken();
      const res = await fetch(resolveApiUrl('/api/admin/gmail/oauth/disconnect'), {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        throw new Error(d?.error || 'Unable to disconnect Gmail session.');
      }
      setErrorMsg('');
      setGmailCardError('');
      onToast('Disconnected Gmail OAuth session.');
      loadStatus();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to disconnect Gmail.';
      setErrorMsg(msg);
      setGmailCardError(msg);
    }
  };

  if (!isAdmin || !firebaseUser) return null;

  return (
    <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-4 sm:p-6 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-[var(--theme-text-primary)]">
            Integration Configuration Status
          </h2>
          <p className="text-xs text-[var(--theme-text-secondary)] mt-0.5">
            All external services below are optional—EClub4U startup, preview, lessons, and payment verification work without any third-party secrets configured.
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
          {/* 1. Payment Verification Core */}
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

          {/* 2. Cloudflare R2 */}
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

          {/* 3. Direct Gmail Delivery (Resend Removed) */}
          <div className="p-4 rounded-xl border border-[var(--theme-border)] bg-[var(--theme-hover-bg)] space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 font-semibold text-[var(--theme-text-primary)]">
                <Mail className="w-4 h-4 text-[var(--theme-accent)] shrink-0" />
                <span>Direct Gmail Screenshot Delivery</span>
              </div>
              <span
                className={`px-2 py-0.5 rounded-md font-semibold border ${
                  statusData.resend.gmailSendConfigured
                    ? 'bg-emerald-50 dark:bg-emerald-950/45 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/70'
                    : 'bg-amber-50 dark:bg-amber-950/45 text-amber-800 dark:text-amber-200 border-amber-200 dark:border-amber-800/70'
                }`}
              >
                {statusData.resend.label}
              </span>
            </div>
            <p className="text-[var(--theme-text-secondary)] leading-relaxed">
              {statusData.resend.note}
            </p>
            <div className="text-[11px] text-[var(--theme-text-secondary)]">
              Recipient:{' '}
              <span className="font-mono-tabular text-[var(--theme-text-primary)]">
                {statusData.resend.adminNotificationEmail}
              </span>{' '}
              · Resend dependency removed
            </div>
          </div>

          {/* 4. Gmail API OAuth */}
          <div className="p-4 rounded-xl border border-[var(--theme-border)] bg-[var(--theme-hover-bg)] space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 font-semibold text-[var(--theme-text-primary)]">
                <Link2 className="w-4 h-4 text-[var(--theme-accent)] shrink-0" />
                <span>Gmail API OAuth (Read &amp; Send)</span>
              </div>
              <span
                className={`px-2 py-0.5 rounded-md font-semibold border ${
                  statusData.gmail.reconnectRequired
                    ? 'bg-amber-50 dark:bg-amber-950/45 text-amber-800 dark:text-amber-200 border-amber-200 dark:border-amber-800/70'
                    : statusData.gmail.readyToSend && statusData.gmail.readyToRead
                      ? 'bg-emerald-50 dark:bg-emerald-950/45 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/70'
                      : statusData.gmail.status === 'ready_to_authorize'
                        ? 'bg-blue-50 dark:bg-blue-950/45 text-blue-700 dark:text-blue-300 border-blue-200 dark:border-blue-800/70'
                        : 'bg-amber-50 dark:bg-amber-950/45 text-amber-800 dark:text-amber-200 border-amber-200 dark:border-amber-800/70'
                }`}
              >
                {statusData.gmail.reconnectRequired
                  ? 'Reconnect Required'
                  : statusData.gmail.readyToSend && statusData.gmail.readyToRead
                    ? 'Connected (Read & Send)'
                    : statusData.gmail.status === 'ready_to_authorize'
                      ? 'Ready to Connect'
                      : 'Not Connected'}
              </span>
            </div>

            <p className="text-[var(--theme-text-secondary)] leading-relaxed">
              {statusData.gmail.note}
            </p>

            {statusData.gmail.reconnectRequired && (
              <div className="p-2.5 rounded-lg bg-amber-50 dark:bg-amber-950/45 border border-amber-300 dark:border-amber-800/70 text-[11px] text-amber-950 dark:text-amber-100 flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
                <span>
                  Your current Gmail OAuth token lacks <span className="font-mono-tabular font-semibold">gmail.send</span> permission. Click <strong>Reconnect Gmail</strong> below so Google grants both <span className="font-mono-tabular">gmail.readonly</span> and <span className="font-mono-tabular">gmail.send</span>.
                </span>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-[11px] bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-lg p-2.5">
              <div>
                <span className="text-[var(--theme-text-secondary)]">Connected Account: </span>
                <span className="font-semibold text-[var(--theme-text-primary)] break-all">
                  {statusData.gmail.connectedEmail
                    ? statusData.gmail.connectedEmail
                    : statusData.gmail.oauthSessionConnected || statusData.gmail.refreshTokenEnvConfigured
                      ? 'Authorized via server token'
                      : 'Not connected yet'}
                </span>
              </div>
              <div>
                <span className="text-[var(--theme-text-secondary)]">Refresh Token: </span>
                <span className="font-semibold text-[var(--theme-text-primary)]">
                  {statusData.gmail.refreshTokenSavedServerSide
                    ? 'Saved server-side'
                    : statusData.gmail.refreshTokenEnvConfigured
                      ? 'Set in server env'
                      : 'Pending OAuth'}
                </span>
              </div>
              <div>
                <span className="text-[var(--theme-text-secondary)]">Read-Only Scope: </span>
                <span
                  className={`font-semibold ${
                    statusData.gmail.readScopeGranted
                      ? 'text-emerald-700 dark:text-emerald-300'
                      : 'text-amber-700 dark:text-amber-300'
                  }`}
                >
                  {statusData.gmail.readScopeGranted ? 'Granted' : 'Missing'}
                </span>
              </div>
              <div>
                <span className="text-[var(--theme-text-secondary)]">Send Scope (gmail.send): </span>
                <span
                  className={`font-semibold ${
                    statusData.gmail.sendScopeGranted
                      ? 'text-emerald-700 dark:text-emerald-300'
                      : 'text-amber-700 dark:text-amber-300'
                  }`}
                >
                  {statusData.gmail.sendScopeGranted
                    ? 'Granted'
                    : statusData.gmail.reconnectRequired
                      ? 'Missing — Reconnect Required'
                      : 'Pending OAuth'}
                </span>
              </div>
              <div>
                <span className="text-[var(--theme-text-secondary)]">GMAIL_CLIENT_ID: </span>
                <span
                  className={`font-semibold ${
                    statusData.gmail.clientIdConfigured
                      ? 'text-emerald-700 dark:text-emerald-300'
                      : 'text-amber-700 dark:text-amber-300'
                  }`}
                >
                  {statusData.gmail.clientIdConfigured ? 'Loaded' : 'Missing'}
                </span>
              </div>
              <div>
                <span className="text-[var(--theme-text-secondary)]">GMAIL_CLIENT_SECRET: </span>
                <span
                  className={`font-semibold ${
                    statusData.gmail.clientSecretConfigured
                      ? 'text-emerald-700 dark:text-emerald-300'
                      : 'text-amber-700 dark:text-amber-300'
                  }`}
                >
                  {statusData.gmail.clientSecretConfigured ? 'Loaded' : 'Missing'}
                </span>
              </div>
            </div>

            <div className="space-y-1 text-[11px] text-[var(--theme-text-secondary)] break-all">
              <div>
                Required Scopes:{' '}
                <span className="font-mono-tabular text-[var(--theme-text-primary)]">
                  {statusData.gmail.scope}
                </span>
              </div>
              <div>
                Callback URI:{' '}
                <span className="font-mono-tabular text-[var(--theme-text-primary)]">
                  {statusData.gmail.redirectUri}
                </span>
              </div>
            </div>

            {gmailCardError && (
              <div className="p-2.5 rounded-lg bg-rose-50 dark:bg-rose-950/45 border border-rose-300 dark:border-rose-800/70 text-[11px] text-rose-900 dark:text-rose-100">
                {gmailCardError}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                disabled={oauthConnecting || !statusData.gmail.credentialsConfigured}
                onClick={handleConnectGmail}
                className="px-3.5 py-2 rounded-lg bg-[var(--theme-button-bg)] text-[var(--theme-button-text)] font-semibold hover:opacity-90 disabled:opacity-50 inline-flex items-center gap-1.5"
              >
                <Link2 className="w-3.5 h-3.5" />
                <span>
                  {oauthConnecting
                    ? 'Authorizing Gmail...'
                    : statusData.gmail.oauthSessionConnected || statusData.gmail.readyToRead
                      ? 'Reconnect Gmail'
                      : 'Connect Gmail'}
                </span>
              </button>

              {statusData.gmail.oauthSessionConnected && (
                <button
                  type="button"
                  onClick={handleDisconnectGmail}
                  className="px-3 py-2 rounded-lg border border-[var(--theme-border)] bg-[var(--theme-card-bg)] text-[var(--theme-text-primary)] font-semibold hover:opacity-90"
                >
                  Disconnect Gmail
                </button>
              )}
            </div>

            {!statusData.gmail.credentialsConfigured && (
              <div className="text-[11px] text-amber-800 dark:text-amber-200">
                Backend environment has not received GMAIL_CLIENT_ID / GMAIL_CLIENT_SECRET yet. Apply both secrets in Settings &gt; Secrets and restart/refresh.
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
