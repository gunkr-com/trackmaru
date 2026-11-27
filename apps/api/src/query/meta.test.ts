// Common QueryMeta (query-api QueryMeta) for every query endpoint.
import { describe, expect, it } from 'vitest';
import { buildMeta } from './meta.ts';

const base = {
  site: { siteId: '00000000-0000-4000-8000-000000000100', tz: 'America/Los_Angeles' },
  params: { from: '2026-11-21', to: '2026-11-21' },
  tzdata: '2026f',
  bounds: { start: Date.parse('2026-11-21T08:00:00Z'), end: Date.parse('2026-11-22T08:00:00Z') },
  stage: 'M2' as const,
  unavailable: [],
  exclusions: { bot_events: 1, internal_events: 0 },
  coverage: { engagement_coverage: null, seq_gap: null },
};

describe('buildMeta', () => {
  it('fills the contract fields; provisional while now < end of `to` + MAX_SESSION', () => {
    const m = buildMeta({ ...base, now: new Date('2026-11-23T07:59:59.999Z') });
    expect(m).toEqual({
      site_id: base.site.siteId, from: '2026-11-21', to: '2026-11-21', tz: 'America/Los_Angeles', tzdata: '2026f',
      generated_at: '2026-11-23T07:59:59.999Z', contract: 2, metrics_version: 2, stage: 'M2', provisional: true,
      unavailable: [], exclusions: { bot_events: 1, internal_events: 0 }, coverage: { engagement_coverage: null, seq_gap: null },
      compare: null, filters: { path_group: null, source: null, device: null },
    });
    expect(buildMeta({ ...base, now: new Date('2026-11-23T08:00:00Z') }).provisional).toBe(false);
  });
});
