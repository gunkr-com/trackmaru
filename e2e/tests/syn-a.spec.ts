// M1-07 SYN-A runner. Scenario and expectations: scenarios/syn-a.ts.
// Now: the SDK side against the test collector (pre-consent requests 0, pageviews per visitor, sessions/visitors
// derived from the collected events). Real API comparison (seed site via admin API, GET overview, compare the M1
// fields) needs M1-02/04/05 and runs only with TM_REAL_API=1; until then it is reported NOT RUN.
import { expect, test } from '@playwright/test';
import { SYN_A_EXPECTED_OVERVIEW_M1, SYN_A_PRECONSENT_REQUESTS, SYN_A_TZ, SYN_A_UA, SYN_A_VISITORS } from '../scenarios/syn-a.ts';
import { events, KEY, queryErrors, schemaErrors, SID } from '../support/harness.ts';
import { siteLocalDate, startRealEnv } from '../support/realapi.ts';
import { startServer, type TestServer } from '../support/server.ts';
import { startSyntheticSite, type SyntheticSite } from '../support/synthetic.ts';

let api: TestServer;
let syn: SyntheticSite;
/** Wait until no new request reached the collector for 1.5 s (a closed context's keepalive requests can land late). */
async function quiet(s: { records: unknown[] }) {
  let n = -1;
  while (n !== s.records.length) {
    n = s.records.length;
    await new Promise((r) => setTimeout(r, 1500));
  }
}
test.beforeAll(async () => {
  api = await startServer('api', 'api.localhost');
  syn = await startSyntheticSite('syn-a', 'syn-a.localhost', { 'data-key': KEY, 'data-storage-id': SID, 'data-api': api.origin });
});
test.afterAll(async () => {
  await api.close();
  await syn.close();
});

test('SYN-A visitors through the built SDK (test collector)', async ({ browser }) => {
  api.reset();
  for (const v of SYN_A_VISITORS) {
    const ctx = await browser.newContext({ userAgent: SYN_A_UA, timezoneId: SYN_A_TZ, viewport: { width: 1280, height: 800 } });
    if (v.signal === 'gpc') await ctx.addInitScript(`Object.defineProperty(Navigator.prototype,'globalPrivacyControl',{get:()=>true})`);
    if (v.signal === 'dnt') await ctx.addInitScript(`Object.defineProperty(Navigator.prototype,'doNotTrack',{get:()=>'1'})`);
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    const start = api.collects().length;
    let consented = false;
    for (const s of v.steps) {
      if (s.do === 'open') await page.goto(syn.origin + s.path);
      else if (s.do === 'consent') {
        if (!consented) expect(api.records.length, `${v.id}: requests before consent`).toBe(SYN_A_PRECONSENT_REQUESTS);
        consented = true;
        await page.click(s.choice === 'granted' ? '#cmp-accept' : '#cmp-decline');
      } else if (s.do === 'click') {
        await page.click(s.selector);
        await page.waitForURL((u) => u.pathname === s.expectPath);
      } else await page.waitForTimeout(s.ms);
    }
    await ctx.close(); // pagehide flush
    await expect.poll(() => events(api.collects().slice(start)).filter((e) => e.type === 'pageview').length, { timeout: 10_000 }).toBe(v.pageviews.length);
    await quiet(api); // the exit engagement (M2-01) of this visitor can arrive after its pageviews
    const pv = events(api.collects().slice(start)).filter((e) => e.type === 'pageview');
    expect(pv.map((e) => e.path), v.id).toEqual(v.pageviews);
    expect(errors, v.id).toEqual([]);
    api.records = []; // the next visitor's pre-consent check counts from zero
  }
});

test('SYN-A overview M1 numbers derived from one full run (test collector)', async ({ browser }) => {
  api.reset();
  const collected: string[] = [];
  for (const v of SYN_A_VISITORS) {
    const ctx = await browser.newContext({ userAgent: SYN_A_UA, timezoneId: SYN_A_TZ });
    if (v.signal === 'gpc') await ctx.addInitScript(`Object.defineProperty(Navigator.prototype,'globalPrivacyControl',{get:()=>true})`);
    const page = await ctx.newPage();
    for (const s of v.steps) {
      if (s.do === 'open') await page.goto(syn.origin + s.path);
      else if (s.do === 'consent') await page.click(s.choice === 'granted' ? '#cmp-accept' : '#cmp-decline');
      else if (s.do === 'click') {
        await page.click(s.selector);
        await page.waitForURL((u) => u.pathname === s.expectPath);
      } else await page.waitForTimeout(s.ms);
    }
    await ctx.close();
  }
  await expect.poll(() => events(api.collects()).filter((e) => e.type === 'pageview').length, { timeout: 10_000 }).toBe(SYN_A_EXPECTED_OVERVIEW_M1['event_basis.pageviews']);
  for (const c of api.collects()) collected.push(c.body);
  expect(schemaErrors(api.collects())).toEqual([]);
  const pv = events(api.collects()).filter((e) => e.type === 'pageview');
  const sessions = new Map<string, number>();
  for (const e of pv) sessions.set(e.sess, (sessions.get(e.sess) ?? 0) + 1);
  expect(sessions.size).toBe(SYN_A_EXPECTED_OVERVIEW_M1['session_basis.sessions']);
  expect(new Set(pv.map((e) => e.anon)).size).toBe(SYN_A_EXPECTED_OVERVIEW_M1['session_basis.visitors']);
  const single = [...sessions.values()].filter((n) => n === 1).length;
  expect({ num: single, den: sessions.size }).toEqual(SYN_A_EXPECTED_OVERVIEW_M1['session_basis.single_page']);
  // M1 sends no clicks/forms, so a single-pageview session is also a bounce here (MET-04).
  expect({ num: single, den: sessions.size }).toEqual(SYN_A_EXPECTED_OVERVIEW_M1['session_basis.bounce']);
  for (const e of pv) expect(e.path).not.toContain('?');
  expect(pv.find((e) => e.path === '/about/')!.props.q).toEqual({ utm_source: 'newsletter', utm_medium: 'email' });
  const body = collected.join('\n');
  for (const s of ['visitor.sentinel', 'hello@syn-a', 'Synthetic portfolio', SID]) expect(body).not.toContain(s);
  test.info().annotations.push({
    type: 'syn-a-derived',
    description: JSON.stringify({ sessions: sessions.size, visitors: new Set(pv.map((e) => e.anon)).size, pageviews: pv.length, single_page: single }),
  });
});

test('SYN-A real SDK → real API → overview M1 (M1-02/04/05)', async ({ browser }) => {
  test.skip(process.env.TM_REAL_API !== '1', 'NOT RUN: set TM_REAL_API=1 after `pnpm db:up` (per-run DB clone + real API process)');
  test.setTimeout(180_000);
  const env = await startRealEnv();
  const site = await startSyntheticSite('syn-a', 'syn-a.localhost', {});
  try {
    const owner = await env.setupOwner();
    const { siteId, publicKey } = await env.createSite(owner, { name: 'Synthetic A', timezone: SYN_A_TZ, origins: [site.origin] });
    site.attrs = { 'data-key': publicKey, 'data-storage-id': siteId, 'data-api': env.origin };
    const from = siteLocalDate(SYN_A_TZ, Date.now());
    env.edge.records = [];
    for (const v of SYN_A_VISITORS) {
      const ctx = await browser.newContext({ userAgent: SYN_A_UA, timezoneId: SYN_A_TZ, viewport: { width: 1280, height: 800 } });
      if (v.signal === 'gpc') await ctx.addInitScript(`Object.defineProperty(Navigator.prototype,'globalPrivacyControl',{get:()=>true})`);
      const page = await ctx.newPage();
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(String(e)));
      let consented = false;
      for (const s of v.steps) {
        if (s.do === 'open') await page.goto(site.origin + s.path);
        else if (s.do === 'consent') {
          if (!consented) expect(env.edge.records.length, `${v.id}: requests to the analytics origin before consent`).toBe(SYN_A_PRECONSENT_REQUESTS);
          consented = true;
          await page.click(s.choice === 'granted' ? '#cmp-accept' : '#cmp-decline');
        } else if (s.do === 'click') {
          await page.click(s.selector);
          await page.waitForURL((u) => u.pathname === s.expectPath);
        } else await page.waitForTimeout(s.ms);
      }
      await ctx.close();
      await quiet(env.edge); // the visitor's exit engagement (M2-01) can land after the context closed
      expect(errors, v.id).toEqual([]);
      const mine = env.edge.records.filter((r) => r.method === 'POST' && r.path === '/api/v1/collect');
      expect(events(mine).filter((e) => e.type === 'pageview').map((e) => e.path), v.id).toEqual(v.pageviews);
      env.edge.records = env.edge.records.filter(() => false); // next visitor's pre-consent check starts at 0
      collectedBodies.push(...mine.map((r) => r.body));
    }
    const to = siteLocalDate(SYN_A_TZ, Date.now());
    // pageviews > 0 first (plan M1-07): if 0, print the exclusion reasons instead of comparing metrics.
    let ov = await env.overview(owner, siteId, from, to);
    await expect
      .poll(async () => ((ov = await env.overview(owner, siteId, from, to)).body as { data?: { event_basis?: { pageviews?: number } } }).data?.event_basis?.pageviews ?? -1, { timeout: 20_000 })
      .toBeGreaterThan(0);
    expect(ov.status).toBe(200);
    expect(queryErrors('OverviewResponse', ov.body)).toEqual([]);
    const body = ov.body as {
      meta: { stage: string; tz: string; exclusions: unknown };
      data: { session_basis: Record<string, unknown>; event_basis: { pageviews: number } };
    };
    test.info().annotations.push({ type: 'overview', description: JSON.stringify(body.data) });
    test.info().annotations.push({ type: 'exclusions', description: JSON.stringify(body.meta.exclusions) });
    expect(body.meta.stage).toBe('M2'); // production default stage since the parent's switch (2026-11-14); M1 fields unchanged
    expect(body.meta.tz).toBe(SYN_A_TZ);
    const sb = body.data.session_basis as { sessions: number; visitors: number; bounce: { num: number; den: number }; single_page: { num: number; den: number }; session_span_ms_median: number };
    expect(body.data.event_basis.pageviews).toBe(SYN_A_EXPECTED_OVERVIEW_M1['event_basis.pageviews']);
    expect(sb.sessions).toBe(SYN_A_EXPECTED_OVERVIEW_M1['session_basis.sessions']);
    expect(sb.visitors).toBe(SYN_A_EXPECTED_OVERVIEW_M1['session_basis.visitors']);
    expect({ num: sb.bounce.num, den: sb.bounce.den }).toEqual(SYN_A_EXPECTED_OVERVIEW_M1['session_basis.bounce']);
    expect({ num: sb.single_page.num, den: sb.single_page.den }).toEqual(SYN_A_EXPECTED_OVERVIEW_M1['session_basis.single_page']);
    // span: V1 = ts(/projects/) − ts(/) from the sent events; V2 = 0. Backend median of two = rounded mean
    // (backend-query-handoff.md §4). occurred_at is corrected per batch, so allow a small tolerance.
    const pv = events(collectedBodies.map((b) => ({ body: b }) as never)).filter((e) => e.type === 'pageview');
    const v1 = pv.filter((e) => e.sess === pv.find((x) => x.path === '/projects/')!.sess).map((e) => e.ts);
    const expectedMedian = Math.round((Math.max(...v1) - Math.min(...v1) + 0) / 2);
    expect(Math.abs(sb.session_span_ms_median - expectedMedian)).toBeLessThanOrEqual(100);
    expect(env.apiLog()).not.toContain('Mozilla'); // no UA in server logs (R2-03); peer IP checks are backend/privacy tests
  } finally {
    await site.close();
    await env.close();
  }
});
const collectedBodies: string[] = [];
