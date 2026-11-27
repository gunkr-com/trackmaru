import { describe, expect, it } from 'vitest';
import { check, listJson, readJson } from './helpers';

// Every example payload under contracts/examples/<area>/<Def>[.<variant>].json must validate against
// <area>-api.schema.json#/$defs/<Def>. Files named *.invalid.json must NOT validate.
const AREAS: Record<string, string> = {
  ingest: 'ingest-api.schema.json',
  query: 'query-api.schema.json',
  admin: 'admin-api.schema.json',
  export: 'export.schema.json',
};

for (const [area, file] of Object.entries(AREAS)) {
  describe(`examples/${area}`, () => {
    const names = listJson(`examples/${area}`);
    it('has examples', () => expect(names.length).toBeGreaterThan(0));
    it.each(names)('%s', (name) => {
      const def = name.split('.')[0];
      const errors = check(file, def, readJson(`examples/${area}/${name}`));
      if (name.endsWith('.invalid.json')) expect(errors.length).toBeGreaterThan(0);
      else expect(errors).toEqual([]);
    });
  });
}

describe('ratio semantics', () => {
  const r = (o: Record<string, unknown>) => check('common.schema.json', 'Ratio', o);
  it('den 0 requires rate null', () => {
    expect(r({ num: 0, den: 0, den_type: 'session', low_sample: true, rate: null })).toEqual([]);
    expect(r({ num: 0, den: 0, den_type: 'session', low_sample: true, rate: 0 }).length).toBeGreaterThan(0);
  });
  it('den > 0 requires numeric rate in [0,1]', () => {
    expect(r({ num: 1, den: 3, den_type: 'session', low_sample: true, rate: 1 / 3 })).toEqual([]);
    expect(r({ num: 1, den: 3, den_type: 'session', low_sample: true, rate: null }).length).toBeGreaterThan(0);
    expect(r({ num: 4, den: 3, den_type: 'session', low_sample: true, rate: 4 / 3 }).length).toBeGreaterThan(0);
  });
});

describe('ingest batch', () => {
  const b = (n: number) => ({ k: 'pk_AbCdEfGhIjKlMnOpQrStUvWx', v: 1, sdk: '0.1.0', sent_at: 1795716000000, events: Array.from({ length: n }, () => ({})) });
  it('envelope accepts 1..50 opaque events (per-event validation is separate)', () => {
    expect(check('ingest-api.schema.json', 'IngestBatch', b(1))).toEqual([]);
    expect(check('ingest-api.schema.json', 'IngestBatch', b(50))).toEqual([]);
    expect(check('ingest-api.schema.json', 'IngestBatch', b(0)).length).toBeGreaterThan(0);
    expect(check('ingest-api.schema.json', 'IngestBatch', b(51)).length).toBeGreaterThan(0);
  });
  it('rejects a site_id on the envelope', () => {
    expect(check('ingest-api.schema.json', 'IngestBatch', { ...b(1), site_id: 'x' }).length).toBeGreaterThan(0);
  });
});

describe('admin: forbidden custom prop keys cannot be registered (FX-07n)', () => {
  it.each(['email', 'phone', 'name', 'password', 'token', 'ip', 'user_id'])('%s rejected', (key) => {
    expect(check('admin-api.schema.json', 'CustomPropKeyCreate', { key, type: 'slug' }).length).toBeGreaterThan(0);
  });
  it('plan accepted', () => {
    expect(check('admin-api.schema.json', 'CustomPropKeyCreate', { key: 'plan', type: 'slug' })).toEqual([]);
  });
});

// ---- AGY precheck (agy-contract-precheck.md) regression tests ----
import { readJson as rj } from './helpers';
const K = rj<{ privacy: { forbidden_key_segment_pattern: string; forbidden_query_key_segment_pattern: string } }>('constants.json');

describe('PII-01: export rows carry sanitized, type-specific props only', () => {
  const row = (type: string, props: unknown) => ({ ...rj<Record<string, unknown>>('examples/export/ExportEventRow.json'), type, props });
  it('stored custom attrs accept slug/number/bool only', () => {
    expect(check('export.schema.json', 'ExportEventRow', row('custom', { name: 'signup', interactive: true, attrs: { plan: 'basic', seats: 3, annual: true } }))).toEqual([]);
    expect(check('export.schema.json', 'ExportEventRow', row('custom', { name: 'signup', interactive: true, attrs: { email: 'a@example.com' } })).length).toBeGreaterThan(0);
    expect(check('export.schema.json', 'ExportEventRow', row('custom', { name: 'signup', interactive: true, attrs: { note: 'call 604' } })).length).toBeGreaterThan(0);
  });
  it('props must match the row type and are closed', () => {
    expect(check('export.schema.json', 'ExportEventRow', row('pageview', { q: {}, ref: null, nav: 'initial', vw: 'md', extra: 1 })).length).toBeGreaterThan(0);
    expect(check('export.schema.json', 'ExportEventRow', row('click', { q: {}, ref: null, nav: 'initial', vw: 'md' })).length).toBeGreaterThan(0);
  });
});

describe('PII-02/03: identity-like keys are blocked by exact list and by key segment', () => {
  it.each(['email', 'token', 'password', 'session_id', 'auth', 'api_key', 'user_email', 'reset_code'])('query_allow %s rejected', (k) => {
    expect(check('admin-api.schema.json', 'SiteSettings', { respect_signals: true, query_allow: [k] }).length).toBeGreaterThan(0);
  });
  it.each(['ref', 'lang', 'variant', 'page'])('query_allow %s accepted', (k) => {
    expect(check('admin-api.schema.json', 'SiteSettings', { respect_signals: true, query_allow: [k] })).toEqual([]);
  });
  it.each(['user_email', 'phone_number', 'auth_token', 'plan_name', 'home_address'])('custom key %s rejected by segment rule', (key) => {
    expect(check('admin-api.schema.json', 'CustomPropKeyCreate', { key, type: 'slug' }).length).toBeGreaterThan(0);
  });
  it.each(['plan', 'seats', 'annual', 'pipeline', 'ref_code', 'tier'])('custom key %s accepted', (key) => {
    expect(check('admin-api.schema.json', 'CustomPropKeyCreate', { key, type: 'slug' })).toEqual([]);
  });
  it('schema patterns are the constants.json patterns', () => {
    const a = rj<any>('admin-api.schema.json').$defs;
    expect(a.CustomPropKeyCreate.properties.key.allOf[1].not.pattern).toBe(K.privacy.forbidden_key_segment_pattern);
    expect(a.SiteSettings.properties.query_allow.items.allOf[1].not.pattern).toBe(K.privacy.forbidden_query_key_segment_pattern);
  });
});

describe('MET-03: every ratio field pins its den_type', () => {
  it('a bounce ratio with den_type visitor is invalid', () => {
    const o = rj<any>('examples/query/OverviewResponse.json');
    o.data.session_basis.bounce.den_type = 'visitor';
    expect(check('query-api.schema.json', 'OverviewResponse', o).length).toBeGreaterThan(0);
  });
  it('no query-api property references the generic Ratio directly', () => {
    const text = JSON.stringify(rj('query-api.schema.json'));
    expect(text).not.toMatch(/common\.schema\.json#\/\$defs\/(Nullable)?Ratio"/);
  });
});

describe('TYPE-01: origin and cidr bounds', () => {
  it.each(['http://a.example:65536', 'http://a.example:99999'])('origin %s invalid', (o) => expect(check('common.schema.json', 'Origin', o).length).toBeGreaterThan(0));
  it.each(['http://a.example:65535', 'http://[::1]:5173', 'https://a.example'])('origin %s valid', (o) => expect(check('common.schema.json', 'Origin', o)).toEqual([]));
  it.each(['999.1.1.1/24', '10.0.0.0/33', '2001:db8::/129'])('cidr %s invalid', (c) => expect(check('common.schema.json', 'Cidr', c).length).toBeGreaterThan(0));
  it.each(['10.0.0.0/8', '198.51.100.0/24', '2001:db8::/32'])('cidr %s valid', (c) => expect(check('common.schema.json', 'Cidr', c)).toEqual([]));
});
