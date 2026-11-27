// English messages: same shape as Korean (the type enforces it; this checks at runtime too) and no Hangul left in any
// message, including the output of interpolating messages.
import { describe, expect, it } from 'vitest';
import { en } from './en.ts';
import { ko } from './ko.ts';

const HANGUL = /[ㄱ-힝]/;

type Leaf = { path: string; value: unknown };
function leaves(obj: unknown, path = ''): Leaf[] {
  if (obj && typeof obj === 'object') return Object.entries(obj as Record<string, unknown>).flatMap(([k, v]) => leaves(v, path ? `${path}.${k}` : k));
  return [{ path, value: obj }];
}

/** Calls message functions with sample arguments of every common kind. */
function sample(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'function') {
    const fn = value as (...a: unknown[]) => unknown;
    const out = fn('2', '3', '4', '5', '6');
    return typeof out === 'string' ? out : String(out);
  }
  return String(value);
}

describe('English messages', () => {
  it('cover exactly the Korean keys', () => {
    expect(leaves(en).map((l) => l.path)).toEqual(leaves(ko).map((l) => l.path));
  });

  it('kinds match (string vs function) for every key', () => {
    const kinds = (o: unknown) => leaves(o).map((l) => `${l.path}:${typeof l.value}`);
    expect(kinds(en)).toEqual(kinds(ko));
  });

  it('contain no Korean text (except the Korean name of the Korean locale), also after interpolation', () => {
    const bad = leaves(en).filter((l) => l.path !== 'locale.ko' && HANGUL.test(sample(l.value)));
    expect(bad.map((b) => b.path)).toEqual([]);
  });

  it('keep the UX wording limits in English (no "read", reservation or completion claims)', () => {
    const all = leaves(en).map((l) => sample(l.value)).join('\n');
    expect(all).not.toMatch(/\bread it\b|\bwas read\b|\bactually read\b|reading time|reservation|booking|inquiry complete|true dwell|every 100\s*ms|max 100\s*ms|consent rate/i);
    expect(all).not.toMatch(/undefined|NaN/);
    expect(en.format.den0).toBe('No denominator in this period');
    expect(en.format.lowSample).toBe('Small sample');
  });
});
