// clearNamespace lives in its own module so the inline stub can use it without pulling core constants.
import { beforeEach, describe, expect, it } from 'vitest';
import { clearNamespace, namespacePrefix } from './namespace.ts';

const SID = '00000000-0000-4000-8000-000000000100';
beforeEach(() => window.localStorage.clear());

describe('namespace', () => {
  it('prefix is tm_<storage id>_', () => expect(namespacePrefix(SID)).toBe(`tm_${SID}_`));
  it('removes only matching keys, tolerates a blocked storage', () => {
    window.localStorage.setItem(`tm_${SID}_anon`, 'a');
    window.localStorage.setItem(`tm_${SID}x_anon`, 'not this site');
    window.localStorage.setItem('tm_other', 'keep');
    clearNamespace(() => window.localStorage, SID);
    expect(Object.keys(window.localStorage).sort()).toEqual([`tm_${SID}x_anon`, 'tm_other']);
    expect(() => clearNamespace(() => { throw new Error('blocked'); }, SID)).not.toThrow();
  });
});

// P03-R1 (privacy r1, t1tw scope: anon-first only). Another context of this site reads tm_<sid>_anon to decide
// whether it is closed, so the visitor id goes first, then the rest of the namespace.
describe('clearNamespace removes this site’s anon key first (P03-R1 anon-first)', () => {
  const OTHER_SID = '00000000-0000-4000-8000-000000000200';
  function recording(init: Record<string, string>, fail: { anon?: boolean; scan?: boolean } = {}) {
    const m = new Map(Object.entries(init));
    const removed: string[] = []; // effective removals (a stored key went away: what other contexts can observe)
    const calls: string[] = []; // every removeItem call
    const fake = {
      get length() {
        if (fail.scan) throw new Error('scan');
        return m.size;
      },
      key: (i: number) => [...m.keys()][i] ?? null,
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => void m.set(k, v),
      removeItem: (k: string) => {
        calls.push(k);
        if (fail.anon && k === `tm_${SID}_anon`) throw new Error('remove');
        if (m.delete(k)) removed.push(k);
      },
    } as unknown as Storage;
    return { fake, removed, calls, m };
  }

  it('anon is removed before sess / ignore whatever the storage key order is; other sites and host keys stay', () => {
    const { fake, removed, calls, m } = recording({
      [`tm_${SID}_ignore`]: '1',
      [`tm_${SID}_sess`]: 's',
      [`tm_${OTHER_SID}_anon`]: 'other',
      host_key: 'keep',
      [`tm_${SID}_anon`]: 'a',
    });
    clearNamespace(() => fake, SID);
    expect(calls[0]).toBe(`tm_${SID}_anon`);
    expect(removed[0]).toBe(`tm_${SID}_anon`);
    expect(removed.slice(1).sort()).toEqual([`tm_${SID}_ignore`, `tm_${SID}_sess`]);
    for (const k of calls) expect(k.startsWith(`tm_${SID}_`), k).toBe(true); // no call on another site's or host keys
    expect([...m.keys()].sort()).toEqual(['host_key', `tm_${OTHER_SID}_anon`]);
  });

  it('no anon key stored: the rest is still removed, nothing thrown', () => {
    const { fake, m } = recording({ [`tm_${SID}_ignore`]: '1', [`tm_${SID}_sess`]: 's', host_key: 'keep' });
    expect(() => clearNamespace(() => fake, SID)).not.toThrow();
    expect([...m.keys()]).toEqual(['host_key']);
  });

  it('removing anon throws: the rest of the namespace is still removed (best effort), nothing thrown', () => {
    const { fake, m } = recording({ [`tm_${SID}_anon`]: 'a', [`tm_${SID}_sess`]: 's' }, { anon: true });
    expect(() => clearNamespace(() => fake, SID)).not.toThrow();
    expect([...m.keys()]).toEqual([`tm_${SID}_anon`]);
  });

  // Enumeration runs before the removals (stub byte guard: one list, anon at its head), so a storage that fails
  // while listing keys removes nothing — the same as before P03-R1. Only "never throws" is required here.
  it('enumeration throws: nothing thrown', () => {
    const { fake } = recording({ [`tm_${SID}_anon`]: 'a', [`tm_${SID}_sess`]: 's' }, { scan: true });
    expect(() => clearNamespace(() => fake, SID)).not.toThrow();
  });

  it('getStorage throws at the start: nothing thrown', () => {
    expect(() => clearNamespace(() => { throw new Error('denied'); }, SID)).not.toThrow();
  });
});
