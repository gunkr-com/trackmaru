// M3-09 AGY review M2-A (agy-m3-export-r1 §4.2): events keyset batches (BATCH = 1000) on a real PostgreSQL.
// 2010 rows → three batches. Batch boundary 1 falls inside a group of rows sharing one exact timestamp; boundary 2
// inside a sub-millisecond tie group (µs precision, finer than a JS Date). Another site has rows at the very same
// timestamps. The export must equal the stored rows ordered (occurred_at, event_id): nothing lost, nothing twice.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, createSite, setupOwner } from '../support/auth.ts';
import { createTestDb, type TestDb } from '../support/db.ts';
import { startTestServer, type TestServer } from '../support/server.ts';

type Row = { id: string; at: string };
const uuid = (site: string, i: number) => `${site}0000000-0000-4000-8000-${String(i).padStart(12, '0')}`;

// Site A: 995 distinct ms, 12 at one exact instant (positions 995–1006 straddle index 1000), 988 distinct ms, then
// 2 @ +100 µs, 6 @ +500 µs (positions 1997–2002 straddle index 2000), 7 @ +900 µs → 2010 rows.
function siteARows(): Row[] {
  const rows: Row[] = [];
  let i = 0;
  const ms = (base: string, k: number) => new Date(Date.parse(base) + k).toISOString().replace('T', ' ').replace('Z', '+00');
  for (let k = 0; k < 995; k++) rows.push({ id: uuid('a', i++), at: ms('2026-11-20T01:00:00Z', k) });
  for (let k = 0; k < 12; k++) rows.push({ id: uuid('a', i++), at: '2026-11-20 02:00:00+00' });
  for (let k = 0; k < 988; k++) rows.push({ id: uuid('a', i++), at: ms('2026-11-20T02:30:00Z', k) });
  for (const [n, us] of [[2, '000100'], [6, '000500'], [7, '000900']] as const) {
    for (let k = 0; k < n; k++) rows.push({ id: uuid('a', i++), at: `2026-11-20 03:00:00.${us}+00` });
  }
  return rows;
}
// Site B: rows at site A's tie instants (ids interleave with A's), which an export of A must never contain.
const siteBRows = (): Row[] => ['2026-11-20 02:00:00+00', '2026-11-20 03:00:00.000500+00', '2026-11-20 03:00:00.000100+00']
  .flatMap((at, g) => Array.from({ length: 5 }, (_, k) => ({ id: uuid('b', g * 10 + k), at })));

describe('export kind=events keyset batches on a real PostgreSQL (> 2 × BATCH rows)', () => {
  let db: TestDb;
  let srv: TestServer;
  let owner: Client;
  let a: string;
  let b: string;

  async function insert(siteId: string, rows: Row[]) {
    // Ids are shuffled before insert so the physical order is not the export order.
    const shuffled = [...rows].sort((x, y) => (x.id.split('').reverse().join('') < y.id.split('').reverse().join('') ? -1 : 1));
    await db.admin(
      `insert into trackmaru.events (site_id, event_id, type, occurred_at, received_at, anon_id, id_persistence, session_id, page_id,
         seq, path, is_bot, is_internal, sdk_version, contract_version, props)
       select $1, e.id, 'custom', e.at, e.at, '00000000-0000-4000-8000-000000000011', 'persistent',
         '00000000-0000-4000-8000-000000000021', '00000000-0000-4000-8000-000000000032', 1, '/k', false, false, '0.1.0', 1,
         '{"name":"k"}'::jsonb
       from unnest($2::uuid[], $3::timestamptz[]) as e(id, at)`,
      [siteId, shuffled.map((r) => r.id), shuffled.map((r) => r.at)],
    );
  }
  const stored = async (siteId: string) => (await db.admin(
    `select event_id::text as id, occurred_at::text as at from trackmaru.events where site_id = $1 order by occurred_at, event_id`, [siteId],
  )).rows as Row[];

  beforeAll(async () => {
    db = await createTestDb();
    srv = await startTestServer(db, { stage: 'M2' });
    owner = await setupOwner(srv, db);
    a = (await createSite(owner, { name: 'A', timezone: 'UTC' })).site.site_id;
    b = (await createSite(owner, { name: 'B', timezone: 'UTC' })).site.site_id;
    await insert(a, siteARows());
    await insert(b, siteBRows());
  });
  afterAll(async () => {
    await srv.close();
    await db.drop();
  });

  it('the fixture really puts both batch boundaries inside tie groups (exact instant; sub-millisecond instant)', async () => {
    const rows = await stored(a);
    expect(rows).toHaveLength(2010);
    expect(rows[999]!.at).toBe(rows[1000]!.at); // boundary 1: same exact timestamp on both sides
    expect(rows[999]!.at).toBe('2026-11-20 02:00:00+00');
    expect(rows[1999]!.at).toBe(rows[2000]!.at); // boundary 2: same µs timestamp on both sides
    expect(rows[1999]!.at).toBe('2026-11-20 03:00:00.0005+00');
    expect(rows[1995]!.at).toBe('2026-11-20 03:00:00.0001+00'); // same millisecond, earlier µs: lost / repeated by a ms keyset
  });

  it('events JSONL = the stored rows of this site in (occurred_at, event_id) order: none lost, none repeated, no other site', async () => {
    const r = await srv.req('GET', `/api/v1/sites/${a}/export?kind=events&from=2026-11-20&to=2026-11-20`, { headers: { cookie: `tm_session=${owner.cookie}` } });
    expect(r.status).toBe(200);
    expect(r.text.endsWith('\n')).toBe(true);
    const ids = r.text.slice(0, -1).split('\n').slice(1).map((l) => (JSON.parse(l) as { event_id: string }).event_id);
    expect(ids).toHaveLength(2010);
    expect(new Set(ids).size).toBe(2010);
    expect(ids.some((id) => id.startsWith('b'))).toBe(false);
    expect(ids).toEqual((await stored(a)).map((x) => x.id));
  });
});
