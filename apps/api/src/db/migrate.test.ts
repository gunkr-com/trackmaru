// Unit: migration file discovery and checksums (no DB). DB behaviour: tests/db/migrate.test.ts.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { listMigrations } from './migrate.ts';

describe('listMigrations', () => {
  it('returns NNNN_name.sql files in version order with sha256 checksums, ignoring other files', () => {
    const d = mkdtempSync(join(tmpdir(), 'mig-'));
    writeFileSync(join(d, '0002_b.sql'), 'select 2;');
    writeFileSync(join(d, '0001_a.sql'), 'select 1;');
    writeFileSync(join(d, 'README.md'), 'x');
    const m = listMigrations(d);
    expect(m.map((x) => x.version)).toEqual(['0001_a', '0002_b']);
    expect(m[0]!.checksum).toMatch(/^[0-9a-f]{64}$/);
    expect(m[0]!.sql).toBe('select 1;');
  });
  it('rejects badly named files', () => {
    const d = mkdtempSync(join(tmpdir(), 'mig-'));
    writeFileSync(join(d, '1_bad.sql'), 'x');
    expect(() => listMigrations(d)).toThrow(/migration file name/);
  });
});
