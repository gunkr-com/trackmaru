// Pure helpers of the shared SYN-B/SYN-C real-API run (the full flow needs TM_REAL_API=1 and a stage-M2 server).
import { expect, test } from '@playwright/test';
import type { M2Visitor } from '../scenarios/types.ts';
import { finalsWanted, stageOf } from './realrun.ts';

const v = (pageviews: number, finals?: number[]): M2Visitor => ({ id: 'v', steps: [], pageviews: Array.from({ length: pageviews }, () => ['/', 'spa'] as ['/', 'spa']), finals, clicks: [], forms: [] });

test('finalsWanted: one per pageview unless the visitor lists finals', () => {
  expect(finalsWanted(v(3))).toBe(3);
  expect(finalsWanted(v(2, [1, 0]))).toBe(1);
  expect(finalsWanted(v(2, [1]))).toBe(2); // unlisted pages default to 1
});

test('stageOf reads meta.stage from an overview body and never throws', () => {
  expect(stageOf({ meta: { stage: 'M2' } })).toBe('M2');
  expect(stageOf({ error: 'x' })).toBe('unknown');
  expect(stageOf(null)).toBe('unknown');
});
