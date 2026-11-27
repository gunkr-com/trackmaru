// Visitor storage (sdk-api.md §5). Keys tm_<storage id>_anon | _sess | _ignore in localStorage only.
// Open only after consent. If storage cannot be read and written, everything lives in memory (idp "memory").
import { SESSION_IDLE_MS, UUIDV4_RE } from './constants.ts';
import { namespacePrefix } from './namespace.ts';
import { uuidv4 } from './uuid.ts';

export { clearNamespace } from './namespace.ts';

export type Idp = 'persistent' | 'memory';
export interface Store {
  readonly anon: string;
  readonly idp: Idp;
  /** Persistent mode: the stored visitor id is no longer this tab's (null, another value, unreadable). Latched.
   * Memory mode: always false (no signal). P-M2E-03, ADR-009. */
  revoked(): boolean;
  /** Current session id at `now`; `activity` (user input, pageview) extends it. Idle > SESSION_IDLE_MS → new. */
  session(now: number, activity: boolean): string;
  ignored(): boolean;
  setIgnore(on: boolean): void;
}
type GetStorage = () => Storage;
interface SessRecord {
  sess: string;
  last_activity_at: number;
}


function parseSess(v: string | null): SessRecord | null {
  if (v === null) return null;
  try {
    const o = JSON.parse(v) as Partial<SessRecord>;
    return typeof o.sess === 'string' && UUIDV4_RE.test(o.sess) && typeof o.last_activity_at === 'number' ? (o as SessRecord) : null;
  } catch {
    return null;
  }
}

/** onRevoke: called once when revoked() first turns true (P-M2E-03: the instance closes, also from a write). */
export function openStore(getStorage: GetStorage, sid: string, onRevoke?: () => void): Store {
  const k = (name: string) => namespacePrefix(sid) + name;
  let ls: Storage | null = null;
  let anon: string;
  let gone = false;
  try {
    ls = getStorage();
    const stored = ls.getItem(k('anon'));
    if (stored !== null && UUIDV4_RE.test(stored)) anon = stored;
    else {
      anon = uuidv4();
      ls.setItem(k('anon'), anon);
      // Read back: another tab may have minted (follow its valid id, never overwrite) or withdrawn meanwhile.
      // null or a non-UUID latches revoked at once, even if a later read shows this id again; never re-created.
      // ADR-009 grant-init mitigation.
      const back = ls.getItem(k('anon'));
      if (back !== anon) {
        if (back !== null && UUIDV4_RE.test(back)) anon = back;
        else gone = true;
      }
    }
  } catch {
    ls = null;
    anon = uuidv4();
  }
  let mem: SessRecord | null = null;
  let memIgnore = false;
  const read = (name: string): string | null => {
    try {
      return ls ? ls.getItem(k(name)) : null;
    } catch {
      return null;
    }
  };
  const revoked = (): boolean => {
    if (!gone && ls)
    {
      try {
        gone = ls.getItem(k('anon')) !== anon;
      } catch {
        gone = true; // unreadable mid-session: fail closed
      }
      if (gone) onRevoke?.();
    }
    return gone;
  };
  const write = (name: string, v: string | null): boolean => {
    try {
      if (!ls || revoked()) return false;
      if (v === null) ls.removeItem(k(name));
      else ls.setItem(k(name), v);
      return true;
    } catch {
      return false; // keep the in-memory value
    }
  };
  // ignore: the shared store is the truth while it works (other tabs' toggles are seen); once this tab's own
  // write failed, or a read fails, the last value this tab asked for applies (P-IGNORE-STORAGE01).
  memIgnore = read('ignore') === '1';
  let memOnly = false;
  return {
    anon,
    idp: ls ? 'persistent' : 'memory',
    revoked,
    session(now, activity) {
      let r = parseSess(read('sess')) ?? mem;
      if (!r || now - r.last_activity_at > SESSION_IDLE_MS) r = { sess: uuidv4(), last_activity_at: now };
      else if (activity) r = { sess: r.sess, last_activity_at: Math.max(now, r.last_activity_at) };
      if (activity || r !== mem) {
        mem = r;
        write('sess', JSON.stringify(r));
      }
      return r.sess;
    },
    ignored() {
      if (ls && !memOnly)
        try {
          return (memIgnore = ls.getItem(k('ignore')) === '1'); // remembered for a later read failure (O-I1)
        } catch {
          /* fall back to memory */
        }
      return memIgnore;
    },
    setIgnore(on) {
      memIgnore = on;
      memOnly = !write('ignore', on ? '1' : null);
    },
  };
}
