import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Check,
  Copy,
  Crop,
  Eye,
  EyeOff,
  FileText,
  Image as ImageIcon,
  Layers,
  LayoutTemplate,
  Monitor,
  Moon,
  Palette,
  Plus,
  Redo2,
  Ruler,
  Save,
  Smartphone,
  Sun,
  Tablet,
  Trash2,
  Type,
  Undo2,
  Upload,
} from 'lucide-react';
import { sanitizeId, useApp } from '../context/AppContext';
import { VisualPageRenderer } from '../components/VisualPageRenderer';
import { ThemeCustomizerPanel } from '../components/admin/ThemeCustomizerPanel';
import { GENERATED_IMAGES } from '../data/defaultSeed';
import { ImageCropModal } from './ImageCropModal';
import { sanitizeDisplayUrl, uploadImageAsset, uploadScopedFile } from '../utils/mediaUpload';
import {
  buildCustomPageHref,
  validateCustomPageSlug,
} from '../utils/pageRegistry';
import { isBurmeseCmsDoc } from '../i18n/burmeseCms';
import { DestinationSelector } from '../components/common/DestinationSelector';
import { InlineHyperlinkEditor } from '../components/common/InlineHyperlinkEditor';
import { parseVideoSource } from '../utils/youtube';
import type {
  CanvasElement,
  CanvasElementType,
  MembershipPlan,
  PageSection,
  PageSectionType,
  SitePage,
  SkillModule,
} from '../types';

type LeftTab = 'pages' | 'layers' | 'sections' | 'elements' | 'media' | 'theme';
type ViewportSize = 'desktop' | 'tablet' | 'mobile';
type MobilePane = 'left' | 'canvas' | 'right';

const FONT_OPTIONS = [
  'Fraunces',
  'Plus Jakarta Sans',
  'DM Sans',
  'Outfit',
  'Source Serif 4',
  'JetBrains Mono',
];

const COLOR_SWATCHES = [
  '#0F2342',
  '#17335E',
  '#0F172A',
  '#475569',
  '#FFFFFF',
  '#FAFBFD',
  '#C27803',
  '#1D4ED8',
  '#059669',
];

// Page destinations are sourced dynamically from sitePages via DestinationSelector & pageRegistry.ts.

function createDefaultElement(type: CanvasElementType): CanvasElement {
  const id = `el_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
  switch (type) {
    case 'heading':
      return {
        id,
        type: 'heading',
        content: 'New Section Heading',
        styles: {
          fontFamily: 'Fraunces',
          fontSize: 32,
          fontWeight: '600',
          color: '#0F2342',
          textAlign: 'left',
          lineHeight: 1.2,
        },
      };
    case 'text':
      return {
        id,
        type: 'text',
        content: 'Double-click any text on the canvas to edit it directly in place.',
        styles: {
          fontFamily: 'Plus Jakarta Sans',
          fontSize: 16,
          fontWeight: '400',
          color: '#475569',
          textAlign: 'left',
          lineHeight: 1.6,
        },
      };
    case 'button':
      return {
        id,
        type: 'button',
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
      };
    case 'image':
      return {
        id,
        type: 'image',
        src: GENERATED_IMAGES.hero,
        alt: 'English Paradise educational feature',
        styles: {
          width: '100%',
          height: '320px',
          borderRadius: 12,
          objectFit: 'cover',
          objectPosition: 'center',
        },
      };
    case 'card':
      return {
        id,
        type: 'card',
        content: 'Curated Study Highlight',
        secondaryContent: 'Customize this card copy, spacing, and typography from the properties inspector.',
        styles: {
          backgroundColor: '#FFFFFF',
          color: '#0F2342',
          borderRadius: 12,
          fontSize: 18,
          fontWeight: '600',
        },
      };
    case 'video':
      return {
        id,
        type: 'video',
        src: '',
        styles: {
          width: '100%',
          height: '320px',
          borderRadius: 12,
        },
      };
    case 'divider':
      return { id, type: 'divider', styles: {} };
    case 'spacer':
      return { id, type: 'spacer', styles: { height: '40px' } };
  }
}

function createSectionTemplate(type: PageSectionType, name: string): PageSection {
  const id = `sec_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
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
          content: 'Ready to Measure Your English Proficiency?',
          styles: {
            fontFamily: 'Fraunces',
            fontSize: 36,
            fontWeight: '600',
            color: '#FFFFFF',
            textAlign: 'center',
            lineHeight: 1.2,
          },
        },
        {
          id: `${id}_p`,
          type: 'text',
          content: 'Take our 15-question CEFR level placement test or begin your first Writing workshop today.',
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
          content: 'Take Level Test',
          href: '/level-test',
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

  if (type === 'custom_grid') {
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
          content: name || 'Featured Highlights',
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
          content: 'Edit these cards or add new highlights directly from the Website Section Manager.',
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
          title: 'Guided Practice',
          subtitle: 'Core Focus',
          description: 'Structured lessons designed to build lasting fluency and confidence.',
          imageUrl: GENERATED_IMAGES.listening,
          href: '/listening',
        },
        {
          id: `${id}_item2`,
          title: 'Interactive Workshops',
          subtitle: 'Skill Mastery',
          description: 'Step-by-step practice exercises with instant checks and rubric reviews.',
          imageUrl: GENERATED_IMAGES.writing,
          href: '/writing',
        },
        {
          id: `${id}_item3`,
          title: 'Lifetime Community',
          subtitle: 'All Levels A1–C2',
          description: 'Unlock every current and future lesson with a single lifetime membership.',
          imageUrl: GENERATED_IMAGES.reading,
          href: '/membership',
        },
      ],
    };
  }

  if (type === 'media_showcase') {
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
        createDefaultElement('heading'),
        createDefaultElement('text'),
        createDefaultElement('image'),
        createDefaultElement('button'),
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
      createDefaultElement('heading'),
      createDefaultElement('text'),
      createDefaultElement('button'),
    ],
  };
}

export function VisualWebsiteEditor({ initialPageId }: { initialPageId?: string }) {
  const {
    sitePages,
    mediaItems,
    membershipPlans,
    lifetimePlan,
    loadingPublic,
    resolvedTheme,
    setThemePreference,
    saveSitePage,
    deleteSitePage,
    saveMembershipPlan,
    addMediaItem,
    navigate,
    firebaseUser,
  } = useApp();

  const [activePageId, setActivePageId] = useState<string>(initialPageId || 'home');
  const sourcePage = useMemo(
    () => sitePages.find((p) => p.id === activePageId) || sitePages[0],
    [activePageId, sitePages]
  );

  const [draftPage, setDraftPage] = useState<SitePage>(() =>
    structuredClone(sourcePage)
  );
  const [pageDirty, setPageDirty] = useState(false);

  const [draftPlans, setDraftPlans] = useState<MembershipPlan[]>(() =>
    structuredClone(membershipPlans.length > 0 ? membershipPlans : [lifetimePlan])
  );
  const [dirtyPlanIds, setDirtyPlanIds] = useState<Record<string, boolean>>({});
  const [selectedEditPlanId, setSelectedEditPlanId] = useState<string>(
    membershipPlans[0]?.id || lifetimePlan.id
  );

  useEffect(() => {
    if (!pageDirty && sourcePage) {
      setDraftPage(structuredClone(sourcePage));
      setSelectedSectionId((prev) =>
        prev && sourcePage.sections.some((s) => s.id === prev)
          ? prev
          : sourcePage.sections[0]?.id || null
      );
    }
  }, [sourcePage, pageDirty]);

  useEffect(() => {
    const remoteList = membershipPlans.length > 0 ? membershipPlans : [lifetimePlan];
    setDraftPlans((prev) =>
      remoteList.map((remote) => {
        if (dirtyPlanIds[remote.id]) {
          return prev.find((p) => p.id === remote.id) || structuredClone(remote);
        }
        return structuredClone(remote);
      })
    );
  }, [membershipPlans, lifetimePlan, dirtyPlanIds]);

  const draftLifetimePlan =
    draftPlans.find((p) => p.id === selectedEditPlanId) ||
    draftPlans[0] ||
    lifetimePlan;

  const updateDraftPlan = (updater: (prev: MembershipPlan) => MembershipPlan) => {
    const targetId = draftLifetimePlan.id;
    setDirtyPlanIds((prev) => ({ ...prev, [targetId]: true }));
    setDraftPlans((prev) =>
      prev.map((p) => (p.id === targetId ? updater(structuredClone(p)) : p))
    );
  };

  const [history, setHistory] = useState<SitePage[]>([]);
  const [future, setFuture] = useState<SitePage[]>([]);

  const [leftTab, setLeftTab] = useState<LeftTab>('layers');
  const [mobilePane, setMobilePane] = useState<MobilePane>('canvas');
  const [viewport, setViewport] = useState<ViewportSize>('desktop');
  const [previewOnly, setPreviewOnly] = useState(false);
  const [showGuides, setShowGuides] = useState(true);

  const [selectedSectionId, setSelectedSectionId] = useState<string | null>(
    draftPage.sections[0]?.id || null
  );
  const [selectedElementId, setSelectedElementId] = useState<string | null>(null);

  const [saving, setSaving] = useState(false);
  const [savedToast, setSavedToast] = useState('');
  const [saveError, setSaveError] = useState('');
  const [newPageTitle, setNewPageTitle] = useState('');
  const [uploadingMedia, setUploadingMedia] = useState(false);
  const [uploadingMembershipImg, setUploadingMembershipImg] = useState(false);
  const [membershipImgDiag, setMembershipImgDiag] = useState('');
  const [membershipImgErr, setMembershipImgErr] = useState('');
  const [cropTarget, setCropTarget] = useState<{
    sectionId: string;
    elementId: string;
    src: string;
  } | null>(null);

  const switchPage = (page: SitePage) => {
    setActivePageId(page.id);
    setDraftPage(structuredClone(page));
    setPageDirty(false);
    setHistory([]);
    setFuture([]);
    setSelectedSectionId(page.sections[0]?.id || null);
    setSelectedElementId(null);
  };

  const commitDraft = (updater: (prev: SitePage) => SitePage) => {
    setPageDirty(true);
    setHistory((h) => [...h.slice(-24), structuredClone(draftPage)]);
    setFuture([]);
    setDraftPage((prev) => updater(structuredClone(prev)));
  };

  const handleUndo = () => {
    if (history.length === 0) return;
    const prev = history[history.length - 1];
    setFuture((f) => [structuredClone(draftPage), ...f]);
    setHistory((h) => h.slice(0, -1));
    setDraftPage(prev);
  };

  const handleRedo = () => {
    if (future.length === 0) return;
    const next = future[0];
    setHistory((h) => [...h, structuredClone(draftPage)]);
    setFuture((f) => f.slice(1));
    setDraftPage(next);
  };

  const selectedSection = draftPage.sections.find((s) => s.id === selectedSectionId) || null;
  const selectedElement =
    selectedSection?.elements.find((e) => e.id === selectedElementId) || null;

  const updateSelectedSection = (fn: (sec: PageSection) => PageSection) => {
    if (!selectedSectionId) return;
    commitDraft((pg) => ({
      ...pg,
      sections: pg.sections.map((s) => (s.id === selectedSectionId ? fn(s) : s)),
    }));
  };

  const updateSelectedElement = (fn: (el: CanvasElement) => CanvasElement) => {
    if (!selectedSectionId || !selectedElementId) return;
    commitDraft((pg) => ({
      ...pg,
      sections: pg.sections.map((s) =>
        s.id === selectedSectionId
          ? {
              ...s,
              elements: s.elements.map((e) => (e.id === selectedElementId ? fn(e) : e)),
            }
          : s
      ),
    }));
  };

  const handleInlineTextChange = (sectionId: string, elementId: string, value: string) => {
    commitDraft((pg) => ({
      ...pg,
      sections: pg.sections.map((s) =>
        s.id === sectionId
          ? {
              ...s,
              elements: s.elements.map((e) =>
                e.id === elementId ? { ...e, content: value } : e
              ),
            }
          : s
      ),
    }));
  };

  const handleResizeElement = (
    sectionId: string,
    elementId: string,
    width: string,
    height: string
  ) => {
    setPageDirty(true);
    setDraftPage((pg) => ({
      ...pg,
      sections: pg.sections.map((s) =>
        s.id === sectionId
          ? {
              ...s,
              elements: s.elements.map((e) =>
                e.id === elementId ? { ...e, styles: { ...e.styles, width, height } } : e
              ),
            }
          : s
      ),
    }));
  };

  const handleMoveSectionDrag = (fromId: string, toId: string) => {
    commitDraft((pg) => {
      const fromIdx = pg.sections.findIndex((s) => s.id === fromId);
      const toIdx = pg.sections.findIndex((s) => s.id === toId);
      if (fromIdx === -1 || toIdx === -1) return pg;
      const copy = [...pg.sections];
      const [moved] = copy.splice(fromIdx, 1);
      copy.splice(toIdx, 0, moved);
      return { ...pg, sections: copy };
    });
  };

  const moveSectionOrder = (sectionId: string, dir: -1 | 1) => {
    commitDraft((pg) => {
      const idx = pg.sections.findIndex((s) => s.id === sectionId);
      const next = idx + dir;
      if (idx === -1 || next < 0 || next >= pg.sections.length) return pg;
      const copy = [...pg.sections];
      const [moved] = copy.splice(idx, 1);
      copy.splice(next, 0, moved);
      return { ...pg, sections: copy };
    });
  };

  const duplicateSection = (sectionId: string) => {
    commitDraft((pg) => {
      const idx = pg.sections.findIndex((s) => s.id === sectionId);
      if (idx === -1) return pg;
      const clone = structuredClone(pg.sections[idx]);
      clone.id = `sec_${Date.now()}`;
      clone.name = `${clone.name} Copy`;
      clone.elements = clone.elements.map((el) => ({
        ...el,
        id: `${el.id}_${Date.now()}`,
      }));
      const copy = [...pg.sections];
      copy.splice(idx + 1, 0, clone);
      return { ...pg, sections: copy };
    });
  };

  const deleteSection = (sectionId: string) => {
    commitDraft((pg) => ({
      ...pg,
      sections: pg.sections.filter((s) => s.id !== sectionId),
    }));
    if (selectedSectionId === sectionId) {
      setSelectedSectionId(null);
      setSelectedElementId(null);
    }
  };

  const deleteElement = (sectionId: string, elementId: string) => {
    commitDraft((pg) => ({
      ...pg,
      sections: pg.sections.map((s) =>
        s.id === sectionId
          ? { ...s, elements: s.elements.filter((e) => e.id !== elementId) }
          : s
      ),
    }));
    if (selectedElementId === elementId) setSelectedElementId(null);
  };

  const handleAddElement = (type: CanvasElementType) => {
    const targetSecId = selectedSectionId || draftPage.sections[0]?.id;
    if (!targetSecId) return;
    const newEl = createDefaultElement(type);
    commitDraft((pg) => ({
      ...pg,
      sections: pg.sections.map((s) =>
        s.id === targetSecId ? { ...s, elements: [...s.elements, newEl] } : s
      ),
    }));
    setSelectedSectionId(targetSecId);
    setSelectedElementId(newEl.id);
  };

  const handleAddSection = (type: PageSectionType, name: string) => {
    const newSec = createSectionTemplate(type, name);
    commitDraft((pg) => ({
      ...pg,
      sections: [...pg.sections, newSec],
    }));
    setSelectedSectionId(newSec.id);
    setSelectedElementId(null);
  };

  const handleCreatePage = async () => {
    const cleanTitle = newPageTitle.trim();
    if (!cleanTitle) return;
    const slugCheck = validateCustomPageSlug('', sitePages, { fallbackTitle: cleanTitle });
    if (!slugCheck.ok) {
      setSavedToast(slugCheck.error);
      setTimeout(() => setSavedToast(''), 4000);
      return;
    }
    const slug = slugCheck.slug;
    const id = sanitizeId(`page_${slug}`);
    const newPage: SitePage = {
      id,
      slug,
      title: cleanTitle,
      description: 'Custom page created with Visual Website Editor',
      isPublished: true,
      isSystemPage: false,
      sections: [createSectionTemplate('rich_content', 'Hero Content')],
    };
    await saveSitePage(newPage);
    setNewPageTitle('');
    switchPage(newPage);
    setSavedToast(`Created page "${newPage.title}" (${buildCustomPageHref(newPage.slug)}).`);
    setTimeout(() => setSavedToast(''), 3500);
  };

  const handleTogglePagePublished = async (pg: SitePage) => {
    if (pg.isSystemPage) return;
    const updated: SitePage = { ...pg, isPublished: pg.isPublished === false };
    await saveSitePage(updated);
    if (draftPage.id === pg.id) {
      setDraftPage(updated);
    }
    setSavedToast(
      updated.isPublished
        ? `Published "${updated.title}".`
        : `Set "${updated.title}" to Draft (hidden from public destination selectors).`
    );
    setTimeout(() => setSavedToast(''), 3500);
  };

  const handleUploadFile = async (
    e: React.ChangeEvent<HTMLInputElement>,
    applyToSelectedImage = false
  ) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadingMedia(true);
    try {
      const data = await uploadScopedFile(file, 'public');

      await addMediaItem({
        id: sanitizeId(`media_${Date.now()}`),
        name: file.name,
        url: data.url,
        category: data.category,
        mimeType: data.mimeType,
        sizeBytes: data.sizeBytes,
        altText: file.name,
        isPublished: true,
        uploadedBy: firebaseUser?.uid || 'admin',
      });

      if (applyToSelectedImage && selectedElement?.type === 'image') {
        updateSelectedElement((el) => ({ ...el, src: data.url }));
      }
    } catch (err) {
      setSavedToast(err instanceof Error ? err.message : 'Upload failed');
    } finally {
      setUploadingMedia(false);
    }
  };

  const hasDirtyPlans = Object.values(dirtyPlanIds).some(Boolean);

  const handleSaveAndPublish = async (publishState: boolean) => {
    if (loadingPublic && !pageDirty && !hasDirtyPlans) {
      setSaveError('Website content is still loading. Please wait a moment and try again.');
      return;
    }
    setSaving(true);
    setSavedToast('');
    setSaveError('');
    try {
      const toSave: SitePage = { ...draftPage, isPublished: publishState };
      await saveSitePage(toSave);
      for (const plan of draftPlans) {
        if (dirtyPlanIds[plan.id]) {
          await saveMembershipPlan(plan);
        }
      }
      setDirtyPlanIds({});
      setPageDirty(false);
      setDraftPage(toSave);
      setSavedToast(
        publishState
          ? 'Published! Live public website updated.'
          : 'Draft saved.'
      );
      setTimeout(() => setSavedToast(''), 4000);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Save failed.');
    } finally {
      setSaving(false);
    }
  };

  const canvasWidthClass =
    viewport === 'mobile'
      ? 'w-full max-w-[375px]'
      : viewport === 'tablet'
        ? 'w-full max-w-[768px]'
        : 'w-full max-w-[1360px]';

  return (
    <div className="fixed inset-0 z-50 bg-[var(--theme-page-bg)] text-[var(--theme-text-primary)] flex flex-col overflow-hidden">
      {/* Top Editor Bar */}
      <header className="min-h-14 py-2 bg-[#0F2342] dark:bg-[#0B162C] text-white px-3 sm:px-4 flex flex-wrap items-center justify-between gap-2 sm:gap-4 shrink-0 border-b border-slate-800">
        <div className="flex items-center gap-2 sm:gap-3 min-w-0">
          <button
            type="button"
            onClick={() => navigate({ name: 'admin' })}
            className="px-2.5 sm:px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Exit Editor</span>
            <span className="sm:hidden">Exit</span>
          </button>

          <select
            value={draftPage.id}
            onChange={(e) => {
              const pg = sitePages.find((p) => p.id === e.target.value);
              if (pg) switchPage(pg);
            }}
            className="px-2.5 sm:px-3 py-1.5 rounded-lg bg-white/10 border border-white/15 text-xs font-semibold text-white max-w-[140px] sm:max-w-[180px]"
          >
            {sitePages.map((pg) => (
              <option key={pg.id} value={pg.id} className="text-slate-900">
                Page: {pg.title}
              </option>
            ))}
          </select>
        </div>

        {/* Viewport & Tools */}
        <div className="hidden md:flex items-center gap-1.5 bg-white/10 p-1 rounded-lg">
          <button
            type="button"
            onClick={() => setViewport('desktop')}
            title="Desktop View"
            className={`p-1.5 rounded ${viewport === 'desktop' ? 'bg-white text-[#0F2342]' : 'text-slate-200 hover:bg-white/10'}`}
          >
            <Monitor className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => setViewport('tablet')}
            title="Tablet View"
            className={`p-1.5 rounded ${viewport === 'tablet' ? 'bg-white text-[#0F2342]' : 'text-slate-200 hover:bg-white/10'}`}
          >
            <Tablet className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => setViewport('mobile')}
            title="Mobile View"
            className={`p-1.5 rounded ${viewport === 'mobile' ? 'bg-white text-[#0F2342]' : 'text-slate-200 hover:bg-white/10'}`}
          >
            <Smartphone className="w-4 h-4" />
          </button>
          <span className="w-px h-4 bg-white/20 mx-1" />
          <button
            type="button"
            disabled={history.length === 0}
            onClick={handleUndo}
            title="Undo"
            className="p-1.5 rounded text-slate-200 hover:bg-white/10 disabled:opacity-35"
          >
            <Undo2 className="w-4 h-4" />
          </button>
          <button
            type="button"
            disabled={future.length === 0}
            onClick={handleRedo}
            title="Redo"
            className="p-1.5 rounded text-slate-200 hover:bg-white/10 disabled:opacity-35"
          >
            <Redo2 className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => setShowGuides((v) => !v)}
            title="Toggle Alignment Guides"
            className={`p-1.5 rounded ${showGuides ? 'bg-amber-600 text-white' : 'text-slate-200 hover:bg-white/10'}`}
          >
            <Ruler className="w-4 h-4" />
          </button>
        </div>

        {/* Live Theme Preview, Preview & Publish */}
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setThemePreference(resolvedTheme === 'dark' ? 'light' : 'dark')}
            title={resolvedTheme === 'dark' ? 'Preview Light Mode' : 'Preview Dark Mode'}
            className="px-2.5 sm:px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-white text-xs font-semibold inline-flex items-center gap-1.5"
          >
            {resolvedTheme === 'dark' ? (
              <Sun className="w-3.5 h-3.5 text-amber-300" />
            ) : (
              <Moon className="w-3.5 h-3.5" />
            )}
            <span className="hidden lg:inline">
              {resolvedTheme === 'dark' ? 'Light' : 'Dark'}
            </span>
          </button>
          <button
            type="button"
            onClick={() => setPreviewOnly((v) => !v)}
            className={`px-2.5 sm:px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 ${
              previewOnly ? 'bg-amber-600 text-white' : 'bg-white/10 hover:bg-white/20 text-white'
            }`}
          >
            {previewOnly ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
            <span className="hidden sm:inline">{previewOnly ? 'Exit Preview' : 'Preview'}</span>
          </button>
          <button
            type="button"
            disabled={saving || (loadingPublic && !pageDirty && !hasDirtyPlans)}
            onClick={() => handleSaveAndPublish(true)}
            className="px-3 sm:px-4 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-60 whitespace-nowrap"
          >
            <Save className="w-3.5 h-3.5" />
            <span>{saving ? 'Publishing...' : 'Publish'}</span>
            <span className="hidden sm:inline">{saving ? '' : 'Changes'}</span>
          </button>
        </div>
      </header>

      {/* Visible Status & Error Strip across all viewports */}
      {(loadingPublic || savedToast || saveError) && (
        <div
          className={`px-4 py-2 text-xs font-medium flex flex-wrap items-center justify-between gap-2 shrink-0 border-b ${
            saveError
              ? 'bg-rose-950 text-rose-100 border-rose-800'
              : savedToast
                ? 'bg-emerald-950 text-emerald-200 border-emerald-800'
                : 'bg-slate-900 text-slate-200 border-slate-800'
          }`}
        >
          <span>
            {saveError
              ? saveError
              : savedToast
                ? savedToast
                : 'Syncing saved website pages from database...'}
          </span>
          {saveError && (
            <button
              type="button"
              onClick={() => setSaveError('')}
              className="underline text-[11px] font-semibold"
            >
              Dismiss
            </button>
          )}
        </div>
      )}

      {/* Mobile / Tablet Pane Switcher */}
      {!previewOnly && (
        <div className="xl:hidden bg-[var(--theme-card-bg)] border-b border-[var(--theme-border)] px-3 py-2 flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="grid grid-cols-3 gap-1 bg-[var(--theme-hover-bg)] p-1 rounded-lg flex-1 min-w-[220px] max-w-md">
            {(
              [
                { id: 'left', label: 'Blocks & Theme' },
                { id: 'canvas', label: 'Canvas' },
                { id: 'right', label: 'Inspector' },
              ] as const
            ).map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => setMobilePane(p.id)}
                className={`py-1.5 px-2 text-xs font-semibold rounded-md transition-colors ${
                  mobilePane === p.id
                    ? 'bg-[var(--theme-card-bg)] text-[var(--theme-text-primary)] shadow-xs'
                    : 'text-[var(--theme-text-secondary)] hover:text-[var(--theme-text-primary)]'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-1 md:hidden">
            <button
              type="button"
              disabled={history.length === 0}
              onClick={handleUndo}
              title="Undo"
              className="p-1.5 rounded border border-[var(--theme-border)] text-[var(--theme-text-primary)] disabled:opacity-35"
            >
              <Undo2 className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              disabled={future.length === 0}
              onClick={handleRedo}
              title="Redo"
              className="p-1.5 rounded border border-[var(--theme-border)] text-[var(--theme-text-primary)] disabled:opacity-35"
            >
              <Redo2 className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Main 3-Pane Studio Workspace */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        {/* LEFT SIDEBAR */}
        {!previewOnly && (
          <aside
            className={`${
              mobilePane === 'left' ? 'flex' : 'hidden'
            } xl:flex w-full xl:w-80 bg-[var(--theme-card-bg)] border-r border-[var(--theme-border)] flex-col shrink-0`}
          >
            <div className="grid grid-cols-6 border-b border-[var(--theme-border)] text-[10px] font-semibold text-[var(--theme-text-secondary)]">
              {(
                [
                  { id: 'pages', label: 'Pages', icon: <FileText className="w-4 h-4" /> },
                  { id: 'layers', label: 'Layers', icon: <Layers className="w-4 h-4" /> },
                  { id: 'sections', label: 'Sections', icon: <LayoutTemplate className="w-4 h-4" /> },
                  { id: 'elements', label: 'Add', icon: <Plus className="w-4 h-4" /> },
                  { id: 'media', label: 'Media', icon: <ImageIcon className="w-4 h-4" /> },
                  { id: 'theme', label: 'Theme', icon: <Palette className="w-4 h-4" /> },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setLeftTab(tab.id)}
                  className={`py-2.5 flex flex-col items-center gap-1 border-b-2 transition-colors ${
                    leftTab === tab.id
                      ? 'border-[var(--theme-accent)] text-[var(--theme-text-primary)] bg-[var(--theme-hover-bg)]'
                      : 'border-transparent hover:text-[var(--theme-text-primary)]'
                  }`}
                >
                  {tab.icon}
                  <span>{tab.label}</span>
                </button>
              ))}
            </div>

            <div className="flex-1 overflow-y-auto editor-scroll p-4 space-y-4">
              {leftTab === 'pages' && (
                <div className="space-y-4">
                  <div className="space-y-2">
                    <label className="block text-xs font-semibold text-[var(--theme-text-primary)]">
                      Create New Page
                    </label>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={newPageTitle}
                        onChange={(e) => setNewPageTitle(e.target.value)}
                        placeholder="e.g. IELTS Prep"
                        className="flex-1 px-2.5 py-1.5 text-xs bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg"
                      />
                      <button
                        type="button"
                        onClick={handleCreatePage}
                        className="px-3 py-1.5 bg-[var(--theme-button-bg)] text-[var(--theme-button-text)] text-xs font-semibold rounded-lg"
                      >
                        Add
                      </button>
                    </div>
                  </div>

                  <div className="space-y-2 pt-2 border-t border-[var(--theme-border)]">
                    <div className="text-xs font-semibold text-[var(--theme-text-secondary)]">Website Pages</div>
                    {sitePages
                      .filter((pg) => !isBurmeseCmsDoc(pg))
                      .map((pg) => (
                      <div
                        key={pg.id}
                        className={`p-2.5 rounded-lg border flex items-center justify-between gap-2 ${
                          pg.id === draftPage.id
                            ? 'border-[var(--theme-accent)] bg-[var(--theme-hover-bg)]'
                            : 'border-[var(--theme-border)]'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => switchPage(pg)}
                          className="text-left flex-1 min-w-0"
                        >
                          <div className="text-xs font-semibold text-[var(--theme-text-primary)] truncate">
                            {pg.title}
                            {!pg.isSystemPage && pg.isPublished === false && (
                              <span className="ml-1.5 text-[10px] font-medium text-amber-600 dark:text-amber-400">
                                (Draft)
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-[var(--theme-text-secondary)] font-mono-tabular">
                            {pg.isSystemPage ? `/${pg.slug}` : buildCustomPageHref(pg.slug)}
                          </div>
                        </button>
                        {!pg.isSystemPage && (
                          <div className="flex items-center gap-0.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => handleTogglePagePublished(pg)}
                              title={pg.isPublished === false ? 'Publish page' : 'Unpublish (set as Draft)'}
                              className="p-1 text-[var(--theme-text-secondary)] hover:bg-[var(--theme-hover-bg)] rounded"
                            >
                              {pg.isPublished === false ? (
                                <EyeOff className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                              ) : (
                                <Eye className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                              )}
                            </button>
                            <button
                              type="button"
                              onClick={() => deleteSitePage(pg.id)}
                              title="Delete custom page"
                              className="p-1 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 rounded"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {leftTab === 'layers' && (
                <div className="space-y-3">
                  <div className="text-xs font-semibold text-[var(--theme-text-secondary)]">
                    Page Structure ({draftPage.sections.length} Sections)
                  </div>
                  {draftPage.sections.map((sec) => {
                    const secActive = selectedSectionId === sec.id && !selectedElementId;
                    return (
                      <div
                        key={sec.id}
                        className="border border-[var(--theme-border)] rounded-lg overflow-hidden"
                      >
                        <div
                          onClick={() => {
                            setSelectedSectionId(sec.id);
                            setSelectedElementId(null);
                          }}
                          className={`px-3 py-2 flex items-center justify-between gap-2 cursor-pointer text-xs font-semibold ${
                            secActive
                              ? 'bg-[var(--theme-button-bg)] text-[var(--theme-button-text)]'
                              : 'bg-[var(--theme-hover-bg)] text-[var(--theme-text-primary)]'
                          }`}
                        >
                          <span className="truncate">{sec.name}</span>
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                moveSectionOrder(sec.id, -1);
                              }}
                              title="Move Up"
                              className="p-0.5 hover:opacity-75"
                            >
                              <ArrowUp className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                moveSectionOrder(sec.id, 1);
                              }}
                              title="Move Down"
                              className="p-0.5 hover:opacity-75"
                            >
                              <ArrowDown className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                commitDraft((pg) => ({
                                  ...pg,
                                  sections: pg.sections.map((s) =>
                                    s.id === sec.id ? { ...s, visible: !s.visible } : s
                                  ),
                                }));
                              }}
                              title="Toggle Visibility"
                              className="p-0.5 hover:opacity-75"
                            >
                              {sec.visible ? (
                                <Eye className="w-3.5 h-3.5" />
                              ) : (
                                <EyeOff className="w-3.5 h-3.5" />
                              )}
                            </button>
                          </div>
                        </div>

                        {sec.elements.length > 0 && (
                          <div className="divide-y divide-[var(--theme-border)] bg-[var(--theme-card-bg)]">
                            {sec.elements.map((el) => {
                              const elActive =
                                selectedSectionId === sec.id && selectedElementId === el.id;
                              return (
                                <div
                                  key={el.id}
                                  onClick={() => {
                                    setSelectedSectionId(sec.id);
                                    setSelectedElementId(el.id);
                                  }}
                                  className={`px-3 py-1.5 flex items-center justify-between gap-2 text-[11px] cursor-pointer ${
                                    elActive
                                      ? 'bg-blue-50 dark:bg-blue-950/60 text-[#1D4ED8] dark:text-blue-300 font-semibold'
                                      : 'text-[var(--theme-text-secondary)] hover:bg-[var(--theme-hover-bg)]'
                                  }`}
                                >
                                  <span className="truncate">
                                    {el.type}: {el.content || el.alt || el.role || 'Block'}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      deleteElement(sec.id, el.id);
                                    }}
                                    className="text-[var(--theme-text-secondary)] hover:text-rose-600 dark:hover:text-rose-400"
                                  >
                                    <Trash2 className="w-3 h-3" />
                                  </button>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {leftTab === 'sections' && (
                <div className="space-y-2.5">
                  <div className="text-xs font-semibold text-[var(--theme-text-secondary)] mb-2">
                    Insert Pre-Built Section
                  </div>
                  {(
                    [
                      { type: 'rich_content', label: 'Rich Content Block' },
                      { type: 'custom_grid', label: 'Feature / Content Card Grid' },
                      { type: 'media_showcase', label: 'Image & Story Showcase' },
                      { type: 'cta_banner', label: 'Call-to-Action Banner' },
                      { type: 'hero', label: 'Hero Split Banner' },
                      { type: 'categories', label: '5 Learning Modules Grid' },
                      { type: 'popular_lessons', label: 'Popular Lessons Block' },
                      { type: 'levels', label: 'Learning Levels Showcase' },
                      { type: 'why_choose', label: 'Why Choose English Paradise' },
                      { type: 'membership', label: 'Lifetime Membership Section' },
                      { type: 'testimonials', label: 'Student Testimonials' },
                      { type: 'faq', label: 'FAQ Accordion' },
                    ] as const
                  ).map((item) => (
                    <button
                      key={item.type}
                      type="button"
                      onClick={() => handleAddSection(item.type, item.label)}
                      className="w-full text-left px-3 py-2.5 rounded-lg border border-[var(--theme-border)] hover:border-[var(--theme-accent)] hover:bg-[var(--theme-hover-bg)] text-xs font-semibold text-[var(--theme-text-primary)] flex items-center justify-between"
                    >
                      <span>{item.label}</span>
                      <Plus className="w-3.5 h-3.5 text-[var(--theme-text-secondary)]" />
                    </button>
                  ))}
                </div>
              )}

              {leftTab === 'elements' && (
                <div className="space-y-3">
                  <div className="text-xs text-[var(--theme-text-secondary)]">
                    Adding into:{' '}
                    <span className="font-semibold text-[var(--theme-text-primary)]">
                      {selectedSection?.name || 'First Section'}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-2.5">
                    {(
                      [
                        { type: 'heading', label: 'Heading', icon: <Type className="w-4 h-4" /> },
                        { type: 'text', label: 'Paragraph', icon: <FileText className="w-4 h-4" /> },
                        { type: 'button', label: 'Button', icon: <Check className="w-4 h-4" /> },
                        { type: 'image', label: 'Image', icon: <ImageIcon className="w-4 h-4" /> },
                        { type: 'card', label: 'Card Box', icon: <LayoutTemplate className="w-4 h-4" /> },
                        { type: 'video', label: 'Video', icon: <Monitor className="w-4 h-4" /> },
                        { type: 'divider', label: 'Divider', icon: <Ruler className="w-4 h-4" /> },
                        { type: 'spacer', label: 'Spacer', icon: <Plus className="w-4 h-4" /> },
                      ] as const
                    ).map((el) => (
                      <button
                        key={el.type}
                        type="button"
                        onClick={() => handleAddElement(el.type)}
                        className="p-3 rounded-xl border border-[var(--theme-border)] hover:border-[var(--theme-accent)] hover:bg-[var(--theme-hover-bg)] text-xs font-semibold text-[var(--theme-text-primary)] flex flex-col items-center gap-1.5"
                      >
                        {el.icon}
                        <span>{el.label}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {leftTab === 'media' && (
                <div className="space-y-4">
                  <label className="w-full py-2.5 px-3 bg-[var(--theme-button-bg)] text-[var(--theme-button-text)] text-xs font-semibold rounded-lg flex items-center justify-center gap-2 cursor-pointer hover:opacity-90">
                    <Upload className="w-3.5 h-3.5" />
                    <span>{uploadingMedia ? 'Uploading...' : 'Upload Image / Media'}</span>
                    <input
                      type="file"
                      accept="image/*,audio/*,video/*,.pdf"
                      onChange={(e) => handleUploadFile(e, false)}
                      className="hidden"
                    />
                  </label>

                  <div className="grid grid-cols-2 gap-2">
                    {mediaItems
                      .filter((m) => m.category === 'image')
                      .map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => {
                            if (selectedElement?.type === 'image') {
                              updateSelectedElement((el) => ({
                                ...el,
                                src: item.url,
                                alt: item.altText || item.name,
                              }));
                            } else {
                              const newEl = createDefaultElement('image');
                              newEl.src = item.url;
                              newEl.alt = item.altText || item.name;
                              const targetSec = selectedSectionId || draftPage.sections[0]?.id;
                              if (targetSec) {
                                commitDraft((pg) => ({
                                  ...pg,
                                  sections: pg.sections.map((s) =>
                                    s.id === targetSec
                                      ? { ...s, elements: [...s.elements, newEl] }
                                      : s
                                  ),
                                }));
                                setSelectedSectionId(targetSec);
                                setSelectedElementId(newEl.id);
                              }
                            }
                          }}
                          className="group border border-[var(--theme-border)] rounded-lg overflow-hidden text-left hover:border-[var(--theme-accent)]"
                        >
                          <img
                            src={sanitizeDisplayUrl(item.url)}
                            alt={item.name}
                            referrerPolicy="no-referrer"
                            className="w-full h-20 object-cover"
                          />
                          <div className="p-1.5 text-[10px] font-medium text-[var(--theme-text-primary)] truncate">
                            {item.name}
                          </div>
                        </button>
                      ))}
                  </div>
                </div>
              )}

              {leftTab === 'theme' && (
                <ThemeCustomizerPanel
                  compact
                  onToast={(msg) => {
                    setSavedToast(msg);
                    setTimeout(() => setSavedToast(''), 3500);
                  }}
                />
              )}
            </div>
          </aside>
        )}

        {/* CENTER LIVE WYSIWYG CANVAS */}
        <main
          onClick={() => setSelectedElementId(null)}
          className={`${
            mobilePane === 'canvas' || previewOnly ? 'flex' : 'hidden'
          } xl:flex flex-1 overflow-y-auto editor-scroll bg-slate-200/70 dark:bg-slate-950/85 p-3 sm:p-6 lg:p-8 justify-center`}
        >
          <div
            className={`${canvasWidthClass} bg-[var(--theme-page-bg)] shadow-xl rounded-xl overflow-hidden transition-all duration-200 self-start border border-[var(--theme-border)]`}
          >
            <VisualPageRenderer
              page={draftPage}
              previewLifetimePlan={draftLifetimePlan}
              previewMembershipPlans={draftPlans}
              editorHooks={
                previewOnly
                  ? undefined
                  : {
                      selectedSectionId,
                      selectedElementId,
                      showGuides,
                      onSelectSection: (secId) => {
                        setSelectedSectionId(secId);
                        setSelectedElementId(null);
                      },
                      onSelectElement: (secId, elId) => {
                        setSelectedSectionId(secId);
                        setSelectedElementId(elId);
                      },
                      onInlineTextChange: handleInlineTextChange,
                      onResizeElement: handleResizeElement,
                      onMoveSectionDrag: handleMoveSectionDrag,
                    }
              }
            />
          </div>
        </main>

        {/* RIGHT PROPERTIES PANEL */}
        {!previewOnly && (
          <aside
            className={`${
              mobilePane === 'right' ? 'flex' : 'hidden'
            } xl:flex w-full xl:w-80 bg-[var(--theme-card-bg)] border-l border-[var(--theme-border)] flex-col shrink-0`}
          >
            <div className="px-4 py-3 border-b border-[var(--theme-border)] flex items-center justify-between">
              <span className="text-xs font-semibold text-[var(--theme-text-primary)] uppercase tracking-wider">
                {selectedElement
                  ? `${selectedElement.type} Properties`
                  : selectedSection
                    ? 'Section Properties'
                    : 'Inspector'}
              </span>
              {selectedElement && selectedSection && (
                <button
                  type="button"
                  onClick={() => deleteElement(selectedSection.id, selectedElement.id)}
                  className="text-xs text-rose-600 dark:text-rose-400 hover:underline inline-flex items-center gap-1"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Delete</span>
                </button>
              )}
            </div>

            <div className="flex-1 overflow-y-auto editor-scroll p-4 space-y-5 text-xs">
              {!selectedSection && !selectedElement && (
                <p className="text-[var(--theme-text-secondary)]">
                  Click any section or element on the canvas to customize typography, images, buttons, or section spacing.
                </p>
              )}

              {/* A. TEXT / HEADING INSPECTOR */}
              {selectedElement &&
                (selectedElement.type === 'text' ||
                  selectedElement.type === 'heading' ||
                  selectedElement.type === 'card') && (
                  <div className="space-y-4">
                    <div>
                      <label className="block font-semibold text-[var(--theme-text-secondary)] mb-1">
                        Text Content
                      </label>
                      <InlineHyperlinkEditor
                        rows={4}
                        value={selectedElement.content || ''}
                        onChange={(nextVal) =>
                          updateSelectedElement((el) => ({ ...el, content: nextVal }))
                        }
                        ariaLabel="Text Content"
                      />
                    </div>

                    <div>
                      <label className="block font-semibold text-[var(--theme-text-secondary)] mb-1">
                        Font Family
                      </label>
                      <select
                        value={selectedElement.styles.fontFamily || 'Plus Jakarta Sans'}
                        onChange={(e) =>
                          updateSelectedElement((el) => ({
                            ...el,
                            styles: { ...el.styles, fontFamily: e.target.value },
                          }))
                        }
                        className="w-full px-2.5 py-2 bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg"
                      >
                        {FONT_OPTIONS.map((f) => (
                          <option key={f} value={f}>
                            {f}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block font-semibold text-[var(--theme-text-secondary)] mb-1">
                          Size ({selectedElement.styles.fontSize ?? 16}px)
                        </label>
                        <input
                          type="range"
                          min={12}
                          max={72}
                          value={selectedElement.styles.fontSize ?? 16}
                          onChange={(e) =>
                            updateSelectedElement((el) => ({
                              ...el,
                              styles: { ...el.styles, fontSize: Number(e.target.value) },
                            }))
                          }
                          className="w-full"
                        />
                      </div>
                      <div>
                        <label className="block font-semibold text-[var(--theme-text-secondary)] mb-1">
                          Weight
                        </label>
                        <select
                          value={selectedElement.styles.fontWeight || '400'}
                          onChange={(e) =>
                            updateSelectedElement((el) => ({
                              ...el,
                              styles: { ...el.styles, fontWeight: e.target.value },
                            }))
                          }
                          className="w-full px-2 py-1.5 bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg"
                        >
                          <option value="400">Regular (400)</option>
                          <option value="500">Medium (500)</option>
                          <option value="600">SemiBold (600)</option>
                          <option value="700">Bold (700)</option>
                        </select>
                      </div>
                    </div>

                    <div>
                      <label className="block font-semibold text-[var(--theme-text-secondary)] mb-1">
                        Text Color
                      </label>
                      <div className="flex flex-wrap items-center gap-1.5 mb-2">
                        {COLOR_SWATCHES.map((hex) => (
                          <button
                            key={hex}
                            type="button"
                            onClick={() =>
                              updateSelectedElement((el) => ({
                                ...el,
                                styles: { ...el.styles, color: hex },
                              }))
                            }
                            style={{ backgroundColor: hex }}
                            className="w-5 h-5 rounded-full border border-[var(--theme-border)]"
                          />
                        ))}
                        <input
                          type="color"
                          value={selectedElement.styles.color || '#0F2342'}
                          onChange={(e) =>
                            updateSelectedElement((el) => ({
                              ...el,
                              styles: { ...el.styles, color: e.target.value },
                            }))
                          }
                          className="w-6 h-6 cursor-pointer"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block font-semibold text-[var(--theme-text-secondary)] mb-1">
                        Alignment
                      </label>
                      <div className="grid grid-cols-4 gap-1">
                        {(['left', 'center', 'right', 'justify'] as const).map((al) => (
                          <button
                            key={al}
                            type="button"
                            onClick={() =>
                              updateSelectedElement((el) => ({
                                ...el,
                                styles: { ...el.styles, textAlign: al },
                              }))
                            }
                            className={`py-1.5 rounded border capitalize ${
                              (selectedElement.styles.textAlign || 'left') === al
                                ? 'bg-[var(--theme-button-bg)] text-[var(--theme-button-text)] border-[var(--theme-button-bg)]'
                                : 'border-[var(--theme-border)] text-[var(--theme-text-secondary)] hover:bg-[var(--theme-hover-bg)]'
                            }`}
                          >
                            {al}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block font-semibold text-[var(--theme-text-secondary)] mb-1">
                          Line Height ({selectedElement.styles.lineHeight ?? 1.5})
                        </label>
                        <input
                          type="range"
                          min={1.0}
                          max={2.2}
                          step={0.05}
                          value={selectedElement.styles.lineHeight ?? 1.5}
                          onChange={(e) =>
                            updateSelectedElement((el) => ({
                              ...el,
                              styles: { ...el.styles, lineHeight: Number(e.target.value) },
                            }))
                          }
                          className="w-full"
                        />
                      </div>
                      <div>
                        <label className="block font-semibold text-[var(--theme-text-secondary)] mb-1">
                          Spacing ({selectedElement.styles.letterSpacing ?? 0}em)
                        </label>
                        <input
                          type="range"
                          min={-0.04}
                          max={0.15}
                          step={0.01}
                          value={selectedElement.styles.letterSpacing ?? 0}
                          onChange={(e) =>
                            updateSelectedElement((el) => ({
                              ...el,
                              styles: { ...el.styles, letterSpacing: Number(e.target.value) },
                            }))
                          }
                          className="w-full"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block font-semibold text-[var(--theme-text-secondary)] mb-1">
                        Decoration
                      </label>
                      <div className="grid grid-cols-3 gap-1">
                        {(['none', 'underline', 'line-through'] as const).map((dec) => (
                          <button
                            key={dec}
                            type="button"
                            onClick={() =>
                              updateSelectedElement((el) => ({
                                ...el,
                                styles: { ...el.styles, textDecoration: dec },
                              }))
                            }
                            className={`py-1.5 rounded border capitalize ${
                              (selectedElement.styles.textDecoration || 'none') === dec
                                ? 'bg-[var(--theme-button-bg)] text-[var(--theme-button-text)] border-[var(--theme-button-bg)]'
                                : 'border-[var(--theme-border)] text-[var(--theme-text-secondary)] hover:bg-[var(--theme-hover-bg)]'
                            }`}
                          >
                            {dec === 'none' ? 'Normal' : dec}
                          </button>
                        ))}
                      </div>
                    </div>

                    {selectedElement.type === 'text' && (
                      <div>
                        <label className="block font-semibold text-[var(--theme-text-secondary)] mb-1">
                          Link URL (Optional)
                        </label>
                        <DestinationSelector
                          value={selectedElement.href || ''}
                          onChange={(nextHref) =>
                            updateSelectedElement((el) => ({ ...el, href: nextHref }))
                          }
                          allowEmpty
                          placeholder="/page/download, https://..., or mailto:..."
                          ariaLabel="Text element link destination"
                        />
                      </div>
                    )}
                  </div>
                )}

              {/* B. IMAGE INSPECTOR */}
              {selectedElement && selectedElement.type === 'image' && (
                <div className="space-y-4">
                  <div className="grid grid-cols-2 gap-2">
                    <label className="py-2 px-3 bg-[var(--theme-button-bg)] text-[var(--theme-button-text)] font-semibold rounded-lg text-center cursor-pointer hover:opacity-90">
                      {uploadingMedia ? 'Uploading...' : 'Upload New'}
                      <input
                        type="file"
                        accept="image/*"
                        onChange={(e) => handleUploadFile(e, true)}
                        className="hidden"
                      />
                    </label>
                    <button
                      type="button"
                      onClick={() => setLeftTab('media')}
                      className="py-2 px-3 border border-[var(--theme-border)] rounded-lg font-semibold text-[var(--theme-text-primary)] hover:bg-[var(--theme-hover-bg)]"
                    >
                      Media Library
                    </button>
                  </div>

                  {selectedElement.src && (
                    <button
                      type="button"
                      onClick={() =>
                        selectedSection &&
                        setCropTarget({
                          sectionId: selectedSection.id,
                          elementId: selectedElement.id,
                          src: selectedElement.src || '',
                        })
                      }
                      className="w-full py-2 px-3 border border-[var(--theme-border)] rounded-lg font-semibold text-[var(--theme-text-primary)] hover:bg-[var(--theme-hover-bg)] inline-flex items-center justify-center gap-2"
                    >
                      <Crop className="w-3.5 h-3.5" />
                      <span>Crop Image</span>
                    </button>
                  )}

                  <div>
                    <label className="block font-semibold text-[var(--theme-text-secondary)] mb-1">
                      Image URL
                    </label>
                    <input
                      type="text"
                      value={selectedElement.src || ''}
                      onChange={(e) =>
                        updateSelectedElement((el) => ({ ...el, src: e.target.value }))
                      }
                      className="w-full px-2.5 py-1.5 bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg"
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block font-semibold text-[var(--theme-text-secondary)] mb-1">
                        Width
                      </label>
                      <input
                        type="text"
                        value={selectedElement.styles.width || '100%'}
                        onChange={(e) =>
                          updateSelectedElement((el) => ({
                            ...el,
                            styles: { ...el.styles, width: e.target.value },
                          }))
                        }
                        className="w-full px-2.5 py-1.5 bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold text-[var(--theme-text-secondary)] mb-1">
                        Height
                      </label>
                      <input
                        type="text"
                        value={selectedElement.styles.height || '360px'}
                        onChange={(e) =>
                          updateSelectedElement((el) => ({
                            ...el,
                            styles: { ...el.styles, height: e.target.value },
                          }))
                        }
                        className="w-full px-2.5 py-1.5 bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block font-semibold text-[var(--theme-text-secondary)] mb-1">
                        Image Fit
                      </label>
                      <select
                        value={selectedElement.styles.objectFit || 'cover'}
                        onChange={(e) =>
                          updateSelectedElement((el) => ({
                            ...el,
                            styles: {
                              ...el.styles,
                              objectFit: e.target.value as 'cover' | 'contain' | 'fill',
                            },
                          }))
                        }
                        className="w-full px-2 py-1.5 bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg"
                      >
                        <option value="cover">Cover</option>
                        <option value="contain">Contain</option>
                        <option value="fill">Fill</option>
                      </select>
                    </div>
                    <div>
                      <label className="block font-semibold text-[var(--theme-text-secondary)] mb-1">
                        Position
                      </label>
                      <select
                        value={selectedElement.styles.objectPosition || 'center'}
                        onChange={(e) =>
                          updateSelectedElement((el) => ({
                            ...el,
                            styles: { ...el.styles, objectPosition: e.target.value },
                          }))
                        }
                        className="w-full px-2 py-1.5 bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg"
                      >
                        <option value="center">Center</option>
                        <option value="top">Top</option>
                        <option value="bottom">Bottom</option>
                        <option value="left">Left</option>
                        <option value="right">Right</option>
                      </select>
                    </div>
                  </div>

                  <div>
                    <label className="block font-semibold text-[var(--theme-text-secondary)] mb-1">
                      Border Radius ({selectedElement.styles.borderRadius ?? 12}px)
                    </label>
                    <input
                      type="range"
                      min={0}
                      max={48}
                      value={selectedElement.styles.borderRadius ?? 12}
                      onChange={(e) =>
                        updateSelectedElement((el) => ({
                          ...el,
                          styles: { ...el.styles, borderRadius: Number(e.target.value) },
                        }))
                      }
                      className="w-full"
                    />
                  </div>

                  <div>
                    <label className="block font-semibold text-[var(--theme-text-secondary)] mb-1">
                      Alternative Text (SEO & Accessibility)
                    </label>
                    <input
                      type="text"
                      value={selectedElement.alt || ''}
                      onChange={(e) =>
                        updateSelectedElement((el) => ({ ...el, alt: e.target.value }))
                      }
                      className="w-full px-2.5 py-1.5 bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg"
                    />
                  </div>

                  <button
                    type="button"
                    onClick={() => updateSelectedElement((el) => ({ ...el, src: '' }))}
                    className="w-full py-2 border border-rose-200 dark:border-rose-500/30 text-rose-700 dark:text-rose-300 rounded-lg font-semibold hover:bg-rose-50 dark:hover:bg-rose-950/40"
                  >
                    Remove Image
                  </button>
                </div>
              )}

              {/* C. BUTTON INSPECTOR */}
              {selectedElement && selectedElement.type === 'button' && (
                <div className="space-y-4">
                  <div>
                    <label className="block font-semibold text-[var(--theme-text-secondary)] mb-1">
                      Button Label
                    </label>
                    <input
                      type="text"
                      value={selectedElement.content || ''}
                      onChange={(e) =>
                        updateSelectedElement((el) => ({ ...el, content: e.target.value }))
                      }
                      className="w-full px-2.5 py-1.5 bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg"
                    />
                  </div>

                  <div>
                    <label className="block font-semibold text-[var(--theme-text-secondary)] mb-1">
                      Destination Page / URL
                    </label>
                    <DestinationSelector
                      value={selectedElement.href || ''}
                      onChange={(nextHref) =>
                        updateSelectedElement((el) => ({ ...el, href: nextHref }))
                      }
                      allowEmpty={false}
                      placeholder="/page/download or https://..."
                      ariaLabel="Button destination page"
                    />
                  </div>

                  <div>
                    <label className="block font-semibold text-[var(--theme-text-secondary)] mb-1">
                      Background Color
                    </label>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {COLOR_SWATCHES.map((hex) => (
                        <button
                          key={hex}
                          type="button"
                          onClick={() =>
                            updateSelectedElement((el) => ({
                              ...el,
                              styles: { ...el.styles, backgroundColor: hex },
                            }))
                          }
                          style={{ backgroundColor: hex }}
                          className="w-5 h-5 rounded-full border border-[var(--theme-border)]"
                        />
                      ))}
                      <input
                        type="color"
                        value={selectedElement.styles.backgroundColor || '#0F2342'}
                        onChange={(e) =>
                          updateSelectedElement((el) => ({
                            ...el,
                            styles: { ...el.styles, backgroundColor: e.target.value },
                          }))
                        }
                        className="w-6 h-6"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block font-semibold text-[var(--theme-text-secondary)] mb-1">
                      Text Color
                    </label>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {COLOR_SWATCHES.map((hex) => (
                        <button
                          key={hex}
                          type="button"
                          onClick={() =>
                            updateSelectedElement((el) => ({
                              ...el,
                              styles: { ...el.styles, color: hex },
                            }))
                          }
                          style={{ backgroundColor: hex }}
                          className="w-5 h-5 rounded-full border border-[var(--theme-border)]"
                        />
                      ))}
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block font-semibold text-[var(--theme-text-secondary)] mb-1">
                        Pad X ({selectedElement.styles.paddingX ?? 24}px)
                      </label>
                      <input
                        type="range"
                        min={10}
                        max={48}
                        value={selectedElement.styles.paddingX ?? 24}
                        onChange={(e) =>
                          updateSelectedElement((el) => ({
                            ...el,
                            styles: { ...el.styles, paddingX: Number(e.target.value) },
                          }))
                        }
                        className="w-full"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold text-[var(--theme-text-secondary)] mb-1">
                        Pad Y ({selectedElement.styles.paddingY ?? 12}px)
                      </label>
                      <input
                        type="range"
                        min={6}
                        max={28}
                        value={selectedElement.styles.paddingY ?? 12}
                        onChange={(e) =>
                          updateSelectedElement((el) => ({
                            ...el,
                            styles: { ...el.styles, paddingY: Number(e.target.value) },
                          }))
                        }
                        className="w-full"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block font-semibold text-[var(--theme-text-secondary)] mb-1">
                      Border Radius ({selectedElement.styles.borderRadius ?? 8}px)
                    </label>
                    <input
                      type="range"
                      min={0}
                      max={32}
                      value={selectedElement.styles.borderRadius ?? 8}
                      onChange={(e) =>
                        updateSelectedElement((el) => ({
                          ...el,
                          styles: { ...el.styles, borderRadius: Number(e.target.value) },
                        }))
                      }
                      className="w-full"
                    />
                  </div>

                  <div>
                    <label className="block font-semibold text-[var(--theme-text-secondary)] mb-1">
                      Hover Effect
                    </label>
                    <select
                      value={selectedElement.styles.hoverEffect || 'darken'}
                      onChange={(e) =>
                        updateSelectedElement((el) => ({
                          ...el,
                          styles: {
                            ...el.styles,
                            hoverEffect: e.target.value as 'none' | 'darken' | 'lift' | 'outline',
                          },
                        }))
                      }
                      className="w-full px-2.5 py-1.5 bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg"
                    >
                      <option value="darken">Darken Shade</option>
                      <option value="lift">Subtle Lift</option>
                      <option value="outline">Ring Outline</option>
                      <option value="none">None</option>
                    </select>
                  </div>
                </div>
              )}

              {/* C2. VIDEO INSPECTOR */}
              {selectedElement && selectedElement.type === 'video' && (
                <div className="space-y-4">
                  <div>
                    <label className="block font-semibold text-[var(--theme-text-secondary)] mb-1">
                      YouTube or Video URL
                    </label>
                    <input
                      type="text"
                      value={selectedElement.src || ''}
                      onChange={(e) =>
                        updateSelectedElement((el) => ({ ...el, src: e.target.value }))
                      }
                      placeholder="https://www.youtube.com/watch?v=... or /uploads/..."
                      className="w-full px-2.5 py-1.5 bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg"
                    />
                    {(() => {
                      const parsed = parseVideoSource(selectedElement.src);
                      if (parsed.kind === 'youtube') {
                        return (
                          <p className="mt-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                            YouTube video ready (ID: {parsed.videoId})
                          </p>
                        );
                      }
                      if (parsed.kind === 'youtube_invalid' || parsed.kind === 'unsupported') {
                        return (
                          <p className="mt-1 text-[11px] text-rose-700 dark:text-rose-300">
                            {parsed.reason}
                          </p>
                        );
                      }
                      return null;
                    })()}
                  </div>

                  <div>
                    <label className="block font-semibold text-[var(--theme-text-secondary)] mb-1">
                      Or Upload Video File
                    </label>
                    <label className="block w-full py-2 px-3 bg-[var(--theme-button-bg)] text-[var(--theme-button-text)] font-semibold rounded-lg text-center cursor-pointer hover:opacity-90">
                      {uploadingMedia ? 'Uploading...' : 'Upload MP4 / WebM'}
                      <input
                        type="file"
                        accept="video/*"
                        onChange={async (e) => {
                          const file = e.target.files?.[0];
                          if (!file) return;
                          setUploadingMedia(true);
                          try {
                            const data = await uploadScopedFile(file, 'public');
                            updateSelectedElement((el) => ({ ...el, src: data.url }));
                          } catch (err) {
                            setSavedToast(err instanceof Error ? err.message : 'Upload failed');
                          } finally {
                            setUploadingMedia(false);
                          }
                        }}
                        className="hidden"
                      />
                    </label>
                  </div>

                  <div>
                    <label className="block font-semibold text-[var(--theme-text-secondary)] mb-1">
                      Video Title (Accessibility)
                    </label>
                    <input
                      type="text"
                      value={selectedElement.alt || ''}
                      onChange={(e) =>
                        updateSelectedElement((el) => ({ ...el, alt: e.target.value }))
                      }
                      placeholder="Lesson introduction video"
                      className="w-full px-2.5 py-1.5 bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg"
                    />
                  </div>

                  <div>
                    <label className="block font-semibold text-[var(--theme-text-secondary)] mb-1">
                      Border Radius ({selectedElement.styles.borderRadius ?? 12}px)
                    </label>
                    <input
                      type="range"
                      min={0}
                      max={32}
                      value={selectedElement.styles.borderRadius ?? 12}
                      onChange={(e) =>
                        updateSelectedElement((el) => ({
                          ...el,
                          styles: { ...el.styles, borderRadius: Number(e.target.value) },
                        }))
                      }
                      className="w-full"
                    />
                  </div>

                  {selectedElement.src && (
                    <button
                      type="button"
                      onClick={() => updateSelectedElement((el) => ({ ...el, src: '' }))}
                      className="w-full py-2 border border-rose-200 dark:border-rose-500/30 text-rose-700 dark:text-rose-300 rounded-lg font-semibold hover:bg-rose-50 dark:hover:bg-rose-950/40"
                    >
                      Remove Video
                    </button>
                  )}
                </div>
              )}

              {/* D. SECTION INSPECTOR */}
              {!selectedElement && selectedSection && (
                <div className="space-y-4">
                  <div>
                    <label className="block font-semibold text-[var(--theme-text-secondary)] mb-1">
                      Section Name
                    </label>
                    <input
                      type="text"
                      value={selectedSection.name}
                      onChange={(e) =>
                        updateSelectedSection((s) => ({ ...s, name: e.target.value }))
                      }
                      className="w-full px-2.5 py-1.5 bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg"
                    />
                  </div>

                  <div>
                    <label className="block font-semibold text-[var(--theme-text-secondary)] mb-1">
                      Background Color
                    </label>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {COLOR_SWATCHES.map((hex) => (
                        <button
                          key={hex}
                          type="button"
                          onClick={() =>
                            updateSelectedSection((s) => ({
                              ...s,
                              styles: { ...s.styles, backgroundColor: hex },
                            }))
                          }
                          style={{ backgroundColor: hex }}
                          className="w-5 h-5 rounded-full border border-[var(--theme-border)]"
                        />
                      ))}
                      <input
                        type="color"
                        value={selectedSection.styles.backgroundColor || '#FFFFFF'}
                        onChange={(e) =>
                          updateSelectedSection((s) => ({
                            ...s,
                            styles: { ...s.styles, backgroundColor: e.target.value },
                          }))
                        }
                        className="w-6 h-6"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block font-semibold text-[var(--theme-text-secondary)] mb-1">
                      Background Image URL
                    </label>
                    <input
                      type="text"
                      value={selectedSection.styles.backgroundImage || ''}
                      onChange={(e) =>
                        updateSelectedSection((s) => ({
                          ...s,
                          styles: { ...s.styles, backgroundImage: e.target.value },
                        }))
                      }
                      placeholder="Paste image URL or pick from Media"
                      className="w-full px-2.5 py-1.5 bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg"
                    />
                    {selectedSection.styles.backgroundImage && (
                      <div className="mt-2 space-y-2">
                        <label className="block text-[11px] text-[var(--theme-text-secondary)]">
                          Overlay Scrim ({Math.round((selectedSection.styles.overlayOpacity ?? 0.45) * 100)}%)
                        </label>
                        <input
                          type="range"
                          min={0}
                          max={0.85}
                          step={0.05}
                          value={selectedSection.styles.overlayOpacity ?? 0.45}
                          onChange={(e) =>
                            updateSelectedSection((s) => ({
                              ...s,
                              styles: { ...s.styles, overlayOpacity: Number(e.target.value) },
                            }))
                          }
                          className="w-full"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            updateSelectedSection((s) => ({
                              ...s,
                              styles: { ...s.styles, backgroundImage: '' },
                            }))
                          }
                          className="text-[11px] text-rose-600 dark:text-rose-400 hover:underline"
                        >
                          Clear background image
                        </button>
                      </div>
                    )}
                  </div>

                  <div>
                    <label className="block font-semibold text-[var(--theme-text-secondary)] mb-1">
                      Container Width
                    </label>
                    <select
                      value={selectedSection.styles.maxWidth || '1200px'}
                      onChange={(e) =>
                        updateSelectedSection((s) => ({
                          ...s,
                          styles: { ...s.styles, maxWidth: e.target.value },
                        }))
                      }
                      className="w-full px-2.5 py-1.5 bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg"
                    >
                      <option value="100%">Full Width (100%)</option>
                      <option value="1280px">Wide (1280px)</option>
                      <option value="1200px">Standard (1200px)</option>
                      <option value="900px">Focused (900px)</option>
                    </select>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block font-semibold text-[var(--theme-text-secondary)] mb-1">
                        Top Pad ({selectedSection.styles.paddingTop ?? 64}px)
                      </label>
                      <input
                        type="range"
                        min={16}
                        max={140}
                        step={4}
                        value={selectedSection.styles.paddingTop ?? 64}
                        onChange={(e) =>
                          updateSelectedSection((s) => ({
                            ...s,
                            styles: { ...s.styles, paddingTop: Number(e.target.value) },
                          }))
                        }
                        className="w-full"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold text-[var(--theme-text-secondary)] mb-1">
                        Bottom Pad ({selectedSection.styles.paddingBottom ?? 64}px)
                      </label>
                      <input
                        type="range"
                        min={16}
                        max={140}
                        step={4}
                        value={selectedSection.styles.paddingBottom ?? 64}
                        onChange={(e) =>
                          updateSelectedSection((s) => ({
                            ...s,
                            styles: { ...s.styles, paddingBottom: Number(e.target.value) },
                          }))
                        }
                        className="w-full"
                      />
                    </div>
                  </div>

                  {selectedSection.type === 'membership' && (
                    <div className="p-3.5 rounded-xl bg-[var(--theme-hover-bg)] border border-[var(--theme-border)] space-y-3">
                      <div className="font-semibold text-[var(--theme-text-primary)] text-xs uppercase tracking-wider">
                        Membership Plans & Design
                      </div>

                      <div>
                        <label className="block font-semibold text-[var(--theme-text-secondary)] mb-1">
                          Editing Plan
                        </label>
                        <select
                          value={draftLifetimePlan.id}
                          onChange={(e) => setSelectedEditPlanId(e.target.value)}
                          className="w-full px-2.5 py-1.5 border border-[var(--theme-border)] rounded-lg bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] font-semibold"
                        >
                          {draftPlans.map((pl) => (
                            <option key={pl.id} value={pl.id}>
                              {pl.name} ({pl.priceAmount.toLocaleString()} {pl.currency})
                              {pl.isPublished === false ? ' [Hidden]' : ''}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="grid grid-cols-2 gap-2">
                        <label className="flex items-center gap-2 bg-[var(--theme-card-bg)] text-[var(--theme-text-primary)] px-2.5 py-1.5 rounded border border-[var(--theme-border)] cursor-pointer">
                          <input
                            type="checkbox"
                            checked={draftLifetimePlan.isPublished !== false}
                            onChange={(e) =>
                              updateDraftPlan((p) => ({ ...p, isPublished: e.target.checked }))
                            }
                          />
                          <span>Enabled</span>
                        </label>
                        <label className="flex items-center gap-2 bg-[var(--theme-card-bg)] text-[var(--theme-text-primary)] px-2.5 py-1.5 rounded border border-[var(--theme-border)] cursor-pointer">
                          <input
                            type="checkbox"
                            checked={Boolean(draftLifetimePlan.highlighted)}
                            onChange={(e) =>
                              updateDraftPlan((p) => ({ ...p, highlighted: e.target.checked }))
                            }
                          />
                          <span>Featured</span>
                        </label>
                      </div>

                      <div>
                        <label className="block font-semibold text-[var(--theme-text-secondary)] mb-1">
                          Plan Name
                        </label>
                        <input
                          type="text"
                          value={draftLifetimePlan.name}
                          onChange={(e) =>
                            updateDraftPlan((p) => ({ ...p, name: e.target.value }))
                          }
                          className="w-full px-2.5 py-1.5 border border-[var(--theme-border)] rounded-lg bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)]"
                        />
                      </div>

                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label className="block font-semibold text-[var(--theme-text-secondary)] mb-1">
                            Price
                          </label>
                          <input
                            type="number"
                            min={0}
                            value={draftLifetimePlan.priceAmount}
                            onChange={(e) =>
                              updateDraftPlan((p) => ({
                                ...p,
                                priceAmount: Number(e.target.value),
                              }))
                            }
                            className="w-full px-2.5 py-1.5 border border-[var(--theme-border)] rounded-lg bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] font-mono-tabular"
                          />
                        </div>
                        <div>
                          <label className="block font-semibold text-[var(--theme-text-secondary)] mb-1">
                            Currency
                          </label>
                          <input
                            type="text"
                            value={draftLifetimePlan.currency}
                            onChange={(e) =>
                              updateDraftPlan((p) => ({ ...p, currency: e.target.value }))
                            }
                            className="w-full px-2.5 py-1.5 border border-[var(--theme-border)] rounded-lg bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] font-mono-tabular"
                          />
                        </div>
                      </div>

                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label className="block font-semibold text-[var(--theme-text-secondary)] mb-1">
                            Duration Days (0=Lifetime)
                          </label>
                          <input
                            type="number"
                            min={0}
                            value={draftLifetimePlan.durationDays ?? 0}
                            onChange={(e) =>
                              updateDraftPlan((p) => ({
                                ...p,
                                durationDays: Number(e.target.value),
                              }))
                            }
                            className="w-full px-2.5 py-1.5 border border-[var(--theme-border)] rounded-lg bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] font-mono-tabular"
                          />
                        </div>
                        <div>
                          <label className="block font-semibold text-[var(--theme-text-secondary)] mb-1">
                            Duration Label
                          </label>
                          <input
                            type="text"
                            value={draftLifetimePlan.durationLabel || ''}
                            onChange={(e) =>
                              updateDraftPlan((p) => ({ ...p, durationLabel: e.target.value }))
                            }
                            className="w-full px-2.5 py-1.5 border border-[var(--theme-border)] rounded-lg bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)]"
                          />
                        </div>
                      </div>

                      <div>
                        <label className="block font-semibold text-[var(--theme-text-secondary)] mb-1">
                          Tagline
                        </label>
                        <input
                          type="text"
                          value={draftLifetimePlan.tagline || ''}
                          onChange={(e) =>
                            updateDraftPlan((p) => ({ ...p, tagline: e.target.value }))
                          }
                          className="w-full px-2.5 py-1.5 border border-[var(--theme-border)] rounded-lg bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)]"
                        />
                      </div>

                      <div>
                        <label className="block font-semibold text-[var(--theme-text-secondary)] mb-1">
                          Billing Label
                        </label>
                        <input
                          type="text"
                          value={draftLifetimePlan.billingLabel ?? ''}
                          onChange={(e) =>
                            updateDraftPlan((p) => ({ ...p, billingLabel: e.target.value }))
                          }
                          placeholder="Leave blank to hide"
                          className="w-full px-2.5 py-1.5 border border-[var(--theme-border)] rounded-lg bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)]"
                        />
                      </div>

                      <div>
                        <label className="block font-semibold text-[var(--theme-text-secondary)] mb-1">
                          Price Subtitle / Billing Note
                        </label>
                        <input
                          type="text"
                          maxLength={140}
                          value={draftLifetimePlan.priceSubtitle || ''}
                          onChange={(e) =>
                            updateDraftPlan((p) => ({ ...p, priceSubtitle: e.target.value }))
                          }
                          placeholder="Leave blank to hide below price"
                          className="w-full px-2.5 py-1.5 border border-[var(--theme-border)] rounded-lg bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)]"
                        />
                      </div>

                      <div>
                        <label className="block font-semibold text-[var(--theme-text-secondary)] mb-1">
                          Modal Summary Card Header
                        </label>
                        <input
                          type="text"
                          maxLength={100}
                          value={draftLifetimePlan.summaryHeader ?? ''}
                          onChange={(e) =>
                            updateDraftPlan((p) => ({ ...p, summaryHeader: e.target.value }))
                          }
                          placeholder="e.g. Selected Plan Summary"
                          className="w-full px-2.5 py-1.5 border border-[var(--theme-border)] rounded-lg bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)]"
                        />
                      </div>

                      <div>
                        <label className="block font-semibold text-[var(--theme-text-secondary)] mb-1">
                          Allowed Modules
                        </label>
                        <div className="flex flex-wrap gap-1.5">
                          {(
                            ['listening', 'reading', 'speaking', 'writing', 'grammar'] as SkillModule[]
                          ).map((mod) => {
                            const currentMods = draftLifetimePlan.allowedModules || [
                              'listening',
                              'reading',
                              'speaking',
                              'writing',
                              'grammar',
                            ];
                            const checked = currentMods.includes(mod);
                            return (
                              <label
                                key={mod}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[var(--theme-border)] bg-[var(--theme-card-bg)] capitalize cursor-pointer text-[11px]"
                              >
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() => {
                                    const nextMods = checked
                                      ? currentMods.filter((m) => m !== mod)
                                      : [...currentMods, mod];
                                    if (nextMods.length === 0) return;
                                    updateDraftPlan((p) => ({ ...p, allowedModules: nextMods }));
                                  }}
                                />
                                <span>{mod}</span>
                              </label>
                            );
                          })}
                        </div>
                      </div>

                      <div>
                        <label className="block font-semibold text-[var(--theme-text-secondary)] mb-1">
                          Description
                        </label>
                        <textarea
                          rows={2}
                          value={draftLifetimePlan.description || ''}
                          onChange={(e) =>
                            updateDraftPlan((p) => ({ ...p, description: e.target.value }))
                          }
                          className="w-full p-2 border border-[var(--theme-border)] rounded-lg bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)]"
                        />
                      </div>

                      <div>
                        <label className="block font-semibold text-[var(--theme-text-secondary)] mb-1">
                          Benefits (1 per line)
                        </label>
                        <textarea
                          rows={4}
                          value={draftLifetimePlan.features.join('\n')}
                          onChange={(e) =>
                            updateDraftPlan((p) => ({
                              ...p,
                              features: e.target.value.split('\n').filter(Boolean),
                            }))
                          }
                          className="w-full p-2 border border-[var(--theme-border)] rounded-lg bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)]"
                        />
                      </div>

                      <div>
                        <label className="block font-semibold text-[var(--theme-text-secondary)] mb-1">
                          Button Text
                        </label>
                        <input
                          type="text"
                          value={draftLifetimePlan.buttonText || ''}
                          onChange={(e) =>
                            updateDraftPlan((p) => ({ ...p, buttonText: e.target.value }))
                          }
                          className="w-full px-2.5 py-1.5 border border-[var(--theme-border)] rounded-lg bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)]"
                        />
                      </div>

                      {/* Membership Card Custom Image Upload & Framing */}
                      <div className="pt-2 border-t border-[var(--theme-border)] space-y-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-[var(--theme-text-secondary)]">
                            Card Visual Image
                          </span>
                          <div className="flex items-center gap-1.5">
                            <label className="px-2.5 py-1 bg-[var(--theme-button-bg)] text-[var(--theme-button-text)] text-[11px] font-semibold rounded cursor-pointer hover:opacity-90">
                              {uploadingMembershipImg
                                ? 'Uploading...'
                                : sanitizeDisplayUrl(draftLifetimePlan.cardStyles?.imageUrl)
                                  ? 'Replace'
                                  : 'Upload'}
                              <input
                                type="file"
                                accept="image/jpeg,image/png,image/webp,image/gif"
                                disabled={uploadingMembershipImg}
                                onChange={async (e) => {
                                  const file = e.target.files?.[0];
                                  e.target.value = '';
                                  if (!file) return;
                                  setMembershipImgErr('');
                                  setMembershipImgDiag('');
                                  setUploadingMembershipImg(true);
                                  try {
                                    const res = await uploadImageAsset(file, 'membership');
                                    updateDraftPlan((p) => ({
                                      ...p,
                                      cardStyles: { ...p.cardStyles, imageUrl: res.url },
                                    }));
                                    await addMediaItem({
                                      id: sanitizeId(`media_membership_${Date.now()}`),
                                      name: file.name,
                                      url: res.url,
                                      category: 'image',
                                      mimeType: res.mimeType,
                                      sizeBytes: res.sizeBytes,
                                      altText: `${draftLifetimePlan.name} card image`,
                                      isPublished: true,
                                      uploadedBy: firebaseUser?.uid || 'admin',
                                    });
                                    if (res.firebaseStorageError) {
                                      setMembershipImgDiag(res.firebaseStorageError);
                                    }
                                  } catch (err) {
                                    setMembershipImgErr(
                                      err instanceof Error
                                        ? err.message
                                        : 'Membership image upload failed.'
                                    );
                                  } finally {
                                    setUploadingMembershipImg(false);
                                  }
                                }}
                                className="hidden"
                              />
                            </label>
                            {sanitizeDisplayUrl(draftLifetimePlan.cardStyles?.imageUrl) && (
                              <button
                                type="button"
                                onClick={() =>
                                  updateDraftPlan((p) => ({
                                    ...p,
                                    cardStyles: { ...p.cardStyles, imageUrl: '' },
                                  }))
                                }
                                className="px-2 py-1 border border-rose-200 dark:border-rose-500/30 text-rose-700 dark:text-rose-300 text-[11px] font-semibold rounded hover:bg-rose-50 dark:hover:bg-rose-950/40"
                              >
                                Remove
                              </button>
                            )}
                          </div>
                        </div>

                        {membershipImgErr && (
                          <div className="p-2 rounded bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-500/30 text-[11px] text-rose-700 dark:text-rose-300">
                            {membershipImgErr}
                          </div>
                        )}
                        {membershipImgDiag && (
                          <div className="p-2 rounded bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-500/30 text-[11px] text-amber-900 dark:text-amber-200 leading-relaxed">
                            {membershipImgDiag}
                          </div>
                        )}

                        {sanitizeDisplayUrl(draftLifetimePlan.cardStyles?.imageUrl) && (
                          <div className="space-y-2.5 bg-[var(--theme-card-bg)] p-2.5 rounded-lg border border-[var(--theme-border)]">
                            <img
                              src={sanitizeDisplayUrl(draftLifetimePlan.cardStyles?.imageUrl)}
                              alt={draftLifetimePlan.cardStyles?.imageAlt || 'Membership preview'}
                              style={{
                                width: draftLifetimePlan.cardStyles?.imageWidth || '100%',
                                maxWidth: '100%',
                                height: '110px',
                                objectFit: draftLifetimePlan.cardStyles?.imageFit || 'cover',
                                objectPosition:
                                  draftLifetimePlan.cardStyles?.imagePosition || 'center',
                                borderRadius: `${
                                  draftLifetimePlan.cardStyles?.imageBorderRadius ?? 14
                                }px`,
                              }}
                              className="mx-auto block border border-[var(--theme-border)]"
                            />
                            <div className="grid grid-cols-2 gap-2">
                              <div>
                                <label className="block text-[11px] font-semibold text-[var(--theme-text-secondary)] mb-0.5">
                                  Width
                                </label>
                                <select
                                  value={draftLifetimePlan.cardStyles?.imageWidth || '100%'}
                                  onChange={(e) =>
                                    updateDraftPlan((p) => ({
                                      ...p,
                                      cardStyles: { ...p.cardStyles, imageWidth: e.target.value },
                                    }))
                                  }
                                  className="w-full px-2 py-1 border border-[var(--theme-border)] rounded bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] text-[11px]"
                                >
                                  <option value="100%">100%</option>
                                  <option value="85%">85%</option>
                                  <option value="70%">70%</option>
                                  <option value="50%">50%</option>
                                </select>
                              </div>
                              <div>
                                <label className="block text-[11px] font-semibold text-[var(--theme-text-secondary)] mb-0.5">
                                  Fit
                                </label>
                                <select
                                  value={draftLifetimePlan.cardStyles?.imageFit || 'cover'}
                                  onChange={(e) =>
                                    updateDraftPlan((p) => ({
                                      ...p,
                                      cardStyles: {
                                        ...p.cardStyles,
                                        imageFit: e.target.value as 'cover' | 'contain' | 'fill',
                                      },
                                    }))
                                  }
                                  className="w-full px-2 py-1 border border-[var(--theme-border)] rounded bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] text-[11px]"
                                >
                                  <option value="cover">Cover</option>
                                  <option value="contain">Contain</option>
                                  <option value="fill">Fill</option>
                                </select>
                              </div>
                              <div>
                                <label className="block text-[11px] font-semibold text-[var(--theme-text-secondary)] mb-0.5">
                                  Position
                                </label>
                                <select
                                  value={draftLifetimePlan.cardStyles?.imagePosition || 'center'}
                                  onChange={(e) =>
                                    updateDraftPlan((p) => ({
                                      ...p,
                                      cardStyles: {
                                        ...p.cardStyles,
                                        imagePosition: e.target.value as
                                          | 'center'
                                          | 'top'
                                          | 'bottom'
                                          | 'left'
                                          | 'right',
                                      },
                                    }))
                                  }
                                  className="w-full px-2 py-1 border border-[var(--theme-border)] rounded bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] text-[11px]"
                                >
                                  <option value="center">Center</option>
                                  <option value="top">Top</option>
                                  <option value="bottom">Bottom</option>
                                  <option value="left">Left</option>
                                  <option value="right">Right</option>
                                </select>
                              </div>
                              <div>
                                <label className="block text-[11px] font-semibold text-[var(--theme-text-secondary)] mb-0.5">
                                  Max H ({parseInt(draftLifetimePlan.cardStyles?.imageHeight || '240', 10) || 240}px)
                                </label>
                                <input
                                  type="range"
                                  min={140}
                                  max={420}
                                  step={10}
                                  value={
                                    parseInt(
                                      draftLifetimePlan.cardStyles?.imageHeight || '240',
                                      10
                                    ) || 240
                                  }
                                  onChange={(e) =>
                                    updateDraftPlan((p) => ({
                                      ...p,
                                      cardStyles: {
                                        ...p.cardStyles,
                                        imageHeight: `${e.target.value}px`,
                                      },
                                    }))
                                  }
                                  className="w-full"
                                />
                              </div>
                            </div>
                          </div>
                        )}
                      </div>

                      <div className="pt-2 border-t border-[var(--theme-border)] space-y-2.5">
                        <div className="font-semibold text-[var(--theme-text-secondary)]">
                          Card Design Colors
                        </div>
                        <div className="grid grid-cols-2 gap-2">
                          <label className="flex items-center justify-between gap-2 bg-[var(--theme-card-bg)] text-[var(--theme-text-primary)] px-2 py-1.5 rounded border border-[var(--theme-border)]">
                            <span>Card BG</span>
                            <input
                              type="color"
                              value={draftLifetimePlan.cardStyles?.backgroundColor || '#0F2342'}
                              onChange={(e) =>
                                updateDraftPlan((p) => ({
                                  ...p,
                                  cardStyles: { ...p.cardStyles, backgroundColor: e.target.value },
                                }))
                              }
                              className="w-6 h-5 cursor-pointer"
                            />
                          </label>
                          <label className="flex items-center justify-between gap-2 bg-[var(--theme-card-bg)] text-[var(--theme-text-primary)] px-2 py-1.5 rounded border border-[var(--theme-border)]">
                            <span>Text</span>
                            <input
                              type="color"
                              value={draftLifetimePlan.cardStyles?.textColor || '#FFFFFF'}
                              onChange={(e) =>
                                updateDraftPlan((p) => ({
                                  ...p,
                                  cardStyles: { ...p.cardStyles, textColor: e.target.value },
                                }))
                              }
                              className="w-6 h-5 cursor-pointer"
                            />
                          </label>
                          <label className="flex items-center justify-between gap-2 bg-[var(--theme-card-bg)] text-[var(--theme-text-primary)] px-2 py-1.5 rounded border border-[var(--theme-border)]">
                            <span>Accent</span>
                            <input
                              type="color"
                              value={draftLifetimePlan.cardStyles?.accentColor || '#F59E0B'}
                              onChange={(e) =>
                                updateDraftPlan((p) => ({
                                  ...p,
                                  cardStyles: { ...p.cardStyles, accentColor: e.target.value },
                                }))
                              }
                              className="w-6 h-5 cursor-pointer"
                            />
                          </label>
                          <label className="flex items-center justify-between gap-2 bg-[var(--theme-card-bg)] text-[var(--theme-text-primary)] px-2 py-1.5 rounded border border-[var(--theme-border)]">
                            <span>Button BG</span>
                            <input
                              type="color"
                              value={draftLifetimePlan.cardStyles?.buttonColor || '#D97706'}
                              onChange={(e) =>
                                updateDraftPlan((p) => ({
                                  ...p,
                                  cardStyles: { ...p.cardStyles, buttonColor: e.target.value },
                                }))
                              }
                              className="w-6 h-5 cursor-pointer"
                            />
                          </label>
                        </div>
                        <div>
                          <label className="block font-semibold text-[var(--theme-text-secondary)] mb-1">
                            Card Corner Radius ({draftLifetimePlan.cardStyles?.borderRadius ?? 20}px)
                          </label>
                          <input
                            type="range"
                            min={0}
                            max={32}
                            value={draftLifetimePlan.cardStyles?.borderRadius ?? 20}
                            onChange={(e) =>
                              updateDraftPlan((p) => ({
                                ...p,
                                cardStyles: {
                                  ...p.cardStyles,
                                  borderRadius: Number(e.target.value),
                                },
                              }))
                            }
                            className="w-full"
                          />
                        </div>
                      </div>
                    </div>
                  )}

                  <div className="pt-3 border-t border-[var(--theme-border)] grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => moveSectionOrder(selectedSection.id, -1)}
                      className="py-2 px-2.5 border border-[var(--theme-border)] rounded-lg font-semibold text-[var(--theme-text-primary)] hover:bg-[var(--theme-hover-bg)] inline-flex items-center justify-center gap-1"
                    >
                      <ArrowUp className="w-3.5 h-3.5" />
                      <span>Move Up</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => moveSectionOrder(selectedSection.id, 1)}
                      className="py-2 px-2.5 border border-[var(--theme-border)] rounded-lg font-semibold text-[var(--theme-text-primary)] hover:bg-[var(--theme-hover-bg)] inline-flex items-center justify-center gap-1"
                    >
                      <ArrowDown className="w-3.5 h-3.5" />
                      <span>Move Down</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => duplicateSection(selectedSection.id)}
                      className="py-2 px-2.5 border border-[var(--theme-border)] rounded-lg font-semibold text-[var(--theme-text-primary)] hover:bg-[var(--theme-hover-bg)] inline-flex items-center justify-center gap-1"
                    >
                      <Copy className="w-3.5 h-3.5" />
                      <span>Duplicate</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => deleteSection(selectedSection.id)}
                      className="py-2 px-2.5 border border-rose-200 dark:border-rose-500/30 rounded-lg font-semibold text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/40 inline-flex items-center justify-center gap-1"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Delete</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          </aside>
        )}
      </div>

      {cropTarget && (
        <ImageCropModal
          imageUrl={cropTarget.src}
          onClose={() => setCropTarget(null)}
          onCropped={async (newUrl) => {
            commitDraft((pg) => ({
              ...pg,
              sections: pg.sections.map((s) =>
                s.id === cropTarget.sectionId
                  ? {
                      ...s,
                      elements: s.elements.map((e) =>
                        e.id === cropTarget.elementId ? { ...e, src: newUrl } : e
                      ),
                    }
                  : s
              ),
            }));
            await addMediaItem({
              id: sanitizeId(`crop_${Date.now()}`),
              name: 'Cropped Editor Visual',
              url: newUrl,
              category: 'image',
              mimeType: 'image/jpeg',
              isPublished: true,
              uploadedBy: firebaseUser?.uid || 'admin',
            });
            setCropTarget(null);
          }}
        />
      )}
    </div>
  );
}
