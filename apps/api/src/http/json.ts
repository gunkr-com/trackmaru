// Parse a JSON request body and validate it against a frozen contract definition.
import type { Context } from 'hono';
import { errorFields, validator } from '../lib/contract.ts';
import { apiError } from '../lib/http.ts';

export async function readJson<T = unknown>(c: Context, file: string, def: string): Promise<T | Response> {
  let body: unknown;
  try {
    body = JSON.parse(await c.req.text());
  } catch {
    return apiError(c, 400, 'validation_failed');
  }
  const v = validator(file, def);
  if (!v(body)) {
    const fields = errorFields(v.errors);
    // In admin-api.schema.json every `not` rule is the forbidden identity/credential key list (query_allow,
    // custom prop keys), which the contract reports as 400 forbidden_prop_key.
    const code = (v.errors ?? []).some((e) => e.keyword === 'not') ? 'forbidden_prop_key' : 'validation_failed';
    return apiError(c, 400, code, fields.length ? { fields } : {});
  }
  return body as T;
}
