import { EN_MESSAGES, type TranslationKey } from './en';
import { CMS_EXACT_MY_MAP, MY_MESSAGES } from './my';
import type { Language, TranslationParams } from './types';

export type { Language, TranslationKey, TranslationParams };

export const LANGUAGE_STORAGE_KEY = 'ep_language_preference';
export const DEFAULT_LANGUAGE: Language = 'en';

export function isValidLanguage(value: unknown): value is Language {
  return value === 'en' || value === 'my';
}

export function readStoredLanguage(): Language {
  if (typeof window === 'undefined') return DEFAULT_LANGUAGE;
  try {
    const raw = window.localStorage.getItem(LANGUAGE_STORAGE_KEY);
    return isValidLanguage(raw) ? raw : DEFAULT_LANGUAGE;
  } catch {
    return DEFAULT_LANGUAGE;
  }
}

export function persistLanguage(lang: Language): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(LANGUAGE_STORAGE_KEY, lang);
  } catch {
    // Storage quota or privacy mode fallback
  }
}

export function applyDocumentLanguage(lang: Language): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.lang = lang;
  root.dataset.lang = lang;
  root.classList.toggle('lang-my', lang === 'my');
}

function interpolate(template: string, params?: TranslationParams): string {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (_, key: string) => {
    const val = params[key];
    return val === undefined || val === null ? `{${key}}` : String(val);
  });
}

/**
 * Translate a key into the active language with automatic English fallback
 * for any missing key.
 */
export function translate(
  lang: Language,
  key: TranslationKey | string,
  params?: TranslationParams
): string {
  const myDict = MY_MESSAGES as Record<string, string>;
  const enDict = EN_MESSAGES as Record<string, string>;
  const template =
    lang === 'my'
      ? myDict[key] ?? enDict[key] ?? key
      : enDict[key] ?? key;
  return interpolate(template, params);
}

/**
 * Safely translate exact default English CMS/seed strings at render time when Burmese is active.
 * Unknown, custom admin-edited, or English lesson content always passes through unchanged.
 */
export function translateCmsText(lang: Language, text: string | undefined | null): string {
  if (!text) return '';
  if (lang !== 'my') return text;
  const trimmed = text.trim();
  if (!trimmed) return text;
  return CMS_EXACT_MY_MAP[trimmed] ?? text;
}
