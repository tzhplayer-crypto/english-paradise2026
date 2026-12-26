import { useEffect, useState } from 'react';
import { AlertCircle, Check, Clock, ShieldCheck } from 'lucide-react';
import { timestampToMillis, useApp } from '../context/AppContext';
import { useLanguage } from '../context/LanguageContext';
import {
  containsMyanmarScript,
  getBurmesePlanFeatures,
  getBurmesePlanText,
} from '../i18n/burmeseCms';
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
    burmeseContent,
    userProfile,
    firebaseUser,
    myPurchaseRequests,
    hasLessonAccess,
    isMembershipExpired,
    resolvedTheme,
    openPaymentModal,
    setAuthModalOpen,
  } = useApp();
  const { language, t, translateCms } = useLanguage();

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

  // Always show all 3 membership plan cards side-by-side in ONE horizontal row on mobile, tablet, and desktop.
  const gridClass =
    enabledPlans.length <= 1
      ? 'max-w-xl mx-auto'
      : enabledPlans.length === 2
        ? 'grid grid-cols-2 gap-2 sm:gap-4 lg:gap-6 max-w-4xl mx-auto'
        : 'grid grid-cols-3 gap-1.5 sm:gap-3 lg:gap-6';

  return (
    <main className="max-w-[1200px] mx-auto px-2 sm:px-4 lg:px-6 py-8 sm:py-12 lg:py-16 space-y-6 sm:space-y-10 lg:space-y-12 min-w-0">
      <div className="text-center max-w-2xl mx-auto space-y-2 sm:space-y-3 px-2">
        <p className="text-[11px] sm:text-xs font-semibold text-[var(--theme-accent)] tracking-wide uppercase">
          {t('membership.kicker')}
        </p>
        <h1 className="font-display text-[clamp(1.5rem,4vw,2.75rem)] leading-tight font-semibold text-[var(--theme-text-primary)]">
          {t('membership.title')}
        </h1>
        <p className="text-xs sm:text-sm lg:text-base text-[var(--theme-text-secondary)] leading-relaxed">
          {t('membership.subtitle')}
        </p>
      </div>

      {/* Current Account Membership Status Banner */}
      {firebaseUser && (hasLessonAccess || isMembershipExpired || pendingRequest) && (
        <div className="max-w-3xl mx-auto px-1">
          {hasLessonAccess ? (
            <div className="p-4 sm:p-5 rounded-2xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/70 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start gap-3">
                <ShieldCheck className="w-5 h-5 text-emerald-700 dark:text-emerald-300 shrink-0 mt-0.5" />
                <div className="text-sm min-w-0">
                  <div className="font-semibold text-[var(--theme-text-primary)]">
                    {t('membership.activePlanPrefix', {
                      plan: translateCms(userProfile?.activePlanName || 'Lifetime Membership'),
                    })}
                  </div>
                  <p className="text-xs text-[var(--theme-text-secondary)] mt-0.5">
                    {hasPermanentLifetime
                      ? t('membership.activeLifetimeDesc')
                      : expiryText
                        ? t('membership.activeUntilDesc', { date: expiryText })
                        : t('membership.activeGenericDesc')}
                  </p>
                </div>
              </div>
              {pendingRequest && (
                <span className="px-3 py-1.5 rounded-lg bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-200 text-xs font-semibold shrink-0">
                  {t('membership.upgradePendingReview')}
                </span>
              )}
            </div>
          ) : isMembershipExpired ? (
            <div className="p-4 sm:p-5 rounded-2xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/70 flex items-start gap-3">
              <AlertCircle className="w-5 h-5 text-rose-700 dark:text-rose-300 shrink-0 mt-0.5" />
              <div className="text-sm min-w-0">
                <div className="font-semibold text-[var(--theme-text-primary)]">
                  {t('membership.expiredTitle', {
                    plan: translateCms(userProfile?.activePlanName || 'Membership'),
                  })}
                  {expiryText ? t('membership.expiredOn', { date: expiryText }) : ''}
                </div>
                <p className="text-xs text-[var(--theme-text-secondary)] mt-0.5">
                  {t('membership.expiredDesc')}
                </p>
              </div>
            </div>
          ) : pendingRequest ? (
            <div className="p-4 sm:p-5 rounded-2xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/70 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start gap-3">
                <Clock className="w-5 h-5 text-amber-700 dark:text-amber-300 shrink-0 mt-0.5" />
                <div className="text-sm min-w-0">
                  <div className="font-semibold text-[var(--theme-text-primary)]">
                    {t('membership.pendingTitle', {
                      plan: translateCms(pendingRequest.planName || 'Membership'),
                    })}
                  </div>
                  <p className="text-xs text-[var(--theme-text-secondary)] mt-0.5">
                    {t('membership.pendingDesc', {
                      amount: pendingRequest.amount.toLocaleString(),
                      currency: pendingRequest.currency,
                    })}
                    {(pendingRequest.transactionId || pendingRequest.paymentReference) && (
                      <>
                        {' '}
                        {t('membership.reference')}{' '}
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
                {t('membership.viewPaymentStatus')}
              </button>
            </div>
          ) : null}
        </div>
      )}

      {/* Membership Plans Grid — strictly 3 columns in ONE horizontal row on mobile, tablet & desktop */}
      {enabledPlans.length === 0 ? (
        <div className="max-w-lg mx-auto bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-8 text-center text-sm text-[var(--theme-text-secondary)]">
          {t('membership.nonePublished')}
        </div>
      ) : (
        <div className={`${gridClass} items-stretch min-w-0`} data-testid="membership-plans-grid">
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
            const cardPriceSubtitle = (
              (language === 'my'
                ? getBurmesePlanText(burmeseContent, plan.id, 'priceSubtitle')
                : undefined) ||
              plan.priceSubtitle ||
              ''
            ).trim();
            const modulesList = plan.allowedModules || [];
            const planName =
              (language === 'my'
                ? getBurmesePlanText(burmeseContent, plan.id, 'name')
                : undefined) || translateCms(plan.name);
            const planTagline =
              (language === 'my'
                ? getBurmesePlanText(burmeseContent, plan.id, 'tagline')
                : undefined) || translateCms(plan.tagline?.trim());
            const planBillingLabel =
              (language === 'my'
                ? getBurmesePlanText(burmeseContent, plan.id, 'billingLabel')
                : undefined) || translateCms(plan.billingLabel?.trim());
            const planDescription =
              (language === 'my'
                ? getBurmesePlanText(burmeseContent, plan.id, 'description')
                : undefined) || translateCms(plan.description);
            const planFeatures =
              (language === 'my'
                ? getBurmesePlanFeatures(burmeseContent, plan.id)
                : undefined) || plan.features.map((f) => translateCms(f));
            const planButtonText =
              (language === 'my'
                ? getBurmesePlanText(burmeseContent, plan.id, 'buttonText')
                : undefined) || translateCms(plan.buttonText);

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
                  borderRadius: `clamp(10px, 1.8vw, ${cardStyles.borderRadius ?? 20}px)`,
                  ['--plan-img-h' as string]: `${rawImgHeight}px`,
                }}
                className={`border h-full p-2 sm:p-3.5 lg:p-8 shadow-md lg:shadow-lg flex flex-col gap-2 sm:gap-3 lg:gap-6 min-w-0 overflow-hidden break-words ${
                  plan.highlighted ? 'ring-1 ring-amber-400/50' : ''
                }`}
              >
                <div className="space-y-1.5 sm:space-y-2.5 lg:space-y-5 min-w-0 flex-1 flex flex-col">
                  {cardImageUrl && !brokenImages[plan.id] && (
                    <div className="w-full flex justify-center overflow-hidden rounded-md sm:rounded-lg lg:rounded-xl shrink-0">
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
                          objectFit: cardStyles.imageFit || 'cover',
                          objectPosition: cardStyles.imagePosition || 'center',
                          borderRadius: `clamp(6px, 1.5vw, ${cardStyles.imageBorderRadius ?? 12}px)`,
                        }}
                        className="block w-full aspect-[16/10] lg:aspect-auto lg:h-[var(--plan-img-h)]"
                      />
                    </div>
                  )}

                  <div
                    className={`space-y-1 sm:space-y-1.5 lg:space-y-2 border-b pb-2 sm:pb-3 lg:pb-5 ${
                      isLightCard ? 'border-[var(--theme-border)]' : 'border-white/15'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1 min-h-[14px] sm:min-h-[18px]">
                      {planBillingLabel || planTagline ? (
                        <span
                          style={{ color: accent }}
                          className={`text-[7.5px] sm:text-[9.5px] lg:text-xs font-semibold uppercase tracking-tight sm:tracking-wide leading-tight truncate min-w-0 ${
                            containsMyanmarScript(planBillingLabel || planTagline)
                              ? 'myanmar-script'
                              : ''
                          }`}
                        >
                          {planBillingLabel || planTagline}
                        </span>
                      ) : (
                        <span />
                      )}
                      {isCurrentActivePlan ? (
                        <span className="px-1 sm:px-2 lg:px-2.5 py-0.5 rounded bg-emerald-500/20 border border-emerald-400/40 text-emerald-600 dark:text-emerald-300 text-[6.5px] sm:text-[8.5px] lg:text-[11px] font-semibold shrink-0 leading-none">
                          {t('membership.badgeActive')}
                        </span>
                      ) : plan.highlighted ? (
                        <span
                          style={{ color: accent }}
                          className="text-[6.5px] sm:text-[8.5px] lg:text-[11px] font-semibold uppercase tracking-tight sm:tracking-wide shrink-0 leading-none hidden sm:inline"
                        >
                          {t('membership.badgePopular')}
                        </span>
                      ) : null}
                    </div>

                    <h2
                      className={`font-display text-[10.5px] sm:text-[13px] lg:text-3xl font-semibold leading-[1.2] break-words line-clamp-2 min-h-[2.4em] sm:min-h-[2.4em] lg:min-h-0 lg:line-clamp-none ${
                        containsMyanmarScript(planName) ? 'myanmar-script' : ''
                      }`}
                    >
                      {planName}
                    </h2>
                    {planTagline && (
                      <p
                        className={`hidden sm:block text-[10px] lg:text-sm opacity-85 leading-snug line-clamp-1 lg:line-clamp-none ${
                          containsMyanmarScript(planTagline) ? 'myanmar-script' : ''
                        }`}
                      >
                        {planTagline}
                      </p>
                    )}
                    {planDescription && (
                      <p
                        className={`hidden sm:block text-[9.5px] lg:text-xs opacity-75 leading-snug lg:leading-relaxed pt-0.5 line-clamp-2 lg:line-clamp-none ${
                          containsMyanmarScript(planDescription) ? 'myanmar-script' : ''
                        }`}
                      >
                        {planDescription}
                      </p>
                    )}

                    <div className="pt-0.5 sm:pt-1.5 lg:pt-3">
                      <div className="text-[11px] sm:text-[15px] lg:text-3xl font-bold font-mono-tabular tracking-tight leading-tight whitespace-nowrap">
                        {Number(plan.priceAmount ?? 0).toLocaleString()}{' '}
                        <span className="text-[7.5px] sm:text-[10px] lg:text-lg font-semibold">
                          {plan.currency || 'MMK'}
                        </span>
                      </div>
                      {cardPriceSubtitle && (
                        <div
                          className={`text-[7.5px] sm:text-[9.5px] lg:text-xs opacity-80 mt-0.5 truncate lg:whitespace-normal ${
                            containsMyanmarScript(translateCms(cardPriceSubtitle))
                              ? 'myanmar-script'
                              : ''
                          }`}
                        >
                          {translateCms(cardPriceSubtitle)}
                        </div>
                      )}
                    </div>
                  </div>

                  {modulesList.length > 0 && (
                    <div className="text-[9px] sm:text-[9.5px] lg:text-xs leading-snug opacity-85 hidden sm:block line-clamp-2 lg:line-clamp-none">
                      <span className="font-semibold uppercase tracking-wider opacity-75">
                        {t('membership.includedSkills')}{' '}
                      </span>
                      <span className="capitalize font-medium">{modulesList.join(', ')}</span>
                    </div>
                  )}

                  <ul className="space-y-1 sm:space-y-1.5 lg:space-y-2.5 text-[8.5px] sm:text-[10px] lg:text-sm flex-1">
                    {planFeatures.map((feat, idx) => (
                      <li
                        key={idx}
                        className={`items-start gap-1 sm:gap-1.5 lg:gap-2.5 leading-tight sm:leading-snug ${
                          idx >= 5
                            ? 'hidden lg:flex'
                            : idx >= 3
                              ? 'hidden sm:flex'
                              : 'flex'
                        }`}
                      >
                        <Check
                          style={{ color: accent }}
                          className="w-2.5 h-2.5 sm:w-3 sm:h-3 lg:w-4 lg:h-4 mt-0.5 shrink-0"
                        />
                        <span
                          className={`min-w-0 break-words line-clamp-2 lg:line-clamp-none ${
                            containsMyanmarScript(feat) ? 'myanmar-script' : ''
                          }`}
                        >
                          {feat}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>

                <div
                  className={`mt-auto pt-2 sm:pt-2.5 lg:pt-4 border-t space-y-1 sm:space-y-1.5 lg:space-y-2.5 ${
                    isLightCard ? 'border-[var(--theme-border)]' : 'border-white/15'
                  }`}
                >
                  {isCurrentActivePlan ? (
                    <div className="min-h-[28px] sm:min-h-[36px] lg:min-h-[46px] px-1.5 sm:px-3 lg:px-4 py-1 sm:py-2 rounded-md sm:rounded-lg lg:rounded-xl bg-emerald-500/15 border border-emerald-400/40 flex items-center justify-center gap-1 sm:gap-2 text-[8.5px] sm:text-[10.5px] lg:text-xs font-semibold text-center leading-tight">
                      <ShieldCheck className="w-3 h-3 sm:w-3.5 sm:h-3.5 lg:w-4 lg:h-4 shrink-0" />
                      <span className="truncate">
                        {hasPermanentLifetime
                          ? t('membership.activeLifetimePill')
                          : expiryText
                            ? t('membership.activeUntilPill', { date: expiryText })
                            : t('membership.currentActivePlan')}
                      </span>
                    </div>
                  ) : coveredByLifetime ? (
                    <div className="min-h-[28px] sm:min-h-[36px] lg:min-h-[46px] px-1.5 sm:px-3 lg:px-4 py-1 sm:py-2 rounded-md sm:rounded-lg lg:rounded-xl border border-current/20 flex items-center justify-center text-[8.5px] sm:text-[10.5px] lg:text-xs font-medium opacity-75 text-center leading-tight">
                      <span className="truncate">{t('membership.includedInLifetime')}</span>
                    </div>
                  ) : isPendingForThisPlan ? (
                    <button
                      type="button"
                      onClick={() => openPaymentModal(plan)}
                      className="w-full min-h-[28px] sm:min-h-[36px] lg:min-h-[46px] py-1 sm:py-2 px-1.5 sm:px-3 lg:px-4 rounded-md sm:rounded-lg lg:rounded-xl border border-amber-400/50 bg-amber-500/15 text-[8.5px] sm:text-[10.5px] lg:text-xs font-semibold hover:opacity-90 transition-opacity leading-tight truncate"
                    >
                      {t('membership.pendingViewDetails')}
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
                      className={`w-full min-h-[28px] sm:min-h-[36px] lg:min-h-[46px] py-1 sm:py-2 lg:py-3 px-1.5 sm:px-3 lg:px-5 rounded-md sm:rounded-lg lg:rounded-xl text-[8.5px] sm:text-[10.5px] lg:text-sm font-semibold transition-opacity hover:opacity-95 disabled:opacity-55 leading-tight truncate ${
                        containsMyanmarScript(planButtonText) ? 'myanmar-script' : ''
                      }`}
                    >
                      {pendingRequest
                        ? t('membership.verificationPending')
                        : hasLessonAccess
                          ? t('membership.upgradeTo', { plan: planName })
                          : planButtonText || t('membership.choosePlan', { plan: planName })}
                    </button>
                  )}

                  <p className="text-[8px] sm:text-[9.5px] lg:text-[11px] text-center opacity-70 leading-tight hidden sm:block truncate">
                    {planBillingLabel
                      ? `${planBillingLabel} · ${t('membership.verifiedActivationOnly')}`
                      : t('membership.verifiedActivationOnly')}
                  </p>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {!firebaseUser && (
        <div className="text-center text-xs text-[var(--theme-text-secondary)] px-2">
          {t('membership.haveAccount')}{' '}
          <button
            type="button"
            onClick={() => setAuthModalOpen(true)}
            className="underline font-semibold text-[var(--theme-text-primary)] hover:opacity-80"
          >
            {t('membership.signInFirst')}
          </button>{' '}
          {t('membership.signInFirstSuffix')}
        </div>
      )}

      {/* Clear Billing Safeguards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 sm:gap-6 px-1">
        <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-xl p-4 sm:p-5 space-y-1.5 min-w-0">
          <div className="text-sm font-semibold text-[var(--theme-text-primary)]">
            {t('membership.safeguard1Title')}
          </div>
          <p className="text-xs sm:text-sm text-[var(--theme-text-secondary)] leading-relaxed">
            {t('membership.safeguard1Desc')}
          </p>
        </div>
        <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-xl p-4 sm:p-5 space-y-1.5 min-w-0">
          <div className="text-sm font-semibold text-[var(--theme-text-primary)]">
            {t('membership.safeguard2Title')}
          </div>
          <p className="text-xs sm:text-sm text-[var(--theme-text-secondary)] leading-relaxed">
            {t('membership.safeguard2Desc')}
          </p>
        </div>
        <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-xl p-4 sm:p-5 space-y-1.5 min-w-0">
          <div className="text-sm font-semibold text-[var(--theme-text-primary)]">
            {t('membership.safeguard3Title')}
          </div>
          <p className="text-xs sm:text-sm text-[var(--theme-text-secondary)] leading-relaxed">
            {t('membership.safeguard3Desc')}
          </p>
        </div>
      </div>
    </main>
  );
}
