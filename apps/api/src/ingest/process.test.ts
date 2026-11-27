// Pure per-event processing (ingest-api steps 10–11): sanitisation, custom attrs filter, server values.
import { CONTRACT_VERSION } from '@trackmaru/contracts/constants';
import { describe, expect, it } from 'vitest';
import { validator } from '../lib/contract.ts';
import { buildRow, type BatchContext } from './process.ts';

const R = Date.parse('2026-11-20T18:00:00Z');
const base = {
  id: '00000000-0000-4000-8000-000000000101', ts: R, anon: '00000000-0000-4000-8000-000000000011', idp: 'persistent',
  sess: '00000000-0000-4000-8000-000000000021', page: '00000000-0000-4000-8000-000000000031', seq: 1, path: '/',
} as const;
const ctx = (over: Partial<BatchContext> = {}): BatchContext => ({
  siteId: '00000000-0000-4000-8000-000000000100',
  receivedAt: R,
  sentAt: R,
  sdk: '0.1.0',
  v: 1,
  ua: { browser: 'chrome', browser_major: 142, os: 'macos', device_type: 'desktop', is_bot: false, bot_reason: null },
  internal: false,
  origins: ['https://site-one.example'],
  queryAllow: [],
  customKeys: { plan: 'slug' },
  ...over,
});

describe('buildRow', () => {
  it('stores the received envelope major, never the server major (constants contract_version is 2)', () => {
    const e = { ...base, type: 'pageview', props: { q: {}, ref: null, nav: 'initial', vw: 'lg' } };
    expect(CONTRACT_VERSION).toBe(2);
    expect(buildRow(e, ctx({ v: 1, sdk: '0.1.0' })).row).toMatchObject({ contract_version: 1, sdk_version: '0.1.0' });
    expect(buildRow(e, ctx({ v: 2, sdk: '0.2.0' })).row).toMatchObject({ contract_version: 2, sdk_version: '0.2.0' });
    // the two claims are independent: neither is derived from the other
    expect(buildRow(e, ctx({ v: 1, sdk: '0.2.0' })).row).toMatchObject({ contract_version: 1, sdk_version: '0.2.0' });
    expect(buildRow(e, ctx({ v: 2, sdk: '0.1.0' })).row).toMatchObject({ contract_version: 2, sdk_version: '0.1.0' });
  });

  it('maps a pageview to columns with sanitised path, query and referrer', () => {
    const { row, counters } = buildRow(
      { ...base, type: 'pageview', path: '/u/jane.doe%40example.com/orders/123456789012', props: { q: { utm_source: 'x', utm_id: 'y' }, ref: 'mail.example', nav: 'initial', vw: 'lg' } },
      ctx(),
    );
    expect(row).toMatchObject({
      site_id: '00000000-0000-4000-8000-000000000100', event_id: base.id, type: 'pageview', path: '/u/[email]/orders/[num]',
      query: { utm_source: 'x' }, referrer_host: 'mail.example', nav: 'initial', vw: 'lg', props: {}, flags: [],
      occurred_at: new Date(R).toISOString(), received_at: new Date(R).toISOString(), browser: 'chrome', is_bot: false,
      is_internal: false, sdk_version: '0.1.0', contract_version: 1,
    });
    expect(counters).toEqual({ masked_path_events: 1 });
  });
  it('nulls a referrer equal to the site itself', () => {
    const { row } = buildRow({ ...base, type: 'pageview', props: { q: {}, ref: 'site-one.example', nav: 'spa', vw: 'md' } }, ctx());
    expect(row.referrer_host).toBeNull();
  });
  it('re-masks click.dpath and keeps the other click props', () => {
    const { row, counters } = buildRow(
      { ...base, type: 'click', props: { kind: 'download', dpath: '/files/123456789012.pdf', ext: 'pdf', section: 'list' } },
      ctx(),
    );
    expect(row.props).toEqual({ kind: 'download', dpath: '/files/[num]', ext: 'pdf', section: 'list' });
    expect(row.query).toBeNull();
    expect(counters).toEqual({ masked_path_events: 1 });
  });
  it('FX-07(n): keeps only registered custom attrs of the registered type; counts drops', () => {
    const { row, counters } = buildRow(
      { ...base, type: 'custom', props: { name: 'signup', attrs: { plan: 'basic', email: 'a@example.com', note: 'call 604-555-0100', ref_code: '6045550100' } } },
      ctx(),
    );
    expect(row.props).toEqual({ name: 'signup', interactive: true, attrs: { plan: 'basic' } });
    expect(counters).toEqual({ prop_unregistered: 3 });
  });
  it('O2: stored custom props always carry interactive (default true) and match export StoredCustomProps', () => {
    const { row } = buildRow({ ...base, type: 'custom', props: { name: 'signup', attrs: {} } }, ctx());
    expect(row.props).toEqual({ name: 'signup', interactive: true, attrs: {} });
    expect(validator('export', 'StoredCustomProps')(row.props)).toBe(true);
  });
  it('registered key with a non-slug value → prop_invalid', () => {
    const { row, counters } = buildRow(
      { ...base, type: 'custom', props: { name: 'x', interactive: false, attrs: { plan: 'Has Space', n: 3 } } },
      ctx({ customKeys: { plan: 'slug', n: 'number' } }),
    );
    expect(row.props).toEqual({ name: 'x', interactive: false, attrs: { n: 3 } });
    expect(counters).toEqual({ prop_invalid: 1 });
  });
  it('slug values with a 9+ digit run are invalid', () => {
    const { counters } = buildRow({ ...base, type: 'custom', props: { name: 'x', attrs: { plan: 'id_123456789' } } }, ctx());
    expect(counters).toEqual({ prop_invalid: 1 });
  });
  it('flags clock_adjusted and copies bot/internal classification', () => {
    const t = Date.parse('2020-01-01T00:00:00Z');
    const { row } = buildRow(
      { ...base, ts: t, type: 'form', props: { stage: 'submit' } },
      ctx({ sentAt: t, internal: true, ua: { browser: null, browser_major: null, os: null, device_type: 'unknown', is_bot: true, bot_reason: 'ua_missing' } }),
    );
    expect(row).toMatchObject({ occurred_at: new Date(R).toISOString(), flags: ['clock_adjusted'], is_bot: true, bot_reason: 'ua_missing', is_internal: true });
  });
  it('non-trivial skew (ADR-008 B): ts R−48h−10m, sent_at R−48h → occurred_at R−10m, flags [clock_adjusted]', () => {
    const H = 3_600_000;
    const { row } = buildRow({ ...base, ts: R - 48 * H - 600_000, type: 'form', props: { stage: 'submit' } }, ctx({ sentAt: R - 48 * H }));
    expect(row).toMatchObject({ occurred_at: new Date(R - 600_000).toISOString(), received_at: new Date(R).toISOString(), flags: ['clock_adjusted'] });
  });
});

// OWNKEY-API01: keys that match Object.prototype names (`__proto__`, `constructor`) are valid contract keys
// (^[a-z0-9_]{1,32}$). Registration lookup must use own properties only, and the stored attrs must keep them as own
// data properties (a plain `kept[k] = v` hits the __proto__ setter and drops the value silently).
describe('buildRow custom attrs with prototype-named keys (OWNKEY-API01)', () => {
  const custom = (attrsJson: string) => ({ ...base, type: 'custom', props: { name: 'signup', attrs: JSON.parse(attrsJson) } });
  it('registered __proto__ and constructor are stored as own properties; no counters', () => {
    const customKeys = Object.fromEntries([['__proto__', 'slug'], ['constructor', 'number']]) as BatchContext['customKeys'];
    const { row, counters } = buildRow(custom('{"__proto__":"basic","constructor":3}'), ctx({ customKeys }));
    const attrs = (row.props as { attrs: Record<string, unknown> }).attrs;
    expect(Object.hasOwn(attrs, '__proto__')).toBe(true);
    expect(Object.getOwnPropertyDescriptor(attrs, '__proto__')?.value).toBe('basic');
    expect(Object.hasOwn(attrs, 'constructor')).toBe(true);
    expect(attrs.constructor).toBe(3);
    expect(Object.getPrototypeOf(attrs)).toBe(Object.prototype);
    expect(JSON.parse(JSON.stringify(row.props))).toEqual(JSON.parse('{"name":"signup","interactive":true,"attrs":{"__proto__":"basic","constructor":3}}'));
    expect(JSON.stringify(attrs)).toBe('{"__proto__":"basic","constructor":3}');
    expect(validator('export', 'StoredCustomProps')(row.props)).toBe(true);
    expect(counters).toEqual({});
  });
  it('unregistered __proto__ / constructor are prop_unregistered (inherited names are not registrations)', () => {
    const { row, counters } = buildRow(custom('{"__proto__":"x","constructor":"y","plan":"basic"}'), ctx());
    expect(JSON.stringify((row.props as { attrs: unknown }).attrs)).toBe('{"plan":"basic"}');
    expect(counters).toEqual({ prop_unregistered: 2 });
  });
  it('registered __proto__ with a wrong type is prop_invalid, not stored', () => {
    const customKeys = Object.fromEntries([['__proto__', 'bool']]) as BatchContext['customKeys'];
    const { row, counters } = buildRow(custom('{"__proto__":"basic"}'), ctx({ customKeys }));
    expect(JSON.stringify((row.props as { attrs: unknown }).attrs)).toBe('{}');
    expect(counters).toEqual({ prop_invalid: 1 });
  });
});
