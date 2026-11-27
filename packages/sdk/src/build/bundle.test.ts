// @vitest-environment node
// Build output contract: dist/stub.min.js (+ stub.json with the CSP sha256), dist/tm.js (IIFE), dist/index.js
// (ESM), dist/size.json. Bundles carry only pruned constants. The built stub is executed in jsdom as a real
// inline <script> (document.currentScript path).
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';
import { beforeAll, describe, expect, it } from 'vitest';
import { CONSTANTS } from '@trackmaru/contracts/constants';
import { bundleAll } from './bundle.ts';

const KEY = 'pk_AbCdEfGhIjKlMnOpQrStUvWx';
const SID = '00000000-0000-4000-8000-000000000100';
const API = 'http://api.localhost:5101';
const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };
let out: string;
const read = (f: string) => readFileSync(join(out, f), 'utf8');
// Strings that only exist in the full contract JSON (notes, unrelated sections). None may reach a bundle.
const FULL_ONLY = ['$comment', 'Single source', 'csrf', 'session_cookie', 'max_range_days', 'SESSION_SPLIT_MS', 'origin_policy_note', 'content_type_note', 'scroll_sampling', 'by_sdk_version', 'accepted_contract_versions'];

beforeAll(async () => {
  out = mkdtempSync(join(tmpdir(), 'tm-sdk-build-'));
  await bundleAll(out);
}, 60_000);

describe('stub.min.js + stub.json', () => {
  it('stub.json = {code, integrity: sha256-<base64 of code>, version, bytes}; code is the file verbatim, trimmed', () => {
    const code = read('stub.min.js');
    const meta = JSON.parse(read('stub.json')) as { code: string; integrity: string; version: string; bytes: number };
    expect(Object.keys(meta).sort()).toEqual(['bytes', 'code', 'integrity', 'version']);
    expect(meta.code).toBe(code);
    expect(code).toBe(code.trim());
    expect(meta.integrity).toBe(`sha256-${createHash('sha256').update(code, 'utf8').digest('base64')}`);
    expect(meta.version).toBe(pkg.version);
    expect(meta.bytes).toBe(Buffer.byteLength(code));
  });

  it('is small and carries none of the core constants', () => {
    const code = read('stub.min.js');
    expect(Buffer.byteLength(code)).toBeLessThanOrEqual(2048);
    for (const s of [...FULL_ONLY, 'value_drop', 'utm_source', 'forbidden', 'iban', 'sanitize', 'fetch(']) expect(code).not.toContain(s);
  });

  it('runs as an inline <script> (currentScript) and inserts the no-referrer SDK script only after grant', () => {
    const code = read('stub.min.js');
    const dom = new JSDOM(
      `<!doctype html><html><head><script data-key="${KEY}" data-storage-id="${SID}" data-api="${API}">${code}</script></head><body></body></html>`,
      { runScripts: 'dangerously', url: 'http://site.localhost:5200/p' },
    );
    const win = dom.window as unknown as Window & { trackmaru: ((...a: unknown[]) => void) & { load?: unknown } };
    expect(typeof win.trackmaru).toBe('function');
    expect(win.trackmaru.load).toBeUndefined();
    const sdkScripts = () => win.document.querySelectorAll('script[src]');
    expect(sdkScripts()).toHaveLength(0);
    win.trackmaru('consent', 'granted');
    expect(sdkScripts()).toHaveLength(1);
    const s = sdkScripts()[0] as HTMLScriptElement;
    expect(s.getAttribute('src')).toBe(`${API}/s/v1/tm.js`);
    expect(s.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(s.getAttribute('data-storage-id')).toBe(SID);
    dom.window.close();
  });

  it('CSP hash of the inline script text equals the published integrity', () => {
    const code = read('stub.min.js');
    const meta = JSON.parse(read('stub.json')) as { integrity: string };
    const dom = new JSDOM(`<script>${code}</script>`);
    const text = dom.window.document.querySelector('script')!.textContent!;
    expect(`sha256-${createHash('sha256').update(text, 'utf8').digest('base64')}`).toBe(meta.integrity);
  });
});

describe('tm.js and index.js', () => {
  it('tm.js: pruned constants, version injected, no sendBeacon, no unload listener', () => {
    const code = read('tm.js');
    for (const s of FULL_ONLY) expect(code).not.toContain(s);
    expect(code).toContain(JSON.stringify(pkg.version));
    expect(code).toContain('no-referrer');
    expect(code).not.toContain('sendBeacon');
    expect(code).not.toMatch(/["']unload["']/);
    expect(code).not.toMatch(/["']beforeunload["']/);
  });

  // MET-16 cohort (metrics_version 2): the server classifies rows by the exact IngestBatch.sdk string, so the version
  // this package is built with must be registered as the reported scroll sampling. The registry itself never ships.
  it('the build version is registered in the frozen constants as the reported scroll sampling', () => {
    const reg: Record<string, number> = CONSTANTS.scroll_sampling.by_sdk_version;
    expect(Object.hasOwn(reg, pkg.version)).toBe(true);
    expect(reg[pkg.version]).toBe(CONSTANTS.scroll_sampling.reported);
  });

  it('index.js is an ESM module exporting init', async () => {
    const code = read('index.js');
    for (const s of FULL_ONLY) expect(code).not.toContain(s);
    const mod = (await import(pathToFileURL(join(out, 'index.js')).href)) as { init?: unknown };
    expect(typeof mod.init).toBe('function');
  });

  // O1-A: constants.ts / stub-constants.ts reach the bundles as evaluated literals (build/serialize.ts), so the
  // contract objects and their property-path names are gone and constant patterns are regexp literals.
  it('O1-A: no contract property paths or pruned CONSTANTS object in any bundle; constant patterns are literals', () => {
    const CONTRACT_KEYS = ['public_key_pattern', 'storage_prefix', 'major_path', 'forbidden_query_key_segment_pattern', 'path_segment_rules', 'value_drop_rules', 'query_allow_default', 'slug_pattern', '$defs', 'contract_version'];
    for (const f of ['stub.min.js', 'tm.js', 'index.js']) {
      const code = read(f);
      for (const k of CONTRACT_KEYS) expect(code, `${f}: ${k}`).not.toContain(k);
      expect(code, f).not.toMatch(/<\/script|<!--/i);
    }
    expect(read('stub.min.js')).not.toContain('new RegExp');
    // the only runtime RegExp construction left in core is outside the constants modules
    expect(read('tm.js').split('new RegExp(').length - 1).toBeLessThanOrEqual(1);
  });

  // O-O1: the strict-mode prologue comes from the root tsconfig.base.json ("strict": true) that esbuild reads
  // through the package tsconfig. Both IIFE artifacts must be strict IIFEs.
  it('O-O1: stub.min.js and tm.js are strict IIFEs ("use strict" prologue, then one IIFE)', () => {
    for (const f of ['stub.min.js', 'tm.js']) {
      const code = read(f);
      expect(code.startsWith('"use strict";(()=>{'), f).toBe(true);
      expect(code.endsWith('})();'), f).toBe(true);
    }
  });

  it('size.json records raw, gzip and brotli bytes for each artifact', () => {
    const size = JSON.parse(read('size.json')) as Record<string, { raw: number; gzip: number; brotli: number }>;
    expect(Object.keys(size).sort()).toEqual(['index.js', 'stub.min.js', 'tm.js']);
    for (const v of Object.values(size)) {
      expect(v.raw).toBeGreaterThan(0);
      expect(v.gzip).toBeLessThan(v.raw);
      expect(v.brotli).toBeLessThan(v.raw);
    }
  });
});

// O-O1: any esbuild warning fails the build before a single output file is written. Reproduced with a real
// esbuild run: a tsconfig whose `extends` base is missing (the case that silently dropped "use strict").
describe('esbuild warnings fail the build', () => {
  it('a missing tsconfig base rejects bundleAll with the warning text and writes no output files', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tm-sdk-warn-'));
    const tsconfig = join(dir, 'tsconfig.json');
    writeFileSync(tsconfig, JSON.stringify({ extends: './missing-base.json' }));
    const outDir = join(dir, 'dist');
    await expect(bundleAll(outDir, { tsconfig })).rejects.toThrow(/esbuild warning.*Cannot find base config file/s);
    expect(existsSync(outDir) ? readdirSync(outDir) : []).toEqual([]);
  }, 60_000);
});
