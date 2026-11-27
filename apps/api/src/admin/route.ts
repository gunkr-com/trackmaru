// Site management (admin-api 경로). M1 rows here; M2-05 rows in ./config.ts and the M3 ledger-first deletions below
// (both stage 'M2' only: an M1 test app keeps its M1 surface).
import type { Context, Hono } from 'hono';
import { PRIVACY } from '@trackmaru/contracts/constants';
import type { Db, Queryable } from '../db/pool.ts';
import { siteAccess } from '../http/access.ts';
import { readJson } from '../http/json.ts';
import { randomToken, sha256hex, uuid } from '../lib/crypto.ts';
import { apiError, noStore } from '../lib/http.ts';
import { requireUser } from '../auth/csrf.ts';
import { stageOf, type AppDeps, type Env, type Role } from '../types.ts';
import { annotate, mountConfig, record } from './config.ts';
import { LedgerUnavailable } from '../ledger/service.ts';

const ALNUM = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const INVITE_TTL_MS = 7 * 86_400_000;
const FORBIDDEN_EXACT = new Set<string>(PRIVACY.forbidden_custom_prop_keys);
const FORBIDDEN_SEGMENT = new RegExp(PRIVACY.forbidden_query_key_segment_pattern);
const REJECTION_KEYS = ['unknown_field', 'missing_field', 'invalid_value', 'malformed_batch', 'too_large', 'origin_denied', 'rate_limited', 'quota_exceeded'] as const;

export function forbiddenQueryKeys(keys: readonly string[]): string[] {
  return keys.filter((k) => FORBIDDEN_EXACT.has(k) || FORBIDDEN_SEGMENT.test(k));
}

const DAY_MS = 86_400_000;

export function installState(lastReceived: Date | null, recentRejections: number, now: number): 'waiting' | 'receiving' | 'rejected' {
  if (lastReceived && now - lastReceived.getTime() <= DAY_MS) return 'receiving';
  return recentRejections > 0 ? 'rejected' : 'waiting';
}

function newPublicKey(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return `pk_${[...bytes].map((b) => ALNUM[b % 62]).join('')}`;
}

const iso = (d: Date | null) => (d ? d.toISOString() : null);

export async function siteDetail(q: Queryable, siteId: string, role: Role) {
  const [s] = await q.query<{ site_id: string; name: string; timezone: string; retention_days: number; settings: unknown; created_at: Date }>(
    'select site_id, name, timezone, retention_days, settings, created_at from sites where site_id = $1',
    [siteId],
  );
  const origins = await q.query<{ origin: string }>('select origin from site_origins where site_id = $1 order by origin', [siteId]);
  const keys = await q.query<{ key_id: string; public_key: string; active: boolean; created_at: Date; revoked_at: Date | null }>(
    'select key_id, public_key, active, created_at, revoked_at from site_keys where site_id = $1 order by created_at desc, key_id limit 20',
    [siteId],
  );
  return {
    site_id: s!.site_id, name: s!.name, timezone: s!.timezone, retention_days: s!.retention_days, settings: s!.settings,
    origins: origins.map((o) => o.origin), keys: keys.map(keyOut), role, created_at: iso(s!.created_at),
  };
}

const keyOut = (k: { key_id: string; public_key: string; active: boolean; created_at: Date; revoked_at: Date | null }) => ({
  key_id: k.key_id, public_key: k.public_key, active: k.active, created_at: iso(k.created_at), revoked_at: iso(k.revoked_at),
});

async function tzKnown(q: Queryable, tz: string): Promise<boolean> {
  const [r] = await q.query<{ ok: boolean }>('select exists(select 1 from pg_timezone_names where name = $1) as ok', [tz]);
  return !!r?.ok;
}

async function memberList(q: Queryable, siteId: string, now: Date) {
  const rows = await q.query<{ user_id: string; login: string; role: Role; pending: boolean }>(
    `select u.user_id, u.login, m.role, false as pending from site_members m join users u on u.user_id = m.user_id where m.site_id = $1
     union all
     select u.user_id, u.login, i.role, true as pending from site_invites i join users u on u.user_id = i.user_id
     where i.site_id = $1 and i.accepted_at is null and i.expires_at > $2
       and not exists (select 1 from site_members m where m.site_id = i.site_id and m.user_id = i.user_id)
     order by login`,
    [siteId, now],
  );
  return { members: rows };
}

export function mountAdmin(app: Hono<Env>, deps: AppDeps): void {
  const db: Db = deps.db;
  const now = () => deps.clock.now();
  const viewer = siteAccess(db, 'viewer');
  const owner = siteAccess(db, 'owner');
  const uid = (c: Context<Env>) => c.get('user')!.userId;

  app.get('/api/v1/sites', noStore, requireUser, async (c) => {
    const sites = await db.query<{ site_id: string; name: string; timezone: string; role: Role; last: Date | null; created_at: Date }>(
      `select s.site_id, s.name, s.timezone, m.role, s.created_at,
         (select max(e.received_at) from events e where e.site_id = s.site_id) as last
       from sites s join site_members m on m.site_id = s.site_id
       where m.user_id = $1 and s.deleted_at is null order by s.created_at, s.site_id`,
      [uid(c)],
    );
    return c.json({
      sites: sites.map((s) => ({ site_id: s.site_id, name: s.name, timezone: s.timezone, role: s.role, last_received_at: iso(s.last), created_at: iso(s.created_at) })),
    });
  });

  app.post('/api/v1/sites', requireUser, async (c) => {
    const b = await readJson<{ name: string; timezone: string; origins: string[]; retention_days?: number }>(c, 'admin-api', 'SiteCreate');
    if (b instanceof Response) return b;
    if (!(await tzKnown(db, b.timezone))) return apiError(c, 400, 'validation_failed', { fields: ['/timezone'] });
    const siteId = uuid();
    const keyId = uuid();
    const at = now();
    await db.tx(async (q) => {
      await q.query('insert into sites(site_id, name, timezone, retention_days, created_at) values ($1, $2, $3, $4, $5)', [siteId, b.name, b.timezone, b.retention_days ?? 395, at]);
      await q.query('insert into site_keys(key_id, site_id, public_key, created_at) values ($1, $2, $3, $4)', [keyId, siteId, newPublicKey(), at]);
      for (const o of new Set(b.origins)) await q.query('insert into site_origins(site_id, origin) values ($1, $2)', [siteId, o]);
      await q.query(`insert into site_members(site_id, user_id, role) values ($1, $2, 'owner')`, [siteId, uid(c)]);
      await record(q, siteId, uid(c), at, 'site', 'create', 'site created');
    });
    const site = await siteDetail(db, siteId, 'owner');
    return c.json({ site, key: site.keys.find((k) => k.key_id === keyId) }, 201);
  });

  app.get('/api/v1/sites/:id', noStore, viewer, async (c) => c.json(await siteDetail(db, c.get('site').siteId, c.get('site').role)));

  app.patch('/api/v1/sites/:id', owner, async (c) => {
    const b = await readJson<{ name?: string; timezone?: string; retention_days?: number; settings?: { respect_signals: boolean; query_allow: string[] } }>(
      c, 'admin-api', 'SiteUpdate',
    );
    if (b instanceof Response) return b;
    if (b.timezone !== undefined && !(await tzKnown(db, b.timezone))) return apiError(c, 400, 'validation_failed', { fields: ['/timezone'] });
    if (b.settings && forbiddenQueryKeys(b.settings.query_allow).length) return apiError(c, 400, 'forbidden_prop_key', { fields: ['/settings/query_allow'] });
    const sid = c.get('site').siteId;
    const at = now();
    await db.tx(async (q) => {
      if (b.name !== undefined || b.timezone !== undefined) {
        await q.query('update sites set name = coalesce($2, name), timezone = coalesce($3, timezone) where site_id = $1', [sid, b.name ?? null, b.timezone ?? null]);
        await record(q, sid, uid(c), at, 'site', 'update', [b.name !== undefined && 'name', b.timezone !== undefined && 'timezone'].filter(Boolean).join(', ') + ' updated');
        if (b.timezone !== undefined) await annotate(q, sid, at, `Time zone changed to ${b.timezone}`);
      }
      if (b.settings) {
        await q.query('update sites set settings = $2::jsonb where site_id = $1', [sid, JSON.stringify({ respect_signals: b.settings.respect_signals, query_allow: [...new Set(b.settings.query_allow)] })]);
        await record(q, sid, uid(c), at, 'settings', 'update', 'settings updated');
      }
      if (b.retention_days !== undefined) {
        await q.query('update sites set retention_days = $2 where site_id = $1', [sid, b.retention_days]);
        await record(q, sid, uid(c), at, 'retention', 'update', `retention set to ${b.retention_days} days`);
      }
    });
    return c.json(await siteDetail(db, sid, 'owner'));
  });

  app.post('/api/v1/sites/:id/keys', owner, async (c) => {
    const b = await readJson<{ revoke_key_id: string | null }>(c, 'admin-api', 'KeyRotateRequest');
    if (b instanceof Response) return b;
    const sid = c.get('site').siteId;
    const at = now();
    const keyId = uuid();
    const out = await db.tx(async (q) => {
      if (b.revoke_key_id) {
        const r = await q.query('update site_keys set active = false, revoked_at = $3 where key_id = $1 and site_id = $2 and active returning key_id', [b.revoke_key_id, sid, at]);
        if (r.length === 0) return null;
      }
      await q.query('insert into site_keys(key_id, site_id, public_key, created_at) values ($1, $2, $3, $4)', [keyId, sid, newPublicKey(), at]);
      await record(q, sid, uid(c), at, 'keys', 'create', b.revoke_key_id ? 'key rotated (previous key revoked)' : 'key added');
      await annotate(q, sid, at, b.revoke_key_id ? 'Site key rotated' : 'Site key added');
      return (await q.query<{ key_id: string; public_key: string; active: boolean; created_at: Date; revoked_at: Date | null }>(
        'select key_id, public_key, active, created_at, revoked_at from site_keys where key_id = $1', [keyId],
      ))[0]!;
    });
    if (!out) return apiError(c, 404, 'not_found');
    return c.json(keyOut(out), 201);
  });

  app.put('/api/v1/sites/:id/origins', owner, async (c) => {
    const b = await readJson<{ origins: string[] }>(c, 'admin-api', 'OriginsPut');
    if (b instanceof Response) return b;
    const sid = c.get('site').siteId;
    const origins = [...new Set(b.origins)];
    await db.tx(async (q) => {
      await q.query('delete from site_origins where site_id = $1', [sid]);
      for (const o of origins) await q.query('insert into site_origins(site_id, origin) values ($1, $2)', [sid, o]);
      await record(q, sid, uid(c), now(), 'origins', 'update', `origins replaced (${origins.length})`);
    });
    return c.json(await siteDetail(db, sid, 'owner'));
  });

  app.get('/api/v1/sites/:id/install-status', noStore, viewer, async (c) => {
    const { siteId } = c.get('site');
    const at = now();
    const [last] = await db.query<{ last: Date | null }>('select max(received_at) as last from events where site_id = $1', [siteId]);
    // INST-01: exact rolling window [now − 24 h, now] on server receive time (inclusive, like `receiving`).
    const rej = await db.query<{ reason: string; n: number }>(
      `select reason, sum(n)::int as n from ingest_rejection_window
       where site_id = $1 and at >= $2::timestamptz and at <= $3::timestamptz group by reason`,
      [siteId, new Date(at.getTime() - DAY_MS), at],
    );
    const counts = Object.fromEntries(REJECTION_KEYS.map((k) => [k, rej.find((r) => r.reason === k)?.n ?? 0]));
    const total = Object.values(counts).reduce((a, b) => a + b, 0);
    return c.json({ state: installState(last?.last ?? null, total, at.getTime()), last_received_at: iso(last?.last ?? null), recent_rejections: counts });
  });

  app.get('/api/v1/sites/:id/members', noStore, owner, async (c) => c.json(await memberList(db, c.get('site').siteId, now())));

  app.post('/api/v1/sites/:id/members', owner, async (c) => {
    const b = await readJson<{ login: string; role: Role }>(c, 'admin-api', 'MemberInvite');
    if (b instanceof Response) return b;
    const sid = c.get('site').siteId;
    const at = now();
    const token = randomToken();
    const expires = new Date(at.getTime() + INVITE_TTL_MS);
    const out = await db.tx(async (q) => {
      // API-m03: same-site invites are serialised (one pending invite per user and site); a new login created by a
      // concurrent invite on another site is reused, never overwritten (on conflict do nothing, then re-read).
      await q.query('select pg_advisory_xact_lock(hashtext($1))', [`trackmaru:members:${sid}`]);
      await q.query('insert into users(user_id, login, password_hash) values ($1, $2, null) on conflict (login) do nothing', [uuid(), b.login]);
      const [u] = await q.query<{ user_id: string }>('select user_id from users where login = $1', [b.login]);
      if (!u) throw new Error('invited user row missing after upsert');
      const member = await q.query('select 1 from site_members where site_id = $1 and user_id = $2', [sid, u.user_id]);
      if (member.length) return null;
      await q.query('delete from site_invites where site_id = $1 and user_id = $2 and accepted_at is null', [sid, u.user_id]);
      await q.query('insert into site_invites(invite_hash, site_id, user_id, role, created_at, expires_at) values ($1, $2, $3, $4, $5, $6)', [sha256hex(token), sid, u.user_id, b.role, at, expires]);
      await record(q, sid, uid(c), at, 'members', 'create', `member invited (${b.role})`);
      return u.user_id;
    });
    if (!out) return apiError(c, 409, 'conflict');
    return c.json({ user_id: out, invite_token: token, expires_at: expires.toISOString() }, 201);
  });

  const changeMember = async (c: Context<Env>, role: Role | null) => {
    const sid = c.get('site').siteId;
    const target = c.req.param('user_id') ?? '';
    const res = await db.tx(async (q) => {
      await q.query('select pg_advisory_xact_lock(hashtext($1))', [`trackmaru:members:${sid}`]);
      const [m] = await q.query<{ role: Role }>('select role from site_members where site_id = $1 and user_id::text = $2', [sid, target]);
      if (!m) return 'missing' as const;
      if (m.role === 'owner' && role !== 'owner') {
        const [n] = await q.query<{ n: number }>(`select count(*)::int as n from site_members where site_id = $1 and role = 'owner'`, [sid]);
        if ((n?.n ?? 0) <= 1) return 'last_owner' as const;
      }
      if (role) await q.query('update site_members set role = $3 where site_id = $1 and user_id::text = $2', [sid, target, role]);
      else {
        await q.query('delete from site_members where site_id = $1 and user_id::text = $2', [sid, target]);
        await q.query('delete from site_invites where site_id = $1 and user_id::text = $2 and accepted_at is null', [sid, target]);
      }
      await record(q, sid, uid(c), now(), 'members', role ? 'update' : 'delete', role ? `member role set to ${role}` : 'member removed');
      return 'ok' as const;
    });
    if (res === 'missing') return apiError(c, 404, 'not_found');
    if (res === 'last_owner') return apiError(c, 409, 'conflict');
    return null;
  };

  app.patch('/api/v1/sites/:id/members/:user_id', owner, async (c) => {
    const b = await readJson<{ role: Role }>(c, 'admin-api', 'MemberRoleUpdate');
    if (b instanceof Response) return b;
    const err = await changeMember(c, b.role);
    return err ?? c.json(await memberList(db, c.get('site').siteId, now()));
  });

  app.delete('/api/v1/sites/:id/members/:user_id', owner, async (c) => {
    const err = await changeMember(c, null);
    return err ?? c.body(null, 204);
  });

  if (stageOf(deps) === 'M2') {
    mountConfig(app, deps); // M2-05 routes are 404 on an M1 app (Q10 / ADR-015)
    mountDeletions(app, deps);
  }
}

// M3-01 ledger-first deletions (ADR-012, plan §6.6). 202 DeletionAccepted only after the ledger line is fsynced AND
// the DB transaction committed; any ledger trouble → 503 'unavailable' (the process is fail-closed from then on).
// Site DELETE body (ADR-007 addendum): Origin → session → CSRF → Content-Type (authGate) → membership/role (owner) →
// SiteDeleteRequest schema → confirm_name exactly equal to the name (no trim / case / NFC) → ledger.
function mountDeletions(app: Hono<Env>, deps: AppDeps): void {
  const owner = siteAccess(deps.db, 'owner');
  const run = async (c: Context<Env>, op: (d: NonNullable<AppDeps['deletions']>) => Promise<number>) => {
    if (!deps.deletions) return apiError(c, 503, 'unavailable');
    try {
      const seq = await op(deps.deletions);
      deps.logger.info('deletion_accepted', { site_id: c.get('site').siteId, ledger_seq: seq });
      return c.json({ ledger_seq: seq }, 202);
    } catch (e) {
      if (e instanceof LedgerUnavailable) return apiError(c, 503, 'unavailable');
      throw e;
    }
  };

  app.post('/api/v1/sites/:id/visitor-deletions', owner, async (c) => {
    const b = await readJson<{ anon_id: string }>(c, 'admin-api', 'VisitorDeletionRequest');
    if (b instanceof Response) return b;
    return run(c, (d) => d.deleteVisitor(c.get('site').siteId, b.anon_id));
  });

  app.delete('/api/v1/sites/:id', owner, async (c) => {
    const b = await readJson<{ confirm_name: string }>(c, 'admin-api', 'SiteDeleteRequest');
    if (b instanceof Response) return b;
    const [s] = await deps.db.query<{ name: string }>('select name from sites where site_id = $1', [c.get('site').siteId]);
    if (!s || s.name !== b.confirm_name) return apiError(c, 400, 'validation_failed', { fields: ['/confirm_name'] });
    return run(c, (d) => d.deleteSite(c.get('site').siteId));
  });
}
