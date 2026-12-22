import { ArrowRight, CheckCircle2, Clock } from 'lucide-react';
import { timestampToMillis, useApp } from '../../context/AppContext';
import type { SkillModule } from '../../types';

const MODULE_LABELS: { id: SkillModule; label: string }[] = [
  { id: 'listening', label: 'Listening' },
  { id: 'reading', label: 'Reading' },
  { id: 'speaking', label: 'Speaking' },
  { id: 'writing', label: 'Writing' },
  { id: 'grammar', label: 'Grammar' },
];

export function LearningProgressPanel() {
  const {
    userProfile,
    lessonPreviews,
    studentProgress,
    mySubmissions,
    navigate,
  } = useApp();

  if (!userProfile) return null;

  const publishedLessons = lessonPreviews.filter((l) => l.isPublished);
  const previewMap = new Map(lessonPreviews.map((l) => [l.id, l]));

  const completedLessonProgress = studentProgress.filter(
    (p) => p.completed && p.module !== 'level_test'
  );
  const completedCount = completedLessonProgress.length;
  const totalAvailable = publishedLessons.length;
  const overallPercentage =
    totalAvailable > 0 ? Math.min(100, Math.round((completedCount / totalAvailable) * 100)) : 0;

  const totalMinutes = completedLessonProgress.reduce((sum, p) => {
    const mins =
      typeof p.durationMinutes === 'number' && p.durationMinutes > 0
        ? p.durationMinutes
        : previewMap.get(p.lessonId)?.durationMinutes || 0;
    return sum + mins;
  }, 0);
  const totalHoursLabel =
    totalMinutes >= 60
      ? `${(totalMinutes / 60).toFixed(1)} hrs`
      : totalMinutes > 0
        ? `${totalMinutes} min`
        : '0.0 hrs';

  // Weekly Learning Activity (last 7 calendar days computed strictly from persisted completion timestamps)
  const dayBuckets: {
    key: string;
    dayLabel: string;
    dateLabel: string;
    minutes: number;
    lessonsCount: number;
  }[] = [];

  const today = new Date();
  for (let offset = 6; offset >= 0; offset--) {
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - offset);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
      d.getDate()
    ).padStart(2, '0')}`;
    dayBuckets.push({
      key,
      dayLabel: d.toLocaleDateString(undefined, { weekday: 'short' }),
      dateLabel: d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }),
      minutes: 0,
      lessonsCount: 0,
    });
  }
  const bucketMap = new Map(dayBuckets.map((b) => [b.key, b]));

  for (const p of completedLessonProgress) {
    const ms = timestampToMillis(p.completedAt || p.updatedAt);
    if (ms <= 0) continue;
    const d = new Date(ms);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
      d.getDate()
    ).padStart(2, '0')}`;
    const bucket = bucketMap.get(key);
    if (bucket) {
      const mins =
        typeof p.durationMinutes === 'number' && p.durationMinutes > 0
          ? p.durationMinutes
          : previewMap.get(p.lessonId)?.durationMinutes || 0;
      bucket.minutes += mins;
      bucket.lessonsCount += 1;
    }
  }

  const maxWeeklyMins = Math.max(30, ...dayBuckets.map((b) => b.minutes));
  const weeklyTotalMins = dayBuckets.reduce((s, b) => s + b.minutes, 0);

  const recentlyCompleted = completedLessonProgress
    .slice()
    .sort(
      (a, b) =>
        timestampToMillis(b.completedAt || b.updatedAt) -
        timestampToMillis(a.completedAt || a.updatedAt)
    )
    .slice(0, 8);

  return (
    <div className="space-y-8">
      {/* KPI Summary Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 sm:gap-5">
        <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-xl p-4 sm:p-5 min-w-0">
          <div className="text-xs text-[var(--theme-text-secondary)] mb-1">Total Completed Lessons</div>
          <div className="text-2xl sm:text-3xl font-bold font-mono-tabular text-[var(--theme-text-primary)]">
            {completedCount}
          </div>
          <div className="text-xs text-[var(--theme-text-secondary)] mt-1 font-mono-tabular">
            of {totalAvailable} published
          </div>
        </div>

        <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-xl p-4 sm:p-5 min-w-0">
          <div className="text-xs text-[var(--theme-text-secondary)] mb-1">Total Learning Hours</div>
          <div className="text-2xl sm:text-3xl font-bold font-mono-tabular text-[var(--theme-text-primary)]">
            {totalHoursLabel}
          </div>
          <div className="text-xs text-[var(--theme-text-secondary)] mt-1 font-mono-tabular">
            {totalMinutes} minutes logged
          </div>
        </div>

        <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-xl p-4 sm:p-5 min-w-0">
          <div className="text-xs text-[var(--theme-text-secondary)] mb-1">Overall Progress</div>
          <div className="text-2xl sm:text-3xl font-bold font-mono-tabular text-[var(--theme-text-primary)]">
            {overallPercentage}%
          </div>
          <div className="h-1.5 bg-[var(--theme-hover-bg)] rounded-full overflow-hidden mt-2">
            <div
              className="h-full bg-[var(--theme-button-bg)] transition-all"
              style={{ width: `${overallPercentage}%` }}
            />
          </div>
        </div>

        <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-xl p-4 sm:p-5 min-w-0">
          <div className="text-xs text-[var(--theme-text-secondary)] mb-1">Placement Level</div>
          <div className="text-2xl sm:text-3xl font-bold font-mono-tabular text-[var(--theme-text-primary)]">
            {userProfile.levelTestScore !== undefined ? `${userProfile.levelTestScore}%` : '—'}
          </div>
          <div className="text-xs text-[var(--theme-text-secondary)] mt-1 truncate">
            {userProfile.currentLevel || 'Beginner'}
          </div>
        </div>
      </div>

      {/* Weekly Learning Activity & Module Breakdown */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 sm:gap-8">
        <section className="lg:col-span-6 bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-5 sm:p-6 space-y-5 min-w-0">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-lg font-semibold text-[var(--theme-text-primary)]">Weekly Learning Activity</h2>
              <p className="text-xs text-[var(--theme-text-secondary)]">
                Completed study minutes recorded over the last 7 days
              </p>
            </div>
            <span className="text-xs font-semibold font-mono-tabular text-[var(--theme-text-primary)]">
              {weeklyTotalMins} min this week
            </span>
          </div>

          <div className="grid grid-cols-7 gap-2 sm:gap-3 items-end h-44 pt-4 border-t border-[var(--theme-border)]">
            {dayBuckets.map((day) => {
              const barPct =
                day.minutes > 0 ? Math.max(14, Math.round((day.minutes / maxWeeklyMins) * 100)) : 4;
              return (
                <div
                  key={day.key}
                  className="flex flex-col items-center justify-end h-full gap-1.5 min-w-0"
                  title={`${day.dateLabel}: ${day.minutes} min (${day.lessonsCount} lessons)`}
                >
                  <span className="text-[11px] font-mono-tabular text-[var(--theme-text-secondary)]">
                    {day.minutes > 0 ? `${day.minutes}m` : '0'}
                  </span>
                  <div className="w-full max-w-[36px] flex-1 flex items-end bg-[var(--theme-hover-bg)] rounded-md overflow-hidden">
                    <div
                      className={`w-full rounded-t-md transition-all ${
                        day.minutes > 0 ? 'bg-[var(--theme-button-bg)]' : 'bg-slate-200 dark:bg-slate-700/60'
                      }`}
                      style={{ height: `${barPct}%` }}
                    />
                  </div>
                  <span className="text-[11px] font-medium text-[var(--theme-text-secondary)] truncate">
                    {day.dayLabel}
                  </span>
                </div>
              );
            })}
          </div>
        </section>

        {/* Module Breakdown */}
        <section className="lg:col-span-6 bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-5 sm:p-6 space-y-4 min-w-0">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-lg font-semibold text-[var(--theme-text-primary)]">Progress by Skill Module</h2>
            <button
              type="button"
              onClick={() => navigate({ name: 'module', module: 'listening' })}
              className="text-xs font-semibold text-[#1D4ED8] dark:text-blue-400 hover:underline shrink-0"
            >
              Open Skills Studio
            </button>
          </div>
          <div className="space-y-3.5">
            {MODULE_LABELS.map((m) => {
              const totalInMod = publishedLessons.filter((l) => l.module === m.id).length;
              const doneInMod = completedLessonProgress.filter((p) => p.module === m.id).length;
              const pct = totalInMod > 0 ? Math.round((doneInMod / totalInMod) * 100) : 0;
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => navigate({ name: 'module', module: m.id })}
                  className="w-full text-left group"
                >
                  <div className="flex items-center justify-between text-xs mb-1.5">
                    <span className="font-semibold text-[var(--theme-text-primary)] group-hover:underline">
                      {m.label}
                    </span>
                    <span className="font-mono-tabular text-[var(--theme-text-secondary)]">
                      {doneInMod} / {totalInMod} lessons ({pct}%)
                    </span>
                  </div>
                  <div className="h-2 bg-[var(--theme-hover-bg)] rounded-full overflow-hidden">
                    <div
                      className="h-full bg-[var(--theme-button-bg)] transition-all"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </button>
              );
            })}
          </div>
        </section>
      </div>

      {/* Recently Completed Lessons & Writing Feedback */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 sm:gap-8">
        <section className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-5 sm:p-6 space-y-4 min-w-0">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-lg font-semibold text-[var(--theme-text-primary)]">Recently Completed Lessons</h2>
            <span className="text-xs font-mono-tabular text-[var(--theme-text-secondary)]">
              {recentlyCompleted.length} logged
            </span>
          </div>

          {recentlyCompleted.length === 0 ? (
            <div className="py-6 space-y-3 text-sm text-[var(--theme-text-secondary)]">
              <p>
                No completed lessons yet. Complete exercises, submit writing tasks, or mark a lesson completed to update your learning progress automatically.
              </p>
              <button
                type="button"
                onClick={() => navigate({ name: 'module', module: 'listening' })}
                className="min-h-[40px] px-4 py-2 bg-[var(--theme-button-bg)] text-[var(--theme-button-text)] text-xs font-semibold rounded-lg"
              >
                Explore Skill Lessons
              </button>
            </div>
          ) : (
            <div className="divide-y divide-[var(--theme-border)]">
              {recentlyCompleted.map((prog) => {
                const preview = previewMap.get(prog.lessonId);
                const title = prog.lessonTitle || preview?.title || prog.lessonId;
                const mins = prog.durationMinutes || preview?.durationMinutes || 0;
                const doneMs = timestampToMillis(prog.completedAt || prog.updatedAt);
                const dateStr =
                  doneMs > 0
                    ? new Date(doneMs).toLocaleDateString(undefined, {
                        month: 'short',
                        day: 'numeric',
                      })
                    : '';
                return (
                  <div
                    key={prog.id}
                    className="py-3 flex flex-wrap items-center justify-between gap-3"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-semibold text-[var(--theme-text-primary)] truncate">{title}</div>
                      <div className="text-xs text-[var(--theme-text-secondary)] flex flex-wrap items-center gap-x-2">
                        <span className="capitalize">{prog.module}</span>
                        {mins > 0 && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono-tabular inline-flex items-center gap-1">
                              <Clock className="w-3 h-3" />
                              {mins} min
                            </span>
                          </>
                        )}
                        {prog.totalQuestions > 0 && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono-tabular">
                              Score {prog.score}/{prog.totalQuestions}
                            </span>
                          </>
                        )}
                        {dateStr && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono-tabular">{dateStr}</span>
                          </>
                        )}
                      </div>
                    </div>
                    {prog.module !== 'level_test' && (
                      <button
                        type="button"
                        onClick={() =>
                          navigate({
                            name: 'module',
                            module: prog.module as SkillModule,
                            lessonId: prog.lessonId,
                          })
                        }
                        className="min-h-[36px] text-xs font-semibold text-[#1D4ED8] dark:text-blue-400 inline-flex items-center gap-1 shrink-0 hover:underline"
                      >
                        <span>Review</span>
                        <ArrowRight className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <section className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-5 sm:p-6 space-y-4 min-w-0">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-lg font-semibold text-[var(--theme-text-primary)]">Writing Feedback Inbox</h2>
            <button
              type="button"
              onClick={() => navigate({ name: 'module', module: 'writing' })}
              className="text-xs font-semibold text-[#1D4ED8] dark:text-blue-400 hover:underline shrink-0"
            >
              Open Writing Lab
            </button>
          </div>
          {mySubmissions.length === 0 ? (
            <p className="text-sm text-[var(--theme-text-secondary)] py-4">
              No writing submissions recorded yet.
            </p>
          ) : (
            <div className="divide-y divide-[var(--theme-border)]">
              {mySubmissions.map((sub) => (
                <div key={sub.id} className="py-3 space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-[var(--theme-text-primary)] min-w-0 break-words">
                      {sub.lessonTitle}
                    </span>
                    <span className="text-xs font-mono-tabular text-[var(--theme-text-secondary)] flex items-center gap-1 shrink-0">
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                      {sub.overallScore !== undefined ? `${sub.overallScore}/100` : sub.status}
                    </span>
                  </div>
                  {sub.teacherFeedback && (
                    <p className="text-xs text-[var(--theme-text-secondary)] line-clamp-2 break-words">
                      {sub.teacherFeedback}
                    </p>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
