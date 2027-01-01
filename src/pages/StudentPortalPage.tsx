import { useEffect, useState } from 'react';
import {
  Bell,
  Bookmark,
  Clock,
  LineChart,
  Lock,
  PenTool,
  Shield,
  User,
  XCircle,
} from 'lucide-react';
import { timestampToMillis, useApp } from '../context/AppContext';
import { useLanguage } from '../context/LanguageContext';
import { sanitizeDisplayUrl } from '../utils/mediaUpload';
import { LearningProgressPanel } from '../components/portal/LearningProgressPanel';
import { WritingAssignmentsPanel } from '../components/portal/WritingAssignmentsPanel';
import { SavedLessonsPanel } from '../components/portal/SavedLessonsPanel';
import { NotificationsPanel } from '../components/portal/NotificationsPanel';
import { StudentProfilePanel } from '../components/portal/StudentProfilePanel';
import { SponsoredAdSlot } from '../components/ads/SponsoredAdSlot';

type PortalTab = 'progress' | 'writing' | 'saved' | 'notifications' | 'profile';

export function StudentPortalPage({ initialTab }: { initialTab?: PortalTab }) {
  const {
    firebaseUser,
    userProfile,
    isAdmin,
    membershipStatus,
    hasLessonAccess,
    isMembershipExpired,
    membershipPlans,
    myPurchaseRequests,
    savedMaterials,
    unreadNotificationsCount,
    navigate,
    setAuthModalOpen,
    openPaymentModal,
  } = useApp();
  const { t, translateCms } = useLanguage();

  const [tab, setTab] = useState<PortalTab>(initialTab || 'progress');

  useEffect(() => {
    if (initialTab) {
      setTab(initialTab);
    }
  }, [initialTab]);

  if (!firebaseUser || !userProfile) {
    return (
      <main className="max-w-[720px] mx-auto px-4 sm:px-6 py-14 sm:py-20 text-center space-y-4">
        <h1 className="font-display text-2xl sm:text-3xl font-semibold text-[var(--theme-text-primary)]">
          {t('portal.title')}
        </h1>
        <p className="text-sm text-[var(--theme-text-secondary)]">
          {t('portal.signInDesc')}
        </p>
        <button
          type="button"
          onClick={() => setAuthModalOpen(true)}
          className="min-h-[44px] px-5 py-2.5 bg-[var(--theme-button-bg)] text-[var(--theme-button-text)] text-sm font-semibold rounded-lg hover:opacity-90 transition-opacity"
        >
          {t('portal.signInBtn')}
        </button>
      </main>
    );
  }

  const isActive = hasLessonAccess && !isMembershipExpired;
  const isPermanentLifetime = Boolean(
    isActive && (userProfile.lifetimeAccess || !userProfile.membershipExpiresAt)
  );
  const expiryMs = timestampToMillis(userProfile.membershipExpiresAt);
  const expiryLabel =
    expiryMs > 0
      ? new Date(expiryMs).toLocaleDateString(undefined, {
          year: 'numeric',
          month: 'short',
          day: 'numeric',
        })
      : '';
  const latestRejected = myPurchaseRequests.find((r) => r.status === 'rejected');
  const highlightedPlan =
    membershipPlans.find((p) => p.isPublished !== false && p.highlighted) ||
    membershipPlans.find((p) => p.isPublished !== false) ||
    membershipPlans[0];
  const safeAvatar = sanitizeDisplayUrl(userProfile.photoURL);
  const initials = (userProfile.displayName || userProfile.email || 'S')
    .trim()
    .slice(0, 2)
    .toUpperCase();

  const portalTabs: {
    id: PortalTab;
    label: string;
    icon: typeof LineChart;
    badge?: number;
  }[] = [
    { id: 'progress', label: t('portal.tabProgress'), icon: LineChart },
    { id: 'writing', label: t('portal.tabWriting'), icon: PenTool },
    { id: 'saved', label: t('portal.tabSaved'), icon: Bookmark, badge: savedMaterials.length || undefined },
    {
      id: 'notifications',
      label: t('portal.tabNotifications'),
      icon: Bell,
      badge: unreadNotificationsCount > 0 ? unreadNotificationsCount : undefined,
    },
    { id: 'profile', label: t('portal.tabProfile'), icon: User },
  ];

  const handleSelectTab = (nextTab: PortalTab) => {
    setTab(nextTab);
    navigate({ name: 'portal', tab: nextTab });
  };

  return (
    <main className="max-w-[1200px] mx-auto px-4 sm:px-6 py-8 sm:py-12 space-y-6 sm:space-y-8 min-w-0">
      {/* Header */}
      <div className="border-b border-[var(--theme-border)] pb-6 flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div className="flex items-start sm:items-center gap-4 min-w-0">
          {safeAvatar ? (
            <img
              src={safeAvatar}
              alt={userProfile.displayName}
              referrerPolicy="no-referrer"
              className="w-14 h-14 rounded-2xl object-cover border border-[var(--theme-border)] bg-[var(--theme-hover-bg)] shrink-0"
            />
          ) : (
            <div className="w-14 h-14 rounded-2xl bg-[var(--theme-button-bg)] text-[var(--theme-button-text)] flex items-center justify-center font-display text-lg font-bold shrink-0">
              {initials}
            </div>
          )}

          <div className="min-w-0 break-words">
            <p className="text-xs font-semibold text-[var(--theme-accent)] mb-0.5">{t('portal.badge')}</p>
            <h1 className="font-display text-[clamp(1.5rem,4vw,2.1rem)] leading-tight font-semibold text-[var(--theme-text-primary)] truncate">
              {t('portal.welcome', { name: userProfile.displayName })}
            </h1>
            <p className="text-xs sm:text-sm text-[var(--theme-text-secondary)] mt-1">
              {t('portal.levelLabel')}{' '}
              <span className="font-semibold text-[var(--theme-text-primary)]">
                {userProfile.currentLevel || 'Beginner'}
              </span>
              {' · '}{t('portal.membershipLabel')}{' '}
              <span className="font-semibold text-[var(--theme-text-primary)]">
                {isActive
                  ? `${t('portal.statusApproved')} · ${translateCms(userProfile.activePlanName || 'Active Plan')}${
                      isPermanentLifetime
                        ? ` (${t('portal.statusLifetime')})`
                        : expiryLabel
                          ? ` (${t('portal.statusUntil', { date: expiryLabel })})`
                          : ''
                    }`
                  : isMembershipExpired
                    ? t('portal.statusExpired')
                    : membershipStatus === 'pending'
                      ? t('portal.statusPending')
                      : membershipStatus === 'rejected'
                        ? t('portal.statusRejected')
                        : t('portal.statusInactive')}
              </span>
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          {isAdmin && (
            <button
              type="button"
              onClick={() => navigate({ name: 'admin' })}
              className="min-h-[44px] px-4 py-2.5 bg-[#0F2342] hover:bg-[#19355F] text-white text-xs font-semibold rounded-lg whitespace-nowrap inline-flex items-center gap-1.5 transition-colors"
            >
              <Shield className="w-3.5 h-3.5 shrink-0" />
              <span>{t('nav.adminDashboard')}</span>
            </button>
          )}
          {!isPermanentLifetime && membershipStatus !== 'pending' && (
            <button
              type="button"
              onClick={() => navigate({ name: 'membership' })}
              className="min-h-[44px] px-4 py-2.5 bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold rounded-lg whitespace-nowrap"
            >
              {isActive ? t('portal.upgradeBtn') : t('portal.viewMembershipBtn')}
            </button>
          )}
          <button
            type="button"
            onClick={() => navigate({ name: 'level-test' })}
            className="min-h-[44px] px-4 py-2.5 bg-[var(--theme-button-bg)] hover:opacity-90 text-[var(--theme-button-text)] text-xs font-semibold rounded-lg whitespace-nowrap transition-opacity"
          >
            {t('levelTest.retake')}
          </button>
        </div>
      </div>

      {/* Student Portal Sub-Navigation */}
      <nav aria-label={t('portal.sectionsAriaLabel')} className="flex flex-wrap gap-1.5 p-1.5 bg-[var(--theme-hover-bg)] border border-[var(--theme-border)] rounded-xl">
        {portalTabs.map((item) => {
          const Icon = item.icon;
          const isTabActive = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => handleSelectTab(item.id)}
              className={`min-h-[42px] px-3.5 sm:px-4 py-2 rounded-lg text-xs sm:text-sm font-semibold inline-flex items-center gap-2 transition-colors whitespace-nowrap ${
                isTabActive
                  ? 'bg-[var(--theme-card-bg)] text-[var(--theme-text-primary)] shadow-xs'
                  : 'text-[var(--theme-text-secondary)] hover:text-[var(--theme-text-primary)]'
              }`}
            >
              <Icon className="w-4 h-4 shrink-0" />
              <span>{item.label}</span>
              {item.badge !== undefined && (
                <span
                  className={`font-mono-tabular text-[11px] font-bold ${
                    isTabActive
                      ? 'text-[var(--theme-accent)]'
                      : item.id === 'notifications'
                        ? 'text-amber-700 dark:text-amber-400'
                        : 'text-[var(--theme-text-secondary)]'
                  }`}
                >
                  ({item.badge})
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {/* Membership Status Banner */}
      {!isActive && (
        <section
          className={`rounded-2xl border p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4 ${
            membershipStatus === 'pending'
              ? 'bg-amber-50 dark:bg-amber-950/45 border-amber-200 dark:border-amber-800/70 text-amber-950 dark:text-amber-100'
              : membershipStatus === 'rejected' || isMembershipExpired
                ? 'bg-rose-50 dark:bg-rose-950/45 border-rose-200 dark:border-rose-800/70 text-rose-950 dark:text-rose-100'
                : 'bg-[var(--theme-card-bg)] border-[var(--theme-border)] text-[var(--theme-text-primary)]'
          }`}
        >
          <div className="flex items-start gap-3">
            {membershipStatus === 'pending' ? (
              <Clock className="w-5 h-5 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
            ) : membershipStatus === 'rejected' || isMembershipExpired ? (
              <XCircle className="w-5 h-5 text-rose-700 dark:text-rose-400 shrink-0 mt-0.5" />
            ) : (
              <Lock className="w-5 h-5 text-[var(--theme-text-primary)] shrink-0 mt-0.5" />
            )}
            <div className="space-y-1">
              <h2 className="text-base font-semibold">
                {membershipStatus === 'pending'
                  ? t('portal.bannerPendingTitle')
                  : isMembershipExpired
                    ? t('portal.bannerExpiredTitle', {
                        plan: translateCms(userProfile.activePlanName || 'Membership'),
                      })
                    : membershipStatus === 'rejected'
                      ? t('portal.bannerRejectedTitle')
                      : t('portal.bannerInactiveTitle')}
              </h2>
              <p className="text-xs leading-relaxed opacity-90">
                {membershipStatus === 'pending'
                  ? t('portal.bannerPendingDesc')
                  : isMembershipExpired
                    ? t('portal.bannerExpiredDesc')
                    : membershipStatus === 'rejected'
                      ? t('portal.bannerRejectedDesc', {
                          reason: latestRejected?.rejectionReason
                            ? t('payment.reasonPrefix', { reason: latestRejected.rejectionReason })
                            : '',
                        })
                      : t('portal.bannerInactiveDesc')}
              </p>
            </div>
          </div>
          {membershipStatus !== 'pending' && (
            <button
              type="button"
              onClick={() =>
                membershipStatus === 'rejected' && highlightedPlan
                  ? openPaymentModal(highlightedPlan)
                  : navigate({ name: 'membership' })
              }
              className="min-h-[42px] px-4 py-2 bg-[var(--theme-button-bg)] hover:opacity-90 text-[var(--theme-button-text)] text-xs font-semibold rounded-lg shrink-0 transition-opacity"
            >
              {membershipStatus === 'rejected'
                ? t('portal.resubmitPaymentBtn')
                : isMembershipExpired
                  ? t('portal.renewUpgradeBtn')
                  : t('portal.viewPlansBtn')}
            </button>
          )}
        </section>
      )}

      {/* Sponsored Learning Dashboard Banner (collapses cleanly when no eligible ad exists) */}
      <SponsoredAdSlot placement="learning_dashboard_banner" maxAds={1} />

      {/* Active Student Portal Section */}
      {tab === 'progress' && <LearningProgressPanel />}
      {tab === 'writing' && <WritingAssignmentsPanel />}
      {tab === 'saved' && <SavedLessonsPanel />}
      {tab === 'notifications' && <NotificationsPanel />}
      {tab === 'profile' && <StudentProfilePanel />}
    </main>
  );
}
