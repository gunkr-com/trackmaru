// Admin catalog access for the ancillary screens. The catalog follows the app locale from useI18n() (core provider,
// read only here). Messages kept in component state are stored as resolvers (Said) and resolved at render time, so a
// status, validation or error message shown before a locale switch re-renders in the new language.
import { Fragment } from 'react';
import { changeErrorMessage, errorMessage } from '../ui/States.tsx';
import { adminEn } from './admin-en.ts';
import { adminKo, type AdminMessages, type Part } from './admin-ko.ts';
import { useI18n, type Locale } from './I18n.tsx';
import type { Messages } from './ko.ts';

const ADMIN: Record<Locale, AdminMessages> = { ko: adminKo, en: adminEn };
export const adminMessagesFor = (locale: Locale): AdminMessages => ADMIN[locale];

/** Active locale with the admin catalog (a) and the core catalog (m: shared errors, labels, formats). */
export type AdminLocale = { locale: Locale; a: AdminMessages; m: Messages };
export type AdminText = (l: AdminLocale) => string;
/** A message kept in state (wrapped so React never mistakes it for a state updater). */
export type Said = { readonly text: AdminText };

export const said = (text: AdminText): Said => ({ text });
/** A fixed admin message. */
export const fixed = (pick: (a: AdminMessages) => string): Said => said((l) => pick(l.a));
/** Shared reason for a failed load/request (core errors catalog). */
export const errSaid = (err: unknown): Said => said((l) => errorMessage(err, l.m));
/** Shared message for a failed change; an unknown outcome never claims nothing changed. */
export const changeErrSaid = (err: unknown, failed: (a: AdminMessages) => string, opts: { kept?: boolean } = {}): Said =>
  said((l) => changeErrorMessage(err, failed(l.a), opts, l.m));

export function useAdminMessages(): AdminLocale {
  const { locale, m } = useI18n();
  return { locale, a: ADMIN[locale], m };
}

/** Renders a parts message: plain text runs and inline code spans. */
export function Parts({ parts }: { parts: readonly Part[] }) {
  return (
    <>
      {parts.map((p, i) => (
        <Fragment key={i}>{typeof p === 'string' ? p : <code>{p.code}</code>}</Fragment>
      ))}
    </>
  );
}
