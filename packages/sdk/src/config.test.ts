// Install configuration described in contracts/sdk-api.md.
// Whole-instance no-op only for: key missing/invalid, storageId missing/invalid, api present but not an Origin.
import { describe, expect, it } from 'vitest';
import valid from '@trackmaru/contracts/examples/sdk/SdkConfig.json' with { type: 'json' };
import missingSid from '@trackmaru/contracts/examples/sdk/SdkConfig.missing-storage-id.invalid.json' with { type: 'json' };
import pkAsSid from '@trackmaru/contracts/examples/sdk/SdkConfig.public-key-as-storage-id.invalid.json' with { type: 'json' };
import forbiddenQ from '@trackmaru/contracts/examples/sdk/SdkConfig.forbidden-query-key.invalid.json' with { type: 'json' };
import { configFromAttributes, configFromObject } from './config.ts';

const DOC = 'http://site.localhost:5200';
const KEY = 'pk_AbCdEfGhIjKlMnOpQrStUvWx';
const SID = '00000000-0000-4000-8000-000000000100';

const attrs = (m: Record<string, string>) => (name: string) => (Object.hasOwn(m, name) ? m[name]! : null);

describe('configFromObject (npm ESM)', () => {
  it('contract example SdkConfig.json → enabled with its values', () => {
    const r = configFromObject(valid, DOC);
    expect(r).toEqual({
      ok: true,
      warnings: [],
      config: {
        key: KEY, storageId: SID, api: 'http://syn-a.localhost:5101', queryAllow: ['lang'],
        hashRouting: false, sections: true, heartbeat: true, autoDetect: true, respectSignals: true, debug: false,
      },
    });
  });

  it('defaults: api = document origin (Q4), booleans from the contract table', () => {
    const r = configFromObject({ key: KEY, storageId: SID }, DOC);
    expect(r.ok && r.config).toEqual({
      key: KEY, storageId: SID, api: DOC, queryAllow: [],
      hashRouting: false, sections: true, heartbeat: true, autoDetect: true, respectSignals: true, debug: false,
    });
  });

  it('contract invalid examples: missing storageId and public key as storageId → disabled', () => {
    expect(configFromObject(missingSid, DOC).ok).toBe(false);
    expect(configFromObject(pkAsSid, DOC).ok).toBe(false);
  });

  it('forbidden queryAllow entries are ignored, not fatal', () => {
    const r = configFromObject(forbiddenQ, DOC);
    expect(r.ok && r.config.queryAllow).toEqual([]);
  });

  it('T-CFG-01: key / storageId problems → disabled', () => {
    const bad: unknown[] = [
      undefined, null, 'x', 42, [], {},
      { key: KEY }, { storageId: SID },
      { key: 'pk_short', storageId: SID },
      { key: `${KEY}x`, storageId: SID },
      { key: KEY, storageId: '00000000-0000-4000-8000-00000000010A' }, // Q3 uppercase
      { key: KEY, storageId: 'not-a-uuid' },
      { key: KEY, storageId: KEY },
      { key: 1, storageId: SID },
    ];
    for (const b of bad) expect(configFromObject(b, DOC).ok, JSON.stringify(b)).toBe(false);
  });

  it('Q2 exception: api present but not an Origin → disabled; omitted → document origin', () => {
    for (const api of ['http://a.example/', 'a.example', 'HTTP://A.EXAMPLE', 'ftp://a.example', '', 3, null]) {
      expect(configFromObject({ key: KEY, storageId: SID, api }, DOC).ok, String(api)).toBe(false);
    }
    expect(configFromObject({ key: KEY, storageId: SID, api: undefined }, DOC).ok).toBe(true);
  });

  it('Q2: other invalid optional values fall back to their default only', () => {
    const r = configFromObject({ key: KEY, storageId: SID, hashRouting: 'yes', sections: 0, heartbeat: null, autoDetect: 'off', respectSignals: 'false', debug: 1, queryAllow: 'lang', extra: 1 }, DOC);
    expect(r.ok && r.config).toMatchObject({ hashRouting: false, sections: true, heartbeat: true, autoDetect: true, respectSignals: true, debug: false, queryAllow: [] });
  });

  it('disabled result says whether debug was requested (console only with debug)', () => {
    expect(configFromObject({ key: KEY, debug: true }, DOC)).toMatchObject({ ok: false, debug: true });
    expect(configFromObject({ key: KEY }, DOC)).toMatchObject({ ok: false, debug: false });
  });

  it('an unusable default origin (opaque "null") disables instead of sending somewhere unknown', () => {
    expect(configFromObject({ key: KEY, storageId: SID }, 'null').ok).toBe(false);
  });
});

describe('ignored queryAllow entries are reported for debug logging (sdk-api.md §2)', () => {
  it('snippet: each ignored non-empty entry once, in order; valid and duplicate entries are not reported', () => {
    const r = configFromAttributes(attrs({ 'data-key': KEY, 'data-storage-id': SID, 'data-query-allow': ' lang , session_id,,Name,lang' }), DOC);
    expect(r.ok && r.warnings).toEqual(['data-query-allow entry ignored: session_id', 'data-query-allow entry ignored: Name']);
  });
  it('ESM: non-string entries are reported too', () => {
    const r = configFromObject({ key: KEY, storageId: SID, queryAllow: ['lang', 3, 'user_email'] }, DOC);
    expect(r.ok && r.warnings).toEqual(['data-query-allow entry ignored: 3', 'data-query-allow entry ignored: user_email']);
  });
});

describe('configFromAttributes (snippet data-* / tm.js)', () => {
  it('maps attributes 1:1', () => {
    const r = configFromAttributes(attrs({
      'data-key': KEY, 'data-storage-id': SID, 'data-api': 'http://syn-a.localhost:5101', 'data-query-allow': ' lang , session_id',
      'data-hash-routing': 'on', 'data-sections': 'off', 'data-heartbeat': 'off', 'data-auto-detect': 'off', 'data-respect-signals': 'false', 'data-debug': 'on',
    }), DOC);
    expect(r.ok && r.config).toEqual({
      key: KEY, storageId: SID, api: 'http://syn-a.localhost:5101', queryAllow: ['lang'],
      hashRouting: true, sections: false, heartbeat: false, autoDetect: false, respectSignals: false, debug: true,
    });
  });

  it('Q2: only the documented switching value counts', () => {
    const r = configFromAttributes(attrs({
      'data-key': KEY, 'data-storage-id': SID,
      'data-hash-routing': 'true', 'data-sections': 'false', 'data-heartbeat': 'no', 'data-auto-detect': '0', 'data-respect-signals': 'off', 'data-debug': 'true',
    }), DOC);
    expect(r.ok && r.config).toMatchObject({ hashRouting: false, sections: true, heartbeat: true, autoDetect: true, respectSignals: true, debug: false });
  });

  it('Q4: no data-api → the given script origin', () => {
    const r = configFromAttributes(attrs({ 'data-key': KEY, 'data-storage-id': SID }), 'http://cdn.localhost:5300');
    expect(r.ok && r.config.api).toBe('http://cdn.localhost:5300');
  });

  it('missing / invalid key, storage id, api → disabled (same function as ESM, T-CFG-03)', () => {
    const cases: Record<string, string>[] = [
      {}, { 'data-key': KEY }, { 'data-storage-id': SID },
      { 'data-key': 'x', 'data-storage-id': SID },
      { 'data-key': KEY, 'data-storage-id': '00000000-0000-4000-8000-00000000010A' },
      { 'data-key': KEY, 'data-storage-id': KEY },
      { 'data-key': KEY, 'data-storage-id': SID, 'data-api': 'http://a.example/' },
      { 'data-key': KEY, 'data-storage-id': SID, 'data-api': '' },
    ];
    for (const c of cases) expect(configFromAttributes(attrs(c), DOC).ok, JSON.stringify(c)).toBe(false);
  });

  it('debug flag on a disabled snippet', () => {
    expect(configFromAttributes(attrs({ 'data-debug': 'on' }), DOC)).toMatchObject({ ok: false, debug: true });
  });
});
