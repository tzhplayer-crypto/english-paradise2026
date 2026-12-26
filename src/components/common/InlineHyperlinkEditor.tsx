import React, { useMemo, useRef, useState } from 'react';
import { Eye, Link2, Unlink, X } from 'lucide-react';
import { useApp } from '../../context/AppContext';
import { RichInlineText } from '../RichInlineText';
import {
  findInlineLinkAtSelection,
  getPageDestinations,
  insertOrUpdateInlineLink,
  removeInlineLinkKeepText,
  sanitizeLinkUrl,
  type InlineLinkMatch,
} from '../../utils/pageRegistry';

interface InlineHyperlinkEditorProps {
  value: string;
  onChange: (nextValue: string) => void;
  rows?: number;
  placeholder?: string;
  textareaClassName?: string;
  disabled?: boolean;
  includeUnpublished?: boolean;
  includePortalRoutes?: boolean;
  ariaLabel?: string;
}

type LinkMode = 'page' | 'external' | 'mailto';

export function InlineHyperlinkEditor({
  value,
  onChange,
  rows = 3,
  placeholder,
  textareaClassName,
  disabled = false,
  includeUnpublished = false,
  includePortalRoutes = false,
  ariaLabel,
}: InlineHyperlinkEditorProps) {
  const { sitePages } = useApp();
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const [panelOpen, setPanelOpen] = useState(false);
  const [showPreview, setShowPreview] = useState(false);
  const [linkMode, setLinkMode] = useState<LinkMode>('page');
  const [linkLabel, setLinkLabel] = useState('');
  const [linkUrl, setLinkUrl] = useState('');
  const [linkError, setLinkError] = useState('');
  const [activeRange, setActiveRange] = useState<{ start: number; end: number }>({
    start: 0,
    end: 0,
  });
  const [editingMatch, setEditingMatch] = useState<InlineLinkMatch | null>(null);

  const destinations = useMemo(
    () =>
      getPageDestinations(sitePages, {
        includeUnpublished,
        includePortalRoutes,
      }),
    [sitePages, includeUnpublished, includePortalRoutes]
  );

  const systemOptions = destinations.filter((d) => d.kind === 'system');
  const customOptions = destinations.filter((d) => d.kind === 'custom');

  const safeValue = value || '';
  const hasLinks = safeValue.includes('](');

  const syncCursorMatch = (): {
    start: number;
    end: number;
    match: InlineLinkMatch | null;
  } => {
    const el = textareaRef.current;
    const start = el ? el.selectionStart : safeValue.length;
    const end = el ? el.selectionEnd : safeValue.length;
    return {
      start,
      end,
      match: findInlineLinkAtSelection(safeValue, start, end),
    };
  };

  const openLinkPanel = () => {
    const { start, end, match } = syncCursorMatch();
    setLinkError('');

    if (match) {
      setEditingMatch(match);
      setActiveRange({ start: match.start, end: match.end });
      setLinkLabel(match.label);
      setLinkUrl(match.href);
      if (/^mailto:/i.test(match.href)) {
        setLinkMode('mailto');
      } else if (/^https?:\/\//i.test(match.href)) {
        setLinkMode('external');
      } else {
        setLinkMode('page');
      }
    } else {
      setEditingMatch(null);
      setActiveRange({ start, end });
      setLinkLabel(safeValue.slice(start, end));
      const defaultDest = customOptions[0]?.href || systemOptions[0]?.href || '/';
      setLinkMode('page');
      setLinkUrl(defaultDest);
    }
    setPanelOpen(true);
  };

  const handleApplyLink = () => {
    const rawCandidate =
      linkMode === 'mailto' && linkUrl.trim() && !/^mailto:/i.test(linkUrl.trim())
        ? `mailto:${linkUrl.trim()}`
        : linkUrl.trim();

    const checked = sanitizeLinkUrl(rawCandidate, {
      allowExternal: true,
      allowMailto: true,
      allowHash: true,
    });
    if (!checked.valid) {
      setLinkError(checked.error);
      return;
    }

    const res = insertOrUpdateInlineLink(
      safeValue,
      editingMatch ? editingMatch.start : activeRange.start,
      editingMatch ? editingMatch.end : activeRange.end,
      linkLabel,
      checked.href
    );
    if (!res.ok) {
      setLinkError(res.error);
      return;
    }

    onChange(res.text);
    setPanelOpen(false);
    setEditingMatch(null);
    setLinkError('');

    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(res.cursorPos, res.cursorPos);
      }
    });
  };

  const handleRemoveLink = () => {
    const target = editingMatch || syncCursorMatch().match;
    if (!target) return;
    const res = removeInlineLinkKeepText(safeValue, target);
    onChange(res.text);
    setPanelOpen(false);
    setEditingMatch(null);
    setLinkError('');
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(res.cursorPos, res.cursorPos);
      }
    });
  };

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            disabled={disabled}
            onClick={openLinkPanel}
            className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold rounded-md border border-[var(--theme-border)] bg-[var(--theme-card-bg)] text-[var(--theme-text-primary)] hover:bg-[var(--theme-hover-bg)] disabled:opacity-50"
            title="Select text and insert or edit an inline hyperlink"
          >
            <Link2 className="w-3 h-3" />
            <span>Insert / Edit Link</span>
          </button>

          {hasLinks && (
            <button
              type="button"
              onClick={() => setShowPreview((p) => !p)}
              className={`inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold rounded-md border transition-colors ${
                showPreview
                  ? 'border-[#1D4ED8] bg-blue-50 dark:bg-blue-950/50 text-[#1D4ED8] dark:text-blue-300'
                  : 'border-[var(--theme-border)] bg-[var(--theme-card-bg)] text-[var(--theme-text-secondary)] hover:bg-[var(--theme-hover-bg)]'
              }`}
            >
              <Eye className="w-3 h-3" />
              <span>{showPreview ? 'Hide Preview' : 'Preview Links'}</span>
            </button>
          )}
        </div>
      </div>

      {panelOpen && (
        <div className="p-2.5 rounded-lg border border-[var(--theme-border)] bg-[var(--theme-card-bg)] shadow-sm space-y-2 text-[11px]">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-[var(--theme-text-primary)]">
              {editingMatch ? 'Edit Inline Hyperlink' : 'Insert Inline Hyperlink'}
            </span>
            <button
              type="button"
              onClick={() => {
                setPanelOpen(false);
                setLinkError('');
              }}
              aria-label="Close link editor"
              className="p-0.5 rounded text-[var(--theme-text-secondary)] hover:bg-[var(--theme-hover-bg)]"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="space-y-1">
            <label className="block font-medium text-[var(--theme-text-secondary)]">
              Display Text
            </label>
            <input
              type="text"
              value={linkLabel}
              onChange={(e) => setLinkLabel(e.target.value)}
              placeholder="e.g. Download app here"
              className="w-full px-2 py-1.5 rounded-md border border-[var(--theme-border)] bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] text-xs"
            />
          </div>

          <div className="flex gap-1">
            {(
              [
                ['page', 'Page'],
                ['external', 'External URL'],
                ['mailto', 'Email'],
              ] as const
            ).map(([mode, label]) => (
              <button
                key={mode}
                type="button"
                onClick={() => {
                  setLinkMode(mode);
                  setLinkError('');
                  if (mode === 'page') {
                    const first = customOptions[0]?.href || systemOptions[0]?.href || '/';
                    if (!destinations.some((d) => d.href === linkUrl)) setLinkUrl(first);
                  } else if (mode === 'external' && !/^https?:\/\//i.test(linkUrl)) {
                    setLinkUrl('https://');
                  } else if (mode === 'mailto' && !/^mailto:/i.test(linkUrl)) {
                    setLinkUrl('mailto:');
                  }
                }}
                className={`px-2 py-1 rounded font-semibold border transition-colors ${
                  linkMode === mode
                    ? 'bg-[var(--theme-button-bg)] text-[var(--theme-button-text)] border-[var(--theme-button-bg)]'
                    : 'border-[var(--theme-border)] text-[var(--theme-text-secondary)] hover:bg-[var(--theme-hover-bg)]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {linkMode === 'page' ? (
            <select
              value={destinations.some((d) => d.href === linkUrl) ? linkUrl : ''}
              onChange={(e) => {
                setLinkUrl(e.target.value);
                setLinkError('');
              }}
              aria-label="Hyperlink destination page"
              className="w-full px-2 py-1.5 rounded-md border border-[var(--theme-border)] bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] text-xs"
            >
              <option value="" disabled>
                Select a destination page...
              </option>
              <optgroup label="System Pages">
                {systemOptions.map((opt) => (
                  <option key={opt.id} value={opt.href}>
                    {opt.label}
                  </option>
                ))}
              </optgroup>
              {customOptions.length > 0 && (
                <optgroup label="Custom Pages">
                  {customOptions.map((opt) => (
                    <option key={opt.id} value={opt.href}>
                      {opt.label}
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
          ) : (
            <input
              type="text"
              value={linkUrl}
              onChange={(e) => {
                setLinkUrl(e.target.value);
                setLinkError('');
              }}
              placeholder={
                linkMode === 'external'
                  ? 'https://example.com'
                  : 'mailto:support@englishparadise.org'
              }
              className="w-full px-2 py-1.5 rounded-md border border-[var(--theme-border)] bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] font-mono-tabular text-xs"
            />
          )}

          {linkError && (
            <p role="alert" className="text-rose-600 dark:text-rose-400 font-medium">
              {linkError}
            </p>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <div>
              {editingMatch && (
                <button
                  type="button"
                  onClick={handleRemoveLink}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-rose-200 dark:border-rose-800 text-rose-600 dark:text-rose-400 font-semibold hover:bg-rose-50 dark:hover:bg-rose-950/40"
                >
                  <Unlink className="w-3 h-3" />
                  <span>Remove Link</span>
                </button>
              )}
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setPanelOpen(false);
                  setLinkError('');
                }}
                className="px-2.5 py-1 rounded-md border border-[var(--theme-border)] text-[var(--theme-text-secondary)] font-semibold hover:bg-[var(--theme-hover-bg)]"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleApplyLink}
                className="px-2.5 py-1 rounded-md bg-[var(--theme-button-bg)] text-[var(--theme-button-text)] font-semibold hover:opacity-90"
              >
                {editingMatch ? 'Update Link' : 'Apply Link'}
              </button>
            </div>
          </div>
        </div>
      )}

      <textarea
        ref={textareaRef}
        rows={rows}
        disabled={disabled}
        value={safeValue}
        placeholder={placeholder}
        aria-label={ariaLabel}
        onChange={(e) => onChange(e.target.value)}
        className={
          textareaClassName ||
          'w-full p-2.5 bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg text-xs'
        }
      />

      {showPreview && hasLinks && (
        <div className="p-2.5 rounded-lg border border-dashed border-[var(--theme-border)] bg-[var(--theme-hover-bg)]/50 text-xs text-[var(--theme-text-primary)] leading-relaxed whitespace-pre-wrap break-words">
          <div className="text-[10px] font-semibold uppercase tracking-wide text-[var(--theme-text-secondary)] mb-1">
            Link Preview
          </div>
          <RichInlineText text={safeValue} disableClicks />
        </div>
      )}
    </div>
  );
}
