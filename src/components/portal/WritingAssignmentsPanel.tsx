import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Download,
  FileText,
  Loader2,
  RefreshCw,
} from 'lucide-react';
import { useApp } from '../../context/AppContext';
import type { WritingSubmission } from '../../types';
import { apiFetch, resolveApiUrl } from '../../utils/apiClient';
import { formatFileSize } from '../../utils/mediaUpload';
import {
  getEffectiveWritingAiStatus,
  WritingAiFeedbackCard,
  WritingAiStatusBadge,
} from '../writing/WritingAiFeedbackCard';

const MAX_POLL_CYCLES = 24;
const POLL_INTERVAL_MS = 5000;

export function WritingAssignmentsPanel() {
  const {
    firebaseUser,
    mySubmissions,
    writingQuota,
    refreshWritingQuota,
    refreshWritingSubmissions,
    navigate,
  } = useApp();

  const [refreshing, setRefreshing] = useState(false);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const pollCountRef = useRef(0);

  const sortedSubmissions = useMemo(() => {
    const toMs = (value: unknown): number => {
      if (!value) return 0;
      if (typeof value === 'string') {
        const parsed = Date.parse(value);
        return Number.isFinite(parsed) ? parsed : 0;
      }
      if (typeof value === 'object') {
        const v = value as { toMillis?: () => number; seconds?: number };
        if (typeof v.toMillis === 'function') return v.toMillis();
        if (typeof v.seconds === 'number') return v.seconds * 1000;
      }
      return 0;
    };
    return [...mySubmissions].sort(
      (a, b) => toMs(b.updatedAt || b.createdAt) - toMs(a.updatedAt || a.createdAt)
    );
  }, [mySubmissions]);

  const hasActiveJobs = useMemo(
    () =>
      sortedSubmissions.some((sub) => {
        const st = getEffectiveWritingAiStatus(sub);
        return st === 'pending' || st === 'processing';
      }),
    [sortedSubmissions]
  );

  useEffect(() => {
    if (!firebaseUser) return;
    void refreshWritingQuota();
    void refreshWritingSubmissions();
  }, [firebaseUser, refreshWritingQuota, refreshWritingSubmissions]);

  useEffect(() => {
    if (!firebaseUser || !hasActiveJobs) {
      pollCountRef.current = 0;
      return;
    }
    const timer = window.setInterval(() => {
      if (pollCountRef.current >= MAX_POLL_CYCLES) {
        window.clearInterval(timer);
        return;
      }
      pollCountRef.current += 1;
      void refreshWritingSubmissions();
    }, POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [firebaseUser, hasActiveJobs, refreshWritingSubmissions]);

  const handleRefresh = async () => {
    setRefreshing(true);
    setErrorMsg(null);
    pollCountRef.current = 0;
    try {
      await Promise.all([refreshWritingQuota(), refreshWritingSubmissions()]);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to refresh writing history.');
    } finally {
      setRefreshing(false);
    }
  };

  const handleDownloadAttachment = async (sub: WritingSubmission) => {
    if (!firebaseUser || !sub.attachmentUrl) return;
    setDownloadingId(sub.id);
    setErrorMsg(null);
    try {
      const token = await firebaseUser.getIdToken();
      const resolvedUrl = resolveApiUrl(sub.attachmentUrl.trim());
      const fetchUrl =
        resolvedUrl.includes('/api/private/writing-attachments/ik-') &&
        !resolvedUrl.includes('delivery=')
          ? `${resolvedUrl}${resolvedUrl.includes('?') ? '&' : '?'}delivery=stream`
          : resolvedUrl;
      const res = await apiFetch(fetchUrl, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data?.error || 'Unable to download attachment.');
      }
      const blob = await res.blob();
      const objectUrl = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = objectUrl;
      link.download =
        (sub.attachmentFilename || 'writing-attachment').replace(/[^a-zA-Z0-9._-]/g, '_') ||
        'writing-attachment';
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 10000);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to download attachment.');
    } finally {
      setDownloadingId(null);
    }
  };

  return (
    <section className="space-y-6">
      <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <h2 className="text-lg font-semibold text-[var(--theme-text-primary)]">
            Writing Submissions & AI Feedback
          </h2>
          <p className="text-xs text-[var(--theme-text-secondary)]">
            {writingQuota
              ? `${writingQuota.remaining} / ${writingQuota.limit} submissions remaining today · Myanmar Time (${writingQuota.yangonDate})`
              : 'Up to 2 writing submissions per day (Myanmar Time).'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            disabled={refreshing}
            onClick={() => void handleRefresh()}
            className="min-h-[40px] px-3.5 py-2 rounded-lg border border-[var(--theme-border)] hover:bg-[var(--theme-hover-bg)] text-xs font-semibold text-[var(--theme-text-primary)] inline-flex items-center gap-1.5 disabled:opacity-60"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => navigate({ name: 'module', module: 'writing' })}
            className="min-h-[40px] px-4 py-2 rounded-lg bg-[var(--theme-button-bg)] text-[var(--theme-button-text)] hover:opacity-90 text-xs font-semibold inline-flex items-center gap-1.5"
          >
            <FileText className="w-3.5 h-3.5" />
            Open Writing Lessons
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="p-3.5 rounded-xl border border-rose-200 dark:border-rose-800/70 bg-rose-50/70 dark:bg-rose-950/35 text-xs text-rose-900 dark:text-rose-200">
          {errorMsg}
        </div>
      )}

      {sortedSubmissions.length === 0 ? (
        <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-8 text-center space-y-3">
          <p className="text-sm font-medium text-[var(--theme-text-primary)]">
            No writing assignments yet
          </p>
          <p className="text-xs text-[var(--theme-text-secondary)]">
            Open a Writing lesson, write your response, and click &ldquo;Check Your Assignments with AI&rdquo; to receive detailed feedback here.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {sortedSubmissions.map((sub) => (
            <article
              key={sub.id}
              className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-5 sm:p-6 space-y-4"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <h3 className="text-sm sm:text-base font-semibold text-[var(--theme-text-primary)]">
                      {sub.lessonTitle}
                    </h3>
                    <WritingAiStatusBadge submission={sub} />
                  </div>
                  <p className="text-xs text-[var(--theme-text-secondary)] font-mono-tabular">
                    {sub.wordCount} words
                    {sub.yangonDate ? ` · ${sub.yangonDate} (MMT)` : ''}
                    {` · ${sub.status.replace('_', ' ')}`}
                  </p>
                </div>
                {sub.overallScore !== undefined && (
                  <div className="text-right shrink-0">
                    <div className="text-lg font-bold font-mono-tabular text-[var(--theme-text-primary)]">
                      {sub.overallScore}/100
                    </div>
                    <div className="text-[11px] text-[var(--theme-text-secondary)]">
                      Teacher Score
                    </div>
                  </div>
                )}
              </div>

              <div className="p-3.5 rounded-xl bg-[var(--theme-page-bg)] border border-[var(--theme-border)] text-xs sm:text-sm text-[var(--theme-text-primary)] whitespace-pre-line leading-relaxed">
                {sub.content}
              </div>

              {sub.attachmentUrl && (
                <button
                  type="button"
                  disabled={downloadingId === sub.id}
                  onClick={() => void handleDownloadAttachment(sub)}
                  className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border border-[var(--theme-border)] bg-[var(--theme-page-bg)] hover:bg-[var(--theme-hover-bg)] text-xs font-semibold text-[#1D4ED8] dark:text-blue-400 disabled:opacity-60"
                >
                  {downloadingId === sub.id ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                  ) : (
                    <Download className="w-3.5 h-3.5 shrink-0" />
                  )}
                  <span className="truncate max-w-[260px]">
                    {sub.attachmentFilename || 'Download Attachment'}
                  </span>
                  {typeof sub.attachmentSizeBytes === 'number' && sub.attachmentSizeBytes > 0 && (
                    <span className="text-[11px] font-mono-tabular text-[var(--theme-text-secondary)]">
                      ({formatFileSize(sub.attachmentSizeBytes)})
                    </span>
                  )}
                </button>
              )}

              <WritingAiFeedbackCard submission={sub} />

              {sub.teacherFeedback && (
                <div className="p-4 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/70 space-y-2">
                  <div className="text-xs font-semibold text-emerald-900 dark:text-emerald-200">
                    Teacher Feedback {sub.reviewedBy ? `by ${sub.reviewedBy}` : ''}
                  </div>
                  <p className="text-sm text-emerald-950 dark:text-emerald-100 leading-relaxed whitespace-pre-line">
                    {sub.teacherFeedback}
                  </p>
                  {sub.rubricScores && (
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2 text-xs font-mono-tabular text-emerald-900 dark:text-emerald-200">
                      <div>Task: {sub.rubricScores.taskAchievement}/25</div>
                      <div>Coherence: {sub.rubricScores.coherence}/25</div>
                      <div>Lexical: {sub.rubricScores.lexicalResource}/25</div>
                      <div>Grammar: {sub.rubricScores.grammar}/25</div>
                    </div>
                  )}
                </div>
              )}
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
