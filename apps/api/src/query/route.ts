// Query routes (query-api.md). Every app mounts `overview`; M2 endpoints exist only on a stage 'M2' app
// (ADR-015 Q10) — on the default M1 app they stay unrouted (JSON 404).
// Owner after the split: query worker (src/query/**, tests/query/**). Session, CSRF, ledger and site access are
// done before these handlers by app.ts + siteAccess; handlers never re-check them.
import type { Context, Hono } from 'hono';
import { siteAccess } from '../http/access.ts';
import { readJson } from '../http/json.ts';
import { apiError } from '../lib/http.ts';
import type { GoalRule } from '@trackmaru/contracts/admin';
import { stageOf, type AppDeps, type Env } from '../types.ts';
import { devices, sources } from './acquisition.ts';
import { annotations } from './annotations.ts';
import { dataQuality } from './dataquality.ts';
import { goalMetrics, goalPreview } from './goals.ts';
import { overview } from './overview.ts';
import { pages } from './pages.ts';
import { parseQueryParams, type Params } from './params.ts';
import { sections, transitions } from './sections.ts';

type Handler = (c: Context<Env>, p: Params) => Promise<unknown> | Response;

export function mountQuery(app: Hono<Env>, deps: AppDeps): void {
  const viewer = siteAccess(deps.db, 'viewer');
  const stage = stageOf(deps);

  const get = (path: string, handler: Handler) =>
    app.get(`/api/v1/sites/:id/${path}`, viewer, async (c) => {
      if (!deps.ledger.ready()) return apiError(c, 503, 'unavailable');
      const p = parseQueryParams(new URL(c.req.url).searchParams, stage);
      if (!p.ok) return apiError(c, 400, 'validation_failed', { fields: p.fields, message: p.message });
      const out = await handler(c, p.value);
      if (out instanceof Response) return out;
      c.header('Cache-Control', 'no-store');
      return c.json(out);
    });
  const now = () => deps.clock.now();

  get('overview', (c, p) => overview(deps.db, c.get('site'), p, now(), deps.tzdata, stage));
  if (stage !== 'M2') return;
  get('pages', (c, p) => pages(deps.db, c.get('site'), p, now(), deps.tzdata));
  get('sources', (c, p) => sources(deps.db, c.get('site'), p, now(), deps.tzdata));
  get('devices', (c, p) => devices(deps.db, c.get('site'), p, now(), deps.tzdata));
  get('data-quality', (c, p) => dataQuality(deps.db, c.get('site'), p, now(), deps.tzdata));
  get('goal-metrics', (c, p) => goalMetrics(deps.db, c.get('site'), p, now(), deps.tzdata));
  get('annotations', (c, p) => annotations(deps.db, c.get('site'), p, now(), deps.tzdata));

  // admin-api POST …/goals/preview (owner; CSRF + Origin already enforced by app.ts authGate for non-GET).
  // Owned by query because it evaluates goal rules (parent-approved scope); the admin module does not mount it.
  app.post('/api/v1/sites/:id/goals/preview', siteAccess(deps.db, 'owner'), async (c) => {
    if (!deps.ledger.ready()) return apiError(c, 503, 'unavailable');
    const body = await readJson<{ rule: GoalRule }>(c, 'admin-api', 'GoalPreviewRequest');
    if (body instanceof Response) return body;
    c.header('Cache-Control', 'no-store');
    return c.json(await goalPreview(deps.db, c.get('site'), body.rule, now()));
  });

  // The encoded {key} is decoded once by the backend raw guard into c.var.pagePath; the route param is never read.
  // The guard sets it for every request of this shape, so a missing value is answered like a bad key.
  const withPath = (c: Context<Env>, run: (path: string) => Promise<unknown>) => {
    const path = c.get('pagePath');
    return path === undefined ? apiError(c, 400, 'bad_request') : run(path);
  };
  get('pages/:key/sections', (c, p) => withPath(c, (path) => sections(deps.db, c.get('site'), path, p, now(), deps.tzdata)));
  get('pages/:key/transitions', (c, p) => withPath(c, (path) => transitions(deps.db, c.get('site'), path, p, now(), deps.tzdata)));
}
