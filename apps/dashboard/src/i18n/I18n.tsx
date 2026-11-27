// App-wide locale: Korean (default) or English. Components read explicit message objects through useI18n(); nothing
// is translated by post-processing the DOM, and server/user data is passed through as text. The choice is remembered
// in localStorage (a per-viewer convenience; every read and write is guarded) and written to <html lang>.
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { en } from './en.ts';
import { ko, type Messages } from './ko.ts';

export type Locale = 'ko' | 'en';
export const LOCALES: readonly Locale[] = ['ko', 'en'];
export const LOCALE_STORAGE_KEY = 'trackmaru.locale';

const CATALOG: Record<Locale, Messages> = { ko, en };
export const messagesFor = (locale: Locale): Messages => CATALOG[locale];

type Ctx = { locale: Locale; m: Messages; setLocale: (l: Locale) => void };
const I18nContext = createContext<Ctx>({ locale: 'ko', m: ko, setLocale: () => undefined });

function storage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

/** Stored locale, or Korean when nothing valid is stored or storage is blocked. */
export function readStoredLocale(s: Storage | null): Locale {
  try {
    const v = s?.getItem(LOCALE_STORAGE_KEY);
    return v === 'en' || v === 'ko' ? v : 'ko';
  } catch {
    return 'ko';
  }
}

export function I18nProvider({ initial, children }: { initial?: Locale; children: ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>(() => initial ?? readStoredLocale(storage()));

  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  const setLocale = useCallback((l: Locale) => {
    setLocaleState(l);
    try {
      storage()?.setItem(LOCALE_STORAGE_KEY, l);
    } catch {
      // Private mode / quota: the choice still applies for this page.
    }
  }, []);

  const value = useMemo<Ctx>(() => ({ locale, m: CATALOG[locale], setLocale }), [locale, setLocale]);
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): Ctx {
  return useContext(I18nContext);
}

/** Two toggle buttons; each language name is written in that language and marked with its lang. */
export function LocaleSwitch({ className }: { className?: string }) {
  const { locale, m, setLocale } = useI18n();
  return (
    <div role="group" aria-label={m.locale.group} className={className ? `locale-switch ${className}` : 'locale-switch'}>
      {LOCALES.map((l) => (
        <button key={l} type="button" lang={l} className="btn btn-text locale-btn" aria-pressed={locale === l} onClick={() => setLocale(l)}>
          {m.locale[l]}
        </button>
      ))}
    </div>
  );
}
