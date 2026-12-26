import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  Edit3,
  Eye,
  EyeOff,
  FilePlus2,
  Image as ImageIcon,
  Plus,
  Trash2,
  Upload,
} from 'lucide-react';
import { sanitizeId, useApp } from '../../context/AppContext';
import { GENERATED_IMAGES } from '../../data/defaultSeed';
import { sanitizeDisplayUrl, uploadScopedFile } from '../../utils/mediaUpload';
import {
  buildCustomPageHref,
  validateCustomPageSlug,
} from '../../utils/pageRegistry';
import { isBurmeseCmsDoc } from '../../i18n/burmeseCms';
import { DestinationSelector } from '../common/DestinationSelector';
import { InlineHyperlinkEditor } from '../common/InlineHyperlinkEditor';
import type {
  CanvasElement,
  PageSection,
  PageSectionType,
  SitePage,
} from '../../types';

const SECTION_PRESETS: {
  type: PageSectionType;
  label: string;
  desc: string;
}[] = [
  {
    type: 'rich_content',
    label: 'Custom Content & Image Section',
    desc: 'Flexible headline, description, uploaded photo, and optional CTA button.',
  },
  {
    type: 'custom_grid',
    label: 'Feature / Card Grid Section',
    desc: 'Responsive 3-column cards with image, subtitle, description, and link.',
  },
  {
    type: 'media_showcase',
    label: 'Media & Video Showcase',
    desc: 'Section featuring headline, story text, image or embedded video.',
  },
  {
    type: 'cta_banner',
    label: 'Call-to-Action Banner',
    desc: 'High-contrast full-width callout banner with primary action button.',
  },
  {
    type: 'categories',
    label: '5 Skill Modules Grid',
    desc: 'Listening, Reading, Speaking, Writing, and Grammar showcase cards.',
  },
  {
    type: 'levels',
    label: 'Learning Levels (A1–C2) Showcase',
    desc: 'Interactive CEFR proficiency filter and level diagnostic callout.',
  },
  {
    type: 'why_choose',
    label: 'Why Choose English Paradise Highlights',
    desc: 'Numbered highlight cards explaining teaching standards.',
  },
  {
    type: 'membership',
    label: 'Lifetime Membership Section',
    desc: 'One-time 10,000 MMK Lifetime Membership promotional card.',
  },
  {
    type: 'testimonials',
    label: 'Student Testimonials',
    desc: 'Editable student outcomes and verified learner reviews.',
  },
  {
    type: 'faq',
    label: 'FAQ Accordion',
    desc: 'Expandable question-and-answer block for visitors.',
  },
];

function buildSectionPreset(type: PageSectionType, customName: string): PageSection {
  const id = `sec_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
  const name = customName.trim() || 'Custom Section';

  if (type === 'cta_banner') {
    return {
      id,
      type,
      name,
      visible: true,
      styles: {
        backgroundColor: '#0F2342',
        paddingTop: 64,
        paddingBottom: 64,
        maxWidth: '1000px',
        textAlign: 'center',
      },
      elements: [
        {
          id: `${id}_h`,
          type: 'heading',
          role: 'section_title',
          content: name,
          styles: {
            fontFamily: 'Fraunces',
            fontSize: 34,
            fontWeight: '600',
            color: '#FFFFFF',
            textAlign: 'center',
            lineHeight: 1.2,
          },
        },
        {
          id: `${id}_p`,
          type: 'text',
          role: 'section_subtitle',
          content: 'Describe your announcement, enrollment window, or study track here.',
          styles: {
            fontFamily: 'Plus Jakarta Sans',
            fontSize: 16,
            fontWeight: '400',
            color: '#CBD5E1',
            textAlign: 'center',
            lineHeight: 1.6,
          },
        },
        {
          id: `${id}_btn`,
          type: 'button',
          role: 'primary_cta',
          content: 'Explore Membership',
          href: '/membership',
          styles: {
            backgroundColor: '#C27803',
            color: '#FFFFFF',
            borderRadius: 8,
            paddingX: 28,
            paddingY: 14,
            fontSize: 15,
            fontWeight: '600',
            hoverEffect: 'darken',
          },
        },
      ],
    };
  }

  if (type === 'custom_grid' || type === 'why_choose' || type === 'testimonials' || type === 'faq') {
    return {
      id,
      type,
      name,
      visible: true,
      styles: {
        backgroundColor: '#FAFBFD',
        paddingTop: 64,
        paddingBottom: 64,
        maxWidth: '1200px',
        textAlign: 'left',
      },
      elements: [
        {
          id: `${id}_title`,
          type: 'heading',
          role: 'section_title',
          content: name,
          styles: {
            fontFamily: 'Fraunces',
            fontSize: 32,
            fontWeight: '600',
            color: '#0F2342',
            textAlign: 'left',
            lineHeight: 1.2,
          },
        },
        {
          id: `${id}_sub`,
          type: 'text',
          role: 'section_subtitle',
          content: 'Edit the description and cards below to customize this section.',
          styles: {
            fontFamily: 'Plus Jakarta Sans',
            fontSize: 16,
            fontWeight: '400',
            color: '#475569',
            textAlign: 'left',
            lineHeight: 1.6,
          },
        },
      ],
      items: [
        {
          id: `${id}_item1`,
          title: type === 'faq' ? 'How do I start learning?' : 'Feature Highlight 1',
          description: 'Replace this description with details tailored for English Paradise learners.',
          ...(type !== 'faq' ? { subtitle: 'Core Benefit' } : {}),
          ...(type === 'custom_grid'
            ? { imageUrl: GENERATED_IMAGES.listening, href: '/listening' }
            : {}),
        },
        {
          id: `${id}_item2`,
          title: type === 'faq' ? 'Do I keep lifetime access?' : 'Feature Highlight 2',
          description: 'Add a second point, card, or question for students to explore.',
          ...(type !== 'faq' ? { subtitle: 'Guided Study' } : {}),
          ...(type === 'custom_grid'
            ? { imageUrl: GENERATED_IMAGES.writing, href: '/writing' }
            : {}),
        },
      ],
    };
  }

  return {
    id,
    type,
    name,
    visible: true,
    styles: {
      backgroundColor: '#FFFFFF',
      paddingTop: 64,
      paddingBottom: 64,
      maxWidth: '1200px',
      textAlign: 'left',
    },
    elements: [
      {
        id: `${id}_h`,
        type: 'heading',
        role: 'section_title',
        content: name,
        styles: {
          fontFamily: 'Fraunces',
          fontSize: 32,
          fontWeight: '600',
          color: '#0F2342',
          textAlign: 'left',
          lineHeight: 1.2,
        },
      },
      {
        id: `${id}_p`,
        type: 'text',
        role: 'section_subtitle',
        content: 'Share your custom story, curriculum highlights, or study tips here.',
        styles: {
          fontFamily: 'Plus Jakarta Sans',
          fontSize: 16,
          fontWeight: '400',
          color: '#475569',
          textAlign: 'left',
          lineHeight: 1.65,
        },
      },
      {
        id: `${id}_img`,
        type: 'image',
        src: GENERATED_IMAGES.hero,
        alt: `${name} visual`,
        styles: {
          width: '100%',
          height: '320px',
          borderRadius: 12,
          objectFit: 'cover',
          objectPosition: 'center',
        },
      },
      {
        id: `${id}_btn`,
        type: 'button',
        role: 'primary_cta',
        content: 'Explore Skill Modules',
        href: '/listening',
        styles: {
          backgroundColor: '#0F2342',
          color: '#FFFFFF',
          borderRadius: 8,
          paddingX: 24,
          paddingY: 12,
          fontSize: 14,
          fontWeight: '600',
          hoverEffect: 'darken',
        },
      },
    ],
  };
}

export function SectionManagerPanel({
  onToast,
}: {
  onToast: (msg: string) => void;
}) {
  const {
    firebaseUser,
    sitePages,
    mediaItems,
    loadingPublic,
    saveSitePage,
    deleteSitePage,
    addMediaItem,
    navigate,
  } = useApp();

  const [selectedPageId, setSelectedPageId] = useState<string>('home');
  const activePage = sitePages.find((p) => p.id === selectedPageId) || sitePages[0];
  const [selectedSectionId, setSelectedSectionId] = useState<string>(
    activePage?.sections[0]?.id || ''
  );

  // Add Section State
  const [showAddForm, setShowAddForm] = useState(false);
  const [newSectionName, setNewSectionName] = useState('');
  const [newSectionType, setNewSectionType] = useState<PageSectionType>('rich_content');

  // Add Custom Page State
  const [showNewPageForm, setShowNewPageForm] = useState(false);
  const [newPageTitle, setNewPageTitle] = useState('');
  const [newPageSlug, setNewPageSlug] = useState('');

  // Saving / Upload State
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [uploadingImageKey, setUploadingImageKey] = useState<string | null>(null);
  const [confirmDeleteSectionId, setConfirmDeleteSectionId] = useState<string | null>(null);

  // Keep selected section synced when switching pages
  useEffect(() => {
    if (!activePage) return;
    if (!activePage.sections.some((s) => s.id === selectedSectionId)) {
      setSelectedSectionId(activePage.sections[0]?.id || '');
    }
  }, [activePage, selectedSectionId]);

  const [draftSection, setDraftSection] = useState<PageSection | null>(null);
  const [sectionDirty, setSectionDirty] = useState(false);
  const liveSection =
    activePage?.sections.find((s) => s.id === selectedSectionId) || null;
  const selectionKey = `${activePage?.id || ''}::${liveSection?.id || ''}`;
  const prevSelectionRef = useRef(selectionKey);

  useEffect(() => {
    const selectionChanged = prevSelectionRef.current !== selectionKey;
    prevSelectionRef.current = selectionKey;
    if (selectionChanged || !sectionDirty) {
      setDraftSection(liveSection ? structuredClone(liveSection) : null);
      if (selectionChanged) {
        setSectionDirty(false);
        setSaveError('');
      }
    }
  }, [selectionKey, liveSection, sectionDirty]);

  const applyDraftChange = (updater: (prev: PageSection) => PageSection) => {
    setSectionDirty(true);
    setDraftSection((prev) => (prev ? updater(prev) : prev));
  };

  if (!activePage) {
    return (
      <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-6 text-sm text-[var(--theme-text-secondary)]">
        Loading website pages...
      </div>
    );
  }

  const persistSections = async (nextSections: PageSection[], msg: string) => {
    if (loadingPublic) {
      const warn = 'Website data is still loading. Please wait a moment and try again.';
      setSaveError(warn);
      onToast(warn);
      return;
    }
    setSaving(true);
    setSaveError('');
    try {
      const updatedPage: SitePage = {
        ...activePage,
        sections: nextSections,
        updatedBy: firebaseUser?.uid || 'admin',
      };
      await saveSitePage(updatedPage);
      setSectionDirty(false);
      onToast(msg);
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'Unable to save page sections.';
      setSaveError(errMsg);
      onToast(errMsg);
    } finally {
      setSaving(false);
    }
  };

  const handleMoveSection = async (index: number, delta: -1 | 1) => {
    const nextIdx = index + delta;
    if (nextIdx < 0 || nextIdx >= activePage.sections.length) return;
    const copy = [...activePage.sections];
    const [moved] = copy.splice(index, 1);
    copy.splice(nextIdx, 0, moved);
    await persistSections(copy, `Reordered "${moved.name}".`);
  };

  const handleToggleVisibility = async (sectionId: string) => {
    const target = activePage.sections.find((s) => s.id === sectionId);
    if (!target) return;
    const next = activePage.sections.map((s) =>
      s.id === sectionId ? { ...s, visible: !s.visible } : s
    );
    if (draftSection && draftSection.id === sectionId) {
      setDraftSection({ ...draftSection, visible: !target.visible });
    }
    await persistSections(
      next,
      !target.visible ? `Shown "${target.name}".` : `Hidden "${target.name}".`
    );
  };

  const handleDeleteSection = async (sectionId: string) => {
    const target = activePage.sections.find((s) => s.id === sectionId);
    const next = activePage.sections.filter((s) => s.id !== sectionId);
    setConfirmDeleteSectionId(null);
    if (selectedSectionId === sectionId) {
      setSelectedSectionId(next[0]?.id || '');
    }
    await persistSections(next, `Deleted section "${target?.name || 'Section'}".`);
  };

  const handleAddSection = async (e: React.FormEvent) => {
    e.preventDefault();
    const created = buildSectionPreset(
      newSectionType,
      newSectionName.trim() ||
        SECTION_PRESETS.find((p) => p.type === newSectionType)?.label ||
        'Custom Section'
    );
    const next = [...activePage.sections, created];
    setSelectedSectionId(created.id);
    setDraftSection(created);
    setNewSectionName('');
    setShowAddForm(false);
    await persistSections(next, `Added new section "${created.name}".`);
  };

  const handleCreateCustomPage = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanTitle = newPageTitle.trim();
    if (!cleanTitle) return;
    const slugCheck = validateCustomPageSlug(newPageSlug.trim(), sitePages, {
      fallbackTitle: cleanTitle,
    });
    if (!slugCheck.ok) {
      onToast(slugCheck.error);
      return;
    }
    const slug = slugCheck.slug;
    const id = sanitizeId(slug);
    const firstSec = buildSectionPreset('rich_content', cleanTitle);
    const newPage: SitePage = {
      id,
      slug,
      title: cleanTitle,
      description: `Custom page: ${cleanTitle}`,
      isPublished: true,
      isSystemPage: false,
      sections: [firstSec],
      updatedBy: firebaseUser?.uid || 'admin',
    };
    setSaving(true);
    try {
      await saveSitePage(newPage);
      setSelectedPageId(newPage.id);
      setSelectedSectionId(firstSec.id);
      setNewPageTitle('');
      setNewPageSlug('');
      setShowNewPageForm(false);
      onToast(`Created custom page "${newPage.title}" (${buildCustomPageHref(newPage.slug)}).`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to create custom page.');
    } finally {
      setSaving(false);
    }
  };

  const handleUploadSectionImage = async (
    file: File,
    uploadKey: string,
    onUrl: (url: string) => void
  ) => {
    setUploadingImageKey(uploadKey);
    try {
      const uploaded = await uploadScopedFile(file, 'public');
      if (firebaseUser) {
        await addMediaItem({
          id: sanitizeId(`media_sec_${Date.now()}`),
          name: file.name,
          url: uploaded.url,
          category: 'image',
          mimeType: uploaded.mimeType,
          sizeBytes: uploaded.sizeBytes,
          altText: file.name,
          isPublished: true,
          uploadedBy: firebaseUser.uid,
        });
      }
      onUrl(uploaded.url);
      onToast(`Uploaded image "${file.name}". Click Save Section Changes to publish.`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to upload section image.');
    } finally {
      setUploadingImageKey(null);
    }
  };

  const updateDraftElement = (elementId: string, patch: Partial<CanvasElement>) => {
    applyDraftChange((prev) => ({
      ...prev,
      elements: prev.elements.map((el) =>
        el.id === elementId ? { ...el, ...patch } : el
      ),
    }));
  };

  const addImageToDraftSection = () => {
    if (!draftSection) return;
    const newImg: CanvasElement = {
      id: `el_img_${Date.now()}`,
      type: 'image',
      src: GENERATED_IMAGES.hero,
      alt: `${draftSection.name} visual`,
      styles: {
        width: '100%',
        height: '320px',
        borderRadius: 12,
        objectFit: 'cover',
        objectPosition: 'center',
      },
    };
    applyDraftChange((prev) => ({
      ...prev,
      elements: [...prev.elements, newImg],
    }));
  };

  const addTextToDraftSection = () => {
    if (!draftSection) return;
    const newText: CanvasElement = {
      id: `el_txt_${Date.now()}`,
      type: 'text',
      content: 'Additional paragraph content for this section.',
      styles: {
        fontFamily: 'Plus Jakarta Sans',
        fontSize: 16,
        fontWeight: '400',
        color: '#475569',
        textAlign: 'left',
        lineHeight: 1.65,
      },
    };
    applyDraftChange((prev) => ({
      ...prev,
      elements: [...prev.elements, newText],
    }));
  };

  const handleSaveDraftSection = async () => {
    if (!draftSection) return;
    const next = activePage.sections.map((s) =>
      s.id === draftSection.id ? draftSection : s
    );
    await persistSections(next, `Saved section "${draftSection.name}" to live site.`);
  };

  return (
    <div className="space-y-6">
      {/* Page Selector & Actions Bar */}
      <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-4 sm:p-6 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold text-[var(--theme-text-primary)]">
              Website Section & Page Manager
            </h2>
            <p className="text-xs text-[var(--theme-text-secondary)] mt-0.5">
              Add custom sections, edit titles, descriptions, upload section images, reorder blocks, or hide/show any section live.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setShowNewPageForm((v) => !v)}
              className="px-3.5 py-2 border border-[var(--theme-border)] hover:bg-[var(--theme-hover-bg)] text-[var(--theme-text-primary)] text-xs font-semibold rounded-lg inline-flex items-center gap-1.5"
            >
              <FilePlus2 className="w-3.5 h-3.5" />
              <span>New Custom Page</span>
            </button>
            <button
              type="button"
              onClick={() => setShowAddForm((v) => !v)}
              className="px-3.5 py-2 bg-[var(--theme-button-bg)] hover:opacity-90 text-[var(--theme-button-text)] text-xs font-semibold rounded-lg inline-flex items-center gap-1.5"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add New Section</span>
            </button>
            <button
              type="button"
              onClick={() => navigate({ name: 'editor', pageId: activePage.id })}
              className="px-3.5 py-2 bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold rounded-lg inline-flex items-center gap-1.5"
            >
              <Edit3 className="w-3.5 h-3.5" />
              <span>Open Full Visual Canvas</span>
            </button>
          </div>
        </div>

        {/* Page Tabs */}
        <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-[var(--theme-border)]">
          <span className="text-xs font-semibold text-[var(--theme-text-secondary)] mr-1">Editing Page:</span>
          {sitePages
            .filter((pg) => !isBurmeseCmsDoc(pg))
            .map((pg) => (
            <button
              key={pg.id}
              type="button"
              onClick={() => setSelectedPageId(pg.id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors ${
                pg.id === activePage.id
                  ? 'bg-[var(--theme-button-bg)] text-[var(--theme-button-text)] border-[var(--theme-button-bg)]'
                  : 'bg-[var(--theme-hover-bg)] text-[var(--theme-text-primary)] border-[var(--theme-border)] hover:opacity-85'
              }`}
            >
              {pg.title}{' '}
              {!pg.isSystemPage ? `(${buildCustomPageHref(pg.slug)}${pg.isPublished === false ? ' · Draft' : ''})` : ''}
            </button>
          ))}
          {!activePage.isSystemPage && (
            <div className="ml-auto flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={async () => {
                  const nextPublished = activePage.isPublished === false;
                  await saveSitePage({ ...activePage, isPublished: nextPublished });
                  onToast(
                    nextPublished
                      ? `Published "${activePage.title}". It is now visible in destination selectors.`
                      : `Set "${activePage.title}" to Draft. It is hidden from public destination selectors.`
                  );
                }}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold border inline-flex items-center gap-1 ${
                  activePage.isPublished === false
                    ? 'border-amber-300 dark:border-amber-700 text-amber-700 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/40'
                    : 'border-emerald-300 dark:border-emerald-700 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/40'
                }`}
              >
                {activePage.isPublished === false ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                <span>{activePage.isPublished === false ? 'Publish Page' : 'Published'}</span>
              </button>
              <button
                type="button"
                onClick={async () => {
                  const deletedTitle = activePage.title;
                  await deleteSitePage(activePage.id);
                  setSelectedPageId('home');
                  onToast(`Deleted custom page "${deletedTitle}".`);
                }}
                className="px-3 py-1.5 rounded-lg text-xs font-semibold border border-rose-200 dark:border-rose-800/70 text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/40 inline-flex items-center gap-1"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Delete Page</span>
              </button>
            </div>
          )}
        </div>

        {/* Create Custom Page Drawer */}
        {showNewPageForm && (
          <form
            onSubmit={handleCreateCustomPage}
            className="p-4 rounded-xl bg-[var(--theme-page-bg)] border border-[var(--theme-border)] space-y-3"
          >
            <div className="text-xs font-semibold text-[var(--theme-text-primary)]">Create New Website Page</div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
              <div>
                <label className="block text-[11px] font-semibold text-[var(--theme-text-secondary)] mb-1">
                  Page Title
                </label>
                <input
                  type="text"
                  required
                  placeholder="e.g. IELTS Preparation"
                  value={newPageTitle}
                  onChange={(e) => setNewPageTitle(e.target.value)}
                  className="w-full px-3 py-2 text-xs border border-[var(--theme-border)] rounded-lg bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)]"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-[var(--theme-text-secondary)] mb-1">
                  URL Slug (optional)
                </label>
                <input
                  type="text"
                  placeholder="ielts-preparation"
                  value={newPageSlug}
                  onChange={(e) => setNewPageSlug(e.target.value)}
                  className="w-full px-3 py-2 text-xs border border-[var(--theme-border)] rounded-lg bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] font-mono-tabular"
                />
              </div>
              <div className="flex gap-2">
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 bg-[var(--theme-button-bg)] hover:opacity-90 text-[var(--theme-button-text)] text-xs font-semibold rounded-lg"
                >
                  Create Page
                </button>
                <button
                  type="button"
                  onClick={() => setShowNewPageForm(false)}
                  className="px-3 py-2 border border-[var(--theme-border)] text-[var(--theme-text-primary)] hover:bg-[var(--theme-hover-bg)] text-xs rounded-lg"
                >
                  Cancel
                </button>
              </div>
            </div>
          </form>
        )}

        {/* Add Section Drawer */}
        {showAddForm && (
          <form
            onSubmit={handleAddSection}
            className="p-4 rounded-xl bg-[var(--theme-page-bg)] border border-amber-200 dark:border-amber-800/70 space-y-3"
          >
            <div className="text-xs font-semibold text-[var(--theme-text-primary)]">
              Add Section to "{activePage.title}"
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
              <div className="sm:col-span-4">
                <label className="block text-[11px] font-semibold text-[var(--theme-text-secondary)] mb-1">
                  Section Name
                </label>
                <input
                  type="text"
                  placeholder="e.g. Study Schedule Highlights"
                  value={newSectionName}
                  onChange={(e) => setNewSectionName(e.target.value)}
                  className="w-full px-3 py-2 text-xs border border-[var(--theme-border)] rounded-lg bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)]"
                />
              </div>
              <div className="sm:col-span-5">
                <label className="block text-[11px] font-semibold text-[var(--theme-text-secondary)] mb-1">
                  Section Layout Template
                </label>
                <select
                  value={newSectionType}
                  onChange={(e) => setNewSectionType(e.target.value as PageSectionType)}
                  className="w-full px-3 py-2 text-xs border border-[var(--theme-border)] rounded-lg bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)]"
                >
                  {SECTION_PRESETS.map((preset) => (
                    <option key={preset.type} value={preset.type}>
                      {preset.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="sm:col-span-3 flex gap-2">
                <button
                  type="submit"
                  disabled={saving}
                  className="flex-1 py-2 px-3 bg-[var(--theme-button-bg)] hover:opacity-90 text-[var(--theme-button-text)] text-xs font-semibold rounded-lg"
                >
                  Create Section
                </button>
                <button
                  type="button"
                  onClick={() => setShowAddForm(false)}
                  className="px-3 py-2 border border-[var(--theme-border)] text-xs rounded-lg bg-[var(--theme-card-bg)] text-[var(--theme-text-primary)] hover:bg-[var(--theme-hover-bg)]"
                >
                  Cancel
                </button>
              </div>
            </div>
            <p className="text-[11px] text-[var(--theme-text-secondary)]">
              {SECTION_PRESETS.find((p) => p.type === newSectionType)?.desc}
            </p>
          </form>
        )}
      </div>

      {/* Main Split: Ordered Section List + Selected Section Editor */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Ordered List */}
        <div className="lg:col-span-5 bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-4 sm:p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-[var(--theme-text-primary)]">
              Page Sections ({activePage.sections.length})
            </h3>
            <span className="text-[11px] text-[var(--theme-text-secondary)]">Click any section to edit</span>
          </div>

          <div className="space-y-2.5">
            {activePage.sections.map((sec, idx) => {
              const isSelected = sec.id === selectedSectionId;
              return (
                <div
                  key={sec.id}
                  onClick={() => setSelectedSectionId(sec.id)}
                  className={`p-3 rounded-xl border cursor-pointer transition-all ${
                    isSelected
                      ? 'border-[var(--theme-accent)] bg-[var(--theme-page-bg)] ring-1 ring-[var(--theme-accent)]'
                      : 'border-[var(--theme-border)] hover:border-[var(--theme-text-secondary)] bg-[var(--theme-card-bg)]'
                  } ${!sec.visible ? 'opacity-70' : ''}`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-[11px] font-mono-tabular font-semibold text-[var(--theme-text-secondary)]">
                          #{idx + 1}
                        </span>
                        <span className="text-xs font-semibold text-[var(--theme-text-primary)] truncate">
                          {sec.name}
                        </span>
                      </div>
                      <div className="text-[11px] text-[var(--theme-text-secondary)] mt-0.5 capitalize">
                        {sec.type.replace(/_/g, ' ')} ·{' '}
                        {sec.visible ? 'Visible' : 'Hidden'}
                      </div>
                    </div>

                    <div
                      className="flex items-center gap-1 shrink-0"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => handleToggleVisibility(sec.id)}
                        title={sec.visible ? 'Hide section' : 'Show section'}
                        className={`p-1.5 rounded-lg border text-xs ${
                          sec.visible
                            ? 'border-emerald-200 dark:border-emerald-800/70 text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/40'
                            : 'border-[var(--theme-border)] text-[var(--theme-text-secondary)] bg-[var(--theme-card-bg)]'
                        }`}
                      >
                        {sec.visible ? (
                          <Eye className="w-3.5 h-3.5" />
                        ) : (
                          <EyeOff className="w-3.5 h-3.5" />
                        )}
                      </button>
                      <button
                        type="button"
                        disabled={idx === 0 || saving}
                        onClick={() => handleMoveSection(idx, -1)}
                        aria-label="Move section up"
                        className="p-1.5 border border-[var(--theme-border)] rounded-lg text-[var(--theme-text-secondary)] hover:bg-[var(--theme-hover-bg)] disabled:opacity-35"
                      >
                        <ArrowUp className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={idx === activePage.sections.length - 1 || saving}
                        onClick={() => handleMoveSection(idx, 1)}
                        aria-label="Move section down"
                        className="p-1.5 border border-[var(--theme-border)] rounded-lg text-[var(--theme-text-secondary)] hover:bg-[var(--theme-hover-bg)] disabled:opacity-35"
                      >
                        <ArrowDown className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => setConfirmDeleteSectionId(sec.id)}
                        aria-label="Delete section"
                        className="p-1.5 border border-rose-200 dark:border-rose-800/70 rounded-lg text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {confirmDeleteSectionId === sec.id && (
                    <div
                      onClick={(e) => e.stopPropagation()}
                      className="mt-2.5 pt-2.5 border-t border-rose-100 dark:border-rose-900/60 flex items-center justify-between gap-2 text-[11px]"
                    >
                      <span className="text-rose-700 dark:text-rose-300 font-medium">
                        Delete "{sec.name}"?
                      </span>
                      <div className="flex gap-1.5">
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteSectionId(null)}
                          className="px-2 py-1 border border-[var(--theme-border)] rounded bg-[var(--theme-card-bg)] text-[var(--theme-text-secondary)]"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteSection(sec.id)}
                          className="px-2.5 py-1 bg-rose-700 text-white font-semibold rounded"
                        >
                          Delete
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* Right: Selected Section Content & Image Editor */}
        <div className="lg:col-span-7 bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-4 sm:p-6 space-y-5">
          {!draftSection ? (
            <div className="py-12 text-center text-sm text-[var(--theme-text-secondary)]">
              Select a section on the left or click "Add New Section" to customize its content and images.
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--theme-border)] pb-4">
                <div>
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--theme-accent)]">
                    {draftSection.type.replace(/_/g, ' ')}
                  </span>
                  <h3 className="text-base font-semibold text-[var(--theme-text-primary)]">
                    Edit "{draftSection.name}"
                  </h3>
                </div>
                <button
                  type="button"
                  disabled={saving || loadingPublic}
                  onClick={handleSaveDraftSection}
                  className="px-4 py-2 bg-[var(--theme-button-bg)] hover:opacity-90 text-[var(--theme-button-text)] text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 disabled:opacity-60"
                >
                  <Check className="w-3.5 h-3.5" />
                  <span>{saving ? 'Saving...' : 'Save Section Changes'}</span>
                </button>
              </div>

              {saveError && (
                <div className="p-3 rounded-lg bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-xs text-rose-800 dark:text-rose-200">
                  {saveError}
                </div>
              )}

              {/* Section Metadata & Styling */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                <div className="sm:col-span-2">
                  <label className="block font-semibold text-[var(--theme-text-primary)] mb-1">
                    Section Name (Internal & Label)
                  </label>
                  <input
                    type="text"
                    value={draftSection.name}
                    onChange={(e) =>
                      applyDraftChange((prev) => ({ ...prev, name: e.target.value }))
                    }
                    className="w-full px-3 py-2 border border-[var(--theme-border)] rounded-lg bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)]"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-[var(--theme-text-primary)] mb-1">
                    Visibility
                  </label>
                  <button
                    type="button"
                    onClick={() =>
                      applyDraftChange((prev) => ({
                        ...prev,
                        visible: !prev.visible,
                      }))
                    }
                    className={`w-full py-2 px-3 rounded-lg border font-semibold inline-flex items-center justify-center gap-1.5 ${
                      draftSection.visible
                        ? 'border-emerald-200 dark:border-emerald-800/70 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300'
                        : 'border-[var(--theme-border)] bg-[var(--theme-hover-bg)] text-[var(--theme-text-secondary)]'
                    }`}
                  >
                    {draftSection.visible ? (
                      <>
                        <Eye className="w-3.5 h-3.5" />
                        <span>Visible on Site</span>
                      </>
                    ) : (
                      <>
                        <EyeOff className="w-3.5 h-3.5" />
                        <span>Hidden</span>
                      </>
                    )}
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
                <div>
                  <label className="block font-semibold text-[var(--theme-text-primary)] mb-1">
                    Background Color
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      type="color"
                      value={draftSection.styles.backgroundColor || '#FFFFFF'}
                      onChange={(e) =>
                        applyDraftChange((prev) => ({
                          ...prev,
                          styles: {
                            ...prev.styles,
                            backgroundColor: e.target.value,
                          },
                        }))
                      }
                      className="w-9 h-9 rounded border border-[var(--theme-border)] cursor-pointer bg-transparent"
                    />
                    <input
                      type="text"
                      value={draftSection.styles.backgroundColor || '#FFFFFF'}
                      onChange={(e) =>
                        applyDraftChange((prev) => ({
                          ...prev,
                          styles: {
                            ...prev.styles,
                            backgroundColor: e.target.value,
                          },
                        }))
                      }
                      className="w-full px-2.5 py-2 border border-[var(--theme-border)] rounded-lg bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] font-mono-tabular"
                    />
                  </div>
                </div>
                <div>
                  <label className="block font-semibold text-[var(--theme-text-primary)] mb-1">
                    Top Spacing (px)
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={180}
                    value={draftSection.styles.paddingTop ?? 64}
                    onChange={(e) =>
                      applyDraftChange((prev) => ({
                        ...prev,
                        styles: {
                          ...prev.styles,
                          paddingTop: Number(e.target.value),
                        },
                      }))
                    }
                    className="w-full px-3 py-2 border border-[var(--theme-border)] rounded-lg bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] font-mono-tabular"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-[var(--theme-text-primary)] mb-1">
                    Bottom Spacing (px)
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={180}
                    value={draftSection.styles.paddingBottom ?? 64}
                    onChange={(e) =>
                      applyDraftChange((prev) => ({
                        ...prev,
                        styles: {
                          ...prev.styles,
                          paddingBottom: Number(e.target.value),
                        },
                      }))
                    }
                    className="w-full px-3 py-2 border border-[var(--theme-border)] rounded-lg bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] font-mono-tabular"
                  />
                </div>
              </div>

              {/* Section Elements: Headings, Descriptions, Images, Buttons */}
              <div className="space-y-4 border-t border-[var(--theme-border)] pt-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[var(--theme-text-primary)]">
                    Section Content & Images ({draftSection.elements.length})
                  </span>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={addTextToDraftSection}
                      className="px-2.5 py-1.5 border border-[var(--theme-border)] hover:bg-[var(--theme-hover-bg)] rounded-lg text-[11px] font-semibold text-[var(--theme-text-primary)]"
                    >
                      + Add Text Block
                    </button>
                    <button
                      type="button"
                      onClick={addImageToDraftSection}
                      className="px-2.5 py-1.5 border border-[var(--theme-border)] hover:bg-[var(--theme-hover-bg)] rounded-lg text-[11px] font-semibold text-[var(--theme-text-primary)] inline-flex items-center gap-1"
                    >
                      <ImageIcon className="w-3 h-3" />
                      <span>+ Add Image</span>
                    </button>
                  </div>
                </div>

                {draftSection.elements.map((el) => {
                  if (el.type === 'heading' || el.type === 'text' || el.type === 'card') {
                    const label =
                      el.role === 'kicker'
                        ? 'Kicker / Eyebrow Label'
                        : el.role === 'headline' || el.role === 'section_title'
                          ? 'Section Headline'
                          : el.role === 'subheadline' || el.role === 'section_subtitle'
                            ? 'Section Description'
                            : el.type === 'heading'
                              ? 'Heading'
                              : 'Body Text';
                    return (
                      <div key={el.id} className="p-3 rounded-xl bg-[var(--theme-page-bg)] border border-[var(--theme-border)] space-y-2 text-xs">
                        <div className="flex items-center justify-between">
                          <label className="font-semibold text-[var(--theme-text-primary)]">{label}</label>
                          {!el.role && (
                            <button
                              type="button"
                              onClick={() =>
                                applyDraftChange((prev) => ({
                                  ...prev,
                                  elements: prev.elements.filter((x) => x.id !== el.id),
                                }))
                              }
                              className="text-rose-600 dark:text-rose-400 text-[11px] font-semibold"
                            >
                              Remove
                            </button>
                          )}
                        </div>
                        <InlineHyperlinkEditor
                          rows={el.type === 'heading' ? 2 : 3}
                          value={el.content || ''}
                          onChange={(nextVal) => updateDraftElement(el.id, { content: nextVal })}
                          textareaClassName="w-full p-2.5 border border-[var(--theme-border)] rounded-lg bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] text-sm"
                          ariaLabel={label}
                        />
                      </div>
                    );
                  }

                  if (el.type === 'button') {
                    return (
                      <div key={el.id} className="p-3 rounded-xl bg-[var(--theme-page-bg)] border border-[var(--theme-border)] space-y-2 text-xs">
                        <div className="font-semibold text-[var(--theme-text-primary)]">Action Button</div>
                        <div className="space-y-2">
                          <input
                            type="text"
                            placeholder="Button Label"
                            value={el.content || ''}
                            onChange={(e) => updateDraftElement(el.id, { content: e.target.value })}
                            className="w-full px-3 py-2 border border-[var(--theme-border)] rounded-lg bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)]"
                          />
                          <DestinationSelector
                            value={el.href || ''}
                            onChange={(nextHref) => updateDraftElement(el.id, { href: nextHref })}
                            allowEmpty={false}
                            layout="inline"
                            placeholder="/page/download or https://..."
                            selectClassName="py-2"
                            inputClassName="py-2"
                            ariaLabel="Action button destination"
                          />
                        </div>
                      </div>
                    );
                  }

                  if (el.type === 'image') {
                    const safeImg = sanitizeDisplayUrl(el.src);
                    const uploadKey = `el_${el.id}`;
                    return (
                      <div key={el.id} className="p-3.5 rounded-xl bg-[var(--theme-page-bg)] border border-[var(--theme-border)] space-y-3 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-semibold text-[var(--theme-text-primary)]">Section Image</span>
                          <div className="flex flex-wrap items-center gap-2">
                            <label className="px-3 py-1.5 bg-[var(--theme-button-bg)] text-[var(--theme-button-text)] font-semibold rounded-lg cursor-pointer inline-flex items-center gap-1.5 hover:opacity-90">
                              <Upload className="w-3.5 h-3.5" />
                              <span>
                                {uploadingImageKey === uploadKey
                                  ? 'Uploading...'
                                  : safeImg
                                    ? 'Change Image'
                                    : 'Upload Image'}
                              </span>
                              <input
                                type="file"
                                accept="image/*"
                                disabled={uploadingImageKey === uploadKey}
                                onChange={(e) => {
                                  const f = e.target.files?.[0];
                                  e.target.value = '';
                                  if (!f) return;
                                  handleUploadSectionImage(f, uploadKey, (url) =>
                                    updateDraftElement(el.id, { src: url })
                                  );
                                }}
                                className="hidden"
                              />
                            </label>
                            {!el.role && (
                              <button
                                type="button"
                                onClick={() =>
                                  applyDraftChange((prev) => ({
                                    ...prev,
                                    elements: prev.elements.filter((x) => x.id !== el.id),
                                  }))
                                }
                                className="px-2.5 py-1.5 border border-rose-200 dark:border-rose-800/70 text-rose-700 dark:text-rose-300 rounded-lg font-semibold"
                              >
                                Remove Block
                              </button>
                            )}
                          </div>
                        </div>

                        {safeImg && (
                          <img
                            src={safeImg}
                            alt={el.alt || draftSection.name}
                            referrerPolicy="no-referrer"
                            className="w-full max-h-48 object-cover rounded-lg border border-[var(--theme-border)]"
                          />
                        )}

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          <input
                            type="text"
                            placeholder="Image URL or select from Media Library"
                            value={el.src || ''}
                            onChange={(e) => updateDraftElement(el.id, { src: e.target.value })}
                            className="px-3 py-2 border border-[var(--theme-border)] rounded-lg bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] font-mono-tabular"
                          />
                          <select
                            value=""
                            onChange={(e) => {
                              if (e.target.value) {
                                updateDraftElement(el.id, { src: e.target.value });
                              }
                            }}
                            className="px-3 py-2 border border-[var(--theme-border)] rounded-lg bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)]"
                          >
                            <option value="">Choose from Media Library...</option>
                            {mediaItems
                              .filter((m) => m.category === 'image')
                              .map((m) => (
                                <option key={m.id} value={m.url}>
                                  {m.name}
                                </option>
                              ))}
                          </select>
                        </div>
                      </div>
                    );
                  }

                  if (el.type === 'video') {
                    return (
                      <div key={el.id} className="p-3 rounded-xl bg-[var(--theme-page-bg)] border border-[var(--theme-border)] space-y-2 text-xs">
                        <label className="block font-semibold text-[var(--theme-text-primary)]">
                          Section Video URL (YouTube or uploaded video)
                        </label>
                        <input
                          type="text"
                          placeholder="https://www.youtube.com/watch?v=..."
                          value={el.src || ''}
                          onChange={(e) => updateDraftElement(el.id, { src: e.target.value })}
                          className="w-full px-3 py-2 border border-[var(--theme-border)] rounded-lg bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)]"
                        />
                      </div>
                    );
                  }

                  return null;
                })}
              </div>

              {/* Section Cards / Items Editor (custom_grid, why_choose, testimonials, faq) */}
              {(draftSection.items ||
                ['custom_grid', 'why_choose', 'testimonials', 'faq'].includes(
                  draftSection.type
                )) && (
                <div className="space-y-3 border-t border-[var(--theme-border)] pt-4 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-[var(--theme-text-primary)]">
                      Section Cards / Items ({draftSection.items?.length || 0})
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        applyDraftChange((prev) => ({
                          ...prev,
                          items: [
                            ...(prev.items || []),
                            {
                              id: `item_${Date.now()}`,
                              title: 'New Card Title',
                              description: 'Add a concise description for this card.',
                              ...(prev.type !== 'faq' ? { subtitle: 'Highlight' } : {}),
                              ...(prev.type === 'custom_grid'
                                ? { imageUrl: GENERATED_IMAGES.hero, href: '/listening' }
                                : {}),
                            },
                          ],
                        }))
                      }
                      className="px-3 py-1.5 bg-[var(--theme-button-bg)] text-[var(--theme-button-text)] font-semibold rounded-lg inline-flex items-center gap-1 hover:opacity-90"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Add Card / Item</span>
                    </button>
                  </div>

                  <div className="space-y-3">
                    {(draftSection.items || []).map((item, itemIdx) => {
                      const safeCardImg = sanitizeDisplayUrl(item.imageUrl);
                      const uploadKey = `item_${item.id}`;
                      return (
                        <div
                          key={item.id}
                          className="p-3.5 rounded-xl border border-[var(--theme-border)] bg-[var(--theme-page-bg)] space-y-2.5"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold text-[var(--theme-text-primary)]">
                              Item #{itemIdx + 1}
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                applyDraftChange((prev) => ({
                                  ...prev,
                                  items: (prev.items || []).filter(
                                    (x) => x.id !== item.id
                                  ),
                                }))
                              }
                              className="text-rose-600 dark:text-rose-400 font-semibold"
                            >
                              Delete
                            </button>
                          </div>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                            <input
                              type="text"
                              placeholder="Title / Question"
                              value={item.title}
                              onChange={(e) =>
                                applyDraftChange((prev) => ({
                                  ...prev,
                                  items: (prev.items || []).map((x) =>
                                    x.id === item.id ? { ...x, title: e.target.value } : x
                                  ),
                                }))
                              }
                              className="px-3 py-2 border border-[var(--theme-border)] rounded-lg bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)]"
                            />
                            {draftSection.type !== 'faq' && (
                              <input
                                type="text"
                                placeholder="Subtitle / Badge (optional)"
                                value={item.subtitle || ''}
                                onChange={(e) =>
                                  applyDraftChange((prev) => ({
                                    ...prev,
                                    items: (prev.items || []).map((x) =>
                                      x.id === item.id
                                        ? { ...x, subtitle: e.target.value }
                                        : x
                                    ),
                                  }))
                                }
                                className="px-3 py-2 border border-[var(--theme-border)] rounded-lg bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)]"
                              />
                            )}
                          </div>
                          <textarea
                            rows={2}
                            placeholder="Description / Answer"
                            value={item.description}
                            onChange={(e) =>
                              applyDraftChange((prev) => ({
                                ...prev,
                                items: (prev.items || []).map((x) =>
                                  x.id === item.id
                                    ? { ...x, description: e.target.value }
                                    : x
                                ),
                              }))
                            }
                            className="w-full p-2.5 border border-[var(--theme-border)] rounded-lg bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)]"
                          />
                          {draftSection.type === 'custom_grid' && (
                            <div className="flex flex-wrap items-center gap-2">
                              {safeCardImg && (
                                <img
                                  src={safeCardImg}
                                  alt={item.title}
                                  referrerPolicy="no-referrer"
                                  className="w-12 h-12 rounded object-cover border border-[var(--theme-border)]"
                                />
                              )}
                              <label className="px-3 py-1.5 bg-[var(--theme-card-bg)] border border-[var(--theme-border)] text-[var(--theme-text-primary)] hover:bg-[var(--theme-hover-bg)] rounded-lg font-semibold cursor-pointer inline-flex items-center gap-1">
                                <Upload className="w-3 h-3" />
                                <span>
                                  {uploadingImageKey === uploadKey
                                    ? 'Uploading...'
                                    : 'Upload Card Image'}
                                </span>
                                <input
                                  type="file"
                                  accept="image/*"
                                  onChange={(e) => {
                                    const f = e.target.files?.[0];
                                    e.target.value = '';
                                    if (!f) return;
                                    handleUploadSectionImage(f, uploadKey, (url) =>
                                      applyDraftChange((prev) => ({
                                        ...prev,
                                        items: (prev.items || []).map((x) =>
                                          x.id === item.id ? { ...x, imageUrl: url } : x
                                        ),
                                      }))
                                    );
                                  }}
                                  className="hidden"
                                />
                              </label>
                              <DestinationSelector
                                value={item.href || ''}
                                onChange={(nextHref) =>
                                  applyDraftChange((prev) => ({
                                    ...prev,
                                    items: (prev.items || []).map((x) =>
                                      x.id === item.id ? { ...x, href: nextHref } : x
                                    ),
                                  }))
                                }
                                allowEmpty
                                layout="inline"
                                className="flex-1 min-w-[200px]"
                                placeholder="/page/download or https://..."
                                ariaLabel={`Destination for ${item.title}`}
                              />
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="flex justify-end pt-3 border-t border-[var(--theme-border)]">
                <button
                  type="button"
                  disabled={saving || loadingPublic}
                  onClick={handleSaveDraftSection}
                  className="px-5 py-2.5 bg-[var(--theme-button-bg)] hover:opacity-90 text-[var(--theme-button-text)] text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 disabled:opacity-60"
                >
                  <Check className="w-4 h-4" />
                  <span>{saving ? 'Saving...' : 'Save Section Changes'}</span>
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
