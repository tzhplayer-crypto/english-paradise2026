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
import { sanitizeDisplayUrl } from '../utils/mediaUpload';
import { LessonVideoPlayer } from './LessonVideoPlayer';
import type {
  CanvasElement,
  ElementStyles,
  MembershipPlan,
  PageSection,
  SitePage,
  SkillModule,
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
  if (!href) return;
  if (href.startsWith('http://') || href.startsWith('https://')) {
    window.open(href, '_blank', 'noopener,noreferrer');
    return;
  }
  const clean = href.replace(/^\/+/, '');
  if (!clean || clean === 'home' || clean === 'courses') return navigate({ name: 'home' });
  if (clean === 'level-test') return navigate({ name: 'level-test' });
  if (clean === 'membership') return navigate({ name: 'membership' });
  if (clean === 'about') return navigate({ name: 'about' });
  if (clean === 'contact') return navigate({ name: 'contact' });
  if (['listening', 'reading', 'speaking', 'writing', 'grammar'].includes(clean)) {
    return navigate({ name: 'module', module: clean as SkillModule });
  }
  navigate({ name: 'custom-page', slug: clean });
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
  sectionId,
  element,
  editorHooks,
  isDark,
}: {
  sectionId: string;
  element: CanvasElement;
  editorHooks?: EditorCanvasHooks;
  isDark: boolean;
}) {
  const { navigate } = useApp();
  const [editingInline, setEditingInline] = useState(false);
  const [imgError, setImgError] = useState(false);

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
            className={`inline-flex items-center justify-center gap-2 max-w-full text-center whitespace-normal sm:whitespace-nowrap shrink-0 ${getHoverClass(
              s.hoverEffect
            )}`}
          >
            <span>{element.content || 'Button'}</span>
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
                fontFamily: s.fontFamily || 'Plus Jakarta Sans',
                fontSize: `${s.fontSize ?? 18}px`,
                fontWeight: s.fontWeight || '600',
                color: resolveCmsTextColor(s.color, isDark, 'heading'),
              }}
              className="mb-2"
            >
              {element.content || 'Card Title'}
            </h3>
            {element.secondaryContent && (
              <p className="text-sm text-[var(--theme-text-secondary)] leading-relaxed">
                {element.secondaryContent}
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

  const textStyle: React.CSSProperties = {
    fontFamily: s.fontFamily || (isHeading ? 'Fraunces' : 'Plus Jakarta Sans'),
    fontSize: responsiveFontSize,
    fontWeight: s.fontWeight || (isHeading ? '600' : '400'),
    color: resolveCmsTextColor(s.color, isDark, isHeading ? 'heading' : 'body'),
    textAlign: s.textAlign || 'left',
    lineHeight: s.lineHeight ?? (isHeading ? 1.15 : 1.65),
    letterSpacing: s.letterSpacing !== undefined ? `${s.letterSpacing}em` : undefined,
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
          {element.content}
        </h2>
      ) : element.href ? (
        element.href.startsWith('http://') || element.href.startsWith('https://') ? (
          <a
            href={element.href}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => {
              if (editorHooks) {
                e.preventDefault();
                selectThis(e);
              }
            }}
            style={textStyle}
            className="inline-block underline underline-offset-4 hover:opacity-80 transition-opacity cursor-pointer"
          >
            {element.content}
          </a>
        ) : (
          <a
            href={element.href}
            onClick={(e) => {
              e.preventDefault();
              if (editorHooks) {
                selectThis(e);
                return;
              }
              navigateByHref(element.href, navigate);
            }}
            style={textStyle}
            className="inline-block underline underline-offset-4 hover:opacity-80 transition-opacity cursor-pointer"
          >
            {element.content}
          </a>
        )
      ) : (
        <p style={textStyle}>{element.content}</p>
      )}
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
    userProfile,
    hasLessonAccess,
    resolvedTheme,
    navigate,
    openPaymentModal,
  } = useApp();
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
                sectionId={section.id}
                element={kicker}
                editorHooks={editorHooks}
                isDark={isDark}
              />
            )}
            {headline && (
              <EditableElementView
                sectionId={section.id}
                element={headline}
                editorHooks={editorHooks}
                isDark={isDark}
              />
            )}
            {sub && (
              <EditableElementView
                sectionId={section.id}
                element={sub}
                editorHooks={editorHooks}
                isDark={isDark}
              />
            )}
            <div className="flex flex-wrap items-center gap-4 pt-2">
              {primaryCta && (
                <EditableElementView
                  sectionId={section.id}
                  element={primaryCta}
                  editorHooks={editorHooks}
                  isDark={isDark}
                />
              )}
              {secondaryCta && (
                <EditableElementView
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
                sectionId={section.id}
                element={titleEl}
                editorHooks={editorHooks}
                isDark={isDark}
              />
            )}
            {subEl && (
              <EditableElementView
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
                      {item.title}
                    </span>
                    {MODULE_ICONS[item.id] || (
                      <BookOpen className="w-4 h-4 text-[var(--theme-text-primary)] shrink-0" />
                    )}
                  </div>
                  <p className="text-xs text-[var(--theme-text-secondary)] leading-relaxed flex-1">
                    {item.description}
                  </p>
                  <div className="mt-4 pt-3 border-t border-[var(--theme-border)] flex items-center gap-1.5 text-xs font-semibold text-[#1D4ED8] dark:text-blue-400">
                    <span>Explore module</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </div>
                </div>
              </button>
            ))}
          </div>
          {remainingEls.map((el) => (
            <EditableElementView
              key={el.id}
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
                  sectionId={section.id}
                  element={titleEl}
                  editorHooks={editorHooks}
                  isDark={isDark}
                />
              )}
              {subEl && (
                <EditableElementView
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
              <span>Explore Skill Modules</span>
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
                sectionId={section.id}
                element={titleEl}
                editorHooks={editorHooks}
                isDark={isDark}
              />
            )}
            {subEl && (
              <EditableElementView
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
                  sectionId={section.id}
                  element={titleEl}
                  editorHooks={editorHooks}
                  isDark={isDark}
                />
              )}
              {subEl && (
                <EditableElementView
                  sectionId={section.id}
                  element={subEl}
                  editorHooks={editorHooks}
                  isDark={isDark}
                />
              )}
            </div>
            {ctaEl && (
              <EditableElementView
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
        <div className="space-y-10">
          <div className="max-w-2xl space-y-3">
            {titleEl && (
              <EditableElementView
                sectionId={section.id}
                element={titleEl}
                editorHooks={editorHooks}
                isDark={isDark}
              />
            )}
            {subEl && (
              <EditableElementView
                sectionId={section.id}
                element={subEl}
                editorHooks={editorHooks}
                isDark={isDark}
              />
            )}
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {items.map((item) => (
              <div
                key={item.id}
                className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-xl p-6 space-y-3"
              >
                <h3 className="text-lg font-semibold text-[var(--theme-text-primary)]">{item.title}</h3>
                <p className="text-sm text-[var(--theme-text-secondary)] leading-relaxed">
                  {item.description}
                </p>
              </div>
            ))}
          </div>
        </div>
      );
    }

    if (section.type === 'membership') {
      const gridClass =
        resolvedPlans.length <= 1
          ? 'max-w-xl mx-auto'
          : resolvedPlans.length === 2
            ? 'grid grid-cols-1 md:grid-cols-2 gap-6 max-w-4xl mx-auto'
            : 'grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6';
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
        <div className="space-y-10 min-w-0">
          <div className="max-w-2xl mx-auto space-y-3 text-center flex flex-col items-center">
            {titleEl && (
              <EditableElementView
                sectionId={section.id}
                element={titleEl}
                editorHooks={editorHooks}
                isDark={isDark}
              />
            )}
            {resolvedSubEl && (
              <EditableElementView
                sectionId={section.id}
                element={resolvedSubEl}
                editorHooks={editorHooks}
                isDark={isDark}
              />
            )}
          </div>

          {resolvedPlans.length === 0 ? (
            <div className="max-w-lg mx-auto p-6 rounded-xl border border-dashed border-[var(--theme-border)] text-center text-sm text-[var(--theme-text-secondary)]">
              All membership plans are currently disabled. Enable at least one plan in Admin Dashboard → Membership Settings.
            </div>
          ) : (
            <div className={`${gridClass} min-w-0 items-stretch`}>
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
                const cardPriceSubtitle = (planItem.priceSubtitle || '').trim();
                const modulesList = planItem.allowedModules || [];

                return (
                  <div
                    key={planItem.id}
                    style={{
                      backgroundColor: bg,
                      color: fg,
                      borderRadius: `${radius}px`,
                      borderColor:
                        card.borderColor ||
                        (planItem.highlighted
                          ? accent
                          : isLightCard
                            ? 'var(--theme-border)'
                            : isDark
                              ? 'var(--theme-border)'
                              : 'rgba(255,255,255,0.12)'),
                    }}
                    className={`border p-5 sm:p-7 shadow-sm flex flex-col justify-between space-y-6 min-w-0 break-words ${
                      planItem.highlighted ? 'ring-1 ring-amber-400/50 shadow-md' : ''
                    }`}
                  >
                    <div className="space-y-4 min-w-0">
                      {safeCardImage && (
                        <div className="w-full flex justify-center overflow-hidden">
                          <img
                            src={safeCardImage}
                            alt={card.imageAlt || `${planItem.name} visual`}
                            referrerPolicy="no-referrer"
                            style={{
                              width: card.imageWidth || '100%',
                              maxWidth: '100%',
                              height: `clamp(140px, 34vw, ${rawCardImgHeight}px)`,
                              objectFit: card.imageFit || 'cover',
                              objectPosition: card.imagePosition || 'center',
                              borderRadius: `${card.imageBorderRadius ?? 12}px`,
                            }}
                            className="block"
                          />
                        </div>
                      )}

                      <div className="flex flex-wrap items-center justify-between gap-2">
                        {planItem.tagline?.trim() ? (
                          <span
                            style={{ color: accent }}
                            className="text-xs font-semibold tracking-wide uppercase"
                          >
                            {planItem.tagline.trim()}
                          </span>
                        ) : (
                          <span />
                        )}
                        {isCurrentPlan ? (
                          <span className="px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-600 dark:text-emerald-300 border border-emerald-500/30 text-[11px] font-semibold">
                            Active Plan
                          </span>
                        ) : planItem.highlighted ? (
                          <span
                            style={{ color: accent }}
                            className="text-[11px] font-semibold uppercase tracking-wider"
                          >
                            Recommended
                          </span>
                        ) : null}
                      </div>

                      <div>
                        <h3 className="font-display text-xl sm:text-2xl font-semibold">
                          {planItem.name}
                        </h3>
                        {planItem.description && (
                          <p
                            className={`text-xs sm:text-sm mt-2 leading-relaxed ${
                              isLightCard
                                ? 'text-[var(--theme-text-secondary)]'
                                : 'text-slate-300'
                            }`}
                          >
                            {planItem.description}
                          </p>
                        )}
                      </div>

                      <div
                        className={`py-3.5 border-y ${
                          isLightCard ? 'border-[var(--theme-border)]' : 'border-white/15'
                        }`}
                      >
                        <div className="text-2xl sm:text-3xl font-bold font-mono-tabular">
                          {Number(planItem.priceAmount ?? 0).toLocaleString()} {planItem.currency}
                        </div>
                        {cardPriceSubtitle && (
                          <div
                            className={`mt-1 text-xs ${
                              isLightCard
                                ? 'text-[var(--theme-text-secondary)]'
                                : 'text-slate-300'
                            }`}
                          >
                            {cardPriceSubtitle}
                          </div>
                        )}
                      </div>

                      {modulesList.length > 0 && (
                        <div
                          className={`text-[11px] leading-relaxed ${
                            isLightCard
                              ? 'text-[var(--theme-text-secondary)]'
                              : 'text-slate-300'
                          }`}
                        >
                          <span className="font-semibold uppercase tracking-wider opacity-80">
                            Modules:{' '}
                          </span>
                          <span className="capitalize">{modulesList.join(', ')}</span>
                        </div>
                      )}

                      <ul className="space-y-2 text-xs sm:text-sm">
                        {planItem.features.map((feat, idx) => (
                          <li key={idx} className="flex items-start gap-2.5 leading-snug">
                            <Check className="w-4 h-4 shrink-0 mt-0.5" style={{ color: accent }} />
                            <span className="min-w-0">{feat}</span>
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
                      className="w-full min-h-[46px] py-3 px-4 rounded-xl text-sm font-semibold hover:opacity-95 transition-opacity disabled:opacity-65"
                    >
                      {isCurrentPlan
                        ? 'Current Active Plan'
                        : planItem.buttonText || `Choose ${planItem.name}`}
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          {remainingEls.map((el) => (
            <EditableElementView
              key={el.id}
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
                sectionId={section.id}
                element={titleEl}
                editorHooks={editorHooks}
                isDark={isDark}
              />
            )}
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {items.map((item) => (
              <div
                key={item.id}
                className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-xl p-6 flex flex-col justify-between space-y-5"
              >
                <p className="text-sm text-[var(--theme-text-secondary)] leading-relaxed">
                  “{item.description}”
                </p>
                <div className="pt-4 border-t border-[var(--theme-border)]">
                  <div className="text-sm font-semibold text-[var(--theme-text-primary)]">{item.title}</div>
                  <div className="text-xs text-[var(--theme-text-secondary)]">{item.subtitle}</div>
                  {item.meta && (
                    <div className="text-xs font-medium text-[var(--theme-accent)] mt-1">{item.meta}</div>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      );
    }

    if (section.type === 'faq') {
      const items = section.items || [];
      return (
        <div className="space-y-8">
          <div>
            {titleEl && (
              <EditableElementView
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
              return (
                <div key={item.id} className="py-5">
                  <button
                    type="button"
                    onClick={() => setOpenFaqId(open ? null : item.id)}
                    className="w-full flex items-center justify-between gap-4 text-left"
                  >
                    <span className="text-base font-semibold text-[var(--theme-text-primary)]">
                      {item.title}
                    </span>
                    {open ? (
                      <ChevronUp className="w-5 h-5 text-[var(--theme-text-secondary)] shrink-0" />
                    ) : (
                      <ChevronDown className="w-5 h-5 text-[var(--theme-text-secondary)] shrink-0" />
                    )}
                  </button>
                  {open && (
                    <p className="mt-3 text-sm text-[var(--theme-text-secondary)] leading-relaxed">
                      {item.description}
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
                  sectionId={section.id}
                  element={titleEl}
                  editorHooks={editorHooks}
                  isDark={isDark}
                />
              )}
              {subEl && (
                <EditableElementView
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
                        <div className="text-xs font-semibold text-[var(--theme-accent)]">{item.subtitle}</div>
                      )}
                      <h3 className="text-lg font-semibold text-[var(--theme-text-primary)]">{item.title}</h3>
                      <p className="text-sm text-[var(--theme-text-secondary)] leading-relaxed flex-1">
                        {item.description}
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
              paddingTop: `clamp(${Math.round((s.paddingTop ?? 64) * 0.55)}px, 6vw, ${s.paddingTop ?? 64}px)`,
              paddingBottom: `clamp(${Math.round((s.paddingBottom ?? 64) * 0.55)}px, 6vw, ${s.paddingBottom ?? 64}px)`,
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
              className="relative z-10 mx-auto px-4 sm:px-6 min-w-0 break-words"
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
