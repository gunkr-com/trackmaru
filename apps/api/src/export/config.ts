// kind=config (export.md ConfigExport): site settings, goals, path rules, internal CIDRs, custom keys, annotations,
// with exactly the admin GET serialisations (backend-exported readers). Members, sessions, key hashes and invites
// are never read. ADR-017 E9: more annotations than ConfigExport allows, or anything else the schema refuses, is a
// failure (500) — never a truncated or partial file. One read-only snapshot for all parts, header.tz included.
import type { ConfigExport } from '@trackmaru/contracts/export';
import { annotationOut, goalOut, listCidrs, listCustomKeys, listGoals, listRules, type AnnotationRow } from '../admin/config.ts';
import { siteDetail } from '../admin/route.ts';
import type { Queryable } from '../db/pool.ts';
import { validator } from '../lib/contract.ts';
import type { SiteContext } from '../types.ts';
import { exportHeader } from './events.ts';
import { snapshotSite } from './snapshot.ts';

export const ANNOTATIONS_MAX = 10_000; // ConfigExport.annotations maxItems

// E9: carries the exact stored count of the snapshot; the route logs only { site_id, count } and answers 500.
export class AnnotationsOverflow extends Error {
  readonly count: number; // a field, not a parameter property: Node runs .ts in strip-only mode (erasableSyntaxOnly)
  constructor(count: number) {
    super(`config export: annotations exceed ${ANNOTATIONS_MAX} (no partial export)`);
    this.count = count;
    this.name = 'AnnotationsOverflow';
  }
}

// null when the site is gone in this snapshot (hard delete after site access) → the route answers 404.
export async function configExport(q: Queryable, site: SiteContext, now: Date): Promise<ConfigExport | null> {
  const snap = await snapshotSite(q, site);
  if (!snap) return null;
  const annotations = await q.query<AnnotationRow>(
    `select annotation_id::text, at, kind, text, created_by::text from annotations where site_id = $1
     order by at, annotation_id limit $2`,
    [site.siteId, ANNOTATIONS_MAX + 1],
  );
  if (annotations.length > ANNOTATIONS_MAX) {
    const [c] = await q.query<{ n: number }>('select count(*)::int as n from annotations where site_id = $1', [site.siteId]);
    throw new AnnotationsOverflow(c?.n ?? annotations.length);
  }
  const out = {
    header: exportHeader('trackmaru-config', snap, now, null, null), // same snapshot as `site`
    site: await siteDetail(q, site.siteId, 'owner'),
    goals: (await listGoals(q, site.siteId)).map(goalOut),
    path_rules: await listRules(q, site.siteId),
    internal_ranges: await listCidrs(q, site.siteId),
    custom_prop_keys: await listCustomKeys(q, site.siteId),
    annotations: annotations.map(annotationOut),
  };
  const v = validator('export', 'ConfigExport');
  if (!v(out)) throw new Error(`config export: not a valid ConfigExport (${(v.errors ?? []).map((e) => e.instancePath).slice(0, 5).join(',')})`);
  return out as ConfigExport;
}
