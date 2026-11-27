// LocalDate (YYYY-MM-DD) helpers for the period control only. Server date buckets and labels are never
// re-classified in the browser (plan §5.6). The default range uses the site time zone via Intl as a starting
// point for the request; the server decides which events fall into which day.
import { QUERY } from '@trackmaru/contracts/constants';
import { ko, type Messages, type Text } from '../i18n/ko.ts';

const LOCAL_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

function toUtcMs(d: string): number | null {
  const m = LOCAL_DATE.exec(d);
  if (!m) return null;
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return new Date(ms).toISOString().slice(0, 10) === d ? ms : null;
}

/** YYYY-MM-DD that exists in the calendar (no 02-31, no month 13). */
export function isCalendarDate(d: string): boolean {
  return toUtcMs(d) !== null;
}

export function addDays(d: string, n: number): string {
  const ms = toUtcMs(d);
  if (ms === null) throw new Error(`invalid date ${d}`);
  return new Date(ms + n * 86_400_000).toISOString().slice(0, 10);
}

export function rangeDays(from: string, to: string): number {
  const a = toUtcMs(from);
  const b = toUtcMs(to);
  if (a === null || b === null) return NaN;
  return Math.round((b - a) / 86_400_000) + 1;
}

export function todayInZone(timeZone: string, now: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

export function defaultRange(timeZone: string, now: Date): { from: string; to: string } {
  const to = todayInZone(timeZone, now);
  return { from: addDays(to, -6), to };
}

/** Range problem as a message resolved at render time (so a shown error follows a locale switch); null when valid. */
export function rangeIssue(from: string, to: string): Text | null {
  if (toUtcMs(from) === null || toUtcMs(to) === null) return (m) => m.range.badFormat;
  const days = rangeDays(from, to);
  if (days < 1) return (m) => m.range.order;
  if (days > QUERY.max_range_days) return (m) => m.range.tooLong(QUERY.max_range_days);
  return null;
}

export function validateRange(from: string, to: string, m: Messages = ko): string | null {
  return rangeIssue(from, to)?.(m) ?? null;
}
