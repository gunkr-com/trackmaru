// M2-08 SYN-B runner (test collector). Scenario and expectations: scenarios/syn-b.ts. The site is the React 19 SPA
// (examples/synthetic/syn-b/src, bundled in memory and served as /app.js). One test per visitor, each a
// fresh context (Asia/Seoul, fixed non-headless UA). Checks: 0 analytics requests before consent, contract-valid
// bodies, pageviews/clicks/forms/seen sections per visitor (support/m2check.ts), one final engagement per page,
// no forbidden strings, no page errors, no real network (reserved outbound hosts are fulfilled locally); after a deny
// step: no collect request and no tm_ key (B5).
// B4 (bfcache) runs only in chromium-bfcache; elsewhere it is excluded by the @bfcache tag, and if the restore does
// not happen it is NOT RUN (never PASS). The last test is the real SDK → real API → M2 query comparison
// (TM_REAL_API=1, production entry; needs the server default stage M2).
import { expect, test } from '@playwright/test';
import { SYN_B_EXPECTED_M2, SYN_B_FORBIDDEN, SYN_B_GOALS, SYN_B_POSTS, SYN_B_PRECONSENT_REQUESTS, SYN_B_REAL_VISITORS, SYN_B_TZ, SYN_B_VISITORS } from '../scenarios/syn-b.ts';
import { SYN_UA, SYN_VIEWPORT } from '../scenarios/types.ts';
import { events, KEY, schemaErrors, SID, storageSnapshot } from '../support/harness.ts';
import { checkVisitor } from '../support/m2check.ts';
import { buildSynBApp } from '../support/react-fixture.ts';
import { realM2Run } from '../support/realrun.ts';
import { startServer, type TestServer } from '../support/server.ts';
import { startSyntheticSite, type SyntheticSite } from '../support/synthetic.ts';
import { guardNetwork, quiet, runSteps } from '../support/visit.ts';

let api: TestServer;
let syn: SyntheticSite;
test.beforeAll(async () => {
  api = await startServer('api', 'api.localhost');
  syn = await startSyntheticSite('syn-b', 'syn-b.localhost', { 'data-key': KEY, 'data-storage-id': SID, 'data-api': api.origin }, { spa: true, posts: { ...SYN_B_POSTS }, assets: { '/app.js': await buildSynBApp() } });
});
test.afterAll(async () => {
  await api.close();
  await syn.close();
});

for (const v of SYN_B_VISITORS) {
  test(`SYN-B ${v.id}${v.bfcache ? ' @bfcache' : ''}`, async ({ browser }) => {
    api.reset();
    const ctx = await browser.newContext({ userAgent: SYN_UA, timezoneId: SYN_B_TZ, viewport: SYN_VIEWPORT });
    // Route interception is left off for the bfcache visitor (it has no outbound step); requests are still listed.
    const blocked = v.bfcache ? [] : await guardNetwork(ctx, ['social.example', 'chat.example']);
    const external: string[] = [];
    ctx.on('request', (r) => {
      const h = new URL(r.url()).hostname;
      if (!/\.localhost$|^127\.0\.0\.1$/.test(h) && !['social.example', 'chat.example'].includes(h)) external.push(r.url());
    });
    if (v.bfcache)
      await ctx.addInitScript(() => {
        (window as unknown as { __restored: number }).__restored = 0;
        addEventListener('pageshow', (e) => {
          if ((e as PageTransitionEvent).persisted) (window as unknown as { __restored: number }).__restored++;
        });
      });
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    let restored = 1;
    let consents = 0;
    let deniedAt = 0; // wall time of a deny step: nothing may reach the collector after it
    await runSteps(page, syn.origin, v.steps, {
      beforeConsent: (choice) => {
        if (consents++ === 0) expect(api.records.length, `${v.id}: requests to the analytics origin before consent`).toBe(SYN_B_PRECONSENT_REQUESTS);
        if (choice === 'denied') deniedAt = Date.now();
      },
    });
    if (v.bfcache) restored = await page.evaluate(() => (window as unknown as { __restored?: number }).__restored ?? 0);
    const keysAfter = deniedAt ? (await storageSnapshot(page)).local.filter((k) => k.startsWith('tm_')) : [];
    if (page.url().startsWith(syn.origin)) await page.goto(`${api.origin}/away`); // pagehide → last page's final
    const finalsWanted = v.pageviews.reduce((n, _, i) => n + (v.finals?.[i] ?? 1), 0);
    // Close the context only after every page's final arrived (or 10 s passed): closing earlier can cut an in-flight
    // keepalive request under load. A final that never comes still fails the check below.
    await expect
      .poll(() => {
        const e = events(api.collects());
        return e.filter((x) => x.type === 'engagement' && x.props.final === true).length >= finalsWanted;
      }, { timeout: 10_000 })
      .toBe(true)
      .catch(() => undefined);
    await ctx.close();
    test.skip(restored === 0, 'bfcache did not restore in this engine run: NOT RUN (never PASS)');
    await expect.poll(() => events(api.collects()).filter((e) => e.type === 'pageview').length, { timeout: 10_000 }).toBe(v.pageviews.length);
    await quiet(api);
    const evs = events(api.collects());
    expect(schemaErrors(api.collects())).toEqual([]);
    test.info().annotations.push({ type: 'events', description: JSON.stringify(evs.map((e) => [e.type, e.path, e.props.nav ?? e.props.kind ?? e.props.stage ?? e.props.final])) });
    // F-1 evidence: each page's final section list (id, seen, first_ms) in pageview order (record only).
    const pvs = evs.filter((e) => e.type === 'pageview').sort((a, b) => a.ts - b.ts || a.seq - b.seq);
    const finalSections = pvs.map((p) => {
      const f = evs.find((e) => e.type === 'engagement' && e.page === p.page && e.props.final === true);
      return [p.path, p.props.nav, ((f?.props.sections ?? []) as { id: string; seen: boolean; first_ms: number | null }[]).map((x) => [x.id, x.seen, x.first_ms])];
    });
    test.info().annotations.push({ type: 'final-sections', description: JSON.stringify(finalSections) });
    expect(checkVisitor(v, evs), v.id).toEqual([]);
    const body = api.collects().map((c) => c.body).join('\n');
    for (const s of SYN_B_FORBIDDEN) expect(body, `forbidden ${s}`).not.toContain(s);
    expect(new Set(evs.map((e) => e.sess)).size, 'one session').toBe(1);
    expect(errors).toEqual([]);
    expect(blocked).toEqual([]);
    expect(external).toEqual([]);
    if (deniedAt) {
      expect(api.collects().filter((r) => r.t > deniedAt).map((r) => r.body), 'collect requests after deny').toEqual([]);
      expect(keysAfter, 'tm_ keys after deny').toEqual([]);
    }
  });
}

test('SYN-B real SDK → real API → M2 queries (production entry, default stage M2)', async ({ browser }) => {
  test.skip(process.env.TM_REAL_API !== '1', 'NOT RUN: set TM_REAL_API=1 after `pnpm db:up` (per-run DB clone + real API process)');
  test.setTimeout(300_000);
  await realM2Run(browser, {
    project: 'synb',
    site: { name: 'syn-b', host: 'syn-b.localhost', opts: { spa: true, posts: { ...SYN_B_POSTS }, assets: { '/app.js': await buildSynBApp() } } },
    siteName: 'Synthetic B',
    tz: SYN_B_TZ,
    visitors: SYN_B_REAL_VISITORS,
    outbound: ['social.example', 'chat.example'],
    goals: SYN_B_GOALS,
    expected: SYN_B_EXPECTED_M2,
    forbidden: SYN_B_FORBIDDEN,
    preconsent: SYN_B_PRECONSENT_REQUESTS,
  });
});
