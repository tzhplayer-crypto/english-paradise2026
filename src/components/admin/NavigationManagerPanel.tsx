import React, { useEffect, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  Eye,
  EyeOff,
  Plus,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import { sanitizeId, useApp } from '../../context/AppContext';
import { DEFAULT_NAV_ITEMS } from '../../data/defaultSeed';
import type { NavItemConfig } from '../../types';

const COMMON_TARGETS = [
  { label: 'Home (/)', value: '/' },
  { label: 'Skills Hub (skills)', value: 'skills' },
  { label: 'Membership (/membership)', value: '/membership' },
  { label: 'About Us (/about)', value: '/about' },
  { label: 'Contact Us (/contact)', value: '/contact' },
  { label: 'Level Test (/level-test)', value: '/level-test' },
  { label: 'Listening (/listening)', value: '/listening' },
  { label: 'Reading (/reading)', value: '/reading' },
  { label: 'Speaking (/speaking)', value: '/speaking' },
  { label: 'Writing (/writing)', value: '/writing' },
  { label: 'Grammar (/grammar)', value: '/grammar' },
];

export function NavigationManagerPanel({
  onToast,
}: {
  onToast: (msg: string) => void;
}) {
  const { siteSettings, sitePages, saveSiteSettings, loadingPublic } = useApp();
  const [items, setItems] = useState<NavItemConfig[]>(() =>
    (siteSettings.navItems && siteSettings.navItems.length > 0
      ? siteSettings.navItems
      : DEFAULT_NAV_ITEMS
    )
      .slice()
      .sort((a, b) => a.order - b.order)
  );
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');

  const [newLabel, setNewLabel] = useState('');
  const [newTarget, setNewTarget] = useState('/');
  const [newKind, setNewKind] = useState<NavItemConfig['kind']>('link');

  useEffect(() => {
    if (dirty) return;
    const source =
      siteSettings.navItems && siteSettings.navItems.length > 0
        ? siteSettings.navItems
        : DEFAULT_NAV_ITEMS;
    setItems(source.slice().sort((a, b) => a.order - b.order));
  }, [siteSettings.navItems, dirty]);

  const customPageRoutes = sitePages
    .filter((p) => !p.isSystemPage)
    .map((p) => ({
      label: `Custom Page: ${p.title} (/page/${p.slug})`,
      value: `/page/${p.slug}`,
    }));

  const targetOptions = [...COMMON_TARGETS, ...customPageRoutes];

  const moveItem = (index: number, delta: -1 | 1) => {
    const nextIdx = index + delta;
    if (nextIdx < 0 || nextIdx >= items.length) return;
    const copy = [...items];
    const [removed] = copy.splice(index, 1);
    copy.splice(nextIdx, 0, removed);
    setDirty(true);
    setItems(copy.map((item, idx) => ({ ...item, order: idx + 1 })));
  };

  const updateItem = (id: string, patch: Partial<NavItemConfig>) => {
    setDirty(true);
    setItems((prev) => prev.map((item) => (item.id === id ? { ...item, ...patch } : item)));
  };

  const removeItem = (id: string) => {
    setDirty(true);
    setItems((prev) =>
      prev
        .filter((item) => item.id !== id)
        .map((item, idx) => ({ ...item, order: idx + 1 }))
    );
  };

  const handleAdd = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newLabel.trim()) return;
    const nextItem: NavItemConfig = {
      id: sanitizeId(`nav_${newLabel.toLowerCase()}_${Date.now()}`),
      label: newLabel.trim(),
      target: newTarget.trim() || '/',
      kind: newKind || 'link',
      visible: true,
      order: items.length + 1,
    };
    setDirty(true);
    setItems((prev) => [...prev, nextItem]);
    setNewLabel('');
    setNewTarget('/');
    setNewKind('link');
  };

  const handleSave = async (nextItems = items) => {
    if (loadingPublic && !dirty) return;
    setSaving(true);
    setSaveError('');
    try {
      const normalized = nextItems.map((item, idx) => ({
        ...item,
        label: item.label.trim() || 'Menu Item',
        target: item.target.trim() || '/',
        order: idx + 1,
      }));
      await saveSiteSettings({
        ...siteSettings,
        navItems: normalized,
      });
      setDirty(false);
      onToast('Navigation menu saved and published across the website.');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to save navigation menu.';
      setSaveError(msg);
      onToast(msg);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="bg-[var(--theme-card-bg)] border border-[var(--theme-border)] rounded-2xl p-4 sm:p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-[var(--theme-border)] pb-4">
          <div>
            <h2 className="text-lg font-semibold text-[var(--theme-text-primary)]">
              Dynamic Website Navigation Manager
            </h2>
            <p className="text-xs text-[var(--theme-text-secondary)] mt-0.5">
              Add, rename, reorder, hide, or remove header and footer menu items without touching source code.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setDirty(true);
                setItems(DEFAULT_NAV_ITEMS);
              }}
              className="px-3.5 py-2 border border-[var(--theme-border)] hover:bg-[var(--theme-hover-bg)] text-[var(--theme-text-primary)] text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 transition-colors"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Reset Default Menu</span>
            </button>
            <button
              type="button"
              disabled={saving || (loadingPublic && !dirty)}
              onClick={() => handleSave()}
              className="px-4 py-2 bg-[var(--theme-button-bg)] hover:opacity-90 text-[var(--theme-button-text)] text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 disabled:opacity-60 transition-opacity"
            >
              <Check className="w-3.5 h-3.5" />
              <span>{saving ? 'Saving...' : 'Save Navigation Menu'}</span>
            </button>
          </div>
        </div>

        {saveError && (
          <div className="p-3 rounded-lg bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-xs text-rose-800 dark:text-rose-200">
            {saveError}
          </div>
        )}

        <div className="space-y-3">
          {items.map((item, idx) => (
            <div
              key={item.id}
              className={`p-3.5 sm:p-4 rounded-xl border transition-colors ${
                item.visible
                  ? 'border-[var(--theme-border)] bg-[var(--theme-card-bg)]'
                  : 'border-[var(--theme-border)] bg-[var(--theme-hover-bg)] opacity-75'
              }`}
            >
              <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
                <div className="md:col-span-3">
                  <label className="block text-[11px] font-semibold text-[var(--theme-text-secondary)] mb-1">
                    Menu Label
                  </label>
                  <input
                    type="text"
                    value={item.label}
                    onChange={(e) => updateItem(item.id, { label: e.target.value })}
                    className="w-full px-3 py-2 text-xs font-semibold text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg bg-[var(--theme-input-bg)]"
                  />
                </div>

                <div className="md:col-span-4">
                  <label className="block text-[11px] font-semibold text-[var(--theme-text-secondary)] mb-1">
                    Target Page / URL
                  </label>
                  <div className="flex flex-col sm:flex-row gap-1.5">
                    <select
                      value={
                        targetOptions.some((opt) => opt.value === item.target)
                          ? item.target
                          : '__custom__'
                      }
                      onChange={(e) => {
                        if (e.target.value !== '__custom__') {
                          updateItem(item.id, { target: e.target.value });
                        }
                      }}
                      className="px-2.5 py-2 text-xs text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg bg-[var(--theme-input-bg)] min-w-0 sm:w-1/2"
                    >
                      {targetOptions.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                      <option value="__custom__">Custom URL / Slug</option>
                    </select>
                    <input
                      type="text"
                      value={item.target}
                      onChange={(e) => updateItem(item.id, { target: e.target.value })}
                      placeholder="/about or https://..."
                      className="px-2.5 py-2 text-xs font-mono-tabular text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg bg-[var(--theme-input-bg)] min-w-0 sm:w-1/2"
                    />
                  </div>
                </div>

                <div className="md:col-span-2">
                  <label className="block text-[11px] font-semibold text-[var(--theme-text-secondary)] mb-1">
                    Menu Behavior
                  </label>
                  <select
                    value={item.kind || 'link'}
                    onChange={(e) =>
                      updateItem(item.id, {
                        kind: e.target.value as NavItemConfig['kind'],
                      })
                    }
                    className="w-full px-2.5 py-2 text-xs text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg bg-[var(--theme-input-bg)]"
                  >
                    <option value="link">Standard Link</option>
                    <option value="skills_dropdown">Skills Dropdown</option>
                    <option value="about_dropdown">About + Custom Pages</option>
                  </select>
                </div>

                <div className="md:col-span-3 flex flex-wrap items-center justify-end gap-1.5">
                  <button
                    type="button"
                    onClick={() => updateItem(item.id, { visible: !item.visible })}
                    title={item.visible ? 'Hide from navbar' : 'Show in navbar'}
                    className={`px-2.5 py-2 text-xs font-semibold rounded-lg border inline-flex items-center gap-1 ${
                      item.visible
                        ? 'border-emerald-200 dark:border-emerald-800/70 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300'
                        : 'border-[var(--theme-border)] bg-[var(--theme-card-bg)] text-[var(--theme-text-secondary)]'
                    }`}
                  >
                    {item.visible ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                    <span>{item.visible ? 'Shown' : 'Hidden'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={idx === 0}
                    onClick={() => moveItem(idx, -1)}
                    aria-label="Move navigation item up"
                    className="p-2 border border-[var(--theme-border)] rounded-lg text-[var(--theme-text-secondary)] hover:bg-[var(--theme-hover-bg)] disabled:opacity-40"
                  >
                    <ArrowUp className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={idx === items.length - 1}
                    onClick={() => moveItem(idx, 1)}
                    aria-label="Move navigation item down"
                    className="p-2 border border-[var(--theme-border)] rounded-lg text-[var(--theme-text-secondary)] hover:bg-[var(--theme-hover-bg)] disabled:opacity-40"
                  >
                    <ArrowDown className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => removeItem(item.id)}
                    aria-label="Delete navigation item"
                    className="p-2 border border-rose-200 dark:border-rose-800/70 rounded-lg text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>

        {/* Add New Navigation Item */}
        <form
          onSubmit={handleAdd}
          className="p-4 rounded-xl bg-[var(--theme-page-bg)] border border-dashed border-[var(--theme-border)] space-y-3"
        >
          <div className="text-xs font-semibold text-[var(--theme-text-primary)]">Add New Navigation Item</div>
          <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
            <div className="sm:col-span-3">
              <label className="block text-[11px] font-semibold text-[var(--theme-text-secondary)] mb-1">
                Label
              </label>
              <input
                type="text"
                required
                placeholder="e.g. Level Test or Resources"
                value={newLabel}
                onChange={(e) => setNewLabel(e.target.value)}
                className="w-full px-3 py-2 text-xs text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg bg-[var(--theme-input-bg)]"
              />
            </div>
            <div className="sm:col-span-4">
              <label className="block text-[11px] font-semibold text-[var(--theme-text-secondary)] mb-1">
                Destination Route or URL
              </label>
              <input
                type="text"
                required
                placeholder="/level-test or /page/my-page or https://..."
                value={newTarget}
                onChange={(e) => setNewTarget(e.target.value)}
                className="w-full px-3 py-2 text-xs text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg bg-[var(--theme-input-bg)]"
              />
            </div>
            <div className="sm:col-span-3">
              <label className="block text-[11px] font-semibold text-[var(--theme-text-secondary)] mb-1">
                Type
              </label>
              <select
                value={newKind}
                onChange={(e) => setNewKind(e.target.value as NavItemConfig['kind'])}
                className="w-full px-3 py-2 text-xs text-[var(--theme-text-primary)] border border-[var(--theme-border)] rounded-lg bg-[var(--theme-input-bg)]"
              >
                <option value="link">Standard Link</option>
                <option value="skills_dropdown">Skills Dropdown</option>
                <option value="about_dropdown">About + Custom Pages</option>
              </select>
            </div>
            <div className="sm:col-span-2">
              <button
                type="submit"
                className="w-full py-2 px-3 bg-[var(--theme-button-bg)] hover:opacity-90 text-[var(--theme-button-text)] text-xs font-semibold rounded-lg inline-flex items-center justify-center gap-1.5 transition-opacity"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add Item</span>
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
