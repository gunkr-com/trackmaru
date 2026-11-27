import { describe, expect, it } from 'vitest';
import { SDK_VERSION } from './version.ts';

describe('SDK_VERSION', () => {
  it('matches the IngestBatch sdk pattern (build injects the package version; tests see the dev value)', () => {
    expect(SDK_VERSION).toMatch(/^[0-9A-Za-z.+-]{1,20}$/);
    expect(SDK_VERSION).toBe('0.0.0-dev');
  });
});
