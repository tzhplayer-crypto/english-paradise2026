import React, { useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  Eye,
  FileText,
  FileUp,
  Link2,
  Loader2,
  RotateCcw,
  Unlink,
  X,
} from 'lucide-react';
import { useApp } from '../../context/AppContext';
import { RichInlineText } from '../RichInlineText';
import {
  formatFileSize,
  MAX_PDF_UPLOAD_BYTES,
  suggestPdfDisplayLabel,
  uploadPublicPdfAsset,
  validatePdfFile,
  validatePdfMagicBytes,
} from '../../utils/mediaUpload';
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
type PanelMode = 'link' | 'pdf';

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
  const pdfInputRef = useRef<HTMLInputElement | null>(null);

  const [panelOpen, setPanelOpen] = useState(false);
  const [panelMode, setPanelMode] = useState<PanelMode>('link');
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

  // Built-in PDF upload state
  const [pdfFile, setPdfFile] = useState<File | null>(null);
  const [pdfLabel, setPdfLabel] = useState('');
  const [pdfError, setPdfError] = useState('');
  const [pdfUploading, setPdfUploading] = useState(false);
  const [pdfProgress, setPdfProgress] = useState(0);
  const [pdfSuccessNotice, setPdfSuccessNotice] = useState('');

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

  const closePanel = () => {
    if (pdfUploading) return;
    setPanelOpen(false);
    setLinkError('');
    setPdfError('');
  };

  const openLinkPanel = () => {
    const { start, end, match } = syncCursorMatch();
    setLinkError('');
    setPdfError('');
    setPdfSuccessNotice('');
    setPanelMode('link');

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

  const openPdfPanel = () => {
    const { start, end, match } = syncCursorMatch();
    setLinkError('');
    setPdfError('');
    setPdfSuccessNotice('');
    setPanelMode('pdf');
    setPdfProgress(0);

    if (match) {
      setEditingMatch(match);
      setActiveRange({ start: match.start, end: match.end });
      setPdfLabel(match.label);
    } else {
      setEditingMatch(null);
      setActiveRange({ start, end });
      setPdfLabel(safeValue.slice(start, end));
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
    setPdfError('');
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(res.cursorPos, res.cursorPos);
      }
    });
  };

  const handleSelectPdfFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const picked = e.target.files?.[0] || null;
    // Reset input value so choosing the same file again triggers onChange
    e.target.value = '';
    setPdfError('');
    setPdfSuccessNotice('');
    setPdfProgress(0);

    if (!picked) {
      return;
    }

    try {
      validatePdfFile(picked);
      await validatePdfMagicBytes(picked);
      setPdfFile(picked);
      setPdfLabel((prev) => (prev.trim() ? prev : suggestPdfDisplayLabel(picked.name)));
    } catch (err) {
      setPdfFile(null);
      setPdfError(err instanceof Error ? err.message : 'Please select a valid PDF file.');
    }
  };

  const handleUploadAndInsertPdf = async () => {
    if (pdfUploading) return;
    if (!pdfFile) {
      setPdfError('Please select a PDF file to upload.');
      return;
    }

    const labelToUse = (pdfLabel.trim() || suggestPdfDisplayLabel(pdfFile.name))
      .replace(/[\r\n\]]/g, '')
      .trim();
    if (!labelToUse) {
      setPdfError('Please enter clickable display text for the PDF link.');
      return;
    }

    setPdfError('');
    setPdfSuccessNotice('');
    setPdfUploading(true);
    setPdfProgress(1);

    try {
      const uploaded = await uploadPublicPdfAsset(pdfFile, (pct) => setPdfProgress(pct));
      const replaceStart = editingMatch ? editingMatch.start : activeRange.start;
      const replaceEnd = editingMatch ? editingMatch.end : activeRange.end;

      const res = insertOrUpdateInlineLink(
        safeValue,
        replaceStart,
        replaceEnd,
        labelToUse,
        uploaded.url
      );
      if (!res.ok) {
        setPdfError(res.error);
        setPdfUploading(false);
        return;
      }

      onChange(res.text);
      setPdfFile(null);
      setPdfLabel('');
      setPdfProgress(100);
      setEditingMatch(null);
      setPanelOpen(false);
      setShowPreview(true);
      setPdfSuccessNotice(`PDF link "${labelToUse}" inserted.`);

      requestAnimationFrame(() => {
        const el = textareaRef.current;
        if (el) {
          el.focus();
          el.setSelectionRange(res.cursorPos, res.cursorPos);
        }
      });
    } catch (err) {
      setPdfError(err instanceof Error ? err.message : 'PDF upload failed. Please try again.');
    } finally {
      setPdfUploading(false);
    }
  };

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            disabled={disabled || pdfUploading}
            onClick={openLinkPanel}
            className={`inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold rounded-md border transition-colors disabled:opacity-50 ${
              panelOpen && panelMode === 'link'
                ? 'border-[#1D4ED8] bg-blue-50 dark:bg-blue-950/50 text-[#1D4ED8] dark:text-blue-300'
                : 'border-[var(--theme-border)] bg-[var(--theme-card-bg)] text-[var(--theme-text-primary)] hover:bg-[var(--theme-hover-bg)]'
            }`}
            title="Select text and insert or edit an inline hyperlink"
          >
            <Link2 className="w-3 h-3 shrink-0" />
            <span>Insert / Edit Link</span>
          </button>

          <button
            type="button"
            disabled={disabled || pdfUploading}
            onClick={openPdfPanel}
            className={`inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold rounded-md border transition-colors disabled:opacity-50 ${
              panelOpen && panelMode === 'pdf'
                ? 'border-[#1D4ED8] bg-blue-50 dark:bg-blue-950/50 text-[#1D4ED8] dark:text-blue-300'
                : 'border-[var(--theme-border)] bg-[var(--theme-card-bg)] text-[var(--theme-text-primary)] hover:bg-[var(--theme-hover-bg)]'
            }`}
            title="Upload a PDF document and insert a clickable download link"
          >
            <FileUp className="w-3 h-3 shrink-0" />
            <span>Upload PDF</span>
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
              <Eye className="w-3 h-3 shrink-0" />
              <span>{showPreview ? 'Hide Preview' : 'Preview Links'}</span>
            </button>
          )}
        </div>
      </div>

      {pdfSuccessNotice && !panelOpen && (
        <div
          role="status"
          className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md border border-emerald-200 dark:border-emerald-800/70 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 text-[11px]"
        >
          <span className="inline-flex items-center gap-1.5 min-w-0 truncate">
            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">{pdfSuccessNotice}</span>
          </span>
          <button
            type="button"
            onClick={() => setPdfSuccessNotice('')}
            aria-label="Dismiss notice"
            className="p-0.5 rounded hover:bg-emerald-100 dark:hover:bg-emerald-900/50"
          >
            <X className="w-3 h-3" />
          </button>
        </div>
      )}

      {panelOpen && (
        <div className="p-2.5 rounded-lg border border-[var(--theme-border)] bg-[var(--theme-card-bg)] shadow-sm space-y-2.5 text-[11px]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <span className="font-semibold text-[var(--theme-text-primary)]">
                {panelMode === 'pdf'
                  ? editingMatch
                    ? 'Replace Link with PDF'
                    : 'Upload PDF & Insert Link'
                  : editingMatch
                    ? 'Edit Inline Hyperlink'
                    : 'Insert Inline Hyperlink'}
              </span>
            </div>
            <button
              type="button"
              disabled={pdfUploading}
              onClick={closePanel}
              aria-label="Close link editor"
              className="p-0.5 rounded text-[var(--theme-text-secondary)] hover:bg-[var(--theme-hover-bg)] disabled:opacity-40"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          {panelMode === 'link' ? (
            <>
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

              <div className="flex flex-wrap gap-1">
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
                    onClick={closePanel}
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
            </>
          ) : (
            <>
              <div className="space-y-1">
                <label className="block font-medium text-[var(--theme-text-secondary)]">
                  Display Text
                </label>
                <input
                  type="text"
                  disabled={pdfUploading}
                  value={pdfLabel}
                  onChange={(e) => setPdfLabel(e.target.value)}
                  placeholder="e.g. Download iOS Installation Guide"
                  className="w-full px-2 py-1.5 rounded-md border border-[var(--theme-border)] bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] text-xs disabled:opacity-60"
                />
              </div>

              <div className="space-y-1">
                <label className="block font-medium text-[var(--theme-text-secondary)]">
                  PDF File (max {formatFileSize(MAX_PDF_UPLOAD_BYTES)})
                </label>
                <input
                  ref={pdfInputRef}
                  type="file"
                  accept="application/pdf,.pdf"
                  disabled={pdfUploading}
                  onChange={handleSelectPdfFile}
                  aria-label="Choose PDF file"
                  className="sr-only"
                />
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={pdfUploading}
                    onClick={() => pdfInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-[var(--theme-border)] bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] font-semibold hover:bg-[var(--theme-hover-bg)] disabled:opacity-50"
                  >
                    <FileUp className="w-3.5 h-3.5 shrink-0" />
                    <span>{pdfFile ? 'Change PDF' : 'Choose PDF'}</span>
                  </button>

                  {pdfFile ? (
                    <div className="flex items-center gap-1.5 min-w-0 max-w-full px-2 py-1 rounded-md bg-[var(--theme-hover-bg)] text-[var(--theme-text-primary)]">
                      <FileText className="w-3.5 h-3.5 shrink-0 text-[#1D4ED8] dark:text-blue-400" />
                      <span className="truncate font-medium max-w-[180px] sm:max-w-[260px]">
                        {pdfFile.name}
                      </span>
                      <span className="text-[10px] text-[var(--theme-text-secondary)] shrink-0">
                        ({formatFileSize(pdfFile.size)})
                      </span>
                      {!pdfUploading && (
                        <button
                          type="button"
                          onClick={() => {
                            setPdfFile(null);
                            setPdfError('');
                            setPdfProgress(0);
                          }}
                          aria-label="Clear selected PDF"
                          className="p-0.5 rounded hover:bg-[var(--theme-card-bg)] text-[var(--theme-text-secondary)]"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  ) : (
                    <span className="text-[var(--theme-text-secondary)]">
                      Select a .pdf document from your device.
                    </span>
                  )}
                </div>
              </div>

              {pdfUploading && (
                <div className="space-y-1" role="status" aria-live="polite">
                  <div className="flex items-center justify-between text-[10px] font-medium text-[var(--theme-text-secondary)]">
                    <span className="inline-flex items-center gap-1">
                      <Loader2 className="w-3 h-3 animate-spin" />
                      Uploading PDF...
                    </span>
                    <span className="font-mono-tabular">{pdfProgress}%</span>
                  </div>
                  <div className="w-full h-1.5 rounded-full bg-[var(--theme-hover-bg)] overflow-hidden">
                    <div
                      className="h-full bg-[#1D4ED8] dark:bg-blue-500 transition-all duration-150"
                      style={{ width: `${Math.max(4, Math.min(100, pdfProgress))}%` }}
                    />
                  </div>
                </div>
              )}

              {pdfError && (
                <div
                  role="alert"
                  className="p-2 rounded-md border border-rose-200 dark:border-rose-800/80 bg-rose-50 dark:bg-rose-950/40 text-rose-600 dark:text-rose-400 font-medium break-words"
                >
                  {pdfError}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <div>
                  {editingMatch && !pdfUploading && (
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
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    disabled={pdfUploading}
                    onClick={closePanel}
                    className="px-2.5 py-1 rounded-md border border-[var(--theme-border)] text-[var(--theme-text-secondary)] font-semibold hover:bg-[var(--theme-hover-bg)] disabled:opacity-40"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={pdfUploading || !pdfFile}
                    onClick={handleUploadAndInsertPdf}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-[var(--theme-button-bg)] text-[var(--theme-button-text)] font-semibold hover:opacity-90 disabled:opacity-50"
                  >
                    {pdfUploading ? (
                      <>
                        <Loader2 className="w-3 h-3 animate-spin" />
                        <span>Uploading...</span>
                      </>
                    ) : pdfError && pdfFile ? (
                      <>
                        <RotateCcw className="w-3 h-3" />
                        <span>Retry Upload</span>
                      </>
                    ) : (
                      <>
                        <FileUp className="w-3 h-3" />
                        <span>{editingMatch ? 'Upload & Replace Link' : 'Upload & Insert Link'}</span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            </>
          )}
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
