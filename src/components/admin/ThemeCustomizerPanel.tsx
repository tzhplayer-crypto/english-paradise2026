import React, { useEffect, useState } from 'react';
import { Check, Moon, Palette, RotateCcw, Sun, Monitor } from 'lucide-react';
import { useApp } from '../../context/AppContext';
import {
  DEFAULT_DARK_PALETTE,
  DEFAULT_LIGHT_PALETTE,
  DEFAULT_THEME_CONFIG,
} from '../../data/defaultSeed';
import type { ResolvedTheme, SiteThemeConfig, ThemeMode, ThemePalette } from '../../types';

const PALETTE_FIELDS: { key: keyof ThemePalette; label: string; hint: string }[] = [
  { key: 'pageBg', label: 'Page Background', hint: 'Main viewport canvas background' },
  { key: 'cardBg', label: 'Card & Surface Background', hint: 'Cards, modals, and panels' },
  { key: 'navBg', label: 'Header & Navbar Background', hint: 'Top navigation bar background' },
  { key: 'textPrimary', label: 'Primary Heading & Body Text', hint: 'High-contrast main ink' },
  { key: 'textSecondary', label: 'Muted & Secondary Text', hint: 'Subtitles, captions, and metadata' },
  { key: 'borderColor', label: 'Border & Hairline Color', hint: 'Dividers, outlines, and card edges' },
  { key: 'accentColor', label: 'Accent & Highlight Color', hint: 'Eyebrow labels and highlights' },
  { key: 'buttonBg', label: 'Primary Button Background', hint: 'Main action buttons' },
  { key: 'buttonText', label: 'Primary Button Text', hint: 'Text inside primary buttons' },
  { key: 'inputBg', label: 'Form Input Background', hint: 'Inputs, selects, and textareas' },
  { key: 'hoverBg', label: 'Hover & Subtle Surface', hint: 'Secondary badges and hover states' },
];

export function ThemeCustomizerPanel({
  onToast,
  compact = false,
}: {
  onToast?: (msg: string) => void;
  compact?: boolean;
}) {
  const { siteSettings, saveSiteSettings, resolvedTheme, setThemePreference, themeConfig } =
    useApp();

  const [draft, setDraft] = useState<SiteThemeConfig>(() => ({
    defaultTheme: themeConfig?.defaultTheme || DEFAULT_THEME_CONFIG.defaultTheme,
    allowUserThemeSwitch: themeConfig?.allowUserThemeSwitch ?? true,
    light: { ...DEFAULT_LIGHT_PALETTE, ...(themeConfig?.light || {}) },
    dark: { ...DEFAULT_DARK_PALETTE, ...(themeConfig?.dark || {}) },
  }));
  const [editingMode, setEditingMode] = useState<ResolvedTheme>(resolvedTheme);
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');

  useEffect(() => {
    setDraft({
      defaultTheme: themeConfig?.defaultTheme || DEFAULT_THEME_CONFIG.defaultTheme,
      allowUserThemeSwitch: themeConfig?.allowUserThemeSwitch ?? true,
      light: { ...DEFAULT_LIGHT_PALETTE, ...(themeConfig?.light || {}) },
      dark: { ...DEFAULT_DARK_PALETTE, ...(themeConfig?.dark || {}) },
    });
  }, [themeConfig]);

  const activePalette = draft[editingMode];

  const updatePaletteField = (key: keyof ThemePalette, value: string) => {
    setDraft((prev) => ({
      ...prev,
      [editingMode]: {
        ...prev[editingMode],
        [key]: value,
      },
    }));
  };

  const handleResetMode = (mode: ResolvedTheme) => {
    const base = mode === 'dark' ? DEFAULT_DARK_PALETTE : DEFAULT_LIGHT_PALETTE;
    setDraft((prev) => ({
      ...prev,
      [mode]: { ...base },
    }));
    const msg = `Reset ${mode === 'dark' ? 'Dark Mode' : 'Light Mode'} colors to defaults. Click Save Theme Settings to publish.`;
    setStatusMsg(msg);
    onToast?.(msg);
  };

  const handleSave = async () => {
    setSaving(true);
    setStatusMsg('');
    try {
      await saveSiteSettings({
        ...siteSettings,
        themeConfig: draft,
      });
      const msg = 'Theme configuration saved and applied live.';
      setStatusMsg(msg);
      onToast?.(msg);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to save theme configuration.';
      setStatusMsg(msg);
      onToast?.(msg);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className={`bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl ${
        compact ? 'p-3.5 space-y-4' : 'p-4 sm:p-6 space-y-6'
      }`}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Palette className="w-4 h-4 text-[var(--theme-accent)] shrink-0" />
            <h2
              className={`${
                compact ? 'text-sm' : 'text-lg'
              } font-semibold text-[var(--theme-text-primary)]`}
            >
              Light & Dark Theme Customizer
            </h2>
          </div>
          <p className="text-xs text-[var(--theme-text-secondary)] leading-relaxed">
            Configure the default theme for first-time visitors, toggle user switching, and customize both Light and Dark color palettes independently.
          </p>
        </div>

        <button
          type="button"
          onClick={() => setThemePreference(resolvedTheme === 'dark' ? 'light' : 'dark')}
          className="px-3 py-1.5 rounded-lg border border-[var(--theme-border)] bg-[var(--theme-hover-bg)] text-[var(--theme-text-primary)] text-xs font-semibold inline-flex items-center gap-1.5 hover:opacity-90 shrink-0"
        >
          {resolvedTheme === 'dark' ? (
            <>
              <Sun className="w-3.5 h-3.5 text-amber-400" />
              <span>Preview Light</span>
            </>
          ) : (
            <>
              <Moon className="w-3.5 h-3.5" />
              <span>Preview Dark</span>
            </>
          )}
        </button>
      </div>

      {/* Default Visitor Mode + Allow Toggle */}
      <div className="p-3.5 rounded-xl bg-[var(--theme-page-bg)] border border-[var(--theme-border)] space-y-3">
        <div className="space-y-1.5">
          <label className="block text-xs font-semibold text-[var(--theme-text-primary)]">
            Default Theme for First-Time Visitors
          </label>
          <div className={`grid ${compact ? 'grid-cols-3 gap-1.5' : 'grid-cols-1 sm:grid-cols-3 gap-2'}`}>
            {(
              [
                { id: 'light', label: 'Light Mode', icon: <Sun className="w-3.5 h-3.5" /> },
                { id: 'dark', label: 'Dark Mode', icon: <Moon className="w-3.5 h-3.5" /> },
                { id: 'system', label: 'System Default', icon: <Monitor className="w-3.5 h-3.5" /> },
              ] as { id: ThemeMode; label: string; icon: React.ReactNode }[]
            ).map((opt) => {
              const active = draft.defaultTheme === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setDraft((prev) => ({ ...prev, defaultTheme: opt.id }))}
                  className={`min-h-[38px] px-2.5 py-2 rounded-lg border text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors ${
                    active
                      ? 'bg-[var(--theme-button-bg)] text-[var(--theme-button-text)] border-[var(--theme-button-bg)]'
                      : 'bg-[var(--theme-card-bg)] text-[var(--theme-text-primary)] border-[var(--theme-border)] hover:bg-[var(--theme-hover-bg)]'
                  }`}
                >
                  {opt.icon}
                  <span className="truncate">{opt.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        <label className="flex items-start gap-2.5 pt-2 border-t border-[var(--theme-border)] text-xs text-[var(--theme-text-primary)] cursor-pointer">
          <input
            type="checkbox"
            checked={draft.allowUserThemeSwitch}
            onChange={(e) =>
              setDraft((prev) => ({ ...prev, allowUserThemeSwitch: e.target.checked }))
            }
            className="mt-0.5 rounded"
          />
          <span>
            <span className="font-semibold block">Allow visitors & students to switch theme in header</span>
            <span className="text-[11px] text-[var(--theme-text-secondary)]">
              When disabled, the header theme switcher is hidden and everyone uses your chosen default theme.
            </span>
          </span>
        </label>
      </div>

      {/* Palette Editor Tabs */}
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex p-1 rounded-xl bg-[var(--theme-hover-bg)] border border-[var(--theme-border)]">
            <button
              type="button"
              onClick={() => setEditingMode('light')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition-colors ${
                editingMode === 'light'
                  ? 'bg-[var(--theme-card-bg)] text-[var(--theme-text-primary)] shadow-xs'
                  : 'text-[var(--theme-text-secondary)] hover:text-[var(--theme-text-primary)]'
              }`}
            >
              <Sun className="w-3.5 h-3.5" />
              <span>Light Mode Colors</span>
            </button>
            <button
              type="button"
              onClick={() => setEditingMode('dark')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition-colors ${
                editingMode === 'dark'
                  ? 'bg-[var(--theme-card-bg)] text-[var(--theme-text-primary)] shadow-xs'
                  : 'text-[var(--theme-text-secondary)] hover:text-[var(--theme-text-primary)]'
              }`}
            >
              <Moon className="w-3.5 h-3.5" />
              <span>Dark Mode Colors</span>
            </button>
          </div>

          <button
            type="button"
            onClick={() => handleResetMode(editingMode)}
            className="px-2.5 py-1.5 rounded-lg border border-[var(--theme-border)] text-[11px] font-semibold text-[var(--theme-text-secondary)] hover:text-[var(--theme-text-primary)] hover:bg-[var(--theme-hover-bg)] inline-flex items-center gap-1"
          >
            <RotateCcw className="w-3 h-3" />
            <span>Reset {editingMode === 'dark' ? 'Dark' : 'Light'}</span>
          </button>
        </div>

        {/* Live Mini Preview of Draft Palette */}
        <div
          style={{
            backgroundColor: activePalette.pageBg,
            borderColor: activePalette.borderColor,
            color: activePalette.textPrimary,
          }}
          className="rounded-xl border overflow-hidden"
        >
          <div
            style={{
              backgroundColor: activePalette.navBg,
              borderColor: activePalette.borderColor,
            }}
            className="px-3.5 py-2 border-b flex items-center justify-between text-[11px] font-semibold"
          >
            <span style={{ color: activePalette.textPrimary }}>English Paradise Preview</span>
            <span
              style={{
                backgroundColor: activePalette.hoverBg,
                color: activePalette.textSecondary,
              }}
              className="px-2 py-0.5 rounded"
            >
              {editingMode === 'dark' ? 'Night Palette' : 'Day Palette'}
            </span>
          </div>
          <div className="p-3.5">
            <div
              style={{
                backgroundColor: activePalette.cardBg,
                borderColor: activePalette.borderColor,
              }}
              className="rounded-lg border p-3.5 space-y-2.5"
            >
              <div
                style={{ color: activePalette.accentColor }}
                className="text-[10px] font-semibold uppercase tracking-wider"
              >
                Featured Lesson Card
              </div>
              <div
                style={{ color: activePalette.textPrimary }}
                className="text-sm font-semibold font-display"
              >
                Mastering English Fluency
              </div>
              <p style={{ color: activePalette.textSecondary }} className="text-xs leading-snug">
                Contrast check for headings, captions, borders, form fields, and CTA buttons.
              </p>
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <span
                  style={{
                    backgroundColor: activePalette.inputBg,
                    borderColor: activePalette.borderColor,
                    color: activePalette.textSecondary,
                  }}
                  className="flex-1 min-w-[110px] px-2.5 py-1.5 rounded border text-[11px]"
                >
                  Sample input field
                </span>
                <span
                  style={{
                    backgroundColor: activePalette.buttonBg,
                    color: activePalette.buttonText,
                  }}
                  className="px-3 py-1.5 rounded text-[11px] font-semibold"
                >
                  Primary CTA
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* Color Pickers Grid */}
        <div className={`grid ${compact ? 'grid-cols-1 gap-2.5' : 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3'}`}>
          {PALETTE_FIELDS.map((field) => {
            const val = activePalette[field.key];
            return (
              <div
                key={field.key}
                className="p-2.5 rounded-xl bg-[var(--theme-page-bg)] border border-[var(--theme-border)] space-y-1.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-[var(--theme-text-primary)] truncate">
                      {field.label}
                    </div>
                    {!compact && (
                      <div className="text-[11px] text-[var(--theme-text-secondary)] truncate">
                        {field.hint}
                      </div>
                    )}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="color"
                    aria-label={`${editingMode} ${field.label}`}
                    value={/^#[0-9A-Fa-f]{6}$/.test(val) ? val : '#0F2342'}
                    onChange={(e) => updatePaletteField(field.key, e.target.value)}
                    className="w-9 h-8 rounded border border-[var(--theme-border)] bg-transparent cursor-pointer shrink-0"
                  />
                  <input
                    type="text"
                    value={val}
                    onChange={(e) => updatePaletteField(field.key, e.target.value)}
                    className="w-full px-2.5 py-1.5 text-xs border border-[var(--theme-border)] rounded-lg bg-[var(--theme-input-bg)] text-[var(--theme-text-primary)] font-mono-tabular"
                  />
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {statusMsg && (
        <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/70 text-xs text-emerald-900 dark:text-emerald-200">
          {statusMsg}
        </div>
      )}

      <div className="flex justify-end pt-2 border-t border-[var(--theme-border)]">
        <button
          type="button"
          disabled={saving}
          onClick={handleSave}
          className="min-h-[40px] px-5 py-2 bg-[var(--theme-button-bg)] hover:opacity-90 text-[var(--theme-button-text)] text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 disabled:opacity-60"
        >
          <Check className="w-3.5 h-3.5" />
          <span>{saving ? 'Saving Theme...' : 'Save Theme Settings'}</span>
        </button>
      </div>
    </div>
  );
}
