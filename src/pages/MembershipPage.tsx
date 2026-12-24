import { useEffect, useState } from 'react';
import { AlertCircle, Check, Clock, ShieldCheck } from 'lucide-react';
import { timestampToMillis, useApp } from '../context/AppContext';
import { sanitizeDisplayUrl } from '../utils/mediaUpload';

function formatPlanExpiry(raw: unknown): string {
  const ms = timestampToMillis(raw);
  if (ms <= 0) return '';
  return new Date(ms).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

export function MembershipPage() {
  const {
    membershipPlans,
    userProfile,
    firebaseUser,
    myPurchaseRequests,
    hasLessonAccess,
    isMembershipExpired,
    resolvedTheme,
    openPaymentModal,
    setAuthModalOpen,
  } = useApp();

  const [brokenImages, setBrokenImages] = useState<Record<string, boolean>>({});
  const enabledPlans = membershipPlans.filter((p) => p.isPublished !== false);
  const pendingRequest = myPurchaseRequests.find((r) => r.status === 'pending_verification');

  useEffect(() => {
    setBrokenImages({});
  }, [membershipPlans]);

  const isDark = resolvedTheme === 'dark';
  const hasPermanentLifetime = Boolean(
    hasLessonAccess && (userProfile?.lifetimeAccess || !userProfile?.membershipExpiresAt)
  );
  const expiryText = formatPlanExpiry(userProfile?.membershipExpiresAt);

  const gridClass =
    enabledPlans.length <= 1
      ? 'max-w-xl mx-auto'
      : enabledPlans.length === 2
        ? 'grid grid-cols-1 md:grid-cols-2 gap-6 max-w-4xl mx-auto'
        : 'grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6';

  return (
    <main className="max-w-[1200px] mx-auto px-4 sm:px-6 py-10 sm:py-16 space-y-10 sm:space-y-12 min-w-0">
      <div className="text-center max-w-2xl mx-auto space-y-3">
        <p className="text-xs font-semibold text-[var(--theme-accent)] tracking-wide uppercase">
          Flexible One-Time Study Plans
        </p>
        <h1 className="font-display text-[clamp(1.85rem,4vw,2.75rem)] leading-tight font-semibold text-[var(--theme-text-primary)]">
          Choose Your English Paradise Membership
        </h1>
        <p className="text-sm sm:text-base text-[var(--theme-text-secondary)] leading-relaxed">
          Start with a focused 30-day plan, unlock all five skills for 180 days, or get permanent
          Lifetime Access with a single payment and no auto-renewals.
        </p>
      </div>

      {/* Current Account Membership Status Banner */}
      {firebaseUser && (hasLessonAccess || isMembershipExpired || pendingRequest) && (
        <div className="max-w-3xl mx-auto">
          {hasLessonAccess ? (
            <div className="p-4 sm:p-5 rounded-2xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/70 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start gap-3">
                <ShieldCheck className="w-5 h-5 text-emerald-700 dark:text-emerald-300 shrink-0 mt-0.5" />
                <div className="text-sm min-w-0">
                  <div className="font-semibold text-[var(--theme-text-primary)]">
                    Active Plan: {userProfile?.activePlanName || 'Lifetime Membership'}
                  </div>
                  <p className="text-xs text-[var(--theme-text-secondary)] mt-0.5">
                    {hasPermanentLifetime
                      ? 'Permanent, non-expiring access to all five English skill modules and future updates.'
                      : expiryText
                        ? `Your membership is active through ${expiryText}. You can upgrade anytime below.`
                        : 'Your membership is currently active.'}
                  </p>
                </div>
              </div>
              {pendingRequest && (
                <span className="px-3 py-1.5 rounded-lg bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-200 text-xs font-semibold shrink-0">
                  Upgrade Pending Review
                </span>
              )}
            </div>
          ) : isMembershipExpired ? (
            <div className="p-4 sm:p-5 rounded-2xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/70 flex items-start gap-3">
              <AlertCircle className="w-5 h-5 text-rose-700 dark:text-rose-300 shrink-0 mt-0.5" />
              <div className="text-sm min-w-0">
                <div className="font-semibold text-[var(--theme-text-primary)]">
                  Your previous plan ({userProfile?.activePlanName || 'Membership'}) expired
                  {expiryText ? ` on ${expiryText}` : ''}
                </div>
                <p className="text-xs text-[var(--theme-text-secondary)] mt-0.5">
                  Choose any plan below to renew or upgrade to Lifetime Access.
                </p>
              </div>
            </div>
          ) : pendingRequest ? (
            <div className="p-4 sm:p-5 rounded-2xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/70 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start gap-3">
                <Clock className="w-5 h-5 text-amber-700 dark:text-amber-300 shrink-0 mt-0.5" />
                <div className="text-sm min-w-0">
                  <div className="font-semibold text-[var(--theme-text-primary)]">
                    Pending Payment Verification · {pendingRequest.planName || 'Membership'}
                  </div>
                  <p className="text-xs text-[var(--theme-text-secondary)] mt-0.5">
                    Request for {pendingRequest.amount.toLocaleString()} {pendingRequest.currency} is
                    awaiting admin approval.
                    {(pendingRequest.transactionId || pendingRequest.paymentReference) && (
                      <>
                        {' '}
                        Reference:{' '}
                        <span className="font-mono-tabular font-semibold">
                          {pendingRequest.transactionId || pendingRequest.paymentReference}
                        </span>
                      </>
                    )}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => openPaymentModal()}
                className="px-3.5 py-2 rounded-lg border border-amber-300 dark:border-amber-700 text-xs font-semibold text-amber-900 dark:text-amber-100 hover:bg-amber-100/60 dark:hover:bg-amber-900/40 shrink-0"
              >
                View Payment Status
              </button>
            </div>
          ) : null}
        </div>
      )}

      {/* Membership Plans Grid */}
      {enabledPlans.length === 0 ? (
        <div className="max-w-lg mx-auto bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-8 text-center text-sm text-[var(--theme-text-secondary)]">
          No membership plans are currently published. Please check back shortly.
        </div>
      ) : (
        <div className={`${gridClass} items-stretch min-w-0`}>
          {enabledPlans.map((plan) => {
            const cardStyles = plan.cardStyles || {};
            const cardImageUrl = sanitizeDisplayUrl(cardStyles.imageUrl);
            const rawImgHeight = parseInt(cardStyles.imageHeight || '200', 10) || 200;
            const rawBg = cardStyles.backgroundColor || '#0F2342';
            const isLightCard =
              rawBg.toUpperCase() === '#FFFFFF' || rawBg.toUpperCase() === '#FAFBFD';
            const effectiveBg = isLightCard && isDark ? 'var(--theme-card-bg)' : rawBg;
            const effectiveFg =
              isLightCard && isDark
                ? 'var(--theme-text-primary)'
                : cardStyles.textColor || '#FFFFFF';
            const effectiveBorder =
              cardStyles.borderColor ||
              (plan.highlighted
                ? cardStyles.accentColor || '#F59E0B'
                : isLightCard
                  ? 'var(--theme-border)'
                  : isDark
                    ? 'var(--theme-border)'
                    : '#0F2342');
            const accent = cardStyles.accentColor || '#F59E0B';
            const cardPriceSubtitle = (plan.priceSubtitle || '').trim();
            const modulesList = plan.allowedModules || [];

            const isCurrentActivePlan =
              hasLessonAccess &&
              (userProfile?.activePlanId === plan.id ||
                (!userProfile?.activePlanId &&
                  userProfile?.lifetimeAccess &&
                  plan.id === 'plan_lifetime'));
            const isPendingForThisPlan = pendingRequest?.planId === plan.id;
            const coveredByLifetime = hasPermanentLifetime && plan.id !== 'plan_lifetime';

            return (
              <div
                key={plan.id}
                style={{
                  backgroundColor: effectiveBg,
                  color: effectiveFg,
                  borderColor: effectiveBorder,
                  borderRadius: `${cardStyles.borderRadius ?? 20}px`,
                }}
                className={`border p-5 sm:p-8 shadow-lg flex flex-col justify-between space-y-6 min-w-0 break-words ${
                  plan.highlighted ? 'ring-1 ring-amber-400/50' : ''
                }`}
              >
                <div className="space-y-5 min-w-0">
                  {cardImageUrl && !brokenImages[plan.id] && (
                    <div className="w-full flex justify-center overflow-hidden">
                      <img
                        src={cardImageUrl}
                        alt={cardStyles.imageAlt || `${plan.name} visual`}
                        referrerPolicy="no-referrer"
                        onError={() =>
                          setBrokenImages((prev) => ({ ...prev, [plan.id]: true }))
                        }
                        style={{
                          width: cardStyles.imageWidth || '100%',
                          maxWidth: '100%',
                          height: `clamp(150px, 34vw, ${rawImgHeight}px)`,
                          objectFit: cardStyles.imageFit || 'cover',
                          objectPosition: cardStyles.imagePosition || 'center',
                          borderRadius: `${cardStyles.imageBorderRadius ?? 12}px`,
                        }}
                        className="block"
                      />
                    </div>
                  )}

                  <div
                    className={`space-y-2 border-b pb-5 ${
                      isLightCard ? 'border-[var(--theme-border)]' : 'border-white/15'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      {plan.billingLabel?.trim() ? (
                        <span
                          style={{ color: accent }}
                          className="text-xs font-semibold uppercase tracking-wider"
                        >
                          {plan.billingLabel.trim()}
                        </span>
                      ) : (
                        <span />
                      )}
                      {isCurrentActivePlan ? (
                        <span className="px-2.5 py-0.5 rounded bg-emerald-500/20 border border-emerald-400/40 text-emerald-600 dark:text-emerald-300 text-[11px] font-semibold">
                          Active Plan
                        </span>
                      ) : plan.highlighted ? (
                        <span
                          style={{ color: accent }}
                          className="text-[11px] font-semibold uppercase tracking-wider"
                        >
                          Most Popular
                        </span>
                      ) : null}
                    </div>

                    <h2 className="font-display text-2xl sm:text-3xl font-semibold">
                      {plan.name}
                    </h2>
                    {plan.tagline?.trim() && (
                      <p className="text-xs sm:text-sm opacity-85">{plan.tagline.trim()}</p>
                    )}
                    {plan.description && (
                      <p className="text-xs opacity-75 leading-relaxed pt-1">
                        {plan.description}
                      </p>
                    )}

                    <div className="pt-3">
                      <div className="text-3xl font-bold font-mono-tabular tracking-tight">
                        {Number(plan.priceAmount ?? 0).toLocaleString()}{' '}
                        <span className="text-lg font-semibold">{plan.currency || 'MMK'}</span>
                      </div>
                      {cardPriceSubtitle && (
                        <div className="text-xs opacity-80 mt-0.5">{cardPriceSubtitle}</div>
                      )}
                    </div>
                  </div>

                  {modulesList.length > 0 && (
                    <div className="text-xs leading-relaxed opacity-85">
                      <span className="font-semibold uppercase tracking-wider opacity-75">
                        Included Skills:{' '}
                      </span>
                      <span className="capitalize font-medium">{modulesList.join(', ')}</span>
                    </div>
                  )}

                  <ul className="space-y-2.5 text-sm">
                    {plan.features.map((feat, idx) => (
                      <li key={idx} className="flex items-start gap-2.5">
                        <Check style={{ color: accent }} className="w-4 h-4 mt-0.5 shrink-0" />
                        <span className="leading-snug min-w-0">{feat}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                <div
                  className={`pt-4 border-t space-y-2.5 ${
                    isLightCard ? 'border-[var(--theme-border)]' : 'border-white/15'
                  }`}
                >
                  {isCurrentActivePlan ? (
                    <div className="min-h-[46px] px-4 py-2.5 rounded-xl bg-emerald-500/15 border border-emerald-400/40 flex items-center justify-center gap-2 text-xs font-semibold">
                      <ShieldCheck className="w-4 h-4 shrink-0" />
                      <span>
                        {hasPermanentLifetime
                          ? 'Active · Lifetime Access'
                          : expiryText
                            ? `Active until ${expiryText}`
                            : 'Current Active Plan'}
                      </span>
                    </div>
                  ) : coveredByLifetime ? (
                    <div className="min-h-[46px] px-4 py-2.5 rounded-xl border border-current/20 flex items-center justify-center text-xs font-medium opacity-75">
                      Included in Your Lifetime Plan
                    </div>
                  ) : isPendingForThisPlan ? (
                    <button
                      type="button"
                      onClick={() => openPaymentModal(plan)}
                      className="w-full min-h-[46px] py-2.5 px-4 rounded-xl border border-amber-400/50 bg-amber-500/15 text-xs font-semibold hover:opacity-90 transition-opacity"
                    >
                      Pending Verification · View Details
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={Boolean(pendingRequest)}
                      onClick={() => openPaymentModal(plan)}
                      style={{
                        backgroundColor: cardStyles.buttonColor || '#D97706',
                        color: cardStyles.buttonTextColor || '#FFFFFF',
                      }}
                      className="w-full min-h-[46px] py-3 px-5 rounded-xl text-sm font-semibold transition-opacity hover:opacity-95 disabled:opacity-55"
                    >
                      {pendingRequest
                        ? 'Verification Already Pending'
                        : hasLessonAccess
                          ? `Upgrade to ${plan.name}`
                          : plan.buttonText || `Choose ${plan.name}`}
                    </button>
                  )}

                  <p className="text-[11px] text-center opacity-70">
                    {plan.billingLabel?.trim()
                      ? `${plan.billingLabel.trim()} · Verified activation only`
                      : 'Verified activation only'}
                  </p>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {!firebaseUser && (
        <div className="text-center text-xs text-[var(--theme-text-secondary)]">
          Have a student account?{' '}
          <button
            type="button"
            onClick={() => setAuthModalOpen(true)}
            className="underline font-semibold text-[var(--theme-text-primary)] hover:opacity-80"
          >
            Sign in first
          </button>{' '}
          to track verification status and unlock your selected plan directly in your Student Portal.
        </div>
      )}

      {/* Clear Billing Safeguards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 sm:gap-6">
        <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-xl p-5 space-y-1.5 min-w-0">
          <div className="text-sm font-semibold text-[var(--theme-text-primary)]">
            No Auto-Renewals
          </div>
          <p className="text-xs sm:text-sm text-[var(--theme-text-secondary)] leading-relaxed">
            Every plan uses a clear one-time transfer. You are never billed automatically or locked
            into recurring monthly charges.
          </p>
        </div>
        <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-xl p-5 space-y-1.5 min-w-0">
          <div className="text-sm font-semibold text-[var(--theme-text-primary)]">
            Upgrade Anytime
          </div>
          <p className="text-xs sm:text-sm text-[var(--theme-text-secondary)] leading-relaxed">
            Start with Starter or Standard and upgrade to full Lifetime Access whenever you are
            ready—keeping uninterrupted study access while pending.
          </p>
        </div>
        <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-xl p-5 space-y-1.5 min-w-0">
          <div className="text-sm font-semibold text-[var(--theme-text-primary)]">
            Verified Activation
          </div>
          <p className="text-xs sm:text-sm text-[var(--theme-text-secondary)] leading-relaxed">
            Membership access and expiration dates are verified and activated securely on the server
            by an authorized administrator.
          </p>
        </div>
      </div>
    </main>
  );
}
