// Durable file operations for the deletion ledger (V-12 rules). Synchronous on purpose: every call runs inside the
// ledger mutex and deletions are rare, so a short blocking write keeps append → fsync strictly ordered.
import { randomBytes } from 'node:crypto';
import { closeSync, existsSync, fstatSync, fsyncSync, ftruncateSync, openSync, readFileSync, readSync, renameSync, writeSync } from 'node:fs';
import { basename, join } from 'node:path';

export type FsyncFn = (fd: number, what: 'file' | 'dir') => void;
const realFsync: FsyncFn = (fd) => fsyncSync(fd);

export function readLedgerFile(path: string): Buffer | null {
  try {
    return readFileSync(path);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
}

function writeAll(fd: number, buf: Buffer) {
  let off = 0;
  while (off < buf.length) off += writeSync(fd, buf, off, buf.length - off);
}

export function fsyncDir(dir: string, fsync: FsyncFn = realFsync) {
  const fd = openSync(dir, 'r');
  try {
    fsync(fd, 'dir');
  } finally {
    closeSync(fd);
  }
}

// One line = one write on an O_APPEND fd (a short write repeats the rest), then fsync(file); fsync(dir) on create.
export function appendDurable(dir: string, path: string, line: string, fsync: FsyncFn = realFsync): void {
  const created = !existsSync(path);
  const fd = openSync(path, 'a', 0o600);
  try {
    writeAll(fd, Buffer.from(line, 'utf8'));
    fsync(fd, 'file');
  } finally {
    closeSync(fd);
  }
  if (created) fsyncDir(dir, fsync);
}

// Torn tail (no trailing newline = never acknowledged): fragment → new O_EXCL file + fsync → dir fsync → truncate the
// ledger to goodBytes + fsync. Returns the fragment file name (same directory as the ledger).
export function quarantineTail(dir: string, path: string, goodBytes: number, stamp: string, fsync: FsyncFn = realFsync): string {
  const frag = readFileSync(path).subarray(goodBytes);
  const name = `${basename(path)}.torn-${stamp}-${randomBytes(4).toString('hex')}`;
  const qfd = openSync(join(dir, name), 'wx', 0o600);
  try {
    writeAll(qfd, frag);
    fsync(qfd, 'file');
  } finally {
    closeSync(qfd);
  }
  fsyncDir(dir, fsync);
  const fd = openSync(path, 'r+');
  try {
    ftruncateSync(fd, goodBytes);
    fsync(fd, 'file');
  } finally {
    closeSync(fd);
  }
  return name;
}

// Operator restore / rebuild (CLI only, app stopped and singleton lock held): write the new ledger to an exclusive
// temp file + fsync, keep the old ledger as `.replaced-<stamp>-<rand>` (never deleted), rename the temp file into
// place, fsync the dir. Returns the kept file name or null when there was no ledger.
export function replaceLedger(dir: string, path: string, text: string, stamp: string, fsync: FsyncFn = realFsync): string | null {
  const tag = `${stamp}-${randomBytes(4).toString('hex')}`;
  const tmp = join(dir, `${basename(path)}.new-${tag}`);
  const fd = openSync(tmp, 'wx', 0o600);
  try {
    writeAll(fd, Buffer.from(text, 'utf8'));
    fsync(fd, 'file');
  } finally {
    closeSync(fd);
  }
  let kept: string | null = null;
  if (existsSync(path)) {
    kept = `${basename(path)}.replaced-${tag}`;
    renameSync(path, join(dir, kept));
  }
  renameSync(tmp, path);
  fsyncDir(dir, fsync);
  return kept;
}

// Bounded fencing (privacy / parent review): true only if the file still ends exactly at `size` with the bytes `last`
// (the process's own last line). A replaced, extended or rewritten ledger → false (the caller fails closed).
export function tailMatches(path: string, size: number, last: Buffer, read: typeof readSync = readSync): boolean {
  let fd: number;
  try {
    fd = openSync(path, 'r');
  } catch {
    return false;
  }
  try {
    if (fstatSync(fd).size !== size || last.length > size) return false;
    const b = Buffer.alloc(last.length);
    const n = read(fd, b, 0, b.length, size - b.length);
    return n === b.length && b.equals(last); // a short read never counts as a match
  } catch {
    return false; // EIO, EISDIR, …: treat as "changed" → the caller fails closed (never a thrown error)
  } finally {
    try {
      closeSync(fd);
    } catch {
      /* already unusable */
    }
  }
}
