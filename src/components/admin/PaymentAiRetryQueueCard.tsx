import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Clock, RefreshCw, ShieldAlert } from 'lucide-react';
import { auth } from '../../firebase';
import { apiFetch, resolveApiUrl } from '../../utils/apiClient';

type RetryStatus =
  | 'waiting_retry'
  | 'processing'
  | 'succeeded'
  | 'manual_review_required'
  | 'permanent_error';

interface RetryJobItem {
  id: string;
  paymentId: string;
  status: RetryStatus;
  retryCount: number;
  maxRetries: number;
  errorCategory: string;
  lastHttpStatus?: number | null;
  lastErrorCode: string;
  lastErrorMessage: string;
  nextRetryAt: string | null;
  processingStartedAt: string | null;
  completedAt: string | null;
  updatedAt: string;
}

type StatusCounts = Record<RetryStatus, number>;

const EMPTY_COUNTS: StatusCounts = {
  waiting_retry: 0,
  processing: 0,
  succeeded: 0,
  manual_review_required: 0,
  permanent_error: 0,
};

function statusMeta(status: RetryStatus): { label: string; className: string } {
  switch (status) {
    case 'waiting_retry':
      return {
        label: 'Waiting for Retry',
        className:
          'bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-200 border-amber-200 dark:border-amber-800/70',
      };
    case 'processing':
      return {
        label: 'Processing',
        className:
          'bg-blue-50 dark:bg-blue-950/40 text-blue-800 dark:text-blue-200 border-blue-200 dark:border-blue-800/70',
      };
    case 'succeeded':
      return {
        label: 'Retry Successful',
        className:
          'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200 border-emerald-200 dark:border-emerald-800/70',
      };
    case 'permanent_error':
      return {
        label: 'Permanent Provider Error',
        className:
          'bg-rose-50 dark:bg-rose-950/45 text-rose-800 dark:text-rose-200 border-rose-200 dark:border-rose-800/70',
      };
    default:
      return {
        label: 'Manual Review Required',
        className:
          'bg-slate-100 dark:bg-slate-800/70 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700',
      };
  }
}

function formatTime(iso?: string | null): string {
  if (!iso) return '—';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '—';
  return new Date(ms).toLocaleString();
}

export function PaymentAiRetryQueueCard({
  onToast,
}: {
  onToast?: (message: string, tone?: 'success' | 'error') => void;
}) {
  const [jobs, setJobs] = useState<RetryJobItem[]>([]);
  const [counts, setCounts] = useState<StatusCounts>(EMPTY_COUNTS);
  const [loading, setLoading] = useState(true);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState('');

  const loadJobs = useCallback(async () => {
    const user = auth.currentUser;
    if (!user) return;
    setLoading(true);
    setErrorMsg('');
    try {
      const token = await user.getIdToken();
      const res = await apiFetch(resolveApiUrl('/api/admin/payments/ai-retries'), {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = (await res.json().catch(() => ({}))) as {
        jobs?: RetryJobItem[];
        counts?: Partial<StatusCounts>;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error || 'Unable to load AI retry queue.');
      }
      setJobs(Array.isArray(data.jobs) ? data.jobs : []);
      setCounts({ ...EMPTY_COUNTS, ...(data.counts || {}) });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load AI retry queue.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadJobs();
  }, [loadJobs]);

  const handleManualRetry = async (jobId: string) => {
    const user = auth.currentUser;
    if (!user || retryingId) return;
    setRetryingId(jobId);
    setErrorMsg('');
    try {
      const token = await user.getIdToken();
      const res = await apiFetch(
        resolveApiUrl(`/api/admin/payments/ai-retries/${encodeURIComponent(jobId)}/retry`),
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
        }
      );
      const data = (await res.json().catch(() => ({}))) as {
        status?: RetryStatus;
        autoApproved?: boolean;
        reason?: string;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error || 'Manual retry failed.');
      }
      onToast?.(
        data.autoApproved
          ? 'Payment AI retry succeeded and payment was approved.'
          : data.reason || `Retry status: ${data.status || 'updated'}`,
        data.status === 'permanent_error' ? 'error' : 'success'
      );
      await loadJobs();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Manual retry failed.';
      setErrorMsg(msg);
      onToast?.(msg, 'error');
    } finally {
      setRetryingId(null);
    }
  };

  const totalJobs = jobs.length;
  const needsAttention =
    counts.waiting_retry + counts.processing + counts.manual_review_required + counts.permanent_error;

  return (
    <section className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-xl p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-0.5 min-w-0">
          <div className="flex items-center gap-2">
            <Clock className="w-4 h-4 text-[var(--theme-accent)] shrink-0" />
            <h3 className="text-sm font-semibold text-[var(--theme-text-primary)]">
              Payment AI Retry Queue
            </h3>
            {needsAttention > 0 && (
              <span className="font-mono-tabular text-[11px] font-semibold px-1.5 py-0.5 rounded bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-200 border border-amber-200 dark:border-amber-800/70">
                {needsAttention} active
              </span>
            )}
          </div>
          <p className="text-[11px] text-[var(--theme-text-secondary)]">
            Automatically retries temporary AI verification errors while keeping payments safely in Pending / Manual Review.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadJobs()}
          disabled={loading}
          className="min-h-[34px] px-3 py-1.5 rounded-lg border border-[var(--theme-border)] hover:bg-[var(--theme-hover-bg)] text-xs font-semibold text-[var(--theme-text-primary)] inline-flex items-center gap-1.5 disabled:opacity-60"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>Refresh</span>
        </button>
      </div>

      {/* Status summary strip */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-[11px]">
        {(
          [
            { key: 'waiting_retry', label: 'Waiting for Retry' },
            { key: 'processing', label: 'Processing' },
            { key: 'succeeded', label: 'Retry Successful' },
            { key: 'manual_review_required', label: 'Manual Review' },
            { key: 'permanent_error', label: 'Permanent Error' },
          ] as const
        ).map((item) => (
          <div
            key={item.key}
            className="rounded-lg border border-[var(--theme-border)] bg-[var(--theme-hover-bg)]/45 px-2.5 py-1.5 flex items-center justify-between gap-2"
          >
            <span className="text-[var(--theme-text-secondary)] truncate">{item.label}</span>
            <span className="font-mono-tabular font-semibold text-[var(--theme-text-primary)]">
              {counts[item.key]}
            </span>
          </div>
        ))}
      </div>

      {errorMsg && (
        <div className="rounded-lg border border-rose-200 dark:border-rose-800/70 bg-rose-50 dark:bg-rose-950/40 px-3 py-2 text-[11px] text-rose-800 dark:text-rose-200 flex items-center gap-2">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {!loading && totalJobs === 0 && !errorMsg && (
        <div className="text-[11px] text-[var(--theme-text-secondary)] py-1 flex items-center gap-1.5">
          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
          <span>No payment AI retry jobs queued.</span>
        </div>
      )}

      {totalJobs > 0 && (
        <div className="divide-y divide-[var(--theme-border)] rounded-lg border border-[var(--theme-border)] overflow-hidden">
          {jobs.slice(0, 15).map((job) => {
            const meta = statusMeta(job.status);
            const canRetry =
              job.status === 'waiting_retry' ||
              job.status === 'manual_review_required' ||
              job.status === 'permanent_error';
            const isRetrying = retryingId === job.id;
            return (
              <div
                key={job.id}
                className="px-3 py-2.5 bg-[var(--theme-card-bg)] flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-[11px]"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono-tabular font-semibold text-[var(--theme-text-primary)]">
                      {job.paymentId}
                    </span>
                    <span className={`px-1.5 py-0.5 rounded border font-semibold ${meta.className}`}>
                      {meta.label}
                    </span>
                    <span className="font-mono-tabular text-[var(--theme-text-secondary)]">
                      Attempts: {job.retryCount}/{job.maxRetries}
                    </span>
                    {job.nextRetryAt && job.status === 'waiting_retry' && (
                      <span className="text-[var(--theme-text-secondary)]">
                        Next: {formatTime(job.nextRetryAt)}
                      </span>
                    )}
                  </div>
                  {job.lastErrorMessage && (
                    <div className="text-[var(--theme-text-secondary)] break-words flex items-start gap-1.5">
                      {job.status === 'permanent_error' && (
                        <ShieldAlert className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                      )}
                      <span>
                        {job.lastErrorCode ? `[${job.lastErrorCode}] ` : ''}
                        {job.lastErrorMessage}
                      </span>
                    </div>
                  )}
                </div>

                {canRetry && (
                  <button
                    type="button"
                    disabled={Boolean(retryingId)}
                    onClick={() => void handleManualRetry(job.id)}
                    className="min-h-[32px] px-2.5 py-1 rounded-lg border border-[var(--theme-border)] hover:bg-[var(--theme-hover-bg)] font-semibold text-[var(--theme-text-primary)] inline-flex items-center gap-1.5 shrink-0 disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3 h-3 ${isRetrying ? 'animate-spin' : ''}`} />
                    <span>{isRetrying ? 'Retrying...' : 'Retry Now'}</span>
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
