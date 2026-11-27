// Unit: pure helpers of the M2-05 configuration routes (DB behaviour is covered by tests/admin/m2-config.test.ts).
import { describe, expect, it } from 'vitest';
import { annotationText, isConfigId } from './config.ts';

describe('annotationText', () => {
  it('keeps automatic annotation text within the contract limit (1..200 chars)', () => {
    expect(annotationText('Goal created: ', 'Projects')).toBe('Goal created: Projects');
    const long = annotationText('Goal updated: ', 'x'.repeat(300));
    expect(long).toHaveLength(200);
    expect(long.startsWith('Goal updated: x')).toBe(true);
  });
});

describe('isConfigId', () => {
  it('accepts lowercase UUIDs only (anything else is the same 404 as a missing row)', () => {
    expect(isConfigId('9b2f6a1e-3c4d-4e5f-8a9b-0c1d2e3f4a5b')).toBe(true);
    expect(isConfigId('9B2F6A1E-3C4D-4E5F-8A9B-0C1D2E3F4A5B')).toBe(false);
    expect(isConfigId('NOT-A-UUID')).toBe(false);
    expect(isConfigId('')).toBe(false);
  });
});
