// M0-05b-r1 regression tests. One describe per review finding id:
// AGY independent review (_workspace/implementation/agy-contract-r1.md: CON-M01/M02, CON-m01/m02)
// and privacy review (_workspace/implementation/privacy-contract-r1.md: P-01..P-12).
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTRACTS_DIR, check, listJson, readJson } from './helpers';
import { maskPath, parseQueryAllow, sdkAttrs, sdkDpath, sdkUrl, serverQ } from './sanitize-ref';

const md = (f: string) => readFileSync(join(CONTRACTS_DIR, f), 'utf8');
const K = readJson<any>('constants.json');
const norm = (p: string) => p.replace(/\{[^}]+\}/g, '{}');

type Route = { method: string; path: string; role: string; file: string };
function adminRoutes(): Route[] {
  const out: Route[] = [];
  for (const line of md('admin-api.md').split('\n')) {
    if (!line.startsWith('| `')) continue;
    const cells = line.split('|').map((c) => c.trim());
    const first = cells[1];
    const path = first.match(/(\/[^`\s]*)/)?.[1];
    const methods = [...first.matchAll(/\b(GET|POST|PUT|PATCH|DELETE)\b/g)].map((m) => m[1]);
    if (!path || methods.length === 0) continue;
    const role = cells.length >= 6 ? cells[4] : cells[3];
    for (const method of methods) out.push({ method, path, role, file: 'admin-api.md' });
  }
  return out;
}
function queryEndpoints(): string[] {
  const text = md('query-api.md');
  const table = text.slice(text.indexOf('## 엔드포인트'));
  return table
    .split('\n')
    .filter((l) => l.startsWith('| `'))
    .map((l) => l.split('|')[1].trim().replace(/`/g, ''));
}
const queryRoutes = (): Route[] =>
  queryEndpoints().map((e) => ({ method: 'GET', path: `/api/v1/sites/{site_id}/${e}`, role: 'owner, viewer', file: 'query-api.md' }));
const pascal = (endpoint: string) =>
  endpoint
    .split('/')
    .filter((s) => !s.startsWith('{'))
    .pop()!
    .split('-')
    .map((s) => s[0].toUpperCase() + s.slice(1))
    .join('');

describe('CON-M01 / P-02: every (method, path) is bound by exactly one contract', () => {
  it('no duplicate route across admin, query and ingest contracts', () => {
    const all = [...adminRoutes(), ...queryRoutes(), { method: 'POST', path: K.ingest.path, role: 'public', file: 'ingest-api.md' }];
    const seen = new Map<string, string>();
    const dups: string[] = [];
    for (const r of all) {
      const key = `${r.method} ${norm(r.path)}`;
      if (seen.has(key)) dups.push(`${key} (${seen.get(key)} + ${r.file})`);
      else seen.set(key, r.file);
    }
    expect(dups).toEqual([]);
  });
  it('goal analytics live at goal-metrics; goal configuration stays at /goals', () => {
    expect(queryEndpoints()).toContain('goal-metrics');
    expect(queryEndpoints()).not.toContain('goals');
    expect(adminRoutes().some((r) => r.method === 'GET' && norm(r.path) === '/api/v1/sites/{}/goals')).toBe(true);
  });
  it('each query endpoint has <Name>Response + <Name>Data and an example; names follow the path', () => {
    const defs = readJson<any>('query-api.schema.json').$defs;
    const examples = listJson('examples/query');
    for (const e of queryEndpoints()) {
      const n = pascal(e);
      expect(defs[`${n}Response`], `${n}Response`).toBeDefined();
      expect(defs[`${n}Data`], `${n}Data`).toBeDefined();
      expect(examples, `${n}Response.json`).toContain(`${n}Response.json`);
    }
    expect(defs.GoalsResponse).toBeUndefined();
    expect(defs.GoalsData).toBeUndefined();
  });
  it('fields_by_stage keys and ExportRequest.endpoint use the same endpoint names', () => {
    const snake = queryEndpoints().map((e) => e.split('/').filter((s) => !s.startsWith('{')).pop()!.replace(/-/g, '_'));
    expect(Object.keys(K.query.fields_by_stage).sort()).toEqual([...snake].sort());
    const exp = readJson<any>('export.schema.json').$defs.ExportRequest.properties.endpoint.enum as string[];
    const leaf = queryEndpoints().map((e) => e.split('/').filter((s) => !s.startsWith('{')).pop()!);
    for (const e of exp) expect(leaf, e).toContain(e);
    expect(exp).toContain('goal-metrics');
  });
});

describe('CON-M02 / P-01: pre-session auth POSTs have their own CSRF rule', () => {
  const pre = adminRoutes().filter((r) => r.method !== 'GET' && r.role.startsWith('공개'));
  it('constants list exactly the public non-GET routes', () => {
    expect(pre.map((r) => `${r.method} ${r.path}`).sort()).toEqual([...K.auth.pre_session_endpoints].sort());
    expect(K.auth.pre_session_endpoints).toEqual(['POST /api/v1/auth/setup', 'POST /api/v1/auth/login', 'POST /api/v1/auth/accept-invite']);
  });
  it('JSON is required for pre-session and authenticated request bodies', () => {
    expect(K.auth.request_content_type).toBe('application/json');
    expect(K.auth.wrong_content_type_error).toEqual({ status: 400, error: 'validation_failed' });
    expect(K.auth.origin_or_token_error).toEqual({ status: 403, error: 'csrf' });
  });
  it('admin-api.md no longer demands a session token on every non-GET request', () => {
    expect(md('admin-api.md')).not.toMatch(/GET·HEAD 외 모든 요청에/);
    expect(readJson<any>('admin-api.schema.json').description).not.toMatch(/CSRF token on every non-GET/);
  });
  it('FX-12 covers the pre-session cases and session rotation', () => {
    const e = readJson<any>('fixtures/FX-12.json').expected;
    const P = e['pre-session POST (setup, login, accept-invite)'];
    expect(P['same Origin + application/json + no X-CSRF-Token']).toBe('success (201 setup, 200 login, 200 accept-invite)');
    for (const k of ['Origin missing', "Origin 'null'", 'foreign Origin']) expect(P[k], k).toEqual({ status: 403, error: 'csrf' });
    for (const k of ['Content-Type text/plain', 'Content-Type application/x-www-form-urlencoded', 'Content-Type missing'])
      expect(P[k], k).toEqual({ status: 400, error: 'validation_failed' });
    expect(P['existing tm_session cookie on success']).toMatch(/new session id and new csrf_token; old session → 401/);
    const A = e['authenticated non-GET'];
    expect(A['missing X-CSRF-Token']).toEqual({ status: 403, error: 'csrf' });
    expect(A['logout without X-CSRF-Token']).toEqual({ status: 403, error: 'csrf' });
    expect(A['body with Content-Type text/plain (valid token + Origin)']).toEqual({ status: 400, error: 'validation_failed' });
  });
});

describe('CON-m01: no stale DRAFT / pending wording; RC1 headers', () => {
  const files = ['README.md', 'sdk-api.md', 'ingest-api.md', 'query-api.md', 'admin-api.md', 'metrics.md', 'export.md', 'constants.json', 'ingest-api.schema.json'];
  const fixtures = listJson('fixtures').map((f) => `fixtures/${f}`);
  it.each([...files, ...fixtures])('%s', (f) => {
    expect(md(f)).not.toMatch(/pending V-02|pending Codex|Codex 판정 대기|판정 대기|DRAFT/);
  });
  it.each(['sdk-api.md', 'ingest-api.md', 'query-api.md', 'admin-api.md', 'metrics.md', 'export.md', 'README.md'])('%s header says RC1', (f) => {
    expect(md(f).split('\n')[0]).toMatch(/RC1/);
  });
});

describe('CON-m02: collect accepts text/plain and application/json; the SDK sends text/plain only', () => {
  it('constants', () => {
    expect(K.ingest.accepted_content_types).toEqual(['text/plain;charset=UTF-8', 'application/json']);
    expect(K.sdk.transport.content_type).toBe('text/plain;charset=UTF-8');
    expect(K.ingest.accepted_content_types).toContain(K.sdk.transport.content_type);
  });
});

type Case = { id: string; kind: string; tags: string[]; input: any; config?: any; expect: any };
const CASES: Case[] = (() => {
  try {
    return readJson<{ cases: Case[] }>('cases/sanitize.json').cases;
  } catch {
    return [{ id: 'missing', kind: 'missing', tags: [], input: {}, expect: {} }];
  }
})();

describe('P-03 / P-07: shared sanitization rules are explicit and executable', () => {
  it('cases/sanitize.json matches fixture.schema.json#/$defs/SanitizeCases', () => {
    expect(check('fixture.schema.json', 'SanitizeCases', readJson('cases/sanitize.json'))).toEqual([]);
  });
  it('the case table covers every rule that implementations could read differently', () => {
    const tags = new Set(CASES.flatMap((c) => c.tags));
    for (const t of [
      'partial_match', 'plus_as_space', 'decode_failure', 'nested_encoding', 'decode_once', 'duplicate_key', 'value_too_long',
      'hash_route', 'hash_query_ignored', 'hash_non_route', 'hash_routing_off', 'path_email', 'path_num', 'path_id', 'path_token',
      'path_phone', 'over_mask', 'dpath', 'server_no_redecode', 'server_remask_raw_path', 'idempotent', 'forbidden_query_allow_key',
      'forbidden_attr_key',
    ])
      expect(tags, t).toContain(t);
    expect(new Set(CASES.map((c) => c.id)).size).toBe(CASES.length);
  });
  it.each(CASES.map((c) => [c.id, c] as const))('%s', (_id, c) => {
    switch (c.kind) {
      case 'sdk_url':
        expect(sdkUrl(c.input.url, c.config ?? {})).toEqual(c.expect);
        break;
      case 'sdk_dpath':
        expect({ dpath: sdkDpath(c.input.href) }).toEqual(c.expect);
        break;
      case 'sdk_attrs':
        expect({ attrs: sdkAttrs(c.input.attrs) }).toEqual(c.expect);
        break;
      case 'sdk_query_allow':
        expect({ query_allow: parseQueryAllow(c.input.attr) }).toEqual(c.expect);
        break;
      case 'server_path':
        expect(maskPath(c.input.path)).toEqual(c.expect);
        break;
      case 'server_q':
        expect(serverQ(c.input.q, c.config?.site_query_allow ?? [])).toEqual(c.expect);
        break;
      default:
        throw new Error(`unknown kind ${c.kind}`);
    }
  });
  it('path segment rules reuse value_drop_rules patterns where shared', () => {
    const byToken = (t: string) => K.privacy.sanitize.path_segment_rules.filter((r: any) => r.token === t).map((r: any) => r.pattern);
    expect(byToken('[email]')).toEqual([K.privacy.value_drop_rules.email]);
    expect(byToken('[num]')).toEqual([K.privacy.value_drop_rules.long_digits]);
    expect(byToken('[phone]')).toEqual([K.privacy.value_drop_rules.phone]);
    expect(byToken('[token]')).toEqual([K.privacy.value_drop_rules.jwt, K.privacy.value_drop_rules.long_token]);
    for (const r of K.privacy.sanitize.path_segment_rules) expect(K.privacy.path_mask_tokens).toContain(r.token);
  });
  it('FX-07(i): the SDK sends an already-masked path; a raw path from a non-SDK caller is re-masked by the server', () => {
    const fx = readJson<any>('fixtures/FX-07.json');
    const i = fx.expected['i PII in path/query/hash/referrer'];
    const sent = sdkUrl(i.browser_input.url, {});
    expect(i.sdk_must_send.path).toBe('/u/[email]/orders/[num]');
    expect(sent.path).toBe(i.sdk_must_send.path);
    expect(sent.q).toEqual(i.sdk_must_send.query);
    expect(fx.batches[i.batch].events[0].path).toBe(i.sdk_must_send.path);
    const raw = fx.expected['i2 raw PII path from a non-SDK caller'];
    const rawPath = fx.batches[raw.batch].events[0].path;
    expect(rawPath).toMatch(/%40/);
    expect(maskPath(rawPath).path).toBe(raw['stored path']);
  });
  it('SitePath description no longer implies the server is the only masker', () => {
    expect(readJson<any>('common.schema.json').$defs.SitePath.description).toMatch(/SDK masks/);
  });
});

describe('P-04: the SDK applies the forbidden key lists before anything leaves the browser', () => {
  it('sdk-api.md states the rule for data-query-allow and track attrs', () => {
    const t = md('sdk-api.md');
    expect(t).toMatch(/forbidden_query_key_segment_pattern/);
    expect(t).toMatch(/forbidden_key_segment_pattern/);
  });
});

describe('P-05: storage namespace is the site storage id, independent of key rotation', () => {
  const sc = (o: unknown) => check('common.schema.json', 'SdkConfig', o);
  it('constants', () => {
    expect(K.sdk.storage_namespace).toBe('site_storage_id');
    expect(K.sdk.storage_namespace_note).toMatch(/data-storage-id/);
  });
  it('SdkConfig requires key + storageId (Uuid); examples/sdk validate', () => {
    for (const name of listJson('examples/sdk')) {
      const errs = check('common.schema.json', name.split('.')[0], readJson(`examples/sdk/${name}`));
      if (name.endsWith('.invalid.json')) expect(errs.length, name).toBeGreaterThan(0);
      else expect(errs, name).toEqual([]);
    }
    expect(listJson('examples/sdk')).toEqual(expect.arrayContaining(['SdkConfig.json', 'SdkConfig.missing-storage-id.invalid.json', 'SdkConfig.forbidden-query-key.invalid.json']));
    expect(sc({ key: 'pk_AbCdEfGhIjKlMnOpQrStUvWx', storageId: 'not-a-uuid' }).length).toBeGreaterThan(0);
  });
  it('the SDK example is generated from the SiteDetail example (storageId = site_id, key = active key)', () => {
    const cfg = readJson<any>('examples/sdk/SdkConfig.json');
    const site = readJson<any>('examples/admin/SiteDetail.json');
    expect(cfg.storageId).toBe(site.site_id);
    expect(cfg.key).toBe(site.keys.find((k: any) => k.active).public_key);
  });
  it('SdkConfig.queryAllow forbids the same keys as SiteSettings.query_allow', () => {
    const a = readJson<any>('admin-api.schema.json').$defs.SiteSettings.properties.query_allow.items;
    const s = readJson<any>('common.schema.json').$defs.SdkConfig.properties.queryAllow.items;
    expect(s).toEqual(a);
  });
  it('collect never carries the storage id', () => {
    expect(check('ingest-api.schema.json', 'IngestBatch', { k: 'pk_AbCdEfGhIjKlMnOpQrStUvWx', v: 1, sdk: '0.1.0', sent_at: 1795716000000, events: [{}], storage_id: 'x' }).length).toBeGreaterThan(0);
  });
  it('docs no longer use the public key as namespace', () => {
    for (const f of ['sdk-api.md', 'constants.json', 'fixtures/FX-05.json']) expect(md(f), f).not.toMatch(/공개 키 전체|full public key|tm_<key>|tm_<this key>|tm_<other key>/);
    expect(md('sdk-api.md')).toMatch(/`data-storage-id`/);
  });
  it('FX-05 covers key rotation continuity and missing/invalid storage id', () => {
    const e = readJson<any>('fixtures/FX-05.json').expected;
    expect(e['key rotation (new data-key, same data-storage-id)']).toBeDefined();
    expect(e['missing or invalid data-storage-id']).toEqual({
      'network requests': 0,
      'tm_ storage keys': 0,
      'ESM init': 'returns a disabled no-op instance (no throw); console error only with debug',
      'exceptions reaching the host page': 0,
    });
  });
});

describe('P-06: respect_signals is a snippet-generation value, not a server control', () => {
  it('description says so', () => {
    const d = readJson<any>('admin-api.schema.json').$defs.SiteSettings.properties.respect_signals.description;
    expect(d).toMatch(/snippet/i);
    expect(d).toMatch(/not enforce/i);
  });
});

describe('P-08 / P-09: id command and signal detection are defined', () => {
  const e = readJson<any>('fixtures/FX-05.json').expected;
  it('signal formulas live in constants', () => {
    expect(K.sdk.signals.gpc).toBe('navigator.globalPrivacyControl === true');
    expect(K.sdk.signals.dnt).toBe("navigator.doNotTrack === '1' || window.doNotTrack === '1'");
  });
  it('FX-05 has a DNT run and consistent storage wording', () => {
    expect(e['DNT=1 + respect_signals=true']).toEqual({ 'requests after grant': 0, state: 'blocked_by_signal', 'sdk script requests': 0 });
    expect(e['after deny']['tm_<this storage id>_* storage keys']).toBe(0);
    expect(e['after deny']['tm_ storage keys']).toBeUndefined();
  });
  it('FX-05 defines the id command per state', () => {
    expect(e['id command']).toEqual({
      pending: null,
      denied: null,
      blocked_by_signal: null,
      'granted, storage available': 'persistent anon id',
      'granted, storage blocked': 'memory anon id (idp memory; valid for a deletion request only while the page lives)',
    });
  });
});

// P-11 (ledger anon_hmac) is ADR-only text; it is checked in the r1 resolution evidence, not here,
// because this suite runs on a copy of contracts/ alone.
describe('P-10 / P-12: tracked as explicit contract text', () => {
  it('P-10: script Referer is first verified in M1-03 with a recorded fallback', () => {
    const n = readJson<any>('fixtures/FX-05.json').stage_notes;
    expect(n).toMatch(/M1-03/);
    expect(n).toMatch(/fallback/);
  });
  it('P-12: /metrics is loopback-only on a separate port', () => {
    const row = md('admin-api.md').split('\n').find((l) => l.includes('`GET /metrics`'))!;
    expect(row).toMatch(/loopback/);
    expect(row).not.toMatch(/관리자 인증/);
  });
});

describe('contracts tree: new directories are packaged', () => {
  it('package.json exports cases/* and lists cases in files', () => {
    const p = readJson<any>('package.json');
    expect(p.exports['./cases/*']).toBe('./cases/*');
    expect(p.files).toContain('cases');
    expect(readdirSync(join(CONTRACTS_DIR, 'cases'))).toContain('sanitize.json');
  });
});

describe('parent E-01: invalid key/storageId never throws into the host page (snippet and ESM)', () => {
  const texts: [string, string][] = [
    ['sdk-api.md', md('sdk-api.md')],
    ['constants sdk.storage_namespace_note', K.sdk.storage_namespace_note],
    ['SdkConfig.description', readJson<any>('common.schema.json').$defs.SdkConfig.description],
    ['FX-05', md('fixtures/FX-05.json')],
  ];
  it.each(texts)('%s has no throw wording', (_n, t) => {
    expect(t).not.toMatch(/throw(s)?\b(?!\))|예외를 던진다/i);
  });
  it('sdk-api.md states the no-throw rule for public API and handlers', () => {
    expect(md('sdk-api.md')).toMatch(/공개 API·핸들러는 호스트 페이지로 예외를 던지지 않는다/);
    expect(K.sdk.storage_namespace_note).toMatch(/no-op/);
    expect(readJson<any>('common.schema.json').$defs.SdkConfig.description).toMatch(/no-op/);
  });
});
