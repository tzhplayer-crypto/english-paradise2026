import React, { useMemo, useState } from 'react';
import {
  ArrowRight,
  Bookmark,
  BookMarked,
  BookOpen,
  Plus,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { timestampToMillis, useApp } from '../../context/AppContext';
import type { SavedMaterialCategory, SkillModule } from '../../types';

const CATEGORY_LABEL: Record<SavedMaterialCategory, string> = {
  lesson: 'Bookmarked Lesson',
  vocabulary: 'Vocabulary',
  grammar: 'Grammar Note',
};

export function SavedLessonsPanel() {
  const { savedMaterials, saveMaterialItem, deleteSavedMaterial, navigate } = useApp();

  const [categoryFilter, setCategoryFilter] = useState<'all' | SavedMaterialCategory>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [composerOpen, setComposerOpen] = useState(false);

  const [newCategory, setNewCategory] = useState<'vocabulary' | 'grammar'>('vocabulary');
  const [newModule, setNewModule] = useState<SkillModule>('reading');
  const [newTitle, setNewTitle] = useState('');
  const [newSubtitle, setNewSubtitle] = useState('');
  const [newContent, setNewContent] = useState('');
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const counts = useMemo(() => {
    let lesson = 0;
    let vocabulary = 0;
    let grammar = 0;
    for (const m of savedMaterials) {
      if (m.category === 'lesson') lesson += 1;
      else if (m.category === 'vocabulary') vocabulary += 1;
      else if (m.category === 'grammar') grammar += 1;
    }
    return { all: savedMaterials.length, lesson, vocabulary, grammar };
  }, [savedMaterials]);

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return savedMaterials.filter((item) => {
      if (categoryFilter !== 'all' && item.category !== categoryFilter) return false;
      if (!q) return true;
      return (
        item.title.toLowerCase().includes(q) ||
        (item.subtitle || '').toLowerCase().includes(q) ||
        item.content.toLowerCase().includes(q) ||
        (item.module || '').toLowerCase().includes(q)
      );
    });
  }, [categoryFilter, savedMaterials, searchQuery]);

  const handleSaveCustomNote = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    if (!newTitle.trim() || !newContent.trim()) {
      setErrorMsg('Please enter both a title/term and explanation.');
      return;
    }
    setSaving(true);
    try {
      await saveMaterialItem({
        category: newCategory,
        module: newModule,
        title: newTitle,
        subtitle: newSubtitle,
        content: newContent,
      });
      setNewTitle('');
      setNewSubtitle('');
      setNewContent('');
      setComposerOpen(false);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to save material.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-5 sm:p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-[var(--theme-border)] pb-4">
          <div>
            <h2 className="text-lg font-semibold text-[var(--theme-text-primary)]">My Saved Lessons & Notes</h2>
            <p className="text-xs text-[var(--theme-text-secondary)] mt-0.5">
              Private study library scoped to your account — bookmarked lessons, vocabulary, and grammar rules.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setComposerOpen((v) => !v)}
            className="min-h-[40px] px-4 py-2 bg-[var(--theme-button-bg)] hover:opacity-90 text-[var(--theme-button-text)] text-xs font-semibold rounded-lg inline-flex items-center gap-2 shrink-0 transition-opacity"
          >
            {composerOpen ? <X className="w-4 h-4" /> : <Plus className="w-4 h-4" />}
            <span>{composerOpen ? 'Close Note Form' : 'Add Vocabulary or Grammar Note'}</span>
          </button>
        </div>

        {/* Inline Personal Vocabulary / Grammar Composer */}
        {composerOpen && (
          <form
            onSubmit={handleSaveCustomNote}
            className="p-4 sm:p-5 rounded-xl bg-[var(--theme-page-bg)] border border-[var(--theme-border)] space-y-4"
          >
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-semibold text-[var(--theme-text-primary)] mb-1">
                  Category
                </label>
                <select
                  value={newCategory}
                  onChange={(e) => setNewCategory(e.target.value as 'vocabulary' | 'grammar')}
                  className="w-full min-h-[40px] px-3 py-2 text-sm bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg"
                >
                  <option value="vocabulary">Vocabulary Word / Phrase</option>
                  <option value="grammar">Grammar Note / Rule</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-[var(--theme-text-primary)] mb-1">
                  Skill Module
                </label>
                <select
                  value={newModule}
                  onChange={(e) => setNewModule(e.target.value as SkillModule)}
                  className="w-full min-h-[40px] px-3 py-2 text-sm bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg"
                >
                  <option value="reading">Reading</option>
                  <option value="listening">Listening</option>
                  <option value="speaking">Speaking</option>
                  <option value="writing">Writing</option>
                  <option value="grammar">Grammar</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-[var(--theme-text-primary)] mb-1">
                  {newCategory === 'vocabulary' ? 'Part of Speech (Optional)' : 'Topic / Level (Optional)'}
                </label>
                <input
                  type="text"
                  maxLength={160}
                  placeholder={newCategory === 'vocabulary' ? 'e.g., verb / noun' : 'e.g., B2 Conditionals'}
                  value={newSubtitle}
                  onChange={(e) => setNewSubtitle(e.target.value)}
                  className="w-full min-h-[40px] px-3 py-2 text-sm bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-[var(--theme-text-primary)] mb-1">
                {newCategory === 'vocabulary' ? 'Word or Expression' : 'Grammar Rule Title'}
              </label>
              <input
                type="text"
                maxLength={200}
                required
                placeholder={
                  newCategory === 'vocabulary'
                    ? 'e.g., articulate'
                    : 'e.g., Mixed Third/Second Conditionals'
                }
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                className="w-full min-h-[40px] px-3 py-2 text-sm bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-[var(--theme-text-primary)] mb-1">
                {newCategory === 'vocabulary' ? 'Definition & Example Sentence' : 'Explanation & Examples'}
              </label>
              <textarea
                rows={3}
                maxLength={4000}
                required
                placeholder={
                  newCategory === 'vocabulary'
                    ? 'Write the meaning and a sample sentence...'
                    : 'Summarize the grammar structure and key example sentences...'
                }
                value={newContent}
                onChange={(e) => setNewContent(e.target.value)}
                className="w-full p-3 text-sm bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg"
              />
            </div>

            {errorMsg && (
              <p className="text-xs text-rose-700 dark:text-rose-400">{errorMsg}</p>
            )}

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setComposerOpen(false)}
                className="min-h-[40px] px-4 py-2 border border-[var(--theme-border)] bg-[var(--theme-card-bg)] hover:bg-[var(--theme-hover-bg)] rounded-lg text-xs font-semibold text-[var(--theme-text-primary)]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="min-h-[40px] px-5 py-2 bg-[var(--theme-button-bg)] text-[var(--theme-button-text)] rounded-lg text-xs font-semibold disabled:opacity-60"
              >
                {saving ? 'Saving...' : 'Save to My Library'}
              </button>
            </div>
          </form>
        )}

        {/* Filter Tabs & Search */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="flex flex-wrap gap-1.5 p-1 bg-[var(--theme-hover-bg)] rounded-lg">
            {(
              [
                { id: 'all', label: `All (${counts.all})` },
                { id: 'lesson', label: `Bookmarked Lessons (${counts.lesson})` },
                { id: 'vocabulary', label: `Vocabulary (${counts.vocabulary})` },
                { id: 'grammar', label: `Grammar Notes (${counts.grammar})` },
              ] as const
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setCategoryFilter(t.id)}
                className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap transition-colors ${
                  categoryFilter === t.id
                    ? 'bg-[var(--theme-card-bg)] text-[var(--theme-text-primary)] shadow-xs'
                    : 'text-[var(--theme-text-secondary)] hover:text-[var(--theme-text-primary)]'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          <div className="relative w-full md:w-72">
            <Search className="w-4 h-4 text-[var(--theme-text-secondary)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search saved materials..."
              className="w-full min-h-[40px] pl-9 pr-3 py-1.5 text-sm bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg focus:border-blue-500 focus:outline-none"
            />
          </div>
        </div>

        {/* Saved Items Grid */}
        {filteredItems.length === 0 ? (
          <div className="py-10 text-center space-y-3 text-sm text-[var(--theme-text-secondary)]">
            <Bookmark className="w-6 h-6 mx-auto opacity-60" />
            <p>
              {savedMaterials.length === 0
                ? 'You have not saved any lessons, vocabulary words, or grammar notes yet.'
                : 'No saved items match your current filter.'}
            </p>
            <button
              type="button"
              onClick={() => navigate({ name: 'module', module: 'reading' })}
              className="min-h-[40px] px-4 py-2 bg-[var(--theme-button-bg)] text-[var(--theme-button-text)] text-xs font-semibold rounded-lg"
            >
              Browse Skill Lessons
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {filteredItems.map((item) => {
              const savedMs = timestampToMillis(item.updatedAt || item.createdAt);
              const dateLabel =
                savedMs > 0
                  ? new Date(savedMs).toLocaleDateString(undefined, {
                      month: 'short',
                      day: 'numeric',
                    })
                  : '';
              const Icon =
                item.category === 'lesson'
                  ? BookMarked
                  : item.category === 'grammar'
                    ? Sparkles
                    : BookOpen;

              return (
                <article
                  key={item.id}
                  className="p-4 sm:p-5 rounded-xl border border-[var(--theme-border)] bg-[var(--theme-page-bg)] flex flex-col justify-between gap-4 min-w-0"
                >
                  <div className="space-y-2 min-w-0">
                    <div className="flex items-center justify-between gap-2">
                      <div className="text-xs text-[var(--theme-text-secondary)] flex flex-wrap items-center gap-x-1.5 gap-y-0.5 min-w-0">
                        <Icon className="w-3.5 h-3.5 text-[var(--theme-accent)] shrink-0" />
                        <span className="font-semibold text-[var(--theme-accent)]">
                          {CATEGORY_LABEL[item.category]}
                        </span>
                        {item.module && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="capitalize">{item.module}</span>
                          </>
                        )}
                        {item.subtitle && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="truncate">{item.subtitle}</span>
                          </>
                        )}
                      </div>
                      {dateLabel && (
                        <span className="text-[11px] font-mono-tabular text-[var(--theme-text-secondary)] shrink-0">
                          {dateLabel}
                        </span>
                      )}
                    </div>

                    <h3 className="text-base font-semibold text-[var(--theme-text-primary)] break-words">
                      {item.title}
                    </h3>
                    <p className="text-xs sm:text-sm text-[var(--theme-text-secondary)] leading-relaxed whitespace-pre-line break-words">
                      {item.content}
                    </p>
                  </div>

                  <div className="flex items-center justify-between gap-3 pt-3 border-t border-[var(--theme-border)]">
                    {item.lessonId && item.module ? (
                      <button
                        type="button"
                        onClick={() =>
                          navigate({
                            name: 'module',
                            module: item.module!,
                            lessonId: item.lessonId,
                          })
                        }
                        className="min-h-[36px] text-xs font-semibold text-[#1D4ED8] dark:text-blue-400 hover:underline inline-flex items-center gap-1"
                      >
                        <span>Open Lesson</span>
                        <ArrowRight className="w-3.5 h-3.5" />
                      </button>
                    ) : (
                      <span className="text-[11px] text-[var(--theme-text-secondary)]">Personal Note</span>
                    )}

                    <button
                      type="button"
                      onClick={() => deleteSavedMaterial(item.id)}
                      className="min-h-[36px] px-2.5 py-1 rounded-lg text-xs font-medium text-rose-700 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 inline-flex items-center gap-1"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>{item.category === 'lesson' ? 'Unbookmark' : 'Remove'}</span>
                    </button>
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
