// Unit: kind=config builder (ConfigExport; ADR-017 E9 fail-closed). Real SQL / admin parity is in tests/export.
import { describe, expect, it } from 'vitest';
import { fakeDb } from '../../tests/support/fake-deps.ts';
import { validator } from '../lib/contract.ts';
import { ANNOTATIONS_MAX, AnnotationsOverflow, configExport } from './config.ts';

const SITE = { siteId: '00000000-0000-4000-8000-000000000100', tz: 'America/Los_Angeles', role: 'owner' as const, settings: { respect_signals: true, query_allow: [] } };
const NOW = new Date('2026-11-25T00:00:00Z');
const T = new Date('2026-11-20T00:00:00Z');
const ann = (i: number) => ({ annotation_id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, at: T, kind: 'manual', text: 'release', created_by: null });

function db(annotations: number, tz: string | null = SITE.tz) {
  return fakeDb((sql, params) => {
    if (sql.includes('from sites')) return tz === null ? [] : [{ site_id: SITE.siteId, name: 'S1', timezone: tz, retention_days: 395, settings: SITE.settings, created_at: T }];
    if (sql.includes('from site_origins')) return [{ origin: 'https://site-one.example' }];
    if (sql.includes('from site_keys')) return [{ key_id: '00000000-0000-4000-8000-000000000300', public_key: 'pk_AAAAAAAAAAAAAAAAAAAAAAAA', active: true, created_at: T, revoked_at: null }];
    if (sql.includes('from goals')) return [{ goal_id: '00000000-0000-4000-8000-000000000200', name: 'Resume', kind: 'intent', rule: { type: 'click', kind: 'download', dpath: '/files/resume*' }, created_at: T }];
    if (sql.includes('from path_rules')) return [{ rule: { kind: 'group', name: 'blog', pattern: '/blog/*' } }];
    if (sql.includes('from internal_ranges')) return [{ cidr: '10.0.0.0/8' }];
    if (sql.includes('from custom_prop_keys')) return [{ key: 'plan', type: 'slug', created_at: T }];
    if (sql.includes('count(*)') && sql.includes('from annotations')) return [{ n: annotations }];
    if (sql.includes('from annotations')) return Array.from({ length: Math.min(annotations, Number(params[1])) }, (_, i) => ann(i + 1)); // honours limit $2
    return [];
  });
}

describe('configExport', () => {
  it('ConfigExport: header trackmaru-config (from/to null) + admin serialisations, valid against the schema', async () => {
    const out = (await configExport(db(2), SITE, NOW))!;
    expect(validator('export', 'ConfigExport')(out)).toBe(true);
    expect(out.header).toMatchObject({ format: 'trackmaru-config', from: null, to: null, exported_at: NOW.toISOString(), site_id: SITE.siteId });
    expect(out.site).toMatchObject({ site_id: SITE.siteId, role: 'owner', origins: ['https://site-one.example'] });
    expect(out.internal_ranges).toEqual(['10.0.0.0/8']);
    expect(out.annotations).toHaveLength(2);
    expect(out.annotations[0]).toEqual({ annotation_id: ann(1).annotation_id, at: T.toISOString(), kind: 'manual', text: 'release', created_by: null });
  });
  it('header.tz is the timezone of the same snapshot as site (context tz A, snapshot SiteDetail.timezone B → both B)', async () => {
    const out = (await configExport(db(1, 'Asia/Seoul'), SITE, NOW))!;
    expect(out.site.timezone).toBe('Asia/Seoul');
    expect(out.header.tz).toBe('Asia/Seoul');
  });
  it('a site gone in the snapshot (hard delete after site access) → null (route answers 404)', async () => {
    expect(await configExport(db(1, null), SITE, NOW)).toBeNull();
  });
  it(`E9: exactly ${ANNOTATIONS_MAX} annotations still export; one more is a failure (never a silent truncation)`, async () => {
    expect((await configExport(db(ANNOTATIONS_MAX), SITE, NOW))!.annotations).toHaveLength(ANNOTATIONS_MAX);
    await expect(configExport(db(ANNOTATIONS_MAX + 1), SITE, NOW)).rejects.toThrow(/annotations exceed 10000 \(no partial export\)/); // the explicit cap, not only the schema layer
  });
  it('E9 log input (ADR-017): the failure carries the exact stored count of the snapshot (the route logs site_id + count only)', async () => {
    const e = await configExport(db(12_345), SITE, NOW).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(AnnotationsOverflow);
    expect((e as AnnotationsOverflow).count).toBe(12_345);
  });
  it('fail-closed: anything outside ConfigExport (e.g. a stored value the schema refuses) is a failure, not a partial file', async () => {
    const bad = fakeDb((sql) => (sql.includes('from internal_ranges') ? [{ cidr: '10.0.0.0/8' }] : sql.includes('from sites')
      ? [{ site_id: SITE.siteId, name: '', timezone: SITE.tz, retention_days: 395, settings: SITE.settings, created_at: T }] : []));
    await expect(configExport(bad, SITE, NOW)).rejects.toThrow(/ConfigExport/);
  });
});
