// M2-08 SYN-C runner (test collector). Scenario and expectations: scenarios/syn-c.ts. Strict CSP header on every
// page, stub copied to the site's own origin (install path 2), data-hash-routing="on", cross-origin iframe from a
// second origin, time zone UTC. Checks per visitor: 0 analytics requests before consent, the stub came from the
// site origin, 0 CSP violations, contract-valid bodies, pageviews/q/clicks/seen sections (support/m2check.ts),
// no PII sentinels, no page errors, no real network. Limits are annotated, not passed: nested scroll not measured
// (window scroll_pct unchanged), iframe focus = NOT RUN headless (V-05), shadow-DOM clicks seen at the host.
// The last test is the real SDK → real API → M2 query comparison (TM_REAL_API=1, production entry, default stage M2).
import { expect, test } from '@playwright/test';
import { SYN_C_ATTRS, SYN_C_CSP, SYN_C_CSP_VIOLATIONS, SYN_C_EXPECTED_M2, SYN_C_FORBIDDEN, SYN_C_GOALS, SYN_C_PRECONSENT_REQUESTS, SYN_C_TZ, SYN_C_VISITORS } from '../scenarios/syn-c.ts';
import { SYN_UA, SYN_VIEWPORT } from '../scenarios/types.ts';
import { events, KEY, schemaErrors, scriptRequests, SID } from '../support/harness.ts';
import { checkVisitor } from '../support/m2check.ts';
import { realM2Run } from '../support/realrun.ts';
import { startServer, type TestServer } from '../support/server.ts';
import { startSyntheticSite, type SyntheticSite } from '../support/synthetic.ts';
import { guardNetwork, quiet, runSteps } from '../support/visit.ts';

let api: TestServer;
let syn: SyntheticSite;
let widget: SyntheticSite;
test.beforeAll(async () => {
  api = await startServer('api', 'api.localhost');
  widget = await startSyntheticSite('syn-c', 'syn-c-widget.localhost', {});
  syn = await startSyntheticSite('syn-c', 'syn-c.localhost', { 'data-key': KEY, 'data-storage-id': SID, 'data-api': api.origin, ...SYN_C_ATTRS }, { install: 'file' });
  syn.headers = { 'Content-Security-Policy': SYN_C_CSP(api.origin, widget.origin) };
  syn.vars = { FRAME_ORIGIN: widget.origin };
});
test.afterAll(async () => {
  await api.close();
  await syn.close();
  await widget.close();
});

/** Collect CSP violations in the top document (init scripts are not subject to the page CSP). */
const CSP_HOOK = () => {
  const w = window as unknown as { __csp: string[] };
  w.__csp = [];
  addEventListener('securitypolicyviolation', (e) => w.__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
};

async function newContext(browser: import('@playwright/test').Browser) {
  const ctx = await browser.newContext({ userAgent: SYN_UA, timezoneId: SYN_C_TZ, viewport: SYN_VIEWPORT });
  const blocked = await guardNetwork(ctx, []);
  await ctx.addInitScript(CSP_HOOK);
  return { ctx, blocked };
}

for (const v of SYN_C_VISITORS) {
  test(`SYN-C ${v.id}`, async ({ browser }) => {
    api.reset();
    syn.records = [];
    const { ctx, blocked } = await newContext(browser);
    const page = await ctx.newPage();
    const errors: string[] = [];
    const cspConsole: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => {
      if (/content security policy/i.test(m.text())) cspConsole.push(m.text());
    });
    await runSteps(page, syn.origin, v.steps, {
      beforeConsent: () => expect(api.records.length, `${v.id}: requests to the analytics origin before consent`).toBe(SYN_C_PRECONSENT_REQUESTS),
    });
    const csp = await page.evaluate(() => (window as unknown as { __csp: string[] }).__csp);
    const geo = await page.evaluate(() => ({ ih: innerHeight, sh: document.documentElement.scrollHeight, y: scrollY }));
    await page.goto(`${api.origin}/away`); // pagehide → final engagement
    // Close the context only after every page's final arrived (or 10 s passed): closing earlier can cut an in-flight
    // keepalive request under load. A final that never comes still fails the check below.
    await expect
      .poll(() => {
        const e = events(api.collects());
        return e.filter((x) => x.type === 'engagement' && x.props.final === true).length >= e.filter((x) => x.type === 'pageview').length;
      }, { timeout: 10_000 })
      .toBe(true)
      .catch(() => undefined);
    await ctx.close();
    await expect.poll(() => events(api.collects()).filter((e) => e.type === 'pageview').length, { timeout: 10_000 }).toBe(v.pageviews.length);
    await quiet(api);
    const evs = events(api.collects());
    expect(schemaErrors(api.collects())).toEqual([]);
    test.info().annotations.push({ type: 'events', description: JSON.stringify(evs.map((e) => [e.type, e.path, e.props.nav ?? e.props.kind ?? e.props.final])) });
    expect(checkVisitor(v, evs), v.id).toEqual([]);
    expect(csp, 'CSP violations').toHaveLength(SYN_C_CSP_VIOLATIONS);
    expect(cspConsole, 'CSP console errors').toEqual([]);
    expect(syn.records.filter((r) => r.path === '/tm-stub.js').length, 'stub loaded from the site origin').toBe(1);
    expect(scriptRequests(api).length, 'tm.js once after consent').toBe(1);
    const body = api.collects().map((c) => c.body).join('\n');
    for (const s of SYN_C_FORBIDDEN) expect(body, `forbidden ${s}`).not.toContain(s);
    expect(new Set(evs.map((e) => e.sess)).size, 'one session').toBe(1);
    expect(errors).toEqual([]);
    expect(blocked).toEqual([]);
    if (v.steps.some((s) => s.do === 'scrollInner')) {
      // Nested scroll is not measured: the page's scroll_pct is the window value (the window never moved).
      expect(geo.y).toBe(0);
      const fin = evs.find((e) => e.type === 'engagement' && e.props.final === true)!;
      const expected = Math.floor(100 * Math.min(1, geo.ih / geo.sh));
      expect(expected).toBeLessThan(100); // the page is taller than the viewport, so the check means something
      expect(fin.props.scroll_pct).toBe(expected);
      test.info().annotations.push({ type: 'limit', description: `nested scroll not measured: scroll_pct ${String(fin.props.scroll_pct)} = window value` });
    }
    if (v.steps.some((s) => s.do === 'frameClick'))
      test.info().annotations.push({ type: 'limit', description: 'iframe focus/activity: NOT RUN (headless focus emulation, V-05); the click inside the cross-origin frame sent nothing' });
  });
}

test('SYN-C strict CSP is really enforced: an inline script is blocked and reported', async ({ browser }) => {
  const { ctx } = await newContext(browser);
  const page = await ctx.newPage();
  await page.goto(`${syn.origin}/`);
  expect(await page.evaluate(() => (window as unknown as { __csp: string[] }).__csp)).toEqual([]);
  await page.evaluate(() => {
    const s = document.createElement('script');
    s.textContent = 'window.__inline = 1';
    document.head.appendChild(s);
  });
  await expect.poll(() => page.evaluate(() => (window as unknown as { __csp: string[] }).__csp.length)).toBe(1);
  expect(await page.evaluate(() => (window as unknown as { __inline?: number }).__inline)).toBeUndefined();
  await ctx.close();
});

test('SYN-C real SDK → real API → M2 queries (production entry, default stage M2)', async ({ browser }) => {
  test.skip(process.env.TM_REAL_API !== '1', 'NOT RUN: set TM_REAL_API=1 after `pnpm db:up` (per-run DB clone + real API process)');
  test.setTimeout(300_000);
  const frame = await startSyntheticSite('syn-c', 'syn-c-widget.localhost', {});
  try {
    await realM2Run(browser, {
      project: 'sync',
      site: { name: 'syn-c', host: 'syn-c.localhost', opts: (analytics) => ({ install: 'file', headers: { 'Content-Security-Policy': SYN_C_CSP(analytics, frame.origin) }, vars: { FRAME_ORIGIN: frame.origin } }) },
      extraAttrs: { ...SYN_C_ATTRS },
      siteName: 'Synthetic C',
      tz: SYN_C_TZ,
      visitors: SYN_C_VISITORS,
      outbound: [],
      goals: SYN_C_GOALS,
      expected: SYN_C_EXPECTED_M2,
      forbidden: SYN_C_FORBIDDEN,
      preconsent: SYN_C_PRECONSENT_REQUESTS,
    });
  } finally {
    await frame.close();
  }
});
