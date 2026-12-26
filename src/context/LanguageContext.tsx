import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import {
  applyDocumentLanguage,
  persistLanguage,
  readStoredLanguage,
  translate,
  translateCmsText,
  isValidLanguage,
  LANGUAGE_STORAGE_KEY,
  type Language,
  type TranslationKey,
  type TranslationParams,
} from '../i18n';

interface LanguageContextValue {
  language: Language;
  setLanguage: (lang: Language) => void;
  toggleLanguage: () => void;
  t: (key: TranslationKey | string, params?: TranslationParams) => string;
  translateCms: (text: string | undefined | null) => string;
}

const LanguageContext = createContext<LanguageContextValue | null>(null);

export function LanguageProvider({ children }: { children: React.ReactNode }) {
  const [language, setLanguageState] = useState<Language>(() => {
    const initial = readStoredLanguage();
    applyDocumentLanguage(initial);
    return initial;
  });

  const setLanguage = useCallback((next: Language) => {
    setLanguageState(next);
    persistLanguage(next);
    applyDocumentLanguage(next);
  }, []);

  const toggleLanguage = useCallback(() => {
    setLanguageState((prev) => {
      const next: Language = prev === 'en' ? 'my' : 'en';
      persistLanguage(next);
      applyDocumentLanguage(next);
      return next;
    });
  }, []);

  useEffect(() => {
    applyDocumentLanguage(language);
  }, [language]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleStorage = (event: StorageEvent) => {
      if (event.key !== LANGUAGE_STORAGE_KEY) return;
      if (isValidLanguage(event.newValue)) {
        setLanguageState(event.newValue);
        applyDocumentLanguage(event.newValue);
      }
    };
    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, []);

  const t = useCallback(
    (key: TranslationKey | string, params?: TranslationParams) => translate(language, key, params),
    [language]
  );

  const translateCms = useCallback(
    (text: string | undefined | null) => translateCmsText(language, text),
    [language]
  );

  const value = useMemo<LanguageContextValue>(
    () => ({
      language,
      setLanguage,
      toggleLanguage,
      t,
      translateCms,
    }),
    [language, setLanguage, toggleLanguage, t, translateCms]
  );

  return <LanguageContext.Provider value={value}>{children}</LanguageContext.Provider>;
}

export function useLanguage(): LanguageContextValue {
  const ctx = useContext(LanguageContext);
  if (!ctx) {
    throw new Error('useLanguage must be used within a LanguageProvider');
  }
  return ctx;
}
