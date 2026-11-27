import { describe, expect, it } from 'vitest';
import type { Ratio } from '@trackmaru/contracts/query';
import { DEN0_TEXT, denTypeLabel, formatCount, formatDurationMs, NO_VALUE_TEXT, ratioParts, UNAVAILABLE_TEXT } from './format.ts';

const r = (p: Partial<Ratio>): Ratio => ({ num: 1, den: 3, den_type: 'session', low_sample: false, rate: 1 / 3, ...p });

describe('formatCount', () => {
  it('uses thousands separators and keeps 0 as 0', () => {
    expect(formatCount(1234567)).toBe('1,234,567');
    expect(formatCount(0)).toBe('0');
  });
});

describe('ratioParts (UX: "1/3 (33.3%)", rate shown only, never recomputed)', () => {
  it('formats num/den with the server rate as a 1-decimal percent', () => {
    expect(ratioParts(r({}))).toEqual({ fraction: '1/3', percent: '33.3%', text: '1/3 (33.3%)', den0: false });
  });

  it('uses rate, not num/den (contract: dashboard must not recompute)', () => {
    // rate deliberately differs from num/den to prove the server value is the one displayed
    expect(ratioParts(r({ num: 1, den: 3, rate: 0.5 }))).toMatchObject({ percent: '50.0%' });
  });

  it('den = 0 (rate null) → em dash and "해당 기간 분모 없음", never 0%', () => {
    const p = ratioParts(r({ num: 0, den: 0, rate: null }));
    expect(p.den0).toBe(true);
    expect(p.text).toBe('—');
    expect(p).toMatchObject({ note: DEN0_TEXT });
    expect(DEN0_TEXT).toBe('해당 기간 분모 없음');
    expect(JSON.stringify(p)).not.toMatch(/%/);
  });

  it('formats large fractions with separators', () => {
    expect(ratioParts(r({ num: 1200, den: 4000, rate: 0.3 })).text).toBe('1,200/4,000 (30.0%)');
  });
});

describe('fixed texts (UX 문구와 수치)', () => {
  it('distinguishes unavailable and no-value wording', () => {
    expect(UNAVAILABLE_TEXT).toBe('아직 제공되지 않음');
    expect(NO_VALUE_TEXT).toBe('값 없음');
  });
});

describe('formatDurationMs', () => {
  it.each([
    [0, '0초'],
    [500, '1초 미만'],
    [30000, '30초'],
    [102000, '1분 42초'],
    [3723000, '1시간 2분 3초'],
    [3600000, '1시간'],
  ])('%i ms → %s', (ms, text) => {
    expect(formatDurationMs(ms)).toBe(text);
  });
});

describe('denTypeLabel', () => {
  it('labels every contract den_type', () => {
    const all = ['session', 'visitor', 'pageview', 'page_instance', 'section_seen', 'section_inventory', 'section_exposed', 'event', 'seq_slot'] as const;
    for (const t of all) expect(denTypeLabel(t)).toMatch(/기준$/);
    expect(denTypeLabel('session')).toBe('세션 기준');
  });
});
