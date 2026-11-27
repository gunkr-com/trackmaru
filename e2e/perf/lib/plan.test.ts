import { describe, expect, it } from 'vitest';
import { buildPlan, parseArgs, rotation } from './plan.ts';

describe('bundle order rotation (harness §2: spread drift over modes)', () => {
  it('rotates A→B→C→D by bundle index', () => {
    expect([0, 1, 2, 3, 4].map((i) => rotation(i).join(''))).toEqual(['ABCD', 'BCDA', 'CDAB', 'DABC', 'ABCD']);
  });
});

describe('parseArgs', () => {
  it('defaults follow ADR-016: 5 bundles, 200 sections, 5 s window, CPU 1× and Chromium 4×', () => {
    const a = parseArgs(['--engines', 'chromium,webkit', '--out', '/tmp/x', '--env', 'darwin']);
    expect(a).toMatchObject({ engines: ['chromium', 'webkit'], bundles: 5, sections: 200, windowMs: 5000, settleMs: 1000, cpu: [1, 4], smoke: false, env: 'darwin', out: '/tmp/x', expectSha: null });
  });
  it('--smoke shrinks to one short bundle at CPU 1× and is never a verdict run', () => {
    expect(parseArgs(['--smoke', '--engines', 'chromium', '--out', 'o', '--env', 'linux'])).toMatchObject({ smoke: true, bundles: 1, windowMs: 1000, cpu: [1] });
  });
  it('rejects unknown engines, envs, section counts and a missing --out', () => {
    expect(() => parseArgs(['--engines', 'edge', '--out', 'o', '--env', 'darwin'])).toThrow();
    expect(() => parseArgs(['--engines', 'chromium', '--out', 'o', '--env', 'win'])).toThrow();
    expect(() => parseArgs(['--engines', 'chromium', '--out', 'o', '--env', 'darwin', '--sections', '100'])).toThrow();
    expect(() => parseArgs(['--engines', 'chromium', '--env', 'darwin'])).toThrow();
  });
  it('--expect-sha must be 64 hex chars', () => {
    expect(parseArgs(['--engines', 'chromium', '--out', 'o', '--env', 'darwin', '--expect-sha', 'a'.repeat(64)]).expectSha).toBe('a'.repeat(64));
    expect(() => parseArgs(['--engines', 'chromium', '--out', 'o', '--env', 'darwin', '--expect-sha', 'xyz'])).toThrow();
  });
});

describe('buildPlan', () => {
  it('CPU 4× bundles only for Chromium; every bundle has all four modes in rotated order', () => {
    const p = buildPlan(parseArgs(['--engines', 'chromium,webkit', '--out', 'o', '--env', 'darwin']));
    expect(p.filter((x) => x.engine === 'chromium' && x.cpu === 4)).toHaveLength(5);
    expect(p.filter((x) => x.engine === 'webkit' && x.cpu === 4)).toHaveLength(0);
    expect(p).toHaveLength(15);
    expect(p[1]).toMatchObject({ engine: 'chromium', cpu: 1, bundle: 1, order: ['B', 'C', 'D', 'A'] });
  });
  it('firefox only on linux (macOS Playwright Firefox cannot launch) → listed as unsupported environment', () => {
    expect(() => buildPlan(parseArgs(['--engines', 'firefox', '--out', 'o', '--env', 'darwin']))).toThrow(/firefox/);
    expect(buildPlan(parseArgs(['--engines', 'firefox', '--out', 'o', '--env', 'linux']))).toHaveLength(5);
  });
});
