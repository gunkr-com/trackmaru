// English admin messages (auth, sites, install, goal editor, settings): same shape as the Korean admin catalog, no
// Hangul left (also after interpolation and in code/text parts), and the UX wording limits hold in English too.
import { describe, expect, it } from 'vitest';
import { adminEn } from './admin-en.ts';
import { adminKo, partsText } from './admin-ko.ts';

const HANGUL = /[ㄱ-힝]/;

type Leaf = { path: string; value: unknown };
function leaves(obj: unknown, path = ''): Leaf[] {
  if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
    return Object.entries(obj as Record<string, unknown>).flatMap(([k, v]) => leaves(v, path ? `${path}.${k}` : k));
  }
  return [{ path, value: obj }];
}

/** Message value as text: strings as is, functions called with sample arguments, text parts joined. */
function sample(value: unknown): string {
  const out = typeof value === 'function' ? (value as (...a: unknown[]) => unknown)('2', '3', '4', '5') : value;
  if (Array.isArray(out)) return partsText(out);
  return String(out);
}

describe('admin English messages', () => {
  it('cover exactly the Korean admin keys with the same kinds', () => {
    const kinds = (o: unknown) => leaves(o).map((l) => `${l.path}:${typeof l.value}`);
    expect(kinds(adminEn)).toEqual(kinds(adminKo));
  });

  it('contain no Korean text, also after interpolation', () => {
    const bad = leaves(adminEn).filter((l) => HANGUL.test(sample(l.value)));
    expect(bad.map((b) => b.path)).toEqual([]);
  });

  it('never print undefined/NaN and keep the wording limits (no read, reservation or completion claims)', () => {
    const all = leaves(adminEn).map((l) => sample(l.value)).join('\n');
    expect(all).not.toMatch(/undefined|NaN|\[object/);
    expect(all).not.toMatch(/\bwas read\b|\bactually read\b|reading time|reservation|booking|inquiry complete|consent rate/i);
  });

  it('keep the irreversible-deletion safety notices explicit in English', () => {
    expect(adminEn.siteDeletion.notice).toMatch(/cannot be undone/);
    expect(adminEn.visitorDeletion.confirmCheck).toMatch(/cannot be undone/);
    expect(adminEn.general.shrinkCheck).toMatch(/cannot be undone/);
    expect(adminEn.siteDeletion.ledger).toMatch(/pseudonymous/);
    expect(adminEn.visitorDeletion.unknown('')).toMatch(/safe to send the request again/);
    expect(adminEn.goalEdit.deleteNotice).toMatch(/cannot be undone/);
    expect(adminEn.customProps.deleteNotice).toMatch(/retention period/);
  });

  it('English goal-rule validation messages exist for every field', () => {
    for (const k of ['path', 'host', 'dpath', 'label', 'section', 'form', 'name', 'click', 'attrsFormat', 'attrsMax'] as const) {
      expect(adminEn.goalRule[k]).toMatch(/\w/);
    }
    expect(adminEn.goalRule.attrsDup('tier')).toContain('tier');
  });
});
