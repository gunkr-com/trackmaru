import { describe, expect, it } from 'vitest';
import { check, listJson, readJson } from './helpers';

type Fixture = {
  id: string;
  stage: string;
  batches?: { events: unknown[] }[];
  expect_rejected?: { batch: number; index: number; reason: string }[];
  expected?: unknown;
};

const files = listJson('fixtures');
const REQUIRED = ['FX-01', 'FX-02', 'FX-03', 'FX-04', 'FX-05', 'FX-06', 'FX-07', 'FX-08', 'FX-09', 'FX-12', 'FX-13', 'FX-14', 'FX-15'];

describe('fixtures', () => {
  it('cover the M0–M3 fixture set (FX-10 is M5, FX-11 is a code check)', () => {
    expect(files.map((f) => f.replace('.json', ''))).toEqual(expect.arrayContaining(REQUIRED));
  });

  it.each(files)('%s matches fixture.schema.json', (f) => {
    expect(check('fixture.schema.json', 'Fixture', readJson(`fixtures/${f}`))).toEqual([]);
  });

  it.each(files)('%s: every event is contract-valid unless listed in expect_rejected', (f) => {
    const fx = readJson<Fixture>(`fixtures/${f}`);
    const rejected = new Set((fx.expect_rejected ?? []).map((r) => `${r.batch}:${r.index}`));
    (fx.batches ?? []).forEach((b, bi) =>
      b.events.forEach((e, ei) => {
        const errs = check('events.schema.json', 'Event', e);
        if (rejected.has(`${bi}:${ei}`)) expect(errs.length, `${f} batch ${bi} event ${ei} should be invalid`).toBeGreaterThan(0);
        else expect(errs, `${f} batch ${bi} event ${ei}`).toEqual([]);
      }),
    );
  });

  it.each(files)('%s: every ratio in expected has num <= den and rate consistent', (f) => {
    const bad: string[] = [];
    const walk = (n: unknown, p: string) => {
      if (!n || typeof n !== 'object') return;
      const o = n as Record<string, unknown>;
      if (typeof o.num === 'number' && typeof o.den === 'number') {
        if (o.num > o.den) bad.push(`${p}: ${o.num}/${o.den}`);
        if ('rate' in o && o.den === 0 && o.rate !== null) bad.push(`${p}: den 0 but rate ${o.rate}`);
        if ('rate' in o && o.den > 0 && Math.abs((o.rate as number) - o.num / o.den) > 1e-9) bad.push(`${p}: rate mismatch`);
      }
      for (const [k, v] of Object.entries(o)) walk(v, `${p}.${k}`);
    };
    walk(readJson<Fixture>(`fixtures/${f}`).expected, f);
    expect(bad).toEqual([]);
  });
});

describe('MET-02: query examples agree with FX-01', () => {
  it('pages "/" scroll buckets cover all 3 snapshots (60, 25, 100)', () => {
    const row = readJson<any>('examples/query/PagesResponse.json').data.rows.find((r: any) => r.path === '/');
    expect(row.scroll).toEqual({ b0_24: 0, b25_49: 1, b50_74: 1, b75_99: 0, b100: 1, den: 3 });
  });
  it('seq_gap den is Σ max(seq) = 2+3+2+3 = 10 in every M2 example', () => {
    for (const f of listJson('examples/query').filter((n) => n.endsWith('Response.json'))) {
      const m = readJson<any>(`examples/query/${f}`).meta;
      if (m.coverage.seq_gap) expect(m.coverage.seq_gap.den, f).toBe(10);
    }
  });
});
