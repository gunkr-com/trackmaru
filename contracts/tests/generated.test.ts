import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CONTRACTS_DIR, readJson } from './helpers';
// @ts-expect-error — plain ESM generator without type declarations
import { generateAll, ENTRY_FILES } from '../scripts/generate.mjs';

describe('generated TypeScript (deterministic, committed, hashed at freeze)', () => {
  it('regenerating twice yields identical output and matches the committed files', async () => {
    const a: Map<string, string> = await generateAll(CONTRACTS_DIR);
    const b: Map<string, string> = await generateAll(CONTRACTS_DIR);
    expect([...a.entries()]).toEqual([...b.entries()]);
    for (const [rel, content] of a) {
      expect(existsSync(join(CONTRACTS_DIR, rel)), `${rel} missing — run the generator`).toBe(true);
      expect(readFileSync(join(CONTRACTS_DIR, rel), 'utf8'), `${rel} is stale — run the generator`).toBe(content);
    }
  });

  it('contains no timestamps or machine paths', async () => {
    const out: Map<string, string> = await generateAll(CONTRACTS_DIR);
    for (const [rel, content] of out) {
      expect(content, rel).not.toMatch(/\b20\d\d-\d\d-\d\dT\d\d:\d\d/);
      expect(content, rel).not.toMatch(/\/Users\/|\/private\/|\/tmp\/|[A-Z]:\\/);
    }
  });

  it('provides one entry module per contract area', () => {
    expect(ENTRY_FILES).toEqual(['admin.ts', 'constants.ts', 'events.ts', 'export.ts', 'fixtures.ts', 'ingest.ts', 'query.ts']);
  });

  it('events entry exports the event union and every variant', () => {
    const src = readFileSync(join(CONTRACTS_DIR, 'generated/events.ts'), 'utf8');
    for (const name of ['Event', 'PageviewEvent', 'EngagementEvent', 'ClickEvent', 'FormEvent', 'CustomEvent', 'ClickProps', 'SectionSnapshot', 'CustomAttrValue'])
      expect(src).toMatch(new RegExp(`\\b${name}\\b`));
  });

  it('constants.ts mirrors constants.json exactly', async () => {
    const mod = await import('../generated/constants.ts');
    expect(mod.CONSTANTS).toEqual(readJson('constants.json'));
    expect(mod.METRICS.SESSION_SPLIT_MS).toBe(2100000);
    expect(mod.INTERACTIVE_TYPES).toEqual(['pageview', 'click', 'form', 'custom']);
  });

  it('package.json exports every entry and the schemas', () => {
    const pkg = readJson<{ name: string; exports: Record<string, string> }>('package.json');
    expect(pkg.name).toBe('@trackmaru/contracts');
    for (const k of ['.', './events', './ingest', './query', './admin', './export', './constants', './fixtures', './schemas/*', './fixtures/*', './examples/*'])
      expect(pkg.exports[k], k).toBeTruthy();
  });
});
