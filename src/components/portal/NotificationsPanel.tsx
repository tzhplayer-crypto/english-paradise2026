import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Bell,
  BookOpen,
  CalendarClock,
  CheckCheck,
  FileText,
  MailOpen,
  Megaphone,
} from 'lucide-react';
import { timestampToMillis, useApp } from '../../context/AppContext';
import { resolveNavTarget } from '../Navbar';
import { PushNotificationSettings } from '../PushNotificationSettings';
import type { NotificationType } from '../../types';

const TYPE_META: Record<NotificationType, { label: string; icon: typeof Bell }> = {
  lesson: { label: 'New Lesson', icon: BookOpen },
  material: { label: 'Learning Material', icon: FileText },
  expiry: { label: 'Membership Expiry', icon: CalendarClock },
  announcement: { label: 'Announcement', icon: Megaphone },
};

export function NotificationsPanel() {
  const {
    userProfile,
    membershipStatus,
    hasLessonAccess,
    notifications,
    notificationReads,
    unreadNotificationsCount,
    markNotificationRead,
    markAllNotificationsRead,
    navigate,
  } = useApp();

  const [filter, setFilter] = useState<'all' | 'unread' | NotificationType>('all');
  const [updatingId, setUpdatingId] = useState<string | null>(null);

  const readMap = useMemo(
    () => new Map(notificationReads.map((r) => [r.notificationId, r])),
    [notificationReads]
  );

  // Check real membership expiry date if user has a finite expiry configured
  const expiryReminderInfo = useMemo(() => {
    if (!userProfile?.membershipExpiresAt) return null;
    const expMs = Date.parse(userProfile.membershipExpiresAt);
    if (Number.isNaN(expMs)) return null;
    const daysLeft = Math.ceil((expMs - Date.now()) / (1000 * 60 * 60 * 24));
    if (daysLeft > 14) return null;
    return {
      expired: daysLeft <= 0,
      daysLeft,
      formattedDate: new Date(expMs).toLocaleDateString(undefined, {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
      }),
    };
  }, [userProfile?.membershipExpiresAt]);

  const filteredNotifications = useMemo(() => {
    return notifications.filter((item) => {
      const isRead = readMap.get(item.id)?.isRead === true;
      if (filter === 'unread') return !isRead;
      if (filter !== 'all') return item.type === filter;
      return true;
    });
  }, [filter, notifications, readMap]);

  const handleToggleRead = async (notificationId: string, nextRead: boolean) => {
    setUpdatingId(notificationId);
    try {
      await markNotificationRead(notificationId, nextRead);
    } finally {
      setUpdatingId(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Membership Expiry Reminder Banner (when finite expiry applies) or Lifetime confirmation */}
      {expiryReminderInfo ? (
        <div
          className={`rounded-2xl border p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 ${
            expiryReminderInfo.expired
              ? 'bg-rose-50 dark:bg-rose-950/45 border-rose-200 dark:border-rose-800/70 text-rose-950 dark:text-rose-100'
              : 'bg-amber-50 dark:bg-amber-950/45 border-amber-200 dark:border-amber-800/70 text-amber-950 dark:text-amber-100'
          }`}
        >
          <div className="flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
            <div className="space-y-0.5">
              <div className="text-sm font-semibold">
                {expiryReminderInfo.expired
                  ? 'Membership Expired'
                  : `Membership Expiry Reminder · ${expiryReminderInfo.daysLeft} days left`}
              </div>
              <p className="text-xs leading-relaxed">
                Scheduled expiry date: <span className="font-mono-tabular font-semibold">{expiryReminderInfo.formattedDate}</span>. Upgrade to the 10,000 MMK Lifetime Membership for uninterrupted permanent access.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => navigate({ name: 'membership' })}
            className="min-h-[40px] px-4 py-2 bg-[var(--theme-button-bg)] text-[var(--theme-button-text)] text-xs font-semibold rounded-lg shrink-0"
          >
            View Lifetime Plan
          </button>
        </div>
      ) : (
        (hasLessonAccess || membershipStatus === 'approved') && (
          <div className="rounded-xl border border-[var(--theme-border)] bg-[var(--theme-card-bg)] px-4 py-3 text-xs text-[var(--theme-text-secondary)] flex flex-wrap items-center justify-between gap-2">
            <span>
              Membership Status: <strong className="text-[var(--theme-text-primary)]">Lifetime Access Active</strong> · No expiration reminders required.
            </span>
          </div>
        )
      )}

      {/* Web Push Opt-In & Category Preferences */}
      <PushNotificationSettings />

      {/* Header & Controls */}
      <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-5 sm:p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-[var(--theme-border)] pb-4">
          <div>
            <h2 className="text-lg font-semibold text-[var(--theme-text-primary)]">Notification Center</h2>
            <p className="text-xs text-[var(--theme-text-secondary)] font-mono-tabular mt-0.5">
              {unreadNotificationsCount} unread · {notifications.length} total in history
            </p>
          </div>
          {unreadNotificationsCount > 0 && (
            <button
              type="button"
              onClick={() => markAllNotificationsRead()}
              className="min-h-[40px] px-4 py-2 border border-[var(--theme-border)] hover:bg-[var(--theme-hover-bg)] text-xs font-semibold text-[var(--theme-text-primary)] rounded-lg inline-flex items-center gap-2 shrink-0 transition-colors"
            >
              <CheckCheck className="w-4 h-4" />
              <span>Mark All as Read</span>
            </button>
          )}
        </div>

        {/* Filter Bar */}
        <div className="flex flex-wrap gap-1.5 p-1 bg-[var(--theme-hover-bg)] rounded-lg">
          {(
            [
              { id: 'all', label: 'All' },
              { id: 'unread', label: `Unread (${unreadNotificationsCount})` },
              { id: 'lesson', label: 'New Lessons' },
              { id: 'material', label: 'Materials' },
              { id: 'expiry', label: 'Membership Reminders' },
              { id: 'announcement', label: 'Announcements' },
            ] as const
          ).map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setFilter(f.id)}
              className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap transition-colors ${
                filter === f.id
                  ? 'bg-[var(--theme-card-bg)] text-[var(--theme-text-primary)] shadow-xs'
                  : 'text-[var(--theme-text-secondary)] hover:text-[var(--theme-text-primary)]'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>

        {/* Notification List */}
        {filteredNotifications.length === 0 ? (
          <div className="py-10 text-center space-y-2 text-sm text-[var(--theme-text-secondary)]">
            <Bell className="w-6 h-6 mx-auto opacity-60" />
            <p>
              {filter === 'unread'
                ? 'You are all caught up — no unread notifications.'
                : 'No notifications in your history yet.'}
            </p>
          </div>
        ) : (
          <div className="divide-y divide-[var(--theme-border)]">
            {filteredNotifications.map((item) => {
              const readState = readMap.get(item.id);
              const isRead = readState?.isRead === true;
              const meta = TYPE_META[item.type] || TYPE_META.announcement;
              const Icon = meta.icon;
              const createdMs = timestampToMillis(item.createdAt);
              const dateLabel =
                createdMs > 0
                  ? new Date(createdMs).toLocaleString(undefined, {
                      month: 'short',
                      day: 'numeric',
                      hour: '2-digit',
                      minute: '2-digit',
                    })
                  : '';

              return (
                <article
                  key={item.id}
                  className={`py-4 px-3 -mx-3 rounded-xl transition-colors ${
                    isRead ? 'bg-transparent' : 'bg-[var(--theme-hover-bg)]/60'
                  }`}
                >
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                    <div className="flex items-start gap-3 min-w-0 flex-1">
                      <div
                        className={`w-9 h-9 rounded-lg border flex items-center justify-center shrink-0 mt-0.5 ${
                          isRead
                            ? 'bg-[var(--theme-hover-bg)] border-[var(--theme-border)] text-[var(--theme-text-secondary)]'
                            : 'bg-[var(--theme-button-bg)] border-[var(--theme-button-bg)] text-[var(--theme-button-text)]'
                        }`}
                      >
                        <Icon className="w-4 h-4" />
                      </div>
                      <div className="space-y-1 min-w-0 flex-1">
                        <div className="text-xs text-[var(--theme-text-secondary)] flex flex-wrap items-center gap-x-2 gap-y-0.5">
                          <span className="font-semibold text-[var(--theme-accent)]">{meta.label}</span>
                          <span aria-hidden="true">·</span>
                          <span>{isRead ? 'Read' : 'Unread'}</span>
                          {item.targetType === 'user' && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>Personal</span>
                            </>
                          )}
                          {dateLabel && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono-tabular">{dateLabel}</span>
                            </>
                          )}
                        </div>
                        <h3
                          className={`text-sm font-semibold break-words ${
                            isRead ? 'text-[var(--theme-text-secondary)]' : 'text-[var(--theme-text-primary)]'
                          }`}
                        >
                          {item.title}
                        </h3>
                        <p className="text-sm text-[var(--theme-text-secondary)] leading-relaxed whitespace-pre-line break-words">
                          {item.message}
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0 pl-12 sm:pl-0">
                      {item.actionRoute && (
                        <button
                          type="button"
                          onClick={async () => {
                            if (!isRead) await handleToggleRead(item.id, true);
                            resolveNavTarget(item.actionRoute!, navigate);
                          }}
                          className="min-h-[36px] px-3 py-1.5 rounded-lg bg-[var(--theme-button-bg)] hover:opacity-90 text-[var(--theme-button-text)] text-xs font-semibold inline-flex items-center gap-1 transition-opacity"
                        >
                          <span>Open</span>
                          <ArrowRight className="w-3.5 h-3.5" />
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={updatingId === item.id}
                        onClick={() => handleToggleRead(item.id, !isRead)}
                        className="min-h-[36px] px-3 py-1.5 rounded-lg border border-[var(--theme-border)] hover:bg-[var(--theme-hover-bg)] text-xs font-medium text-[var(--theme-text-primary)] inline-flex items-center gap-1.5 transition-colors"
                      >
                        <MailOpen className="w-3.5 h-3.5" />
                        <span>{isRead ? 'Mark Unread' : 'Mark Read'}</span>
                      </button>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
