// Instance singleton (ADR-012, I-DEL-08): a session advisory lock on a dedicated connection. Real-PG and real-kill
// tests: tests/db/ledger.test.ts and tests/ops/ledger-process.test.ts.
import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { SINGLETON_KEY, SingletonHeld, acquireSingleton, type LockClient } from './singleton.ts';

function fakeClient(ok: boolean) {
  const em = new EventEmitter();
  const calls: string[] = [];
  const c: LockClient & { em: EventEmitter; calls: string[] } = {
    em,
    calls,
    connect: async () => void calls.push('connect'),
    query: async (sql: string, params?: unknown[]) => {
      calls.push(`${sql} ${JSON.stringify(params ?? [])}`);
      return { rows: [{ ok, pid: 4242 }] };
    },
    end: async () => void calls.push('end'),
    on: (ev: string, fn: (...a: unknown[]) => void) => void em.on(ev, fn),
  };
  return c;
}

describe('ledger singleton', () => {
  it('takes pg_try_advisory_lock(hashtext(key)) on its own connection and keeps it', async () => {
    const c = fakeClient(true);
    const lock = await acquireSingleton(() => c, () => {});
    expect(c.calls).toEqual(['connect', `select pg_try_advisory_lock(hashtext($1)) as ok, pg_backend_pid() as pid ${JSON.stringify([SINGLETON_KEY])}`]);
    expect(lock.pid).toBe(4242);
    await lock.release();
    expect(c.calls.at(-1)).toBe('end');
  });
  it('a held lock → SingletonHeld and the connection is closed (startup fails, ADR-012)', async () => {
    const c = fakeClient(false);
    await expect(acquireSingleton(() => c, () => {})).rejects.toBeInstanceOf(SingletonHeld);
    expect(c.calls.at(-1)).toBe('end');
  });
  it('losing the connection calls onLost once (the process goes fail-closed); a release does not', async () => {
    const lost: string[] = [];
    const c = fakeClient(true);
    await acquireSingleton(() => c, () => lost.push('lost'));
    c.em.emit('error', new Error('terminated'));
    c.em.emit('end');
    expect(lost).toEqual(['lost']);
    const d = fakeClient(true);
    const lock = await acquireSingleton(() => d, () => lost.push('lost2'));
    await lock.release();
    d.em.emit('end');
    expect(lost).toEqual(['lost']);
  });
  it('alive(): true while the session answers; false after the connection is lost or a query fails', async () => {
    const c = fakeClient(true);
    const lock = await acquireSingleton(() => c, () => {});
    expect(await lock.alive()).toBe(true);
    c.query = async () => { throw new Error('terminated'); };
    expect(await lock.alive()).toBe(false);
    const d = fakeClient(true);
    const lock2 = await acquireSingleton(() => d, () => {});
    d.em.emit('error', new Error('terminated'));
    expect(await lock2.alive()).toBe(false);
  });
});
