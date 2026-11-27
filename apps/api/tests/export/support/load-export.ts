// TEST-ONLY fixture loader (plan v2 M3-09, I-EXP-03): puts an events JSONL export and a config export into an empty
// test DB site with plain SQL, so the query API can recompute FX-01 from exported data alone. Never imported by src/
// (product import is M5). It inverts the two documented export transforms: query {} → null off pageviews, and the
// E3a pageview props rebuilt from columns → stored {}.
import type { ConfigExport, ExportEventRow, ExportHeader } from '@trackmaru/contracts/export';
import type { TestDb } from '../../support/db.ts';

const COLS = [
  'event_id', 'type', 'occurred_at', 'received_at', 'anon_id', 'id_persistence', 'session_id', 'page_id', 'seq', 'path', 'query',
  'referrer_host', 'nav', 'vw', 'browser', 'browser_major', 'os', 'device_type', 'is_bot', 'bot_reason', 'is_internal', 'flags',
  'sdk_version', 'contract_version', 'props',
] as const;

export function parseJsonl(text: string): { header: ExportHeader; rows: ExportEventRow[] } {
  const [first, ...rest] = text.replace(/\n$/, '').split('\n').map((l) => JSON.parse(l));
  if (first?.format !== 'trackmaru-events') throw new Error('not an events export');
  return { header: first, rows: rest };
}

export async function loadEvents(db: TestDb, siteId: string, rows: readonly ExportEventRow[]): Promise<void> {
  const cols = ['site_id', ...COLS];
  const ph = cols.map((_, i) => `$${i + 1}`).join(', ');
  for (const r of rows) {
    const stored: Record<string, unknown> = { ...r };
    if (r.type !== 'pageview') stored.query = null;
    else stored.props = {};
    const vals = cols.map((c) => (c === 'site_id' ? siteId : c === 'query' || c === 'props' ? (stored[c] === null ? null : JSON.stringify(stored[c])) : stored[c]));
    await db.admin(`insert into trackmaru.events (${cols.join(', ')}) values (${ph})`, vals);
  }
}

export async function loadConfig(db: TestDb, siteId: string, cfg: ConfigExport): Promise<void> {
  for (const g of cfg.goals) {
    await db.admin(`insert into trackmaru.goals (goal_id, site_id, name, kind, rule, created_at) values ($1, $2, $3, $4, $5, $6)`,
      [g.goal_id, siteId, g.name, g.kind, JSON.stringify(g.rule), g.created_at]);
  }
  for (const [i, rule] of cfg.path_rules.entries()) {
    await db.admin(`insert into trackmaru.path_rules (site_id, position, rule) values ($1, $2, $3)`, [siteId, i, JSON.stringify(rule)]);
  }
  for (const a of cfg.annotations) {
    await db.admin(`insert into trackmaru.annotations (annotation_id, site_id, at, kind, text, created_by, created_at) values ($1, $2, $3, $4, $5, null, $3)`,
      [a.annotation_id, siteId, a.at, a.kind, a.text]);
  }
}
