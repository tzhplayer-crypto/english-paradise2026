import type {
  BurmeseContactOverride,
  BurmeseContentStore,
  BurmeseElementOverride,
  BurmeseItemOverride,
  BurmeseModuleOverride,
  BurmesePlanOverride,
  SitePage,
  SkillModule,
} from '../types';

/**
 * Dedicated Firestore document ID inside the existing `sitePages` collection.
 *
 * Why this architecture:
 * - Strictly separates Burmese CMS content from English `sitePages/*`, `membershipPlans/*`,
 *   and `siteSettings/global` documents so editing one language NEVER overwrites the other.
 * - Reuses the existing `sitePages` Firestore collection and security rules (`isAdmin()` write,
 *   public read for `isPublished: true`) without requiring rule weakening or schema migration.
 * - Marked `isSystemPage: true` and filtered out of public/custom page lists and visual editors.
 */
export const BURMESE_CMS_DOC_ID = 'ep_content_my';
export const BURMESE_CMS_SLUG = 'ep-content-my';

const MYANMAR_SCRIPT_RE = /[\u1000-\u109F\uAA60-\uAA7F\uA9E0-\uA9FF]/;

export function containsMyanmarScript(text: string | undefined | null): boolean {
  if (!text) return false;
  return MYANMAR_SCRIPT_RE.test(text);
}

export function isBurmeseCmsDoc(page: { id?: string; slug?: string } | null | undefined): boolean {
  if (!page) return false;
  return page.id === BURMESE_CMS_DOC_ID || page.slug === BURMESE_CMS_SLUG;
}

export function createEmptyBurmeseStore(): BurmeseContentStore {
  return {
    pages: {},
    membershipPlans: {},
    modules: {},
    contact: {},
    settings: { navLabels: {} },
  };
}

function cleanStr(val: unknown): string | undefined {
  if (typeof val !== 'string') return undefined;
  return val;
}

function cleanStringRecord(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === 'string' && v.trim().length > 0) {
      out[k] = v;
    }
  }
  return out;
}

export function parseBurmeseCmsDoc(page: SitePage | null | undefined): BurmeseContentStore {
  const empty = createEmptyBurmeseStore();
  if (!page || !Array.isArray(page.sections)) return empty;

  const findPayload = (sectionId: string): Record<string, unknown> | null => {
    const found = page.sections.find((s) => s && s.id === sectionId) as unknown as
      | { payload?: unknown; items?: { id: string; description?: string; meta?: string }[] }
      | undefined;
    if (!found) return null;
    if (found.payload && typeof found.payload === 'object' && !Array.isArray(found.payload)) {
      return found.payload as Record<string, unknown>;
    }
    // Safe fallback if stored as JSON string in items[0].description
    const jsonText = found.items?.[0]?.description;
    if (typeof jsonText === 'string' && jsonText.trim().startsWith('{')) {
      try {
        const parsed = JSON.parse(jsonText);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return parsed as Record<string, unknown>;
        }
      } catch {
        return null;
      }
    }
    return null;
  };

  const pagesPayload = findPayload('my_pages');
  if (pagesPayload) {
    for (const [pageId, rawPage] of Object.entries(pagesPayload)) {
      if (!rawPage || typeof rawPage !== 'object') continue;
      const p = rawPage as Record<string, unknown>;
      const sectionsOut: Record<
        string,
        { elements?: Record<string, BurmeseElementOverride>; items?: Record<string, BurmeseItemOverride> }
      > = {};
      if (p.sections && typeof p.sections === 'object') {
        for (const [secId, rawSec] of Object.entries(p.sections as Record<string, unknown>)) {
          if (!rawSec || typeof rawSec !== 'object') continue;
          const s = rawSec as Record<string, unknown>;
          const elements: Record<string, BurmeseElementOverride> = {};
          const items: Record<string, BurmeseItemOverride> = {};
          if (s.elements && typeof s.elements === 'object') {
            for (const [elId, rawEl] of Object.entries(s.elements as Record<string, unknown>)) {
              if (!rawEl || typeof rawEl !== 'object') continue;
              const e = rawEl as Record<string, unknown>;
              const entry: BurmeseElementOverride = {};
              if (cleanStr(e.content)?.trim()) entry.content = e.content as string;
              if (cleanStr(e.secondaryContent)?.trim()) entry.secondaryContent = e.secondaryContent as string;
              if (cleanStr(e.alt)?.trim()) entry.alt = e.alt as string;
              if (Object.keys(entry).length > 0) elements[elId] = entry;
            }
          }
          if (s.items && typeof s.items === 'object') {
            for (const [itemId, rawItem] of Object.entries(s.items as Record<string, unknown>)) {
              if (!rawItem || typeof rawItem !== 'object') continue;
              const it = rawItem as Record<string, unknown>;
              const entry: BurmeseItemOverride = {};
              if (cleanStr(it.title)?.trim()) entry.title = it.title as string;
              if (cleanStr(it.subtitle)?.trim()) entry.subtitle = it.subtitle as string;
              if (cleanStr(it.description)?.trim()) entry.description = it.description as string;
              if (cleanStr(it.meta)?.trim()) entry.meta = it.meta as string;
              if (Object.keys(entry).length > 0) items[itemId] = entry;
            }
          }
          if (Object.keys(elements).length > 0 || Object.keys(items).length > 0) {
            sectionsOut[secId] = {
              ...(Object.keys(elements).length > 0 ? { elements } : {}),
              ...(Object.keys(items).length > 0 ? { items } : {}),
            };
          }
        }
      }
      empty.pages[pageId] = {
        ...(cleanStr(p.title)?.trim() ? { title: p.title as string } : {}),
        ...(cleanStr(p.description)?.trim() ? { description: p.description as string } : {}),
        sections: sectionsOut,
      };
    }
  }

  const plansPayload = findPayload('my_plans');
  if (plansPayload) {
    for (const [planId, rawPlan] of Object.entries(plansPayload)) {
      if (!rawPlan || typeof rawPlan !== 'object') continue;
      const pl = rawPlan as Record<string, unknown>;
      const entry: BurmesePlanOverride = {};
      if (cleanStr(pl.name)?.trim()) entry.name = pl.name as string;
      if (cleanStr(pl.tagline)?.trim()) entry.tagline = pl.tagline as string;
      if (cleanStr(pl.description)?.trim()) entry.description = pl.description as string;
      if (cleanStr(pl.billingLabel)?.trim()) entry.billingLabel = pl.billingLabel as string;
      if (cleanStr(pl.priceSubtitle)?.trim()) entry.priceSubtitle = pl.priceSubtitle as string;
      if (cleanStr(pl.summaryHeader)?.trim()) entry.summaryHeader = pl.summaryHeader as string;
      if (cleanStr(pl.durationLabel)?.trim()) entry.durationLabel = pl.durationLabel as string;
      if (cleanStr(pl.buttonText)?.trim()) entry.buttonText = pl.buttonText as string;
      if (Array.isArray(pl.features)) {
        const cleaned = pl.features
          .map((f) => (typeof f === 'string' ? f.trim() : ''))
          .filter(Boolean);
        if (cleaned.length > 0) entry.features = cleaned;
      }
      if (Object.keys(entry).length > 0) {
        empty.membershipPlans[planId] = entry;
      }
    }
  }

  const modulesPayload = findPayload('my_modules');
  if (modulesPayload) {
    const allowed: SkillModule[] = ['listening', 'reading', 'speaking', 'writing', 'grammar'];
    for (const mod of allowed) {
      const rawMod = modulesPayload[mod];
      if (!rawMod || typeof rawMod !== 'object') continue;
      const m = rawMod as Record<string, unknown>;
      const entry: BurmeseModuleOverride = {};
      if (cleanStr(m.title)?.trim()) entry.title = m.title as string;
      if (cleanStr(m.subtitle)?.trim()) entry.subtitle = m.subtitle as string;
      if (Object.keys(entry).length > 0) empty.modules[mod] = entry;
    }
  }

  const contactPayload = findPayload('my_contact');
  if (contactPayload) {
    const c: BurmeseContactOverride = {};
    if (cleanStr(contactPayload.kicker)?.trim()) c.kicker = contactPayload.kicker as string;
    if (cleanStr(contactPayload.title)?.trim()) c.title = contactPayload.title as string;
    if (cleanStr(contactPayload.subtitle)?.trim()) c.subtitle = contactPayload.subtitle as string;
    if (cleanStr(contactPayload.officeAddress)?.trim()) c.officeAddress = contactPayload.officeAddress as string;
    if (cleanStr(contactPayload.receivedTitle)?.trim()) c.receivedTitle = contactPayload.receivedTitle as string;
    if (cleanStr(contactPayload.receivedDesc)?.trim()) c.receivedDesc = contactPayload.receivedDesc as string;
    empty.contact = c;
  }

  const settingsPayload = findPayload('my_settings');
  if (settingsPayload) {
    empty.settings = {
      ...(cleanStr(settingsPayload.footerSummary)?.trim()
        ? { footerSummary: settingsPayload.footerSummary as string }
        : {}),
      navLabels: cleanStringRecord(settingsPayload.navLabels),
    };
  }

  empty.updatedAt = typeof page.updatedAt === 'string' ? page.updatedAt : undefined;
  empty.updatedBy = page.updatedBy;
  return empty;
}

/**
 * Serializes the separate Burmese CMS content store into a `SitePage`-shaped Firestore document
 * that passes `isValidSitePage(data)` in `firestore.rules` without modifying security rules.
 */
export function serializeBurmeseStoreToSitePage(
  store: BurmeseContentStore,
  updatedBy: string
): SitePage {
  const wrap = (id: string, name: string, payload: unknown) => ({
    id,
    type: 'rich_content' as const,
    name,
    visible: false,
    styles: {},
    elements: [],
    items: [
      {
        id: `${id}_json`,
        title: name,
        description: JSON.stringify(payload),
      },
    ],
  });

  return {
    id: BURMESE_CMS_DOC_ID,
    slug: BURMESE_CMS_SLUG,
    title: 'Myanmar Website Content',
    description: 'Separate administrator-managed Burmese Unicode CMS content store.',
    isPublished: true,
    isSystemPage: true,
    updatedBy: (updatedBy || 'admin').slice(0, 128),
    sections: [
      wrap('my_pages', 'Pages (MY)', store.pages || {}),
      wrap('my_plans', 'Membership Plans (MY)', store.membershipPlans || {}),
      wrap('my_modules', 'Skill Modules (MY)', store.modules || {}),
      wrap('my_contact', 'Contact Page (MY)', store.contact || {}),
      wrap('my_settings', 'Navigation & Footer (MY)', store.settings || { navLabels: {} }),
    ],
  };
}

export function getBurmeseElementText(
  store: BurmeseContentStore | undefined,
  pageId: string | undefined,
  sectionId: string | undefined,
  elementId: string | undefined,
  field: keyof BurmeseElementOverride = 'content'
): string | undefined {
  if (!store || !pageId || !sectionId || !elementId) return undefined;
  const val = store.pages?.[pageId]?.sections?.[sectionId]?.elements?.[elementId]?.[field];
  return typeof val === 'string' && val.trim().length > 0 ? val : undefined;
}

export function getBurmeseItemText(
  store: BurmeseContentStore | undefined,
  pageId: string | undefined,
  sectionId: string | undefined,
  itemId: string | undefined,
  field: keyof BurmeseItemOverride
): string | undefined {
  if (!store || !pageId || !sectionId || !itemId) return undefined;
  const val = store.pages?.[pageId]?.sections?.[sectionId]?.items?.[itemId]?.[field];
  return typeof val === 'string' && val.trim().length > 0 ? val : undefined;
}

export function getBurmesePlanText(
  store: BurmeseContentStore | undefined,
  planId: string | undefined,
  field: Exclude<keyof BurmesePlanOverride, 'features'>
): string | undefined {
  if (!store || !planId) return undefined;
  const val = store.membershipPlans?.[planId]?.[field];
  return typeof val === 'string' && val.trim().length > 0 ? val : undefined;
}

export function getBurmesePlanFeatures(
  store: BurmeseContentStore | undefined,
  planId: string | undefined
): string[] | undefined {
  if (!store || !planId) return undefined;
  const list = store.membershipPlans?.[planId]?.features;
  if (!Array.isArray(list)) return undefined;
  const cleaned = list.map((f) => f.trim()).filter(Boolean);
  return cleaned.length > 0 ? cleaned : undefined;
}

export function getBurmeseModuleText(
  store: BurmeseContentStore | undefined,
  module: SkillModule,
  field: keyof BurmeseModuleOverride
): string | undefined {
  if (!store) return undefined;
  const val = store.modules?.[module]?.[field];
  return typeof val === 'string' && val.trim().length > 0 ? val : undefined;
}

export function getBurmeseNavLabel(
  store: BurmeseContentStore | undefined,
  navId: string | undefined
): string | undefined {
  if (!store || !navId) return undefined;
  const val = store.settings?.navLabels?.[navId];
  return typeof val === 'string' && val.trim().length > 0 ? val : undefined;
}

export function getBurmeseFooterSummary(store: BurmeseContentStore | undefined): string | undefined {
  const val = store?.settings?.footerSummary;
  return typeof val === 'string' && val.trim().length > 0 ? val : undefined;
}

export function getBurmeseContactField(
  store: BurmeseContentStore | undefined,
  field: keyof BurmeseContactOverride
): string | undefined {
  const val = store?.contact?.[field];
  return typeof val === 'string' && val.trim().length > 0 ? val : undefined;
}
