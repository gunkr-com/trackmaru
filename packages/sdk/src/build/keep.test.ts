// keep.ts prunes contract JSON (constants, common schema) down to the paths the SDK bundles read.
// The bundle must not carry the full 10.7 KB CONSTANTS object (comments, auth, query, metrics...).
import { describe, expect, it } from 'vitest';
import { CONSTANTS } from '@trackmaru/contracts/constants';
import { KEEP_COMMON, KEEP_COMMON_STUB, KEEP_CORE, KEEP_STUB, prune } from './keep.ts';

describe('prune', () => {
  it('keeps only listed dotted paths and drops $comment keys at any depth', () => {
    const src = { a: { b: 1, c: 2, $comment: 'x' }, d: [1, 2], e: { f: { $comment: 'y', g: 3, h: 4 } } };
    expect(prune(src, ['a.b', 'd', 'e.f'])).toEqual({ a: { b: 1 }, d: [1, 2], e: { f: { g: 3, h: 4 } } });
  });

  it('throws on a path that does not exist (a typo would silently bundle undefined)', () => {
    expect(() => prune({ a: 1 }, ['a.b'])).toThrow(/a\.b/);
    expect(() => prune({ a: 1 }, ['z'])).toThrow(/z/);
  });
});

describe('keep lists', () => {
  it('every core and stub path exists in the frozen constants', () => {
    expect(() => prune(CONSTANTS, KEEP_CORE)).not.toThrow();
    expect(() => prune(CONSTANTS, KEEP_STUB)).not.toThrow();
  });

  it('stub keeps a strict subset of what core keeps (stub stays small)', () => {
    for (const p of KEEP_STUB) expect(KEEP_CORE).toContain(p);
    expect(KEEP_STUB.length).toBeLessThan(KEEP_CORE.length);
  });

  it('pruned core constants are far smaller than the full object and carry no notes', () => {
    const full = JSON.stringify(CONSTANTS).length;
    const pruned = JSON.stringify(prune(CONSTANTS, KEEP_CORE));
    expect(pruned.length).toBeLessThan(full / 2);
    expect(pruned).not.toMatch(/\$comment|_note"|"note"/);
  });

  it('core keeps the scroll sampling interval and nothing of the server-side sampling registry', () => {
    expect(KEEP_CORE).toContain('metrics.SCROLL_SAMPLE_MS');
    expect(KEEP_CORE.filter((p) => p.startsWith('scroll_sampling'))).toEqual([]);
    expect(KEEP_STUB).not.toContain('metrics.SCROLL_SAMPLE_MS');
  });

  it('common schema keeps only the id, origin and host patterns and the DurationMs cap (M2-01)', () => {
    expect(KEEP_COMMON).toEqual(['$defs.Uuid.pattern', '$defs.UuidV4.pattern', '$defs.Origin.pattern', '$defs.Host.pattern', '$defs.DurationMs.maximum']);
  });

  it('the stub keeps only the storage id and origin patterns (a subset of KEEP_COMMON)', () => {
    expect(KEEP_COMMON_STUB).toEqual(['$defs.Uuid.pattern', '$defs.Origin.pattern']);
    for (const p of KEEP_COMMON_STUB) expect(KEEP_COMMON).toContain(p);
  });
});
