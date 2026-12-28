import { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  Laptop,
  LogOut,
  RefreshCw,
  Shield,
  Smartphone,
  Tablet,
  X,
} from 'lucide-react';
import {
  fetchAdminUserDevices,
  revokeAdminUserDevice,
  type AdminUserDeviceSession,
} from '../../utils/deviceSessionClient';
import type { UserProfile } from '../../types';

interface AdminStudentDevicesModalProps {
  student: UserProfile | null;
  onClose: () => void;
  onToast?: (message: string, tone?: 'success' | 'error') => void;
}

function DeviceIcon({ type }: { type: string }) {
  if (type === 'mobile') return <Smartphone className="w-4 h-4 shrink-0" />;
  if (type === 'tablet') return <Tablet className="w-4 h-4 shrink-0" />;
  return <Laptop className="w-4 h-4 shrink-0" />;
}

function formatDateTime(iso?: string | null): string {
  if (!iso) return '—';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '—';
  return new Date(ms).toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatDeviceType(type: string): string {
  if (type === 'mobile') return 'Mobile';
  if (type === 'tablet') return 'Tablet';
  if (type === 'desktop') return 'Desktop';
  return 'Device';
}

function sortDevices(list: AdminUserDeviceSession[]): AdminUserDeviceSession[] {
  const rank = (s: AdminUserDeviceSession['status']) =>
    s === 'active' ? 0 : s === 'revoked' ? 1 : 2;
  return [...list].sort((a, b) => {
    const diff = rank(a.status) - rank(b.status);
    if (diff !== 0) return diff;
    return Date.parse(b.lastActiveAt || '') - Date.parse(a.lastActiveAt || '');
  });
}

export function AdminStudentDevicesModal({
  student,
  onClose,
  onToast,
}: AdminStudentDevicesModalProps) {
  const [devices, setDevices] = useState<AdminUserDeviceSession[]>([]);
  const [maxDevices, setMaxDevices] = useState(2);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [confirmTarget, setConfirmTarget] = useState<AdminUserDeviceSession | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  const loadDevices = useCallback(async (userId: string) => {
    setLoading(true);
    setErrorMsg('');
    try {
      const res = await fetchAdminUserDevices(userId);
      setMaxDevices(res.maxDevices || 2);
      setDevices(sortDevices(res.devices || []));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load student devices.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!student) {
      setDevices([]);
      setErrorMsg('');
      setConfirmTarget(null);
      setRevokingId(null);
      return;
    }
    setConfirmTarget(null);
    void loadDevices(student.uid);
  }, [student, loadDevices]);

  useEffect(() => {
    if (!student) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !revokingId) {
        if (confirmTarget) {
          setConfirmTarget(null);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [student, revokingId, confirmTarget, onClose]);

  if (!student) return null;

  const totalDevices = devices.length;
  const activeCount = devices.filter((d) => d.status === 'active').length;
  const revokedCount = devices.filter((d) => d.status === 'revoked').length;

  const handleConfirmRevoke = async () => {
    if (!confirmTarget || revokingId) return;
    if (confirmTarget.isCurrentAdminSession) {
      setErrorMsg('You cannot revoke your own currently active admin session from this panel.');
      setConfirmTarget(null);
      return;
    }
    const target = confirmTarget;
    setRevokingId(target.deviceSessionId);
    setErrorMsg('');
    try {
      const res = await revokeAdminUserDevice(student.uid, target.deviceSessionId);
      setDevices((prev) =>
        sortDevices(
          prev.map((item) =>
            item.deviceSessionId === target.deviceSessionId
              ? {
                  ...item,
                  status: res.session.status,
                  revokedAt: res.session.revokedAt || new Date().toISOString(),
                }
              : item
          )
        )
      );
      setConfirmTarget(null);
      onToast?.(`Signed out "${target.deviceName}" for ${student.displayName}.`, 'success');
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Unable to sign out student device.';
      setErrorMsg(message);
      onToast?.(message, 'error');
    } finally {
      setRevokingId(null);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="admin-student-devices-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-black/50 backdrop-blur-[2px]"
      onClick={(e) => {
        if (e.target === e.currentTarget && !revokingId) onClose();
      }}
    >
      <div className="w-full max-w-2xl max-h-[90vh] flex flex-col rounded-2xl border border-[var(--theme-border)] bg-[var(--theme-card-bg)] text-[var(--theme-text-primary)] shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 px-5 py-4 border-b border-[var(--theme-border)]">
          <div className="min-w-0 space-y-1">
            <div className="flex items-center gap-2">
              <Shield className="w-4 h-4 text-[var(--theme-accent)] shrink-0" />
              <h2
                id="admin-student-devices-title"
                className="text-base sm:text-lg font-semibold text-[var(--theme-text-primary)] truncate"
              >
                Registered Devices
              </h2>
            </div>
            <div className="text-sm font-medium text-[var(--theme-text-primary)] truncate">
              {student.displayName || 'Student'}
            </div>
            <div className="text-xs text-[var(--theme-text-secondary)] break-all">
              {student.email}
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => void loadDevices(student.uid)}
              disabled={loading || Boolean(revokingId)}
              title="Refresh devices"
              className="min-h-[36px] px-2.5 py-1.5 rounded-lg border border-[var(--theme-border)] hover:bg-[var(--theme-hover-bg)] text-xs font-semibold text-[var(--theme-text-primary)] inline-flex items-center gap-1.5 disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span className="hidden sm:inline">Refresh</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              disabled={Boolean(revokingId)}
              aria-label="Close devices dialog"
              className="min-h-[36px] min-w-[36px] rounded-lg border border-[var(--theme-border)] hover:bg-[var(--theme-hover-bg)] inline-flex items-center justify-center text-[var(--theme-text-secondary)] disabled:opacity-50"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Summary Strip */}
        <div className="grid grid-cols-3 gap-2 px-5 py-3 bg-[var(--theme-hover-bg)]/50 border-b border-[var(--theme-border)] text-center">
          <div>
            <div className="font-mono-tabular text-base font-semibold text-[var(--theme-text-primary)]">
              {totalDevices}
            </div>
            <div className="text-[11px] text-[var(--theme-text-secondary)]">Total Registered</div>
          </div>
          <div>
            <div className="font-mono-tabular text-base font-semibold text-emerald-700 dark:text-emerald-300">
              {activeCount}/{maxDevices}
            </div>
            <div className="text-[11px] text-[var(--theme-text-secondary)]">Active</div>
          </div>
          <div>
            <div className="font-mono-tabular text-base font-semibold text-rose-700 dark:text-rose-300">
              {revokedCount}
            </div>
            <div className="text-[11px] text-[var(--theme-text-secondary)]">Revoked</div>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-3">
          {errorMsg && (
            <div className="rounded-lg border border-rose-200 dark:border-rose-800/70 bg-rose-50 dark:bg-rose-950/40 px-3.5 py-2.5 text-xs text-rose-800 dark:text-rose-200 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {loading && devices.length === 0 ? (
            <div className="text-xs text-[var(--theme-text-secondary)] py-6 text-center">
              Loading registered devices...
            </div>
          ) : devices.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[var(--theme-border)] px-4 py-8 text-center space-y-1">
              <div className="text-sm font-medium text-[var(--theme-text-primary)]">
                No registered devices yet
              </div>
              <p className="text-xs text-[var(--theme-text-secondary)]">
                Devices appear here once this student signs in with device-session protection enabled.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-[var(--theme-border)] rounded-xl border border-[var(--theme-border)] overflow-hidden">
              {devices.map((device) => {
                const isActive = device.status === 'active';
                const isRevoked = device.status === 'revoked';
                const isConfirming = confirmTarget?.deviceSessionId === device.deviceSessionId;

                return (
                  <div
                    key={device.deviceSessionId}
                    className={`p-4 space-y-3 ${
                      isRevoked
                        ? 'bg-[var(--theme-hover-bg)]/40 opacity-90'
                        : 'bg-[var(--theme-card-bg)]'
                    }`}
                  >
                    <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                      <div className="flex items-start gap-3 min-w-0">
                        <div
                          className={`mt-0.5 w-9 h-9 rounded-lg flex items-center justify-center shrink-0 ${
                            isActive
                              ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300'
                              : isRevoked
                                ? 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300'
                                : 'bg-[var(--theme-hover-bg)] text-[var(--theme-text-secondary)]'
                          }`}
                        >
                          <DeviceIcon type={device.deviceType} />
                        </div>

                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-semibold text-[var(--theme-text-primary)] break-words">
                              {device.deviceName || 'Unknown device'}
                            </span>
                            {isActive ? (
                              <span className="text-[11px] font-semibold px-1.5 py-0.5 rounded bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/70">
                                Active
                              </span>
                            ) : isRevoked ? (
                              <span className="text-[11px] font-semibold px-1.5 py-0.5 rounded bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800/70">
                                Revoked
                              </span>
                            ) : (
                              <span className="text-[11px] font-semibold px-1.5 py-0.5 rounded bg-[var(--theme-hover-bg)] text-[var(--theme-text-secondary)] border border-[var(--theme-border)]">
                                Signed out
                              </span>
                            )}
                            {device.isCurrentAdminSession && (
                              <span className="text-[11px] font-semibold px-1.5 py-0.5 rounded bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800/70">
                                Current admin session
                              </span>
                            )}
                          </div>

                          <div className="text-xs text-[var(--theme-text-secondary)]">
                            {formatDeviceType(device.deviceType)} · {device.browserName || 'Browser'}
                          </div>

                          <div className="text-[11px] text-[var(--theme-text-secondary)] font-mono-tabular space-y-0.5 pt-0.5">
                            <div>First registered: {formatDateTime(device.createdAt)}</div>
                            <div>Last active: {formatDateTime(device.lastActiveAt)}</div>
                            {device.revokedAt && (
                              <div className="text-rose-700 dark:text-rose-300">
                                Revoked: {formatDateTime(device.revokedAt)}
                              </div>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="shrink-0 self-end sm:self-center">
                        {isActive && device.isCurrentAdminSession ? (
                          <span className="text-[11px] font-medium text-[var(--theme-text-secondary)]">
                            Protected
                          </span>
                        ) : isActive ? (
                          <button
                            type="button"
                            disabled={Boolean(revokingId)}
                            onClick={() => setConfirmTarget(device)}
                            className="min-h-[38px] px-3 py-1.5 rounded-lg border border-[var(--theme-border)] hover:bg-rose-50 dark:hover:bg-rose-950/40 hover:border-rose-200 dark:hover:border-rose-800 text-xs font-semibold text-rose-700 dark:text-rose-300 inline-flex items-center gap-1.5 disabled:opacity-50"
                          >
                            <LogOut className="w-3.5 h-3.5" />
                            <span>Sign out</span>
                          </button>
                        ) : null}
                      </div>
                    </div>

                    {/* Inline confirmation before revoking this specific device */}
                    {isConfirming && (
                      <div className="rounded-xl border border-rose-200 dark:border-rose-800/70 bg-rose-50/70 dark:bg-rose-950/30 p-3 space-y-2.5">
                        <p className="text-xs text-rose-900 dark:text-rose-100 leading-relaxed">
                          Sign out <span className="font-semibold">{device.deviceName}</span>? This device will immediately lose access and must sign in again to re-register.
                        </p>
                        <div className="flex items-center justify-end gap-2">
                          <button
                            type="button"
                            disabled={Boolean(revokingId)}
                            onClick={() => setConfirmTarget(null)}
                            className="min-h-[36px] px-3 py-1.5 rounded-lg border border-[var(--theme-border)] bg-[var(--theme-card-bg)] text-xs font-semibold text-[var(--theme-text-primary)] hover:bg-[var(--theme-hover-bg)] disabled:opacity-50"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            disabled={Boolean(revokingId)}
                            onClick={() => void handleConfirmRevoke()}
                            className="min-h-[36px] px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold disabled:opacity-50"
                          >
                            {revokingId === device.deviceSessionId
                              ? 'Signing out...'
                              : 'Confirm sign out'}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end px-5 py-3 border-t border-[var(--theme-border)] bg-[var(--theme-hover-bg)]/30">
          <button
            type="button"
            disabled={Boolean(revokingId)}
            onClick={onClose}
            className="min-h-[38px] px-4 py-1.5 rounded-lg border border-[var(--theme-border)] bg-[var(--theme-card-bg)] hover:bg-[var(--theme-hover-bg)] text-xs font-semibold text-[var(--theme-text-primary)] disabled:opacity-50"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
