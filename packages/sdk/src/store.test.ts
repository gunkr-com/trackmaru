// Browser storage (sdk-api.md §5): only tm_<storage id>_anon | _sess | _ignore in localStorage, written only
// after consent (callers open the store only when granted). Storage blocked → memory ids, idp "memory".
import { beforeEach, describe, expect, it } from 'vitest';
import common from '@trackmaru/contracts/schemas/common.schema.json' with { type: 'json' };
import { CONSTANTS } from '@trackmaru/contracts/constants';
import { clearNamespace, openStore } from './store.ts';

const V4 = new RegExp(common.$defs.UuidV4.pattern);
const SID = '00000000-0000-4000-8000-000000000100';
const OTHER = '00000000-0000-4000-8000-000000000200';
const IDLE = CONSTANTS.metrics.SESSION_IDLE_MS;
const ls = () => window.localStorage;
const blocked = () => { throw new DOMException('denied', 'SecurityError'); };

beforeEach(() => window.localStorage.clear());

describe('openStore with storage available', () => {
  it('T-STO-01: creates only tm_<sid>_anon on open; key names never contain the public key', () => {
    const s = openStore(ls, SID);
    expect(s.idp).toBe('persistent');
    expect(s.anon).toMatch(V4);
    expect(Object.keys(window.localStorage)).toEqual([`tm_${SID}_anon`]);
    expect(window.localStorage.getItem(`tm_${SID}_anon`)).toBe(s.anon);
  });

  it('reuses a stored anon (key rotation keeps the visitor: namespace is the storage id)', () => {
    const a = openStore(ls, SID).anon;
    expect(openStore(ls, SID).anon).toBe(a);
  });

  it('replaces a corrupted anon value', () => {
    window.localStorage.setItem(`tm_${SID}_anon`, 'garbage');
    const s = openStore(ls, SID);
    expect(s.anon).toMatch(V4);
    expect(window.localStorage.getItem(`tm_${SID}_anon`)).toBe(s.anon);
  });

  it('session: {sess, last_activity_at}; activity extends; idle > SESSION_IDLE_MS rotates', () => {
    const s = openStore(ls, SID);
    const a = s.session(1_000, true);
    expect(a).toMatch(V4);
    expect(JSON.parse(window.localStorage.getItem(`tm_${SID}_sess`)!)).toEqual({ sess: a, last_activity_at: 1_000 });
    expect(s.session(1_000 + IDLE, true)).toBe(a); // exactly IDLE: same session
    const t = 1_000 + IDLE + IDLE + 1;
    const b = s.session(t, true);
    expect(b).not.toBe(a);
    expect(JSON.parse(window.localStorage.getItem(`tm_${SID}_sess`)!)).toEqual({ sess: b, last_activity_at: t });
  });

  it('non-activity reads do not extend the session', () => {
    const s = openStore(ls, SID);
    const a = s.session(0, true);
    expect(s.session(IDLE - 1, false)).toBe(a);
    expect(JSON.parse(window.localStorage.getItem(`tm_${SID}_sess`)!).last_activity_at).toBe(0);
    expect(s.session(IDLE + 1, true)).not.toBe(a);
  });

  it('session survives a new page load (another store instance)', () => {
    const a = openStore(ls, SID).session(5, true);
    expect(openStore(ls, SID).session(10, true)).toBe(a);
  });

  it('ignore flag: tm_<sid>_ignore = "1", removed by ignore(false)', () => {
    const s = openStore(ls, SID);
    expect(s.ignored()).toBe(false);
    s.setIgnore(true);
    expect(window.localStorage.getItem(`tm_${SID}_ignore`)).toBe('1');
    expect(openStore(ls, SID).ignored()).toBe(true);
    s.setIgnore(false);
    expect(window.localStorage.getItem(`tm_${SID}_ignore`)).toBeNull();
  });
});

describe('storage blocked (T-STO-02)', () => {
  it('memory ids, idp memory, never throws', () => {
    const s = openStore(blocked, SID);
    expect(s.idp).toBe('memory');
    expect(s.anon).toMatch(V4);
    const a = s.session(0, true);
    expect(s.session(1, true)).toBe(a);
    s.setIgnore(true);
    expect(s.ignored()).toBe(true);
    expect(window.localStorage.length).toBe(0);
  });

  it('getItem works but setItem throws (quota / Safari private) → memory', () => {
    const fake = { getItem: () => null, setItem: () => { throw new Error('quota'); }, removeItem: () => {}, key: () => null, length: 0 } as unknown as Storage;
    const s = openStore(() => fake, SID);
    expect(s.idp).toBe('memory');
    expect(() => s.session(0, true)).not.toThrow();
  });
});

describe('clearNamespace (consent denied)', () => {
  it("removes only this site's tm_<sid>_* keys", () => {
    window.localStorage.setItem(`tm_${SID}_anon`, 'a');
    window.localStorage.setItem(`tm_${SID}_sess`, 'b');
    window.localStorage.setItem(`tm_${SID}_ignore`, '1');
    window.localStorage.setItem(`tm_${OTHER}_anon`, 'other');
    window.localStorage.setItem('host_app_key', 'keep');
    clearNamespace(ls, SID);
    expect(Object.keys(window.localStorage).sort()).toEqual(['host_app_key', `tm_${OTHER}_anon`]);
  });
  it('never throws when storage is blocked', () => {
    expect(() => clearNamespace(blocked, SID)).not.toThrow();
  });
});

describe('P-IGNORE-STORAGE01: storage that starts failing after open keeps the requested ignore state', () => {
  function working() {
    const m = new Map<string, string>();
    const fake = {
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => void m.set(k, v),
      removeItem: (k: string) => void m.delete(k),
      key: () => null,
      length: 0,
    };
    return { m, fake, s: openStore(() => fake as unknown as Storage, SID) };
  }
  const boom = () => {
    throw new Error('blocked later');
  };

  it('setItem fails → ignore(true) still applies in memory', () => {
    const { fake, s } = working();
    expect(s.idp).toBe('persistent');
    fake.setItem = boom;
    s.setIgnore(true);
    expect(s.ignored()).toBe(true);
  });

  it('removeItem fails → ignore(false) still applies in memory although the stored flag stays', () => {
    const { m, fake, s } = working();
    s.setIgnore(true);
    fake.removeItem = boom;
    s.setIgnore(false);
    expect(m.get(`tm_${SID}_ignore`)).toBe('1');
    expect(s.ignored()).toBe(false);
  });

  it('getItem fails → the last requested value is used', () => {
    const { fake, s } = working();
    s.setIgnore(true);
    fake.getItem = boom;
    expect(s.ignored()).toBe(true);
  });

  it('while storage works, another tab’s value is still read (cross-tab sync kept)', () => {
    const { m, s } = working();
    s.setIgnore(false);
    m.set(`tm_${SID}_ignore`, '1');
    expect(s.ignored()).toBe(true);
    m.delete(`tm_${SID}_ignore`);
    expect(s.ignored()).toBe(false);
  });

  it('a later successful write returns to reading the shared store', () => {
    const { m, fake, s } = working();
    const set = fake.setItem;
    fake.setItem = boom;
    s.setIgnore(true);
    fake.setItem = set;
    s.setIgnore(false);
    m.set(`tm_${SID}_ignore`, '1'); // another tab
    expect(s.ignored()).toBe(true);
  });
});

describe('O-I1: the last value read from the shared store is remembered for a later read failure', () => {
  it('another tab turned ignore on, this tab read it, then getItem fails → still ignored', () => {
    const m = new Map<string, string>();
    const fake = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), key: () => null, length: 0 };
    const s = openStore(() => fake as unknown as Storage, SID);
    m.set(`tm_${SID}_ignore`, '1'); // other tab
    expect(s.ignored()).toBe(true);
    fake.getItem = () => {
      throw new Error('blocked later');
    };
    expect(s.ignored()).toBe(true);
  });
});

describe('P-M2E-03 revoked(): this tab’s visitor id was withdrawn in the shared store (ADR-009)', () => {
  function working() {
    const m = new Map<string, string>();
    const fake = {
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => void m.set(k, v),
      removeItem: (k: string) => void m.delete(k),
      key: () => null,
      length: 0,
    };
    return { m, fake, s: openStore(() => fake as unknown as Storage, SID) };
  }
  const A = `tm_${SID}_anon`;

  it('false while the stored anon equals this tab’s; true for null, another UUID, a non-UUID or a read exception (latched)', () => {
    for (const change of [
      (m: Map<string, string>) => m.delete(A),
      (m: Map<string, string>) => m.set(A, '00000000-0000-4000-8000-0000000000ff'),
      (m: Map<string, string>) => m.set(A, 'garbage'),
    ]) {
      const { m, s } = working();
      expect(s.revoked()).toBe(false);
      change(m);
      expect(s.revoked()).toBe(true);
      m.set(A, s.anon); // restored later: still revoked (latch)
      expect(s.revoked()).toBe(true);
    }
    const { fake, s } = working();
    fake.getItem = () => {
      throw new Error('read fails mid-session');
    };
    expect(s.revoked()).toBe(true);
  });

  it('memory mode (storage blocked at grant) is never revoked', () => {
    const s = openStore(() => {
      throw new DOMException('denied', 'SecurityError');
    }, SID);
    expect(s.idp).toBe('memory');
    expect(s.revoked()).toBe(false);
  });

  it('once revoked, no session or ignore write reaches storage', () => {
    const { m, s } = working();
    s.session(1000, true);
    m.delete(A);
    m.delete(`tm_${SID}_sess`);
    s.session(2000, true);
    s.setIgnore(true);
    expect([...m.keys()]).toEqual([]);
  });

  it('a write that only fails is not a withdrawal', () => {
    const { fake, s } = working();
    fake.setItem = () => {
      throw new Error('quota');
    };
    s.session(1000, true);
    expect(s.revoked()).toBe(false);
  });

  it('grant init: a stored anon is adopted; after minting, a read-back of another UUID is followed and never overwritten', () => {
    const other = '00000000-0000-4000-8000-0000000000aa';
    const m = new Map<string, string>();
    let sets = 0;
    const fake = {
      getItem: (k: string) => (k === A && sets > 0 ? other : (m.get(k) ?? null)),
      setItem: (k: string, v: string) => {
        if (k === A) sets++;
        m.set(k, v);
      },
      removeItem: (k: string) => void m.delete(k),
      key: () => null,
      length: 0,
    };
    const s = openStore(() => fake as unknown as Storage, SID);
    expect(s.anon).toBe(other);
    expect(sets).toBe(1);
    expect(s.revoked()).toBe(false);
  });

  it('grant init: a read-back of null after minting (another tab withdrew) → revoked, never re-created', () => {
    let sets = 0;
    const fake = {
      getItem: () => null,
      setItem: () => void sets++,
      removeItem: () => {},
      key: () => null,
      length: 0,
    };
    const s = openStore(() => fake as unknown as Storage, SID);
    expect(s.revoked()).toBe(true);
    expect(sets).toBe(1);
  });
});

describe('P-M2E-03 grant read-back latch (parent): a null / non-UUID read-back right after minting revokes for good', () => {
  const A = `tm_${SID}_anon`;
  function flaky(firstBack: string | null) {
    const m = new Map<string, string>();
    let backs = 0;
    let sets = 0;
    const fake = {
      getItem: (k: string) => {
        if (k === A && m.has(A) && backs++ === 0) return firstBack; // the read-back right after the write
        return m.get(k) ?? null; // later reads see the value this tab wrote
      },
      setItem: (k: string, v: string) => {
        if (k === A) sets++;
        m.set(k, v);
      },
      removeItem: (k: string) => void m.delete(k),
      key: () => null,
      length: 0,
    };
    return { fake, sets: () => sets };
  }

  it.each([null, 'garbage'])('read-back %s, later reads show the written id again → still revoked, no second write', (back) => {
    const f = flaky(back);
    const s = openStore(() => f.fake as unknown as Storage, SID);
    expect(s.revoked()).toBe(true);
    s.session(1000, true);
    expect(f.sets()).toBe(1);
  });
});
