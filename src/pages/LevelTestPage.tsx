import { useState } from 'react';
import { ArrowRight, CheckCircle2, RotateCcw } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { useLanguage } from '../context/LanguageContext';
import { LEVEL_TEST_QUESTIONS } from '../data/defaultSeed';

function evaluateCefrLevel(correct: number, total: number) {
  const pct = (correct / total) * 100;
  if (pct >= 93) return { name: 'Mastery', code: 'C2', summary: 'Near-native precision across rhetoric, nuance, and academic discourse.' };
  if (pct >= 84) return { name: 'Advanced', code: 'C1', summary: 'Strong command of subtle grammar, inversion, and academic vocabulary.' };
  if (pct >= 72) return { name: 'Upper-Intermediate', code: 'B2', summary: 'Ready for complex essays, nuanced workplace meetings, and IELTS prep.' };
  if (pct >= 55) return { name: 'Intermediate', code: 'B1+', summary: 'Solid everyday fluency; focus next on aspect precision and persuasive writing.' };
  if (pct >= 40) return { name: 'Pre-Intermediate', code: 'B1', summary: 'Good foundational grasp; expand conditional reasoning and paragraph structure.' };
  if (pct >= 25) return { name: 'Elementary', code: 'A2', summary: 'Comfortable with core patterns; build confidence in past tenses and listening.' };
  return { name: 'Beginner', code: 'A1', summary: 'Start with structured A1 core sentence patterns and guided listening.' };
}

export function LevelTestPage() {
  const { firebaseUser, setAuthModalOpen, saveLevelTestResult, navigate } = useApp();
  const { t } = useLanguage();
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [submitted, setSubmitted] = useState(false);
  const [saving, setSaving] = useState(false);

  const answeredCount = Object.keys(answers).length;
  const totalCount = LEVEL_TEST_QUESTIONS.length;

  const correctCount = LEVEL_TEST_QUESTIONS.reduce(
    (acc, q) => acc + (answers[q.id] === q.correctAnswer ? 1 : 0),
    0
  );
  const scorePct = Math.round((correctCount / totalCount) * 100);
  const result = evaluateCefrLevel(correctCount, totalCount);

  const handleSubmit = async () => {
    setSubmitted(true);
    if (firebaseUser) {
      setSaving(true);
      try {
        await saveLevelTestResult(result.name, scorePct);
      } finally {
        setSaving(false);
      }
    }
  };

  return (
    <main className="max-w-[900px] mx-auto px-4 sm:px-6 py-8 sm:py-12 space-y-6 sm:space-y-8 min-w-0">
      <div className="border-b border-[var(--theme-border)] pb-6 flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div className="min-w-0">
          <p className="text-xs font-semibold text-[var(--theme-accent)] mb-1">{t('levelTest.kicker')}</p>
          <h1 className="font-display text-[clamp(1.65rem,4vw,2.15rem)] leading-tight font-semibold text-[var(--theme-text-primary)]">
            {t('levelTest.title')}
          </h1>
          <p className="text-sm text-[var(--theme-text-secondary)] mt-1">
            {t('levelTest.subtitle')}
          </p>
        </div>
        <div className="text-sm font-mono-tabular text-[var(--theme-text-secondary)] whitespace-nowrap shrink-0">
          {t('levelTest.answeredCount', { answered: answeredCount, total: totalCount })}
        </div>
      </div>

      {submitted && (
        <div className="bg-[#0F2342] dark:bg-[var(--theme-card-bg)] border border-transparent dark:border-[var(--theme-border)] text-white rounded-xl p-5 sm:p-8 space-y-4 min-w-0 break-words">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="min-w-0">
              <div className="text-xs font-semibold text-amber-400 mb-1">
                {t('levelTest.resultBadge')}
              </div>
              <h2 className="font-display text-2xl sm:text-3xl font-semibold">
                {result.name} (CEFR {result.code})
              </h2>
            </div>
            <div className="text-left sm:text-right shrink-0">
              <div className="text-3xl font-bold font-mono-tabular">{scorePct}%</div>
              <div className="text-xs text-slate-300 font-mono-tabular">
                {t('levelTest.correctOfTotal', { correct: correctCount, total: totalCount })}
              </div>
            </div>
          </div>
          <p className="text-sm text-slate-200 leading-relaxed">{result.summary}</p>
          <div className="pt-2 flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => navigate({ name: 'module', module: 'listening' })}
              className="min-h-[44px] px-4 py-2.5 bg-amber-600 hover:bg-amber-500 text-white text-sm font-semibold rounded-lg inline-flex items-center gap-2"
            >
              <span>{t('levelTest.exploreLessons', { level: result.name })}</span>
              <ArrowRight className="w-4 h-4" />
            </button>
            {!firebaseUser && (
              <button
                type="button"
                onClick={() => setAuthModalOpen(true)}
                className="min-h-[44px] px-4 py-2.5 bg-white/10 hover:bg-white/20 text-white text-sm font-medium rounded-lg"
              >
                {t('levelTest.signInSave')}
              </button>
            )}
            {saving && <span className="text-xs text-slate-300">{t('levelTest.savingProfile')}</span>}
            <button
              type="button"
              onClick={() => {
                setAnswers({});
                setSubmitted(false);
              }}
              className="min-h-[44px] px-3.5 py-2.5 text-xs font-medium text-slate-300 hover:text-white inline-flex items-center gap-1.5"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>{t('levelTest.retake')}</span>
            </button>
          </div>
        </div>
      )}

      <div className="space-y-5">
        {LEVEL_TEST_QUESTIONS.map((q, index) => {
          const picked = answers[q.id];
          const isCorrect = picked === q.correctAnswer;

          return (
            <div
              key={q.id}
              className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-xl p-4 sm:p-6 space-y-4 min-w-0 break-words"
            >
              <div className="flex flex-wrap items-start justify-between gap-2 sm:gap-4">
                <h3 className="text-base font-semibold text-[var(--theme-text-primary)] min-w-0">
                  <span className="font-mono-tabular text-[var(--theme-text-secondary)] mr-2">
                    {String(index + 1).padStart(2, '0')}.
                  </span>
                  {q.prompt}
                </h3>
                {submitted && (
                  <span
                    className={`text-xs font-semibold whitespace-nowrap ${
                      isCorrect ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-700 dark:text-rose-400'
                    }`}
                  >
                    {isCorrect ? t('common.correct') : t('levelTest.answerLabel', { answer: q.correctAnswer })}
                  </span>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {q.options.map((opt) => {
                  const active = picked === opt;
                  return (
                    <button
                      key={opt}
                      type="button"
                      disabled={submitted}
                      onClick={() => setAnswers((prev) => ({ ...prev, [q.id]: opt }))}
                      className={`min-h-[46px] text-left px-4 py-3 rounded-lg border text-sm transition-colors flex items-center justify-between gap-2 min-w-0 ${
                        submitted
                          ? opt === q.correctAnswer
                            ? 'bg-emerald-50 dark:bg-emerald-950/45 border-emerald-300 dark:border-emerald-700 text-emerald-900 dark:text-emerald-200 font-medium'
                            : active
                              ? 'bg-rose-50 dark:bg-rose-950/45 border-rose-300 dark:border-rose-700 text-rose-900 dark:text-rose-200'
                              : 'bg-[var(--theme-hover-bg)] border-[var(--theme-border)] text-[var(--theme-text-secondary)]'
                          : active
                            ? 'bg-[var(--theme-button-bg)] border-[var(--theme-button-bg)] text-[var(--theme-button-text)] font-medium'
                            : 'bg-[var(--theme-card-bg)] border-[var(--theme-border)] text-[var(--theme-text-primary)] hover:border-blue-500/50'
                      }`}
                    >
                      <span className="min-w-0 break-words">{opt}</span>
                      {active && !submitted && <CheckCircle2 className="w-4 h-4 opacity-80 shrink-0" />}
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>

      {!submitted && (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-4">
          <p className="text-xs text-[var(--theme-text-secondary)]">
            {answeredCount < totalCount
              ? t('levelTest.moreNeeded', { remaining: totalCount - answeredCount })
              : t('levelTest.readyEval')}
          </p>
          <button
            type="button"
            onClick={handleSubmit}
            className="w-full sm:w-auto min-h-[46px] px-6 py-3 bg-[var(--theme-button-bg)] hover:opacity-90 text-[var(--theme-button-text)] text-sm font-semibold rounded-lg transition-opacity"
          >
            {t('levelTest.calculateBtn')}
          </button>
        </div>
      )}
    </main>
  );
}
