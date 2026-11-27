// Durable ledger file layer (V-12 write rules): one write per line on an O_APPEND fd, fsync(file) before returning,
// fsync(dir) after creating a file, torn-tail quarantine = O_EXCL fragment file + fsync + dir fsync → ftruncate + fsync.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { appendDurable, quarantineTail, readLedgerFile, replaceLedger, tailMatches, type FsyncFn } from './file.ts';

let dir = '';
const file = () => join(dir, 'deletions.jsonl');
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'tm-t1vn-ledgerfile-'));
});
afterEach(() => {
  chmodSync(dir, 0o700);
  if (existsSync(file())) chmodSync(file(), 0o600);
  if (dir.startsWith(join(tmpdir(), 'tm-t1vn-ledgerfile-'))) rmSync(dir, { recursive: true });
});

describe('ledger file layer', () => {
  it('readLedgerFile: null when missing, bytes otherwise', () => {
    expect(readLedgerFile(file())).toBeNull();
    writeFileSync(file(), 'abc\n');
    expect(readLedgerFile(file())?.toString()).toBe('abc\n');
  });
  it('appendDurable creates the file, appends whole lines in order, fsyncs the file every time and the dir on create', () => {
    const calls: string[] = [];
    const spy: FsyncFn = (fd, what) => calls.push(what);
    appendDurable(dir, file(), 'one\n', spy);
    appendDurable(dir, file(), 'two\n', spy);
    expect(readFileSync(file(), 'utf8')).toBe('one\ntwo\n');
    expect(calls).toEqual(['file', 'dir', 'file']);
    expect(statSync(file()).mode & 0o777).toBe(0o600);
  });
  it('FX-15(b) a read-only ledger file → throws, file unchanged', () => {
    appendDurable(dir, file(), 'one\n');
    chmodSync(file(), 0o444);
    expect(() => appendDurable(dir, file(), 'two\n')).toThrow();
    expect(readFileSync(file(), 'utf8')).toBe('one\n');
  });
  it('a read-only ledger directory → creating the file throws', () => {
    chmodSync(dir, 0o500);
    expect(() => appendDurable(dir, file(), 'one\n')).toThrow();
  });
  it('an fsync failure is thrown to the caller (the service turns it into fail-closed)', () => {
    const boom: FsyncFn = () => {
      throw Object.assign(new Error('EIO'), { code: 'EIO' });
    };
    expect(() => appendDurable(dir, file(), 'one\n', boom)).toThrow('EIO');
  });
  it('FX-15(c) quarantineTail moves the fragment to an exclusive file, fsyncs it and the dir, then truncates the ledger', () => {
    writeFileSync(file(), 'good\n{"torn');
    const calls: string[] = [];
    const name = quarantineTail(dir, file(), 5, '2026-11-20T18-00-00-000Z', (fd, what) => calls.push(what));
    expect(readFileSync(file(), 'utf8')).toBe('good\n');
    expect(readFileSync(join(dir, name), 'utf8')).toBe('{"torn');
    expect(name).toMatch(/^deletions\.jsonl\.torn-2026-11-20T18-00-00-000Z-[0-9a-f]{8}$/);
    expect(calls).toEqual(['file', 'dir', 'file']);
    expect(readdirSync(dir).sort()).toEqual(['deletions.jsonl', name].sort());
  });
  it('replaceLedger: new content via an exclusive temp file + fsync, the old ledger kept as .replaced-<stamp>, dir fsynced', () => {
    writeFileSync(file(), 'old\n');
    const calls: string[] = [];
    const kept = replaceLedger(dir, file(), 'new\n', '2026-11-20T18-00-00-000Z', (fd, what) => calls.push(what));
    expect(readFileSync(file(), 'utf8')).toBe('new\n');
    expect(kept).toMatch(/^deletions\.jsonl\.replaced-2026-11-20T18-00-00-000Z-[0-9a-f]{8}$/);
    expect(readFileSync(join(dir, kept!), 'utf8')).toBe('old\n');
    expect(calls).toEqual(['file', 'dir']);
    expect(statSync(file()).mode & 0o777).toBe(0o600);
    expect(readdirSync(dir).sort()).toEqual(['deletions.jsonl', kept!].sort());
  });
  it('replaceLedger without an existing ledger: nothing kept', () => {
    expect(replaceLedger(dir, file(), 'new\n', 's')).toBeNull();
    expect(readFileSync(file(), 'utf8')).toBe('new\n');
  });
  it('tailMatches: exact size + last-line bytes → true; any read error or a short read → false (never throws)', () => {
    writeFileSync(file(), 'a\nbb\n');
    const last = Buffer.from('bb\n');
    expect(tailMatches(file(), 5, last)).toBe(true);
    expect(tailMatches(file(), 4, last)).toBe(false);
    expect(tailMatches(join(dir, 'missing'), 5, last)).toBe(false);
    const eio = () => { throw Object.assign(new Error('EIO'), { code: 'EIO' }); };
    expect(tailMatches(file(), 5, last, eio)).toBe(false);
    expect(tailMatches(file(), 5, last, () => 1)).toBe(false); // short read: fewer bytes than the expected tail
    mkdirSync(join(dir, 'as-dir'));
    expect(tailMatches(join(dir, 'as-dir'), 5, last)).toBe(false); // a real read error (EISDIR)
  });
});
