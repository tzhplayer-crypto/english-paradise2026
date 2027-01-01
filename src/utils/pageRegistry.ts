import { isBurmeseCmsDoc } from '../i18n/burmeseCms';
import type { AppRoute, SitePage, SkillModule } from '../types';

export interface PageDestinationOption {
  id: string;
  label: string;
  title: string;
  href: string;
  slug: string;
  kind: 'system' | 'custom';
  isPublished: boolean;
  description?: string;
}

export interface InlineTextSegment {
  type: 'text' | 'link';
  text: string;
  href?: string;
  kind?: 'internal' | 'external' | 'mailto' | 'hash';
  rawStart: number;
  rawEnd: number;
}

export interface InlineLinkMatch {
  label: string;
  href: string;
  start: number;
  end: number;
}

export const SKILL_MODULES: readonly SkillModule[] = [
  'listening',
  'reading',
  'speaking',
  'writing',
  'grammar',
] as const;

export const SYSTEM_PAGE_DESTINATIONS: readonly PageDestinationOption[] = [
  { id: 'sys_home', label: 'Home (/)', title: 'Home', href: '/', slug: '', kind: 'system', isPublished: true },
  { id: 'sys_listening', label: 'Listening (/listening)', title: 'Listening', href: '/listening', slug: 'listening', kind: 'system', isPublished: true },
  { id: 'sys_reading', label: 'Reading (/reading)', title: 'Reading', href: '/reading', slug: 'reading', kind: 'system', isPublished: true },
  { id: 'sys_speaking', label: 'Speaking (/speaking)', title: 'Speaking', href: '/speaking', slug: 'speaking', kind: 'system', isPublished: true },
  { id: 'sys_writing', label: 'Writing (/writing)', title: 'Writing', href: '/writing', slug: 'writing', kind: 'system', isPublished: true },
  { id: 'sys_grammar', label: 'Grammar (/grammar)', title: 'Grammar', href: '/grammar', slug: 'grammar', kind: 'system', isPublished: true },
  { id: 'sys_level_test', label: 'Level Test (/level-test)', title: 'Level Test', href: '/level-test', slug: 'level-test', kind: 'system', isPublished: true },
  { id: 'sys_membership', label: 'Membership (/membership)', title: 'Membership', href: '/membership', slug: 'membership', kind: 'system', isPublished: true },
  { id: 'sys_about', label: 'About Us (/about)', title: 'About Us', href: '/about', slug: 'about', kind: 'system', isPublished: true },
  { id: 'sys_contact', label: 'Contact Us (/contact)', title: 'Contact Us', href: '/contact', slug: 'contact', kind: 'system', isPublished: true },
] as const;

export const PORTAL_DESTINATIONS: readonly PageDestinationOption[] = [
  { id: 'sys_portal', label: 'Student Portal (/portal)', title: 'Student Portal', href: '/portal', slug: 'portal', kind: 'system', isPublished: true },
  { id: 'sys_portal_notifications', label: 'Student Notifications (/portal/notifications)', title: 'Student Notifications', href: '/portal/notifications', slug: 'portal/notifications', kind: 'system', isPublished: true },
  { id: 'sys_portal_progress', label: 'Student Progress (/portal/progress)', title: 'Student Progress', href: '/portal/progress', slug: 'portal/progress', kind: 'system', isPublished: true },
  { id: 'sys_portal_saved', label: 'Saved Lessons (/portal/saved)', title: 'Saved Lessons', href: '/portal/saved', slug: 'portal/saved', kind: 'system', isPublished: true },
  { id: 'sys_portal_profile', label: 'Student Profile (/portal/profile)', title: 'Student Profile', href: '/portal/profile', slug: 'portal/profile', kind: 'system', isPublished: true },
] as const;

export const RESERVED_SYSTEM_SLUGS = new Set([
  'home',
  'courses',
  'skills',
  'listening',
  'reading',
  'speaking',
  'writing',
  'grammar',
  'level-test',
  'membership',
  'about',
  'contact',
  'portal',
  'admin',
  'editor',
  'page',
  'api',
  'burmese-cms',
  '__burmese_cms__',
]);

const UNSAFE_PROTOCOL_RE = /^(?:javascript|vbscript|data|file|blob|filesystem|about):/i;
const SIMPLE_MAILTO_RE = /^[^\s@/?#]+@[^\s@/?#]+\.[^\s@/?#]+$/;
const CONTROL_CHARS_RE = /[\u0000-\u001F\u007F]/;

export function normalizeCustomPageSlug(raw: string): string {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/^\/+/, '')
    .replace(/^page\//i, '')
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 100);
}

export function buildCustomPageHref(slug: string): string {
  const clean = normalizeCustomPageSlug(slug);
  return clean ? `/page/${clean}` : '/';
}

export function isPublicCustomPage(page: SitePage | null | undefined): page is SitePage {
  if (!page || page.isSystemPage || isBurmeseCmsDoc(page)) return false;
  return Boolean(page.isPublished) && Boolean(normalizeCustomPageSlug(page.slug));
}

export function validateCustomPageSlug(
  rawInput: string,
  sitePages: readonly SitePage[],
  options?: { excludePageId?: string; fallbackTitle?: string }
): { ok: true; slug: string } | { ok: false; error: string } {
  const candidate = normalizeCustomPageSlug(rawInput || options?.fallbackTitle || '');
  if (!candidate) {
    return { ok: false, error: 'Please enter a valid page slug using letters, numbers, or hyphens.' };
  }
  if (RESERVED_SYSTEM_SLUGS.has(candidate)) {
    return {
      ok: false,
      error: `"${candidate}" is reserved for a system route. Please choose a different slug.`,
    };
  }
  const duplicate = sitePages.find((p) => {
    if (isBurmeseCmsDoc(p)) return false;
    if (options?.excludePageId && p.id === options.excludePageId) return false;
    return normalizeCustomPageSlug(p.slug) === candidate;
  });
  if (duplicate) {
    return {
      ok: false,
      error: `Another page ("${duplicate.title}") already uses the route /page/${candidate}.`,
    };
  }
  return { ok: true, slug: candidate };
}

/**
 * Unified dynamic page destination registry used by every dropdown selector,
 * navigation manager, push notification preset list, and inline hyperlink editor.
 */
export function getPageDestinations(
  sitePages: readonly SitePage[] | undefined | null,
  options?: {
    includeUnpublished?: boolean;
    includePortalRoutes?: boolean;
    includeSkillsHub?: boolean;
  }
): PageDestinationOption[] {
  const includeUnpublished = options?.includeUnpublished ?? false;
  const includePortalRoutes = options?.includePortalRoutes ?? false;
  const includeSkillsHub = options?.includeSkillsHub ?? false;

  const seenHrefs = new Set<string>();
  const results: PageDestinationOption[] = [];

  const pushUnique = (opt: PageDestinationOption) => {
    const key = opt.href.trim().toLowerCase();
    if (!key || seenHrefs.has(key)) return;
    seenHrefs.add(key);
    results.push(opt);
  };

  for (const sys of SYSTEM_PAGE_DESTINATIONS) {
    pushUnique(sys);
    if (includeSkillsHub && sys.id === 'sys_home') {
      pushUnique({
        id: 'sys_skills_hub',
        label: 'Skills Hub (skills)',
        title: 'Skills Hub',
        href: 'skills',
        slug: 'skills',
        kind: 'system',
        isPublished: true,
      });
    }
  }

  if (includePortalRoutes) {
    for (const p of PORTAL_DESTINATIONS) {
      pushUnique(p);
    }
  }

  const customPages = (sitePages || [])
    .filter((p) => p && !p.isSystemPage && !isBurmeseCmsDoc(p))
    .filter((p) => includeUnpublished || p.isPublished !== false)
    .slice()
    .sort((a, b) => (a.title || a.slug).localeCompare(b.title || b.slug));

  for (const page of customPages) {
    const slug = normalizeCustomPageSlug(page.slug);
    if (!slug) continue;
    const href = buildCustomPageHref(slug);
    const title = (page.title || slug).trim();
    const isPublished = page.isPublished !== false;
    pushUnique({
      id: page.id,
      title,
      slug,
      href,
      kind: 'custom',
      isPublished,
      description: page.description,
      label: isPublished ? `${title} (${href})` : `${title} (${href}) — Draft`,
    });
  }

  return results;
}

/**
 * Validates and normalizes any user-entered hyperlink or button destination URL.
 * Blocks unsafe protocols (javascript:, data:, vbscript:, file:, blob:) and protocol-relative URLs.
 */
export function sanitizeLinkUrl(
  rawUrl: string | undefined | null,
  options?: { allowMailto?: boolean; allowHash?: boolean; allowExternal?: boolean }
):
  | { valid: true; href: string; kind: 'internal' | 'external' | 'mailto' | 'hash' }
  | { valid: false; error: string } {
  const allowMailto = options?.allowMailto ?? true;
  const allowHash = options?.allowHash ?? true;
  const allowExternal = options?.allowExternal ?? true;

  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) {
    return { valid: false, error: 'Destination URL is required.' };
  }
  if (CONTROL_CHARS_RE.test(trimmed)) {
    return { valid: false, error: 'URL contains invalid control characters.' };
  }
  if (trimmed.includes('\\')) {
    return { valid: false, error: 'URL cannot contain backslashes.' };
  }
  if (UNSAFE_PROTOCOL_RE.test(trimmed.replace(/\s+/g, ''))) {
    return { valid: false, error: 'Unsafe URL protocol is blocked for security reasons.' };
  }

  // Hash anchor
  if (trimmed.startsWith('#')) {
    if (!allowHash) {
      return { valid: false, error: 'Section anchor links are not allowed here.' };
    }
    if (trimmed.length < 2) {
      return { valid: false, error: 'Section anchor cannot be empty.' };
    }
    return { valid: true, href: trimmed, kind: 'hash' };
  }

  // Mailto link
  if (/^mailto:/i.test(trimmed)) {
    if (!allowMailto) {
      return { valid: false, error: 'Email links are not allowed here.' };
    }
    const afterScheme = trimmed.slice(7);
    const emailPart = afterScheme.split('?')[0].trim();
    if (!emailPart || !SIMPLE_MAILTO_RE.test(emailPart)) {
      return { valid: false, error: 'Please enter a valid email address (e.g. mailto:info@example.com).' };
    }
    return { valid: true, href: `mailto:${afterScheme.trim()}`, kind: 'mailto' };
  }

  // Protocol-relative URLs (//evil.com) are unsafe / ambiguous
  if (trimmed.startsWith('//')) {
    return { valid: false, error: 'Use a full https:// URL or a single leading / for internal pages.' };
  }

  // Explicit external http(s) URL
  if (/^https?:\/\//i.test(trimmed)) {
    if (!allowExternal) {
      return { valid: false, error: 'External URLs are not allowed here. Use a relative path starting with /.' };
    }
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        return { valid: false, error: 'Only https:// and http:// external links are allowed.' };
      }
      if (!parsed.hostname || !parsed.hostname.includes('.')) {
        return { valid: false, error: 'Please enter a valid external URL including domain name.' };
      }
      return { valid: true, href: parsed.toString(), kind: 'external' };
    } catch {
      return { valid: false, error: 'Please enter a valid external URL (e.g. https://example.com).' };
    }
  }

  // Reject any other explicit unknown scheme (e.g., ftp:, tel: unless wanted, custom:)
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
    return { valid: false, error: 'Unsupported URL protocol. Use /, https://, or mailto:.' };
  }

  // Special nav alias preserved for backward compatibility
  if (trimmed.toLowerCase() === 'skills') {
    return { valid: true, href: 'skills', kind: 'internal' };
  }

  // Bare email address entered? Keep strict — require mailto: prefix unless clearly relative path
  const normalizedPath = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  // Strip duplicate trailing slash except for root '/'
  const cleanPath =
    normalizedPath.length > 1 ? normalizedPath.replace(/\/+$/, '') : normalizedPath;

  // Normalize shorthand `page/download` -> `/page/download`
  const customMatch = cleanPath.match(/^\/page\/([^?#]+)(.*)$/i);
  if (customMatch) {
    const slug = normalizeCustomPageSlug(customMatch[1]);
    if (!slug) {
      return { valid: false, error: 'Invalid custom page route.' };
    }
    return { valid: true, href: `/page/${slug}${customMatch[2] || ''}`, kind: 'internal' };
  }

  return { valid: true, href: cleanPath, kind: 'internal' };
}

export type ResolvedHrefTarget =
  | { type: 'external'; href: string }
  | { type: 'mailto'; href: string }
  | { type: 'hash'; href: string }
  | { type: 'internal'; href: string; route: AppRoute }
  | { type: 'invalid'; error: string };

/**
 * Shared route resolver for buttons, navbar links, footer links, push clicks,
 * and inline text hyperlinks. Always validates URLs before returning a target.
 */
export function resolveHrefToRoute(rawHref: string | undefined | null): ResolvedHrefTarget {
  const checked = sanitizeLinkUrl(rawHref, {
    allowExternal: true,
    allowMailto: true,
    allowHash: true,
  });
  if (!checked.valid) {
    return { type: 'invalid', error: checked.error };
  }
  if (checked.kind === 'external') return { type: 'external', href: checked.href };
  if (checked.kind === 'mailto') return { type: 'mailto', href: checked.href };
  if (checked.kind === 'hash') return { type: 'hash', href: checked.href };

  const clean = checked.href.replace(/^\/+/, '').split(/[?#]/)[0];
  if (!clean || clean === 'home' || clean === 'courses' || clean === 'skills') {
    return { type: 'internal', href: clean === 'skills' ? 'skills' : '/', route: { name: 'home' } };
  }
  if (clean === 'level-test') {
    return { type: 'internal', href: '/level-test', route: { name: 'level-test' } };
  }
  if (clean === 'membership') {
    return { type: 'internal', href: '/membership', route: { name: 'membership' } };
  }
  if (clean === 'about') {
    return { type: 'internal', href: '/about', route: { name: 'about' } };
  }
  if (clean === 'contact') {
    return { type: 'internal', href: '/contact', route: { name: 'contact' } };
  }
  if (clean === 'portal' || clean.startsWith('portal/')) {
    const sub = clean.split('/')[1];
    const validTab =
      sub === 'progress' ||
      sub === 'writing' ||
      sub === 'saved' ||
      sub === 'notifications' ||
      sub === 'profile'
        ? sub
        : undefined;
    return {
      type: 'internal',
      href: validTab ? `/portal/${validTab}` : '/portal',
      route: { name: 'portal', tab: validTab },
    };
  }
  if (clean === 'admin' || clean.startsWith('admin/')) {
    const sub = clean.split('/')[1];
    return {
      type: 'internal',
      href: sub ? `/admin/${sub}` : '/admin',
      route: { name: 'admin', tab: sub || undefined },
    };
  }
  if (clean === 'editor' || clean.startsWith('editor/')) {
    const pageId = clean.split('/')[1];
    return {
      type: 'internal',
      href: pageId ? `/editor/${pageId}` : '/editor',
      route: { name: 'editor', pageId: pageId || undefined },
    };
  }
  const [first, second] = clean.split('/').filter(Boolean);
  if (first && SKILL_MODULES.includes(first as SkillModule)) {
    return {
      type: 'internal',
      href: second ? `/${first}/${second}` : `/${first}`,
      route: { name: 'module', module: first as SkillModule, lessonId: second || undefined },
    };
  }
  if (first === 'page' && second) {
    const slug = normalizeCustomPageSlug(second);
    return {
      type: 'internal',
      href: `/page/${slug}`,
      route: { name: 'custom-page', slug },
    };
  }
  const fallbackSlug = normalizeCustomPageSlug(clean);
  return {
    type: 'internal',
    href: `/page/${fallbackSlug}`,
    route: { name: 'custom-page', slug: fallbackSlug },
  };
}

/**
 * Matches markdown-style inline hyperlinks: [Link Text](destination)
 * Preserves spaces, Unicode (including Burmese script), newlines, and parentheses
 * inside the URL is intentionally avoided for clean strict parsing.
 */
const INLINE_LINK_RE = /\[([^\]\n]+)\]\(((?:[^()\s]+|\([^()\s]*\))+)\)/g;

export function parseInlineLinks(input: string | undefined | null): InlineTextSegment[] {
  const text = String(input ?? '');
  if (!text) return [];
  if (!text.includes('[') || !text.includes('](')) {
    return [{ type: 'text', text, rawStart: 0, rawEnd: text.length }];
  }

  const segments: InlineTextSegment[] = [];
  let lastIndex = 0;
  INLINE_LINK_RE.lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = INLINE_LINK_RE.exec(text)) !== null) {
    const fullMatch = match[0];
    const label = match[1];
    const rawHref = match[2];
    const start = match.index;
    const end = start + fullMatch.length;

    if (start > lastIndex) {
      segments.push({
        type: 'text',
        text: text.slice(lastIndex, start),
        rawStart: lastIndex,
        rawEnd: start,
      });
    }

    const checked = sanitizeLinkUrl(rawHref, {
      allowExternal: true,
      allowMailto: true,
      allowHash: true,
    });

    if (checked.valid) {
      segments.push({
        type: 'link',
        text: label,
        href: checked.href,
        kind: checked.kind,
        rawStart: start,
        rawEnd: end,
      });
    } else {
      // Never render unsafe URLs as links — fall back to harmless plain text label
      segments.push({
        type: 'text',
        text: label,
        rawStart: start,
        rawEnd: end,
      });
    }

    lastIndex = end;
  }

  if (lastIndex < text.length) {
    segments.push({
      type: 'text',
      text: text.slice(lastIndex),
      rawStart: lastIndex,
      rawEnd: text.length,
    });
  }

  return segments;
}

export function stripInlineLinksToPlainText(input: string | undefined | null): string {
  const segments = parseInlineLinks(input);
  return segments.map((s) => s.text).join('');
}

export function findInlineLinkAtSelection(
  text: string,
  selectionStart: number,
  selectionEnd: number
): InlineLinkMatch | null {
  if (!text) return null;
  INLINE_LINK_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = INLINE_LINK_RE.exec(text)) !== null) {
    const start = match.index;
    const end = start + match[0].length;
    const overlaps =
      (selectionStart >= start && selectionStart <= end) ||
      (selectionEnd >= start && selectionEnd <= end) ||
      (selectionStart <= start && selectionEnd >= end);
    if (overlaps) {
      return { label: match[1], href: match[2], start, end };
    }
  }
  return null;
}

export function insertOrUpdateInlineLink(
  text: string,
  replaceStart: number,
  replaceEnd: number,
  label: string,
  rawUrl: string
): { ok: true; text: string; cursorPos: number; href: string } | { ok: false; error: string } {
  const cleanLabel = label.replace(/[\r\n\]]/g, '').trim();
  if (!cleanLabel) {
    return { ok: false, error: 'Please enter the link text to display.' };
  }
  const checked = sanitizeLinkUrl(rawUrl, {
    allowExternal: true,
    allowMailto: true,
    allowHash: true,
  });
  if (!checked.valid) {
    return { ok: false, error: checked.error };
  }
  const safeStart = Math.max(0, Math.min(text.length, replaceStart));
  const safeEnd = Math.max(safeStart, Math.min(text.length, replaceEnd));
  const token = `[${cleanLabel}](${checked.href})`;
  const nextText = text.slice(0, safeStart) + token + text.slice(safeEnd);
  return {
    ok: true,
    text: nextText,
    cursorPos: safeStart + token.length,
    href: checked.href,
  };
}

export function removeInlineLinkKeepText(
  text: string,
  match: InlineLinkMatch
): { text: string; cursorPos: number } {
  const nextText = text.slice(0, match.start) + match.label + text.slice(match.end);
  return { text: nextText, cursorPos: match.start + match.label.length };
}
