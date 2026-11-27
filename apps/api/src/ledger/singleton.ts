// Instance singleton for the deletion ledger (ADR-012): the process that holds a session advisory lock on a dedicated
// DB connection is the only ledger writer / verifier / replayer. A second instance fails to start. The lock is freed
// by PostgreSQL when the holder's session ends (crash, SIGKILL), so no stale PID file can block a restart. Losing the
// connection while running means another instance could take over → onLost (the caller goes fail-closed).
import pg from 'pg';

export const SINGLETON_KEY = 'trackmaru:ledger-singleton';

export class SingletonHeld extends Error {
  override name = 'SingletonHeld';
}

export interface LockClient {
  connect(): Promise<unknown>;
  query(sql: string, params?: unknown[]): Promise<{ rows: { ok?: boolean; pid?: number }[] }>;
  end(): Promise<unknown>;
  on(ev: 'error' | 'end', fn: (...a: unknown[]) => void): unknown;
}

export const pgLockClient = (connectionString: string) => (): LockClient => new pg.Client({ connectionString, options: '-c search_path=trackmaru' });

// pid = the lock session's backend pid (tests terminate exactly that session to simulate a lost lock).
// alive(): round-trips the lock session; false once it is lost — callers check it right before an irreversible step.
export async function acquireSingleton(make: () => LockClient, onLost: () => void): Promise<{ pid: number; alive(): Promise<boolean>; release(): Promise<void> }> {
  const c = make();
  let released = false;
  let lost = false;
  const lose = () => {
    if (released || lost) return;
    lost = true;
    onLost();
  };
  c.on('error', lose);
  c.on('end', lose);
  await c.connect();
  let ok = false;
  let pid = 0;
  try {
    const r = (await c.query('select pg_try_advisory_lock(hashtext($1)) as ok, pg_backend_pid() as pid', [SINGLETON_KEY])).rows[0];
    ok = !!r?.ok;
    pid = Number(r?.pid ?? 0);
  } catch (e) {
    released = true;
    await c.end().catch(() => {});
    throw e;
  }
  if (!ok) {
    released = true;
    await c.end().catch(() => {});
    throw new SingletonHeld('another trackmaru instance holds the ledger lock');
  }
  return {
    pid,
    async alive() {
      if (lost || released) return false;
      try {
        await c.query('select 1 as ok');
      } catch {
        return false;
      }
      return !lost;
    },
    async release() {
      released = true;
      await c.end().catch(() => {});
    },
  };
}
