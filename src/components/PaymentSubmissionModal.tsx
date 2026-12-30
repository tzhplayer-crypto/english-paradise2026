import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Image as ImageIcon,
  Loader2,
  Lock,
  Mail,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import { useLanguage } from '../context/LanguageContext';
import {
  containsMyanmarScript,
  getBurmesePlanText,
} from '../i18n/burmeseCms';
import { BRAND_NAME } from '../constants/branding';
import { BrandLogo } from './BrandLogo';
import { sanitizeDisplayUrl, validatePaymentScreenshotFile } from '../utils/mediaUpload';
import { apiFetch, resolveApiUrl } from '../utils/apiClient';
import {
  PAYMENT_METHOD_META,
  getEnabledPaymentMethods,
  getPaymentMethodLabel,
  type PaymentMethodId,
  type PublicPaymentMethodItem,
} from '../utils/paymentMethods';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function formatFileSize(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function createIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `pay_${crypto.randomUUID().replace(/-/g, '')}`;
  }
  return `pay_${Date.now()}_${Math.random().toString(36).slice(2, 12)}`;
}

type SubmitStage = 'idle' | 'uploading' | 'submitting' | 'confirming';

export function PaymentSubmissionModal() {
  const {
    paymentModalOpen,
    setPaymentModalOpen,
    setAuthModalOpen,
    navigate,
    membershipPlans,
    selectedPaymentPlanId,
    lifetimePlan,
    siteSettings,
    burmeseContent,
    firebaseUser,
    userProfile,
    membershipStatus,
    hasLessonAccess,
    isMembershipExpired,
    isAdmin,
    submitLifetimePayment,
    retryPaymentNotificationEmail,
    myPurchaseRequests,
  } = useApp();
  const { language, t, translateCms } = useLanguage();

  const enabledPlans = membershipPlans.filter((p) => p.isPublished !== false);
  const [chosenPlanId, setChosenPlanId] = useState<string>(selectedPaymentPlanId || '');
  const [screenshotFile, setScreenshotFile] = useState<File | null>(null);
  const [localPreviewUrl, setLocalPreviewUrl] = useState('');
  const [uploadError, setUploadError] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [submitStage, setSubmitStage] = useState<SubmitStage>('idle');
  const [submitError, setSubmitError] = useState('');
  const [retryScreenshotFile, setRetryScreenshotFile] = useState<File | null>(null);
  const [retryingEmail, setRetryingEmail] = useState(false);
  const [pendingRetryFile, setPendingRetryFile] = useState<File | null>(null);
  const [pendingRetrying, setPendingRetrying] = useState(false);
  const [pendingRetryFeedback, setPendingRetryFeedback] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);
  const [submittedRecord, setSubmittedRecord] = useState<{
    id: string;
    email: string;
    fullName: string;
    planName: string;
    paymentMethodLabel?: string;
    priceDisplay: string;
    subtitleDisplay: string;
    screenshotFilename: string;
    telegramNotificationStatus: 'pending' | 'sent' | 'failed';
    emailNotificationSent: boolean;
    emailError?: string;
    missingEnvVars?: string[];
    setupSteps?: string[];
  } | null>(null);
  const [selectedMethodId, setSelectedMethodId] = useState<PaymentMethodId | ''>('');
  const [remoteMethods, setRemoteMethods] = useState<PublicPaymentMethodItem[] | null>(null);
  const [copiedAccount, setCopiedAccount] = useState(false);
  const [qrImgBroken, setQrImgBroken] = useState(false);

  const modalScrollRef = useRef<HTMLDivElement | null>(null);
  const actionErrorRef = useRef<HTMLDivElement | null>(null);
  const submittingRef = useRef(false);
  const idempotencyKeyRef = useRef<string>('');
  const prevUidRef = useRef<string | null>(null);
  const wasModalOpenRef = useRef(false);

  useEffect(() => {
    const currentUid = firebaseUser?.uid || null;
    const uidChanged = prevUidRef.current !== currentUid;
    if (uidChanged) {
      prevUidRef.current = currentUid;
      idempotencyKeyRef.current = '';
      setSubmittedRecord(null);
      setSubmitError('');
      setUploadError('');
      setSubmitStage('idle');
      setScreenshotFile(null);
      setRetryScreenshotFile(null);
      setPendingRetryFile(null);
      setPendingRetryFeedback(null);
      setLocalPreviewUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return '';
      });
    }

    if (!paymentModalOpen) {
      wasModalOpenRef.current = false;
      setRemoteMethods(null);
      return;
    }

    const justOpened = !wasModalOpenRef.current;
    wasModalOpenRef.current = true;
    if (justOpened) {
      setChosenPlanId(selectedPaymentPlanId || enabledPlans[0]?.id || lifetimePlan.id);
      setSubmitError('');
      setUploadError('');
      setSubmitStage('idle');
      setQrImgBroken(false);
      setCopiedAccount(false);
    }
  }, [
    paymentModalOpen,
    selectedPaymentPlanId,
    firebaseUser?.uid,
    lifetimePlan.id,
  ]);

  useEffect(() => {
    setRemoteMethods(null);
  }, [siteSettings.paymentConfig?.methods]);

  useEffect(() => {
    if (!paymentModalOpen) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await apiFetch(resolveApiUrl('/api/payments/methods'), {
          method: 'GET',
        });
        if (!res.ok) return;
        const data = (await res.json().catch(() => null)) as {
          methods?: PublicPaymentMethodItem[];
        } | null;
        if (!cancelled && Array.isArray(data?.methods)) {
          setRemoteMethods(data.methods);
        }
      } catch {
        // Fallback smoothly to reactive siteSettings.paymentConfig
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [paymentModalOpen]);

  const enabledMethodsList: PublicPaymentMethodItem[] =
    remoteMethods !== null
      ? remoteMethods
      : getEnabledPaymentMethods(siteSettings.paymentConfig);

  useEffect(() => {
    if (!paymentModalOpen) return;
    if (enabledMethodsList.length === 0) {
      if (selectedMethodId !== '') setSelectedMethodId('');
      return;
    }
    const stillValid = enabledMethodsList.some((m) => m.id === selectedMethodId);
    if (!stillValid) {
      setSelectedMethodId(enabledMethodsList[0].id);
      setQrImgBroken(false);
      setCopiedAccount(false);
    }
  }, [paymentModalOpen, enabledMethodsList, selectedMethodId]);

  useEffect(() => {
    if (submitError) {
      actionErrorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [submitError]);

  useEffect(() => {
    return () => {
      if (localPreviewUrl) URL.revokeObjectURL(localPreviewUrl);
    };
  }, [localPreviewUrl]);

  if (!paymentModalOpen) return null;

  // Automatically retrieved read-only account identity (Firebase Auth first, Firestore profile fallback)
  const accountName = (firebaseUser?.displayName || userProfile?.displayName || '').trim();
  const accountEmail = (firebaseUser?.email || userProfile?.email || '').trim();
  const hasAccountName = accountName.length > 0;
  const hasAccountEmail = EMAIL_RE.test(accountEmail);
  const hasCompleteAccount = hasAccountName && hasAccountEmail;

  const missingAccountMessage =
    !hasAccountName && !hasAccountEmail
      ? t('payment.missingBothDesc')
      : !hasAccountName
        ? t('payment.missingNameDesc')
        : t('payment.missingEmailDesc');

  const activePlan =
    enabledPlans.find((p) => p.id === chosenPlanId) ||
    enabledPlans.find((p) => p.id === selectedPaymentPlanId) ||
    enabledPlans.find((p) => p.highlighted) ||
    enabledPlans[0] ||
    lifetimePlan;

  const localizedPlanName =
    (language === 'my'
      ? getBurmesePlanText(burmeseContent, activePlan.id, 'name')
      : undefined) || translateCms(activePlan.name);
  const localizedBillingLabel =
    (language === 'my'
      ? getBurmesePlanText(burmeseContent, activePlan.id, 'billingLabel')
      : undefined) || translateCms((activePlan.billingLabel || activePlan.tagline || '').trim());
  const localizedPriceSubtitle = (
    (language === 'my'
      ? getBurmesePlanText(burmeseContent, activePlan.id, 'priceSubtitle')
      : undefined) ||
    activePlan.priceSubtitle ||
    ''
  ).trim();

  const activeMethod =
    enabledMethodsList.find((m) => m.id === selectedMethodId) || null;
  const hasEnabledMethods = enabledMethodsList.length > 0;
  const methodName = activeMethod ? activeMethod.label : '';
  const accountNumber = activeMethod ? (activeMethod.accountNumber || '').trim() : '';
  const accountHolderName = activeMethod ? (activeMethod.accountName || '').trim() : '';
  const qrUrl = activeMethod ? sanitizeDisplayUrl(activeMethod.qrImageUrl) : '';
  const instructions = activeMethod ? (activeMethod.instructions || '').trim() : '';

  const pendingRequest = myPurchaseRequests.find((r) => r.status === 'pending_verification');
  const latestRejected = myPurchaseRequests.find((r) => r.status === 'rejected');
  const priceDisplay = `${Number(activePlan.priceAmount ?? 0).toLocaleString()}${
    activePlan.currency ? ` ${activePlan.currency}` : ''
  }`;
  const durationDisplay = (activePlan.durationLabel || '').trim();
  const subtitleAndDuration = [
    localizedPriceSubtitle ? translateCms(localizedPriceSubtitle) : '',
    durationDisplay && durationDisplay !== activePlan.priceSubtitle ? translateCms(durationDisplay) : '',
  ]
    .filter(Boolean)
    .join(' · ');
  const hasPermanentLifetime = Boolean(
    hasLessonAccess && (userProfile?.lifetimeAccess || !userProfile?.membershipExpiresAt)
  );
  const modulesSummary =
    activePlan.allowedModules && activePlan.allowedModules.length > 0
      ? activePlan.allowedModules.map((m) => m.charAt(0).toUpperCase() + m.slice(1)).join(', ')
      : '';

  const isMy = language === 'my';
  const myTextClass = isMy ? 'myanmar-script' : '';
  const brandDisplayName = siteSettings.brandName || BRAND_NAME;

  const progressStageLabel =
    submitStage === 'uploading'
      ? t('payment.stageUploading')
      : submitStage === 'submitting'
        ? t('payment.stageSubmitting')
        : submitStage === 'confirming'
          ? t('payment.stageConfirming')
          : t('payment.btnSubmitting');

  const handleClose = () => {
    if (submitting || retryingEmail || pendingRetrying) return;
    setSubmittedRecord(null);
    setSubmitError('');
    setUploadError('');
    setSubmitStage('idle');
    setScreenshotFile(null);
    setRetryScreenshotFile(null);
    setPendingRetryFile(null);
    setPendingRetryFeedback(null);
    setLocalPreviewUrl('');
    idempotencyKeyRef.current = '';
    setPaymentModalOpen(false);
  };

  const handleCopyAccount = async () => {
    if (!accountNumber) return;
    try {
      await navigator.clipboard?.writeText(accountNumber);
      setCopiedAccount(true);
      window.setTimeout(() => setCopiedAccount(false), 2000);
    } catch {
      // Clipboard API unavailable in restricted context
    }
  };

  const handleScreenshotFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!firebaseUser) {
      setAuthModalOpen(true);
      return;
    }
    setUploadError('');
    try {
      validatePaymentScreenshotFile(file);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : t('payment.errScreenshot'));
      return;
    }

    const preview = URL.createObjectURL(file);
    setLocalPreviewUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return preview;
    });
    idempotencyKeyRef.current = '';
    setScreenshotFile(file);
  };

  const handleRetrySubmittedEmail = async () => {
    if (!submittedRecord || !retryScreenshotFile) return;
    setRetryingEmail(true);
    try {
      const retryRes = await retryPaymentNotificationEmail(submittedRecord.id, retryScreenshotFile);
      if (retryRes.ok && retryRes.emailNotificationSent) {
        setSubmittedRecord((prev) =>
          prev
            ? {
                ...prev,
                telegramNotificationStatus: 'sent',
                emailNotificationSent: true,
                emailError: undefined,
                missingEnvVars: undefined,
                setupSteps: undefined,
              }
            : prev
        );
        setRetryScreenshotFile(null);
        setLocalPreviewUrl('');
      } else {
        setSubmittedRecord((prev) =>
          prev
            ? {
                ...prev,
                telegramNotificationStatus: 'failed',
                emailNotificationSent: false,
                emailError: retryRes.error || t('payment.retryNeededDesc'),
                missingEnvVars: retryRes.missingEnvVars,
                setupSteps: retryRes.setupSteps,
              }
            : prev
        );
      }
    } catch (err) {
      setSubmittedRecord((prev) =>
        prev
          ? {
              ...prev,
              telegramNotificationStatus: 'failed',
              emailNotificationSent: false,
              emailError: err instanceof Error ? err.message : t('payment.retryNeededDesc'),
            }
          : prev
      );
    } finally {
      setRetryingEmail(false);
    }
  };

  const handlePendingBannerRetry = async () => {
    if (!pendingRequest || !pendingRetryFile) return;
    setPendingRetrying(true);
    setPendingRetryFeedback(null);
    try {
      const res = await retryPaymentNotificationEmail(pendingRequest.id, pendingRetryFile);
      if (res.ok && res.emailNotificationSent) {
        setPendingRetryFile(null);
        setPendingRetryFeedback({
          ok: true,
          message: t('payment.screenshotSentTitle'),
        });
      } else {
        setPendingRetryFeedback({
          ok: false,
          message: res.error || t('payment.retryNeededDesc'),
        });
      }
    } catch (err) {
      setPendingRetryFeedback({
        ok: false,
        message: err instanceof Error ? err.message : t('payment.retryNeededDesc'),
      });
    } finally {
      setPendingRetrying(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submittingRef.current || submitting) return;
    setSubmitError('');

    if (!firebaseUser) {
      setSubmitError(t('payment.errSignInFirst'));
      setAuthModalOpen(true);
      return;
    }

    if (membershipStatus === 'pending' && !isAdmin) {
      setSubmitError(t('payment.errAlreadyPending'));
      return;
    }
    if (hasPermanentLifetime && !isAdmin) {
      setSubmitError(t('payment.errAlreadyLifetime'));
      return;
    }
    if (!hasCompleteAccount) {
      setSubmitError(missingAccountMessage);
      return;
    }
    if (!activeMethod) {
      setSubmitError(
        hasEnabledMethods ? t('payment.errSelectMethod') : t('payment.noMethodsEnabledDesc')
      );
      return;
    }
    if (!screenshotFile) {
      setSubmitError(t('payment.errScreenshot'));
      return;
    }

    const selectedFile = screenshotFile;
    if (!idempotencyKeyRef.current) {
      idempotencyKeyRef.current = createIdempotencyKey();
    }

    submittingRef.current = true;
    setSubmitting(true);
    setSubmitStage('uploading');
    try {
      const result = await submitLifetimePayment({
        plan: activePlan,
        fullName: accountName,
        email: accountEmail,
        screenshotFile: selectedFile,
        paymentMethod: activeMethod.id,
        preferredLanguage: language,
        idempotencyKey: idempotencyKeyRef.current,
        onProgress: (stage) => setSubmitStage(stage),
      });

      const resolvedTgStatus: 'pending' | 'sent' | 'failed' =
        result.telegramNotificationStatus === 'sent'
          ? 'sent'
          : result.telegramNotificationStatus === 'failed'
            ? 'failed'
            : 'pending';

      setSubmittedRecord({
        id: result.subscriptionId,
        email: accountEmail,
        fullName: accountName,
        planName: localizedPlanName,
        paymentMethodLabel: getPaymentMethodLabel(activeMethod.id),
        priceDisplay,
        subtitleDisplay: subtitleAndDuration,
        screenshotFilename: selectedFile.name,
        telegramNotificationStatus: resolvedTgStatus,
        emailNotificationSent: resolvedTgStatus === 'sent',
        emailError: result.emailError,
        missingEnvVars: result.missingEnvVars,
        setupSteps: result.setupSteps,
      });
      idempotencyKeyRef.current = '';
      setScreenshotFile(null);
      if (resolvedTgStatus === 'failed') {
        setRetryScreenshotFile(selectedFile);
      } else {
        setRetryScreenshotFile(null);
        setLocalPreviewUrl('');
      }
      modalScrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err) {
      setSubmitError(
        err instanceof Error
          ? err.message
          : 'Unable to submit payment verification right now. Please try again.'
      );
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
      setSubmitStage('idle');
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/60 dark:bg-slate-950/80 backdrop-blur-xs flex items-center justify-center p-2.5 sm:p-5"
      role="dialog"
      aria-modal="true"
      aria-labelledby="payment-modal-title"
    >
      <div
        ref={modalScrollRef}
        className="bg-[var(--theme-card-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-2xl w-full max-w-xl max-h-[92vh] overflow-y-auto shadow-2xl relative"
      >
        {/* Sticky Modal Header — Official English Paradise Branding (matches Navbar.tsx) */}
        <div
          data-testid="payment-modal-brand-header"
          className="sticky top-0 z-10 bg-[var(--theme-card-bg)]/95 backdrop-blur border-b border-[var(--theme-border)] px-4 sm:px-6 py-3 flex items-center justify-between gap-3"
        >
          <div
            id="payment-modal-title"
            className="flex items-center gap-2 sm:gap-2.5 font-display text-base sm:text-xl font-bold tracking-tight text-[var(--theme-text-primary)] whitespace-nowrap min-w-0 shrink"
          >
            <BrandLogo
              className="w-8 h-8 sm:w-10 sm:h-10 object-contain bg-transparent shrink-0"
              width={40}
              height={40}
            />
            <span className="truncate">{brandDisplayName}</span>
          </div>
          <button
            type="button"
            onClick={handleClose}
            aria-label={t('payment.closeInstructions')}
            className="min-w-[40px] min-h-[40px] -mr-1.5 flex items-center justify-center rounded-lg text-[var(--theme-text-secondary)] hover:text-[var(--theme-text-primary)] hover:bg-[var(--theme-hover-bg)] shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-3.5 sm:p-6 space-y-4 sm:space-y-5">
          {/* Login Required Notice */}
          {!firebaseUser && !submittedRecord && (
            <div className="p-4 rounded-xl bg-[var(--theme-hover-bg)] border border-[var(--theme-border)] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start gap-3">
                <Lock className="w-5 h-5 text-[var(--theme-text-primary)] shrink-0 mt-0.5" />
                <div>
                  <div className={`text-sm font-semibold text-[var(--theme-text-primary)] ${myTextClass}`}>
                    {t('payment.loginRequiredTitle')}
                  </div>
                  <p className={`text-xs text-[var(--theme-text-secondary)] mt-0.5 ${myTextClass}`}>
                    {t('payment.loginRequiredDesc')}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setAuthModalOpen(true)}
                style={{
                  backgroundColor: 'var(--theme-button-bg)',
                  color: 'var(--theme-button-text)',
                }}
                className={`min-h-[40px] px-4 py-2 text-xs font-semibold rounded-lg shrink-0 hover:opacity-90 ${myTextClass}`}
              >
                {t('payment.loginRegisterBtn')}
              </button>
            </div>
          )}

          {/* Permanent Lifetime Notice */}
          {firebaseUser && hasPermanentLifetime && !submittedRecord && (
            <div className="p-4 rounded-xl bg-emerald-50 dark:bg-emerald-950/45 border border-emerald-200 dark:border-emerald-800/70 flex items-start gap-3 text-xs sm:text-sm text-emerald-950 dark:text-emerald-100">
              <ShieldCheck className="w-5 h-5 text-emerald-700 dark:text-emerald-400 shrink-0 mt-0.5" />
              <div className="space-y-1 min-w-0">
                <div className={`font-semibold ${myTextClass}`}>{t('payment.alreadyLifetimeTitle')}</div>
                <p className={`text-xs leading-relaxed ${myTextClass}`}>
                  {t('payment.alreadyLifetimeDesc')}
                </p>
              </div>
            </div>
          )}

          {/* Upgrading Timed Plan Notice */}
          {firebaseUser && hasLessonAccess && !hasPermanentLifetime && !isMembershipExpired && !submittedRecord && (
            <div className="p-4 rounded-xl bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800/70 flex items-start gap-3 text-xs text-blue-950 dark:text-blue-100">
              <ShieldCheck className="w-5 h-5 text-blue-700 dark:text-blue-300 shrink-0 mt-0.5" />
              <div className="space-y-0.5">
                <div className={`font-semibold ${myTextClass}`}>
                  {t('payment.upgradingFrom', {
                    plan: translateCms(userProfile?.activePlanName || 'Current Plan'),
                  })}
                </div>
                <p className={`leading-relaxed ${myTextClass}`}>
                  {t('payment.upgradingDesc')}
                </p>
              </div>
            </div>
          )}

          {/* Rejected Notice */}
          {firebaseUser && membershipStatus === 'rejected' && !submittedRecord && (
            <div className="p-4 rounded-xl bg-rose-50 dark:bg-rose-950/45 border border-rose-200 dark:border-rose-800/70 flex items-start gap-3 text-xs sm:text-sm text-rose-950 dark:text-rose-100">
              <AlertCircle className="w-5 h-5 text-rose-700 dark:text-rose-400 shrink-0 mt-0.5" />
              <div className="space-y-1 min-w-0">
                <div className={`font-semibold ${myTextClass}`}>{t('payment.previousRejectedTitle')}</div>
                <p className={`text-xs leading-relaxed ${myTextClass}`}>
                  {t('payment.previousRejectedDesc', {
                    reason: latestRejected?.rejectionReason
                      ? t('payment.reasonPrefix', { reason: latestRejected.rejectionReason })
                      : '',
                  })}
                </p>
              </div>
            </div>
          )}

          {/* Already Pending Request Info (with preserved Telegram retry-screenshot flow strictly when failed) */}
          {(pendingRequest || membershipStatus === 'pending') && !submittedRecord && (
            <div className="p-4 rounded-xl bg-amber-50 dark:bg-amber-950/45 border border-amber-200 dark:border-amber-800/70 space-y-3 text-xs sm:text-sm text-amber-950 dark:text-amber-100">
              <div className="flex items-start gap-3">
                <Clock className="w-5 h-5 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
                <div className="space-y-1 min-w-0 flex-1">
                  <div className={`font-semibold ${myTextClass}`}>{t('payment.waitingApprovalTitle')}</div>
                  <p className={`text-xs leading-relaxed ${myTextClass}`}>
                    {pendingRequest ? (
                      <>
                        {translateCms(pendingRequest.planName || 'Membership')}
                        {(pendingRequest.transactionId || pendingRequest.paymentReference) && (
                          <>
                            {' · '}
                            <span className="font-mono-tabular font-semibold break-all">
                              {pendingRequest.transactionId || pendingRequest.paymentReference}
                            </span>
                          </>
                        )}{' '}
                        ({pendingRequest.amount.toLocaleString()} {pendingRequest.currency}) —{' '}
                        {t('payment.statusPendingVerification')}
                      </>
                    ) : (
                      t('payment.waitingApprovalFallback')
                    )}
                  </p>
                </div>
              </div>

              {(pendingRequest?.telegramNotificationStatus === 'failed' ||
                (!pendingRequest?.telegramNotificationStatus &&
                  pendingRequest?.emailNotificationStatus === 'failed')) && (
                <div className="p-3 rounded-lg bg-white/80 dark:bg-slate-900/60 border border-amber-300 dark:border-amber-700/70 space-y-2 text-xs">
                  <div className={`font-semibold text-amber-900 dark:text-amber-200 ${myTextClass}`}>
                    {t('payment.retryNeededTitle')}
                  </div>
                  <p className={`text-[var(--theme-text-secondary)] leading-relaxed ${myTextClass}`}>
                    {t('payment.retryNeededDesc')}
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="min-h-[36px] px-3 py-1.5 rounded-lg border border-[var(--theme-border)] bg-[var(--theme-card-bg)] text-[var(--theme-text-primary)] font-semibold cursor-pointer inline-flex items-center gap-1.5">
                      <Upload className="w-3.5 h-3.5" />
                      <span className={myTextClass}>
                        {pendingRetryFile
                          ? `${pendingRetryFile.name} (${formatFileSize(pendingRetryFile.size)})`
                          : t('payment.selectRetryScreenshot')}
                      </span>
                      <input
                        type="file"
                        accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          e.target.value = '';
                          if (!file) return;
                          try {
                            validatePaymentScreenshotFile(file);
                            setPendingRetryFile(file);
                            setPendingRetryFeedback(null);
                          } catch (err) {
                            setPendingRetryFeedback({
                              ok: false,
                              message:
                                err instanceof Error ? err.message : t('payment.errScreenshot'),
                            });
                          }
                        }}
                        className="hidden"
                      />
                    </label>
                    <button
                      type="button"
                      disabled={!pendingRetryFile || pendingRetrying}
                      onClick={handlePendingBannerRetry}
                      className={`min-h-[36px] px-3.5 py-1.5 rounded-lg bg-amber-700 hover:bg-amber-600 text-white font-semibold inline-flex items-center gap-1.5 disabled:opacity-50 ${myTextClass}`}
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${pendingRetrying ? 'animate-spin' : ''}`} />
                      <span>
                        {pendingRetrying ? t('payment.retryingDeliveryBtn') : t('payment.retryDeliveryBtn')}
                      </span>
                    </button>
                  </div>
                  {pendingRetryFeedback && (
                    <div
                      className={`p-2 rounded text-[11px] ${myTextClass} ${
                        pendingRetryFeedback.ok
                          ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-200'
                          : 'bg-rose-50 dark:bg-rose-950/50 text-rose-800 dark:text-rose-200'
                      }`}
                    >
                      {pendingRetryFeedback.message}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Post-Submission Thank You Confirmation (active UI language ONLY) */}
          {submittedRecord ? (
            <div className="py-2 sm:py-4 space-y-5" data-testid="payment-thank-you-view">
              <div className="p-6 rounded-2xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/70 text-center space-y-3">
                <CheckCircle2 className="w-12 h-12 text-emerald-700 dark:text-emerald-400 mx-auto" />
                <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-md bg-amber-500/15 border border-amber-400/40 text-amber-800 dark:text-amber-200 text-xs font-semibold">
                  <Clock className="w-3.5 h-3.5 shrink-0" />
                  <span className={myTextClass}>{t('payment.statusPendingVerification')}</span>
                </div>
                <p
                  data-testid="payment-thank-you-message"
                  className={`text-sm sm:text-base font-medium text-[var(--theme-text-primary)] max-w-md mx-auto leading-relaxed ${myTextClass}`}
                >
                  {t('payment.thankYouMessage')}
                </p>
              </div>

              {submittedRecord.telegramNotificationStatus === 'sent' ? (
                <div className="p-4 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/35 border border-emerald-200 dark:border-emerald-800/70 flex items-start gap-3 text-xs text-emerald-950 dark:text-emerald-100">
                  <Mail className="w-4 h-4 text-emerald-700 dark:text-emerald-400 shrink-0 mt-0.5" />
                  <div className="space-y-0.5">
                    <div className={`font-semibold ${myTextClass}`}>{t('payment.screenshotSentTitle')}</div>
                    <p className={`leading-relaxed ${myTextClass}`}>
                      {t('payment.screenshotSentDesc', {
                        filename: submittedRecord.screenshotFilename,
                      })}
                    </p>
                  </div>
                </div>
              ) : submittedRecord.telegramNotificationStatus === 'pending' ? (
                <div
                  data-testid="payment-delivery-processing"
                  className="p-4 rounded-xl bg-[var(--theme-page-bg)] border border-[var(--theme-border)] flex items-start gap-3 text-xs text-[var(--theme-text-secondary)]"
                >
                  <Clock className="w-4 h-4 text-[var(--theme-text-secondary)] shrink-0 mt-0.5" />
                  <div className="space-y-0.5">
                    <div className={`font-semibold text-[var(--theme-text-primary)] ${myTextClass}`}>
                      {t('payment.screenshotProcessingTitle')}
                    </div>
                    <p className={`leading-relaxed ${myTextClass}`}>
                      {t('payment.screenshotProcessingDesc', {
                        filename: submittedRecord.screenshotFilename,
                      })}
                    </p>
                  </div>
                </div>
              ) : (
                <div className="p-4 rounded-xl bg-amber-50 dark:bg-amber-950/45 border border-amber-200 dark:border-amber-800/70 space-y-3 text-xs text-amber-950 dark:text-amber-100">
                  <div className="flex items-start gap-2.5">
                    <AlertCircle className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
                    <div className="space-y-1">
                      <div className={`font-semibold ${myTextClass}`}>
                        {t('payment.retryNeededTitle')}
                      </div>
                      <p className={`leading-relaxed ${myTextClass}`}>
                        {submittedRecord.emailError || t('payment.retryNeededDesc')}
                      </p>
                      {isAdmin &&
                        submittedRecord.missingEnvVars &&
                        submittedRecord.missingEnvVars.length > 0 && (
                          <div className="p-2.5 rounded-lg bg-white/80 dark:bg-slate-900/70 border border-amber-300 dark:border-amber-700 space-y-1 mt-1.5">
                            <div className="font-semibold">
                              Missing Server Configuration: {submittedRecord.missingEnvVars.join(', ')}
                            </div>
                            {submittedRecord.setupSteps && submittedRecord.setupSteps.length > 0 && (
                              <ul className="list-disc pl-4 space-y-0.5">
                                {submittedRecord.setupSteps.map((step, i) => (
                                  <li key={i}>{step}</li>
                                ))}
                              </ul>
                            )}
                          </div>
                        )}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2.5">
                    {!retryScreenshotFile && (
                      <label className="min-h-[38px] px-3.5 py-2 rounded-lg border border-amber-300 dark:border-amber-700 bg-white dark:bg-slate-900 text-[var(--theme-text-primary)] font-semibold cursor-pointer inline-flex items-center gap-1.5">
                        <Upload className="w-3.5 h-3.5" />
                        <span className={myTextClass}>{t('payment.selectRetryScreenshot')}</span>
                        <input
                          type="file"
                          accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp"
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            e.target.value = '';
                            if (!f) return;
                            try {
                              validatePaymentScreenshotFile(f);
                              setRetryScreenshotFile(f);
                            } catch (err) {
                              setSubmittedRecord((prev) =>
                                prev
                                  ? {
                                      ...prev,
                                      emailError:
                                        err instanceof Error ? err.message : t('payment.errScreenshot'),
                                    }
                                  : prev
                              );
                            }
                          }}
                          className="hidden"
                        />
                      </label>
                    )}
                    <button
                      type="button"
                      disabled={retryingEmail || !retryScreenshotFile}
                      onClick={handleRetrySubmittedEmail}
                      className={`min-h-[38px] px-4 py-2 rounded-lg bg-amber-700 hover:bg-amber-600 text-white font-semibold inline-flex items-center gap-2 disabled:opacity-50 ${myTextClass}`}
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${retryingEmail ? 'animate-spin' : ''}`} />
                      <span>
                        {retryingEmail ? t('payment.retryingDeliveryBtn') : t('payment.retryDeliveryBtn')}
                      </span>
                    </button>
                  </div>
                </div>
              )}

              <div className="bg-[var(--theme-page-bg)] border border-[var(--theme-border)] rounded-xl p-4 space-y-2.5 text-xs sm:text-sm">
                <div className="flex flex-wrap justify-between gap-2">
                  <span className={`text-[var(--theme-text-secondary)] ${myTextClass}`}>
                    {t('payment.planAndBilling')}
                  </span>
                  <span className={`font-semibold text-[var(--theme-text-primary)] ${containsMyanmarScript(submittedRecord.planName) ? 'myanmar-script' : ''}`}>
                    {submittedRecord.planName} ({submittedRecord.priceDisplay}
                    {submittedRecord.subtitleDisplay ? ` · ${submittedRecord.subtitleDisplay}` : ''})
                  </span>
                </div>
                {submittedRecord.paymentMethodLabel && (
                  <div className="flex flex-wrap justify-between gap-2">
                    <span className={`text-[var(--theme-text-secondary)] ${myTextClass}`}>
                      {t('payment.paymentMethod')}
                    </span>
                    <span className="font-semibold text-[var(--theme-text-primary)]">
                      {submittedRecord.paymentMethodLabel}
                    </span>
                  </div>
                )}
                <div className="flex flex-wrap justify-between gap-2">
                  <span className={`text-[var(--theme-text-secondary)] ${myTextClass}`}>
                    {t('payment.receiptEmail')}
                  </span>
                  <span className="text-[var(--theme-text-primary)] break-all">{submittedRecord.email}</span>
                </div>
                <div className="flex flex-wrap justify-between gap-2">
                  <span className={`text-[var(--theme-text-secondary)] ${myTextClass}`}>
                    {t('payment.attachedScreenshot')}
                  </span>
                  <span className="text-[var(--theme-text-primary)] break-all">
                    {submittedRecord.screenshotFilename}
                  </span>
                </div>
                <div className="flex flex-wrap justify-between gap-2">
                  <span className={`text-[var(--theme-text-secondary)] ${myTextClass}`}>
                    {t('payment.submissionId')}
                  </span>
                  <span className="font-mono-tabular text-[var(--theme-text-secondary)] break-all">
                    {submittedRecord.id}
                  </span>
                </div>
              </div>

              <div className="p-3.5 rounded-xl bg-[var(--theme-hover-bg)] border border-[var(--theme-border)] flex items-start gap-2.5 text-xs text-[var(--theme-text-secondary)] leading-relaxed">
                <ShieldCheck className="w-4 h-4 text-[var(--theme-text-primary)] shrink-0 mt-0.5" />
                <span className={myTextClass}>{t('payment.pendingStatusNote')}</span>
              </div>

              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={handleClose}
                  style={{
                    backgroundColor: 'var(--theme-button-bg)',
                    color: 'var(--theme-button-text)',
                  }}
                  className={`min-h-[44px] px-7 py-2.5 rounded-xl text-sm font-semibold hover:opacity-90 ${myTextClass}`}
                >
                  {t('payment.doneBtn')}
                </button>
              </div>
            </div>
          ) : (
            /* Clean Vertical Purchase Flow: Brand Header → Selected Plan → Large QR → Read-Only Account → Screenshot → Plain Note → Submit */
            <form onSubmit={handleSubmit} noValidate className="space-y-4 sm:space-y-5" data-testid="payment-purchase-form">
              {/* 1. Compact Selected Membership Plan Summary */}
              <div
                data-testid="selected-plan-summary"
                className="bg-[#0F2342] dark:bg-[#0B152A] border border-transparent dark:border-[var(--theme-border)] text-white rounded-xl p-3.5 sm:p-4 space-y-1.5"
              >
                <div className="flex flex-wrap items-start justify-between gap-2.5">
                  <div className="min-w-0 space-y-0.5">
                    {localizedBillingLabel && (
                      <div className={`text-[11px] font-semibold text-amber-400 uppercase tracking-wider ${containsMyanmarScript(localizedBillingLabel) ? 'myanmar-script' : ''}`}>
                        {localizedBillingLabel}
                      </div>
                    )}
                    <div className={`text-base sm:text-lg font-display font-semibold leading-tight ${containsMyanmarScript(localizedPlanName) ? 'myanmar-script' : ''}`}>
                      {localizedPlanName}
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <div className="text-lg sm:text-xl font-bold font-mono-tabular leading-tight">
                      {priceDisplay}
                    </div>
                    {subtitleAndDuration && (
                      <div className={`text-[11px] text-slate-300 mt-0.5 ${containsMyanmarScript(subtitleAndDuration) ? 'myanmar-script' : ''}`}>
                        {subtitleAndDuration}
                      </div>
                    )}
                  </div>
                </div>
                {modulesSummary && (
                  <div className={`text-[11px] sm:text-xs text-slate-300 pt-1.5 border-t border-white/10 ${myTextClass}`}>
                    <span>{t('payment.modulesLabel')} </span>
                    <span className="text-white font-medium">{modulesSummary}</span>
                  </div>
                )}
              </div>

              {/* 2. Prominent Admin-Configured Payment QR Code & Essential Account Details */}
              <div className="bg-[var(--theme-page-bg)] border border-[var(--theme-border)] rounded-xl p-3 sm:p-4 space-y-3.5">
                <h3 className={`text-sm font-semibold text-[var(--theme-text-primary)] ${myTextClass}`}>
                  {t('payment.officialInstructions')}
                </h3>

                {!hasEnabledMethods ? (
                  <div
                    data-testid="payment-no-methods-notice"
                    className="p-3.5 rounded-lg bg-amber-50 dark:bg-amber-950/45 border border-amber-200 dark:border-amber-800/70 text-xs text-amber-950 dark:text-amber-100 leading-relaxed space-y-1.5"
                  >
                    <div className={`font-semibold flex items-center gap-1.5 ${myTextClass}`}>
                      <AlertCircle className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0" />
                      <span>{t('payment.noMethodsEnabledTitle')}</span>
                    </div>
                    <p className={myTextClass}>{t('payment.noMethodsEnabledDesc')}</p>
                  </div>
                ) : (
                  <div className="space-y-4">
                    {/* Enabled-Only Payment Method Selector */}
                    <div className="space-y-2">
                      <div className="space-y-0.5">
                        <div className={`text-[11px] font-semibold text-[var(--theme-text-secondary)] uppercase tracking-wider ${myTextClass}`}>
                          {t('payment.selectMethodLabel')}
                        </div>
                        <p className={`text-[11px] text-[var(--theme-text-secondary)] ${myTextClass}`}>
                          {t('payment.selectMethodHint')}
                        </p>
                      </div>
                      <div
                        data-testid="payment-method-selector"
                        role="group"
                        aria-label={t('payment.selectMethodLabel')}
                        className={`grid gap-2 ${
                          enabledMethodsList.length === 1
                            ? 'grid-cols-1'
                            : enabledMethodsList.length === 2
                              ? 'grid-cols-2'
                              : 'grid-cols-1 sm:grid-cols-3'
                        }`}
                      >
                        {enabledMethodsList.map((method) => {
                          const meta = PAYMENT_METHOD_META[method.id];
                          const isSelected = activeMethod?.id === method.id;
                          return (
                            <button
                              key={method.id}
                              type="button"
                              data-testid={`payment-method-option-${method.id}`}
                              aria-pressed={isSelected}
                              onClick={() => {
                                if (selectedMethodId !== method.id) {
                                  setSelectedMethodId(method.id);
                                  setQrImgBroken(false);
                                  setCopiedAccount(false);
                                  setSubmitError('');
                                }
                              }}
                              className={`min-h-[48px] px-3 py-2.5 rounded-xl border text-left transition-all flex items-center justify-between gap-2 ${
                                isSelected
                                  ? `${meta.selectedBorderClass} ${meta.selectedBgClass} text-[var(--theme-text-primary)]`
                                  : 'border-[var(--theme-border)] bg-[var(--theme-card-bg)] text-[var(--theme-text-primary)] hover:bg-[var(--theme-hover-bg)]'
                              }`}
                            >
                              <span className="flex items-center gap-2 min-w-0">
                                <span
                                  className={`px-2 py-0.5 rounded-md text-[10px] font-bold uppercase tracking-wide shrink-0 ${meta.badgeBgClass} ${meta.badgeTextClass}`}
                                >
                                  {meta.shortLabel}
                                </span>
                                <span className="text-xs sm:text-sm font-semibold truncate">
                                  {method.label}
                                </span>
                              </span>
                              {isSelected && (
                                <Check className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                              )}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* Selected Provider Details Only */}
                    {activeMethod && (
                      <div
                        key={activeMethod.id}
                        data-testid={`payment-method-details-${activeMethod.id}`}
                        className="space-y-3.5 pt-2 border-t border-[var(--theme-border)]"
                      >
                        {qrUrl && !qrImgBroken ? (
                          <div className="space-y-2 text-center" data-testid="payment-qr-section">
                            <div className={`text-[11px] font-semibold text-[var(--theme-text-secondary)] uppercase tracking-wider ${myTextClass}`}>
                              {activeMethod.label} · {t('payment.qrCodeLabel')}
                            </div>
                            <div className="w-full max-w-[360px] sm:max-w-[420px] mx-auto bg-white border border-[var(--theme-border)] rounded-xl p-2 shadow-xs flex justify-center overflow-hidden">
                              <img
                                key={qrUrl}
                                src={qrUrl}
                                alt={`${activeMethod.label} QR code`}
                                referrerPolicy="no-referrer"
                                onError={() => setQrImgBroken(true)}
                                className="w-full h-auto max-h-[420px] sm:max-h-[460px] object-contain rounded-lg"
                              />
                            </div>
                          </div>
                        ) : (
                          <div className={`p-3 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/70 text-xs text-amber-900 dark:text-amber-100 ${myTextClass}`}>
                            {t('payment.qrMissingNotice')}
                          </div>
                        )}

                        <div className="space-y-2.5 pt-2 border-t border-[var(--theme-border)] text-xs sm:text-sm">
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                            <div>
                              <div className={`text-[11px] font-semibold text-[var(--theme-text-secondary)] uppercase tracking-wider ${myTextClass}`}>
                                {t('payment.paymentMethod')}
                              </div>
                              <div className="font-semibold text-[var(--theme-text-primary)] mt-0.5 break-words">
                                {methodName}
                              </div>
                            </div>
                            {accountHolderName && (
                              <div>
                                <div className={`text-[11px] font-semibold text-[var(--theme-text-secondary)] uppercase tracking-wider ${myTextClass}`}>
                                  {t('payment.accountHolder')}
                                </div>
                                <div className="font-semibold text-[var(--theme-text-primary)] mt-0.5 break-words">
                                  {accountHolderName}
                                </div>
                              </div>
                            )}
                          </div>

                          {accountNumber && (
                            <div>
                              <div className={`text-[11px] font-semibold text-[var(--theme-text-secondary)] uppercase tracking-wider ${myTextClass}`}>
                                {t('payment.accountNumber')}
                              </div>
                              <div className="mt-1 flex items-center justify-between gap-2 p-2.5 rounded-lg bg-[var(--theme-card-bg)] border border-[var(--theme-border)]">
                                <span className="font-mono-tabular font-semibold text-[var(--theme-text-primary)] break-all">
                                  {accountNumber}
                                </span>
                                <button
                                  type="button"
                                  onClick={handleCopyAccount}
                                  className="min-h-[36px] px-2.5 py-1 rounded-md bg-[var(--theme-hover-bg)] text-xs font-semibold text-[var(--theme-text-primary)] inline-flex items-center gap-1 shrink-0"
                                >
                                  {copiedAccount ? (
                                    <>
                                      <Check className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400" />
                                      <span className={myTextClass}>{t('payment.copied')}</span>
                                    </>
                                  ) : (
                                    <>
                                      <Copy className="w-3.5 h-3.5" />
                                      <span className={myTextClass}>{t('payment.copyAccount')}</span>
                                    </>
                                  )}
                                </button>
                              </div>
                            </div>
                          )}
                        </div>

                        {instructions && (
                          <div className="pt-2 border-t border-[var(--theme-border)]">
                            <div className={`text-[11px] font-semibold text-[var(--theme-text-secondary)] uppercase tracking-wider mb-1 ${myTextClass}`}>
                              {t('payment.transferSteps')}
                            </div>
                            <p className="text-xs text-[var(--theme-text-secondary)] leading-relaxed whitespace-pre-line break-words myanmar-input">
                              {instructions}
                            </p>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* 3. Read-Only Customer Account Information (auto-loaded from Firebase Auth / Firestore) */}
              {firebaseUser && (
                <div
                  data-testid="payment-account-info"
                  className="bg-[var(--theme-page-bg)] border border-[var(--theme-border)] rounded-xl p-3.5 sm:p-4 space-y-2.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className={`text-xs font-semibold uppercase tracking-wider text-[var(--theme-text-secondary)] ${myTextClass}`}>
                      {t('payment.accountInfoLabel')}
                    </h3>
                    <span className={`text-[11px] text-[var(--theme-text-secondary)] ${myTextClass}`}>
                      {t('payment.accountReadOnlyHint')}
                    </span>
                  </div>
                  <div className="space-y-2 text-xs sm:text-sm">
                    <div className="flex flex-wrap items-baseline justify-between gap-2 py-1 border-b border-[var(--theme-border)]/70">
                      <span className={`text-[var(--theme-text-secondary)] ${myTextClass}`}>
                        {t('payment.accountNameLabel')}
                      </span>
                      <span
                        data-testid="payment-account-name"
                        className={`font-medium break-words text-right ${
                          hasAccountName
                            ? 'text-[var(--theme-text-primary)]'
                            : 'text-rose-600 dark:text-rose-400'
                        } ${containsMyanmarScript(accountName) ? 'myanmar-script' : ''}`}
                      >
                        {hasAccountName ? accountName : t('payment.accountNotSet')}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-baseline justify-between gap-2 py-1">
                      <span className={`text-[var(--theme-text-secondary)] ${myTextClass}`}>
                        {t('payment.accountEmailLabel')}
                      </span>
                      <span
                        data-testid="payment-account-email"
                        className={`font-medium break-all text-right ${
                          hasAccountEmail
                            ? 'text-[var(--theme-text-primary)]'
                            : 'text-rose-600 dark:text-rose-400'
                        }`}
                      >
                        {accountEmail || t('payment.accountNotSet')}
                      </span>
                    </div>
                  </div>
                  {!hasCompleteAccount && (
                    <div className="pt-2 border-t border-[var(--theme-border)] space-y-2 text-xs text-rose-700 dark:text-rose-300">
                      <div className={`font-semibold ${myTextClass}`}>
                        {t('payment.missingAccountTitle')}
                      </div>
                      <p className={`leading-relaxed ${myTextClass}`}>{missingAccountMessage}</p>
                      <button
                        type="button"
                        onClick={() => {
                          handleClose();
                          navigate({ name: 'portal', tab: 'profile' });
                        }}
                        className={`inline-flex items-center font-semibold underline hover:opacity-80 ${myTextClass}`}
                      >
                        {t('payment.openProfileLink')}
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* 4. Upload Payment Screenshot */}
              <div className="space-y-2">
                <label className={`block text-xs sm:text-sm font-semibold text-[var(--theme-text-primary)] ${myTextClass}`}>
                  {t('payment.uploadReceipt')} <span className="text-rose-600 dark:text-rose-400">*</span>
                </label>

                {screenshotFile ? (
                  <div className="border border-[var(--theme-border)] rounded-xl p-3.5 bg-[var(--theme-page-bg)] space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="font-semibold text-emerald-700 dark:text-emerald-400 inline-flex items-center gap-1.5 min-w-0">
                        <ImageIcon className="w-4 h-4 shrink-0" />
                        <span className="truncate">
                          {screenshotFile.name} ({formatFileSize(screenshotFile.size)})
                        </span>
                      </span>
                      <div className="flex items-center gap-2 shrink-0">
                        <label className={`px-2.5 py-1.5 rounded-lg border border-[var(--theme-border)] bg-[var(--theme-card-bg)] font-semibold text-[var(--theme-text-primary)] cursor-pointer hover:bg-[var(--theme-hover-bg)] ${myTextClass}`}>
                          {t('payment.replaceFile')}
                          <input
                            type="file"
                            accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp"
                            onChange={handleScreenshotFile}
                            className="hidden"
                          />
                        </label>
                        <button
                          type="button"
                          onClick={() => {
                            idempotencyKeyRef.current = '';
                            setScreenshotFile(null);
                            setLocalPreviewUrl('');
                            setUploadError('');
                          }}
                          className={`px-2.5 py-1.5 rounded-lg border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-400 font-semibold inline-flex items-center gap-1 hover:bg-rose-50 dark:hover:bg-rose-950/40 ${myTextClass}`}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>{t('common.remove')}</span>
                        </button>
                      </div>
                    </div>
                    {localPreviewUrl && (
                      <img
                        src={localPreviewUrl}
                        alt="Payment screenshot preview"
                        className="max-h-48 w-auto mx-auto rounded-lg border border-[var(--theme-border)] object-contain"
                      />
                    )}
                  </div>
                ) : (
                  <label className="min-h-[60px] px-4 py-3.5 border border-dashed border-[var(--theme-border)] rounded-xl bg-[var(--theme-page-bg)] hover:border-blue-500 flex items-center justify-center gap-2.5 text-xs sm:text-sm font-semibold text-[var(--theme-text-primary)] cursor-pointer transition-colors">
                    <Upload className="w-4 h-4 shrink-0" />
                    <span className={`text-center ${myTextClass}`}>{t('payment.uploadHint')}</span>
                    <input
                      type="file"
                      accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp"
                      onChange={handleScreenshotFile}
                      className="hidden"
                    />
                  </label>
                )}

                {uploadError && (
                  <div className={`p-2.5 rounded-lg bg-rose-50 dark:bg-rose-950/45 border border-rose-200 dark:border-rose-800/70 text-xs text-rose-700 dark:text-rose-200 ${myTextClass}`}>
                    {uploadError}
                  </div>
                )}
              </div>

              {/* 5. Plain Neutral Note (no warning box, no border, no exclamation icon) */}
              <p
                data-testid="payment-email-note"
                className={`text-xs text-[var(--theme-text-secondary)] leading-relaxed pt-1 ${myTextClass}`}
              >
                <span className="font-medium text-[var(--theme-text-primary)]">
                  {t('payment.noteLabel')}
                </span>{' '}
                {t('payment.emailNote')}
              </p>

              {submitError && (
                <div
                  ref={actionErrorRef}
                  role="alert"
                  aria-live="assertive"
                  className="p-3.5 rounded-xl bg-rose-50 dark:bg-rose-950/55 border border-rose-300 dark:border-rose-700 text-xs text-rose-900 dark:text-rose-100 leading-relaxed flex items-start gap-2.5"
                >
                  <AlertCircle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                  <div className="space-y-0.5 min-w-0">
                    <div className={`font-semibold ${myTextClass}`}>{t('payment.unableToSubmit')}</div>
                    <p className={`break-words ${myTextClass}`}>{submitError}</p>
                  </div>
                </div>
              )}

              {/* 6. Submit Button with Real Progress Stage */}
              <div className="space-y-2.5 pt-1">
                <button
                  type="submit"
                  disabled={
                    submitting ||
                    !firebaseUser ||
                    !hasCompleteAccount ||
                    !activeMethod ||
                    membershipStatus === 'pending' ||
                    hasPermanentLifetime
                  }
                  style={{
                    backgroundColor: 'var(--theme-button-bg)',
                    color: 'var(--theme-button-text)',
                  }}
                  className={`w-full min-h-[48px] px-6 py-3 rounded-xl text-sm sm:text-base font-semibold disabled:opacity-60 hover:opacity-90 transition-opacity inline-flex items-center justify-center gap-2 ${myTextClass}`}
                >
                  {submitting && <Loader2 className="w-4 h-4 animate-spin shrink-0" />}
                  <span>
                    {!firebaseUser
                      ? t('payment.btnLoginRequired')
                      : hasPermanentLifetime
                        ? t('payment.btnLifetimeActive')
                        : membershipStatus === 'pending'
                          ? t('payment.btnWaitingApproval')
                          : submitting
                            ? progressStageLabel
                            : t('payment.submitFormBtn')}
                  </span>
                </button>
                <p className={`text-[11px] text-center text-[var(--theme-text-secondary)] ${myTextClass}`}>
                  {t('payment.pendingStatusNote')}
                </p>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
