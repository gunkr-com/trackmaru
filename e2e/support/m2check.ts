// Compare collected events with an M2Visitor's SDK-level expectations (scenarios/types.ts). Returns readable
// mismatches; empty = match. Events are ordered by their page's pageview order, then seq (arrival order and
// batch boundaries do not matter). One final engagement per page unless `finals` says otherwise.
import { CONSTANTS } from '@trackmaru/contracts/constants';
import type { M2Visitor } from '../scenarios/types.ts';
import type { Ev } from './harness.ts';

const j = (v: unknown) => JSON.stringify(v);

export function checkVisitor(v: M2Visitor, all: Ev[]): string[] {
  const out: string[] = [];
  const pvs = all.filter((e) => e.type === 'pageview').sort((a, b) => a.ts - b.ts || a.seq - b.seq);
  const rank = new Map(pvs.map((p, i) => [p.page, i]));
  const ordered = [...all].sort((a, b) => (rank.get(a.page) ?? 1e9) - (rank.get(b.page) ?? 1e9) || a.seq - b.seq);
  const got = pvs.map((p) => [p.path, p.props.nav]);
  if (j(got) !== j(v.pageviews)) out.push(`pageviews: expected ${j(v.pageviews)}, got ${j(got)}`);
  if (v.q) {
    const q = pvs.map((p) => p.props.q);
    if (j(q) !== j(v.q)) out.push(`q: expected ${j(v.q)}, got ${j(q)}`);
  }
  const clicks = ordered.filter((e) => e.type === 'click').map((e) => e.props);
  if (j(clicks) !== j(v.clicks)) out.push(`clicks: expected ${j(v.clicks)}, got ${j(clicks)}`);
  const forms = ordered.filter((e) => e.type === 'form').map((e) => e.props);
  if (j(forms) !== j(v.forms)) out.push(`forms: expected ${j(v.forms)}, got ${j(forms)}`);
  pvs.forEach((p, i) => {
    const finals = all.filter((e) => e.type === 'engagement' && e.page === p.page && e.props.final === true);
    const n = v.finals?.[i] ?? 1;
    if (finals.length !== n) {
      out.push(`final engagement for pageview #${i} ${p.path}: expected ${n}, got ${finals.length}`);
      return;
    }
    if (n === 0) return;
    const inv = v.inventory?.[i];
    if (inv) {
      const got = ((finals[0]!.props.sections ?? []) as { id: string }[]).map((s) => s.id).sort();
      if (j(got) !== j([...inv].sort())) out.push(`inventory of pageview #${i} ${p.path}: expected ${j([...inv].sort())}, got ${j(got)}`);
    }
    const want = v.seenSections?.[i];
    if (!want) return;
    const seen = ((finals[0]!.props.sections ?? []) as { id: string; seen: boolean }[]).filter((s) => s.seen).map((s) => s.id);
    for (const id of want) if (!seen.includes(id)) out.push(`section ${id} not seen on pageview #${i} ${p.path} (seen: ${j(seen)})`);
  });
  return out;
}

export interface SectionExp {
  id: string;
  inventory: number;
  seen: number;
  exposed: number;
  clicks: number;
}
type Snap = { id: string; seen: boolean; max_run_ms: number };

/** Expected section counts of one path from the collected events (MET-13/14): every page instance of the path,
 * its max-seq engagement snapshot; exposed = max_run_ms ≥ EXPOSE_MIN_RUN_MS (contract constant). */
export function sectionOracle(all: Ev[], path: string): SectionExp[] {
  const rows = new Map<string, SectionExp>();
  for (const pv of all.filter((e) => e.type === 'pageview' && e.path === path)) {
    const mine = all.filter((e) => e.page === pv.page);
    const last = mine.filter((e) => e.type === 'engagement').sort((a, b) => b.seq - a.seq)[0];
    if (!last) continue;
    for (const s of (last.props.sections ?? []) as Snap[]) {
      const r = rows.get(s.id) ?? { id: s.id, inventory: 0, seen: 0, exposed: 0, clicks: 0 };
      r.inventory++;
      if (s.seen) r.seen++;
      if (s.max_run_ms >= CONSTANTS.metrics.EXPOSE_MIN_RUN_MS) r.exposed++;
      r.clicks += mine.filter((e) => e.type === 'click' && e.props.section === s.id).length;
      rows.set(s.id, r);
    }
  }
  return [...rows.values()];
}
