import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Loader2,
  RefreshCw,
  RotateCcw,
  Sparkles,
} from 'lucide-react';
import { useApp } from '../../context/AppContext';
import {
  apiFetch,
  getDeviceSessionHeaders,
  resolveApiUrl,
} from '../../utils/apiClient';
import type { WritingAiStatus } from '../../types';

interface AiQueueCounts {
  pending: number;
  processing: number;
  completed: number;
  needs_attention: number;
}

interface AiStatusResponse {
  ok?: boolean;
  model: string;
  dailyLimitPerStudent: number;
  apiKeyConfigured: boolean;
  serviceAccountConfigured: boolean;
  counts: AiQueueCounts;
}

interface SafeAiJob {
  submissionId: string;
  studentName: string;
  assignmentTitle: string;
  yangonDate: string;
  status: WritingAiStatus;
  attempts: number;
  maxAttempts: number;
  hasCachedFeedback?: boolean;
  lastErrorCode?: string;
  lastErrorCategory?: string;
  lastErrorMessage?: string;
  nextRetryAt?: string | null;
  modelUsed?: string;
  updatedAt?: string;
}

type StatusFilter = 'all' | WritingAiStatus;

function formatTimeShort(iso?: string | null): string {
  if (!iso) return '—';
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return iso;
  return new Date(parsed).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function AdminWritingAiQueuePanel() {
  const { firebaseUser } = useApp();

  const [statusData, setStatusData] = useState<AiStatusResponse | null>(null);
  const [jobs, setJobs] = useState<SafeAiJob[]>([]);
  const [filter, setFilter] = useState<StatusFilter>('all');
  const [loading, setLoading] = useState(false);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadQueue = useCallback(async (activeFilter: StatusFilter) => {
    if (!firebaseUser) return;
    setLoading(true);
    setErrorMsg(null);
    try {
      const token = await firebaseUser.getIdToken();
      const headers = {
        Authorization: `Bearer ${token}`,
        ...getDeviceSessionHeaders(firebaseUser.uid),
      };
      const jobsPath =
        activeFilter === 'all'
          ? '/api/admin/writing/ai-jobs'
          : `/api/admin/writing/ai-jobs?status=${encodeURIComponent(activeFilter)}`;

      const [statusRes, jobsRes] = await Promise.all([
        apiFetch(resolveApiUrl('/api/admin/writing/ai-status'), { headers }),
        apiFetch(resolveApiUrl(jobsPath), { headers }),
      ]);
      const statusJson = await statusRes.json().catch(() => ({}));
      const jobsJson = await jobsRes.json().catch(() => ({}));

      if (!statusRes.ok) {
        throw new Error(statusJson?.error || 'Unable to load AI Writing status.');
      }
      if (!jobsRes.ok) {
        throw new Error(jobsJson?.error || 'Unable to load AI Writing queue.');
      }
      setStatusData(statusJson as AiStatusResponse);
      setJobs(Array.isArray(jobsJson?.jobs) ? (jobsJson.jobs as SafeAiJob[]) : []);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load AI Writing queue.');
    } finally {
      setLoading(false);
    }
  }, [firebaseUser]);

  useEffect(() => {
    void loadQueue(filter);
  }, [filter, loadQueue]);

  const handleRetry = async (submissionId: string) => {
    if (!firebaseUser) return;
    setRetryingId(submissionId);
    setNotice(null);
    setErrorMsg(null);
    try {
      const token = await firebaseUser.getIdToken();
      const res = await apiFetch(
        resolveApiUrl(`/api/admin/writing/ai-jobs/${encodeURIComponent(submissionId)}/retry`),
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            ...getDeviceSessionHeaders(firebaseUser.uid),
          },
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.error || 'Unable to retry AI evaluation.');
      }
      setNotice(
        data?.outcome === 'completed'
          ? data?.usedCachedFeedback
            ? 'Saved cached AI feedback to Firestore without calling Gemini again.'
            : 'AI evaluation completed and saved to Firestore.'
          : `Job re-queued (${data?.outcome || 'pending_retry'}).`
      );
      await loadQueue(filter);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to retry AI evaluation.');
    } finally {
      setRetryingId(null);
    }
  };

  const counts = statusData?.counts || {
    pending: 0,
    processing: 0,
    completed: 0,
    needs_attention: 0,
  };

  const filterTabs: { id: StatusFilter; label: string; count?: number }[] = [
    { id: 'all', label: 'All' },
    { id: 'needs_attention', label: 'Needs Attention', count: counts.needs_attention },
    { id: 'pending', label: 'Pending', count: counts.pending },
    { id: 'processing', label: 'Processing', count: counts.processing },
    { id: 'completed', label: 'Completed', count: counts.completed },
  ];

  return (
    <section className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-4 sm:p-6 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0" />
            <h2 className="text-base sm:text-lg font-semibold text-[var(--theme-text-primary)]">
              Website AI Writing Queue
            </h2>
          </div>
          <p className="text-xs text-[var(--theme-text-secondary)]">
            Model:{' '}
            <span className="font-mono-tabular font-semibold text-[var(--theme-text-primary)]">
              {statusData?.model || 'gemini-3.5-flash-lite'}
            </span>
            {statusData ? (
              <>
                {' · '}Daily limit: {statusData.dailyLimitPerStudent}/student (MMT)
                {' · '}Gemini key:{' '}
                <span
                  className={
                    statusData.apiKeyConfigured
                      ? 'text-emerald-700 dark:text-emerald-400 font-semibold'
                      : 'text-rose-700 dark:text-rose-400 font-semibold'
                  }
                >
                  {statusData.apiKeyConfigured ? 'Configured' : 'Missing'}
                </span>
                {' · '}Firestore SA:{' '}
                <span
                  className={
                    statusData.serviceAccountConfigured
                      ? 'text-emerald-700 dark:text-emerald-400 font-semibold'
                      : 'text-rose-700 dark:text-rose-400 font-semibold'
                  }
                >
                  {statusData.serviceAccountConfigured ? 'Configured' : 'Missing'}
                </span>
              </>
            ) : null}
          </p>
        </div>

        <button
          type="button"
          disabled={loading}
          onClick={() => void loadQueue(filter)}
          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[var(--theme-border)] hover:bg-[var(--theme-hover-bg)] text-xs font-semibold text-[var(--theme-text-primary)] disabled:opacity-60"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {/* Status Counts & Filter Tabs */}
      <div className="flex flex-wrap items-center gap-2 border-b border-[var(--theme-border)] pb-3">
        {filterTabs.map((t) => {
          const active = filter === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setFilter(t.id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                active
                  ? 'bg-[var(--theme-button-bg)] text-[var(--theme-button-text)]'
                  : 'bg-[var(--theme-hover-bg)] text-[var(--theme-text-secondary)] hover:text-[var(--theme-text-primary)]'
              }`}
            >
              {t.label}
              {t.count !== undefined ? (
                <span className="ml-1.5 font-mono-tabular">({t.count})</span>
              ) : null}
            </button>
          );
        })}
      </div>

      {notice && (
        <div className="flex items-center gap-2 p-3 rounded-lg bg-emerald-50 dark:bg-emerald-950/35 border border-emerald-200 dark:border-emerald-800/70 text-xs text-emerald-900 dark:text-emerald-200">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {errorMsg && (
        <div className="flex items-center gap-2 p-3 rounded-lg bg-rose-50 dark:bg-rose-950/35 border border-rose-200 dark:border-rose-800/70 text-xs text-rose-900 dark:text-rose-200">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {loading && jobs.length === 0 ? (
        <div className="flex items-center gap-2 py-4 text-xs text-[var(--theme-text-secondary)]">
          <Loader2 className="w-4 h-4 animate-spin" />
          <span>Loading AI Writing queue...</span>
        </div>
      ) : jobs.length === 0 ? (
        <p className="text-xs text-[var(--theme-text-secondary)] py-2">
          No AI Writing jobs match this filter.
        </p>
      ) : (
        <div className="divide-y divide-[var(--theme-border)]">
          {jobs.map((job) => {
            const isRetryable = job.status !== 'completed';
            return (
              <div
                key={job.submissionId}
                className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="font-semibold text-[var(--theme-text-primary)] truncate">
                      {job.studentName}
                    </span>
                    <span className="text-[var(--theme-text-secondary)] truncate">
                      · {job.assignmentTitle}
                    </span>
                    <span
                      className={`font-semibold uppercase text-[10px] tracking-wide ${
                        job.status === 'completed'
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : job.status === 'needs_attention'
                            ? 'text-rose-700 dark:text-rose-400'
                            : job.status === 'processing'
                              ? 'text-sky-700 dark:text-sky-400'
                              : 'text-amber-700 dark:text-amber-400'
                      }`}
                    >
                      {job.status.replace('_', ' ')}
                    </span>
                    {job.hasCachedFeedback && (
                      <span className="text-[10px] font-semibold text-sky-700 dark:text-sky-300">
                        (cached feedback ready)
                      </span>
                    )}
                  </div>

                  <div className="text-[11px] font-mono-tabular text-[var(--theme-text-secondary)]">
                    MMT: {job.yangonDate} · Attempts: {job.attempts}/{job.maxAttempts}
                    {job.nextRetryAt ? ` · Next retry: ${formatTimeShort(job.nextRetryAt)}` : ''}
                  </div>

                  {(job.lastErrorCode || job.lastErrorMessage) && (
                    <p className="text-[11px] text-rose-700 dark:text-rose-300 break-words">
                      {job.lastErrorCode ? `[${job.lastErrorCode}] ` : ''}
                      {job.lastErrorMessage || 'Evaluation error'}
                    </p>
                  )}
                </div>

                {isRetryable && (
                  <button
                    type="button"
                    disabled={retryingId === job.submissionId}
                    onClick={() => void handleRetry(job.submissionId)}
                    className="shrink-0 inline-flex items-center justify-center gap-1.5 min-h-[38px] px-3 py-1.5 rounded-lg border border-[var(--theme-border)] bg-[var(--theme-page-bg)] hover:bg-[var(--theme-hover-bg)] text-xs font-semibold text-[var(--theme-text-primary)] disabled:opacity-60"
                  >
                    {retryingId === job.submissionId ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <RotateCcw className="w-3.5 h-3.5" />
                    )}
                    Retry AI Evaluation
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
