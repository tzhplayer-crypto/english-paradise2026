import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Loader2,
  Sparkles,
} from 'lucide-react';
import type { WritingAiStatus, WritingSubmission } from '../../types';

export function getEffectiveWritingAiStatus(
  sub: Pick<WritingSubmission, 'aiStatus' | 'aiFeedback' | 'status'>
): WritingAiStatus | null {
  if (sub.status === 'draft' && !sub.aiStatus) return null;
  const hasSavedFeedback =
    typeof sub.aiFeedback === 'string' && sub.aiFeedback.trim().length >= 20;
  if (sub.aiStatus === 'completed') {
    return hasSavedFeedback ? 'completed' : 'pending';
  }
  if (
    sub.aiStatus === 'processing' ||
    sub.aiStatus === 'needs_attention' ||
    sub.aiStatus === 'pending'
  ) {
    return sub.aiStatus;
  }
  if (hasSavedFeedback) return 'completed';
  return null;
}

export function WritingAiStatusBadge({
  submission,
}: {
  submission: Pick<WritingSubmission, 'aiStatus' | 'aiFeedback' | 'status'>;
}) {
  const effective = getEffectiveWritingAiStatus(submission);
  if (!effective) return null;

  if (effective === 'completed') {
    return (
      <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
        Completed
      </span>
    );
  }
  if (effective === 'processing') {
    return (
      <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-sky-700 dark:text-sky-300">
        <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
        Processing
      </span>
    );
  }
  if (effective === 'needs_attention') {
    return (
      <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-rose-700 dark:text-rose-300">
        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
        Needs Attention
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-amber-700 dark:text-amber-300">
      <Clock className="w-3.5 h-3.5 shrink-0" />
      Pending
    </span>
  );
}

export function WritingAiFeedbackCard({
  submission,
}: {
  submission: WritingSubmission;
}) {
  const effective = getEffectiveWritingAiStatus(submission);
  if (!effective) return null;

  if (effective === 'pending') {
    return (
      <div className="p-4 rounded-xl border border-amber-200 dark:border-amber-800/70 bg-amber-50/75 dark:bg-amber-950/30 space-y-1.5">
        <div className="flex items-center gap-2 text-xs font-semibold text-amber-900 dark:text-amber-200">
          <Clock className="w-4 h-4 shrink-0" />
          <span>AI Evaluation Queued (Pending)</span>
        </div>
        <p className="text-xs text-amber-900/90 dark:text-amber-100/85 leading-relaxed">
          Your submission has been safely saved. AI feedback will appear here automatically once review completes.
        </p>
      </div>
    );
  }

  if (effective === 'processing') {
    return (
      <div className="p-4 rounded-xl border border-sky-200 dark:border-sky-800/70 bg-sky-50/75 dark:bg-sky-950/30 space-y-1.5">
        <div className="flex items-center gap-2 text-xs font-semibold text-sky-900 dark:text-sky-200">
          <Loader2 className="w-4 h-4 animate-spin shrink-0" />
          <span>Checking Your Writing with AI...</span>
        </div>
        <p className="text-xs text-sky-900/90 dark:text-sky-100/85 leading-relaxed">
          Your essay is being reviewed right now. This page updates automatically.
        </p>
      </div>
    );
  }

  if (effective === 'needs_attention') {
    return (
      <div className="p-4 rounded-xl border border-rose-200 dark:border-rose-800/70 bg-rose-50/75 dark:bg-rose-950/30 space-y-1.5">
        <div className="flex items-center gap-2 text-xs font-semibold text-rose-900 dark:text-rose-200">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>AI Evaluation Needs Attention</span>
        </div>
        <p className="text-xs text-rose-900/90 dark:text-rose-100/85 leading-relaxed">
          Your writing is safely saved, and our team can retry the AI check for you. You do not need to resubmit this essay.
        </p>
        {submission.aiErrorMessage && (
          <p className="text-[11px] text-rose-800/80 dark:text-rose-200/80 leading-relaxed">
            Details: {submission.aiErrorMessage}
          </p>
        )}
      </div>
    );
  }

  const hasStructured = Boolean(
    submission.aiCorrectedVersion ||
      submission.aiExplanationsBurmese ||
      (submission.aiStrengths && submission.aiStrengths.length > 0) ||
      (submission.aiImprovementPriorities && submission.aiImprovementPriorities.length > 0)
  );

  return (
    <div className="p-4 sm:p-5 rounded-xl border border-sky-200 dark:border-sky-800/70 bg-sky-50/50 dark:bg-sky-950/25 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-sky-200/70 dark:border-sky-800/60 pb-2.5">
        <div className="flex items-center gap-2 text-xs font-semibold text-sky-950 dark:text-sky-100">
          <Sparkles className="w-4 h-4 text-sky-700 dark:text-sky-300 shrink-0" />
          <span>AI Writing Coach Feedback</span>
        </div>
        {submission.aiModel && (
          <span className="text-[11px] font-mono-tabular text-sky-800/80 dark:text-sky-300/80">
            {submission.aiModel}
          </span>
        )}
      </div>

      {submission.aiNeedsClearerSubmission ? (
        <div className="space-y-2 text-sm text-[var(--theme-text-primary)] leading-relaxed whitespace-pre-line">
          {submission.aiFeedback || submission.aiExplanationsBurmese}
        </div>
      ) : hasStructured ? (
        <div className="space-y-4 text-sm text-[var(--theme-text-primary)] leading-relaxed">
          {submission.aiCorrectedVersion && (
            <section className="space-y-1.5">
              <h4 className="text-xs font-semibold uppercase tracking-wide text-sky-900 dark:text-sky-200">
                Corrected Version
              </h4>
              <div className="p-3.5 rounded-lg bg-[var(--theme-card-bg)] border border-sky-200/80 dark:border-sky-800/60 whitespace-pre-line text-sm">
                {submission.aiCorrectedVersion}
              </div>
            </section>
          )}

          {submission.aiExplanationsBurmese && (
            <section className="space-y-1.5">
              <h4 className="text-xs font-semibold uppercase tracking-wide text-sky-900 dark:text-sky-200">
                Key Error Explanations (မြန်မာဘာသာ)
              </h4>
              <div className="whitespace-pre-line text-sm">
                {submission.aiExplanationsBurmese}
              </div>
            </section>
          )}

          {submission.aiCoherenceComment && (
            <section className="space-y-1.5">
              <h4 className="text-xs font-semibold uppercase tracking-wide text-sky-900 dark:text-sky-200">
                Coherence, Cohesion & Organization
              </h4>
              <p className="whitespace-pre-line text-sm">
                {submission.aiCoherenceComment}
              </p>
            </section>
          )}

          {submission.aiStrengths && submission.aiStrengths.length > 0 && (
            <section className="space-y-1.5">
              <h4 className="text-xs font-semibold uppercase tracking-wide text-emerald-800 dark:text-emerald-300">
                Strengths
              </h4>
              <ul className="space-y-1 text-sm list-disc pl-5">
                {submission.aiStrengths.map((item, idx) => (
                  <li key={idx}>{item}</li>
                ))}
              </ul>
            </section>
          )}

          {submission.aiImprovementPriorities && submission.aiImprovementPriorities.length > 0 && (
            <section className="space-y-1.5">
              <h4 className="text-xs font-semibold uppercase tracking-wide text-amber-800 dark:text-amber-300">
                Improvement Priorities
              </h4>
              <ul className="space-y-1 text-sm list-disc pl-5">
                {submission.aiImprovementPriorities.map((item, idx) => (
                  <li key={idx}>{item}</li>
                ))}
              </ul>
            </section>
          )}

          {submission.aiIsIeltsTask && submission.aiIeltsNote && (
            <section className="p-3 rounded-lg bg-amber-50/80 dark:bg-amber-950/35 border border-amber-200 dark:border-amber-800/60 space-y-1">
              <h4 className="text-xs font-semibold text-amber-900 dark:text-amber-200">
                IELTS Estimate Note (Unofficial)
              </h4>
              <p className="text-xs text-amber-950/90 dark:text-amber-100/90 whitespace-pre-line leading-relaxed">
                {submission.aiIeltsNote}
              </p>
            </section>
          )}
        </div>
      ) : (
        <div className="text-sm text-[var(--theme-text-primary)] leading-relaxed whitespace-pre-line">
          {submission.aiFeedback}
        </div>
      )}
    </div>
  );
}
