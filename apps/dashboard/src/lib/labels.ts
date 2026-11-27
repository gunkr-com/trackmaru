// Display names for stored slugs and enums. Devices values are stored slugs (server UA reduction, SDK vw bucket),
// null counted as "unknown" (query-decisions r2 Q8). Unknown values are shown verbatim as text; nothing is guessed.
// Wording follows UX_GUIDE 문구 (채널 이동 클릭, 폼 제출 시도/성공, 직접 / 유입 정보 없음); brand names are not translated.
import type { GoalRule } from '@trackmaru/contracts/admin';
import type { GoalKind, RejectionCounts } from '@trackmaru/contracts/query';
import { ko, type Messages } from '../i18n/ko.ts';
import type { Filters } from './route.ts';

const BROWSER: Record<string, string> = {
  chrome: 'Chrome',
  chromium: 'Chromium',
  safari: 'Safari',
  firefox: 'Firefox',
  microsoft_edge: 'Microsoft Edge',
  opera: 'Opera',
  samsung_internet_for_android: 'Samsung Internet',
  android_browser: 'Android Browser',
  yandex_browser: 'Yandex Browser',
  vivaldi: 'Vivaldi',
};
const OS: Record<string, string> = {
  macos: 'macOS',
  ios: 'iOS',
  ipados: 'iPadOS',
  windows: 'Windows',
  android: 'Android',
  linux: 'Linux',
  chrome_os: 'ChromeOS',
};

const pick = (map: Record<string, string>, v: string, m: Messages) => (v === 'unknown' ? m.labels.unknown : Object.hasOwn(map, v) ? map[v]! : v);
export const deviceLabel = (v: string, m: Messages = ko) => pick(m.labels.device, v, m);
export const browserLabel = (v: string, m: Messages = ko) => pick(BROWSER, v, m);
export const osLabel = (v: string, m: Messages = ko) => pick(OS, v, m);
export const viewportLabel = (v: string, m: Messages = ko) => pick(m.labels.viewport, v, m);

export const DIRECT_TEXT = ko.labels.direct;
export const referrerLabel = (host: string | null, m: Messages = ko) => (host === null ? m.labels.direct : host);
export const utmLabel = (v: string | null, m: Messages = ko) => (v === null ? m.labels.utmNone : v === '' ? m.labels.utmEmpty : v);

export const goalKindLabel = (k: GoalKind, m: Messages = ko) => m.labels.goalKind[k];

/** One-line, text-only summary of a goal rule (never HTML). */
export function goalRuleSummary(rule: GoalRule, m: Messages = ko): string {
  const l = m.labels;
  switch (rule.type) {
    case 'pageview_path':
      if (rule.match === 'exact') return l.pvExact(rule.value);
      if (rule.match === 'prefix') return l.pvPrefix(rule.value);
      return l.pvPattern(rule.value);
    case 'click': {
      const parts = [rule.kind ? l.clickKind[rule.kind]! : l.click];
      if (rule.scheme) parts.push(rule.scheme);
      if (rule.host) parts.push(l.ruleHost(rule.host));
      if (rule.dpath) parts.push(l.rulePath(rule.dpath));
      if (rule.label) parts.push(l.ruleLabel(rule.label));
      if (rule.section) parts.push(l.ruleSection(rule.section));
      return parts.join(' · ');
    }
    case 'form':
      return `${rule.stage === 'submit' ? l.formSubmit : l.formSuccess}${rule.form ? ` · ${l.ruleForm(rule.form)}` : ''}`;
    case 'custom': {
      const attrs = rule.attrs ? Object.entries(rule.attrs).map(([k, v]) => `${k}=${String(v)}`) : [];
      return `${l.customEvent(rule.name)}${attrs.length ? ` · ${attrs.join(', ')}` : ''}`;
    }
  }
}

export const REJECTION_LABELS: Record<keyof RejectionCounts, string> = ko.labels.rejection;
export const REJECTION_KEYS = Object.keys(REJECTION_LABELS) as Array<keyof RejectionCounts>;
export const rejectionLabel = (k: keyof RejectionCounts, m: Messages = ko) => m.labels.rejection[k];

/** Active filters as short display strings, fixed order (path group, source, device). */
export function filterSummary(f: Filters | undefined, m: Messages = ko): string[] {
  if (!f) return [];
  const out: string[] = [];
  if (f.path_group !== undefined) out.push(m.filter.chipGroup(f.path_group));
  if (f.source !== undefined) out.push(m.filter.chipSource(f.source === '' ? m.labels.direct : f.source));
  if (f.device !== undefined) out.push(m.filter.chipDevice(deviceLabel(f.device, m)));
  return out;
}
