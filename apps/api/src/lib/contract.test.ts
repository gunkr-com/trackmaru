// Contract validators: every frozen schema in one Ajv 2020 instance (contracts/README.md), plus the ingest
// reject-reason mapping (ingest-api: additionalProperties → unknown_field, required → missing_field, else invalid_value).
import { describe, expect, it } from 'vitest';
import { eventRejectReason, validator } from './contract.ts';

const PV = {
  id: '00000000-0000-4000-8000-000000000101', type: 'pageview', ts: 1795197600000,
  anon: '00000000-0000-4000-8000-000000000011', idp: 'persistent', sess: '00000000-0000-4000-8000-000000000021',
  page: '00000000-0000-4000-8000-000000000031', seq: 1, path: '/', props: { q: {}, ref: null, nav: 'initial', vw: 'lg' },
};

describe('validator', () => {
  it('validates admin Healthz', () => {
    expect(validator('admin-api', 'Healthz')({ status: 'ok' })).toBe(true);
    expect(validator('admin-api', 'Healthz')({ status: 'ok', x: 1 })).toBe(false);
  });
  it('throws for an unknown definition', () => {
    expect(() => validator('admin-api', 'Nope')).toThrow(/Nope/);
  });
});

describe('eventRejectReason', () => {
  it('accepts a valid pageview', () => {
    expect(eventRejectReason(PV)).toBeNull();
  });
  it('unknown_field for an extra field such as site_id (FX-07(e))', () => {
    expect(eventRejectReason({ ...PV, site_id: '00000000-0000-4000-8000-000000000001' })).toBe('unknown_field');
  });
  it('missing_field for a missing required field', () => {
    const { path: _p, ...rest } = PV;
    expect(eventRejectReason(rest)).toBe('missing_field');
  });
  it('invalid_value for wrong formats', () => {
    expect(eventRejectReason({ ...PV, id: 'not-a-uuid' })).toBe('invalid_value');
    expect(eventRejectReason({ ...PV, type: 'heartbeat' })).toBe('invalid_value');
    expect(eventRejectReason('x')).toBe('invalid_value');
  });
  it('unknown_field wins over missing_field when both happen', () => {
    const { path: _p, ...rest } = PV;
    expect(eventRejectReason({ ...rest, storage_id: 'x' })).toBe('unknown_field');
  });
});
