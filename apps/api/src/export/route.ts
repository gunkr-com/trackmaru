// GET /api/v1/sites/{id}/export (contracts/export.md, admin-api.md; M3-09; interpretation ADR-017). Owner only.
// Mounted by app.ts right after mountQuery (session, CSRF and the global ledger gate run before it). Stage M2 only:
// query_csv reads M2 endpoints. Owner: query worker (src/export/**, tests/export/**). Contract: r1d (freeze 2bbc4884).
import type { Hono } from 'hono';
import { siteAccess } from '../http/access.ts';
import { apiError, noStore } from '../lib/http.ts';
import type { Queryable } from '../db/pool.ts';
import { devices, sources } from '../query/acquisition.ts';
import { dataQuality } from '../query/dataquality.ts';
import { goalMetrics } from '../query/goals.ts';
import { overview } from '../query/overview.ts';
import { pages } from '../query/pages.ts';
import { sections, transitions } from '../query/sections.ts';
import { parseQueryParams, type Params } from '../query/params.ts';
import { stageOf, type AppDeps, type Env, type SiteContext } from '../types.ts';
import { AnnotationsOverflow, configExport } from './config.ts';
import { csvFor } from './csv.ts';
import { eventsStream, exportFilename } from './events.ts';
import { parseExportRequest, type CsvEndpoint, type ExportRequest } from './params.ts';
import { inSnapshot, snapshotSite } from './snapshot.ts';

type QueryResult = { meta: { contract: number; metrics_version: number; tzdata: string }; data: unknown };
// The query API's own handlers with the query API's defaults: the CSV is the same response as GET …/{endpoint}?from&to.
const HANDLERS: Record<CsvEndpoint, (q: Queryable, site: SiteContext, p: Params, now: Date, tzdata: string) => Promise<QueryResult>> = {
  overview: (q, site, p, now, tz) => overview(q, site, p, now, tz, 'M2'),
  pages, sources, devices, 'goal-metrics': goalMetrics, 'data-quality': dataQuality,
};

// ADR-017: every successful export is a download that is never cached or content-sniffed.
function download(r: ExportRequest, contentType: string, body: ReadableStream<Uint8Array> | string, extra: Record<string, string> = {}): Response {
  return new Response(body, {
    status: 200,
    headers: {
      'Content-Type': contentType,
      'Content-Disposition': `attachment; filename="${exportFilename(r)}"`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...extra,
    },
  });
}

export function mountExport(app: Hono<Env>, deps: AppDeps): void {
  if (stageOf(deps) !== 'M2') return;
  app.get('/api/v1/sites/:id/export', noStore, siteAccess(deps.db, 'owner'), async (c) => {
    if (!deps.ledger.ready()) return apiError(c, 503, 'unavailable');
    const p = parseExportRequest(new URL(c.req.url).search.slice(1));
    if (!p.ok) return apiError(c, 400, 'validation_failed', { fields: p.fields });
    const r = p.value;
    const site = c.get('site');
    const now = deps.clock.now();
    if (r.kind === 'events') {
      const stream = await eventsStream(deps.db, site, r.from, r.to, now);
      return stream ? download(r, 'application/x-ndjson', stream) : apiError(c, 404, 'not_found');
    }
    if (r.kind === 'config') {
      let out;
      try {
        out = await inSnapshot(deps.db, (q) => configExport(q, site, now));
      } catch (e) {
        if (!(e instanceof AnnotationsOverflow)) throw e;
        deps.logger.error('export_config_annotations_overflow', { site_id: site.siteId, count: e.count }); // ADR-017 E9: these two only
        return apiError(c, 500, 'internal');
      }
      return out ? download(r, 'application/json', JSON.stringify(out)) : apiError(c, 404, 'not_found');
    }
    const qp = parseQueryParams(new URLSearchParams({ from: r.from, to: r.to }), 'M2');
    if (!qp.ok) return apiError(c, 400, 'validation_failed', { fields: qp.fields }); // already checked by parseExportRequest
    // r1d: sections / transitions = the pages/{path}/… response for the given normalized path (the query handlers take
    // the decoded SitePath, as the raw guard hands them c.var.pagePath). AGY M1: the whole handler runs on the
    // snapshot's q with the snapshot's site (existence, deleted_at, timezone), like events and config.
    const res = await inSnapshot(deps.db, async (q): Promise<QueryResult | null> => {
      const snap = await snapshotSite(q, site);
      if (!snap) return null;
      return 'path' in r
        ? ((await (r.endpoint === 'sections' ? sections : transitions)(q, snap, r.path, qp.value, now, deps.tzdata)) as QueryResult)
        : HANDLERS[r.endpoint](q, snap, qp.value, now, deps.tzdata);
    });
    if (!res) return apiError(c, 404, 'not_found');
    return download(r, 'text/csv; charset=utf-8', csvFor(r.endpoint, res.data), {
      'X-Trackmaru-Contract': String(res.meta.contract),
      'X-Trackmaru-Metrics-Version': String(res.meta.metrics_version),
      'X-Trackmaru-Tzdata': res.meta.tzdata,
    });
  });
}
