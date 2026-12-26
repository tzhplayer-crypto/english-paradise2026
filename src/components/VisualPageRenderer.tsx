import React, { useMemo, useState } from 'react';
import {
  ArrowRight,
  BookOpen,
  Check,
  ChevronDown,
  ChevronUp,
  Headphones,
  MessageSquare,
  PenTool,
  Sparkles,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import { useLanguage } from '../context/LanguageContext';
import {
  containsMyanmarScript,
  getBurmeseElementText,
  getBurmeseItemText,
  getBurmesePlanFeatures,
  getBurmesePlanText,
} from '../i18n/burmeseCms';
import { sanitizeDisplayUrl } from '../utils/mediaUpload';
import {
  resolveHrefToRoute,
  stripInlineLinksToPlainText,
} from '../utils/pageRegistry';
import { LessonVideoPlayer } from './LessonVideoPlayer';
import { navigateWithHref, RichInlineText } from './RichInlineText';
import type {
  CanvasElement,
  ElementStyles,
  MembershipPlan,
  PageSection,
  SitePage,
} from '../types';

export interface EditorCanvasHooks {
  selectedSectionId: string | null;
  selectedElementId: string | null;
  showGuides: boolean;
  onSelectSection: (sectionId: string) => void;
  onSelectElement: (sectionId: string, elementId: string) => void;
  onInlineTextChange: (sectionId: string, elementId: string, value: string) => void;
  onResizeElement: (sectionId: string, elementId: string, width: string, height: string) => void;
  onMoveSectionDrag: (fromId: string, toId: string) => void;
}

interface VisualPageRendererProps {
  page: SitePage;
  editorHooks?: EditorCanvasHooks;
  previewLifetimePlan?: MembershipPlan;
  previewMembershipPlans?: MembershipPlan[];
}

const MODULE_ICONS: Record<string, React.ReactNode> = {
  cat_listening: <Headphones className="w-5 h-5 text-[var(--theme-text-primary)]" />,
  cat_reading: <BookOpen className="w-5 h-5 text-[var(--theme-text-primary)]" />,
  cat_speaking: <MessageSquare className="w-5 h-5 text-[var(--theme-text-primary)]" />,
  cat_writing: <PenTool className="w-5 h-5 text-[var(--theme-text-primary)]" />,
  cat_grammar: <Sparkles className="w-5 h-5 text-[var(--theme-text-primary)]" />,
};

const CMS_LIGHT_BGS = new Set(['#FFFFFF', '#FAFBFD', '#F8FAFC', '#F1F5F9', '#FFF']);
const CMS_DARK_TEXTS = new Set(['#0F2342', '#0F172A', '#1E293B', '#111827']);
const CMS_MUTED_TEXTS = new Set(['#475569', '#64748B', '#334155', '#4B5563']);

function resolveCmsSectionBg(rawBg: string | undefined, isDark: boolean): string {
  if (!isDark) return rawBg || '#FFFFFF';
  const upper = (rawBg || '').trim().toUpperCase();
  if (!upper || upper === '#FFFFFF' || upper === '#FFF') return 'var(--theme-page-bg)';
  if (CMS_LIGHT_BGS.has(upper)) {
    return 'color-mix(in srgb, var(--theme-card-bg) 42%, var(--theme-page-bg))';
  }
  return rawBg!;
}

function resolveCmsCardBg(rawBg: string | undefined, isDark: boolean): string {
  if (!isDark) return rawBg || '#FFFFFF';
  const upper = (rawBg || '').trim().toUpperCase();
  if (!upper || CMS_LIGHT_BGS.has(upper)) return 'var(--theme-card-bg)';
  return rawBg!;
}

function resolveCmsTextColor(
  rawColor: string | undefined,
  isDark: boolean,
  role: 'heading' | 'body'
): string {
  if (!isDark) return rawColor || (role === 'heading' ? '#0F2342' : '#475569');
  const upper = (rawColor || '').trim().toUpperCase();
  if (!upper) return role === 'heading' ? 'var(--theme-text-primary)' : 'var(--theme-text-secondary)';
  if (CMS_DARK_TEXTS.has(upper)) return 'var(--theme-text-primary)';
  if (CMS_MUTED_TEXTS.has(upper)) return 'var(--theme-text-secondary)';
  if (upper === '#C27803') return 'var(--theme-accent)';
  return rawColor!;
}

function resolveCmsButtonStyle(
  rawBg: string | undefined,
  rawFg: string | undefined,
  isDark: boolean
): { backgroundColor: string; color: string; border: string } {
  const upperBg = (rawBg || '').trim().toUpperCase();
  if (!isDark) {
    return {
      backgroundColor: rawBg || '#0F2342',
      color: rawFg || '#FFFFFF',
      border: upperBg === '#FFFFFF' ? '1px solid #CBD5E1' : 'none',
    };
  }
  if (upperBg === '#FFFFFF' || upperBg === '#FFF' || upperBg === '#FAFBFD') {
    return {
      backgroundColor: 'var(--theme-card-bg)',
      color: 'var(--theme-text-primary)',
      border: '1px solid var(--theme-border)',
    };
  }
  if (!upperBg || upperBg === '#0F2342') {
    return {
      backgroundColor: 'var(--theme-button-bg)',
      color: 'var(--theme-button-text)',
      border: 'none',
    };
  }
  return {
    backgroundColor: rawBg!,
    color: rawFg || '#FFFFFF',
    border: 'none',
  };
}

function navigateByHref(
  href: string | undefined,
  navigate: ReturnType<typeof useApp>['navigate']
) {
  navigateWithHref(href, navigate);
}

function getHoverClass(effect?: ElementStyles['hoverEffect']): string {
  switch (effect) {
    case 'lift':
      return 'hover:-translate-y-0.5 hover:shadow-md transition-all duration-150';
    case 'outline':
      return 'hover:ring-2 hover:ring-[#0F2342]/40 dark:hover:ring-blue-400/50 transition-all duration-150';
    case 'darken':
      return 'hover:brightness-90 transition-all duration-150';
    default:
      return 'transition-opacity duration-150 hover:opacity-95';
  }
}

function ResizableWrapper({
  isSelected,
  width,
  height,
  onResize,
  children,
}: {
  isSelected: boolean;
  width?: string;
  height?: string;
  onResize?: (w: string, h: string) => void;
  children: React.ReactNode;
}) {
  const [resizing, setResizing] = useState(false);

  const startResize = (e: React.MouseEvent) => {
    if (!onResize) return;
    e.preventDefault();
    e.stopPropagation();
    const container = (e.currentTarget as HTMLElement).parentElement;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    const startX = e.clientX;
    const startY = e.clientY;
    const startW = rect.width;
    const startH = rect.height;
    setResizing(true);

    const onMove = (ev: MouseEvent) => {
      const nextW = Math.max(80, Math.round(startW + (ev.clientX - startX)));
      const nextH = Math.max(36, Math.round(startH + (ev.clientY - startY)));
      onResize(`${nextW}px`, `${nextH}px`);
    };

    const onUp = () => {
      setResizing(false);
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  return (
    <div
      className="relative group/resize"
      style={{ width: width || '100%', maxWidth: '100%' }}
    >
      {children}
      {isSelected && onResize && (
        <>
          <button
            type="button"
            onMouseDown={startResize}
            title="Drag to resize"
            className="absolute -bottom-2 -right-2 w-4 h-4 bg-[#1D4ED8] border-2 border-white rounded-xs shadow cursor-nwse-resize z-20"
          />
          {resizing && (
            <div className="absolute top-2 right-2 px-2 py-0.5 bg-[#0F2342] text-white text-[11px] font-mono-tabular rounded z-20">
              {width || 'auto'} × {height || 'auto'}
            </div>
          )}
        </>
      )}
    </div>
  );
}

function EditableElementView({
  pageId,
  sectionId,
  element,
  editorHooks,
  isDark,
}: {
  pageId: string;
  sectionId: string;
  element: CanvasElement;
  editorHooks?: EditorCanvasHooks;
  isDark: boolean;
}) {
  const { navigate, burmeseContent } = useApp();
  const { language, translateCms } = useLanguage();
  const [editingInline, setEditingInline] = useState(false);
  const [imgError, setImgError] = useState(false);
  const displayText = (
    val: string | undefined,
    field: 'content' | 'secondaryContent' = 'content'
  ) => {
    if (editorHooks) return val || '';
    if (language === 'my') {
      const override = getBurmeseElementText(burmeseContent, pageId, sectionId, element.id, field);
      if (override) return override;
    }
    return translateCms(val);
  };

  const isSelected = Boolean(
    editorHooks &&
      editorHooks.selectedSectionId === sectionId &&
      editorHooks.selectedElementId === element.id
  );

  const selectThis = (e: React.MouseEvent) => {
    if (!editorHooks) return;
    e.stopPropagation();
    editorHooks.onSelectElement(sectionId, element.id);
  };

  const s = element.styles || {};

  const outlineCls = editorHooks
    ? isSelected
      ? 'ring-2 ring-[#1D4ED8] ring-offset-2 dark:ring-offset-slate-900 relative'
      : 'hover:ring-1 hover:ring-[#1D4ED8]/50 relative cursor-pointer'
    : '';

  if (element.type === 'divider') {
    return (
      <div onClick={selectThis} className={`py-3 ${outlineCls}`}>
        <hr className="border-t border-[var(--theme-border)]" />
      </div>
    );
  }

  if (element.type === 'spacer') {
    const h = s.height || '32px';
    return (
      <div
        onClick={selectThis}
        style={{ height: h }}
        className={`${outlineCls} ${editorHooks ? 'border border-dashed border-[var(--theme-border)] flex items-center justify-center text-[11px] text-[var(--theme-text-secondary)]' : ''}`}
      >
        {editorHooks ? `Spacer (${h})` : null}
      </div>
    );
  }

  if (element.type === 'image') {
    const src = element.src || '';
    const hasImage = src.trim().length > 0 && !imgError;

    return (
      <div onClick={selectThis} className={`${outlineCls} max-w-full`}>
        {isSelected && (
          <span className="absolute -top-6 left-0 px-2 py-0.5 bg-[#1D4ED8] text-white text-[11px] font-medium rounded-t z-20 whitespace-nowrap">
            Image
          </span>
        )}
        <ResizableWrapper
          isSelected={isSelected}
          width={s.width}
          height={s.height}
          onResize={
            editorHooks
              ? (w, h) => editorHooks.onResizeElement(sectionId, element.id, w, h)
              : undefined
          }
        >
          {hasImage ? (
            <img
              src={src}
              alt={element.alt || 'English Paradise visual'}
              referrerPolicy="no-referrer"
              onError={() => setImgError(true)}
              style={{
                width: s.width || '100%',
                height:
                  s.height && !s.height.endsWith('px')
                    ? s.height
                    : `clamp(210px, 44vw, ${parseInt(s.height || '360', 10) || 360}px)`,
                borderRadius: `${s.borderRadius ?? 12}px`,
                objectFit: s.objectFit || 'cover',
                objectPosition: s.objectPosition || 'center',
              }}
              className="block max-w-full shadow-sm"
            />
          ) : (
            <div
              style={{
                width: s.width || '100%',
                height: 'clamp(200px, 40vw, 300px)',
                borderRadius: `${s.borderRadius ?? 12}px`,
              }}
              className="bg-[var(--theme-hover-bg)] border border-[var(--theme-border)] flex flex-col items-center justify-center p-6 text-center text-[var(--theme-text-secondary)]"
            >
              <BookOpen className="w-8 h-8 opacity-60 mb-2" />
              <span className="text-sm font-medium">{element.alt || 'No image selected'}</span>
            </div>
          )}
        </ResizableWrapper>
      </div>
    );
  }

  if (element.type === 'video') {
    const hasVideo = Boolean(element.src && element.src.trim().length > 0);
    return (
      <div onClick={selectThis} className={`${outlineCls} w-full max-w-full min-w-0`}>
        {isSelected && (
          <span className="absolute -top-6 left-0 px-2 py-0.5 bg-[#1D4ED8] text-white text-[11px] font-medium rounded-t z-20">
            Video
          </span>
        )}
        {hasVideo ? (
          <div className={editorHooks ? 'pointer-events-none' : ''}>
            <LessonVideoPlayer
              url={element.src}
              title={element.alt || 'English Paradise video'}
              borderRadius={s.borderRadius ?? 12}
              width={s.width}
            />
          </div>
        ) : (
          <div className="w-full aspect-video max-h-[340px] bg-slate-900 text-slate-300 border border-slate-800 rounded-xl flex items-center justify-center p-4 text-center text-sm">
            Paste a YouTube URL or upload a video in the Properties Panel
          </div>
        )}
      </div>
    );
  }

  if (element.type === 'button') {
    const btnColors = resolveCmsButtonStyle(s.backgroundColor, s.color, isDark);
    return (
      <div
        onClick={selectThis}
        onDoubleClick={(e) => {
          if (!editorHooks) return;
          e.stopPropagation();
          setEditingInline(true);
        }}
        className={`inline-block ${outlineCls}`}
      >
        {isSelected && (
          <span className="absolute -top-6 left-0 px-2 py-0.5 bg-[#1D4ED8] text-white text-[11px] font-medium rounded-t z-20 whitespace-nowrap">
            Button
          </span>
        )}
        {editingInline && editorHooks ? (
          <input
            autoFocus
            value={element.content || ''}
            onChange={(e) =>
              editorHooks.onInlineTextChange(sectionId, element.id, e.target.value)
            }
            onBlur={() => setEditingInline(false)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') setEditingInline(false);
            }}
            className="px-4 py-2 border border-[#1D4ED8] rounded-lg text-sm bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)]"
          />
        ) : (
          <button
            type="button"
            onClick={(e) => {
              if (editorHooks) {
                e.preventDefault();
                selectThis(e);
                return;
              }
              navigateByHref(element.href, navigate);
            }}
            style={{
              backgroundColor: btnColors.backgroundColor,
              color: btnColors.color,
              borderRadius: `${s.borderRadius ?? 8}px`,
              paddingLeft: `${s.paddingX ?? 24}px`,
              paddingRight: `${s.paddingX ?? 24}px`,
              paddingTop: `${s.paddingY ?? 12}px`,
              paddingBottom: `${s.paddingY ?? 12}px`,
              fontSize: `${s.fontSize ?? 15}px`,
              fontWeight: s.fontWeight || '600',
              border: btnColors.border,
            }}
            className={`inline-flex items-center justify-center gap-2 max-w-full text-center whitespace-normal sm:whitespace-nowrap shrink-0 ${
              containsMyanmarScript(displayText(element.content)) ? 'myanmar-script' : ''
            } ${getHoverClass(s.hoverEffect)}`}
          >
            <span>{displayText(element.content) || 'Button'}</span>
          </button>
        )}
      </div>
    );
  }

  if (element.type === 'card') {
    return (
      <div
        onClick={selectThis}
        onDoubleClick={(e) => {
          if (!editorHooks) return;
          e.stopPropagation();
          setEditingInline(true);
        }}
        style={{
          backgroundColor: resolveCmsCardBg(s.backgroundColor, isDark),
          borderRadius: `${s.borderRadius ?? 12}px`,
        }}
        className={`p-6 border border-[var(--theme-border)] ${outlineCls}`}
      >
        {isSelected && (
          <span className="absolute -top-6 left-0 px-2 py-0.5 bg-[#1D4ED8] text-white text-[11px] font-medium rounded-t z-20">
            Card
          </span>
        )}
        {editingInline && editorHooks ? (
          <textarea
            autoFocus
            rows={3}
            value={element.content || ''}
            onChange={(e) =>
              editorHooks.onInlineTextChange(sectionId, element.id, e.target.value)
            }
            onBlur={() => setEditingInline(false)}
            className="w-full p-2 border border-[#1D4ED8] rounded text-sm text-[var(--theme-text-primary)] bg-[var(--theme-input-bg)]"
          />
        ) : (
          <>
            <h3
              style={{
                fontFamily: `'${s.fontFamily || 'Plus Jakarta Sans'}', 'Noto Sans Myanmar', 'Myanmar Text', 'Padauk', sans-serif`,
                fontSize: `${s.fontSize ?? 18}px`,
                fontWeight: s.fontWeight || '600',
                color: resolveCmsTextColor(s.color, isDark, 'heading'),
              }}
              className={`mb-2 ${containsMyanmarScript(displayText(element.content)) ? 'myanmar-script' : ''}`}
            >
              <RichInlineText
                text={displayText(element.content) || 'Card Title'}
                disableClicks={Boolean(editorHooks)}
              />
            </h3>
            {element.secondaryContent && (
              <p
                className={`text-sm text-[var(--theme-text-secondary)] leading-relaxed whitespace-pre-line ${
                  containsMyanmarScript(displayText(element.secondaryContent, 'secondaryContent'))
                    ? 'myanmar-script'
                    : ''
                }`}
              >
                <RichInlineText
                  text={displayText(element.secondaryContent, 'secondaryContent')}
                  disableClicks={Boolean(editorHooks)}
                />
              </p>
            )}
          </>
        )}
      </div>
    );
  }

  // Heading or Text
  const isHeading = element.type === 'heading';
  const rawFontSize = s.fontSize ?? (isHeading ? 36 : 16);
  const responsiveFontSize =
    rawFontSize >= 24
      ? `clamp(${Math.max(20, Math.round(rawFontSize * 0.56))}px, 4.5vw, ${rawFontSize}px)`
      : `${rawFontSize}px`;

  const renderedText = displayText(element.content);
  const hasMyanmarText = !editorHooks && containsMyanmarScript(renderedText);
  const baseFont = s.fontFamily || (isHeading ? 'Fraunces' : 'Plus Jakarta Sans');

  const textStyle: React.CSSProperties = {
    // Always keep original English font FIRST so Latin characters/numbers retain original typography;
    // Myanmar Unicode characters fall back naturally to Noto Sans Myanmar.
    fontFamily: `'${baseFont}', 'Noto Sans Myanmar', 'Myanmar Text', 'Padauk', sans-serif`,
    fontSize: responsiveFontSize,
    fontWeight: s.fontWeight || (isHeading ? '600' : '400'),
    color: resolveCmsTextColor(s.color, isDark, isHeading ? 'heading' : 'body'),
    textAlign: s.textAlign || 'left',
    lineHeight: hasMyanmarText
      ? isHeading
        ? 1.42
        : 1.72
      : s.lineHeight ?? (isHeading ? 1.15 : 1.65),
    letterSpacing: hasMyanmarText
      ? 0
      : s.letterSpacing !== undefined
        ? `${s.letterSpacing}em`
        : undefined,
    textDecoration: s.textDecoration || 'none',
  };

  return (
    <div
      onClick={selectThis}
      onDoubleClick={(e) => {
        if (!editorHooks) return;
        e.stopPropagation();
        setEditingInline(true);
      }}
      className={`${outlineCls}`}
    >
      {isSelected && (
        <span className="absolute -top-6 left-0 px-2 py-0.5 bg-[#1D4ED8] text-white text-[11px] font-medium rounded-t z-20 whitespace-nowrap">
          {isHeading ? 'Heading' : 'Text'} (double-click to edit)
        </span>
      )}
      {editingInline && editorHooks ? (
        <textarea
          autoFocus
          rows={isHeading ? 2 : 3}
          value={element.content || ''}
          onChange={(e) =>
            editorHooks.onInlineTextChange(sectionId, element.id, e.target.value)
          }
          onBlur={() => setEditingInline(false)}
          style={textStyle}
          className="w-full p-2 border border-[#1D4ED8] rounded-lg bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)]"
        />
      ) : isHeading ? (
        <h2 style={textStyle} className="max-w-3xl">
          <RichInlineText text={renderedText} disableClicks={Boolean(editorHooks)} />
        </h2>
      ) : (() => {
        const hasInlineLinks = renderedText.includes('](');
        const resolvedWholeLink =
          element.href && !hasInlineLinks ? resolveHrefToRoute(element.href) : null;

        if (resolvedWholeLink && resolvedWholeLink.type !== 'invalid') {
          const isExternal = resolvedWholeLink.type === 'external';
          const isMailto = resolvedWholeLink.type === 'mailto';
          return (
            <a
              href={resolvedWholeLink.href}
              target={isExternal ? '_blank' : undefined}
              rel={isExternal ? 'noopener noreferrer' : undefined}
              onClick={(e) => {
                e.stopPropagation();
                if (editorHooks) {
                  e.preventDefault();
                  selectThis(e);
                  return;
                }
                if (isExternal || isMailto) return;
                if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) {
                  return;
                }
                e.preventDefault();
                navigateByHref(resolvedWholeLink.href, navigate);
              }}
              style={textStyle}
              className="inline underline underline-offset-4 hover:opacity-80 transition-opacity cursor-pointer pointer-events-auto relative z-[1] whitespace-pre-line"
            >
              {renderedText}
            </a>
          );
        }

        return (
          <p style={textStyle} className="whitespace-pre-line">
            <RichInlineText text={renderedText} disableClicks={Boolean(editorHooks)} />
          </p>
        );
      })()}
    </div>
  );
}

export function VisualPageRenderer({
  page,
  editorHooks,
  previewLifetimePlan,
  previewMembershipPlans,
}: VisualPageRendererProps) {
  const {
    courses,
    lessonPreviews,
    levels,
    membershipPlans,
    burmeseContent,
    userProfile,
    hasLessonAccess,
    resolvedTheme,
    navigate,
    openPaymentModal,
  } = useApp();
  const { language, t, translateCms } = useLanguage();
  const resolveItemText = (
    sectionId: string,
    itemId: string,
    field: 'title' | 'subtitle' | 'description' | 'meta',
    fallback: string | undefined,
    useTranslateDict = false
  ): string => {
    if (!editorHooks && language === 'my') {
      const override = getBurmeseItemText(burmeseContent, page.id, sectionId, itemId, field);
      if (override) return override;
    }
    return useTranslateDict ? translateCms(fallback) : fallback || '';
  };
  const [openFaqId, setOpenFaqId] = useState<string | null>('faq1');
  const [draggedSectionId, setDraggedSectionId] = useState<string | null>(null);
  const resolvedPlans = useMemo<MembershipPlan[]>(() => {
    const base =
      previewMembershipPlans && previewMembershipPlans.length > 0
        ? previewMembershipPlans
        : membershipPlans;
    const patched = previewLifetimePlan
      ? base.map((p) => (p.id === previewLifetimePlan.id ? previewLifetimePlan : p))
      : base;
    return patched.filter((p) => p.isPublished !== false);
  }, [membershipPlans, previewLifetimePlan, previewMembershipPlans]);
  const isDark = resolvedTheme === 'dark';

  const visibleSections = editorHooks
    ? page.sections
    : page.sections.filter((sec) => sec.visible !== false);

  const renderSectionContent = (section: PageSection) => {
    const findByRole = (role: string) => section.elements.find((e) => e.role === role);
    const extraElements = (excludeRoles: string[]) =>
      section.elements.filter((e) => !e.role || !excludeRoles.includes(e.role));

    if (section.type === 'hero') {
      const kicker = findByRole('kicker');
      const headline = findByRole('headline');
      const sub = findByRole('subheadline');
      const primaryCta = findByRole('primary_cta');
      const secondaryCta = findByRole('secondary_cta');
      const heroImage = findByRole('hero_image');
      const extras = extraElements([
        'kicker',
        'headline',
        'subheadline',
        'primary_cta',
        'secondary_cta',
        'hero_image',
      ]);

      return (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-stretch">
          <div className="lg:col-span-6 flex flex-col justify-center space-y-5 min-w-0">
            {kicker && (
              <EditableElementView
                pageId={page.id}
                sectionId={section.id}
                element={kicker}
                editorHooks={editorHooks}
                isDark={isDark}
              />
            )}
            {headline && (
              <EditableElementView
                pageId={page.id}
                sectionId={section.id}
                element={headline}
                editorHooks={editorHooks}
                isDark={isDark}
              />
            )}
            {sub && (
              <EditableElementView
                pageId={page.id}
                sectionId={section.id}
                element={sub}
                editorHooks={editorHooks}
                isDark={isDark}
              />
            )}
            <div className="flex flex-wrap items-center gap-4 pt-2">
              {primaryCta && (
                <EditableElementView
                  pageId={page.id}
                  sectionId={section.id}
                  element={primaryCta}
                  editorHooks={editorHooks}
                  isDark={isDark}
                />
              )}
              {secondaryCta && (
                <EditableElementView
                  pageId={page.id}
                  sectionId={section.id}
                  element={secondaryCta}
                  editorHooks={editorHooks}
                  isDark={isDark}
                />
              )}
            </div>
            {extras.length > 0 && (
              <div className="space-y-3 pt-2">
                {extras.map((el) => (
                  <EditableElementView
                    key={el.id}
                    pageId={page.id}
                    sectionId={section.id}
                    element={el}
                    editorHooks={editorHooks}
                    isDark={isDark}
                  />
                ))}
              </div>
            )}
          </div>
          <div className="lg:col-span-6 flex items-stretch">
            {heroImage && (
              <div className="w-full">
                <EditableElementView
                  pageId={page.id}
                  sectionId={section.id}
                  element={heroImage}
                  editorHooks={editorHooks}
                  isDark={isDark}
                />
              </div>
            )}
          </div>
        </div>
      );
    }

    const titleEl = findByRole('section_title');
    const subEl = findByRole('section_subtitle');
    const ctaEl = findByRole('primary_cta');
    const remainingEls = extraElements(['section_title', 'section_subtitle', 'primary_cta']);

    if (section.type === 'categories') {
      const items = section.items || [];
      return (
        <div className="space-y-10">
          <div className="max-w-2xl space-y-3">
            {titleEl && (
              <EditableElementView
                pageId={page.id}
                sectionId={section.id}
                element={titleEl}
                editorHooks={editorHooks}
                isDark={isDark}
              />
            )}
            {subEl && (
              <EditableElementView
                pageId={page.id}
                sectionId={section.id}
                element={subEl}
                editorHooks={editorHooks}
                isDark={isDark}
              />
            )}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-4 sm:gap-5">
            {items.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  if (!editorHooks) navigateByHref(item.href, navigate);
                }}
                className="group text-left bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-xl overflow-hidden hover:border-[var(--theme-accent)]/60 transition-colors flex flex-col min-w-0"
              >
                <div className="h-36 w-full overflow-hidden bg-[var(--theme-hover-bg)]">
                  {sanitizeDisplayUrl(item.imageUrl) && (
                    <img
                      src={sanitizeDisplayUrl(item.imageUrl)}
                      alt={item.title}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover group-hover:scale-[1.03] transition-transform duration-300"
                    />
                  )}
                </div>
                <div className="p-4 flex-1 flex flex-col min-w-0">
                  <div className="flex items-center justify-between gap-2 mb-2">
                    <span className="text-base font-semibold text-[var(--theme-text-primary)] truncate">
                      {resolveItemText(section.id, item.id, 'title', item.title)}
                    </span>
                    {MODULE_ICONS[item.id] || (
                      <BookOpen className="w-4 h-4 text-[var(--theme-text-primary)] shrink-0" />
                    )}
                  </div>
                  <p
                    className={`text-xs text-[var(--theme-text-secondary)] leading-relaxed flex-1 ${
                      containsMyanmarScript(
                        resolveItemText(section.id, item.id, 'description', item.description, true)
                      )
                        ? 'myanmar-script'
                        : ''
                    }`}
                  >
                    {stripInlineLinksToPlainText(
                      resolveItemText(section.id, item.id, 'description', item.description, true)
                    )}
                  </p>
                  <div className="mt-4 pt-3 border-t border-[var(--theme-border)] flex items-center gap-1.5 text-xs font-semibold text-[#1D4ED8] dark:text-blue-400">
                    <span>{translateCms('Explore module')}</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </div>
                </div>
              </button>
            ))}
          </div>
          {remainingEls.map((el) => (
            <EditableElementView
              key={el.id}
              pageId={page.id}
              sectionId={section.id}
              element={el}
              editorHooks={editorHooks}
              isDark={isDark}
            />
          ))}
        </div>
      );
    }

    if (section.type === 'featured_courses') {
      const featured = courses.filter((c) => c.isFeatured && c.isPublished).slice(0, 6);
      return (
        <div className="space-y-10">
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
            <div className="max-w-2xl space-y-3">
              {titleEl && (
                <EditableElementView
                  pageId={page.id}
                  sectionId={section.id}
                  element={titleEl}
                  editorHooks={editorHooks}
                  isDark={isDark}
                />
              )}
              {subEl && (
                <EditableElementView
                  pageId={page.id}
                  sectionId={section.id}
                  element={subEl}
                  editorHooks={editorHooks}
                  isDark={isDark}
                />
              )}
            </div>
            <button
              type="button"
              onClick={() => !editorHooks && navigate({ name: 'module', module: 'listening' })}
              className="text-sm font-semibold text-[var(--theme-text-primary)] hover:text-[#1D4ED8] dark:hover:text-blue-400 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <span>{translateCms('Explore Skill Modules')}</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {featured.map((course) => {
              const matchedLesson = lessonPreviews.find((l) => l.courseId === course.id);
              return (
                <div
                  key={course.id}
                  onClick={() => {
                    if (editorHooks) return;
                    if (matchedLesson) {
                      navigate({
                        name: 'module',
                        module: matchedLesson.module,
                        lessonId: matchedLesson.id,
                      });
                    } else {
                      navigate({ name: 'module', module: 'listening' });
                    }
                  }}
                  className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-xl overflow-hidden cursor-pointer hover:border-[var(--theme-accent)]/60 transition-colors flex flex-col"
                >
                  <div className="h-44 bg-[var(--theme-hover-bg)] overflow-hidden">
                    {sanitizeDisplayUrl(course.thumbnailUrl) && (
                      <img
                        src={sanitizeDisplayUrl(course.thumbnailUrl)}
                        alt={course.title}
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-cover"
                      />
                    )}
                  </div>
                  <div className="p-6 flex-1 flex flex-col">
                    <div className="text-xs text-[var(--theme-text-secondary)] mb-2 flex items-center gap-2">
                      <span className="font-medium text-[var(--theme-text-primary)]">{course.levelName}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono-tabular">{course.durationLabel}</span>
                    </div>
                    <h3 className="text-lg font-semibold text-[var(--theme-text-primary)] mb-2">
                      {course.title}
                    </h3>
                    <p className="text-sm text-[var(--theme-text-secondary)] leading-relaxed flex-1">
                      {course.description}
                    </p>
                    <div className="mt-5 pt-4 border-t border-[var(--theme-border)] flex items-center justify-between text-xs text-[var(--theme-text-secondary)]">
                      <span>{course.instructorName}</span>
                      <span className="font-mono-tabular">{course.lessonCount} lessons</span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
          {remainingEls.map((el) => (
            <EditableElementView
              key={el.id}
              pageId={page.id}
              sectionId={section.id}
              element={el}
              editorHooks={editorHooks}
              isDark={isDark}
            />
          ))}
        </div>
      );
    }

    if (section.type === 'popular_lessons') {
      const popular = lessonPreviews.filter((l) => l.isPublished).slice(0, 4);
      return (
        <div className="space-y-10">
          <div className="max-w-2xl space-y-3">
            {titleEl && (
              <EditableElementView
                pageId={page.id}
                sectionId={section.id}
                element={titleEl}
                editorHooks={editorHooks}
                isDark={isDark}
              />
            )}
            {subEl && (
              <EditableElementView
                pageId={page.id}
                sectionId={section.id}
                element={subEl}
                editorHooks={editorHooks}
                isDark={isDark}
              />
            )}
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            {popular.map((lesson) => (
              <button
                key={lesson.id}
                type="button"
                onClick={() =>
                  !editorHooks &&
                  navigate({ name: 'module', module: lesson.module, lessonId: lesson.id })
                }
                className="text-left bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-xl p-6 hover:border-[var(--theme-accent)]/60 transition-colors flex flex-col justify-between"
              >
                <div>
                  <div className="text-xs text-[var(--theme-text-secondary)] mb-2 flex items-center gap-2">
                    <span className="capitalize font-semibold text-[var(--theme-text-primary)]">
                      {lesson.module}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{lesson.levelName}</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono-tabular">{lesson.durationMinutes} min</span>
                  </div>
                  <h3 className="text-lg font-semibold text-[var(--theme-text-primary)] mb-2">
                    {lesson.title}
                  </h3>
                  <p className="text-sm text-[var(--theme-text-secondary)] leading-relaxed">
                    {lesson.summary}
                  </p>
                </div>
                <div className="mt-4 pt-3 border-t border-[var(--theme-border)] flex items-center justify-between text-xs font-semibold text-[#1D4ED8] dark:text-blue-400">
                  <span>Open interactive lesson</span>
                  <ArrowRight className="w-4 h-4" />
                </div>
              </button>
            ))}
          </div>
        </div>
      );
    }

    if (section.type === 'levels') {
      const publishedLevels = levels.filter((l) => l.isPublished);
      return (
        <div className="space-y-10">
          <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-6">
            <div className="max-w-2xl space-y-3">
              {titleEl && (
                <EditableElementView
                  pageId={page.id}
                  sectionId={section.id}
                  element={titleEl}
                  editorHooks={editorHooks}
                  isDark={isDark}
                />
              )}
              {subEl && (
                <EditableElementView
                  pageId={page.id}
                  sectionId={section.id}
                  element={subEl}
                  editorHooks={editorHooks}
                  isDark={isDark}
                />
              )}
            </div>
            {ctaEl && (
              <EditableElementView
                pageId={page.id}
                sectionId={section.id}
                element={ctaEl}
                editorHooks={editorHooks}
                isDark={isDark}
              />
            )}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
            {publishedLevels.map((lvl) => (
              <button
                key={lvl.id}
                type="button"
                onClick={() => !editorHooks && navigate({ name: 'module', module: 'listening' })}
                className="text-left p-6 rounded-xl bg-white/5 border border-white/15 hover:bg-white/10 transition-colors"
              >
                <div className="flex items-center justify-between mb-2">
                  <span className="text-lg font-semibold text-white">{lvl.name}</span>
                  <span className="font-mono-tabular text-xs font-semibold text-amber-400">
                    CEFR {lvl.cefrCode}
                  </span>
                </div>
                <p className="text-sm text-slate-300 leading-relaxed">{lvl.description}</p>
              </button>
            ))}
          </div>
        </div>
      );
    }

    if (section.type === 'why_choose') {
      const items = section.items || [];
      return (
        <div className="space-y-4 sm:space-y-10" data-testid="why-choose-section">
          <div className="max-w-2xl space-y-1.5 sm:space-y-3">
            {titleEl && (
              <EditableElementView
                pageId={page.id}
                sectionId={section.id}
                element={titleEl}
                editorHooks={editorHooks}
                isDark={isDark}
              />
            )}
            {subEl && (
              <EditableElementView
                pageId={page.id}
                sectionId={section.id}
                element={subEl}
                editorHooks={editorHooks}
                isDark={isDark}
              />
            )}
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 sm:gap-6">
            {items.map((item) => {
              const titleText = resolveItemText(section.id, item.id, 'title', item.title, true);
              const descText = resolveItemText(section.id, item.id, 'description', item.description, true);
              return (
                <div
                  key={item.id}
                  className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-xl p-3.5 sm:p-6 space-y-1.5 sm:space-y-3"
                >
                  <h3
                    className={`text-sm sm:text-lg font-semibold text-[var(--theme-text-primary)] leading-snug ${
                      containsMyanmarScript(titleText) ? 'myanmar-script' : ''
                    }`}
                  >
                    {titleText}
                  </h3>
                  <p
                    className={`text-xs sm:text-sm text-[var(--theme-text-secondary)] leading-snug sm:leading-relaxed whitespace-pre-line ${
                      containsMyanmarScript(descText) ? 'myanmar-script' : ''
                    }`}
                  >
                    <RichInlineText text={descText} disableClicks={Boolean(editorHooks)} />
                  </p>
                </div>
              );
            })}
          </div>
        </div>
      );
    }

    if (section.type === 'membership') {
      // Strictly display all 3 membership cards side-by-side in ONE horizontal row on mobile, tablet & desktop.
      const gridClass =
        resolvedPlans.length <= 1
          ? 'max-w-xl mx-auto'
          : resolvedPlans.length === 2
            ? 'grid grid-cols-2 gap-2 sm:gap-4 lg:gap-6 max-w-4xl mx-auto'
            : 'grid grid-cols-3 gap-1.5 sm:gap-3 lg:gap-6';
      const resolvedSubEl =
        subEl &&
        typeof subEl.content === 'string' &&
        (/don['’]?t\s+know\s+how\s+to\s+buy\s+membership\s+plans/i.test(subEl.content) ||
          (subEl.content.trim() ===
            'ဤစာကိုနှိပ်ပြီး membership plan များကို Telegram တွင်လွယ်ကူစွာ ဝယ်လိုက်ပါ' &&
            !subEl.href))
          ? {
              ...subEl,
              content: 'ဤစာကိုနှိပ်ပြီး membership plan များကို Telegram တွင်လွယ်ကူစွာ ဝယ်လိုက်ပါ',
              href: 'https://t.me/EnglishParadiseSales_bot?start=membership',
            }
          : subEl;

      return (
        <div className="space-y-5 sm:space-y-10 min-w-0">
          <div className="max-w-2xl mx-auto space-y-2 sm:space-y-3 text-center flex flex-col items-center">
            {titleEl && (
              <EditableElementView
                pageId={page.id}
                sectionId={section.id}
                element={titleEl}
                editorHooks={editorHooks}
                isDark={isDark}
              />
            )}
            {resolvedSubEl && (
              <EditableElementView
                pageId={page.id}
                sectionId={section.id}
                element={resolvedSubEl}
                editorHooks={editorHooks}
                isDark={isDark}
              />
            )}
          </div>

          {resolvedPlans.length === 0 ? (
            <div className="max-w-lg mx-auto p-6 rounded-xl border border-dashed border-[var(--theme-border)] text-center text-sm text-[var(--theme-text-secondary)]">
              {t('membership.nonePublishedAdmin')}
            </div>
          ) : (
            <div className={`${gridClass} min-w-0 items-stretch`} data-testid="home-membership-plans-grid">
              {resolvedPlans.map((planItem) => {
                const card = planItem.cardStyles || {};
                const rawBg = card.backgroundColor || '#0F2342';
                const isLightCard =
                  rawBg.toUpperCase() === '#FFFFFF' || rawBg.toUpperCase() === '#FAFBFD';
                const bg = isLightCard && isDark ? 'var(--theme-card-bg)' : rawBg;
                const fg =
                  isLightCard && isDark ? 'var(--theme-text-primary)' : card.textColor || '#FFFFFF';
                const accent = card.accentColor || '#F59E0B';
                const btnBg = card.buttonColor || '#D97706';
                const btnFg = card.buttonTextColor || '#FFFFFF';
                const radius = card.borderRadius ?? 20;
                const safeCardImage = sanitizeDisplayUrl(card.imageUrl);
                const rawCardImgHeight = parseInt(card.imageHeight || '200', 10) || 200;
                const isCurrentPlan =
                  hasLessonAccess &&
                  (userProfile?.activePlanId === planItem.id ||
                    (!userProfile?.activePlanId &&
                      userProfile?.lifetimeAccess &&
                      planItem.id === 'plan_lifetime'));
                const cardPriceSubtitle = (
                  (!editorHooks && language === 'my'
                    ? getBurmesePlanText(burmeseContent, planItem.id, 'priceSubtitle')
                    : undefined) ||
                  planItem.priceSubtitle ||
                  ''
                ).trim();
                const modulesList = planItem.allowedModules || [];
                const planName =
                  (!editorHooks && language === 'my'
                    ? getBurmesePlanText(burmeseContent, planItem.id, 'name')
                    : undefined) || translateCms(planItem.name);
                const planTagline =
                  (!editorHooks && language === 'my'
                    ? getBurmesePlanText(burmeseContent, planItem.id, 'tagline')
                    : undefined) || translateCms(planItem.tagline?.trim());
                const planDescription =
                  (!editorHooks && language === 'my'
                    ? getBurmesePlanText(burmeseContent, planItem.id, 'description')
                    : undefined) || translateCms(planItem.description);
                const planFeatures =
                  (!editorHooks && language === 'my'
                    ? getBurmesePlanFeatures(burmeseContent, planItem.id)
                    : undefined) || planItem.features.map((f) => translateCms(f));
                const planButtonText =
                  (!editorHooks && language === 'my'
                    ? getBurmesePlanText(burmeseContent, planItem.id, 'buttonText')
                    : undefined) || translateCms(planItem.buttonText);

                return (
                  <div
                    key={planItem.id}
                    style={{
                      backgroundColor: bg,
                      color: fg,
                      borderRadius: `clamp(10px, 1.8vw, ${radius}px)`,
                      borderColor:
                        card.borderColor ||
                        (planItem.highlighted
                          ? accent
                          : isLightCard
                            ? 'var(--theme-border)'
                            : isDark
                              ? 'var(--theme-border)'
                              : 'rgba(255,255,255,0.12)'),
                      ['--plan-img-h' as string]: `${rawCardImgHeight}px`,
                    }}
                    className={`border h-full p-2 sm:p-3.5 lg:p-7 shadow-sm flex flex-col gap-2 sm:gap-3 lg:gap-6 min-w-0 overflow-hidden break-words ${
                      planItem.highlighted ? 'ring-1 ring-amber-400/50 shadow-md' : ''
                    }`}
                  >
                    <div className="space-y-1.5 sm:space-y-2.5 lg:space-y-4 min-w-0 flex-1 flex flex-col">
                      {safeCardImage && (
                        <div className="w-full flex justify-center overflow-hidden rounded-md sm:rounded-lg lg:rounded-xl shrink-0">
                          <img
                            src={safeCardImage}
                            alt={card.imageAlt || `${planItem.name} visual`}
                            referrerPolicy="no-referrer"
                            style={{
                              width: card.imageWidth || '100%',
                              maxWidth: '100%',
                              objectFit: card.imageFit || 'cover',
                              objectPosition: card.imagePosition || 'center',
                              borderRadius: `clamp(6px, 1.5vw, ${card.imageBorderRadius ?? 12}px)`,
                            }}
                            className="block w-full aspect-[16/10] lg:aspect-auto lg:h-[var(--plan-img-h)]"
                          />
                        </div>
                      )}

                      <div className="flex items-center justify-between gap-1 min-h-[14px] sm:min-h-[18px]">
                        {planTagline ? (
                          <span
                            style={{ color: accent }}
                            className={`text-[7.5px] sm:text-[9.5px] lg:text-xs font-semibold tracking-tight sm:tracking-wide uppercase leading-tight truncate min-w-0 ${
                              containsMyanmarScript(planTagline) ? 'myanmar-script' : ''
                            }`}
                          >
                            {planTagline}
                          </span>
                        ) : (
                          <span />
                        )}
                        {isCurrentPlan ? (
                          <span className="px-1 sm:px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-600 dark:text-emerald-300 border border-emerald-500/30 text-[6.5px] sm:text-[8.5px] lg:text-[11px] font-semibold shrink-0 leading-none">
                            {t('membership.badgeActive')}
                          </span>
                        ) : planItem.highlighted ? (
                          <span
                            style={{ color: accent }}
                            className="text-[6.5px] sm:text-[8.5px] lg:text-[11px] font-semibold uppercase tracking-tight sm:tracking-wide shrink-0 leading-none hidden sm:inline"
                          >
                            {t('membership.badgeRecommended')}
                          </span>
                        ) : null}
                      </div>

                      <div className="space-y-0.5 sm:space-y-1">
                        <h3
                          className={`font-display text-[10.5px] sm:text-[13px] lg:text-2xl font-semibold leading-[1.2] break-words line-clamp-2 min-h-[2.4em] sm:min-h-[2.4em] lg:min-h-0 lg:line-clamp-none ${
                            containsMyanmarScript(planName) ? 'myanmar-script' : ''
                          }`}
                        >
                          {planName}
                        </h3>
                        {planDescription && (
                          <p
                            className={`hidden sm:block text-[9.5px] lg:text-sm leading-snug lg:leading-relaxed line-clamp-2 lg:line-clamp-none ${
                              containsMyanmarScript(planDescription) ? 'myanmar-script' : ''
                            } ${
                              isLightCard
                                ? 'text-[var(--theme-text-secondary)]'
                                : 'text-slate-300'
                            }`}
                          >
                            {planDescription}
                          </p>
                        )}
                      </div>

                      <div
                        className={`py-1.5 sm:py-2 lg:py-3.5 border-y ${
                          isLightCard ? 'border-[var(--theme-border)]' : 'border-white/15'
                        }`}
                      >
                        <div className="text-[11px] sm:text-[15px] lg:text-3xl font-bold font-mono-tabular leading-tight tracking-tight whitespace-nowrap">
                          {Number(planItem.priceAmount ?? 0).toLocaleString()}{' '}
                          <span className="text-[7.5px] sm:text-[10px] lg:text-lg font-semibold">
                            {planItem.currency}
                          </span>
                        </div>
                        {cardPriceSubtitle && (
                          <div
                            className={`mt-0.5 text-[7.5px] sm:text-[9.5px] lg:text-xs truncate lg:whitespace-normal ${
                              containsMyanmarScript(translateCms(cardPriceSubtitle))
                                ? 'myanmar-script'
                                : ''
                            } ${
                              isLightCard
                                ? 'text-[var(--theme-text-secondary)]'
                                : 'text-slate-300'
                            }`}
                          >
                            {translateCms(cardPriceSubtitle)}
                          </div>
                        )}
                      </div>

                      {modulesList.length > 0 && (
                        <div
                          className={`text-[9px] lg:text-[11px] leading-snug hidden sm:block line-clamp-2 lg:line-clamp-none ${
                            isLightCard
                              ? 'text-[var(--theme-text-secondary)]'
                              : 'text-slate-300'
                          }`}
                        >
                          <span className="font-semibold uppercase tracking-wider opacity-80">
                            {t('membership.modulesLabel')}{' '}
                          </span>
                          <span className="capitalize">{modulesList.join(', ')}</span>
                        </div>
                      )}

                      <ul className="space-y-1 sm:space-y-1.5 lg:space-y-2 text-[8.5px] sm:text-[10px] lg:text-sm flex-1">
                        {planFeatures.map((feat, idx) => (
                          <li
                            key={idx}
                            className={`items-start gap-1 sm:gap-1.5 lg:gap-2.5 leading-tight sm:leading-snug ${
                              idx >= 5
                                ? 'hidden lg:flex'
                                : idx >= 3
                                  ? 'hidden sm:flex'
                                  : 'flex'
                            }`}
                          >
                            <Check className="w-2.5 h-2.5 sm:w-3 sm:h-3 lg:w-4 lg:h-4 shrink-0 mt-0.5" style={{ color: accent }} />
                            <span
                              className={`min-w-0 break-words line-clamp-2 lg:line-clamp-none ${
                                containsMyanmarScript(feat) ? 'myanmar-script' : ''
                              }`}
                            >
                              {feat}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>

                    <button
                      type="button"
                      disabled={isCurrentPlan && !editorHooks}
                      onClick={() => {
                        if (!editorHooks) openPaymentModal(planItem);
                      }}
                      style={{
                        backgroundColor: btnBg,
                        color: btnFg,
                      }}
                      className={`mt-auto w-full min-h-[28px] sm:min-h-[36px] lg:min-h-[46px] py-1 sm:py-2 lg:py-3 px-1.5 sm:px-3 lg:px-4 rounded-md sm:rounded-lg lg:rounded-xl text-[8.5px] sm:text-[10.5px] lg:text-sm font-semibold hover:opacity-95 transition-opacity disabled:opacity-65 leading-tight truncate ${
                        containsMyanmarScript(planButtonText) ? 'myanmar-script' : ''
                      }`}
                    >
                      {isCurrentPlan
                        ? t('membership.currentActivePlan')
                        : planButtonText || t('membership.choosePlan', { plan: planName })}
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          {remainingEls.map((el) => (
            <EditableElementView
              key={el.id}
              pageId={page.id}
              sectionId={section.id}
              element={el}
              editorHooks={editorHooks}
              isDark={isDark}
            />
          ))}
        </div>
      );
    }

    if (section.type === 'testimonials') {
      const items = section.items || [];
      return (
        <div className="space-y-10">
          <div className="max-w-2xl space-y-3">
            {titleEl && (
              <EditableElementView
                pageId={page.id}
                sectionId={section.id}
                element={titleEl}
                editorHooks={editorHooks}
                isDark={isDark}
              />
            )}
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {items.map((item) => {
              const desc = resolveItemText(section.id, item.id, 'description', item.description);
              const title = resolveItemText(section.id, item.id, 'title', item.title);
              const subtitle = resolveItemText(section.id, item.id, 'subtitle', item.subtitle);
              const meta = resolveItemText(section.id, item.id, 'meta', item.meta);
              return (
                <div
                  key={item.id}
                  className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-xl p-6 flex flex-col justify-between space-y-5"
                >
                  <p className={`text-sm text-[var(--theme-text-secondary)] leading-relaxed whitespace-pre-line ${containsMyanmarScript(desc) ? 'myanmar-script' : ''}`}>
                    “<RichInlineText text={desc} disableClicks={Boolean(editorHooks)} />”
                  </p>
                  <div className="pt-4 border-t border-[var(--theme-border)]">
                    <div className={`text-sm font-semibold text-[var(--theme-text-primary)] ${containsMyanmarScript(title) ? 'myanmar-script' : ''}`}>
                      {title}
                    </div>
                    <div className={`text-xs text-[var(--theme-text-secondary)] ${containsMyanmarScript(subtitle) ? 'myanmar-script' : ''}`}>
                      {subtitle}
                    </div>
                    {meta && (
                      <div className="text-xs font-medium text-[var(--theme-accent)] mt-1">{meta}</div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      );
    }

    if (section.type === 'faq') {
      const items = section.items || [];
      return (
        <div className="space-y-3.5 sm:space-y-8" data-testid="faq-section">
          <div>
            {titleEl && (
              <EditableElementView
                pageId={page.id}
                sectionId={section.id}
                element={titleEl}
                editorHooks={editorHooks}
                isDark={isDark}
              />
            )}
          </div>
          <div className="divide-y divide-[var(--theme-border)] border-y border-[var(--theme-border)]">
            {items.map((item) => {
              const open = openFaqId === item.id;
              const qText = resolveItemText(section.id, item.id, 'title', item.title, true);
              const aText = resolveItemText(section.id, item.id, 'description', item.description, true);
              return (
                <div key={item.id} className="py-2.5 sm:py-5">
                  <button
                    type="button"
                    onClick={() => setOpenFaqId(open ? null : item.id)}
                    className="w-full min-h-[44px] flex items-center justify-between gap-2.5 sm:gap-4 text-left"
                  >
                    <span
                      className={`text-sm sm:text-base font-semibold text-[var(--theme-text-primary)] leading-snug ${
                        containsMyanmarScript(qText) ? 'myanmar-script' : ''
                      }`}
                    >
                      {qText}
                    </span>
                    {open ? (
                      <ChevronUp className="w-4 h-4 sm:w-5 sm:h-5 text-[var(--theme-text-secondary)] shrink-0" />
                    ) : (
                      <ChevronDown className="w-4 h-4 sm:w-5 sm:h-5 text-[var(--theme-text-secondary)] shrink-0" />
                    )}
                  </button>
                  {open && (
                    <p
                      className={`mt-1.5 sm:mt-3 text-xs sm:text-sm text-[var(--theme-text-secondary)] leading-snug sm:leading-relaxed whitespace-pre-line ${
                        containsMyanmarScript(aText) ? 'myanmar-script' : ''
                      }`}
                    >
                      <RichInlineText text={aText} disableClicks={Boolean(editorHooks)} />
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      );
    }

    if (section.type === 'custom_grid') {
      const items = section.items || [];
      return (
        <div className="space-y-8">
          {(titleEl || subEl) && (
            <div className="max-w-2xl space-y-3">
              {titleEl && (
                <EditableElementView
                  pageId={page.id}
                  sectionId={section.id}
                  element={titleEl}
                  editorHooks={editorHooks}
                  isDark={isDark}
                />
              )}
              {subEl && (
                <EditableElementView
                  pageId={page.id}
                  sectionId={section.id}
                  element={subEl}
                  editorHooks={editorHooks}
                  isDark={isDark}
                />
              )}
            </div>
          )}
          {items.length > 0 && (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
              {items.map((item) => {
                const safeImg = sanitizeDisplayUrl(item.imageUrl);
                return (
                  <div
                    key={item.id}
                    className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-xl overflow-hidden flex flex-col"
                  >
                    {safeImg && (
                      <div className="h-44 bg-[var(--theme-hover-bg)] overflow-hidden">
                        <img
                          src={safeImg}
                          alt={item.title}
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-cover"
                        />
                      </div>
                    )}
                    <div className="p-5 space-y-2 flex-1 flex flex-col">
                      {item.subtitle && (
                        <div className="text-xs font-semibold text-[var(--theme-accent)]">
                          {resolveItemText(section.id, item.id, 'subtitle', item.subtitle)}
                        </div>
                      )}
                      <h3 className="text-lg font-semibold text-[var(--theme-text-primary)]">
                        {resolveItemText(section.id, item.id, 'title', item.title)}
                      </h3>
                      <p className="text-sm text-[var(--theme-text-secondary)] leading-relaxed flex-1 whitespace-pre-line">
                        <RichInlineText
                          text={resolveItemText(section.id, item.id, 'description', item.description)}
                          disableClicks={Boolean(editorHooks)}
                        />
                      </p>
                      {item.href && (
                        <button
                          type="button"
                          onClick={() => !editorHooks && navigateByHref(item.href, navigate)}
                          className="pt-2 text-xs font-semibold text-[#1D4ED8] dark:text-blue-400 inline-flex items-center gap-1 text-left"
                        >
                          <span>Learn more</span>
                          <ArrowRight className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
          {remainingEls.map((el) => (
            <EditableElementView
              key={el.id}
              pageId={page.id}
              sectionId={section.id}
              element={el}
              editorHooks={editorHooks}
              isDark={isDark}
            />
          ))}
        </div>
      );
    }

    // Generic / Custom Visual Sections: rich_content, cta_banner, media_showcase
    return (
      <div className="space-y-6">
        {section.elements.length === 0 ? (
          <div className="border-2 border-dashed border-[var(--theme-border)] rounded-xl p-10 text-center text-sm text-[var(--theme-text-secondary)]">
            Empty section — add elements from the Section Manager or Visual Editor.
          </div>
        ) : (
          section.elements.map((el) => (
            <EditableElementView
              key={el.id}
              pageId={page.id}
              sectionId={section.id}
              element={el}
              editorHooks={editorHooks}
              isDark={isDark}
            />
          ))
        )}
      </div>
    );
  };

  return (
    <div className="w-full">
      {visibleSections.map((section) => {
        const isSectionSelected = Boolean(
          editorHooks && editorHooks.selectedSectionId === section.id && !editorHooks.selectedElementId
        );
        const s = section.styles || {};
        const overlayOpacity = s.overlayOpacity ?? 0.45;

        return (
          <section
            key={section.id}
            draggable={Boolean(editorHooks)}
            onDragStart={() => editorHooks && setDraggedSectionId(section.id)}
            onDragOver={(e) => {
              if (editorHooks) e.preventDefault();
            }}
            onDrop={(e) => {
              if (!editorHooks || !draggedSectionId || draggedSectionId === section.id) return;
              e.preventDefault();
              editorHooks.onMoveSectionDrag(draggedSectionId, section.id);
              setDraggedSectionId(null);
            }}
            onClick={(e) => {
              if (!editorHooks) return;
              e.stopPropagation();
              editorHooks.onSelectSection(section.id);
            }}
            style={{
              backgroundColor: resolveCmsSectionBg(s.backgroundColor, isDark),
              paddingTop:
                section.type === 'why_choose' || section.type === 'faq'
                  ? `clamp(24px, 4.5vw, ${s.paddingTop ?? 64}px)`
                  : `clamp(${Math.round((s.paddingTop ?? 64) * 0.55)}px, 6vw, ${s.paddingTop ?? 64}px)`,
              paddingBottom:
                section.type === 'why_choose' || section.type === 'faq'
                  ? `clamp(24px, 4.5vw, ${s.paddingBottom ?? 64}px)`
                  : `clamp(${Math.round((s.paddingBottom ?? 64) * 0.55)}px, 6vw, ${s.paddingBottom ?? 64}px)`,
              borderRadius: s.borderRadius ? `${s.borderRadius}px` : undefined,
              borderColor: s.borderColor || undefined,
              borderWidth: s.borderColor ? '1px' : undefined,
              borderStyle: s.borderColor ? 'solid' : undefined,
            }}
            className={`relative transition-all ${
              !section.visible && editorHooks ? 'opacity-45' : ''
            } ${
              editorHooks
                ? isSectionSelected
                  ? 'ring-2 ring-inset ring-amber-500'
                  : 'hover:ring-1 hover:ring-inset hover:ring-amber-400/60'
                : ''
            }`}
          >
            {s.backgroundImage && (
              <>
                <img
                  src={s.backgroundImage}
                  alt=""
                  referrerPolicy="no-referrer"
                  className="absolute inset-0 w-full h-full object-cover pointer-events-none"
                />
                <div
                  className="absolute inset-0 bg-[#0F2342] pointer-events-none"
                  style={{ opacity: overlayOpacity }}
                />
              </>
            )}

            {editorHooks && editorHooks.showGuides && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-y-0 left-1/2 w-px border-l border-dashed border-amber-500/40 z-10"
              />
            )}

            {editorHooks && (
              <div className="absolute top-2 left-4 z-20 px-2.5 py-0.5 rounded bg-amber-600 text-white text-[11px] font-medium shadow-xs pointer-events-none">
                {section.name}
                {!section.visible ? ' (Hidden)' : ''}
              </div>
            )}

            <div
              className={`relative z-10 mx-auto min-w-0 break-words ${
                section.type === 'membership' ? 'px-2 sm:px-4 lg:px-6' : 'px-4 sm:px-6'
              }`}
              style={{ maxWidth: s.maxWidth || '1200px' }}
            >
              {renderSectionContent(section)}
            </div>
          </section>
        );
      })}
    </div>
  );
}
