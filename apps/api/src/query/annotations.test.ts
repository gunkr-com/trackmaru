// Annotation row mapping (query-api Annotation). Pure; the SQL is covered in tests/query/annotations.test.ts.
import { describe, expect, it } from 'vitest';
import { annotationRow } from './annotations.ts';

describe('annotationRow', () => {
  it('ISO timestamp, kind/text as stored, created_by null for automatic rows', () => {
    expect(annotationRow({ annotation_id: 'a', at: new Date('2026-11-20T18:00:00Z'), kind: 'config_change', text: 'goal added', created_by: null })).toEqual({
      annotation_id: 'a', at: '2026-11-20T18:00:00.000Z', kind: 'config_change', text: 'goal added', created_by: null,
    });
  });
});
