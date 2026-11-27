// "Points to check": a fixed-order list built only from what the server reported — a server flag (provisional,
// low_sample), a count that is not zero, or a server rate that is below 1 (coverage) or above 0 (gaps). There are no
// good/bad thresholds and nothing is recomputed; items carry the server values for display.
import type { DataQualityData, OverviewResponse, Ratio, RejectionCounts } from '@trackmaru/contracts/query';
import { REJECTION_KEYS } from './labels.ts';

export type AttentionItem =
  | { id: 'provisional' }
  | { id: 'lowSample'; sessions: number }
  | { id: 'coverage'; ratio: Ratio }
  | { id: 'seqGap'; ratio: Ratio }
  | { id: 'memoryId'; ratio: Ratio }
  | { id: 'excluded'; bot: number; internal: number }
  | { id: 'unavailable'; count: number }
  | { id: 'rejected'; reasons: Array<{ key: keyof RejectionCounts; count: number }> }
  | { id: 'suspicious'; count: number }
  | { id: 'orphan'; count: number }
  | { id: 'propDropped'; unregistered: number; invalid: number }
  | { id: 'clickWithoutExposure'; count: number }
  | { id: 'clockAdjusted'; ratio: Ratio };

const partial = (r: Ratio | null | undefined): r is Ratio => !!r && r.rate !== null && r.rate < 1;
const someMissing = (r: Ratio | null | undefined): r is Ratio => !!r && r.rate !== null && r.num > 0;

export function overviewAttention(res: OverviewResponse): AttentionItem[] {
  const { meta, data } = res;
  const sb = data.session_basis;
  const out: AttentionItem[] = [];
  if (meta.provisional) out.push({ id: 'provisional' });
  // low_sample is the server's flag on the session-cohort ratios (den = sessions); nothing to qualify without sessions.
  if (sb.sessions > 0 && sb.bounce.low_sample) out.push({ id: 'lowSample', sessions: sb.sessions });
  const cov = meta.coverage;
  if (partial(cov?.engagement_coverage)) out.push({ id: 'coverage', ratio: cov!.engagement_coverage! });
  if (someMissing(cov?.seq_gap)) out.push({ id: 'seqGap', ratio: cov!.seq_gap! });
  if (someMissing(sb.memory_id)) out.push({ id: 'memoryId', ratio: sb.memory_id! });
  if (meta.exclusions.bot_events > 0 || meta.exclusions.internal_events > 0) {
    out.push({ id: 'excluded', bot: meta.exclusions.bot_events, internal: meta.exclusions.internal_events });
  }
  if (meta.unavailable.length > 0) out.push({ id: 'unavailable', count: meta.unavailable.length });
  return out;
}

export function qualityAttention(d: DataQualityData): AttentionItem[] {
  const out: AttentionItem[] = [];
  const reasons = REJECTION_KEYS.filter((k) => d.rejected[k] > 0)
    .map((key) => ({ key, count: d.rejected[key] }))
    .sort((a, b) => b.count - a.count);
  if (reasons.length) out.push({ id: 'rejected', reasons });
  if (d.bot_events > 0 || d.internal_events > 0) out.push({ id: 'excluded', bot: d.bot_events, internal: d.internal_events });
  if (d.suspicious_events > 0) out.push({ id: 'suspicious', count: d.suspicious_events });
  if (d.orphan_events > 0) out.push({ id: 'orphan', count: d.orphan_events });
  if (d.prop_unregistered > 0 || d.prop_invalid > 0) out.push({ id: 'propDropped', unregistered: d.prop_unregistered, invalid: d.prop_invalid });
  if (d.click_without_exposure > 0) out.push({ id: 'clickWithoutExposure', count: d.click_without_exposure });
  if (partial(d.engagement_coverage)) out.push({ id: 'coverage', ratio: d.engagement_coverage });
  if (someMissing(d.seq_gap)) out.push({ id: 'seqGap', ratio: d.seq_gap });
  if (someMissing(d.memory_id)) out.push({ id: 'memoryId', ratio: d.memory_id });
  if (someMissing(d.clock_adjusted)) out.push({ id: 'clockAdjusted', ratio: d.clock_adjusted });
  return out;
}
