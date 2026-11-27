// argon2id via @node-rs/argon2 (ADR-007). Library defaults are argon2id, m=19456 KiB, t=2, p=1 (OWASP baseline).
import { hash, verify } from '@node-rs/argon2';
import { randomToken } from '../lib/crypto.ts';

export const hashPassword = (password: string): Promise<string> => hash(password);

export async function verifyPassword(phc: string | null | undefined, password: string): Promise<boolean> {
  if (!phc) return false;
  try {
    return await verify(phc, password);
  } catch {
    return false;
  }
}

let dummy: Promise<string> | undefined;
// Same cost as a real verification so unknown logins are not distinguishable by timing.
export async function dummyVerify(password: string): Promise<false> {
  dummy ??= hashPassword(randomToken());
  await verifyPassword(await dummy, password);
  return false;
}
