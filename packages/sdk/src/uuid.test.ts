import { describe, expect, it } from 'vitest';
import common from '@trackmaru/contracts/schemas/common.schema.json' with { type: 'json' };
import { uuidv4 } from './uuid.ts';

const V4 = new RegExp(common.$defs.UuidV4.pattern);

describe('uuidv4', () => {
  it('matches common#/$defs/UuidV4 (lowercase, version 4, RFC variant)', () => {
    for (let i = 0; i < 200; i++) expect(uuidv4()).toMatch(V4);
  });
  it('uses crypto.getRandomValues (works on plain http pages, unlike randomUUID)', () => {
    const fill = (a: Uint8Array) => { a.fill(0xff); return a; };
    expect(uuidv4({ getRandomValues: fill } as unknown as Crypto)).toBe('ffffffff-ffff-4fff-bfff-ffffffffffff');
    const zero = (a: Uint8Array) => a.fill(0);
    expect(uuidv4({ getRandomValues: zero } as unknown as Crypto)).toBe('00000000-0000-4000-8000-000000000000');
  });
  it('is unique enough', () => {
    const s = new Set(Array.from({ length: 1000 }, () => uuidv4()));
    expect(s.size).toBe(1000);
  });
});
