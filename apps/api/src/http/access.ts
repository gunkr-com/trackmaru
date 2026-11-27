// requireSiteAccess (backend-test-plan §0a): resolves c.var.site for /sites/:id routes. Shared by admin and query.
import type { MiddlewareHandler } from 'hono';
import type { Queryable } from '../db/pool.ts';
import { apiError } from '../lib/http.ts';
import type { Env, Role, SiteContext } from '../types.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function siteAccess(db: Queryable, min: Role): MiddlewareHandler<Env> {
  return async (c, next) => {
    const user = c.get('user');
    if (!user) return apiError(c, 401, 'unauthenticated');
    const id = c.req.param('id') ?? '';
    if (!UUID.test(id)) return apiError(c, 404, 'not_found');
    const [r] = await db.query<{ site_id: string; timezone: string; settings: SiteContext['settings']; role: Role }>(
      `select s.site_id, s.timezone, s.settings, m.role from sites s join site_members m on m.site_id = s.site_id
       where s.site_id = $1 and m.user_id = $2 and s.deleted_at is null`,
      [id, user.userId],
    );
    if (!r) return apiError(c, 404, 'not_found');
    if (min === 'owner' && r.role !== 'owner') return apiError(c, 403, 'forbidden');
    c.set('site', { siteId: r.site_id, tz: r.timezone, role: r.role, settings: r.settings });
    return next();
  };
}
