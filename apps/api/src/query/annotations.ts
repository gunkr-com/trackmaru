// GET …/annotations (query-api AnnotationsData). Rows whose `at` is inside the site-local days [from, to]
// (bounds computed by PostgreSQL), ordered at ↑ → annotation_id ↑, `limit` (default and max 500, ADR-015 Q7/B2).
// Created by the backend admin API (manual) and by config changes (automatic, created_by null). Filters are
// accepted but not applied (meta.filters null). Stage M2.
import { QUERY } from '@trackmaru/contracts/constants';
import type { Queryable } from '../db/pool.ts';
import type { SiteContext } from '../types.ts';
import { bounds, coverageOf, loadInstances } from './loaders.ts';
import { buildMeta, loadExclusions } from './meta.ts';
import type { Params } from './params.ts';

interface AnnotationDbRow {
  annotation_id: string;
  at: Date;
  kind: string;
  text: string;
  created_by: string | null;
}

export const annotationRow = (r: AnnotationDbRow) => ({
  annotation_id: r.annotation_id, at: r.at.toISOString(), kind: r.kind, text: r.text, created_by: r.created_by,
});

export async function annotations(q: Queryable, site: SiteContext, p: Params, now: Date, tzdata: string) {
  const b = await bounds(q, site.tz, p.from, p.to);
  const rows = await q.query<AnnotationDbRow>(
    `select annotation_id::text, at, kind, text, created_by::text from annotations
     where site_id = $1 and at >= $2 and at < $3 order by at, annotation_id limit $4`,
    [site.siteId, new Date(b.start), new Date(b.end), Math.min(p.limit ?? QUERY.rows_max, QUERY.rows_max)],
  );
  return {
    meta: buildMeta({
      site, params: p, tzdata, now, bounds: b, stage: 'M2', unavailable: [],
      exclusions: await loadExclusions(q, site.siteId, b), coverage: coverageOf(await loadInstances(q, site.siteId, b)),
    }),
    data: { annotations: rows.map(annotationRow) },
  };
}
