// App composition in the ADR-013 route order: raw path guard → /api case guard → ops endpoints → collect (CORS only
// here) → auth/admin/query/export (session, CSRF, site access) → /api JSON 404 → static (M3-05) → JSON 404.
import { Hono } from 'hono';
import { pendingMigrations } from './db/migrate.ts';
import { rawPathGuard } from './http/path-guard.ts';
import { mountAdmin } from './admin/route.ts';
import { authGate } from './auth/csrf.ts';
import { mountAuth } from './auth/route.ts';
import { mountIngest } from './ingest/route.ts';
import { mountQuery } from './query/route.ts';
import { mountExport } from './export/route.ts';
import { mountStatic } from './http/static.ts';
import { apiError } from './lib/http.ts';
import type { AppDeps, Env } from './types.ts';

export function createApp(deps: AppDeps): Hono<Env> {
  const app = new Hono<Env>();

  if (deps.metrics) {
    const m = deps.metrics;
    app.use('*', async (c, next) => {
      await next();
      m.observe(c.req.method, c.req.routePath || 'other', c.res.status);
    });
  }

  app.use('*', rawPathGuard); // raw canonical check; sets c.var.pagePath for the encoded pages/{key} segment only
  app.use('*', async (c, next) => {
    const p = c.req.path;
    if (/^\/api(\/|$)/i.test(p) && !/^\/api(\/|$)/.test(p)) return apiError(c, 404, 'not_found');
    return next();
  });

  app.get('/healthz', (c) => c.json({ status: 'ok' as const }));
  app.get('/readyz', async (c) => {
    const checks: { db: 'ok' | 'fail'; migrations: 'ok' | 'pending' | 'fail'; ledger: 'ok' | 'replaying' | 'fail_closed' } = {
      db: 'ok', migrations: 'ok', ledger: deps.ledger.status?.() ?? (deps.ledger.ready() ? 'ok' : 'fail_closed'),
    };
    try {
      await deps.db.query('select 1 as ok');
      const pending = await pendingMigrations((sql) => deps.db.query<{ version: string }>(sql), deps.config.migrationsDir);
      if (pending.length) checks.migrations = 'pending';
    } catch {
      checks.db = 'fail';
      checks.migrations = 'fail';
    }
    const ready = checks.db === 'ok' && checks.migrations === 'ok' && checks.ledger === 'ok';
    return c.json({ status: ready ? ('ready' as const) : ('not_ready' as const), checks }, ready ? 200 : 503);
  });

  // M3 global ledger gate (ADR-012, parent P06): replaying or fail-closed → every /api request is 503 before any module
  // (collect, auth, admin, query, export). Ops endpoints above and static files (M3-05) are not behind it.
  app.use('/api/*', async (c, next) => (deps.ledger.ready() ? next() : apiError(c, 503, 'unavailable')));
  app.use('/api', async (c, next) => (deps.ledger.ready() ? next() : apiError(c, 503, 'unavailable')));

  mountIngest(app, deps);
  app.use('/api/*', authGate(deps));
  mountAuth(app, deps);
  mountAdmin(app, deps);
  mountQuery(app, deps);
  mountExport(app, deps); // M3-09, owner t1xs (src/export/**); registered here only

  app.all('/api', (c) => apiError(c, 404, 'not_found'));
  app.all('/api/*', (c) => apiError(c, 404, 'not_found'));
  if (deps.static) mountStatic(app, deps.static); // M3-05: after every /api route; SDK /s/v1/*, dashboard + SPA fallback
  app.notFound((c) => apiError(c, 404, 'not_found'));
  app.onError((err, c) => {
    deps.logger.error('unhandled_error', { route: c.req.routePath, method: c.req.method, code: err.name });
    return apiError(c, 500, 'internal');
  });
  return app;
}
