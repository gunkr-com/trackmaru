// @vitest-environment node
// O1-A (architect sdk-size-o1-analysis.md §2, t1tw approval 2026-11-14): the bundle gets constants.ts /
// stub-constants.ts as build-time evaluated literals. serializeModule turns a module namespace into
// `export const NAME = <literal>;` text. Requirements tested here: every export of the real modules comes back equal
// (live contract, so it follows contract changes), unsupported or missing values fail the build (never emit), the
// text is safe inside an inline <script>, and strings / regexps with special characters round-trip exactly.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as CORE from '../constants.ts';
import * as STUB from '../stub-constants.ts';
import { serializeModule } from './serialize.ts';

const dir = mkdtempSync(join(tmpdir(), 'tm-serialize-'));
let n = 0;
async function roundTrip(mod: Record<string, unknown>): Promise<Record<string, unknown>> {
  const file = join(dir, `m${n++}.mjs`);
  writeFileSync(file, serializeModule(mod));
  return (await import(pathToFileURL(file).href)) as Record<string, unknown>;
}

/** Equality rules of the analysis: primitive identity comparison (same value, -0 distinct), arrays by length+elements, objects incl. key order,
 * RegExp by source and flags. Returns the first difference path or null. */
function diff(a: unknown, b: unknown, at: string): string | null {
  if (a instanceof RegExp || b instanceof RegExp) {
    if (!(a instanceof RegExp && b instanceof RegExp)) return `${at}: RegExp vs non-RegExp`;
    return a.source === b.source && a.flags === b.flags ? null : `${at}: /${a.source}/${a.flags} vs /${b.source}/${b.flags}`;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!(Array.isArray(a) && Array.isArray(b)) || a.length !== b.length) return `${at}: array shape`;
    for (let i = 0; i < a.length; i++) {
      const d = diff(a[i], b[i], `${at}[${i}]`);
      if (d) return d;
    }
    return null;
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    if (ka.join('\0') !== kb.join('\0')) return `${at}: keys ${ka.join(',')} vs ${kb.join(',')}`;
    for (const k of ka) {
      const d = diff((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], `${at}.${k}`);
      if (d) return d;
    }
    return null;
  }
  return Object.is(a, b) ? null : `${at}: ${String(a)} vs ${String(b)}`;
}

describe('serializeModule on the real constants modules', () => {
  for (const [name, mod, count] of [
    ['constants.ts', CORE, 36], // 35 + SCROLL_SAMPLE_MS (SDK 0.2.0)
    ['stub-constants.ts', STUB, 5],
  ] as const) {
    it(`${name}: all ${count} exports come back equal, none missing or extra`, async () => {
      const back = await roundTrip(mod);
      expect(Object.keys(back).sort()).toEqual(Object.keys(mod).sort());
      expect(Object.keys(mod)).toHaveLength(count);
      for (const k of Object.keys(mod)) expect(diff(mod[k as keyof typeof mod], back[k], k), k).toBeNull();
    });
  }

  it('the text is safe inside an inline <script> and uses regexp literals, not new RegExp', () => {
    for (const mod of [CORE, STUB]) {
      const text = serializeModule(mod);
      expect(text).not.toMatch(/<\/script/i);
      expect(text).not.toMatch(/<!--/);
      expect(text).not.toContain('new RegExp');
      expect(text).not.toMatch(/[\u2028\u2029]/);
    }
  });
});

describe('serializeModule edge cases it must handle exactly', () => {
  it('strings with line terminators, quotes, backslash, slash, </script and non-ASCII', async () => {
    const s = 'a\nb\rc\u2028d\u2029e"f\\g/h</script><!--i 한글 \u0000';
    const back = await roundTrip({ S: s, L: ['</SCRIPT>', 'x'] });
    expect(back.S).toBe(s);
    expect(back.L).toEqual(['</SCRIPT>', 'x']);
    expect(serializeModule({ S: s, L: ['</SCRIPT>'] })).not.toMatch(/<\/script|<!--|[\u2028\u2029]/i);
  });

  it('regexps with slash, backslash, classes and </script round-trip source exactly', async () => {
    const res = [/^a\/b$/, /[/\]]+/, /^https?:\/\/x(:\d+)?$/, new RegExp('</script'), /\u2028/];
    const back = await roundTrip({ R: res });
    expect((back.R as RegExp[]).map((r) => [r.source, r.flags])).toEqual(res.map((r) => [r.source, r.flags]));
    expect(serializeModule({ R: res })).not.toMatch(/<\/script/i);
  });

  it('objects keep key order; non-identifier keys are quoted; numbers incl. 0.5 and large integers', async () => {
    const o = { b: 1, a: 0.5, 'with-dash': 2, $comment: 'x', big: 86_400_000 };
    const back = await roundTrip({ O: o });
    expect(diff(o, back.O, 'O')).toBeNull();
  });
});

describe('serializeModule fails closed (throws, never emits)', () => {
  const cases: [string, unknown][] = [
    ['undefined (missing contract value)', undefined],
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['-0', -0],
    ['bigint', 1n],
    ['symbol', Symbol('x')],
    ['function', () => 1],
    ['Map', new Map()],
    ['Set', new Set()],
    ['Date', new Date(0)],
    ['class instance', new (class X {})()],
    ['regexp with a flag', /a/i],
    ['empty regexp (new RegExp(undefined) from a missing pattern)', new RegExp(undefined as unknown as string)],
    ['regexp with lastIndex state', Object.assign(/a/, { lastIndex: 1 })],
    ['sparse array', [1, , 3]],
    ['__proto__ key', JSON.parse('{"__proto__":1}') as unknown],
    ['integer-like key (order would change)', { b: 1, 2: 0 }],
    ['getter', Object.defineProperty({}, 'g', { get: () => 1, enumerable: true })],
  ];
  for (const [what, v] of cases)
    it(what, () => {
      expect(() => serializeModule({ X: v })).toThrow(/X/);
    });

  // Arrays: only own data properties "0".."n-1" plus length are accepted (real input is JSON-derived plain arrays).
  it('array with an accessor index', () => {
    const a = [1, 2];
    Object.defineProperty(a, 1, { get: () => 2, enumerable: true });
    expect(() => serializeModule({ X: a })).toThrow(/X/);
  });
  it('array with an own symbol property', () => {
    expect(() => serializeModule({ X: Object.assign([1], { [Symbol('s')]: 1 }) })).toThrow(/X/);
  });
  it('array with an extra named property', () => {
    expect(() => serializeModule({ X: Object.assign([1], { extra: 1 }) })).toThrow(/X/);
  });
  it('array with a non-enumerable index', () => {
    const a = [1];
    Object.defineProperty(a, 0, { value: 1, enumerable: false });
    expect(() => serializeModule({ X: a })).toThrow(/X/);
  });
  // Objects: plain Object.prototype only (null-prototype and other prototypes are not real inputs).
  it('null-prototype object', () => {
    expect(() => serializeModule({ X: Object.assign(Object.create(null) as object, { a: 1 }) })).toThrow(/X/);
  });
  it('object with an own symbol property', () => {
    expect(() => serializeModule({ X: { a: 1, [Symbol('s')]: 2 } })).toThrow(/X/);
  });
  it('non-enumerable object property', () => {
    expect(() => serializeModule({ X: Object.defineProperty({ a: 1 }, 'h', { value: 2, enumerable: false }) })).toThrow(/X/);
  });
  it('an export that is an accessor', () => {
    expect(() => serializeModule(Object.defineProperty({}, 'X', { get: () => 1, enumerable: true }) as Record<string, unknown>)).toThrow(/X/);
  });

  it('a cycle', () => {
    const a: Record<string, unknown> = {};
    a.self = a;
    expect(() => serializeModule({ X: a })).toThrow(/X/);
  });

  it('an export name that is not an identifier', () => {
    expect(() => serializeModule({ 'not-ok': 1 })).toThrow(/not-ok/);
  });
});
