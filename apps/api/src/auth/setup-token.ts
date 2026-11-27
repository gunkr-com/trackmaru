// One-time setup token for the first account (ADR-007). Printed once by the CLI; only its hash is stored.
import type { Queryable } from '../db/pool.ts';
import { randomToken, sha256hex } from '../lib/crypto.ts';

export async function issueSetupToken(q: Queryable): Promise<string> {
  const [r] = await q.query<{ n: number }>('select count(*)::int as n from users');
  if ((r?.n ?? 0) > 0) throw new Error('setup is already complete: a user exists');
  const token = randomToken();
  await q.query('insert into setup_tokens(token_hash) values ($1)', [sha256hex(token)]);
  return token;
}
