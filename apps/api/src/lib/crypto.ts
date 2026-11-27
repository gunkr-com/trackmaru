import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';

// 256-bit random token, base64url (43 chars) — matches the contract token pattern ^[0-9A-Za-z_-]{32,128}$.
export const randomToken = (): string => randomBytes(32).toString('base64url');
export const sha256hex = (s: string): string => createHash('sha256').update(s).digest('hex');
export const uuid = (): string => randomUUID();

export function safeEqual(a: string | undefined | null, b: string): boolean {
  if (typeof a !== 'string') return false;
  const x = createHash('sha256').update(a).digest();
  const y = createHash('sha256').update(b).digest();
  return timingSafeEqual(x, y) && a.length === b.length;
}
