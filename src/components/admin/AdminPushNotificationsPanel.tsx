import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  CalendarClock,
  CheckCircle2,
  Edit3,
  RefreshCw,
  Send,
  Trash2,
  XCircle,
} from 'lucide-react';
import { timestampToMillis, useApp } from '../../context/AppContext';
import { useLanguage } from '../../context/LanguageContext';
import { getPageDestinations } from '../../utils/pageRegistry';
import {
  cancelAdminPushCampaign,
  createAdminPushCampaign,
  deleteAdminPushCampaign,
  fetchAdminPushCampaigns,
  fetchAdminPushStatus,
  PUSH_CATEGORIES,
  sendAdminPushCampaignNow,
  sendAdminSelfTestPush,
  updateAdminPushCampaign,
} from '../../utils/webPushClient';
import type {
  AdminPushStatus,
  PushCampaign,
  PushCampaignTargetAudience,
  PushMembershipGroup,
  PushNotificationCategory,
  UserProfile,
} from '../../types';

interface AdminPushNotificationsPanelProps {
  users: UserProfile[];
  onToast: (message: string, tone?: 'success' | 'error') => void;
}

// Destination options are sourced dynamically from sitePages via getPageDestinations().

const STATUS_STYLES: Record<string, string> = {
  draft: 'bg-slate-100 text-slate-700 border-slate-300 dark:bg-slate-800 dark:text-slate-200 dark:border-slate-700',
  scheduled: 'bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950/60 dark:text-blue-200 dark:border-blue-800',
  sending: 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/60 dark:text-amber-200 dark:border-amber-800',
  sent: 'bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-200 dark:border-emerald-800',
  partially_sent: 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/60 dark:text-amber-200 dark:border-amber-800',
  failed: 'bg-rose-50 text-rose-800 border-rose-200 dark:bg-rose-950/60 dark:text-rose-200 dark:border-rose-800',
  cancelled: 'bg-slate-100 text-slate-500 border-slate-300 dark:bg-slate-800 dark:text-slate-400 dark:border-slate-700',
};

function toLocalDatetimeInputValue(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function AdminPushNotificationsPanel({
  users,
  onToast,
}: AdminPushNotificationsPanelProps) {
  const { t } = useLanguage();
  const { sitePages } = useApp();
  const destinationOptions = useMemo(
    () => getPageDestinations(sitePages, { includePortalRoutes: true }),
    [sitePages]
  );
  const [status, setStatus] = useState<AdminPushStatus | null>(null);
  const [campaigns, setCampaigns] = useState<PushCampaign[]>([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [testingSelf, setTestingSelf] = useState(false);
  const [busyCampaignId, setBusyCampaignId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [userSearch, setUserSearch] = useState('');

  // Composer form
  const [title, setTitle] = useState('');
  const [message, setMessage] = useState('');
  const [category, setCategory] = useState<PushNotificationCategory>('new_lesson');
  const [destinationUrl, setDestinationUrl] = useState('/');
  const [targetAudience, setTargetAudience] =
    useState<PushCampaignTargetAudience>('all_opted_in');
  const [targetMembershipGroup, setTargetMembershipGroup] =
    useState<PushMembershipGroup>('approved');
  const [targetUserIds, setTargetUserIds] = useState<string[]>([]);
  const [scheduleInput, setScheduleInput] = useState('');
  const [formError, setFormError] = useState('');

  const loadData = async () => {
    setLoading(true);
    try {
      const [statusRes, listRes] = await Promise.all([
        fetchAdminPushStatus(),
        fetchAdminPushCampaigns(),
      ]);
      setStatus(statusRes || null);
      setCampaigns(Array.isArray(listRes) ? listRes : []);
    } catch (err) {
      onToast(
        err instanceof Error ? err.message : 'Unable to load Web Push management data.',
        'error'
      );
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const filteredUsers = useMemo(() => {
    const q = userSearch.trim().toLowerCase();
    if (!q) return users.slice(0, 60);
    return users
      .filter(
        (u) =>
          (u.displayName || '').toLowerCase().includes(q) ||
          (u.email || '').toLowerCase().includes(q) ||
          u.uid.toLowerCase().includes(q)
      )
      .slice(0, 60);
  }, [users, userSearch]);

  const resetForm = () => {
    setEditingId(null);
    setTitle('');
    setMessage('');
    setCategory('new_lesson');
    setDestinationUrl('/');
    setTargetAudience('all_opted_in');
    setTargetMembershipGroup('approved');
    setTargetUserIds([]);
    setScheduleInput('');
    setFormError('');
  };

  const loadIntoEditor = (c: PushCampaign) => {
    setEditingId(c.id);
    setTitle(c.title);
    setMessage(c.message);
    setCategory(c.category);
    setDestinationUrl(c.destinationUrl || '/');
    setTargetAudience(c.targetAudience);
    setTargetMembershipGroup(c.targetMembershipGroup || 'all');
    setTargetUserIds(c.targetUserIds || []);
    setScheduleInput(toLocalDatetimeInputValue(c.scheduledAt));
    setFormError('');
  };

  const validateClientForm = (mode: 'draft' | 'scheduled' | 'send_now'): string | null => {
    const t = title.trim();
    const m = message.trim();
    const u = destinationUrl.trim();
    if (!t || t.length > 80) return 'Title must be between 1 and 80 characters.';
    if (!m || m.length > 240) return 'Message must be between 1 and 240 characters.';
    if (!u.startsWith('/') || u.startsWith('//') || u.includes('\\')) {
      return 'Destination URL must be a relative English Paradise path starting with /.';
    }
    if (targetAudience === 'specific_users' && targetUserIds.length === 0) {
      return 'Select at least one recipient user.';
    }
    if (mode === 'scheduled') {
      if (!scheduleInput) return 'Pick a future date and time to schedule this notification.';
      const ms = new Date(scheduleInput).getTime();
      if (Number.isNaN(ms) || ms < Date.now() + 30_000) {
        return 'Scheduled time must be at least 1 minute in the future.';
      }
    }
    return null;
  };

  const handleSubmit = async (mode: 'draft' | 'scheduled' | 'send_now') => {
    const errText = validateClientForm(mode);
    if (errText) {
      setFormError(errText);
      return;
    }

    setSubmitting(true);
    setFormError('');
    try {
      const scheduledAtIso =
        mode === 'scheduled' && scheduleInput
          ? new Date(scheduleInput).toISOString()
          : undefined;

      const payload = {
        title: title.trim(),
        message: message.trim(),
        category,
        destinationUrl: destinationUrl.trim(),
        targetAudience,
        targetUserIds: targetAudience === 'specific_users' ? targetUserIds : undefined,
        targetMembershipGroup:
          targetAudience === 'membership_group' ? targetMembershipGroup : undefined,
        scheduledAt: scheduledAtIso,
      };

      if (editingId) {
        await updateAdminPushCampaign(editingId, {
          ...payload,
          mode: mode === 'scheduled' ? 'scheduled' : 'draft',
        });
        if (mode === 'send_now') {
          const sendRes = await sendAdminPushCampaignNow(editingId);
          onToast(
            sendRes.vapidMissing
              ? 'Saved campaign, but VAPID secrets must be configured before delivery.'
              : `Notification sent: ${sendRes.stats.sentCount} delivered, ${sendRes.stats.failedCount} failed, ${sendRes.stats.skippedPreferenceCount} skipped by preference.`,
            sendRes.vapidMissing ? 'error' : 'success'
          );
        } else {
          onToast(
            mode === 'scheduled' ? 'Scheduled notification updated.' : 'Draft updated.',
            'success'
          );
        }
      } else {
        const res = await createAdminPushCampaign({ ...payload, mode });
        if (mode === 'send_now') {
          onToast(
            res.vapidMissing
              ? 'Campaign saved as failed because VAPID secrets are not yet configured.'
              : `Sent: ${res.stats?.sentCount ?? 0} delivered, ${res.stats?.failedCount ?? 0} failed, ${res.stats?.skippedPreferenceCount ?? 0} skipped.`,
            res.vapidMissing ? 'error' : 'success'
          );
        } else if (mode === 'scheduled') {
          onToast('Notification scheduled for backend Cron delivery.', 'success');
        } else {
          onToast('Draft notification saved.', 'success');
        }
      }

      resetForm();
      await loadData();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to save campaign.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSendExisting = async (id: string) => {
    setBusyCampaignId(id);
    try {
      const res = await sendAdminPushCampaignNow(id);
      onToast(
        res.vapidMissing
          ? 'Configure VAPID secrets on the API Worker before sending.'
          : `Sent: ${res.stats.sentCount} delivered, ${res.stats.failedCount} failed, ${res.stats.expiredCleanedCount} expired removed.`,
        res.vapidMissing ? 'error' : 'success'
      );
      await loadData();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Send failed.', 'error');
    } finally {
      setBusyCampaignId(null);
    }
  };

  const handleCancel = async (id: string) => {
    setBusyCampaignId(id);
    try {
      await cancelAdminPushCampaign(id);
      onToast('Scheduled notification cancelled.', 'success');
      if (editingId === id) resetForm();
      await loadData();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Cancel failed.', 'error');
    } finally {
      setBusyCampaignId(null);
    }
  };

  const handleDelete = async (id: string) => {
    setBusyCampaignId(id);
    try {
      await deleteAdminPushCampaign(id);
      onToast('Notification campaign deleted.', 'success');
      if (editingId === id) resetForm();
      await loadData();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Delete failed.', 'error');
    } finally {
      setBusyCampaignId(null);
    }
  };

  const handleSelfTest = async () => {
    setTestingSelf(true);
    try {
      const res = await sendAdminSelfTestPush();
      if (res.ok) {
        onToast(`Test push delivered to ${res.sent || 1} of your device(s).`, 'success');
      } else {
        onToast(res.error || 'Test push could not be delivered.', 'error');
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Test push failed.', 'error');
    } finally {
      setTestingSelf(false);
    }
  };

  const toggleUserSelection = (uid: string) => {
    setTargetUserIds((prev) =>
      prev.includes(uid) ? prev.filter((id) => id !== uid) : [...prev, uid]
    );
  };

  const activeCategoryLabel =
    PUSH_CATEGORIES.find((c) => c.id === category)?.label || category;

  return (
    <div className="space-y-6">
      {/* Top Status Row */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-5 space-y-1">
          <div className="text-xs font-medium text-[var(--theme-text-secondary)]">
            {t('admin.push.statusLabel')}
          </div>
          <div className="flex items-center gap-2 text-base font-semibold text-[var(--theme-text-primary)]">
            {status?.configured ? (
              <>
                <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                <span>{t('admin.push.vapidReady')}</span>
              </>
            ) : (
              <>
                <AlertTriangle className="w-4 h-4 text-amber-600" />
                <span>
                  {loading
                    ? t('admin.push.checking')
                    : status && (status.missingSecrets?.length || 0) === 0 && (status.invalidConfig?.length || 0) > 0
                      ? t('admin.push.configInvalid')
                      : t('admin.push.secretsRequired')}
                </span>
              </>
            )}
          </div>
          <div className="text-xs text-[var(--theme-text-secondary)]">
            Cron scheduler:{' '}
            {status?.cronServiceAccountConfigured ? 'Ready' : 'Needs FIREBASE_SERVICE_ACCOUNT_JSON'}
          </div>
        </div>

        <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-5 space-y-1">
          <div className="text-xs font-medium text-[var(--theme-text-secondary)]">
            {t('admin.push.activeDevices')}
          </div>
          <div className="text-2xl font-bold font-mono-tabular text-[var(--theme-text-primary)]">
            {status ? status.activeSubscriptions : '—'}
          </div>
          <div className="text-xs text-[var(--theme-text-secondary)] font-mono-tabular">
            {status ? `${status.uniqueSubscribers} unique student/admin account(s)` : ''}
          </div>
        </div>

        <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-5 flex flex-col justify-between gap-3">
          <div className="text-xs font-medium text-[var(--theme-text-secondary)]">
            {t('admin.push.quickActions')}
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={testingSelf || !status?.configured}
              onClick={handleSelfTest}
              className="min-h-[38px] px-3.5 py-2 rounded-lg bg-[var(--theme-button-bg)] text-[var(--theme-button-text)] text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
            >
              <Bell className="w-3.5 h-3.5" />
              <span>{testingSelf ? t('common.sending') : t('admin.push.testMyDevice')}</span>
            </button>
            <button
              type="button"
              disabled={loading}
              onClick={() => void loadData()}
              className="min-h-[38px] px-3 py-2 rounded-lg border border-[var(--theme-border)] hover:bg-[var(--theme-hover-bg)] text-xs font-semibold text-[var(--theme-text-primary)] inline-flex items-center gap-1.5"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>{t('admin.push.refresh')}</span>
            </button>
          </div>
        </div>
      </div>

      {/* Configuration Issues / Missing Secrets Setup Guidance */}
      {status && !status.configured && (
        <div className="rounded-2xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 p-5 space-y-2.5 text-xs text-amber-950 dark:text-amber-100">
          <div className="font-semibold text-sm flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>
              {(status.missingSecrets?.length || 0) > 0
                ? `Missing Cloudflare Worker Secrets: ${status.missingSecrets.join(', ')}`
                : 'Invalid Web Push Server Configuration'}
            </span>
          </div>
          {status.invalidConfig && status.invalidConfig.length > 0 && (
            <ul className="list-disc list-inside space-y-1 font-medium text-rose-800 dark:text-rose-200">
              {status.invalidConfig.map((issue) => (
                <li key={issue}>{issue}</li>
              ))}
            </ul>
          )}
          {!status.invalidConfig?.length && status.reason && (
            <div className="font-medium">{status.reason}</div>
          )}
          {(status.setupInstructions?.length || 0) > 0 && (
            <ol className="list-decimal list-inside space-y-1 leading-relaxed">
              {status.setupInstructions.map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ol>
          )}
        </div>
      )}

      {status?.firestoreError && (
        <div className="rounded-2xl border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 p-4 text-xs text-rose-900 dark:text-rose-200">
          <strong>Firestore access warning:</strong> {status.firestoreError}
        </div>
      )}

      {/* Composer + Live Preview */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        <div className="xl:col-span-8 bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-5 sm:p-6 space-y-5">
          <div className="flex items-center justify-between gap-3 border-b border-[var(--theme-border)] pb-3">
            <div>
              <h2 className="text-lg font-semibold text-[var(--theme-text-primary)]">
                {editingId ? 'Edit Push Notification' : 'Compose Push Notification'}
              </h2>
              <p className="text-xs text-[var(--theme-text-secondary)]">
                Send immediately, save as draft, or schedule for reliable backend delivery.
              </p>
            </div>
            {editingId && (
              <button
                type="button"
                onClick={resetForm}
                className="text-xs font-semibold text-[var(--theme-text-secondary)] hover:text-[var(--theme-text-primary)]"
              >
                Cancel Edit
              </button>
            )}
          </div>

          {formError && (
            <div className="rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 px-3.5 py-2.5 text-xs text-rose-800 dark:text-rose-200">
              {formError}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="sm:col-span-2 space-y-1">
              <div className="flex items-center justify-between text-xs">
                <label htmlFor="push-title" className="font-semibold text-[var(--theme-text-primary)]">
                  Notification Title
                </label>
                <span className="font-mono-tabular text-[var(--theme-text-secondary)]">
                  {title.length}/80
                </span>
              </div>
              <input
                id="push-title"
                type="text"
                maxLength={80}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="New Speaking Lesson Available"
                className="w-full min-h-[42px] px-3 py-2 text-sm bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg"
              />
            </div>

            <div className="sm:col-span-2 space-y-1">
              <div className="flex items-center justify-between text-xs">
                <label htmlFor="push-message" className="font-semibold text-[var(--theme-text-primary)]">
                  Message
                </label>
                <span className="font-mono-tabular text-[var(--theme-text-secondary)]">
                  {message.length}/240
                </span>
              </div>
              <textarea
                id="push-message"
                rows={3}
                maxLength={240}
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                placeholder="Practice everyday travel dialogues with fresh audio and transcripts."
                className="w-full px-3 py-2 text-sm bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg resize-y"
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="push-category" className="block text-xs font-semibold text-[var(--theme-text-primary)]">
                Category
              </label>
              <select
                id="push-category"
                value={category}
                onChange={(e) => setCategory(e.target.value as PushNotificationCategory)}
                className="w-full min-h-[42px] px-3 py-2 text-sm bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg"
              >
                {PUSH_CATEGORIES.map((cat) => (
                  <option key={cat.id} value={cat.id}>
                    {cat.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <label htmlFor="push-url" className="block text-xs font-semibold text-[var(--theme-text-primary)]">
                Destination URL
              </label>
              <input
                id="push-url"
                type="text"
                maxLength={200}
                value={destinationUrl}
                onChange={(e) => setDestinationUrl(e.target.value)}
                placeholder="/listening"
                className="w-full min-h-[42px] px-3 py-2 text-sm font-mono-tabular bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg"
              />
              <div className="flex flex-wrap gap-1.5 pt-1">
                {destinationOptions.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => setDestinationUrl(preset.href)}
                    className={`px-2 py-0.5 rounded border text-[11px] hover:bg-[var(--theme-hover-bg)] ${
                      destinationUrl === preset.href
                        ? 'border-[#1D4ED8] text-[#1D4ED8] dark:text-blue-300 bg-blue-50/70 dark:bg-blue-950/40'
                        : 'border-[var(--theme-border)] text-[var(--theme-text-secondary)]'
                    }`}
                  >
                    {preset.title}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1">
              <label htmlFor="push-audience" className="block text-xs font-semibold text-[var(--theme-text-primary)]">
                Target Audience
              </label>
              <select
                id="push-audience"
                value={targetAudience}
                onChange={(e) =>
                  setTargetAudience(e.target.value as PushCampaignTargetAudience)
                }
                className="w-full min-h-[42px] px-3 py-2 text-sm bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg"
              >
                <option value="all_opted_in">All Opted-In Users</option>
                <option value="membership_group">By Membership Group</option>
                <option value="specific_users">Specific Selected Users</option>
              </select>
            </div>

            <div className="space-y-1">
              <label htmlFor="push-schedule" className="block text-xs font-semibold text-[var(--theme-text-primary)]">
                Schedule Time (optional, your local timezone)
              </label>
              <input
                id="push-schedule"
                type="datetime-local"
                value={scheduleInput}
                onChange={(e) => setScheduleInput(e.target.value)}
                className="w-full min-h-[42px] px-3 py-2 text-sm font-mono-tabular bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg"
              />
            </div>

            {targetAudience === 'membership_group' && (
              <div className="sm:col-span-2 space-y-1">
                <label htmlFor="push-group" className="block text-xs font-semibold text-[var(--theme-text-primary)]">
                  Membership Group
                </label>
                <select
                  id="push-group"
                  value={targetMembershipGroup}
                  onChange={(e) =>
                    setTargetMembershipGroup(e.target.value as PushMembershipGroup)
                  }
                  className="w-full min-h-[42px] px-3 py-2 text-sm bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg"
                >
                  <option value="approved">Approved / Lifetime Members</option>
                  <option value="inactive">Inactive / Free Accounts</option>
                  <option value="pending">Pending Verification</option>
                  <option value="rejected">Rejected Verification</option>
                  <option value="all">All Accounts</option>
                </select>
              </div>
            )}

            {targetAudience === 'specific_users' && (
              <div className="sm:col-span-2 space-y-2 border border-[var(--theme-border)] rounded-xl p-3">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-[var(--theme-text-primary)]">
                    Select Recipients ({targetUserIds.length} selected)
                  </span>
                  <input
                    type="text"
                    value={userSearch}
                    onChange={(e) => setUserSearch(e.target.value)}
                    placeholder="Filter by name or email..."
                    className="px-2.5 py-1 text-xs bg-[var(--theme-input-bg)] border border-[var(--theme-border)] rounded-md"
                  />
                </div>
                <div className="max-h-40 overflow-y-auto divide-y divide-[var(--theme-border)]">
                  {filteredUsers.map((u) => {
                    const checked = targetUserIds.includes(u.uid);
                    return (
                      <label
                        key={u.uid}
                        className="flex items-center gap-2.5 py-2 px-1 text-xs cursor-pointer hover:bg-[var(--theme-hover-bg)]"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleUserSelection(u.uid)}
                        />
                        <span className="font-medium text-[var(--theme-text-primary)] truncate">
                          {u.displayName || 'Student'}
                        </span>
                        <span className="text-[var(--theme-text-secondary)] truncate">
                          {u.email}
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2.5 pt-2 border-t border-[var(--theme-border)]">
            <button
              type="button"
              disabled={submitting}
              onClick={() => void handleSubmit('send_now')}
              className="min-h-[42px] px-4 py-2 rounded-lg bg-[var(--theme-button-bg)] text-[var(--theme-button-text)] hover:opacity-90 text-xs font-semibold inline-flex items-center gap-2 disabled:opacity-60"
            >
              <Send className="w-3.5 h-3.5" />
              <span>{submitting ? 'Working...' : editingId ? 'Save & Send Now' : 'Send Now'}</span>
            </button>
            <button
              type="button"
              disabled={submitting}
              onClick={() => void handleSubmit('scheduled')}
              className="min-h-[42px] px-4 py-2 rounded-lg border border-blue-300 dark:border-blue-700 bg-blue-50 dark:bg-blue-950/50 text-blue-800 dark:text-blue-200 text-xs font-semibold inline-flex items-center gap-2 disabled:opacity-60"
            >
              <CalendarClock className="w-3.5 h-3.5" />
              <span>{editingId ? 'Update Schedule' : 'Schedule Notification'}</span>
            </button>
            <button
              type="button"
              disabled={submitting}
              onClick={() => void handleSubmit('draft')}
              className="min-h-[42px] px-4 py-2 rounded-lg border border-[var(--theme-border)] hover:bg-[var(--theme-hover-bg)] text-xs font-semibold text-[var(--theme-text-primary)] disabled:opacity-60"
            >
              Save Draft
            </button>
          </div>
        </div>

        {/* Live Device Notification Preview */}
        <div className="xl:col-span-4 bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-5 sm:p-6 space-y-4">
          <h3 className="text-sm font-semibold text-[var(--theme-text-primary)]">
            Live Notification Preview
          </h3>
          <div className="rounded-xl border border-[var(--theme-border)] bg-[var(--theme-page-bg)] p-4 shadow-sm space-y-3">
            <div className="flex items-start gap-3">
              <img
                src="/icons/icon-192x192.png?v=ep20261226"
                alt="English Paradise notification icon"
                className="w-10 h-10 rounded-lg border border-[var(--theme-border)] object-contain shrink-0 bg-white"
              />
              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--theme-text-secondary)]">
                  <span className="font-semibold">English Paradise</span>
                  <span>now</span>
                </div>
                <div className="text-sm font-semibold text-[var(--theme-text-primary)] break-words">
                  {title.trim() || 'Notification title appears here'}
                </div>
                <p className="text-xs text-[var(--theme-text-secondary)] leading-relaxed break-words">
                  {message.trim() ||
                    'Your notification message preview will update live as you type.'}
                </p>
              </div>
            </div>
            <div className="pt-2 border-t border-[var(--theme-border)] text-[11px] text-[var(--theme-text-secondary)] space-y-1">
              <div>Category: <strong className="text-[var(--theme-text-primary)]">{activeCategoryLabel}</strong></div>
              <div className="font-mono-tabular truncate">Opens: {destinationUrl || '/'}</div>
              {scheduleInput && (
                <div className="font-mono-tabular">
                  Scheduled: {new Date(scheduleInput).toLocaleString()}
                </div>
              )}
            </div>
          </div>
          <p className="text-[11px] text-[var(--theme-text-secondary)] leading-relaxed">
            Scheduled alerts are dispatched automatically by the backend Cloudflare Cron Trigger even if this dashboard is closed.
          </p>
        </div>
      </div>

      {/* Campaign History & Scheduled Queue */}
      <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-5 sm:p-6 space-y-4">
        <h2 className="text-lg font-semibold text-[var(--theme-text-primary)]">
          Push Notification History &amp; Queue
        </h2>
        {campaigns.length === 0 ? (
          <div className="py-10 text-center text-xs text-[var(--theme-text-secondary)]">
            No push notification campaigns created yet.
          </div>
        ) : (
          <div className="divide-y divide-[var(--theme-border)]">
            {campaigns.map((c) => {
              const badgeCls = STATUS_STYLES[c.status] || STATUS_STYLES.draft;
              const canEdit = c.status === 'draft' || c.status === 'scheduled';
              const createdMs = timestampToMillis(c.createdAt);
              const isBusy = busyCampaignId === c.id;
              return (
                <article key={c.id} className="py-4 space-y-2.5">
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                    <div className="space-y-1 min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span className={`px-2 py-0.5 rounded border font-semibold capitalize ${badgeCls}`}>
                          {c.status.replace('_', ' ')}
                        </span>
                        <span className="font-medium text-[var(--theme-accent)]">
                          {PUSH_CATEGORIES.find((cat) => cat.id === c.category)?.label || c.category}
                        </span>
                        <span className="text-[var(--theme-text-secondary)] font-mono-tabular">
                          {c.destinationUrl}
                        </span>
                      </div>
                      <h3 className="text-sm font-semibold text-[var(--theme-text-primary)] break-words">
                        {c.title}
                      </h3>
                      <p className="text-xs text-[var(--theme-text-secondary)] leading-relaxed break-words">
                        {c.message}
                      </p>
                      <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-[var(--theme-text-secondary)] font-mono-tabular">
                        <span>Audience: {c.targetAudience.replace('_', ' ')}</span>
                        {c.scheduledAt && c.status === 'scheduled' && (
                          <span>Scheduled: {new Date(c.scheduledAt).toLocaleString()}</span>
                        )}
                        {c.sentAt && <span>Sent: {new Date(c.sentAt).toLocaleString()}</span>}
                        {!c.sentAt && createdMs > 0 && (
                          <span>Created: {new Date(createdMs).toLocaleString()}</span>
                        )}
                      </div>
                      {c.deliveryStats && (
                        <div className="text-[11px] font-mono-tabular text-[var(--theme-text-primary)]">
                          Targeted: {c.deliveryStats.targetedCount} · Sent: {c.deliveryStats.sentCount} · Skipped (pref): {c.deliveryStats.skippedPreferenceCount} · Failed: {c.deliveryStats.failedCount} · Expired cleaned: {c.deliveryStats.expiredCleanedCount}
                        </div>
                      )}
                      {c.lastError && (
                        <div className="text-[11px] text-rose-700 dark:text-rose-300">
                          Last error: {c.lastError}
                        </div>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      {canEdit && (
                        <>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleSendExisting(c.id)}
                            className="px-2.5 py-1.5 rounded-lg bg-[var(--theme-button-bg)] text-[var(--theme-button-text)] text-xs font-semibold inline-flex items-center gap-1 disabled:opacity-50"
                          >
                            <Send className="w-3 h-3" />
                            <span>Send</span>
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => loadIntoEditor(c)}
                            className="px-2.5 py-1.5 rounded-lg border border-[var(--theme-border)] text-xs font-medium text-[var(--theme-text-primary)] inline-flex items-center gap-1 hover:bg-[var(--theme-hover-bg)]"
                          >
                            <Edit3 className="w-3 h-3" />
                            <span>Edit</span>
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleCancel(c.id)}
                            className="px-2.5 py-1.5 rounded-lg border border-amber-300 dark:border-amber-700 text-amber-800 dark:text-amber-200 text-xs font-medium inline-flex items-center gap-1"
                          >
                            <XCircle className="w-3 h-3" />
                            <span>Cancel</span>
                          </button>
                        </>
                      )}
                      {c.status !== 'sending' && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleDelete(c.id)}
                          aria-label="Delete campaign"
                          className="p-1.5 rounded-lg border border-[var(--theme-border)] text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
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
