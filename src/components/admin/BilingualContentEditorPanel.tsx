import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  EyeOff,
  Globe,
  Languages,
  Save,
  ShieldAlert,
} from 'lucide-react';
import { useApp } from '../../context/AppContext';
import { DEFAULT_NAV_ITEMS } from '../../data/defaultSeed';
import {
  containsMyanmarScript,
  createEmptyBurmeseStore,
  getBurmeseContactField,
  getBurmeseElementText,
  getBurmeseFooterSummary,
  getBurmeseItemText,
  getBurmeseModuleText,
  getBurmeseNavLabel,
  getBurmesePlanFeatures,
  getBurmesePlanText,
} from '../../i18n/burmeseCms';
import { InlineHyperlinkEditor } from '../common/InlineHyperlinkEditor';
import { RichInlineText } from '../RichInlineText';
import type {
  BurmeseContactOverride,
  BurmeseContentStore,
  BurmesePlanOverride,
  MembershipPlan,
  SitePage,
  SiteSettings,
  SkillModule,
} from '../../types';

type EditorContentLang = 'en' | 'my';
type EditorSectionArea = 'pages' | 'plans' | 'modules' | 'site';

const SKILL_MODULE_DEFAULTS: Record<SkillModule, { label: string; title: string; subtitle: string }> = {
  listening: {
    label: 'Listening',
    title: 'Listening Studio',
    subtitle: 'Audio workshops, transcripts, and comprehension accuracy checks.',
  },
  reading: {
    label: 'Reading',
    title: 'Reading & Analysis',
    subtitle: 'Long-form passages, vocabulary context, and comprehension drills.',
  },
  speaking: {
    label: 'Speaking',
    title: 'Speaking & Conversation',
    subtitle: 'Dialogue models, pronunciation focus, and sample interview responses.',
  },
  writing: {
    label: 'Writing',
    title: 'Writing Learning Studio',
    subtitle: 'Paragraphs, emails, academic essays, IELTS tasks, and personal teacher feedback.',
  },
  grammar: {
    label: 'Grammar',
    title: 'Grammar & Style',
    subtitle: 'Clear syntax explanations, annotated examples, and answer-keyed drills.',
  },
};

const CONTACT_FIELD_META: {
  key: keyof BurmeseContactOverride;
  label: string;
  englishDefault: string;
  multiline?: boolean;
}[] = [
  { key: 'kicker', label: 'Contact Kicker', englishDefault: 'Support & Admissions' },
  { key: 'title', label: 'Contact Heading', englishDefault: 'Contact English Paradise' },
  {
    key: 'subtitle',
    label: 'Contact Subtitle',
    englishDefault:
      'Have questions about placement testing, membership plans, or writing teacher feedback? Send our team a message.',
    multiline: true,
  },
  { key: 'officeAddress', label: 'Office Address', englishDefault: '' },
  { key: 'receivedTitle', label: 'Form Submitted Title', englishDefault: 'Message received' },
  {
    key: 'receivedDesc',
    label: 'Form Submitted Description',
    englishDefault: 'Thank you for contacting English Paradise. Our admissions team will reply shortly.',
    multiline: true,
  },
];

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/**
 * Strip whitespace-only entries ONLY when saving to Firestore so typing spaces,
 * pressing Enter for new lines, or mixing English and Myanmar Unicode mid-edit
 * is never interrupted or altered.
 */
function sanitizeBurmeseDraftForSave(draft: BurmeseContentStore): BurmeseContentStore {
  const next = cloneJson(draft);
  for (const [pageId, pageEntry] of Object.entries(next.pages || {})) {
    for (const [secId, secEntry] of Object.entries(pageEntry?.sections || {})) {
      if (secEntry?.elements) {
        for (const [elId, elEntry] of Object.entries(secEntry.elements)) {
          if (typeof elEntry.content === 'string' && !elEntry.content.trim()) {
            delete elEntry.content;
          }
          if (typeof elEntry.secondaryContent === 'string' && !elEntry.secondaryContent.trim()) {
            delete elEntry.secondaryContent;
          }
          if (Object.keys(elEntry).length === 0) {
            delete secEntry.elements[elId];
          }
        }
        if (Object.keys(secEntry.elements).length === 0) {
          delete secEntry.elements;
        }
      }
      if (secEntry?.items) {
        for (const [itemId, itemEntry] of Object.entries(secEntry.items)) {
          for (const key of ['title', 'subtitle', 'description', 'meta'] as const) {
            const val = itemEntry[key];
            if (typeof val === 'string' && !val.trim()) {
              delete itemEntry[key];
            }
          }
          if (Object.keys(itemEntry).length === 0) {
            delete secEntry.items[itemId];
          }
        }
        if (Object.keys(secEntry.items).length === 0) {
          delete secEntry.items;
        }
      }
      if (Object.keys(secEntry || {}).length === 0) {
        delete pageEntry.sections![secId];
      }
    }
    if (!pageEntry?.sections || Object.keys(pageEntry.sections).length === 0) {
      delete next.pages[pageId];
    }
  }
  for (const [planId, planEntry] of Object.entries(next.membershipPlans || {})) {
    if (Array.isArray(planEntry.features)) {
      const cleaned = planEntry.features.map((line) => line.trim()).filter(Boolean);
      if (cleaned.length > 0) planEntry.features = cleaned;
      else delete planEntry.features;
    }
    for (const key of ['name', 'tagline', 'description', 'billingLabel', 'priceSubtitle', 'buttonText'] as const) {
      const val = planEntry[key];
      if (typeof val === 'string' && !val.trim()) {
        delete planEntry[key];
      }
    }
    if (Object.keys(planEntry).length === 0) {
      delete next.membershipPlans[planId];
    }
  }
  for (const [mod, modEntry] of Object.entries(next.modules || {})) {
    if (!modEntry) continue;
    if (typeof modEntry.title === 'string' && !modEntry.title.trim()) delete modEntry.title;
    if (typeof modEntry.subtitle === 'string' && !modEntry.subtitle.trim()) delete modEntry.subtitle;
    if (Object.keys(modEntry).length === 0) {
      delete next.modules[mod as SkillModule];
    }
  }
  if (next.contact) {
    for (const key of Object.keys(next.contact) as (keyof BurmeseContactOverride)[]) {
      const val = next.contact[key];
      if (typeof val === 'string' && !val.trim()) {
        delete next.contact[key];
      }
    }
  }
  if (next.settings) {
    if (next.settings.navLabels) {
      for (const [navId, val] of Object.entries(next.settings.navLabels)) {
        if (typeof val === 'string' && !val.trim()) {
          delete next.settings.navLabels[navId];
        }
      }
    }
    if (typeof next.settings.footerSummary === 'string' && !next.settings.footerSummary.trim()) {
      delete next.settings.footerSummary;
    }
  }
  return next;
}

function getElementLabel(role?: string, type?: string, index?: number): string {
  if (role === 'kicker') return 'Kicker / Eyebrow';
  if (role === 'headline') return 'Main Headline';
  if (role === 'subheadline') return 'Subheadline / Description';
  if (role === 'section_title') return 'Section Heading';
  if (role === 'section_subtitle') return 'Section Subtitle';
  if (role === 'primary_cta') return 'Primary Button';
  if (role === 'secondary_cta') return 'Secondary Button';
  return `${type === 'button' ? 'Button' : type === 'heading' ? 'Heading' : 'Text'} #${(index ?? 0) + 1}`;
}

export function BilingualContentEditorPanel({
  onToast,
}: {
  onToast: (message: string, tone?: 'success' | 'error') => void;
}) {
  const {
    isAdmin,
    sitePages,
    membershipPlans,
    siteSettings,
    burmeseContent,
    saveSitePage,
    saveMembershipPlan,
    saveSiteSettings,
    saveBurmeseContent,
  } = useApp();

  const [contentLang, setContentLang] = useState<EditorContentLang>('my');
  const [area, setArea] = useState<EditorSectionArea>('pages');
  const [selectedPageId, setSelectedPageId] = useState<string>('home');
  const [showPreview, setShowPreview] = useState<boolean>(true);
  const [saving, setSaving] = useState(false);
  const [statusBanner, setStatusBanner] = useState<{
    tone: 'success' | 'error';
    text: string;
  } | null>(null);

  // Separate drafts so editing Burmese NEVER mutates English drafts and vice versa.
  const [myDraft, setMyDraft] = useState<BurmeseContentStore>(() =>
    cloneJson(burmeseContent || createEmptyBurmeseStore())
  );
  const [myDirty, setMyDirty] = useState(false);

  const [enPagesDraft, setEnPagesDraft] = useState<SitePage[]>(() => cloneJson(sitePages));
  const [enPlansDraft, setEnPlansDraft] = useState<MembershipPlan[]>(() =>
    cloneJson(membershipPlans)
  );
  const [enSettingsDraft, setEnSettingsDraft] = useState<SiteSettings>(() =>
    cloneJson(siteSettings)
  );
  const [enDirty, setEnDirty] = useState(false);
  const [pendingSwitch, setPendingSwitch] = useState<
    { kind: 'lang'; value: EditorContentLang } | { kind: 'area'; value: EditorSectionArea } | null
  >(null);

  const isDirty = contentLang === 'my' ? myDirty : enDirty;

  // Keep clean drafts synced when remote data loads/refreshes.
  useEffect(() => {
    if (!myDirty) {
      setMyDraft(cloneJson(burmeseContent || createEmptyBurmeseStore()));
    }
  }, [burmeseContent, myDirty]);

  useEffect(() => {
    if (!enDirty) {
      setEnPagesDraft(cloneJson(sitePages));
    }
  }, [sitePages, enDirty]);

  useEffect(() => {
    if (!enDirty) {
      setEnPlansDraft(cloneJson(membershipPlans));
    }
  }, [membershipPlans, enDirty]);

  useEffect(() => {
    if (!enDirty) {
      setEnSettingsDraft(cloneJson(siteSettings));
    }
  }, [siteSettings, enDirty]);

  // Warn before leaving browser tab with unsaved changes.
  useEffect(() => {
    if (!myDirty && !enDirty) return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [myDirty, enDirty]);

  const editablePages = useMemo(() => {
    const source = contentLang === 'en' ? enPagesDraft : sitePages;
    return source.slice().sort((a, b) => {
      if (a.id === 'home') return -1;
      if (b.id === 'home') return 1;
      if (a.id === 'about') return -1;
      if (b.id === 'about') return 1;
      return a.title.localeCompare(b.title);
    });
  }, [contentLang, enPagesDraft, sitePages]);

  const activePage = useMemo(
    () => editablePages.find((p) => p.id === selectedPageId) || editablePages[0],
    [editablePages, selectedPageId]
  );

  const navItems = useMemo(() => {
    const base =
      (contentLang === 'en' ? enSettingsDraft.navItems : siteSettings.navItems) ||
      DEFAULT_NAV_ITEMS;
    return (base.length > 0 ? base : DEFAULT_NAV_ITEMS)
      .slice()
      .sort((a, b) => a.order - b.order);
  }, [contentLang, enSettingsDraft.navItems, siteSettings.navItems]);

  if (!isAdmin) {
    return (
      <div className="bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900 rounded-2xl p-6 flex items-start gap-3">
        <ShieldAlert className="w-5 h-5 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
        <div>
          <h3 className="text-sm font-semibold text-rose-900 dark:text-rose-200">
            Administrator access required
          </h3>
          <p className="text-xs text-rose-700 dark:text-rose-300 mt-1">
            Only verified administrators can edit English or Burmese website content.
          </p>
        </div>
      </div>
    );
  }

  const requestLangSwitch = (next: EditorContentLang) => {
    if (next === contentLang) return;
    if (isDirty) {
      setPendingSwitch({ kind: 'lang', value: next });
      return;
    }
    setStatusBanner(null);
    setContentLang(next);
  };

  const requestAreaSwitch = (next: EditorSectionArea) => {
    if (next === area) return;
    if (next === 'modules' && contentLang === 'en') {
      // Module English titles are built-in static English strings; editing applies to Burmese overrides.
      setStatusBanner({
        tone: 'success',
        text: 'English module headers are built-in defaults. Switch to မြန်မာ Content to customize Burmese module titles & descriptions.',
      });
    } else {
      setStatusBanner(null);
    }
    setArea(next);
  };

  const confirmDiscardSwitch = () => {
    if (!pendingSwitch) return;
    if (contentLang === 'my') {
      setMyDraft(cloneJson(burmeseContent || createEmptyBurmeseStore()));
      setMyDirty(false);
    } else {
      setEnPagesDraft(cloneJson(sitePages));
      setEnPlansDraft(cloneJson(membershipPlans));
      setEnSettingsDraft(cloneJson(siteSettings));
      setEnDirty(false);
    }
    setStatusBanner(null);
    if (pendingSwitch.kind === 'lang') {
      setContentLang(pendingSwitch.value);
    } else {
      setArea(pendingSwitch.value);
    }
    setPendingSwitch(null);
  };

  // --- Burmese Draft Mutators (preserve raw typed input freely; never touch English state) ---
  const setMyElementField = (
    pageId: string,
    sectionId: string,
    elementId: string,
    field: 'content' | 'secondaryContent',
    value: string
  ) => {
    setMyDraft((prev) => {
      const next = cloneJson(prev);
      const pageEntry = next.pages[pageId] ?? { sections: {} };
      next.pages[pageId] = pageEntry;
      const sections = pageEntry.sections ?? {};
      pageEntry.sections = sections;
      const sectionEntry = sections[sectionId] ?? {};
      sections[sectionId] = sectionEntry;
      const elements = sectionEntry.elements ?? {};
      sectionEntry.elements = elements;
      const entry = elements[elementId] ?? {};
      if (value.length > 0) {
        entry[field] = value;
      } else {
        delete entry[field];
      }
      if (Object.keys(entry).length > 0) {
        elements[elementId] = entry;
      } else {
        delete elements[elementId];
      }
      return next;
    });
    setMyDirty(true);
    setStatusBanner(null);
  };

  const setMyItemField = (
    pageId: string,
    sectionId: string,
    itemId: string,
    field: 'title' | 'subtitle' | 'description' | 'meta',
    value: string
  ) => {
    setMyDraft((prev) => {
      const next = cloneJson(prev);
      const pageEntry = next.pages[pageId] ?? { sections: {} };
      next.pages[pageId] = pageEntry;
      const sections = pageEntry.sections ?? {};
      pageEntry.sections = sections;
      const sectionEntry = sections[sectionId] ?? {};
      sections[sectionId] = sectionEntry;
      const items = sectionEntry.items ?? {};
      sectionEntry.items = items;
      const entry = items[itemId] ?? {};
      if (value.length > 0) {
        entry[field] = value;
      } else {
        delete entry[field];
      }
      if (Object.keys(entry).length > 0) {
        items[itemId] = entry;
      } else {
        delete items[itemId];
      }
      return next;
    });
    setMyDirty(true);
    setStatusBanner(null);
  };

  const setMyPlanField = (
    planId: string,
    field: keyof BurmesePlanOverride,
    value: string | string[]
  ) => {
    setMyDraft((prev) => {
      const next = cloneJson(prev);
      const entry = next.membershipPlans[planId] || {};
      if (field === 'features') {
        const list = Array.isArray(value) ? value : [];
        if (list.length > 0 && !(list.length === 1 && list[0] === '')) {
          entry.features = list;
        } else {
          delete entry.features;
        }
      } else {
        const str = typeof value === 'string' ? value : '';
        if (str.length > 0) entry[field] = str;
        else delete entry[field];
      }
      if (Object.keys(entry).length > 0) next.membershipPlans[planId] = entry;
      else delete next.membershipPlans[planId];
      return next;
    });
    setMyDirty(true);
    setStatusBanner(null);
  };

  const setMyModuleField = (
    mod: SkillModule,
    field: 'title' | 'subtitle',
    value: string
  ) => {
    setMyDraft((prev) => {
      const next = cloneJson(prev);
      const entry = next.modules[mod] || {};
      if (value.length > 0) entry[field] = value;
      else delete entry[field];
      if (Object.keys(entry).length > 0) next.modules[mod] = entry;
      else delete next.modules[mod];
      return next;
    });
    setMyDirty(true);
    setStatusBanner(null);
  };

  const setMyContactField = (field: keyof BurmeseContactOverride, value: string) => {
    setMyDraft((prev) => {
      const next = cloneJson(prev);
      next.contact = next.contact || {};
      if (value.length > 0) next.contact[field] = value;
      else delete next.contact[field];
      return next;
    });
    setMyDirty(true);
    setStatusBanner(null);
  };

  const setMyNavLabel = (navId: string, value: string) => {
    setMyDraft((prev) => {
      const next = cloneJson(prev);
      next.settings = next.settings || { navLabels: {} };
      next.settings.navLabels = next.settings.navLabels || {};
      if (value.length > 0) next.settings.navLabels[navId] = value;
      else delete next.settings.navLabels[navId];
      return next;
    });
    setMyDirty(true);
    setStatusBanner(null);
  };

  const setMyFooterSummary = (value: string) => {
    setMyDraft((prev) => {
      const next = cloneJson(prev);
      next.settings = next.settings || { navLabels: {} };
      if (value.length > 0) next.settings.footerSummary = value;
      else delete next.settings.footerSummary;
      return next;
    });
    setMyDirty(true);
    setStatusBanner(null);
  };

  // --- English Draft Mutators (never touch Burmese state) ---
  const setEnElementField = (
    pageId: string,
    sectionId: string,
    elementId: string,
    field: 'content' | 'secondaryContent',
    value: string
  ) => {
    setEnPagesDraft((prev) =>
      prev.map((pg) => {
        if (pg.id !== pageId) return pg;
        return {
          ...pg,
          sections: pg.sections.map((sec) => {
            if (sec.id !== sectionId) return sec;
            return {
              ...sec,
              elements: sec.elements.map((el) =>
                el.id === elementId ? { ...el, [field]: value } : el
              ),
            };
          }),
        };
      })
    );
    setEnDirty(true);
    setStatusBanner(null);
  };

  const setEnItemField = (
    pageId: string,
    sectionId: string,
    itemId: string,
    field: 'title' | 'subtitle' | 'description' | 'meta',
    value: string
  ) => {
    setEnPagesDraft((prev) =>
      prev.map((pg) => {
        if (pg.id !== pageId) return pg;
        return {
          ...pg,
          sections: pg.sections.map((sec) => {
            if (sec.id !== sectionId) return sec;
            return {
              ...sec,
              items: (sec.items || []).map((it) =>
                it.id === itemId ? { ...it, [field]: value } : it
              ),
            };
          }),
        };
      })
    );
    setEnDirty(true);
    setStatusBanner(null);
  };

  const setEnPlanField = (
    planId: string,
    field: keyof MembershipPlan,
    value: string | string[]
  ) => {
    setEnPlansDraft((prev) =>
      prev.map((pl) => (pl.id === planId ? { ...pl, [field]: value } : pl))
    );
    setEnDirty(true);
    setStatusBanner(null);
  };

  const setEnNavLabel = (navId: string, value: string) => {
    setEnSettingsDraft((prev) => {
      const base =
        prev.navItems && prev.navItems.length > 0 ? prev.navItems : DEFAULT_NAV_ITEMS;
      return {
        ...prev,
        navItems: base.map((item) => (item.id === navId ? { ...item, label: value } : item)),
      };
    });
    setEnDirty(true);
    setStatusBanner(null);
  };

  const handleSave = async () => {
    if (saving) return;
    setSaving(true);
    setStatusBanner(null);
    try {
      if (contentLang === 'my') {
        const cleanedDraft = sanitizeBurmeseDraftForSave(myDraft);
        await saveBurmeseContent(cleanedDraft);
        setMyDraft(cleanedDraft);
        setMyDirty(false);
        const msg = 'Saved မြန်မာ Content separately to sitePages/ep_content_my. English content was not modified.';
        setStatusBanner({ tone: 'success', text: msg });
        onToast('Burmese content saved safely.', 'success');
      } else {
        if (area === 'pages' && activePage) {
          await saveSitePage(activePage);
        } else if (area === 'plans') {
          for (const plan of enPlansDraft) {
            await saveMembershipPlan({
              ...plan,
              features: (plan.features || []).map((line) => line.trim()).filter(Boolean),
            });
          }
        } else if (area === 'site') {
          await saveSiteSettings(enSettingsDraft);
        }
        setEnDirty(false);
        const msg = 'Saved English Content. Separate မြန်မာ Content was not modified.';
        setStatusBanner({ tone: 'success', text: msg });
        onToast('English content saved safely.', 'success');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to save content changes.';
      setStatusBanner({ tone: 'error', text: msg });
      onToast(msg, 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleResetDraft = () => {
    if (contentLang === 'my') {
      setMyDraft(cloneJson(burmeseContent || createEmptyBurmeseStore()));
      setMyDirty(false);
    } else {
      setEnPagesDraft(cloneJson(sitePages));
      setEnPlansDraft(cloneJson(membershipPlans));
      setEnSettingsDraft(cloneJson(siteSettings));
      setEnDirty(false);
    }
    setStatusBanner(null);
  };

  const plansForDisplay = contentLang === 'en' ? enPlansDraft : membershipPlans;

  return (
    <div className="space-y-5" data-testid="bilingual-content-editor">
      {/* Header & Admin Content Language Selector (distinct from public navbar switcher) */}
      <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-5 sm:p-6 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-[var(--theme-accent)]">
              <Languages className="w-4 h-4" />
              <span>Admin Content Language Editor</span>
            </div>
            <h2 className="text-lg sm:text-xl font-semibold text-[var(--theme-text-primary)]">
              Separate English &amp; မြန်မာ Website Content
            </h2>
            <p className="text-xs text-[var(--theme-text-secondary)] max-w-2xl leading-relaxed">
              This selector chooses <strong>which stored content version</strong> you are editing (independent of the navbar switcher). Both editors accept English, Myanmar Unicode, mixed-language text, numbers, symbols, and URLs freely without restricting keyboard input or altering existing content.
              Burmese edits save to <code className="font-mono text-[11px] px-1 py-0.5 rounded bg-[var(--theme-hover-bg)]">sitePages/ep_content_my</code> so English and Burmese never overwrite each other.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <div
              className="inline-flex rounded-xl border border-[var(--theme-border)] bg-[var(--theme-hover-bg)] p-1"
              role="tablist"
              aria-label="Admin content language"
            >
              <button
                type="button"
                role="tab"
                aria-selected={contentLang === 'en'}
                data-testid="admin-content-lang-en"
                onClick={() => requestLangSwitch('en')}
                className={`px-3.5 py-2 rounded-lg text-xs sm:text-sm font-semibold transition-colors inline-flex items-center gap-1.5 ${
                  contentLang === 'en'
                    ? 'bg-[var(--theme-card-bg)] text-[var(--theme-text-primary)] shadow-sm'
                    : 'text-[var(--theme-text-secondary)] hover:text-[var(--theme-text-primary)]'
                }`}
              >
                <Globe className="w-3.5 h-3.5" />
                <span>English Content</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={contentLang === 'my'}
                data-testid="admin-content-lang-my"
                onClick={() => requestLangSwitch('my')}
                className={`px-3.5 py-2 rounded-lg text-xs sm:text-sm font-semibold transition-colors myanmar-script inline-flex items-center gap-1.5 ${
                  contentLang === 'my'
                    ? 'bg-amber-600 text-white shadow-sm'
                    : 'text-[var(--theme-text-secondary)] hover:text-[var(--theme-text-primary)]'
                }`}
              >
                <Languages className="w-3.5 h-3.5" />
                <span>မြန်မာ Content</span>
              </button>
            </div>

            {contentLang === 'my' && (
              <button
                type="button"
                onClick={() => setShowPreview((v) => !v)}
                className="px-3 py-2 rounded-lg border border-[var(--theme-border)] text-xs font-semibold text-[var(--theme-text-primary)] hover:bg-[var(--theme-hover-bg)] inline-flex items-center gap-1.5"
              >
                {showPreview ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                <span>{showPreview ? 'Hide Preview' : 'Live Preview'}</span>
              </button>
            )}
          </div>
        </div>

        {/* Unsaved Changes Guard */}
        {pendingSwitch && (
          <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-700 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-xs font-medium text-amber-900 dark:text-amber-200">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>You have unsaved changes in {contentLang === 'my' ? 'မြန်မာ Content' : 'English Content'}. Discard them and switch?</span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setPendingSwitch(null)}
                className="px-3 py-1.5 rounded-lg border border-amber-300 dark:border-amber-700 text-xs font-semibold text-amber-900 dark:text-amber-100"
              >
                Keep Editing
              </button>
              <button
                type="button"
                onClick={confirmDiscardSwitch}
                className="px-3 py-1.5 rounded-lg bg-rose-600 text-white text-xs font-semibold"
              >
                Discard &amp; Switch
              </button>
            </div>
          </div>
        )}

        {statusBanner && (
          <div
            className={`p-3 rounded-xl border text-xs flex items-center gap-2 ${
              statusBanner.tone === 'success'
                ? 'bg-emerald-50 dark:bg-emerald-950/35 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200'
                : 'bg-rose-50 dark:bg-rose-950/35 border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-200'
            }`}
          >
            {statusBanner.tone === 'success' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 shrink-0" />
            )}
            <span className={containsMyanmarScript(statusBanner.text) ? 'myanmar-script' : ''}>
              {statusBanner.text}
            </span>
          </div>
        )}

        {/* Area sub-tabs + Save/Discard bar */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-2 border-t border-[var(--theme-border)]">
          <div className="flex flex-wrap gap-1.5">
            {(
              [
                { id: 'pages', label: 'Hero & Page Sections' },
                { id: 'plans', label: 'Membership Plans' },
                { id: 'modules', label: 'Skill Module Headers' },
                { id: 'site', label: 'Contact, Nav & Footer' },
              ] as { id: EditorSectionArea; label: string }[]
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => requestAreaSwitch(t.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors ${
                  area === t.id
                    ? 'bg-[var(--theme-button-bg)] text-[var(--theme-button-text)] border-transparent'
                    : 'bg-transparent text-[var(--theme-text-secondary)] border-[var(--theme-border)] hover:text-[var(--theme-text-primary)]'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {isDirty && (
              <span className="text-[11px] font-semibold text-amber-700 dark:text-amber-300">
                Unsaved changes
              </span>
            )}
            <button
              type="button"
              disabled={!isDirty || saving}
              onClick={handleResetDraft}
              className="px-3 py-2 rounded-lg border border-[var(--theme-border)] text-xs font-semibold text-[var(--theme-text-secondary)] hover:text-[var(--theme-text-primary)] disabled:opacity-45"
            >
              Revert
            </button>
            <button
              type="button"
              disabled={saving || (!isDirty && contentLang === 'my' && area !== 'pages')}
              onClick={() => void handleSave()}
              data-testid="bilingual-save-button"
              className="px-4 py-2 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
            >
              <Save className="w-3.5 h-3.5" />
              <span>
                {saving
                  ? 'Saving…'
                  : contentLang === 'my'
                    ? 'Save မြန်မာ Content'
                    : 'Save English Content'}
              </span>
            </button>
          </div>
        </div>
      </div>

      {/* Main Editor + Optional Live Burmese Preview */}
      <div className={`grid grid-cols-1 gap-5 ${contentLang === 'my' && showPreview ? 'xl:grid-cols-12' : ''}`}>
        <div className={contentLang === 'my' && showPreview ? 'xl:col-span-7 space-y-4' : 'space-y-4'}>
          {/* AREA 1: PAGES & HERO */}
          {area === 'pages' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center gap-2">
                {editablePages.map((pg) => (
                  <button
                    key={pg.id}
                    type="button"
                    onClick={() => setSelectedPageId(pg.id)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold border ${
                      activePage?.id === pg.id
                        ? 'border-amber-500 bg-amber-500/10 text-[var(--theme-text-primary)]'
                        : 'border-[var(--theme-border)] text-[var(--theme-text-secondary)] hover:text-[var(--theme-text-primary)]'
                    }`}
                  >
                    {pg.title || pg.slug}
                  </button>
                ))}
              </div>

              {activePage?.sections.map((section) => {
                const textElements = section.elements.filter((el) =>
                  ['heading', 'text', 'button', 'card'].includes(el.type)
                );
                const items = section.items || [];
                if (textElements.length === 0 && items.length === 0) return null;

                return (
                  <div
                    key={section.id}
                    className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-4 sm:p-5 space-y-4"
                  >
                    <div className="flex items-center justify-between gap-2 pb-2 border-b border-[var(--theme-border)]">
                      <div>
                        <h3 className="text-sm font-semibold text-[var(--theme-text-primary)]">
                          {section.name}
                        </h3>
                        <p className="text-[11px] text-[var(--theme-text-secondary)]">
                          Section type: {section.type}
                        </p>
                      </div>
                    </div>

                    {textElements.length > 0 && (
                      <div className="space-y-3">
                        {textElements.map((el, idx) => {
                          const enVal = el.content || '';
                          const myVal =
                            myDraft.pages?.[activePage.id]?.sections?.[section.id]?.elements?.[el.id]?.content ?? '';
                          const isMultiline = enVal.length > 85 || el.role === 'subheadline' || el.role === 'section_subtitle';

                          return (
                            <div key={el.id} className="space-y-1.5">
                              <div className="flex items-center justify-between gap-2">
                                <label className="text-xs font-semibold text-[var(--theme-text-primary)]">
                                  {getElementLabel(el.role, el.type, idx)}
                                </label>
                                {contentLang === 'my' && (
                                  <span
                                    className={`text-[10px] font-semibold px-1.5 py-0.5 rounded ${
                                      myVal.trim()
                                        ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                        : 'bg-[var(--theme-hover-bg)] text-[var(--theme-text-secondary)]'
                                    }`}
                                  >
                                    {myVal.trim() ? 'Custom MY' : 'Fallback'}
                                  </span>
                                )}
                              </div>
                              {contentLang === 'my' && enVal && (
                                <div className="text-[11px] text-[var(--theme-text-secondary)] bg-[var(--theme-hover-bg)] rounded-lg px-2.5 py-1.5 leading-snug">
                                  <span className="font-semibold uppercase tracking-wide text-[10px] mr-1.5">EN:</span>
                                  {enVal}
                                </div>
                              )}
                              {isMultiline ? (
                                <InlineHyperlinkEditor
                                  rows={3}
                                  value={contentLang === 'my' ? myVal : enVal}
                                  placeholder={contentLang === 'my' ? 'မြန်မာဘာသာဖြင့် ရေးသားပါ (ကွက်လပ်ထားပါက Fallback သုံးမည်)...' : ''}
                                  onChange={(nextVal) =>
                                    contentLang === 'my'
                                      ? setMyElementField(activePage.id, section.id, el.id, 'content', nextVal)
                                      : setEnElementField(activePage.id, section.id, el.id, 'content', nextVal)
                                  }
                                  textareaClassName="w-full px-3 py-2 text-sm rounded-lg border border-[var(--theme-border)] bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] focus:border-amber-500 focus:outline-none myanmar-input"
                                />
                              ) : (
                                <input
                                  type="text"
                                  value={contentLang === 'my' ? myVal : enVal}
                                  placeholder={contentLang === 'my' ? 'မြန်မာဘာသာ...' : ''}
                                  onChange={(e) =>
                                    contentLang === 'my'
                                      ? setMyElementField(activePage.id, section.id, el.id, 'content', e.target.value)
                                      : setEnElementField(activePage.id, section.id, el.id, 'content', e.target.value)
                                  }
                                  className="w-full px-3 py-2 text-sm rounded-lg border border-[var(--theme-border)] bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] focus:border-amber-500 focus:outline-none myanmar-input"
                                />
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {items.length > 0 && (
                      <div className="space-y-3 pt-2 border-t border-[var(--theme-border)]">
                        <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--theme-text-secondary)]">
                          Cards / FAQ Items ({items.length})
                        </div>
                        {items.map((item) => {
                          const myItem = myDraft.pages?.[activePage.id]?.sections?.[section.id]?.items?.[item.id];
                          return (
                            <div
                              key={item.id}
                              className="p-3 rounded-xl border border-[var(--theme-border)] bg-[var(--theme-hover-bg)]/40 space-y-2"
                            >
                              <div className="space-y-1">
                                <label className="text-[11px] font-semibold text-[var(--theme-text-primary)]">
                                  {section.type === 'faq' ? 'Question' : 'Title'}
                                </label>
                                {contentLang === 'my' && (
                                  <div className="text-[11px] text-[var(--theme-text-secondary)]">
                                    EN: {item.title}
                                  </div>
                                )}
                                <input
                                  type="text"
                                  value={contentLang === 'my' ? myItem?.title || '' : item.title}
                                  placeholder={contentLang === 'my' ? 'မြန်မာ ခေါင်းစဉ် / မေးခွန်း...' : ''}
                                  onChange={(e) =>
                                    contentLang === 'my'
                                      ? setMyItemField(activePage.id, section.id, item.id, 'title', e.target.value)
                                      : setEnItemField(activePage.id, section.id, item.id, 'title', e.target.value)
                                  }
                                  className={`w-full px-3 py-1.5 text-sm rounded-lg border border-[var(--theme-border)] bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] myanmar-input`}
                                />
                              </div>

                              <div className="space-y-1">
                                <label className="text-[11px] font-semibold text-[var(--theme-text-primary)]">
                                  {section.type === 'faq' ? 'Answer' : 'Description'}
                                </label>
                                {contentLang === 'my' && item.description && (
                                  <div className="text-[11px] text-[var(--theme-text-secondary)]">
                                    EN: {item.description}
                                  </div>
                                )}
                                <InlineHyperlinkEditor
                                  rows={2}
                                  value={contentLang === 'my' ? myItem?.description || '' : item.description || ''}
                                  placeholder={contentLang === 'my' ? 'မြန်မာ အသေးစိတ် / အဖြေ...' : ''}
                                  onChange={(nextVal) =>
                                    contentLang === 'my'
                                      ? setMyItemField(activePage.id, section.id, item.id, 'description', nextVal)
                                      : setEnItemField(activePage.id, section.id, item.id, 'description', nextVal)
                                  }
                                  textareaClassName="w-full px-3 py-1.5 text-sm rounded-lg border border-[var(--theme-border)] bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] myanmar-input"
                                />
                              </div>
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

          {/* AREA 2: MEMBERSHIP PLANS */}
          {area === 'plans' && (
            <div className="space-y-4">
              {plansForDisplay.map((plan) => {
                const myPlan = myDraft.membershipPlans?.[plan.id];
                const fields: { key: Exclude<keyof BurmesePlanOverride, 'features'>; label: string; multiline?: boolean }[] = [
                  { key: 'name', label: 'Plan Title' },
                  { key: 'tagline', label: 'Tagline / Badge' },
                  { key: 'description', label: 'Description', multiline: true },
                  { key: 'billingLabel', label: 'Billing Label' },
                  { key: 'priceSubtitle', label: 'Price Subtitle' },
                  { key: 'buttonText', label: 'Button Text' },
                ];
                return (
                  <div
                    key={plan.id}
                    className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-4 sm:p-5 space-y-3"
                  >
                    <div className="flex items-center justify-between gap-2 pb-2 border-b border-[var(--theme-border)]">
                      <div>
                        <h3 className="text-sm font-semibold text-[var(--theme-text-primary)]">
                          {plan.name}
                        </h3>
                        <p className="text-[11px] text-[var(--theme-text-secondary)] font-mono-tabular">
                          {Number(plan.priceAmount ?? 0).toLocaleString()} {plan.currency} · {plan.id}
                        </p>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      {fields.map(({ key, label, multiline }) => {
                        const enVal = String((plan as unknown as Record<string, unknown>)[key] || '');
                        const myVal = myPlan?.[key] || '';
                        return (
                          <div key={key} className={multiline ? 'sm:col-span-2 space-y-1' : 'space-y-1'}>
                            <label className="text-xs font-semibold text-[var(--theme-text-primary)]">
                              {label}
                            </label>
                            {contentLang === 'my' && enVal && (
                              <div className="text-[11px] text-[var(--theme-text-secondary)]">
                                EN: {enVal}
                              </div>
                            )}
                            {multiline ? (
                              <textarea
                                rows={2}
                                value={contentLang === 'my' ? myVal : enVal}
                                placeholder={contentLang === 'my' ? 'မြန်မာဘာသာ...' : ''}
                                onChange={(e) =>
                                  contentLang === 'my'
                                    ? setMyPlanField(plan.id, key, e.target.value)
                                    : setEnPlanField(plan.id, key as keyof MembershipPlan, e.target.value)
                                }
                                className={`w-full px-3 py-1.5 text-sm rounded-lg border border-[var(--theme-border)] bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] myanmar-input`}
                              />
                            ) : (
                              <input
                                type="text"
                                value={contentLang === 'my' ? myVal : enVal}
                                placeholder={contentLang === 'my' ? 'မြန်မာဘာသာ...' : ''}
                                onChange={(e) =>
                                  contentLang === 'my'
                                    ? setMyPlanField(plan.id, key, e.target.value)
                                    : setEnPlanField(plan.id, key as keyof MembershipPlan, e.target.value)
                                }
                                className={`w-full px-3 py-1.5 text-sm rounded-lg border border-[var(--theme-border)] bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] myanmar-input`}
                              />
                            )}
                          </div>
                        );
                      })}
                    </div>

                    <div className="space-y-1 pt-1">
                      <label className="text-xs font-semibold text-[var(--theme-text-primary)]">
                        Features (one per line)
                      </label>
                      {contentLang === 'my' && (
                        <div className="text-[11px] text-[var(--theme-text-secondary)] whitespace-pre-line bg-[var(--theme-hover-bg)] rounded-lg px-2.5 py-1.5">
                          {(plan.features || []).join('\n')}
                        </div>
                      )}
                      <textarea
                        rows={4}
                        value={
                          contentLang === 'my'
                            ? (myPlan?.features || []).join('\n')
                            : (plan.features || []).join('\n')
                        }
                        placeholder={contentLang === 'my' ? 'တစ်ကြောင်းလျှင် အချက်တစ်ချက်စီ ရေးပါ...' : ''}
                        onChange={(e) => {
                          const lines = e.target.value.split('\n');
                          if (contentLang === 'my') setMyPlanField(plan.id, 'features', lines);
                          else setEnPlanField(plan.id, 'features', lines);
                        }}
                        className="w-full px-3 py-2 text-sm rounded-lg border border-[var(--theme-border)] bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] myanmar-input"
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* AREA 3: SKILL MODULE HEADERS ONLY */}
          {area === 'modules' && (
            <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-4 sm:p-5 space-y-4">
              <div className="text-xs text-[var(--theme-text-secondary)] bg-blue-50 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-800/60 rounded-xl p-3">
                Only module page <strong>titles</strong> and <strong>descriptions</strong> are localized here. English lesson bodies, vocabulary, grammar explanations, and exam questions remain strictly in English.
              </div>
              {(['listening', 'reading', 'speaking', 'writing', 'grammar'] as SkillModule[]).map((mod) => {
                const defaults = SKILL_MODULE_DEFAULTS[mod];
                const myMod = myDraft.modules?.[mod];
                return (
                  <div
                    key={mod}
                    className="p-3.5 rounded-xl border border-[var(--theme-border)] space-y-2.5"
                  >
                    <div className="text-xs font-semibold uppercase tracking-wide text-[var(--theme-accent)]">
                      {defaults.label} Module
                    </div>
                    <div className="space-y-1">
                      <label className="text-xs font-semibold text-[var(--theme-text-primary)]">
                        Module Title
                      </label>
                      <div className="text-[11px] text-[var(--theme-text-secondary)]">
                        EN: {defaults.title}
                      </div>
                      <input
                        type="text"
                        disabled={contentLang === 'en'}
                        value={contentLang === 'my' ? myMod?.title || '' : defaults.title}
                        placeholder="မြန်မာ ခေါင်းစဉ်..."
                        onChange={(e) => setMyModuleField(mod, 'title', e.target.value)}
                        className="w-full px-3 py-1.5 text-sm rounded-lg border border-[var(--theme-border)] bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] myanmar-input disabled:opacity-60"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-xs font-semibold text-[var(--theme-text-primary)]">
                        Module Description
                      </label>
                      <div className="text-[11px] text-[var(--theme-text-secondary)]">
                        EN: {defaults.subtitle}
                      </div>
                      <textarea
                        rows={2}
                        disabled={contentLang === 'en'}
                        value={contentLang === 'my' ? myMod?.subtitle || '' : defaults.subtitle}
                        placeholder="မြန်မာ ဖော်ပြချက်..."
                        onChange={(e) => setMyModuleField(mod, 'subtitle', e.target.value)}
                        className="w-full px-3 py-1.5 text-sm rounded-lg border border-[var(--theme-border)] bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] myanmar-input disabled:opacity-60"
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* AREA 4: CONTACT, NAV & FOOTER */}
          {area === 'site' && (
            <div className="space-y-4">
              <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-4 sm:p-5 space-y-3">
                <h3 className="text-sm font-semibold text-[var(--theme-text-primary)]">
                  Contact Page Copy
                </h3>
                {CONTACT_FIELD_META.map((field) => {
                  const enVal =
                    field.key === 'officeAddress'
                      ? (contentLang === 'en' ? enSettingsDraft.contactAddress : siteSettings.contactAddress) || ''
                      : field.englishDefault;
                  const myVal = myDraft.contact?.[field.key] || '';
                  const disabledEn = contentLang === 'en' && field.key !== 'officeAddress';
                  return (
                    <div key={field.key} className="space-y-1">
                      <label className="text-xs font-semibold text-[var(--theme-text-primary)]">
                        {field.label}
                      </label>
                      {contentLang === 'my' && enVal && (
                        <div className="text-[11px] text-[var(--theme-text-secondary)]">EN: {enVal}</div>
                      )}
                      {field.multiline ? (
                        <textarea
                          rows={2}
                          disabled={disabledEn}
                          value={contentLang === 'my' ? myVal : enVal}
                          placeholder={contentLang === 'my' ? 'မြန်မာဘာသာ...' : ''}
                          onChange={(e) =>
                            contentLang === 'my'
                              ? setMyContactField(field.key, e.target.value)
                              : setEnSettingsDraft((p) => {
                                  setEnDirty(true);
                                  return { ...p, contactAddress: e.target.value };
                                })
                          }
                          className={`w-full px-3 py-1.5 text-sm rounded-lg border border-[var(--theme-border)] bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] disabled:opacity-60 myanmar-input`}
                        />
                      ) : (
                        <input
                          type="text"
                          disabled={disabledEn}
                          value={contentLang === 'my' ? myVal : enVal}
                          placeholder={contentLang === 'my' ? 'မြန်မာဘာသာ...' : ''}
                          onChange={(e) =>
                            contentLang === 'my'
                              ? setMyContactField(field.key, e.target.value)
                              : setEnSettingsDraft((p) => {
                                  setEnDirty(true);
                                  return { ...p, contactAddress: e.target.value };
                                })
                          }
                          className={`w-full px-3 py-1.5 text-sm rounded-lg border border-[var(--theme-border)] bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] disabled:opacity-60 myanmar-input`}
                        />
                      )}
                    </div>
                  );
                })}
              </div>

              <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-4 sm:p-5 space-y-3">
                <h3 className="text-sm font-semibold text-[var(--theme-text-primary)]">
                  Navigation Labels &amp; Footer Summary
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {navItems.map((item) => (
                    <div key={item.id} className="space-y-1">
                      <label className="text-xs font-semibold text-[var(--theme-text-primary)]">
                        Nav: {item.id}
                      </label>
                      {contentLang === 'my' && (
                        <div className="text-[11px] text-[var(--theme-text-secondary)]">
                          EN: {item.label}
                        </div>
                      )}
                      <input
                        type="text"
                        value={
                          contentLang === 'my'
                            ? myDraft.settings?.navLabels?.[item.id] || ''
                            : item.label
                        }
                        placeholder={contentLang === 'my' ? 'မြန်မာ မီနူးအမည်...' : ''}
                        onChange={(e) =>
                          contentLang === 'my'
                            ? setMyNavLabel(item.id, e.target.value)
                            : setEnNavLabel(item.id, e.target.value)
                        }
                        className={`w-full px-3 py-1.5 text-sm rounded-lg border border-[var(--theme-border)] bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] myanmar-input`}
                      />
                    </div>
                  ))}
                </div>

                <div className="space-y-1 pt-2 border-t border-[var(--theme-border)]">
                  <label className="text-xs font-semibold text-[var(--theme-text-primary)]">
                    Footer Summary
                  </label>
                  {contentLang === 'my' && (
                    <div className="text-[11px] text-[var(--theme-text-secondary)]">
                      EN: {siteSettings.footerSummary}
                    </div>
                  )}
                  <textarea
                    rows={3}
                    value={
                      contentLang === 'my'
                        ? myDraft.settings?.footerSummary || ''
                        : enSettingsDraft.footerSummary || ''
                    }
                    placeholder={contentLang === 'my' ? 'Footer အကျဉ်းချုပ်...' : ''}
                    onChange={(e) => {
                      if (contentLang === 'my') setMyFooterSummary(e.target.value);
                      else {
                        setEnSettingsDraft((p) => ({ ...p, footerSummary: e.target.value }));
                        setEnDirty(true);
                      }
                    }}
                    className="w-full px-3 py-2 text-sm rounded-lg border border-[var(--theme-border)] bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] myanmar-input"
                  />
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Live Preview Panel for Burmese Content */}
        {contentLang === 'my' && showPreview && (
          <aside
            className="xl:col-span-5"
            data-testid="bilingual-live-preview"
          >
            <div className="sticky top-20 bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-4 sm:p-5 space-y-4">
              <div className="flex items-center justify-between gap-2 pb-2 border-b border-[var(--theme-border)]">
                <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-700 dark:text-amber-300">
                  <Eye className="w-4 h-4" />
                  <span>Live Preview (မြန်မာ Content)</span>
                </div>
                <span className="text-[10px] font-semibold text-[var(--theme-text-secondary)] uppercase">
                  Unsaved Draft
                </span>
              </div>

              {area === 'pages' && activePage && (
                <div className="space-y-4 max-h-[70vh] overflow-y-auto pr-1">
                  {activePage.sections.map((section) => {
                    const textEls = section.elements.filter((e) =>
                      ['heading', 'text', 'button'].includes(e.type)
                    );
                    if (textEls.length === 0 && (!section.items || section.items.length === 0)) {
                      return null;
                    }
                    return (
                      <div key={section.id} className="space-y-2 pb-3 border-b border-[var(--theme-border)] last:border-b-0">
                        <div className="text-[10px] font-semibold uppercase tracking-wide text-[var(--theme-text-secondary)]">
                          {section.name}
                        </div>
                        {textEls.map((el) => {
                          const val =
                            getBurmeseElementText(myDraft, activePage.id, section.id, el.id, 'content') ||
                            el.content ||
                            '';
                          const isMy = containsMyanmarScript(val);
                          return el.type === 'heading' ? (
                            <h4
                              key={el.id}
                              className={`text-base font-semibold text-[var(--theme-text-primary)] ${
                                isMy ? 'myanmar-script' : 'font-display'
                              }`}
                            >
                              <RichInlineText text={val} disableClicks />
                            </h4>
                          ) : el.type === 'button' ? (
                            <span
                              key={el.id}
                              className={`inline-block px-3 py-1.5 rounded-lg bg-[var(--theme-button-bg)] text-[var(--theme-button-text)] text-xs font-semibold mr-2 ${
                                isMy ? 'myanmar-script' : ''
                              }`}
                            >
                              {val}
                            </span>
                          ) : (
                            <p
                              key={el.id}
                              className={`text-xs text-[var(--theme-text-secondary)] whitespace-pre-line ${
                                isMy ? 'myanmar-script' : ''
                              }`}
                            >
                              <RichInlineText text={val} disableClicks />
                            </p>
                          );
                        })}
                        {(section.items || []).map((item) => {
                          const tVal =
                            getBurmeseItemText(myDraft, activePage.id, section.id, item.id, 'title') ||
                            item.title;
                          const dVal =
                            getBurmeseItemText(myDraft, activePage.id, section.id, item.id, 'description') ||
                            item.description;
                          return (
                            <div key={item.id} className="p-2.5 rounded-lg bg-[var(--theme-hover-bg)]/60 space-y-1">
                              <div className={`text-xs font-semibold text-[var(--theme-text-primary)] ${containsMyanmarScript(tVal) ? 'myanmar-script' : ''}`}>
                                {tVal}
                              </div>
                              {dVal && (
                                <p className={`text-[11px] text-[var(--theme-text-secondary)] whitespace-pre-line ${containsMyanmarScript(dVal) ? 'myanmar-script' : ''}`}>
                                  <RichInlineText text={dVal} disableClicks />
                                </p>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    );
                  })}
                </div>
              )}

              {area === 'plans' && (
                <div className="space-y-3 max-h-[70vh] overflow-y-auto pr-1">
                  {membershipPlans.map((plan) => {
                    const name = getBurmesePlanText(myDraft, plan.id, 'name') || plan.name;
                    const tagline = getBurmesePlanText(myDraft, plan.id, 'tagline') || plan.tagline;
                    const desc = getBurmesePlanText(myDraft, plan.id, 'description') || plan.description;
                    const btn = getBurmesePlanText(myDraft, plan.id, 'buttonText') || plan.buttonText;
                    const feats = getBurmesePlanFeatures(myDraft, plan.id) || plan.features;
                    return (
                      <div key={plan.id} className="p-3.5 rounded-xl border border-[var(--theme-border)] space-y-2">
                        {tagline && (
                          <div className={`text-[10px] font-semibold uppercase text-[var(--theme-accent)] ${containsMyanmarScript(tagline) ? 'myanmar-script' : ''}`}>
                            {tagline}
                          </div>
                        )}
                        <div className={`text-sm font-semibold text-[var(--theme-text-primary)] ${containsMyanmarScript(name) ? 'myanmar-script' : 'font-display'}`}>
                          {name}
                        </div>
                        <div className="text-sm font-mono-tabular font-bold text-[var(--theme-text-primary)]">
                          {Number(plan.priceAmount ?? 0).toLocaleString()} {plan.currency}
                        </div>
                        {desc && (
                          <p className={`text-xs text-[var(--theme-text-secondary)] ${containsMyanmarScript(desc) ? 'myanmar-script' : ''}`}>
                            {desc}
                          </p>
                        )}
                        <ul className="space-y-1 text-[11px] text-[var(--theme-text-secondary)]">
                          {feats.slice(0, 4).map((f, i) => (
                            <li key={i} className={containsMyanmarScript(f) ? 'myanmar-script' : ''}>
                              • {f}
                            </li>
                          ))}
                        </ul>
                        {btn && (
                          <div className={`text-center py-1.5 px-3 rounded-lg bg-amber-600 text-white text-xs font-semibold ${containsMyanmarScript(btn) ? 'myanmar-script' : ''}`}>
                            {btn}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {area === 'modules' && (
                <div className="space-y-2.5">
                  {(['listening', 'reading', 'speaking', 'writing', 'grammar'] as SkillModule[]).map((mod) => {
                    const title = getBurmeseModuleText(myDraft, mod, 'title') || SKILL_MODULE_DEFAULTS[mod].title;
                    const sub = getBurmeseModuleText(myDraft, mod, 'subtitle') || SKILL_MODULE_DEFAULTS[mod].subtitle;
                    return (
                      <div key={mod} className="p-3 rounded-xl border border-[var(--theme-border)] space-y-1">
                        <div className={`text-sm font-semibold text-[var(--theme-text-primary)] ${containsMyanmarScript(title) ? 'myanmar-script' : 'font-display'}`}>
                          {title}
                        </div>
                        <p className={`text-xs text-[var(--theme-text-secondary)] ${containsMyanmarScript(sub) ? 'myanmar-script' : ''}`}>
                          {sub}
                        </p>
                      </div>
                    );
                  })}
                </div>
              )}

              {area === 'site' && (
                <div className="space-y-3 text-xs">
                  <div className="p-3 rounded-xl border border-[var(--theme-border)] space-y-1">
                    <div className="text-[10px] font-semibold uppercase text-[var(--theme-accent)]">
                      {getBurmeseContactField(myDraft, 'kicker') || 'Support & Admissions'}
                    </div>
                    <div className={`text-sm font-semibold text-[var(--theme-text-primary)] ${containsMyanmarScript(getBurmeseContactField(myDraft, 'title') || 'Contact English Paradise') ? 'myanmar-script' : ''}`}>
                      {getBurmeseContactField(myDraft, 'title') || 'Contact English Paradise'}
                    </div>
                    <p className={`text-[var(--theme-text-secondary)] ${containsMyanmarScript(getBurmeseContactField(myDraft, 'subtitle') || '') ? 'myanmar-script' : ''}`}>
                      {getBurmeseContactField(myDraft, 'subtitle') || '—'}
                    </p>
                  </div>
                  <div className="p-3 rounded-xl border border-[var(--theme-border)] space-y-1.5">
                    <div className="text-[10px] font-semibold uppercase text-[var(--theme-text-secondary)]">
                      Navigation
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {navItems.map((item) => {
                        const lbl = getBurmeseNavLabel(myDraft, item.id) || item.label;
                        return (
                          <span key={item.id} className={`px-2 py-1 rounded bg-[var(--theme-hover-bg)] text-[var(--theme-text-primary)] ${containsMyanmarScript(lbl) ? 'myanmar-script' : ''}`}>
                            {lbl}
                          </span>
                        );
                      })}
                    </div>
                  </div>
                  <div className="p-3 rounded-xl border border-[var(--theme-border)] space-y-1">
                    <div className="text-[10px] font-semibold uppercase text-[var(--theme-text-secondary)]">
                      Footer Summary
                    </div>
                    <p className={`text-[var(--theme-text-secondary)] ${containsMyanmarScript(getBurmeseFooterSummary(myDraft) || siteSettings.footerSummary || '') ? 'myanmar-script' : ''}`}>
                      {getBurmeseFooterSummary(myDraft) || siteSettings.footerSummary}
                    </p>
                  </div>
                </div>
              )}
            </div>
          </aside>
        )}
      </div>
    </div>
  );
}
