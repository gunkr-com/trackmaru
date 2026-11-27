// Q10 / ADR-015 stage option: M2 routes are registered only when the app is built with stage 'M2'. The single switch
// point is DEFAULT_STAGE, switched to 'M2' with parent approval (2026-11-14); M1-intent tests pin { stage: 'M1' }.
import { describe, expect, it } from 'vitest';
import { fakeDeps } from '../tests/support/fake-deps.ts';
import { DEFAULT_STAGE, stageOf } from './types.ts';

describe('stageOf', () => {
  it("DEFAULT_STAGE is pinned to 'M2' (switched with parent approval; M1 stays a test-only option)", () => {
    expect(DEFAULT_STAGE).toBe('M2');
  });
  it('falls back to DEFAULT_STAGE when AppDeps.stage is absent', () => {
    expect(stageOf(fakeDeps())).toBe(DEFAULT_STAGE);
  });
  it('returns the configured stage', () => {
    expect(stageOf(fakeDeps({ stage: 'M1' }))).toBe('M1');
    expect(stageOf(fakeDeps({ stage: 'M2' }))).toBe('M2');
  });
});
