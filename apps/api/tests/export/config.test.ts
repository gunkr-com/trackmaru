// M3-09 GET …/export?kind=config (I-EXP-06, ADR-017 headers) on a real PostgreSQL test DB: every part equals the
// matching admin GET, and no secret (password / session / invite / setup-token hashes, cookies, member logins) leaks.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { validator } from '../../src/lib/contract.ts';
import { Client, addMember, createSite, setupOwner } from '../support/auth.ts';
import { createTestDb, type TestDb } from '../support/db.ts';
import { dumpDb } from '../support/fixtures.ts';
import { startTestServer, type TestServer } from '../support/server.ts';

describe('export kind=config (stage M2)', () => {
  let db: TestDb;
  let srv: TestServer;
  let owner: Client;
  let viewer: Client;
  let site: string;
  const raw = (who: Client, qs: string) => srv.req('GET', `/api/v1/sites/${site}/export?${qs}`, { headers: { cookie: `tm_session=${who.cookie}` } });

  beforeAll(async () => {
    db = await createTestDb();
    srv = await startTestServer(db, { stage: 'M2' });
    owner = await setupOwner(srv, db);
    site = (await createSite(owner)).site.site_id;
    let t = Date.parse('2026-11-24T00:00:00Z');
    const step = () => srv.setNow((t += 1000));
    step();
    expect((await owner.post(`/api/v1/sites/${site}/goals`, { name: 'Resume download click', kind: 'intent', rule: { type: 'click', kind: 'download', dpath: '/files/resume*' } })).status).toBe(201);
    step();
    expect((await owner.put(`/api/v1/sites/${site}/path-rules`, { rules: [{ kind: 'normalize', pattern: '/order/:id' }, { kind: 'group', name: 'blog', pattern: '/blog*' }] })).status).toBe(200);
    step();
    expect((await owner.put(`/api/v1/sites/${site}/internal-ranges`, { cidrs: ['10.0.0.0/8', '2001:db8::/32'] })).status).toBe(200);
    step();
    expect((await owner.post(`/api/v1/sites/${site}/custom-prop-keys`, { key: 'plan', type: 'slug' })).status).toBe(201);
    step();
    expect((await owner.post(`/api/v1/sites/${site}/annotations`, { at: '2026-11-20T12:00:00Z', text: 'campaign start' })).status).toBe(201);
    srv.setNow('2026-11-25T00:00:00Z');
    viewer = await addMember(owner, site, 'viewer_one', 'viewer'); // after the clock move: an older session would idle-expire
  });
  afterAll(async () => {
    await srv.close();
    await db.drop();
  });

  it('200 JSON ConfigExport with the common download headers', async () => {
    const r = await raw(owner, 'kind=config');
    expect(r.status).toBe(200);
    expect(r.headers['content-type']).toBe('application/json');
    expect(r.headers['content-disposition']).toBe('attachment; filename="trackmaru-config.json"');
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    const body = r.json();
    const v = validator('export', 'ConfigExport');
    expect(v(body), JSON.stringify(v.errors)).toBe(true);
    expect(body.header).toEqual({
      format: 'trackmaru-config', format_version: 1, contract: 2, metrics_version: 2, site_id: site, tz: 'America/Los_Angeles',
      exported_at: '2026-11-25T00:00:00.000Z', from: null, to: null,
    });
  });

  it('I-EXP-06: site, goals, path rules, internal ranges, custom keys equal the admin GETs; annotations = manual + automatic ones', async () => {
    const body = (await raw(owner, 'kind=config')).json();
    expect(body.site).toEqual((await owner.get(`/api/v1/sites/${site}`)).json());
    expect(body.goals).toEqual((await owner.get(`/api/v1/sites/${site}/goals`)).json().goals);
    expect(body.path_rules).toEqual((await owner.get(`/api/v1/sites/${site}/path-rules`)).json().rules);
    expect(body.internal_ranges).toEqual((await owner.get(`/api/v1/sites/${site}/internal-ranges`)).json().cidrs);
    expect(body.custom_prop_keys).toEqual((await owner.get(`/api/v1/sites/${site}/custom-prop-keys`)).json().keys);
    expect(body.goals).toHaveLength(1);
    expect(body.path_rules).toHaveLength(2);
    expect(body.internal_ranges).toEqual(['10.0.0.0/8', '2001:db8::/32']);
    const stored = (await db.admin(`select annotation_id::text as id from trackmaru.annotations where site_id = $1 order by at, annotation_id`, [site])).rows;
    expect(body.annotations.map((a: { annotation_id: string }) => a.annotation_id)).toEqual(stored.map((s) => s.id));
    expect(body.annotations.map((a: { kind: string }) => a.kind)).toContain('manual');
    expect(body.annotations.length).toBeGreaterThan(1); // config changes add automatic annotations too
  });

  it('I-EXP-06: no secrets — no password/session/invite/token hash, cookie, CSRF token or member login', async () => {
    const text = (await raw(owner, 'kind=config')).text;
    const dump = await db.admin(`select password_hash from trackmaru.users where password_hash is not null
      union all select session_hash from trackmaru.user_sessions union all select invite_hash from trackmaru.site_invites
      union all select token_hash from trackmaru.setup_tokens`);
    expect(dump.rows.length).toBeGreaterThan(2);
    for (const r of dump.rows) expect(text).not.toContain(String(Object.values(r)[0]));
    for (const s of [owner.cookie!, viewer.cookie!, owner.csrf!, 'viewer_one', 'owner_one']) expect(text).not.toContain(s);
    expect(await dumpDb(db)).toContain('viewer_one'); // the login exists in the DB, so its absence above is meaningful
    expect(text).not.toMatch(/"members"|"user_id"|"login"/);
  });

  it('owner only: viewer 403', async () => {
    const r = await raw(viewer, 'kind=config');
    expect(r.status).toBe(403);
    expect(r.json()).toEqual({ error: 'forbidden' });
  });

  it('E9 (ADR-017): more than 10000 annotations → 500 internal JSON, never a truncated config', async () => {
    const big = (await createSite(owner, { name: 'Big' })).site.site_id;
    await db.admin(`insert into trackmaru.annotations (annotation_id, site_id, at, kind, text, created_by, created_at)
      select gen_random_uuid(), $1, timestamptz '2026-11-20T00:00:00Z' + g * interval '1 second', 'manual', 'n', null, now()
      from generate_series(1, 10001) g`, [big]);
    const r = await srv.req('GET', `/api/v1/sites/${big}/export?kind=config`, { headers: { cookie: `tm_session=${owner.cookie}` } });
    expect(r.status).toBe(500);
    expect(r.headers['content-type']).toContain('application/json');
    expect(r.json()).toEqual({ error: 'internal' });
    expect(r.headers['content-disposition']).toBeUndefined();
  });

  it('E9 log (ADR-017): exactly one error line with the site ID and the count only — no annotation text, secret or visitor ID', async () => {
    const big = (await createSite(owner, { name: 'Big2' })).site.site_id;
    await db.admin(`insert into trackmaru.annotations (annotation_id, site_id, at, kind, text, created_by, created_at)
      select gen_random_uuid(), $1, timestamptz '2026-11-20T00:00:00Z' + g * interval '1 second', 'manual', 'note-marker-e9', null, now()
      from generate_series(1, 10003) g`, [big]);
    const from = srv.logs.length;
    expect((await srv.req('GET', `/api/v1/sites/${big}/export?kind=config`, { headers: { cookie: `tm_session=${owner.cookie}` } })).status).toBe(500);
    const lines = srv.logs.slice(from).map((l) => JSON.parse(l) as Record<string, unknown>);
    const e9 = lines.filter((l) => l.event === 'export_config_annotations_overflow');
    expect(e9).toHaveLength(1);
    expect(Object.keys(e9[0]!).sort()).toEqual(['count', 'event', 'level', 'site_id', 't']);
    expect(e9[0]).toMatchObject({ level: 'error', site_id: big, count: 10003 });
    expect(lines.filter((l) => l.event === 'unhandled_error')).toHaveLength(0); // the E9 line is the record, not a generic crash
    const all = srv.logs.slice(from).join('\n');
    for (const leak of ['note-marker-e9', owner.cookie, 'tm_session', 'anon_id']) expect(all).not.toContain(leak);
  });

  it('config takes no range or endpoint: 400 validation_failed', async () => {
    expect((await raw(owner, 'kind=config&from=2026-11-20&to=2026-11-20')).json()).toEqual({ error: 'validation_failed', fields: ['/from', '/to'] });
  });
});
