// Attention points are derived only from what the server reported: a server flag (provisional, low_sample), a count
// that is not zero, or a server rate that is not 1 / not 0. No invented good/bad thresholds and no new metrics.
import { describe, expect, it } from 'vitest';
import { ex } from '../test-support/examples.ts';
import { overviewAttention, qualityAttention } from './attention.ts';

describe('overviewAttention', () => {
  it('contract example M2: low sample (server flag) and excluded bot events', () => {
    const items = overviewAttention(ex.overviewM2());
    expect(items.map((i) => i.id)).toEqual(['lowSample', 'excluded']);
    expect(items[0]).toMatchObject({ id: 'lowSample', sessions: 3 });
    expect(items[1]).toMatchObject({ id: 'excluded', bot: 1, internal: 0 });
  });

  it('provisional, partial coverage, seq gap, memory-ID and unavailable fields, in a fixed order', () => {
    const res = ex.overviewM2();
    res.meta.provisional = true;
    res.meta.coverage.engagement_coverage = { num: 3, den: 4, den_type: 'page_instance', low_sample: true, rate: 0.75 };
    res.meta.coverage.seq_gap = { num: 1, den: 10, den_type: 'seq_slot', low_sample: true, rate: 0.1 };
    res.data.session_basis.memory_id = { num: 1, den: 2, den_type: 'visitor', low_sample: true, rate: 0.5 };
    res.meta.unavailable = ['session_basis.engaged'];
    expect(overviewAttention(res).map((i) => i.id)).toEqual(['provisional', 'lowSample', 'coverage', 'seqGap', 'memoryId', 'excluded', 'unavailable']);
  });

  it('no sessions → no low-sample item (nothing to qualify); M1 null coverage is not an item', () => {
    const res = ex.overviewM1();
    res.data.session_basis.sessions = 0;
    res.data.session_basis.bounce = { num: 0, den: 0, den_type: 'session', low_sample: true, rate: null };
    res.meta.exclusions = { bot_events: 0, internal_events: 0 };
    res.meta.unavailable = [];
    expect(overviewAttention(res)).toEqual([]);
  });

  it('contract example M1 as-is (null coverage, null engaged/memory_id) does not crash', () => {
    expect(overviewAttention(ex.overviewM1()).map((i) => i.id)).toEqual(['lowSample', 'excluded', 'unavailable']);
    expect(overviewAttention(ex.overviewM1()).at(-1)).toEqual({ id: 'unavailable', count: 5 });
  });

  it('a large sample without flags yields nothing', () => {
    const res = ex.overviewM2();
    res.data.session_basis.bounce.low_sample = false;
    res.meta.exclusions = { bot_events: 0, internal_events: 0 };
    expect(overviewAttention(res)).toEqual([]);
  });
});

describe('qualityAttention', () => {
  it('contract example: only the excluded bot events', () => {
    expect(qualityAttention(ex.dataQuality().data)).toEqual([{ id: 'excluded', bot: 1, internal: 0 }]);
  });

  it('non-zero rejections listed by count (largest first), plus other non-zero observed counts', () => {
    const d = ex.dataQuality().data;
    d.rejected.origin_denied = 2;
    d.rejected.too_large = 5;
    d.internal_events = 27;
    d.orphan_events = 1;
    d.suspicious_events = 3;
    d.prop_invalid = 1;
    d.click_without_exposure = 2;
    d.seq_gap = { num: 1, den: 2, den_type: 'seq_slot', low_sample: true, rate: 0.5 };
    d.clock_adjusted = { num: 1, den: 10, den_type: 'event', low_sample: true, rate: 0.1 };
    const items = qualityAttention(d);
    expect(items.map((i) => i.id)).toEqual(['rejected', 'excluded', 'suspicious', 'orphan', 'propDropped', 'clickWithoutExposure', 'seqGap', 'clockAdjusted']);
    expect(items[0]).toEqual({ id: 'rejected', reasons: [{ key: 'too_large', count: 5 }, { key: 'origin_denied', count: 2 }] });
    expect(items.find((i) => i.id === 'propDropped')).toEqual({ id: 'propDropped', unregistered: 0, invalid: 1 });
  });

  it('partial coverage, memory-ID visitors and unregistered property keys; masking (a privacy step) is not a point to check', () => {
    const d = ex.dataQuality().data;
    d.bot_events = 0;
    d.engagement_coverage = { num: 3, den: 4, den_type: 'page_instance', low_sample: true, rate: 0.75 };
    d.memory_id = { num: 1, den: 2, den_type: 'visitor', low_sample: true, rate: 0.5 };
    d.prop_unregistered = 2;
    d.masked_path_events = 9;
    expect(qualityAttention(d).map((i) => i.id)).toEqual(['propDropped', 'coverage', 'memoryId']);
  });

  it('coverage den 0 (rate null) is not reported as partial', () => {
    const d = ex.dataQuality().data;
    d.bot_events = 0;
    d.engagement_coverage = { num: 0, den: 0, den_type: 'page_instance', low_sample: true, rate: null };
    expect(qualityAttention(d)).toEqual([]);
  });
});
