import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Bookmark,
  BookOpen,
  Check,
  CheckCircle2,
  Clock,
  Download,
  FileText,
  Headphones,
  Loader2,
  Lock,
  MessageSquare,
  PenTool,
  RotateCcw,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import { sanitizeId, useApp } from '../context/AppContext';
import { useLanguage } from '../context/LanguageContext';
import { getBurmeseModuleText } from '../i18n/burmeseCms';
import { AudioLessonPlayer } from '../components/AudioLessonPlayer';
import { LessonVideoPlayer } from '../components/LessonVideoPlayer';
import {
  formatFileSize,
  sanitizeDisplayUrl,
  uploadWritingAttachmentAsset,
  type WritingAttachmentUploadResult,
} from '../utils/mediaUpload';
import { apiFetch, resolveApiUrl, resolveMediaUrl } from '../utils/apiClient';
import {
  getEffectiveWritingAiStatus,
  WritingAiFeedbackCard,
  WritingAiStatusBadge,
} from '../components/writing/WritingAiFeedbackCard';
import type { Lesson, LessonPreview, SkillModule, WritingSubmission } from '../types';

const MODULE_META: Record<
  SkillModule,
  { title: string; subtitle: string; icon: React.ReactNode }
> = {
  listening: {
    title: 'Listening Studio',
    subtitle: 'Audio workshops, transcripts, and comprehension accuracy checks.',
    icon: <Headphones className="w-5 h-5 text-[var(--theme-text-primary)]" />,
  },
  reading: {
    title: 'Reading & Analysis',
    subtitle: 'Long-form passages, vocabulary context, and comprehension drills.',
    icon: <BookOpen className="w-5 h-5 text-[var(--theme-text-primary)]" />,
  },
  speaking: {
    title: 'Speaking & Conversation',
    subtitle: 'Dialogue models, pronunciation focus, and sample interview responses.',
    icon: <MessageSquare className="w-5 h-5 text-[var(--theme-text-primary)]" />,
  },
  writing: {
    title: 'Writing Learning Studio',
    subtitle: 'Paragraphs, emails, academic essays, IELTS tasks, and personal teacher feedback.',
    icon: <PenTool className="w-5 h-5 text-[var(--theme-text-primary)]" />,
  },
  grammar: {
    title: 'Grammar & Style',
    subtitle: 'Clear syntax explanations, annotated examples, and answer-keyed drills.',
    icon: <Sparkles className="w-5 h-5 text-[var(--theme-text-primary)]" />,
  },
};

export function ModulePage({
  module,
  initialLessonId,
}: {
  module: SkillModule;
  initialLessonId?: string;
}) {
  const {
    lessonPreviews,
    lessons,
    levels,
    studentProgress,
    savedMaterials,
    mySubmissions,
    writingQuota,
    myPurchaseRequests,
    firebaseUser,
    userProfile,
    membershipStatus,
    hasLessonAccess,
    isMembershipExpired,
    canAccessModule,
    membershipPlans,
    lifetimePlan,
    burmeseContent,
    navigate,
    setAuthModalOpen,
    openPaymentModal,
    fetchProtectedLesson,
    downloadLessonWorksheet,
    recordProgress,
    toggleBookmarkLesson,
    saveMaterialItem,
    submitWritingAssignment,
    refreshWritingQuota,
    refreshWritingSubmissions,
  } = useApp();
  const { language, t, translateCms } = useLanguage();

  const hasModuleAccess = canAccessModule(module);
  const enabledPlans = membershipPlans.filter((p) => p.isPublished !== false);
  const recommendedUpgradePlan =
    enabledPlans.find((p) => !p.allowedModules || p.allowedModules.includes(module)) ||
    lifetimePlan;

  const [levelFilter, setLevelFilter] = useState('all');
  const modulePreviews: LessonPreview[] = useMemo(
    () =>
      lessonPreviews.filter(
        (l) =>
          l.module === module &&
          l.isPublished &&
          (levelFilter === 'all' || l.levelId === levelFilter || l.levelName === levelFilter)
      ),
    [lessonPreviews, levelFilter, module]
  );

  const [activeLessonId, setActiveLessonId] = useState<string>(initialLessonId || '');
  const activePreview: LessonPreview | undefined = useMemo(() => {
    if (activeLessonId) {
      const match = modulePreviews.find((l) => l.id === activeLessonId);
      if (match) return match;
    }
    return modulePreviews[0];
  }, [activeLessonId, modulePreviews]);

  const [fetchedLesson, setFetchedLesson] = useState<Lesson | null>(null);
  const [loadingLesson, setLoadingLesson] = useState(false);
  const [lessonAccessError, setLessonAccessError] = useState('');

  const activeLesson: Lesson | undefined = useMemo(() => {
    if (!activePreview) return undefined;
    if (!hasModuleAccess && !activePreview.isFreePreview) return undefined;
    if (fetchedLesson && fetchedLesson.id === activePreview.id) return fetchedLesson;
    return lessons.find((l) => l.id === activePreview.id);
  }, [activePreview, fetchedLesson, hasModuleAccess, lessons]);

  useEffect(() => {
    if (initialLessonId) setActiveLessonId(initialLessonId);
  }, [initialLessonId, module]);

  useEffect(() => {
    let cancelled = false;
    if (!activePreview) {
      setFetchedLesson(null);
      setLessonAccessError('');
      return;
    }
    if (!firebaseUser || (!hasModuleAccess && !activePreview.isFreePreview)) {
      setFetchedLesson(null);
      setLessonAccessError('');
      setLoadingLesson(false);
      return;
    }

    setLoadingLesson(true);
    setLessonAccessError('');
    fetchProtectedLesson(activePreview.id)
      .then((lesson) => {
        if (!cancelled) {
          setFetchedLesson(lesson);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setFetchedLesson(null);
          setLessonAccessError(err instanceof Error ? err.message : 'Access restricted.');
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingLesson(false);
      });

    return () => {
      cancelled = true;
    };
  }, [activePreview, fetchProtectedLesson, firebaseUser, hasModuleAccess]);

  // Interactive states
  const [showTranscript, setShowTranscript] = useState(false);
  const [showSampleEssay, setShowSampleEssay] = useState(false);
  const [showAnswerKey, setShowAnswerKey] = useState(false);
  const [quizAnswers, setQuizAnswers] = useState<Record<string, string>>({});
  const [quizChecked, setQuizChecked] = useState(false);
  const [quizNotice, setQuizNotice] = useState('');

  // Writing LMS states
  const [writingDraft, setWritingDraft] = useState('');
  const [writingAttachmentMeta, setWritingAttachmentMeta] =
    useState<WritingAttachmentUploadResult | null>(null);
  const [writingSelectedFile, setWritingSelectedFile] = useState<File | null>(null);
  const [writingUploadProgress, setWritingUploadProgress] = useState(0);
  const [writingUploadError, setWritingUploadError] = useState('');
  const [uploadingDoc, setUploadingDoc] = useState(false);
  const [submittingWriting, setSubmittingWriting] = useState(false);
  const [writingStatusMsg, setWritingStatusMsg] = useState('');
  const [downloadingAttachmentId, setDownloadingAttachmentId] = useState<string | null>(null);
  const writingFileInputRef = React.useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setQuizAnswers({});
    setQuizChecked(false);
    setQuizNotice('');
    setShowTranscript(false);
    setShowSampleEssay(false);
    setShowAnswerKey(false);
    setWritingStatusMsg('');
    setWritingUploadError('');
    setWritingUploadProgress(0);
  }, [activePreview?.id]);

  const meta = {
    ...MODULE_META[module],
    title:
      (language === 'my' ? getBurmeseModuleText(burmeseContent, module, 'title') : undefined) ||
      t(`module.${module}.title` as 'module.listening.title'),
    subtitle:
      (language === 'my' ? getBurmeseModuleText(burmeseContent, module, 'subtitle') : undefined) ||
      t(`module.${module}.subtitle` as 'module.listening.subtitle'),
  };
  const progressMap = new Map(studentProgress.map((p) => [p.lessonId, p]));

  const activeExercises = activeLesson?.exercises || [];
  const correctExerciseCount = activeExercises.reduce((acc, q) => {
    const userVal = (quizAnswers[q.id] || '').trim().toLowerCase();
    const expected = q.correctAnswer.trim().toLowerCase();
    return acc + (userVal === expected ? 1 : 0);
  }, 0);

  const handleCheckExercises = async () => {
    setQuizChecked(true);
    if (!activeLesson) return;
    if (firebaseUser) {
      await recordProgress({
        lessonId: activeLesson.id,
        lessonTitle: activeLesson.title,
        module,
        completed: true,
        score: correctExerciseCount,
        totalQuestions: activeExercises.length || 1,
        durationMinutes: activeLesson.durationMinutes,
      });
      setQuizNotice('Progress and score saved to your Learning Progress dashboard.');
    } else {
      setQuizNotice('Sign in to save your lesson completion and score.');
    }
  };

  const handleMarkLessonCompleted = async () => {
    if (!activeLesson) return;
    if (!firebaseUser) {
      setAuthModalOpen(true);
      return;
    }
    const existing = progressMap.get(activeLesson.id);
    await recordProgress({
      lessonId: activeLesson.id,
      lessonTitle: activeLesson.title,
      module,
      completed: true,
      score: existing?.score ?? (activeExercises.length > 0 ? correctExerciseCount : 1),
      totalQuestions: existing?.totalQuestions ?? (activeExercises.length || 1),
      durationMinutes: activeLesson.durationMinutes,
    });
  };

  const performAttachmentUpload = async (file: File) => {
    setWritingSelectedFile(file);
    setWritingUploadError('');
    setWritingUploadProgress(0);
    setUploadingDoc(true);
    try {
      const uploaded = await uploadWritingAttachmentAsset(file, (pct) => {
        setWritingUploadProgress(pct);
      });
      setWritingAttachmentMeta(uploaded);
      setWritingUploadError('');
      setWritingStatusMsg('');
    } catch (err) {
      setWritingUploadProgress(0);
      setWritingUploadError(
        err instanceof Error ? err.message : 'Unable to upload attachment. Please try again.'
      );
    } finally {
      setUploadingDoc(false);
    }
  };

  const handleAttachmentUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!firebaseUser) {
      setAuthModalOpen(true);
      return;
    }
    await performAttachmentUpload(file);
  };

  const handleRemoveAttachment = () => {
    setWritingAttachmentMeta(null);
    setWritingSelectedFile(null);
    setWritingUploadProgress(0);
    setWritingUploadError('');
    if (writingFileInputRef.current) {
      writingFileInputRef.current.value = '';
    }
  };

  const handleDownloadOwnAttachment = async (sub: WritingSubmission) => {
    const safeUrl = sanitizeDisplayUrl(sub.attachmentUrl);
    if (!safeUrl || !firebaseUser) return;
    setDownloadingAttachmentId(sub.id);
    setWritingStatusMsg('');
    try {
      const isPrivate =
        safeUrl.includes('/api/private/') ||
        (sub.attachmentUrl || '').trim().startsWith('/api/private/');
      if (!isPrivate) {
        const link = document.createElement('a');
        link.href = safeUrl;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.download = sub.attachmentFilename || 'attachment';
        document.body.appendChild(link);
        link.click();
        link.remove();
        return;
      }

      const token = await firebaseUser.getIdToken();
      const resolvedUrl = resolveApiUrl((sub.attachmentUrl || '').trim());
      const fetchUrl =
        resolvedUrl.includes('/api/private/writing-attachments/ik-') &&
        !resolvedUrl.includes('delivery=')
          ? `${resolvedUrl}${resolvedUrl.includes('?') ? '&' : '?'}delivery=stream`
          : resolvedUrl;
      const res = await apiFetch(fetchUrl, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData?.error || 'Unable to download attachment.');
      }
      const blob = await res.blob();
      const objectUrl = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = objectUrl;
      link.download =
        (sub.attachmentFilename || 'writing-attachment').replace(/[^a-zA-Z0-9._-]/g, '_') ||
        'writing-attachment';
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 10000);
    } catch (err) {
      setWritingStatusMsg(
        err instanceof Error ? err.message : 'Unable to download writing attachment.'
      );
    } finally {
      setDownloadingAttachmentId(null);
    }
  };

  const handleWritingSubmit = async (status: 'draft' | 'submitted') => {
    if (!activeLesson) return;
    if (!firebaseUser) {
      setAuthModalOpen(true);
      return;
    }
    if (!writingDraft.trim()) {
      setWritingStatusMsg('Please write your response before saving or submitting.');
      return;
    }
    if (uploadingDoc) {
      setWritingStatusMsg('Please wait for your file attachment upload to finish.');
      return;
    }
    setSubmittingWriting(true);
    setWritingStatusMsg('');
    try {
      await submitWritingAssignment({
        lessonId: activeLesson.id,
        lessonTitle: activeLesson.title,
        writingType: activeLesson.contentBlocks.writingType || 'essay',
        promptTitle: activeLesson.contentBlocks.writingPrompt || activeLesson.title,
        content: writingDraft.trim(),
        attachmentUrl: writingAttachmentMeta?.url,
        attachmentFilename: writingAttachmentMeta?.filename,
        attachmentMimeType: writingAttachmentMeta?.mimeType,
        attachmentSizeBytes: writingAttachmentMeta?.sizeBytes,
        attachmentStorageProvider: writingAttachmentMeta?.storageProvider,
        status,
      });
      try {
        await recordProgress({
          lessonId: activeLesson.id,
          lessonTitle: activeLesson.title,
          module: 'writing',
          completed: status === 'submitted',
          score: status === 'submitted' ? 1 : 0,
          totalQuestions: 1,
          durationMinutes: activeLesson.durationMinutes,
        });
      } catch {
        // Non-fatal: studentProgress requires approved membership on non-free-preview lessons,
        // while the writing submission itself has already been saved.
      }
      setWritingStatusMsg(
        status === 'submitted'
          ? 'Submitted! Your assignment is queued for AI feedback and saved to your history below.'
          : 'Draft saved to your submission history.'
      );
      if (status === 'submitted') {
        setWritingDraft('');
        handleRemoveAttachment();
      }
    } catch (err) {
      setWritingStatusMsg(err instanceof Error ? err.message : 'Submission failed.');
    } finally {
      setSubmittingWriting(false);
    }
  };

  const wordCount = writingDraft.trim() ? writingDraft.trim().split(/\s+/).length : 0;
  const charCount = writingDraft.length;
  const dailyQuotaReached = Boolean(writingQuota && writingQuota.remaining <= 0);
  const hasActiveAiWritingJob = useMemo(
    () =>
      mySubmissions.some((sub) => {
        const st = getEffectiveWritingAiStatus(sub);
        return st === 'pending' || st === 'processing';
      }),
    [mySubmissions]
  );

  useEffect(() => {
    if (module !== 'writing' || !firebaseUser) return;
    void refreshWritingQuota();
    void refreshWritingSubmissions();
  }, [module, firebaseUser, refreshWritingQuota, refreshWritingSubmissions]);

  useEffect(() => {
    if (module !== 'writing' || !firebaseUser || !hasActiveAiWritingJob) return;
    let polls = 0;
    const timer = window.setInterval(() => {
      if (polls >= 24) {
        window.clearInterval(timer);
        return;
      }
      polls += 1;
      void refreshWritingSubmissions();
    }, 5000);
    return () => window.clearInterval(timer);
  }, [module, firebaseUser, hasActiveAiWritingJob, refreshWritingSubmissions]);

  return (
    <main className="max-w-[1280px] mx-auto px-4 sm:px-6 py-6 sm:py-10 min-w-0">
      {/* Header */}
      <div className="border-b border-[var(--theme-border)] pb-6 mb-6 sm:mb-8 flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div className="space-y-1.5 min-w-0">
          <div className="flex items-center gap-2.5">
            {meta.icon}
            <span className="text-xs font-semibold text-[var(--theme-accent)] capitalize">
              {t('module.moduleLabel', { module })}
            </span>
          </div>
          <h1 className="font-display text-[clamp(1.65rem,4vw,2.15rem)] leading-tight font-semibold text-[var(--theme-text-primary)]">
            {meta.title}
          </h1>
          <p className="text-sm text-[var(--theme-text-secondary)]">{meta.subtitle}</p>
        </div>

        <div className="flex items-center gap-3 w-full sm:w-auto">
          <label htmlFor="module-level" className="text-xs font-semibold text-[var(--theme-text-secondary)] shrink-0">
            {t('module.filterLevel')}
          </label>
          <select
            id="module-level"
            value={levelFilter}
            onChange={(e) => setLevelFilter(e.target.value)}
            className="flex-1 sm:flex-initial min-h-[44px] px-3 py-2 text-sm bg-[var(--theme-input-bg)] border border-[var(--theme-border)] rounded-lg text-[var(--theme-text-primary)]"
          >
            <option value="all">{t('module.allLevels')}</option>
            {levels
              .filter((l) => l.isPublished)
              .map((lvl) => (
                <option key={lvl.id} value={lvl.id}>
                  {lvl.name} ({lvl.cefrCode})
                </option>
              ))}
          </select>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-8">
        {/* Left Lesson List */}
        <aside className="lg:col-span-4 space-y-3 min-w-0">
          <div className="text-xs font-semibold text-[var(--theme-text-secondary)] uppercase tracking-wider px-1">
            {t('module.lessonsCount', { count: modulePreviews.length })}
          </div>
          {modulePreviews.length === 0 ? (
            <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-xl p-6 text-sm text-[var(--theme-text-secondary)]">
              {t('module.noLessons')}
            </div>
          ) : (
            modulePreviews.map((lesson) => {
              const selected = activePreview?.id === lesson.id;
              const prog = progressMap.get(lesson.id);
              const unlocked = hasModuleAccess || Boolean(lesson.isFreePreview);
              return (
                <button
                  key={lesson.id}
                  type="button"
                  onClick={() => setActiveLessonId(lesson.id)}
                  className={`w-full min-h-[44px] text-left p-4 rounded-xl border transition-colors min-w-0 break-words ${
                    selected
                      ? 'bg-[var(--theme-button-bg)] text-[var(--theme-button-text)] border-[var(--theme-button-bg)]'
                      : 'bg-[var(--theme-card-bg)] text-[var(--theme-text-primary)] border-[var(--theme-border)] hover:border-[var(--theme-accent)]/60'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 text-xs mb-1.5">
                    <span className={selected ? 'text-amber-300 font-medium' : 'text-[var(--theme-accent)] font-medium'}>
                      {lesson.levelName}
                    </span>
                    <span
                      className={`font-mono-tabular shrink-0 inline-flex items-center gap-1 ${
                        selected ? 'opacity-80' : 'text-[var(--theme-text-secondary)]'
                      }`}
                    >
                      {!unlocked && <Lock className="w-3 h-3" />}
                      <span>{lesson.durationMinutes} min</span>
                    </span>
                  </div>
                  <div className="text-sm font-semibold leading-snug mb-1">{lesson.title}</div>
                  {prog?.completed && (
                    <div
                      className={`mt-2 text-xs flex items-center gap-1.5 ${
                        selected ? 'text-emerald-300' : 'text-emerald-700 dark:text-emerald-400'
                      }`}
                    >
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                      <span className="font-mono-tabular">
                        {t('module.completed')} · {prog.score}/{prog.totalQuestions}
                      </span>
                    </div>
                  )}
                </button>
              );
            })
          )}
        </aside>

        {/* Main Lesson Workspace */}
        <section className="lg:col-span-8 space-y-6 sm:space-y-8 min-w-0">
          {!activePreview ? (
            <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-xl p-8 sm:p-10 text-center text-[var(--theme-text-secondary)]">
              {t('module.selectLesson')}
            </div>
          ) : !firebaseUser ? (
            <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-6 sm:p-10 space-y-5 text-center">
              <div className="w-12 h-12 rounded-2xl bg-[var(--theme-hover-bg)] text-[var(--theme-text-primary)] flex items-center justify-center mx-auto">
                <Lock className="w-6 h-6" />
              </div>
              <div className="space-y-2 max-w-lg mx-auto">
                <p className="text-xs font-semibold text-[var(--theme-accent)] uppercase tracking-wider">
                  {activePreview.module} · {activePreview.levelName}
                </p>
                <h2 className="font-display text-2xl font-semibold text-[var(--theme-text-primary)]">
                  {activePreview.title}
                </h2>
                <p className="text-sm text-[var(--theme-text-secondary)] leading-relaxed">{activePreview.summary}</p>
              </div>
              <div className="p-4 rounded-xl bg-[var(--theme-page-bg)] border border-[var(--theme-border)] max-w-md mx-auto text-xs text-[var(--theme-text-secondary)] leading-relaxed">
                {t('module.gateLoginNotice')}
              </div>
              <div className="flex flex-wrap items-center justify-center gap-3">
                <button
                  type="button"
                  onClick={() => setAuthModalOpen(true)}
                  className="min-h-[44px] px-6 py-2.5 bg-[var(--theme-button-bg)] hover:opacity-90 text-[var(--theme-button-text)] text-sm font-semibold rounded-xl transition-opacity"
                >
                  {t('payment.loginRegisterBtn')}
                </button>
                <button
                  type="button"
                  onClick={() => navigate({ name: 'membership' })}
                  className="min-h-[44px] px-5 py-2.5 border border-[var(--theme-border)] hover:bg-[var(--theme-hover-bg)] text-[var(--theme-text-primary)] text-sm font-semibold rounded-xl transition-colors"
                >
                  {t('portal.viewPlansBtn')}
                </button>
              </div>
            </div>
          ) : !hasModuleAccess && !activePreview.isFreePreview ? (
            isMembershipExpired ? (
              <div className="bg-[var(--theme-card-bg)] border border-rose-200 dark:border-rose-800/70 rounded-2xl p-6 sm:p-10 space-y-5 text-center">
                <div className="w-12 h-12 rounded-2xl bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 flex items-center justify-center mx-auto">
                  <Clock className="w-6 h-6" />
                </div>
                <div className="space-y-2 max-w-lg mx-auto">
                  <p className="text-xs font-semibold text-rose-700 dark:text-rose-300 uppercase tracking-wider">
                    {t('module.gateExpiredBadge')}
                  </p>
                  <h2 className="font-display text-2xl font-semibold text-[var(--theme-text-primary)]">
                    {t('module.gateExpiredTitle', {
                      plan: translateCms(userProfile?.activePlanName || 'Membership'),
                    })}
                  </h2>
                  <p className="text-sm text-[var(--theme-text-secondary)] leading-relaxed">
                    {t('portal.bannerExpiredDesc')}{' '}
                    <span className="font-semibold text-[var(--theme-text-primary)]">
                      {activePreview.title}
                    </span>
                    .
                  </p>
                </div>
                <div className="flex flex-wrap items-center justify-center gap-3">
                  <button
                    type="button"
                    onClick={() => openPaymentModal(recommendedUpgradePlan)}
                    className="min-h-[44px] px-6 py-2.5 bg-[var(--theme-button-bg)] hover:opacity-90 text-[var(--theme-button-text)] text-sm font-semibold rounded-xl transition-opacity"
                  >
                    {t('portal.renewUpgradeBtn')} ({recommendedUpgradePlan.priceAmount.toLocaleString()}{' '}
                    {recommendedUpgradePlan.currency})
                  </button>
                  <button
                    type="button"
                    onClick={() => navigate({ name: 'membership' })}
                    className="min-h-[44px] px-5 py-2.5 border border-[var(--theme-border)] hover:bg-[var(--theme-hover-bg)] text-[var(--theme-text-primary)] text-sm font-semibold rounded-xl transition-colors"
                  >
                    {t('module.comparePlans')}
                  </button>
                </div>
              </div>
            ) : membershipStatus === 'pending' ? (
              <div className="bg-[var(--theme-card-bg)] border border-amber-200 dark:border-amber-800/70 rounded-2xl p-6 sm:p-10 space-y-5 text-center">
                <div className="w-12 h-12 rounded-2xl bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-200 flex items-center justify-center mx-auto">
                  <Clock className="w-6 h-6" />
                </div>
                <div className="space-y-2 max-w-lg mx-auto">
                  <p className="text-xs font-semibold text-amber-800 dark:text-amber-300 uppercase tracking-wider">
                    {t('module.gatePendingBadge')}
                  </p>
                  <h2 className="font-display text-2xl font-semibold text-[var(--theme-text-primary)]">
                    {t('module.gatePendingTitle')}
                  </h2>
                  <p className="text-sm text-[var(--theme-text-secondary)] leading-relaxed">
                    {t('portal.bannerPendingDesc')} ({meta.title})
                  </p>
                </div>
                {(() => {
                  const pendingRef =
                    myPurchaseRequests.find((r) => r.status === 'pending_verification')
                      ?.transactionId ||
                    myPurchaseRequests.find((r) => r.status === 'pending_verification')
                      ?.paymentReference;
                  return pendingRef ? (
                    <div className="inline-block px-4 py-2 rounded-lg bg-amber-50 dark:bg-amber-950/45 border border-amber-200 dark:border-amber-800/70 text-xs text-amber-900 dark:text-amber-100 font-mono-tabular">
                      {t('membership.reference')} {pendingRef}
                    </div>
                  ) : null;
                })()}
                <div>
                  <button
                    type="button"
                    onClick={() => navigate({ name: 'portal' })}
                    className="min-h-[44px] px-5 py-2.5 border border-[var(--theme-border)] hover:bg-[var(--theme-hover-bg)] text-[var(--theme-text-primary)] text-sm font-semibold rounded-xl transition-colors"
                  >
                    {t('module.goToPortal')}
                  </button>
                </div>
              </div>
            ) : hasLessonAccess ? (
              <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-6 sm:p-10 space-y-5 text-center">
                <div className="w-12 h-12 rounded-2xl bg-amber-100 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 flex items-center justify-center mx-auto">
                  <Lock className="w-6 h-6" />
                </div>
                <div className="space-y-2 max-w-lg mx-auto">
                  <p className="text-xs font-semibold text-[var(--theme-accent)] uppercase tracking-wider">
                    Plan Upgrade Available
                  </p>
                  <h2 className="font-display text-2xl font-semibold text-[var(--theme-text-primary)]">
                    {meta.title} Requires an Upgrade
                  </h2>
                  <p className="text-sm text-[var(--theme-text-secondary)] leading-relaxed">
                    Your active plan (
                    <span className="font-semibold text-[var(--theme-text-primary)]">
                      {userProfile?.activePlanName || 'Starter Plan'}
                    </span>
                    ) does not include {meta.title}. Upgrade to{' '}
                    <span className="font-semibold text-[var(--theme-text-primary)]">
                      {recommendedUpgradePlan.name}
                    </span>{' '}
                    to unlock all five English skill modules.
                  </p>
                </div>
                <div className="flex flex-wrap items-center justify-center gap-3">
                  <button
                    type="button"
                    onClick={() => openPaymentModal(recommendedUpgradePlan)}
                    className="min-h-[44px] px-6 py-2.5 bg-[var(--theme-button-bg)] hover:opacity-90 text-[var(--theme-button-text)] text-sm font-semibold rounded-xl transition-opacity"
                  >
                    Upgrade to {recommendedUpgradePlan.name} (
                    {recommendedUpgradePlan.priceAmount.toLocaleString()}{' '}
                    {recommendedUpgradePlan.currency})
                  </button>
                  <button
                    type="button"
                    onClick={() => navigate({ name: 'membership' })}
                    className="min-h-[44px] px-5 py-2.5 border border-[var(--theme-border)] hover:bg-[var(--theme-hover-bg)] text-[var(--theme-text-primary)] text-sm font-semibold rounded-xl transition-colors"
                  >
                    Compare Plans
                  </button>
                </div>
              </div>
            ) : membershipStatus === 'rejected' ? (
              <div className="bg-[var(--theme-card-bg)] border border-rose-200 dark:border-rose-800/70 rounded-2xl p-6 sm:p-10 space-y-5 text-center">
                <div className="w-12 h-12 rounded-2xl bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 flex items-center justify-center mx-auto">
                  <AlertCircle className="w-6 h-6" />
                </div>
                <div className="space-y-2 max-w-lg mx-auto">
                  <p className="text-xs font-semibold text-rose-700 dark:text-rose-300 uppercase tracking-wider">
                    Payment Verification Declined
                  </p>
                  <h2 className="font-display text-2xl font-semibold text-[var(--theme-text-primary)]">
                    Your payment was not approved
                  </h2>
                  <p className="text-sm text-[var(--theme-text-secondary)] leading-relaxed">
                    {myPurchaseRequests.find((r) => r.status === 'rejected')?.rejectionReason
                      ? `Administrator note: ${
                          myPurchaseRequests.find((r) => r.status === 'rejected')?.rejectionReason
                        }. `
                      : ''}
                    Please contact support or resubmit a verified transfer reference and receipt.
                  </p>
                </div>
                <div className="flex flex-wrap items-center justify-center gap-3">
                  <button
                    type="button"
                    onClick={() => openPaymentModal(recommendedUpgradePlan)}
                    className="min-h-[44px] px-6 py-2.5 bg-[var(--theme-button-bg)] hover:opacity-90 text-[var(--theme-button-text)] text-sm font-semibold rounded-xl transition-opacity"
                  >
                    Resubmit Payment ({Number(recommendedUpgradePlan.priceAmount ?? 10000).toLocaleString()}{' '}
                    {recommendedUpgradePlan.currency || 'MMK'})
                  </button>
                  <button
                    type="button"
                    onClick={() => navigate({ name: 'contact' })}
                    className="min-h-[44px] px-5 py-2.5 border border-[var(--theme-border)] hover:bg-[var(--theme-hover-bg)] text-[var(--theme-text-primary)] text-sm font-semibold rounded-xl transition-colors"
                  >
                    Contact Admin
                  </button>
                </div>
              </div>
            ) : (
              <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-6 sm:p-10 space-y-5 text-center">
                <div className="w-12 h-12 rounded-2xl bg-amber-100 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 flex items-center justify-center mx-auto">
                  <Lock className="w-6 h-6" />
                </div>
                <div className="space-y-2 max-w-lg mx-auto">
                  <p className="text-xs font-semibold text-[var(--theme-accent)] uppercase tracking-wider">
                    Plans From {Number(enabledPlans[0]?.priceAmount ?? 4000).toLocaleString()}{' '}
                    {enabledPlans[0]?.currency || 'MMK'}
                  </p>
                  <h2 className="font-display text-2xl font-semibold text-[var(--theme-text-primary)]">
                    Membership Required
                  </h2>
                  <p className="text-sm text-[var(--theme-text-secondary)] leading-relaxed">
                    Your account (<span className="font-semibold text-[var(--theme-text-primary)]">{firebaseUser.email}</span>) does
                    not have an active membership plan yet. Choose a membership plan to unlock{' '}
                    <span className="font-semibold text-[var(--theme-text-primary)]">{activePreview.title}</span>.
                  </p>
                </div>
                <div className="flex flex-wrap items-center justify-center gap-3">
                  <button
                    type="button"
                    onClick={() => openPaymentModal(recommendedUpgradePlan)}
                    className="min-h-[44px] px-6 py-2.5 bg-[var(--theme-button-bg)] hover:opacity-90 text-[var(--theme-button-text)] text-sm font-semibold rounded-xl transition-opacity"
                  >
                    {recommendedUpgradePlan.buttonText || `Choose ${recommendedUpgradePlan.name}`}
                  </button>
                  <button
                    type="button"
                    onClick={() => navigate({ name: 'membership' })}
                    className="min-h-[44px] px-5 py-2.5 border border-[var(--theme-border)] hover:bg-[var(--theme-hover-bg)] text-[var(--theme-text-primary)] text-sm font-semibold rounded-xl transition-colors"
                  >
                    View All Plans
                  </button>
                </div>
              </div>
            )
          ) : loadingLesson && !activeLesson ? (
            <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-10 flex flex-col items-center justify-center gap-3 text-[var(--theme-text-secondary)]">
              <Loader2 className="w-6 h-6 animate-spin text-[var(--theme-text-primary)]" />
              <span className="text-sm">Verifying membership and loading lesson...</span>
            </div>
          ) : lessonAccessError || !activeLesson ? (
            <div className="bg-[var(--theme-card-bg)] border border-rose-200 dark:border-rose-800/70 rounded-2xl p-8 text-center space-y-3">
              <p className="text-sm font-semibold text-rose-800 dark:text-rose-200">
                {lessonAccessError || 'Unable to load protected lesson content.'}
              </p>
              <button
                type="button"
                onClick={() => navigate({ name: 'membership' })}
                className="min-h-[42px] px-5 py-2 bg-[var(--theme-button-bg)] hover:opacity-90 text-[var(--theme-button-text)] text-xs font-semibold rounded-lg"
              >
                Check Membership Plans
              </button>
            </div>
          ) : (
            <>
              {/* Lesson Overview Card */}
              <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-5 sm:p-7 space-y-5 min-w-0 break-words">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="text-xs text-[var(--theme-text-secondary)] flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="capitalize font-semibold text-[var(--theme-accent)]">
                      {activeLesson.module}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{activeLesson.levelName}</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono-tabular">{activeLesson.durationMinutes} minutes</span>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {(() => {
                      const isBookmarked = savedMaterials.some(
                        (m) => m.category === 'lesson' && m.lessonId === activeLesson.id
                      );
                      const isCompleted = Boolean(progressMap.get(activeLesson.id)?.completed);
                      return (
                        <>
                          <button
                            type="button"
                            onClick={() =>
                              toggleBookmarkLesson({
                                id: activeLesson.id,
                                module: activeLesson.module,
                                title: activeLesson.title,
                                levelName: activeLesson.levelName,
                                summary: activeLesson.summary,
                              })
                            }
                            className={`min-h-[38px] px-3 py-1.5 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 transition-colors ${
                              isBookmarked
                                ? 'bg-amber-50 dark:bg-amber-950/45 border-amber-300 dark:border-amber-700 text-amber-900 dark:text-amber-100'
                                : 'bg-[var(--theme-card-bg)] border-[var(--theme-border)] text-[var(--theme-text-primary)] hover:bg-[var(--theme-hover-bg)]'
                            }`}
                          >
                            <Bookmark className="w-3.5 h-3.5 shrink-0" />
                            <span>{isBookmarked ? 'Saved to Lessons' : 'Bookmark Lesson'}</span>
                          </button>

                          <button
                            type="button"
                            onClick={handleMarkLessonCompleted}
                            className={`min-h-[38px] px-3 py-1.5 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 transition-colors ${
                              isCompleted
                                ? 'bg-emerald-50 dark:bg-emerald-950/45 border-emerald-200 dark:border-emerald-800/70 text-emerald-900 dark:text-emerald-200'
                                : 'bg-[var(--theme-button-bg)] border-[var(--theme-button-bg)] text-[var(--theme-button-text)] hover:opacity-90'
                            }`}
                          >
                            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                            <span>{isCompleted ? 'Completed' : 'Mark Completed'}</span>
                          </button>
                        </>
                      );
                    })()}
                  </div>
                </div>
                <h2 className="font-display text-2xl sm:text-3xl font-semibold text-[var(--theme-text-primary)]">
                  {activeLesson.title}
                </h2>
                <p className="text-sm sm:text-base text-[var(--theme-text-secondary)] leading-relaxed">
                  {activeLesson.summary}
                </p>

                {/* Video Player if provided */}
                {activeLesson.videoUrl && activeLesson.videoUrl.trim().length > 0 && (
                  <div className="pt-2 w-full min-w-0">
                    <LessonVideoPlayer
                      url={activeLesson.videoUrl}
                      title={activeLesson.title}
                    />
                  </div>
                )}

                {/* Audio Player for Listening or Speaking */}
                {(module === 'listening' || module === 'speaking') && (
                  <AudioLessonPlayer
                    audioUrl={activeLesson.audioUrl}
                    transcriptText={
                      activeLesson.contentBlocks.transcript ||
                      activeLesson.contentBlocks.sampleConversation
                        ?.map((c) => `${c.speaker}: ${c.line}`)
                        .join(' ')
                    }
                    title={activeLesson.title}
                  />
                )}

                {/* Downloadable Documents */}
                {activeLesson.downloadableDocs && activeLesson.downloadableDocs.length > 0 && (
                  <div className="pt-3 border-t border-[var(--theme-border)] flex flex-wrap gap-3">
                    {activeLesson.downloadableDocs.map((docItem, idx) =>
                      docItem.url.startsWith('#') ? (
                        <button
                          key={idx}
                          type="button"
                          onClick={() =>
                            downloadLessonWorksheet(
                              activeLesson.id,
                              `${activeLesson.id}-study-notes.txt`
                            ).catch((err) =>
                              setLessonAccessError(
                                err instanceof Error ? err.message : 'Download denied.'
                              )
                            )
                          }
                          className="inline-flex items-center gap-2 min-h-[40px] max-w-full px-3.5 py-2 rounded-lg border border-[var(--theme-border)] bg-[var(--theme-hover-bg)] hover:opacity-90 text-xs font-semibold text-[var(--theme-text-primary)] break-words"
                        >
                          <Download className="w-3.5 h-3.5 shrink-0" />
                          <span>{docItem.title}</span>
                        </button>
                      ) : (
                        <a
                          key={idx}
                          href={resolveMediaUrl(docItem.url)}
                          download={`${activeLesson.id}-worksheet`}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-2 min-h-[40px] max-w-full px-3.5 py-2 rounded-lg border border-[var(--theme-border)] bg-[var(--theme-hover-bg)] hover:opacity-90 text-xs font-semibold text-[var(--theme-text-primary)] break-words"
                        >
                          <Download className="w-3.5 h-3.5 shrink-0" />
                          <span>{docItem.title}</span>
                        </a>
                      )
                    )}
                  </div>
                )}
              </div>

              {/* MODULE-SPECIFIC CONTENT */}

              {/* A. LISTENING TRANSCRIPT */}
              {module === 'listening' && activeLesson.contentBlocks.transcript && (
                <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-5 sm:p-7 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <h3 className="text-lg font-semibold text-[var(--theme-text-primary)]">Audio Transcript</h3>
                    <button
                      type="button"
                      onClick={() => setShowTranscript((v) => !v)}
                      className="px-3.5 py-1.5 text-xs font-semibold rounded-lg border border-[var(--theme-border)] hover:bg-[var(--theme-hover-bg)] text-[var(--theme-text-primary)]"
                    >
                      {showTranscript ? 'Hide Transcript' : 'Show Transcript'}
                    </button>
                  </div>
                  {showTranscript ? (
                    <div className="text-sm text-[var(--theme-text-primary)] leading-relaxed whitespace-pre-line bg-[var(--theme-page-bg)] p-4 sm:p-5 rounded-xl border border-[var(--theme-border)]">
                      {activeLesson.contentBlocks.transcript}
                    </div>
                  ) : (
                    <p className="text-xs text-[var(--theme-text-secondary)]">
                      Tip: Listen through once without reading, then reveal the transcript to verify subtle phrases.
                    </p>
                  )}
                </div>
              )}

              {/* B. READING PASSAGE */}
              {module === 'reading' && activeLesson.contentBlocks.passage && (
                <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-5 sm:p-7 space-y-4">
                  <h3 className="text-lg font-semibold text-[var(--theme-text-primary)]">Reading Passage</h3>
                  <div className="text-sm sm:text-base text-[var(--theme-text-primary)] leading-relaxed whitespace-pre-line font-serif">
                    {activeLesson.contentBlocks.passage}
                  </div>
                </div>
              )}

              {/* C. SPEAKING PRACTICE */}
              {module === 'speaking' && (
                <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-5 sm:p-7 space-y-6">
                  {activeLesson.contentBlocks.speakingPrompt && (
                    <div className="bg-[var(--theme-page-bg)] border border-[var(--theme-border)] rounded-xl p-5">
                      <div className="text-xs font-semibold text-[var(--theme-accent)] mb-1">
                        Speaking Assignment Prompt
                      </div>
                      <p className="text-sm text-[var(--theme-text-primary)] font-medium leading-relaxed">
                        {activeLesson.contentBlocks.speakingPrompt}
                      </p>
                    </div>
                  )}

                  {activeLesson.contentBlocks.pronunciationFocus && (
                    <div>
                      <h3 className="text-sm font-semibold text-[var(--theme-text-primary)] mb-1.5">
                        Pronunciation & Intonation Focus
                      </h3>
                      <p className="text-sm text-[var(--theme-text-secondary)] leading-relaxed">
                        {activeLesson.contentBlocks.pronunciationFocus}
                      </p>
                    </div>
                  )}

                  {activeLesson.contentBlocks.sampleConversation &&
                    activeLesson.contentBlocks.sampleConversation.length > 0 && (
                      <div className="space-y-3">
                        <h3 className="text-base font-semibold text-[var(--theme-text-primary)]">
                          Sample Conversation
                        </h3>
                        <div className="space-y-2.5">
                          {activeLesson.contentBlocks.sampleConversation.map((line, i) => (
                            <div
                              key={i}
                              className="p-4 rounded-xl bg-[var(--theme-page-bg)] border border-[var(--theme-border)]"
                            >
                              <span className="text-xs font-semibold text-[#1D4ED8] dark:text-blue-400 block mb-1">
                                {line.speaker}
                              </span>
                              <p className="text-sm text-[var(--theme-text-primary)]">{line.line}</p>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                  {activeLesson.contentBlocks.sampleAnswers &&
                    activeLesson.contentBlocks.sampleAnswers.length > 0 && (
                      <div className="space-y-3">
                        <h3 className="text-base font-semibold text-[var(--theme-text-primary)]">
                          Questions & Model Answers
                        </h3>
                        {activeLesson.contentBlocks.sampleAnswers.map((qa, i) => (
                          <div key={i} className="p-4 rounded-xl border border-[var(--theme-border)] space-y-1.5">
                            <div className="text-sm font-semibold text-[var(--theme-text-primary)]">{qa.question}</div>
                            <p className="text-sm text-[var(--theme-text-secondary)]">{qa.answer}</p>
                          </div>
                        ))}
                      </div>
                    )}
                </div>
              )}

              {/* D. WRITING MODULE — HIGH PRIORITY */}
              {module === 'writing' && (
                <div className="space-y-6">
                  {/* Task Prompt, Structure, Sample Essay */}
                  <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-5 sm:p-7 space-y-6">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <div className="text-xs font-semibold text-[var(--theme-accent)] uppercase tracking-wider">
                          {activeLesson.contentBlocks.writingType || 'Academic'} Writing Task
                        </div>
                        <h3 className="text-lg font-semibold text-[var(--theme-text-primary)] mt-1">
                          Assignment Prompt
                        </h3>
                      </div>
                      {activeLesson.contentBlocks.sampleEssay && (
                        <button
                          type="button"
                          onClick={() => setShowSampleEssay((v) => !v)}
                          className="px-3.5 py-1.5 text-xs font-semibold rounded-lg border border-[var(--theme-border)] hover:bg-[var(--theme-hover-bg)] text-[var(--theme-text-primary)]"
                        >
                          {showSampleEssay ? 'Hide Sample Essay' : 'View Model Sample'}
                        </button>
                      )}
                    </div>

                    <div className="p-5 bg-[var(--theme-page-bg)] border border-[var(--theme-border)] rounded-xl text-sm text-[var(--theme-text-primary)] leading-relaxed font-medium">
                      {activeLesson.contentBlocks.writingPrompt}
                    </div>

                    {activeLesson.contentBlocks.writingStructure &&
                      activeLesson.contentBlocks.writingStructure.length > 0 && (
                        <div className="space-y-3">
                          <h4 className="text-sm font-semibold text-[var(--theme-text-primary)]">
                            Recommended Structure Blueprint
                          </h4>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            {activeLesson.contentBlocks.writingStructure.map((st, idx) => (
                              <div
                                key={idx}
                                className="p-4 rounded-xl bg-[var(--theme-hover-bg)] border border-[var(--theme-border)]"
                              >
                                <div className="text-xs font-semibold text-[var(--theme-text-primary)] mb-1">
                                  {st.step}
                                </div>
                                <p className="text-xs text-[var(--theme-text-secondary)] leading-relaxed">
                                  {st.guidance}
                                </p>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                    {showSampleEssay && activeLesson.contentBlocks.sampleEssay && (
                      <div className="p-5 rounded-xl bg-amber-50/70 dark:bg-amber-950/35 border border-amber-200 dark:border-amber-800/70 space-y-2">
                        <div className="text-xs font-semibold text-amber-800 dark:text-amber-300">
                          Annotated Model Response
                        </div>
                        <div className="text-sm text-[var(--theme-text-primary)] leading-relaxed whitespace-pre-line">
                          {activeLesson.contentBlocks.sampleEssay}
                        </div>
                      </div>
                    )}

                    {activeLesson.contentBlocks.grammarSupport &&
                      activeLesson.contentBlocks.grammarSupport.length > 0 && (
                        <div className="pt-2 border-t border-[var(--theme-border)]">
                          <h4 className="text-sm font-semibold text-[var(--theme-text-primary)] mb-2">
                            Grammar Support Patterns
                          </h4>
                          <ul className="space-y-1.5 text-xs text-[var(--theme-text-secondary)]">
                            {activeLesson.contentBlocks.grammarSupport.map((g, i) => (
                              <li key={i}>• {g}</li>
                            ))}
                          </ul>
                        </div>
                      )}
                  </div>

                  {/* Student Assignment Composer */}
                  <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-5 sm:p-7 space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <h3 className="text-lg font-semibold text-[var(--theme-text-primary)]">
                          Submit Your Writing Assignment
                        </h3>
                        <p className="text-xs text-[var(--theme-text-secondary)]">
                          {writingQuota
                            ? `${writingQuota.remaining} / ${writingQuota.limit} AI checks remaining today · Myanmar Time (${writingQuota.yangonDate})`
                            : 'Write directly below to receive AI feedback on this website (up to 2 submissions per day, Myanmar Time).'}
                        </p>
                      </div>
                      <span className="text-xs font-mono-tabular text-[var(--theme-text-secondary)]">
                        {wordCount} words · {charCount.toLocaleString()} / 12,000 chars
                      </span>
                    </div>

                    <textarea
                      rows={10}
                      maxLength={12000}
                      value={writingDraft}
                      onChange={(e) => setWritingDraft(e.target.value)}
                      placeholder="Begin drafting your paragraph, formal email, or essay here..."
                      className="w-full p-4 text-sm text-[var(--theme-text-primary)] bg-[var(--theme-input-bg)] border border-[var(--theme-border)] rounded-xl leading-relaxed focus:border-[var(--theme-accent)] focus:outline-none"
                    />

                    <div className="space-y-3">
                      <input
                        ref={writingFileInputRef}
                        type="file"
                        accept=".pdf,.doc,.docx,.jpg,.jpeg,.png,.webp,.gif,.txt"
                        onChange={handleAttachmentUpload}
                        className="hidden"
                      />

                      {writingAttachmentMeta && !uploadingDoc && (
                        <div className="flex flex-wrap items-center justify-between gap-3 p-3 rounded-xl border border-emerald-200 dark:border-emerald-800/70 bg-emerald-50/70 dark:bg-emerald-950/30">
                          <div className="flex items-center gap-2.5 min-w-0">
                            <FileText className="w-4 h-4 text-emerald-700 dark:text-emerald-300 shrink-0" />
                            <div className="min-w-0">
                              <div className="text-xs font-semibold text-emerald-950 dark:text-emerald-100 truncate">
                                {writingAttachmentMeta.filename}
                              </div>
                              <div className="text-[11px] text-emerald-800/80 dark:text-emerald-200/80 font-mono-tabular">
                                {formatFileSize(writingAttachmentMeta.sizeBytes)} · Uploaded
                              </div>
                            </div>
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              type="button"
                              onClick={() => writingFileInputRef.current?.click()}
                              className="px-2.5 py-1.5 text-[11px] font-semibold rounded-lg border border-emerald-300 dark:border-emerald-700 text-emerald-900 dark:text-emerald-100 hover:bg-emerald-100/70 dark:hover:bg-emerald-900/40"
                            >
                              Replace
                            </button>
                            <button
                              type="button"
                              onClick={handleRemoveAttachment}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-semibold rounded-lg border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                            >
                              <Trash2 className="w-3 h-3" />
                              Remove
                            </button>
                          </div>
                        </div>
                      )}

                      {uploadingDoc && (
                        <div className="p-3 rounded-xl border border-[var(--theme-border)] bg-[var(--theme-hover-bg)] space-y-2">
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <span className="font-semibold text-[var(--theme-text-primary)] truncate">
                              Uploading {writingSelectedFile?.name || 'attachment'}...
                            </span>
                            <span className="font-mono-tabular text-[var(--theme-text-secondary)] shrink-0">
                              {writingUploadProgress}%
                            </span>
                          </div>
                          <div className="w-full h-1.5 rounded-full bg-[var(--theme-border)] overflow-hidden">
                            <div
                              className="h-full rounded-full bg-[var(--theme-accent)] transition-all duration-150"
                              style={{ width: `${Math.max(2, Math.min(100, writingUploadProgress))}%` }}
                            />
                          </div>
                        </div>
                      )}

                      {writingUploadError && !uploadingDoc && (
                        <div className="flex flex-wrap items-center justify-between gap-3 p-3 rounded-xl border border-rose-200 dark:border-rose-800/70 bg-rose-50/70 dark:bg-rose-950/35 text-xs text-rose-900 dark:text-rose-200">
                          <div className="flex items-start gap-2 min-w-0">
                            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                            <span>{writingUploadError}</span>
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            {writingSelectedFile && (
                              <button
                                type="button"
                                onClick={() => void performAttachmentUpload(writingSelectedFile)}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-semibold rounded-lg border border-rose-300 dark:border-rose-700 hover:bg-rose-100/70 dark:hover:bg-rose-900/40"
                              >
                                <RotateCcw className="w-3 h-3" />
                                Retry
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={handleRemoveAttachment}
                              className="px-2.5 py-1.5 text-[11px] font-semibold rounded-lg border border-rose-300 dark:border-rose-700 hover:bg-rose-100/70 dark:hover:bg-rose-900/40"
                            >
                              Clear
                            </button>
                          </div>
                        </div>
                      )}

                      <div className="flex flex-wrap items-center justify-between gap-3 sm:gap-4">
                        <div className="space-y-1">
                          <button
                            type="button"
                            disabled={uploadingDoc || submittingWriting}
                            onClick={() => writingFileInputRef.current?.click()}
                            className="inline-flex items-center gap-2 min-h-[44px] px-3.5 py-2 rounded-lg border border-[var(--theme-border)] bg-[var(--theme-card-bg)] hover:bg-[var(--theme-hover-bg)] text-xs font-semibold text-[var(--theme-text-primary)] disabled:opacity-60 max-w-full"
                          >
                            {uploadingDoc ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                            ) : (
                              <Upload className="w-3.5 h-3.5 shrink-0" />
                            )}
                            <span>
                              {uploadingDoc
                                ? 'Uploading...'
                                : writingAttachmentMeta
                                  ? 'Replace Attachment'
                                  : 'Attach File (Optional)'}
                            </span>
                          </button>
                          <p className="text-[11px] text-[var(--theme-text-secondary)]">
                            PDF, DOC, DOCX, TXT, JPG, PNG, WebP, or GIF · Max 20 MB
                          </p>
                        </div>

                        <div className="flex flex-wrap items-center gap-3 w-full sm:w-auto">
                          <button
                            type="button"
                            disabled={submittingWriting || uploadingDoc}
                            onClick={() => handleWritingSubmit('draft')}
                            className="flex-1 sm:flex-initial min-h-[44px] px-4 py-2.5 text-xs font-semibold border border-[var(--theme-border)] rounded-lg text-[var(--theme-text-primary)] hover:bg-[var(--theme-hover-bg)] disabled:opacity-60"
                          >
                            Save Draft
                          </button>
                          <button
                            type="button"
                            disabled={submittingWriting || uploadingDoc || dailyQuotaReached}
                            onClick={() => handleWritingSubmit('submitted')}
                            className="flex-1 sm:flex-initial min-h-[44px] px-5 py-2.5 text-xs font-semibold bg-[var(--theme-button-bg)] hover:opacity-90 text-[var(--theme-button-text)] rounded-lg inline-flex items-center justify-center gap-2 disabled:opacity-60"
                          >
                            {submittingWriting ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                            ) : (
                              <Sparkles className="w-3.5 h-3.5 shrink-0" />
                            )}
                            <span>
                              {submittingWriting
                                ? 'Submitting...'
                                : dailyQuotaReached
                                  ? 'Daily Limit Reached (2/2)'
                                  : 'Check Your Assignments with AI'}
                            </span>
                          </button>
                        </div>
                      </div>
                    </div>

                    {writingStatusMsg && (
                      <div className="p-3 rounded-lg bg-[var(--theme-hover-bg)] border border-[var(--theme-border)] text-xs text-[var(--theme-text-primary)]">
                        {writingStatusMsg}
                      </div>
                    )}
                  </div>

                  {/* Student Submission History & Teacher Feedback */}
                  <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-5 sm:p-7 space-y-4">
                    <h3 className="text-lg font-semibold text-[var(--theme-text-primary)]">
                      Your Writing Submission History & Teacher Feedback
                    </h3>
                    {!firebaseUser ? (
                      <p className="text-sm text-[var(--theme-text-secondary)]">
                        Sign in to view your submitted essays and teacher rubric scores.
                      </p>
                    ) : mySubmissions.length === 0 ? (
                      <p className="text-sm text-[var(--theme-text-secondary)]">
                        No writing submissions yet. Submit your first draft above to receive instructor feedback.
                      </p>
                    ) : (
                      <div className="space-y-4">
                        {mySubmissions.map((sub) => (
                          <div
                            key={sub.id}
                            className="p-5 rounded-xl border border-[var(--theme-border)] bg-[var(--theme-page-bg)] space-y-3"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div>
                                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                                  <div className="text-sm font-semibold text-[var(--theme-text-primary)]">
                                    {sub.lessonTitle}
                                  </div>
                                  <WritingAiStatusBadge submission={sub} />
                                </div>
                                <div className="text-xs text-[var(--theme-text-secondary)] font-mono-tabular">
                                  {sub.wordCount} words
                                  {sub.yangonDate ? ` · ${sub.yangonDate} (MMT)` : ''}
                                  {` · Status: ${sub.status.replace('_', ' ')}`}
                                </div>
                              </div>
                              {sub.overallScore !== undefined && (
                                <div className="text-right">
                                  <div className="text-xl font-bold font-mono-tabular text-[var(--theme-text-primary)]">
                                    {sub.overallScore}/100
                                  </div>
                                  <div className="text-[11px] text-[var(--theme-text-secondary)]">Overall Score</div>
                                </div>
                              )}
                            </div>

                            <p className="text-xs text-[var(--theme-text-primary)] whitespace-pre-line bg-[var(--theme-card-bg)] p-3.5 rounded-lg border border-[var(--theme-border)]">
                              {sub.content}
                            </p>

                            {sub.attachmentUrl && (
                              <button
                                type="button"
                                disabled={downloadingAttachmentId === sub.id}
                                onClick={() => void handleDownloadOwnAttachment(sub)}
                                className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border border-[var(--theme-border)] bg-[var(--theme-card-bg)] hover:bg-[var(--theme-hover-bg)] text-xs font-semibold text-[#1D4ED8] dark:text-blue-400 disabled:opacity-60"
                              >
                                {downloadingAttachmentId === sub.id ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                                ) : (
                                  <Download className="w-3.5 h-3.5 shrink-0" />
                                )}
                                <span className="truncate max-w-[260px]">
                                  {sub.attachmentFilename || 'Download Attachment'}
                                </span>
                                {typeof sub.attachmentSizeBytes === 'number' &&
                                  sub.attachmentSizeBytes > 0 && (
                                    <span className="text-[11px] font-mono-tabular text-[var(--theme-text-secondary)]">
                                      ({formatFileSize(sub.attachmentSizeBytes)})
                                    </span>
                                  )}
                              </button>
                            )}

                            <WritingAiFeedbackCard submission={sub} />

                            {sub.teacherFeedback && (
                              <div className="p-4 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/70 space-y-2">
                                <div className="text-xs font-semibold text-emerald-900 dark:text-emerald-200">
                                  Teacher Feedback {sub.reviewedBy ? `by ${sub.reviewedBy}` : ''}
                                </div>
                                <p className="text-sm text-emerald-950 dark:text-emerald-100 leading-relaxed">
                                  {sub.teacherFeedback}
                                </p>
                                {sub.rubricScores && (
                                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2 text-xs font-mono-tabular text-emerald-900 dark:text-emerald-200">
                                    <div>Task: {sub.rubricScores.taskAchievement}/25</div>
                                    <div>Coherence: {sub.rubricScores.coherence}/25</div>
                                    <div>Lexical: {sub.rubricScores.lexicalResource}/25</div>
                                    <div>Grammar: {sub.rubricScores.grammar}/25</div>
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* E. GRAMMAR LESSON CONTENT */}
              {module === 'grammar' && (
                <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-5 sm:p-7 space-y-5">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <h3 className="text-lg font-semibold text-[var(--theme-text-primary)]">
                      {activeLesson.contentBlocks.grammarRuleTitle || 'Grammar Rule'}
                    </h3>
                    {(() => {
                      const grammarNoteId = firebaseUser
                        ? sanitizeId(`gram_${firebaseUser.uid.slice(0, 10)}_${activeLesson.id}`).slice(
                            0,
                            190
                          )
                        : '';
                      const isSaved = Boolean(
                        grammarNoteId && savedMaterials.some((m) => m.id === grammarNoteId)
                      );
                      return (
                        <button
                          type="button"
                          onClick={() => {
                            const examplesText = (
                              activeLesson.contentBlocks.grammarExamples || []
                            )
                              .map((ex) => `• "${ex.sentence}" (${ex.note})`)
                              .join('\n');
                            const fullNote = [
                              activeLesson.contentBlocks.grammarExplanation || '',
                              examplesText,
                            ]
                              .filter(Boolean)
                              .join('\n\n');
                            saveMaterialItem({
                              id: grammarNoteId || undefined,
                              category: 'grammar',
                              lessonId: activeLesson.id,
                              module,
                              title:
                                activeLesson.contentBlocks.grammarRuleTitle || activeLesson.title,
                              subtitle: activeLesson.levelName,
                              content: fullNote || activeLesson.summary,
                            });
                          }}
                          className={`min-h-[36px] px-3 py-1.5 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 ${
                            isSaved
                              ? 'bg-emerald-50 dark:bg-emerald-950/45 border-emerald-200 dark:border-emerald-800/70 text-emerald-900 dark:text-emerald-200'
                              : 'border-[var(--theme-border)] text-[var(--theme-text-primary)] hover:bg-[var(--theme-hover-bg)]'
                          }`}
                        >
                          {isSaved ? <Check className="w-3.5 h-3.5" /> : <Bookmark className="w-3.5 h-3.5" />}
                          <span>{isSaved ? 'Grammar Note Saved' : 'Save Grammar Note'}</span>
                        </button>
                      );
                    })()}
                  </div>
                  <p className="text-sm text-[var(--theme-text-primary)] leading-relaxed">
                    {activeLesson.contentBlocks.grammarExplanation}
                  </p>
                  {activeLesson.contentBlocks.grammarExamples &&
                    activeLesson.contentBlocks.grammarExamples.length > 0 && (
                      <div className="space-y-3 pt-2">
                        <h4 className="text-sm font-semibold text-[var(--theme-text-primary)]">Annotated Examples</h4>
                        {activeLesson.contentBlocks.grammarExamples.map((ex, i) => (
                          <div
                            key={i}
                            className="p-4 rounded-xl bg-[var(--theme-page-bg)] border border-[var(--theme-border)] space-y-1"
                          >
                            <div className="text-sm font-semibold text-[var(--theme-text-primary)]">
                              “{ex.sentence}”
                            </div>
                            <div className="text-xs text-[var(--theme-text-secondary)]">{ex.note}</div>
                          </div>
                        ))}
                      </div>
                    )}
                </div>
              )}

              {/* VOCABULARY & TIPS (Shared if present) */}
              {activeLesson.contentBlocks.vocabulary &&
                activeLesson.contentBlocks.vocabulary.length > 0 && (
                  <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-5 sm:p-7 space-y-4">
                    <h3 className="text-lg font-semibold text-[var(--theme-text-primary)]">Vocabulary Resources</h3>
                    <div className="divide-y divide-[var(--theme-border)]">
                      {activeLesson.contentBlocks.vocabulary.map((v, i) => {
                        const vocabId = firebaseUser
                          ? sanitizeId(
                              `voc_${firebaseUser.uid.slice(0, 10)}_${activeLesson.id}_${v.term.toLowerCase()}`
                            ).slice(0, 190)
                          : '';
                        const isSaved = Boolean(
                          vocabId && savedMaterials.some((m) => m.id === vocabId)
                        );
                        return (
                          <div
                            key={i}
                            className="py-3 first:pt-0 last:pb-0 flex flex-col sm:flex-row sm:items-start justify-between gap-2"
                          >
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-baseline gap-2">
                                <span className="text-sm font-semibold text-[var(--theme-text-primary)]">{v.term}</span>
                                <span className="text-xs italic text-[var(--theme-text-secondary)]">{v.partOfSpeech}</span>
                              </div>
                              <p className="text-sm text-[var(--theme-text-primary)] mt-0.5">{v.definition}</p>
                              <p className="text-xs text-[var(--theme-text-secondary)] mt-1">Example: “{v.example}”</p>
                            </div>
                            <button
                              type="button"
                              onClick={() =>
                                saveMaterialItem({
                                  id: vocabId || undefined,
                                  category: 'vocabulary',
                                  lessonId: activeLesson.id,
                                  module,
                                  title: v.term,
                                  subtitle: v.partOfSpeech,
                                  content: `${v.definition}${v.example ? `\nExample: "${v.example}"` : ''}`,
                                })
                              }
                              className={`min-h-[34px] px-3 py-1 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 shrink-0 ${
                                isSaved
                                  ? 'bg-emerald-50 dark:bg-emerald-950/45 border-emerald-200 dark:border-emerald-800/70 text-emerald-900 dark:text-emerald-200'
                                  : 'border-[var(--theme-border)] text-[var(--theme-text-primary)] hover:bg-[var(--theme-hover-bg)]'
                              }`}
                            >
                              {isSaved ? (
                                <Check className="w-3.5 h-3.5" />
                              ) : (
                                <Bookmark className="w-3.5 h-3.5" />
                              )}
                              <span>{isSaved ? 'Saved' : 'Save Word'}</span>
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

              {activeLesson.contentBlocks.tips && activeLesson.contentBlocks.tips.length > 0 && (
                <div className="bg-[var(--theme-page-bg)] border border-[var(--theme-border)] rounded-2xl p-5 sm:p-6 space-y-2.5">
                  <h3 className="text-sm font-semibold text-[var(--theme-text-primary)]">Study Tips</h3>
                  <ul className="space-y-1.5 text-sm text-[var(--theme-text-secondary)]">
                    {activeLesson.contentBlocks.tips.map((tip, i) => (
                      <li key={i}>• {tip}</li>
                    ))}
                  </ul>
                </div>
              )}

              {/* INTERACTIVE EXERCISES & QUIZZES */}
              {activeExercises.length > 0 && (
                <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-5 sm:p-7 space-y-6">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h3 className="text-lg font-semibold text-[var(--theme-text-primary)]">
                        Practice Exercises & Comprehension Check
                      </h3>
                      <p className="text-xs text-[var(--theme-text-secondary)]">
                        Complete the questions below and verify your score immediately.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setShowAnswerKey((v) => !v)}
                      className="px-3 py-1.5 text-xs font-semibold border border-[var(--theme-border)] rounded-lg text-[var(--theme-text-primary)] hover:bg-[var(--theme-hover-bg)]"
                    >
                      {showAnswerKey ? 'Hide Answer Key' : 'Answer Key'}
                    </button>
                  </div>

                  <div className="space-y-5">
                    {activeExercises.map((q, idx) => {
                      const val = quizAnswers[q.id] || '';
                      const isCorrect =
                        val.trim().toLowerCase() === q.correctAnswer.trim().toLowerCase();

                      return (
                        <div
                          key={q.id}
                          className="p-4 sm:p-5 rounded-xl bg-[var(--theme-page-bg)] border border-[var(--theme-border)] space-y-3"
                        >
                          <div className="text-sm font-semibold text-[var(--theme-text-primary)]">
                            <span className="font-mono-tabular text-[var(--theme-text-secondary)] mr-2">
                              {idx + 1}.
                            </span>
                            {q.prompt}
                          </div>

                          {q.type === 'fill_blank' ? (
                            <input
                              type="text"
                              value={val}
                              disabled={quizChecked}
                              onChange={(e) =>
                                setQuizAnswers((prev) => ({ ...prev, [q.id]: e.target.value }))
                              }
                              placeholder="Type the missing word..."
                              className="w-full sm:w-80 min-h-[44px] px-3.5 py-2 text-sm text-[var(--theme-text-primary)] bg-[var(--theme-input-bg)] border border-[var(--theme-border)] rounded-lg focus:border-[var(--theme-accent)] focus:outline-none"
                            />
                          ) : (
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                              {(q.options || []).map((opt) => (
                                <button
                                  key={opt}
                                  type="button"
                                  disabled={quizChecked}
                                  onClick={() =>
                                    setQuizAnswers((prev) => ({ ...prev, [q.id]: opt }))
                                  }
                                  className={`min-h-[44px] text-left px-3.5 py-2.5 rounded-lg border text-sm transition-colors break-words ${
                                    val === opt
                                      ? 'bg-[var(--theme-button-bg)] text-[var(--theme-button-text)] border-[var(--theme-button-bg)]'
                                      : 'bg-[var(--theme-card-bg)] text-[var(--theme-text-primary)] border-[var(--theme-border)] hover:border-[var(--theme-accent)]/60'
                                  }`}
                                >
                                  {opt}
                                </button>
                              ))}
                            </div>
                          )}

                          {(quizChecked || showAnswerKey) && (
                            <div
                              className={`p-3 rounded-lg text-xs ${
                                quizChecked
                                  ? isCorrect
                                    ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-900 dark:text-emerald-200 border border-emerald-200 dark:border-emerald-800/70'
                                    : 'bg-rose-50 dark:bg-rose-950/45 text-rose-900 dark:text-rose-200 border border-rose-200 dark:border-rose-800/70'
                                  : 'bg-[var(--theme-hover-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)]'
                              }`}
                            >
                              <div className="font-semibold mb-0.5">
                                {quizChecked
                                  ? isCorrect
                                    ? 'Correct'
                                    : `Incorrect — Expected: ${q.correctAnswer}`
                                  : `Answer: ${q.correctAnswer}`}
                              </div>
                              <div>{q.explanation}</div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-4 pt-2 border-t border-[var(--theme-border)]">
                    <div className="text-sm font-mono-tabular font-semibold text-[var(--theme-text-primary)]">
                      {quizChecked
                        ? `Score: ${correctExerciseCount} / ${activeExercises.length}`
                        : `${Object.keys(quizAnswers).length} / ${activeExercises.length} answered`}
                    </div>
                    <div className="flex flex-wrap items-center gap-3 w-full sm:w-auto">
                      {quizChecked && (
                        <button
                          type="button"
                          onClick={() => {
                            setQuizAnswers({});
                            setQuizChecked(false);
                            setQuizNotice('');
                          }}
                          className="min-h-[44px] px-4 py-2 text-xs font-semibold border border-[var(--theme-border)] rounded-lg text-[var(--theme-text-primary)] hover:bg-[var(--theme-hover-bg)]"
                        >
                          Try Again
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={handleCheckExercises}
                        className="min-h-[44px] flex-1 sm:flex-initial px-5 py-2.5 bg-[var(--theme-button-bg)] hover:opacity-90 text-[var(--theme-button-text)] text-xs font-semibold rounded-lg inline-flex items-center justify-center gap-2"
                      >
                        <FileText className="w-3.5 h-3.5" />
                        <span>Check Answers</span>
                      </button>
                    </div>
                  </div>
                  {quizNotice && (
                    <p className="text-xs text-[var(--theme-text-secondary)]">{quizNotice}</p>
                  )}
                </div>
              )}
            </>
          )}
        </section>
      </div>
    </main>
  );
}
