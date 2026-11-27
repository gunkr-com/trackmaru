// Display formatting only. Values come from the API; ratios use the server `rate` and are never recomputed
// (contracts/query-api.md 공통). Wording follows docs/UX_GUIDE.md "문구와 수치" (Korean default; pass the active
// catalog from useI18n() for another locale).
import type { DenType, Ratio } from '@trackmaru/contracts/query';
import { ko, type Messages } from '../i18n/ko.ts';

export const UNAVAILABLE_TEXT = ko.format.unavailable;
export const NO_VALUE_TEXT = ko.format.noValue;
export const DEN0_TEXT = ko.format.den0;
export const LOW_SAMPLE_TEXT = ko.format.lowSample;

const countFormat = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });

export function formatCount(n: number): string {
  return countFormat.format(n);
}

export type RatioParts = { den0: false; fraction: string; percent: string; text: string } | { den0: true; text: '—'; note: string };

export function ratioParts(r: Ratio, m: Messages = ko): RatioParts {
  if (r.den === 0 || r.rate === null) return { den0: true, text: '—', note: m.format.den0 };
  const fraction = `${formatCount(r.num)}/${formatCount(r.den)}`;
  const percent = `${(r.rate * 100).toFixed(1)}%`;
  return { den0: false, fraction, percent, text: `${fraction} (${percent})` };
}

export function formatDurationMs(ms: number, m: Messages = ko): string {
  const f = m.format;
  if (ms === 0) return f.durZero;
  if (ms < 1000) return f.durUnderSecond;
  const total = Math.floor(ms / 1000);
  const h = Math.floor(total / 3600);
  const min = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const parts: string[] = [];
  if (h) parts.push(f.hours(h));
  if (min) parts.push(f.minutes(min));
  if (s) parts.push(f.seconds(s));
  return parts.join(f.durJoin);
}

export function denTypeLabel(t: DenType, m: Messages = ko): string {
  return m.format.denTypes[t];
}
