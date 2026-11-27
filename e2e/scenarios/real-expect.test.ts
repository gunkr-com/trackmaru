// Real-API expectations of SYN-B / SYN-C (explicit stage M2, run after the parent's default switch): the goal seeds
// are valid GoalCreate bodies (admin-api.schema.json), and the expected query numbers agree with the SDK-level
// visitor expectations they are derived from (sessions = visitors run, pageviews per path, entries/exits).
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { expect, test } from '@playwright/test';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { SYN_B_EXPECTED_M2, SYN_B_GOALS, SYN_B_REAL_VISITORS } from './syn-b.ts';
import { SYN_C_EXPECTED_M2, SYN_C_GOALS, SYN_C_VISITORS } from './syn-c.ts';
import type { M2Visitor } from './types.ts';

const req = createRequire(import.meta.url);
const schema = (n: string) => JSON.parse(readFileSync(req.resolve(`@trackmaru/contracts/schemas/${n}`), 'utf8')) as object;
const ajv = new Ajv2020({ strict: true, allErrors: true });
addFormats.default(ajv);
for (const n of ['common.schema.json', 'events.schema.json', 'query-api.schema.json', 'admin-api.schema.json']) ajv.addSchema(schema(n));
const vGoal = ajv.getSchema('urn:trackmaru:contracts:v1:admin-api.schema.json#/$defs/GoalCreate')!;

/** What the SDK-level expectations imply for the query numbers (one session per visitor in these scenarios). */
function implied(vs: M2Visitor[]) {
  const pages: Record<string, { pageviews: number; visitors: Set<string>; entries: number; exits: number; withPath: number }> = {};
  for (const v of vs) {
    const paths = v.pageviews.map((p) => p[0]);
    for (const p of new Set(paths)) {
      pages[p] ??= { pageviews: 0, visitors: new Set(), entries: 0, exits: 0, withPath: 0 };
      pages[p].withPath++;
      pages[p].visitors.add(v.id);
    }
    for (const p of paths) pages[p]!.pageviews++;
    pages[paths[0]!]!.entries++;
    pages[paths.at(-1)!]!.exits++;
  }
  const single = vs.filter((v) => v.pageviews.length === 1).length;
  const bounce = vs.filter((v) => v.pageviews.length === 1 && v.clicks.length === 0 && v.forms.length === 0).length;
  return { sessions: vs.length, pageviews: vs.reduce((n, v) => n + v.pageviews.length, 0), single, bounce, pages };
}

for (const [name, vs, exp, goals] of [
  ['SYN-B', SYN_B_REAL_VISITORS, SYN_B_EXPECTED_M2, SYN_B_GOALS],
  ['SYN-C', SYN_C_VISITORS, SYN_C_EXPECTED_M2, SYN_C_GOALS],
] as const) {
  test(`${name}: goal seeds are valid GoalCreate bodies with unique names`, () => {
    for (const g of goals) expect(vGoal(g), `${g.name}: ${ajv.errorsText(vGoal.errors)}`).toBe(true);
    expect(new Set(goals.map((g) => g.name)).size).toBe(goals.length);
    expect(Object.keys(exp.goals).sort()).toEqual(goals.map((g) => g.name).sort());
  });

  test(`${name}: expected overview and pages agree with the visitor expectations`, () => {
    const i = implied(vs);
    const o = exp.overview;
    expect([o.sessions, o.visitors, o.pageviews]).toEqual([i.sessions, i.sessions, i.pageviews]);
    expect(o.single_page).toEqual({ num: i.single, den: i.sessions });
    expect(o.bounce).toEqual({ num: i.bounce, den: i.sessions });
    expect(Object.keys(exp.pages).sort()).toEqual(Object.keys(i.pages).sort());
    for (const [p, r] of Object.entries(exp.pages)) {
      const m = i.pages[p]!;
      expect(r, p).toEqual({ pageviews: m.pageviews, visitors: m.visitors.size, entries: m.entries, exits: m.exits, exit_rate: { num: m.exits, den: m.withPath } });
    }
  });
}

test('SYN-B real-API run uses the non-bfcache visitors only (bfcache needs its own project)', () => {
  expect(SYN_B_REAL_VISITORS.every((v) => !v.bfcache)).toBe(true);
  expect(SYN_B_REAL_VISITORS.map((v) => v.id.slice(0, 2))).toEqual(['B1', 'B2', 'B3', 'B5']);
});
