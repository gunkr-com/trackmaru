// M2-05 site configuration (admin-api.md M2 rows), mounted only on a stage 'M2' app (Q10 / ADR-015): goals, path rules,
// internal CIDRs, custom prop keys, config history, manual annotations. Rules are stored as the contract shapes and
// evaluated by the query module at read time. goals/preview is registered by the query module (rule evaluation).
// Every change is written to site_config_history; goal and path-rule changes also add a config_change annotation
// (admin-api.md: time zone, goals, path rules, key rotation).
import type { Context, Hono } from 'hono';
import type { Db, Queryable } from '../db/pool.ts';
import { siteAccess } from '../http/access.ts';
import { readJson } from '../http/json.ts';
import { validator } from '../lib/contract.ts';
import { uuid } from '../lib/crypto.ts';
import { apiError, noStore } from '../lib/http.ts';
import { canonicalCidr } from '../net/peer.ts';
import type { AppDeps, Env } from '../types.ts';

const MAX_GOALS = 100; // GoalList maxItems
const MAX_CUSTOM_KEYS = 200; // CustomPropKeyList maxItems
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const CUSTOM_KEY = /^[a-z0-9_]{1,32}$/;

export const isConfigId = (s: string): boolean => UUID.test(s);
export const annotationText = (prefix: string, value = ''): string => `${prefix}${value}`.slice(0, 200);

export type ConfigEntity = 'site' | 'settings' | 'origins' | 'keys' | 'goal' | 'path_rules' | 'internal_ranges' | 'custom_prop_keys' | 'members' | 'retention';

export async function record(q: Queryable, siteId: string, userId: string | null, at: Date, entity: ConfigEntity, action: 'create' | 'update' | 'delete', summary: string) {
  await q.query(
    'insert into site_config_history(change_id, site_id, user_id, at, entity, action, summary) values ($1, $2, $3, $4, $5, $6, $7)',
    [uuid(), siteId, userId, at, entity, action, summary.slice(0, 200)],
  );
}

// Automatic annotation (created_by null) at the time of the change.
export async function annotate(q: Queryable, siteId: string, at: Date, text: string) {
  await q.query(
    `insert into annotations(annotation_id, site_id, at, kind, text, created_by, created_at) values ($1, $2, $3, 'config_change', $4, null, $3)`,
    [uuid(), siteId, at, text.slice(0, 200)],
  );
}

const iso = (d: Date) => d.toISOString();
export type GoalRow = { goal_id: string; name: string; kind: string; rule: unknown; created_at: Date };
export const goalOut = (g: GoalRow) => ({ goal_id: g.goal_id, name: g.name, kind: g.kind, rule: g.rule, created_at: iso(g.created_at) });
export type AnnotationRow = { annotation_id: string; at: Date; kind: string; text: string; created_by: string | null };
export const annotationOut = (a: AnnotationRow) => ({ annotation_id: a.annotation_id, at: iso(a.at), kind: a.kind, text: a.text, created_by: a.created_by });

// Shared serialisers / list readers (admin GET responses; M3-09 ConfigExport reuses them, query worker t1xs).
export const listGoals = (q: Queryable, siteId: string) =>
  q.query<GoalRow>('select goal_id, name, kind, rule, created_at from goals where site_id = $1 order by created_at, goal_id', [siteId]);
export const listRules = async (q: Queryable, siteId: string) =>
  (await q.query<{ rule: unknown }>('select rule from path_rules where site_id = $1 order by position', [siteId])).map((r) => r.rule);
// BE-M2-CIDR01: PostgreSQL prints IPv4-mapped / -compatible networks in mixed notation (::ffff:10.0.0.0/104), which
// is outside the contract Cidr pattern; return canonical hex text instead. A cidr column is always a valid network,
// so a null here is a server fault (thrown), never a silently hidden entry.
export const listCidrs = async (q: Queryable, siteId: string) =>
  (await q.query<{ cidr: string }>('select cidr::text as cidr from internal_ranges where site_id = $1 order by cidr', [siteId])).map((r) => {
    const c = canonicalCidr(r.cidr);
    if (!c) throw new Error('internal_ranges: stored entry not representable');
    return c;
  });
export type KeyRow = { key: string; type: string; created_at: Date };
export const keyOut = (k: KeyRow) => ({ key: k.key, type: k.type, created_at: iso(k.created_at) });
export const listCustomKeys = async (q: Queryable, siteId: string) =>
  (await q.query<KeyRow>('select key, type, created_at from custom_prop_keys where site_id = $1 order by created_at, key', [siteId])).map(keyOut);

export function mountConfig(app: Hono<Env>, deps: AppDeps): void {
  const db: Db = deps.db;
  const now = () => deps.clock.now();
  const viewer = siteAccess(db, 'viewer');
  const owner = siteAccess(db, 'owner');
  const uid = (c: Context<Env>) => c.get('user')!.userId;
  const sid = (c: Context<Env>) => c.get('site').siteId;
  const lock = (q: Queryable, siteId: string, what: string) => q.query('select pg_advisory_xact_lock(hashtext($1))', [`trackmaru:${what}:${siteId}`]);


  app.get('/api/v1/sites/:id/goals', noStore, viewer, async (c) => c.json({ goals: (await listGoals(db, sid(c))).map(goalOut) }));

  app.post('/api/v1/sites/:id/goals', owner, async (c) => {
    const b = await readJson<{ name: string; kind: string; rule: unknown }>(c, 'admin-api', 'GoalCreate');
    if (b instanceof Response) return b;
    const at = now();
    const out = await db.tx(async (q) => {
      await lock(q, sid(c), 'goals');
      const [n] = await q.query<{ n: number }>('select count(*)::int as n from goals where site_id = $1', [sid(c)]);
      if ((n?.n ?? 0) >= MAX_GOALS) return null;
      const [g] = await q.query<GoalRow>(
        'insert into goals(goal_id, site_id, name, kind, rule, created_at) values ($1, $2, $3, $4, $5::jsonb, $6) returning goal_id, name, kind, rule, created_at',
        [uuid(), sid(c), b.name, b.kind, JSON.stringify(b.rule), at],
      );
      await record(q, sid(c), uid(c), at, 'goal', 'create', `goal created (${b.kind})`);
      await annotate(q, sid(c), at, annotationText('Goal created: ', b.name));
      return g!;
    });
    if (!out) return apiError(c, 409, 'conflict');
    return c.json(goalOut(out), 201);
  });

  app.patch('/api/v1/sites/:id/goals/:goal_id', owner, async (c) => {
    const goalId = c.req.param('goal_id') ?? '';
    if (!isConfigId(goalId)) return apiError(c, 404, 'not_found');
    const b = await readJson<{ name?: string; kind?: string; rule?: unknown }>(c, 'admin-api', 'GoalUpdate');
    if (b instanceof Response) return b;
    const at = now();
    const out = await db.tx(async (q) => {
      const [g] = await q.query<GoalRow>(
        `update goals set name = coalesce($3, name), kind = coalesce($4, kind), rule = coalesce($5::jsonb, rule)
         where site_id = $1 and goal_id = $2 returning goal_id, name, kind, rule, created_at`,
        [sid(c), goalId, b.name ?? null, b.kind ?? null, b.rule === undefined ? null : JSON.stringify(b.rule)],
      );
      if (!g) return null;
      const fields = [b.name !== undefined && 'name', b.kind !== undefined && 'kind', b.rule !== undefined && 'rule'].filter(Boolean).join(', ');
      await record(q, sid(c), uid(c), at, 'goal', 'update', `goal ${fields} updated`);
      await annotate(q, sid(c), at, annotationText('Goal updated: ', g.name));
      return g;
    });
    if (!out) return apiError(c, 404, 'not_found');
    return c.json(goalOut(out));
  });

  app.delete('/api/v1/sites/:id/goals/:goal_id', owner, async (c) => {
    const goalId = c.req.param('goal_id') ?? '';
    if (!isConfigId(goalId)) return apiError(c, 404, 'not_found');
    const at = now();
    const ok = await db.tx(async (q) => {
      const [g] = await q.query<{ name: string; kind: string }>('delete from goals where site_id = $1 and goal_id = $2 returning name, kind', [sid(c), goalId]);
      if (!g) return false;
      await record(q, sid(c), uid(c), at, 'goal', 'delete', `goal deleted (${g.kind})`);
      await annotate(q, sid(c), at, annotationText('Goal deleted: ', g.name));
      return true;
    });
    return ok ? c.body(null, 204) : apiError(c, 404, 'not_found');
  });

  // path rules (order = position)

  app.get('/api/v1/sites/:id/path-rules', noStore, viewer, async (c) => c.json({ rules: await listRules(db, sid(c)) }));

  app.put('/api/v1/sites/:id/path-rules', owner, async (c) => {
    const b = await readJson<{ rules: unknown[] }>(c, 'admin-api', 'PathRules');
    if (b instanceof Response) return b;
    const at = now();
    const rules = await db.tx(async (q) => {
      await lock(q, sid(c), 'path_rules');
      await q.query('delete from path_rules where site_id = $1', [sid(c)]);
      for (const [i, r] of b.rules.entries()) {
        await q.query('insert into path_rules(site_id, position, rule) values ($1, $2, $3::jsonb)', [sid(c), i, JSON.stringify(r)]);
      }
      await record(q, sid(c), uid(c), at, 'path_rules', 'update', `path rules replaced (${b.rules.length})`);
      await annotate(q, sid(c), at, `Path rules updated (${b.rules.length})`);
      return listRules(q, sid(c));
    });
    return c.json({ rules });
  });

  // internal CIDRs (matched in memory at ingest; the next collect request reads them)
  const isCidr = validator('common', 'Cidr');

  app.get('/api/v1/sites/:id/internal-ranges', noStore, owner, async (c) => c.json({ cidrs: await listCidrs(db, sid(c)) }));

  app.put('/api/v1/sites/:id/internal-ranges', owner, async (c) => {
    const b = await readJson<{ cidrs: string[] }>(c, 'admin-api', 'InternalRanges');
    if (b instanceof Response) return b;
    const cidrs = [...new Set(b.cidrs)];
    // Every entry must parse with the parser collect uses (BE-M2-CIDR01), and PostgreSQL's stored form must come back
    // as contract Cidr text. A network with host bits set (198.51.100.7/24) is ambiguous: reject instead of widening it.
    if (cidrs.some((x) => !canonicalCidr(x))) return apiError(c, 400, 'validation_failed', { fields: ['/cidrs'] });
    const checked = await db.query<{ canon: string; host_bits: boolean }>(
      `select c::cidr::text as canon, (c::inet <> network(c::inet)::inet) as host_bits from unnest($1::text[]) as c`, [cidrs],
    ).catch(() => null);
    const stored = (r: { canon: string }) => canonicalCidr(r.canon);
    if (!checked || checked.some((r) => r.host_bits || !stored(r) || !isCidr(stored(r)))) {
      return apiError(c, 400, 'validation_failed', { fields: ['/cidrs'] });
    }
    const at = now();
    const out = await db.tx(async (q) => {
      await lock(q, sid(c), 'internal_ranges');
      await q.query('delete from internal_ranges where site_id = $1', [sid(c)]);
      await q.query('insert into internal_ranges(site_id, cidr) select $1, c::cidr from unnest($2::text[]) as c on conflict do nothing', [sid(c), cidrs]);
      await record(q, sid(c), uid(c), at, 'internal_ranges', 'update', `internal ranges replaced (${cidrs.length})`);
      return listCidrs(q, sid(c));
    });
    return c.json({ cidrs: out });
  });

  // custom prop keys (collect stores only registered keys; deleting one stops storing it at once)

  app.get('/api/v1/sites/:id/custom-prop-keys', noStore, viewer, async (c) => {
    return c.json({ keys: await listCustomKeys(db, sid(c)) });
  });

  app.post('/api/v1/sites/:id/custom-prop-keys', owner, async (c) => {
    const b = await readJson<{ key: string; type: string }>(c, 'admin-api', 'CustomPropKeyCreate');
    if (b instanceof Response) return b;
    const at = now();
    const out = await db.tx(async (q) => {
      await lock(q, sid(c), 'custom_prop_keys');
      const [n] = await q.query<{ n: number }>('select count(*)::int as n from custom_prop_keys where site_id = $1', [sid(c)]);
      if ((n?.n ?? 0) >= MAX_CUSTOM_KEYS) return null;
      const [k] = await q.query<KeyRow>(
        'insert into custom_prop_keys(site_id, key, type, created_at) values ($1, $2, $3, $4) on conflict do nothing returning key, type, created_at',
        [sid(c), b.key, b.type, at],
      );
      if (!k) return null;
      await record(q, sid(c), uid(c), at, 'custom_prop_keys', 'create', `custom key ${b.key} added (${b.type})`);
      return k;
    });
    if (!out) return apiError(c, 409, 'conflict');
    return c.json(keyOut(out), 201);
  });

  app.delete('/api/v1/sites/:id/custom-prop-keys/:key', owner, async (c) => {
    const key = c.req.param('key') ?? '';
    if (!CUSTOM_KEY.test(key)) return apiError(c, 404, 'not_found');
    const at = now();
    const ok = await db.tx(async (q) => {
      const r = await q.query('delete from custom_prop_keys where site_id = $1 and key = $2 returning key', [sid(c), key]);
      if (!r.length) return false;
      await record(q, sid(c), uid(c), at, 'custom_prop_keys', 'delete', `custom key ${key} removed`);
      return true;
    });
    return ok ? c.body(null, 204) : apiError(c, 404, 'not_found');
  });

  // config history (newest first, ConfigHistory maxItems 500)
  app.get('/api/v1/sites/:id/config-history', noStore, owner, async (c) => {
    const rows = await db.query<{ change_id: string; at: Date; user_id: string | null; entity: string; action: string; summary: string }>(
      `select change_id, at, user_id, entity, action, summary from site_config_history where site_id = $1 order by at desc, change_id desc limit 500`,
      [sid(c)],
    );
    return c.json({ changes: rows.map((r) => ({ ...r, at: iso(r.at) })) });
  });

  // manual annotations (listing is the query endpoint)
  app.post('/api/v1/sites/:id/annotations', owner, async (c) => {
    const b = await readJson<{ at: string; text: string }>(c, 'admin-api', 'AnnotationCreate');
    if (b instanceof Response) return b;
    const [a] = await db.query<AnnotationRow>(
      `insert into annotations(annotation_id, site_id, at, kind, text, created_by, created_at) values ($1, $2, $3, 'manual', $4, $5, $6)
       returning annotation_id, at, kind, text, created_by`,
      [uuid(), sid(c), b.at, b.text, uid(c), now()],
    );
    return c.json(annotationOut(a!), 201);
  });

  app.delete('/api/v1/sites/:id/annotations/:annotation_id', owner, async (c) => {
    const id = c.req.param('annotation_id') ?? '';
    if (!isConfigId(id)) return apiError(c, 404, 'not_found');
    const [a] = await db.query<{ kind: string }>('select kind from annotations where site_id = $1 and annotation_id = $2', [sid(c), id]);
    if (!a) return apiError(c, 404, 'not_found');
    if (a.kind !== 'manual') return apiError(c, 409, 'conflict'); // automatic annotations are kept (contract: manual only)
    await db.query(`delete from annotations where site_id = $1 and annotation_id = $2 and kind = 'manual'`, [sid(c), id]);
    return c.body(null, 204);
  });
}
