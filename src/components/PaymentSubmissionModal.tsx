import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Image as ImageIcon,
  Lock,
  Mail,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import { sanitizeDisplayUrl, validatePaymentScreenshotFile } from '../utils/mediaUpload';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function formatFileSize(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function PaymentSubmissionModal() {
  const {
    paymentModalOpen,
    setPaymentModalOpen,
    setAuthModalOpen,
    membershipPlans,
    selectedPaymentPlanId,
    lifetimePlan,
    siteSettings,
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

  const enabledPlans = membershipPlans.filter((p) => p.isPublished !== false);
  const [chosenPlanId, setChosenPlanId] = useState<string>(selectedPaymentPlanId || '');

  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [paymentDate, setPaymentDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [screenshotFile, setScreenshotFile] = useState<File | null>(null);
  const [localPreviewUrl, setLocalPreviewUrl] = useState('');
  const [uploadError, setUploadError] = useState('');

  const [submitting, setSubmitting] = useState(false);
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
    priceDisplay: string;
    subtitleDisplay: string;
    screenshotFilename: string;
    emailNotificationStatus: 'sent' | 'failed';
    emailNotificationSent: boolean;
    emailError?: string;
    missingEnvVars?: string[];
    setupSteps?: string[];
  } | null>(null);
  const [copiedAccount, setCopiedAccount] = useState(false);
  const [qrImgBroken, setQrImgBroken] = useState(false);

  const modalScrollRef = useRef<HTMLDivElement | null>(null);
  const actionErrorRef = useRef<HTMLDivElement | null>(null);
  const submittingRef = useRef(false);
  const prevUidRef = useRef<string | null>(null);
  const wasModalOpenRef = useRef(false);

  useEffect(() => {
    const currentUid = firebaseUser?.uid || null;
    const uidChanged = prevUidRef.current !== currentUid;
    if (uidChanged) {
      prevUidRef.current = currentUid;
      setSubmittedRecord(null);
      setSubmitError('');
      setUploadError('');
      setScreenshotFile(null);
      setRetryScreenshotFile(null);
      setPendingRetryFile(null);
      setPendingRetryFeedback(null);
      setLocalPreviewUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return '';
      });
      setFullName(userProfile?.displayName || firebaseUser?.displayName || '');
      setEmail(userProfile?.email || firebaseUser?.email || '');
    }

    if (!paymentModalOpen) {
      wasModalOpenRef.current = false;
      return;
    }

    const justOpened = !wasModalOpenRef.current;
    wasModalOpenRef.current = true;
    if (justOpened) {
      setChosenPlanId(selectedPaymentPlanId || enabledPlans[0]?.id || lifetimePlan.id);
      setSubmitError('');
      setUploadError('');
      setQrImgBroken(false);
    }

    setFullName((prev) => prev || userProfile?.displayName || firebaseUser?.displayName || '');
    setEmail((prev) => prev || userProfile?.email || firebaseUser?.email || '');
    setPaymentDate((prev) => prev || new Date().toISOString().slice(0, 10));
  }, [
    paymentModalOpen,
    selectedPaymentPlanId,
    userProfile?.displayName,
    userProfile?.email,
    firebaseUser?.uid,
    firebaseUser?.displayName,
    firebaseUser?.email,
    lifetimePlan.id,
  ]);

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

  const activePlan =
    enabledPlans.find((p) => p.id === chosenPlanId) ||
    enabledPlans.find((p) => p.id === selectedPaymentPlanId) ||
    enabledPlans.find((p) => p.highlighted) ||
    enabledPlans[0] ||
    lifetimePlan;

  const paymentCfg = siteSettings.paymentConfig;
  const methodName = (paymentCfg?.methodName || '').trim();
  const accountNumber = (paymentCfg?.accountNumber || '').trim();
  const accountHolderName = (paymentCfg?.accountHolderName || '').trim();
  const qrUrl = sanitizeDisplayUrl(paymentCfg?.qrImageUrl);
  const instructions = (paymentCfg?.instructions || '').trim();
  const hasConfiguredPayment = Boolean(
    methodName || accountNumber || accountHolderName || qrUrl || instructions
  );

  const pendingRequest = myPurchaseRequests.find((r) => r.status === 'pending_verification');
  const latestRejected = myPurchaseRequests.find((r) => r.status === 'rejected');
  const priceDisplay = `${Number(activePlan.priceAmount ?? 0).toLocaleString()}${
    activePlan.currency ? ` ${activePlan.currency}` : ''
  }`;
  const priceSubtitleText = (activePlan.priceSubtitle || '').trim();
  const durationDisplay = (activePlan.durationLabel || '').trim();
  const subtitleAndDuration = [
    priceSubtitleText,
    durationDisplay && durationDisplay !== priceSubtitleText ? durationDisplay : '',
  ]
    .filter(Boolean)
    .join(' · ');
  const summaryHeaderText = (activePlan.summaryHeader || '').trim();
  const headerEyebrow = (activePlan.billingLabel || activePlan.tagline || '').trim();
  const hasPermanentLifetime = Boolean(
    hasLessonAccess && (userProfile?.lifetimeAccess || !userProfile?.membershipExpiresAt)
  );
  const modulesSummary =
    activePlan.allowedModules && activePlan.allowedModules.length > 0
      ? activePlan.allowedModules.map((m) => m.charAt(0).toUpperCase() + m.slice(1)).join(', ')
      : '';
  const headerSublineParts = [
    subtitleAndDuration,
    modulesSummary ? `Included: ${modulesSummary}` : '',
  ].filter(Boolean);

  const handleClose = () => {
    if (submitting || retryingEmail || pendingRetrying) return;
    setSubmittedRecord(null);
    setSubmitError('');
    setUploadError('');
    setScreenshotFile(null);
    setRetryScreenshotFile(null);
    setPendingRetryFile(null);
    setPendingRetryFeedback(null);
    setLocalPreviewUrl('');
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
      setUploadError(err instanceof Error ? err.message : 'Invalid payment screenshot.');
      return;
    }

    const preview = URL.createObjectURL(file);
    setLocalPreviewUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return preview;
    });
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
                emailNotificationStatus: 'sent',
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
                emailNotificationStatus: 'failed',
                emailNotificationSent: false,
                emailError:
                  retryRes.error ||
                  'Unable to deliver email notification right now. Your payment request remains saved.',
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
              emailNotificationStatus: 'failed',
              emailNotificationSent: false,
              emailError:
                err instanceof Error ? err.message : 'Unable to retry email notification.',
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
          message: 'Payment screenshot was delivered to the verification team on Telegram.',
        });
      } else {
        setPendingRetryFeedback({
          ok: false,
          message:
            res.error ||
            'Screenshot delivery could not be completed yet. Your pending request is still saved.',
        });
      }
    } catch (err) {
      setPendingRetryFeedback({
        ok: false,
        message: err instanceof Error ? err.message : 'Unable to retry email notification.',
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
      setSubmitError('Please sign in or create a student account before submitting your payment.');
      setAuthModalOpen(true);
      return;
    }

    if (membershipStatus === 'pending' && !isAdmin) {
      setSubmitError('Your payment request is already waiting for admin verification.');
      return;
    }
    if (hasPermanentLifetime && !isAdmin) {
      setSubmitError('Your account already has active Lifetime Membership access.');
      return;
    }

    const cleanName = fullName.trim();
    const cleanEmail = email.trim();
    const cleanDate = paymentDate.trim();

    if (cleanName.length < 2) {
      setSubmitError('Please enter your full name.');
      return;
    }
    if (!EMAIL_RE.test(cleanEmail)) {
      setSubmitError('Please enter a valid email address.');
      return;
    }
    if (!cleanDate) {
      setSubmitError('Please select the payment date.');
      return;
    }
    if (!screenshotFile) {
      setSubmitError('Please upload your payment screenshot (JPG, JPEG, PNG, or WebP, max 5 MB).');
      return;
    }

    const selectedFile = screenshotFile;
    submittingRef.current = true;
    setSubmitting(true);
    try {
      const result = await submitLifetimePayment({
        plan: activePlan,
        fullName: cleanName,
        email: cleanEmail,
        paymentDate: cleanDate,
        screenshotFile: selectedFile,
        paymentMethod: methodName || undefined,
      });
      setSubmittedRecord({
        id: result.subscriptionId,
        email: cleanEmail,
        fullName: cleanName,
        planName: activePlan.name,
        priceDisplay,
        subtitleDisplay: subtitleAndDuration,
        screenshotFilename: selectedFile.name,
        emailNotificationStatus: result.emailNotificationStatus,
        emailNotificationSent: result.emailNotificationSent,
        emailError: result.emailError,
        missingEnvVars: result.missingEnvVars,
        setupSteps: result.setupSteps,
      });
      setScreenshotFile(null);
      if (result.emailNotificationSent) {
        setRetryScreenshotFile(null);
        setLocalPreviewUrl('');
      } else {
        setRetryScreenshotFile(selectedFile);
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
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/60 dark:bg-slate-950/80 backdrop-blur-xs flex items-center justify-center p-3 sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="payment-modal-title"
    >
      <div
        ref={modalScrollRef}
        className="bg-[var(--theme-card-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-2xl w-full max-w-3xl max-h-[92vh] overflow-y-auto shadow-2xl relative"
      >
        {/* Top Modal Header */}
        <div className="sticky top-0 z-10 bg-[var(--theme-card-bg)]/95 backdrop-blur border-b border-[var(--theme-border)] px-4 sm:px-7 py-4 flex items-start justify-between gap-3">
          <div className="min-w-0">
            {headerEyebrow && (
              <p className="text-xs font-semibold text-[var(--theme-accent)] uppercase tracking-wider">
                {headerEyebrow}
              </p>
            )}
            <h2
              id="payment-modal-title"
              className="font-display text-xl sm:text-2xl font-semibold text-[var(--theme-text-primary)] truncate"
            >
              {activePlan.name} · {priceDisplay}
            </h2>
            {headerSublineParts.length > 0 && (
              <p className="text-xs text-[var(--theme-text-secondary)] mt-0.5">
                {headerSublineParts.join(' · ')}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={handleClose}
            aria-label="Close payment instructions"
            className="min-w-[44px] min-h-[44px] -mr-2 flex items-center justify-center rounded-lg text-[var(--theme-text-secondary)] hover:text-[var(--theme-text-primary)] hover:bg-[var(--theme-hover-bg)] shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-4 sm:p-7 space-y-6">
          {/* Login Required Notice */}
          {!firebaseUser && !submittedRecord && (
            <div className="p-4 rounded-xl bg-[var(--theme-hover-bg)] border border-[var(--theme-border)] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start gap-3">
                <Lock className="w-5 h-5 text-[var(--theme-text-primary)] shrink-0 mt-0.5" />
                <div>
                  <div className="text-sm font-semibold text-[var(--theme-text-primary)]">
                    Create or sign in to your student account first
                  </div>
                  <p className="text-xs text-[var(--theme-text-secondary)] mt-0.5">
                    Your membership plan and duration are linked securely to your registered account.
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
                className="min-h-[40px] px-4 py-2 text-xs font-semibold rounded-lg shrink-0 hover:opacity-90"
              >
                Login / Register
              </button>
            </div>
          )}

          {/* Plan Selector Strip (when multiple plans are published) */}
          {enabledPlans.length > 1 && !submittedRecord && (
            <div className="space-y-2">
              <div className="text-xs font-semibold text-[var(--theme-text-secondary)] uppercase tracking-wider">
                Select Membership Plan
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                {enabledPlans.map((plan) => {
                  const selected = plan.id === activePlan.id;
                  const cardSubParts = [
                    (plan.priceSubtitle || '').trim(),
                    (plan.durationLabel || '').trim(),
                  ].filter((val, idx, arr) => Boolean(val) && arr.indexOf(val) === idx);
                  const cardModules =
                    plan.allowedModules && plan.allowedModules.length > 0
                      ? plan.allowedModules
                          .map((m) => m.charAt(0).toUpperCase() + m.slice(1))
                          .join(', ')
                      : '';
                  return (
                    <button
                      key={plan.id}
                      type="button"
                      onClick={() => setChosenPlanId(plan.id)}
                      className={`text-left p-3 rounded-xl border transition-colors ${
                        selected
                          ? 'border-[var(--theme-accent)] bg-[var(--theme-hover-bg)] ring-1 ring-[var(--theme-accent)]'
                          : 'border-[var(--theme-border)] bg-[var(--theme-page-bg)] hover:border-[var(--theme-text-secondary)]'
                      }`}
                    >
                      <div className="text-xs font-semibold text-[var(--theme-text-primary)] truncate">
                        {plan.name}
                      </div>
                      <div className="text-sm font-bold font-mono-tabular text-[var(--theme-text-primary)] mt-0.5">
                        {Number(plan.priceAmount ?? 0).toLocaleString()}
                        {plan.currency ? ` ${plan.currency}` : ''}
                      </div>
                      {cardSubParts.length > 0 && (
                        <div className="text-[11px] text-[var(--theme-text-secondary)] truncate">
                          {cardSubParts.join(' · ')}
                        </div>
                      )}
                      {cardModules && (
                        <div className="text-[10px] text-[var(--theme-text-secondary)] mt-0.5 truncate">
                          {cardModules}
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Permanent Lifetime Notice */}
          {firebaseUser && hasPermanentLifetime && !submittedRecord && (
            <div className="p-4 rounded-xl bg-emerald-50 dark:bg-emerald-950/45 border border-emerald-200 dark:border-emerald-800/70 flex items-start gap-3 text-xs sm:text-sm text-emerald-950 dark:text-emerald-100">
              <ShieldCheck className="w-5 h-5 text-emerald-700 dark:text-emerald-400 shrink-0 mt-0.5" />
              <div className="space-y-1 min-w-0">
                <div className="font-semibold">You already have Lifetime Membership</div>
                <p className="text-xs leading-relaxed">
                  Your account has permanent, non-expiring access to all five English skill modules.
                  No additional payment is needed.
                </p>
              </div>
            </div>
          )}

          {/* Upgrading Timed Plan Notice */}
          {firebaseUser && hasLessonAccess && !hasPermanentLifetime && !isMembershipExpired && !submittedRecord && (
            <div className="p-4 rounded-xl bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800/70 flex items-start gap-3 text-xs text-blue-950 dark:text-blue-100">
              <ShieldCheck className="w-5 h-5 text-blue-700 dark:text-blue-300 shrink-0 mt-0.5" />
              <div className="space-y-0.5">
                <div className="font-semibold">
                  Upgrading from {userProfile?.activePlanName || 'Current Plan'}
                </div>
                <p className="leading-relaxed">
                  Your current access stays uninterrupted while your upgrade payment is under
                  administrator review.
                </p>
              </div>
            </div>
          )}

          {/* Rejected Notice */}
          {firebaseUser && membershipStatus === 'rejected' && !submittedRecord && (
            <div className="p-4 rounded-xl bg-rose-50 dark:bg-rose-950/45 border border-rose-200 dark:border-rose-800/70 flex items-start gap-3 text-xs sm:text-sm text-rose-950 dark:text-rose-100">
              <AlertCircle className="w-5 h-5 text-rose-700 dark:text-rose-400 shrink-0 mt-0.5" />
              <div className="space-y-1 min-w-0">
                <div className="font-semibold">Previous payment submission was rejected</div>
                <p className="text-xs leading-relaxed">
                  {latestRejected?.rejectionReason
                    ? `Reason: ${latestRejected.rejectionReason}. `
                    : ''}
                  Verify your transfer details below and submit a new payment screenshot.
                </p>
              </div>
            </div>
          )}

          {/* Already Pending Request Info */}
          {(pendingRequest || membershipStatus === 'pending') && !submittedRecord && (
            <div className="p-4 rounded-xl bg-amber-50 dark:bg-amber-950/45 border border-amber-200 dark:border-amber-800/70 space-y-3 text-xs sm:text-sm text-amber-950 dark:text-amber-100">
              <div className="flex items-start gap-3">
                <Clock className="w-5 h-5 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
                <div className="space-y-1 min-w-0 flex-1">
                  <div className="font-semibold">Your payment is waiting for admin approval</div>
                  <p className="text-xs leading-relaxed">
                    {pendingRequest ? (
                      <>
                        Request for{' '}
                        <span className="font-semibold">
                          {pendingRequest.planName || 'Membership'}
                        </span>
                        {(pendingRequest.transactionId || pendingRequest.paymentReference) && (
                          <>
                            {' '}
                            · Reference{' '}
                            <span className="font-mono-tabular font-semibold break-all">
                              {pendingRequest.transactionId || pendingRequest.paymentReference}
                            </span>
                          </>
                        )}{' '}
                        ({pendingRequest.amount.toLocaleString()} {pendingRequest.currency}) is
                        awaiting administrator verification.
                      </>
                    ) : (
                      'Your recent transfer submission is awaiting administrator review.'
                    )}
                  </p>
                </div>
              </div>

              {(pendingRequest?.telegramNotificationStatus === 'failed' ||
                (!pendingRequest?.telegramNotificationStatus &&
                  pendingRequest?.emailNotificationStatus === 'failed')) && (
                <div className="p-3 rounded-lg bg-white/80 dark:bg-slate-900/60 border border-amber-300 dark:border-amber-700/70 space-y-2 text-xs">
                  <div className="font-semibold text-amber-900 dark:text-amber-200">
                    Payment screenshot has not been delivered to Telegram yet
                  </div>
                  <p className="text-[var(--theme-text-secondary)] leading-relaxed">
                    Your payment request is already saved as Pending Verification. Screenshots are processed in memory only and not saved on the server—re-select your payment screenshot image below and click Retry to send it to the verification team without creating a duplicate request.
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="min-h-[36px] px-3 py-1.5 rounded-lg border border-[var(--theme-border)] bg-[var(--theme-card-bg)] text-[var(--theme-text-primary)] font-semibold cursor-pointer inline-flex items-center gap-1.5">
                      <Upload className="w-3.5 h-3.5" />
                      <span>
                        {pendingRetryFile
                          ? `${pendingRetryFile.name} (${formatFileSize(pendingRetryFile.size)})`
                          : 'Select Screenshot (max 5 MB)'}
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
                                err instanceof Error ? err.message : 'Invalid screenshot image.',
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
                      className="min-h-[36px] px-3.5 py-1.5 rounded-lg bg-amber-700 hover:bg-amber-600 text-white font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${pendingRetrying ? 'animate-spin' : ''}`} />
                      <span>{pendingRetrying ? 'Sending...' : 'Retry Screenshot Delivery'}</span>
                    </button>
                  </div>
                  {pendingRetryFeedback && (
                    <div
                      className={`p-2 rounded text-[11px] ${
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

          {submittedRecord ? (
            <div className="py-4 sm:py-6 space-y-6">
              <div className="p-5 sm:p-7 rounded-2xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/70 text-center space-y-3">
                <CheckCircle2 className="w-11 h-11 text-emerald-700 dark:text-emerald-400 mx-auto" />
                <h3 className="font-display text-xl sm:text-2xl font-semibold text-[var(--theme-text-primary)]">
                  Payment Submission Received
                </h3>
                <p className="text-sm text-[var(--theme-text-secondary)] max-w-lg mx-auto leading-relaxed">
                  Thank you,{' '}
                  <span className="font-semibold text-[var(--theme-text-primary)]">
                    {submittedRecord.fullName}
                  </span>
                  . Your payment reference for{' '}
                  <span className="font-semibold text-[var(--theme-text-primary)]">
                    {submittedRecord.planName}
                  </span>{' '}
                  has been saved with status{' '}
                  <span className="font-semibold text-amber-800 dark:text-amber-300">
                    Pending Verification
                  </span>
                  .
                </p>
              </div>

              {submittedRecord.emailNotificationSent ? (
                <div className="p-4 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/35 border border-emerald-200 dark:border-emerald-800/70 flex items-start gap-3 text-xs text-emerald-950 dark:text-emerald-100">
                  <Mail className="w-4 h-4 text-emerald-700 dark:text-emerald-400 shrink-0 mt-0.5" />
                  <div className="space-y-0.5">
                    <div className="font-semibold">Screenshot Sent to Verification Team</div>
                    <p className="leading-relaxed">
                      Your payment details and screenshot ({submittedRecord.screenshotFilename}) were sent to our Telegram verification group for review.
                    </p>
                  </div>
                </div>
              ) : (
                <div className="p-4 rounded-xl bg-amber-50 dark:bg-amber-950/45 border border-amber-200 dark:border-amber-800/70 space-y-3 text-xs text-amber-950 dark:text-amber-100">
                  <div className="flex items-start gap-2.5">
                    <AlertCircle className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
                    <div className="space-y-1">
                      <div className="font-semibold">
                        Payment Request Saved — Screenshot Delivery Needs Retry
                      </div>
                      <p className="leading-relaxed">
                        {submittedRecord.emailError ||
                          'Your payment request has been saved as Pending Verification, but the screenshot could not be delivered to our verification group yet.'}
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
                        <span>Select Screenshot to Retry</span>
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
                                        err instanceof Error ? err.message : 'Invalid image file.',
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
                      className="min-h-[38px] px-4 py-2 rounded-lg bg-amber-700 hover:bg-amber-600 text-white font-semibold inline-flex items-center gap-2 disabled:opacity-50"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${retryingEmail ? 'animate-spin' : ''}`} />
                      <span>
                        {retryingEmail ? 'Sending Screenshot...' : 'Retry Screenshot Delivery'}
                      </span>
                    </button>
                  </div>
                </div>
              )}

              <div className="bg-[var(--theme-page-bg)] border border-[var(--theme-border)] rounded-xl p-4 sm:p-5 space-y-2.5 text-xs sm:text-sm">
                <div className="flex flex-wrap justify-between gap-2">
                  <span className="text-[var(--theme-text-secondary)]">Plan &amp; Billing</span>
                  <span className="font-semibold text-[var(--theme-text-primary)]">
                    {submittedRecord.planName} ({submittedRecord.priceDisplay}
                    {submittedRecord.subtitleDisplay ? ` · ${submittedRecord.subtitleDisplay}` : ''}
                    )
                  </span>
                </div>
                <div className="flex flex-wrap justify-between gap-2">
                  <span className="text-[var(--theme-text-secondary)]">Receipt Email</span>
                  <span className="text-[var(--theme-text-primary)] break-all">{submittedRecord.email}</span>
                </div>
                <div className="flex flex-wrap justify-between gap-2">
                  <span className="text-[var(--theme-text-secondary)]">Attached Screenshot</span>
                  <span className="text-[var(--theme-text-primary)] break-all">
                    {submittedRecord.screenshotFilename}
                  </span>
                </div>
                <div className="flex flex-wrap justify-between gap-2">
                  <span className="text-[var(--theme-text-secondary)]">Submission ID</span>
                  <span className="font-mono-tabular text-[var(--theme-text-secondary)] break-all">
                    {submittedRecord.id}
                  </span>
                </div>
              </div>

              <div className="p-4 rounded-xl bg-[var(--theme-hover-bg)] border border-[var(--theme-border)] flex items-start gap-3 text-xs text-[var(--theme-text-secondary)] leading-relaxed">
                <ShieldCheck className="w-4 h-4 text-[var(--theme-text-primary)] shrink-0 mt-0.5" />
                <span>
                  Membership access is activated only after an authorized administrator verifies your
                  transfer for{' '}
                  <strong className="text-[var(--theme-text-primary)]">
                    {submittedRecord.email}
                  </strong>
                  .
                </span>
              </div>

              <div className="flex flex-col sm:flex-row gap-3 justify-end">
                <button
                  type="button"
                  onClick={handleClose}
                  style={{
                    backgroundColor: 'var(--theme-button-bg)',
                    color: 'var(--theme-button-text)',
                  }}
                  className="min-h-[44px] px-6 py-2.5 rounded-xl text-xs sm:text-sm font-semibold hover:opacity-90"
                >
                  Done
                </button>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              {/* Left Column: Admin-Configured Payment Instructions */}
              <div className="lg:col-span-5 space-y-4">
                <div className="bg-[#0F2342] dark:bg-[#0B152A] border border-transparent dark:border-[var(--theme-border)] text-white rounded-xl p-4 sm:p-5 space-y-3">
                  {summaryHeaderText && (
                    <div className="text-xs font-semibold text-amber-400 uppercase tracking-wider">
                      {summaryHeaderText}
                    </div>
                  )}
                  <div className="text-lg font-display font-semibold">{activePlan.name}</div>
                  <div className="text-2xl font-bold font-mono-tabular">{priceDisplay}</div>
                  {subtitleAndDuration && (
                    <p className="text-xs text-slate-300 leading-relaxed">{subtitleAndDuration}</p>
                  )}
                  {modulesSummary && (
                    <div className="text-[11px] text-slate-300 pt-1 border-t border-white/10">
                      Modules: <span className="text-white font-medium">{modulesSummary}</span>
                    </div>
                  )}
                </div>

                <div className="bg-[var(--theme-page-bg)] border border-[var(--theme-border)] rounded-xl p-4 sm:p-5 space-y-4">
                  <h3 className="text-sm font-semibold text-[var(--theme-text-primary)]">
                    Official Payment Instructions
                  </h3>

                  {!hasConfiguredPayment ? (
                    <div className="p-3.5 rounded-lg bg-amber-50 dark:bg-amber-950/45 border border-amber-200 dark:border-amber-800/70 text-xs text-amber-950 dark:text-amber-100 leading-relaxed space-y-1.5">
                      <div className="font-semibold flex items-center gap-1.5">
                        <AlertCircle className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0" />
                        <span>Payment Account Not Configured Yet</span>
                      </div>
                      <p>
                        The site administrator has not published payment account details yet.
                        Contact admissions or sign in as Administrator to configure payment account
                        and QR code settings.
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-3 text-xs sm:text-sm">
                      {methodName && (
                        <div>
                          <div className="text-[11px] font-semibold text-[var(--theme-text-secondary)] uppercase tracking-wider">
                            Payment Method
                          </div>
                          <div className="font-semibold text-[var(--theme-text-primary)] mt-0.5 break-words">
                            {methodName}
                          </div>
                        </div>
                      )}

                      {accountHolderName && (
                        <div>
                          <div className="text-[11px] font-semibold text-[var(--theme-text-secondary)] uppercase tracking-wider">
                            Account Holder Name
                          </div>
                          <div className="font-semibold text-[var(--theme-text-primary)] mt-0.5 break-words">
                            {accountHolderName}
                          </div>
                        </div>
                      )}

                      {accountNumber && (
                        <div>
                          <div className="text-[11px] font-semibold text-[var(--theme-text-secondary)] uppercase tracking-wider">
                            Payment Account Number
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
                                  <span>Copied</span>
                                </>
                              ) : (
                                <>
                                  <Copy className="w-3.5 h-3.5" />
                                  <span>Copy</span>
                                </>
                              )}
                            </button>
                          </div>
                        </div>
                      )}

                      {qrUrl && !qrImgBroken && (
                        <div>
                          <div className="text-[11px] font-semibold text-[var(--theme-text-secondary)] uppercase tracking-wider mb-1.5">
                            Payment QR / Scan Code
                          </div>
                          <div className="bg-white border border-[var(--theme-border)] rounded-xl p-3 flex justify-center">
                            <img
                              src={qrUrl}
                              alt="Official payment QR code"
                              referrerPolicy="no-referrer"
                              onError={() => setQrImgBroken(true)}
                              className="max-h-52 w-auto object-contain rounded-lg"
                            />
                          </div>
                        </div>
                      )}

                      {instructions && (
                        <div className="pt-2 border-t border-[var(--theme-border)]">
                          <div className="text-[11px] font-semibold text-[var(--theme-text-secondary)] uppercase tracking-wider mb-1">
                            Transfer Steps
                          </div>
                          <p className="text-xs text-[var(--theme-text-secondary)] leading-relaxed whitespace-pre-line break-words">
                            {instructions}
                          </p>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>

              {/* Right Column: Payment Proof Submission Form */}
              <form onSubmit={handleSubmit} noValidate className="lg:col-span-7 space-y-4">
                <div>
                  <h3 className="text-base font-semibold text-[var(--theme-text-primary)]">
                    Submit Payment Verification Details
                  </h3>
                  <p className="text-xs text-[var(--theme-text-secondary)] mt-0.5 leading-relaxed">
                    After transferring {priceDisplay} for <strong>{activePlan.name}</strong>,
                    complete this form. Submissions are reviewed and approved by an administrator.
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <label
                      htmlFor="pay-fullname"
                      className="block text-xs font-semibold text-[var(--theme-text-primary)] mb-1"
                    >
                      Full Name <span className="text-rose-600 dark:text-rose-400">*</span>
                    </label>
                    <input
                      id="pay-fullname"
                      type="text"
                      required
                      maxLength={120}
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      placeholder="Your full name"
                      className="w-full min-h-[44px] px-3.5 py-2 text-sm border border-[var(--theme-border)] rounded-xl bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] focus:border-blue-500 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="pay-email"
                      className="block text-xs font-semibold text-[var(--theme-text-primary)] mb-1"
                    >
                      Email Address <span className="text-rose-600 dark:text-rose-400">*</span>
                    </label>
                    <input
                      id="pay-email"
                      type="email"
                      required
                      maxLength={200}
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="you@example.com"
                      className="w-full min-h-[44px] px-3.5 py-2 text-sm border border-[var(--theme-border)] rounded-xl bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] focus:border-blue-500 focus:outline-none"
                    />
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="pay-date"
                    className="block text-xs font-semibold text-[var(--theme-text-primary)] mb-1"
                  >
                    Payment Date <span className="text-rose-600 dark:text-rose-400">*</span>
                  </label>
                  <input
                    id="pay-date"
                    type="date"
                    required
                    value={paymentDate}
                    onChange={(e) => setPaymentDate(e.target.value)}
                    className="w-full min-h-[44px] px-3.5 py-2 text-sm font-mono-tabular border border-[var(--theme-border)] rounded-xl bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] focus:border-blue-500 focus:outline-none"
                  />
                </div>

                {/* Required Payment Screenshot Attachment */}
                <div className="space-y-2">
                  <label className="block text-xs font-semibold text-[var(--theme-text-primary)]">
                    Payment Screenshot <span className="text-rose-600 dark:text-rose-400">*</span>
                  </label>

                  {screenshotFile ? (
                    <div className="border border-[var(--theme-border)] rounded-xl p-3 bg-[var(--theme-page-bg)] space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span className="font-semibold text-emerald-700 dark:text-emerald-400 inline-flex items-center gap-1.5 min-w-0">
                          <ImageIcon className="w-4 h-4 shrink-0" />
                          <span className="truncate">
                            {screenshotFile.name} ({formatFileSize(screenshotFile.size)})
                          </span>
                        </span>
                        <div className="flex items-center gap-2">
                          <label className="px-2.5 py-1.5 rounded-lg border border-[var(--theme-border)] bg-[var(--theme-card-bg)] font-semibold text-[var(--theme-text-primary)] cursor-pointer hover:bg-[var(--theme-hover-bg)]">
                            Replace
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
                              setScreenshotFile(null);
                              setLocalPreviewUrl('');
                              setUploadError('');
                            }}
                            className="px-2.5 py-1.5 rounded-lg border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-400 font-semibold inline-flex items-center gap-1 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            <span>Remove</span>
                          </button>
                        </div>
                      </div>
                      {localPreviewUrl && (
                        <img
                          src={localPreviewUrl}
                          alt="Payment screenshot preview"
                          className="max-h-44 w-auto rounded-lg border border-[var(--theme-border)] object-contain"
                        />
                      )}
                    </div>
                  ) : (
                    <label className="min-h-[54px] px-4 py-3 border border-dashed border-[var(--theme-border)] rounded-xl bg-[var(--theme-page-bg)] hover:border-blue-500 flex items-center justify-center gap-2.5 text-xs font-semibold text-[var(--theme-text-primary)] cursor-pointer transition-colors">
                      <Upload className="w-4 h-4" />
                      <span>Upload payment screenshot (JPG, JPEG, PNG, WebP · max 5 MB)</span>
                      <input
                        type="file"
                        accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp"
                        onChange={handleScreenshotFile}
                        className="hidden"
                      />
                    </label>
                  )}

                  {uploadError && (
                    <div className="p-2.5 rounded-lg bg-rose-50 dark:bg-rose-950/45 border border-rose-200 dark:border-rose-800/70 text-xs text-rose-700 dark:text-rose-200">
                      {uploadError}
                    </div>
                  )}
                </div>

                <div className="p-3.5 rounded-xl bg-[var(--theme-hover-bg)] border border-[var(--theme-border)] text-xs text-[var(--theme-text-secondary)] leading-relaxed">
                  <strong className="text-[var(--theme-text-primary)]">Verification Notice:</strong>{' '}
                  Your payment screenshot is processed in memory and attached directly to the administrator email (never permanently stored on server disk or cloud storage). Submissions remain Pending Verification until approved by an administrator.
                </div>

                {submitError && (
                  <div
                    ref={actionErrorRef}
                    role="alert"
                    aria-live="assertive"
                    className="p-3.5 rounded-xl bg-rose-50 dark:bg-rose-950/55 border border-rose-300 dark:border-rose-700 text-xs text-rose-900 dark:text-rose-100 leading-relaxed flex items-start gap-2.5"
                  >
                    <AlertCircle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                    <div className="space-y-0.5 min-w-0">
                      <div className="font-semibold">Unable to Submit Payment</div>
                      <p className="break-words">{submitError}</p>
                    </div>
                  </div>
                )}

                <div className="flex flex-col-reverse sm:flex-row sm:items-center justify-end gap-3 pt-1">
                  <button
                    type="button"
                    onClick={handleClose}
                    disabled={submitting}
                    className="min-h-[44px] px-5 py-2.5 border border-[var(--theme-border)] rounded-xl text-sm font-semibold text-[var(--theme-text-primary)] hover:bg-[var(--theme-hover-bg)] disabled:opacity-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={
                      submitting ||
                      !firebaseUser ||
                      membershipStatus === 'pending' ||
                      hasPermanentLifetime
                    }
                    style={{
                      backgroundColor: 'var(--theme-button-bg)',
                      color: 'var(--theme-button-text)',
                    }}
                    className="min-h-[46px] px-6 py-2.5 rounded-xl text-sm font-semibold disabled:opacity-60 hover:opacity-90 transition-opacity"
                  >
                    {!firebaseUser
                      ? 'Login Required to Submit'
                      : hasPermanentLifetime
                        ? 'Lifetime Access Active'
                        : membershipStatus === 'pending'
                          ? 'Waiting for Admin Approval'
                          : submitting
                            ? 'Submitting & Sending Email...'
                            : `Submit Payment (${activePlan.name})`}
                  </button>
                </div>
              </form>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
