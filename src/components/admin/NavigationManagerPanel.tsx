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
import { DestinationSelector } from '../common/DestinationSelector';
import { sanitizeLinkUrl } from '../../utils/pageRegistry';
import type { NavItemConfig } from '../../types';

export function NavigationManagerPanel({
  onToast,
}: {
  onToast: (msg: string) => void;
}) {
  const { siteSettings, saveSiteSettings, loadingPublic } = useApp();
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
    const checked = sanitizeLinkUrl(newTarget.trim() || '/', {
      allowExternal: true,
      allowMailto: true,
      allowHash: true,
    });
    if (!checked.valid) {
      setSaveError(checked.error);
      onToast(checked.error);
      return;
    }
    setSaveError('');
    const nextItem: NavItemConfig = {
      id: sanitizeId(`nav_${newLabel.toLowerCase()}_${Date.now()}`),
      label: newLabel.trim(),
      target: checked.href,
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
    setSaveError('');
    const normalized: NavItemConfig[] = [];
    for (let idx = 0; idx < nextItems.length; idx++) {
      const item = nextItems[idx];
      const checked = sanitizeLinkUrl(item.target.trim() || '/', {
        allowExternal: true,
        allowMailto: true,
        allowHash: true,
      });
      if (!checked.valid) {
        const msg = `"${item.label || 'Menu Item'}": ${checked.error}`;
        setSaveError(msg);
        onToast(msg);
        return;
      }
      normalized.push({
        ...item,
        label: item.label.trim() || 'Menu Item',
        target: checked.href,
        order: idx + 1,
      });
    }
    setSaving(true);
    try {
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
                  <DestinationSelector
                    value={item.target}
                    onChange={(nextTarget) => updateItem(item.id, { target: nextTarget })}
                    includePortalRoutes
                    includeSkillsHub
                    allowEmpty={false}
                    layout="inline"
                    placeholder="/page/download or https://..."
                    selectClassName="py-2"
                    inputClassName="py-2"
                    ariaLabel={`Destination for ${item.label}`}
                  />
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
              <DestinationSelector
                value={newTarget}
                onChange={setNewTarget}
                includePortalRoutes
                includeSkillsHub
                allowEmpty={false}
                layout="inline"
                placeholder="/page/download or https://..."
                selectClassName="py-2"
                inputClassName="py-2"
                ariaLabel="New navigation item destination"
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
