// M2-01 engagement on the built SDK (ADR-010: pagehide / route change final=true, hidden final=false, heartbeat).
// Headless engines emulate focus (V-05) and do not switch visibility between tabs, so FX-03 multi-tab focus and a
// real tab switch are NOT RUN here (unit tests in packages/sdk prove the state machine; Aside manual check pending).
import type { BrowserContext, Page } from '@playwright/test';
import { events, expect, schemaErrors, snippet, test, tm } from '../../support/harness.ts';
import type { TestServer } from '../../support/server.ts';

const of = (api: TestServer, type: string) => events(api.collects()).filter((e) => e.type === type);
const engagements = (api: TestServer) => of(api, 'engagement');

test.afterEach(({ servers: { api } }) => {
  expect(schemaErrors(api.collects())).toEqual([]);
});

test('B-ENG-1 SPA route change → the previous page sends one final snapshot before the new pageview', async ({ page, servers: { site, api } }) => {
  site.page = { install: 'inline', attrs: snippet(api) };
  await page.goto(`${site.origin}/`);
  await tm(page, 'consent', 'granted');
  await expect.poll(() => of(api, 'pageview').length).toBe(1);
  await page.waitForTimeout(1200);
  const pct = await page.evaluate(() => Math.floor((100 * Math.min(1, (scrollY + innerHeight) / document.documentElement.scrollHeight))));
  await page.evaluate(() => history.pushState(null, '', '/next'));
  await expect.poll(() => of(api, 'pageview').length).toBe(2);
  const [first, second] = of(api, 'pageview');
  const eg = engagements(api);
  expect(eg).toHaveLength(1);
  expect(eg[0]).toMatchObject({ page: first!.page, path: '/', seq: 2, props: { final: true, sections: [] } });
  const p = eg[0]!.props as { active_ms: number; visible_ms: number; scroll_pct: number };
  expect(p.visible_ms).toBeGreaterThanOrEqual(1000);
  expect(p.visible_ms).toBeLessThan(10_000);
  expect(p.active_ms).toBeLessThanOrEqual(p.visible_ms);
  expect(p.scroll_pct).toBe(pct); // synthetic page is 4000 px tall, not scrolled
  expect(second!.page).not.toBe(first!.page);
});

test('B-ENG-2 leaving the document (pagehide) → final=true snapshot delivered with keepalive', async ({ page, servers: { site, api } }) => {
  site.page = { install: 'inline', attrs: snippet(api) };
  await page.goto(`${site.origin}/p`);
  await tm(page, 'consent', 'granted');
  await expect.poll(() => of(api, 'pageview').length).toBe(1);
  await page.keyboard.press('Shift');
  await page.goto(`${api.origin}/away`);
  await expect.poll(() => engagements(api).length).toBe(1);
  const [eg] = engagements(api);
  expect(eg).toMatchObject({ page: of(api, 'pageview')[0]!.page, path: '/p', props: { final: true } });
});

test('B-ENG-3 heartbeat (fake clock): non-final snapshot after 60 s only while active time grows', async ({ page, servers: { site, api } }) => {
  await page.clock.install();
  site.page = { install: 'inline', attrs: snippet(api) };
  await page.goto(`${site.origin}/hb`);
  await tm(page, 'consent', 'granted');
  await page.clock.runFor(1500); // flush delay
  await expect.poll(() => of(api, 'pageview').length).toBe(1);
  await page.clock.runFor(18_500); // t ≈ 20 s
  await page.keyboard.press('Shift'); // input → active until ≈ 50 s
  await page.clock.runFor(41_500); // heartbeat at 60 s + flush
  await expect.poll(() => engagements(api).length).toBe(1);
  await page.clock.runFor(61_000); // 120 s: no growth since the last snapshot → nothing
  await page.waitForTimeout(500);
  const eg = engagements(api);
  expect(eg).toHaveLength(1);
  const p = eg[0]!.props as { active_ms: number; visible_ms: number; final: boolean };
  expect(p.final).toBe(false);
  expect(Math.abs(p.active_ms - 50_000)).toBeLessThanOrEqual(1000);
  expect(Math.abs(p.visible_ms - 60_000)).toBeLessThanOrEqual(1000);
});

test('heartbeat off (data-heartbeat="off") → no snapshot before leaving', async ({ page, servers: { site, api } }) => {
  await page.clock.install();
  site.page = { install: 'inline', attrs: snippet(api, { 'data-heartbeat': 'off' }) };
  await page.goto(`${site.origin}/hb-off`);
  await tm(page, 'consent', 'granted');
  await page.clock.runFor(1500);
  await expect.poll(() => of(api, 'pageview').length).toBe(1);
  await page.keyboard.press('Shift');
  await page.clock.runFor(125_000);
  await page.waitForTimeout(500);
  expect(engagements(api)).toEqual([]);
});

test('B-ENG-4 bfcache: the stay in bfcache is not counted; the restored instance sends its own final @bfcache', async ({ page, servers: { site, api } }) => {
  await page.addInitScript(() => {
    (window as unknown as { __restored: number }).__restored = 0;
    addEventListener('pageshow', (e) => {
      if ((e as PageTransitionEvent).persisted) (window as unknown as { __restored: number }).__restored++;
    });
  });
  site.page = { install: 'inline', attrs: snippet(api) };
  await page.goto(`${site.origin}/a`);
  await tm(page, 'consent', 'granted');
  await expect.poll(() => of(api, 'pageview').length).toBe(1);
  await page.waitForTimeout(800);
  await page.goto(`${api.origin}/away`);
  await page.waitForTimeout(6000); // time in bfcache
  await page.evaluate(() => history.back()); // page.goBack() times out on a bfcache restore (V-04a)
  await page.waitForFunction(() => location.pathname === '/a');
  const restored = await page.evaluate(() => (window as unknown as { __restored?: number }).__restored ?? 0);
  test.skip(restored === 0, 'bfcache did not restore in this engine run: NOT RUN (never PASS)');
  await page.waitForTimeout(800);
  await page.goto(`${api.origin}/away2`);
  await expect.poll(() => engagements(api).length, { timeout: 15_000 }).toBe(2);
  const pv = of(api, 'pageview');
  const [e1, e2] = engagements(api);
  expect(pv.map((p) => p.props.nav)).toEqual(['initial', 'bfcache']);
  expect([e1!.page, e2!.page]).toEqual([pv[0]!.page, pv[1]!.page]);
  test.info().annotations.push({ type: 'visible_ms', description: `${e1!.props.visible_ms} / ${e2!.props.visible_ms}` });
  for (const e of [e1!, e2!]) {
    expect(e.props.final).toBe(true);
    expect(e.props.visible_ms as number).toBeLessThan(5000); // ≥ 6000 if the bfcache stay were counted
  }
});

async function twoTabs(page: Page, context: BrowserContext, site: TestServer, api: TestServer, toggle: boolean) {
  site.page = { install: 'inline', attrs: snippet(api) };
  await page.goto(`${site.origin}/a`);
  const t0 = Date.now();
  await tm(page, 'consent', 'granted');
  await expect.poll(() => of(api, 'pageview').length).toBe(1);
  const other = await context.newPage();
  await other.goto(`${site.origin}/b`);
  await tm(other, 'consent', 'granted');
  await expect.poll(() => of(api, 'pageview').length).toBe(2);
  if (toggle) await tm(other, 'ignore', true);
  await page.waitForTimeout(3000);
  if (toggle) await tm(other, 'ignore', false);
  await page.waitForTimeout(500);
  const t1 = Date.now();
  await page.goto(`${api.origin}/away`);
  await expect.poll(() => engagements(api).filter((e) => e.path === '/a').length).toBeGreaterThanOrEqual(1);
  await other.close();
  return { visible: engagements(api).filter((e) => e.path === '/a').at(-1)!.props.visible_ms as number, wall: t1 - t0 };
}

test('B-ENG-5 ignore toggled in another tab (storage event): this tab excludes that time from its snapshot', async ({ page, context, servers: { site, api } }) => {
  const r = await twoTabs(page, context, site, api, true);
  test.info().annotations.push({ type: 'tab-a', description: JSON.stringify(r) });
  expect(r.visible).toBeLessThan(r.wall - 2500); // ≈ wall − 3000 if the other tab's ignore period is excluded
});

test('B-ENG-5 control: without the toggle the same flow counts the whole time', async ({ page, context, servers: { site, api } }) => {
  const r = await twoTabs(page, context, site, api, false);
  test.info().annotations.push({ type: 'tab-a', description: JSON.stringify(r) });
  expect(r.visible).toBeGreaterThan(r.wall - 1000);
});

test.describe('P-M2E-03 another tab withdraws consent (two real tabs)', () => {
  async function twoGranted(page: Page, context: BrowserContext, site: TestServer, api: TestServer) {
    site.page = { install: 'inline', attrs: snippet(api) };
    await page.goto(`${site.origin}/a`);
    await tm(page, 'consent', 'granted');
    await expect.poll(() => of(api, 'pageview').length).toBe(1);
    const other = await context.newPage();
    await other.goto(`${site.origin}/b`);
    await tm(other, 'consent', 'granted');
    await expect.poll(() => of(api, 'pageview').length).toBe(2);
    return other;
  }
  const stateOf = (p: Page) => p.evaluate(() => new Promise((r) => (window as unknown as { trackmaru: (c: string, cb: (v: unknown) => void) => void }).trackmaru('id', r)));

  test('B deny → A closes: no sends, no storage rewrite, id null; only A’s own consent resumes', async ({ page, context, servers: { site, api } }) => {
    const other = await twoGranted(page, context, site, api);
    await tm(other, 'consent', 'denied');
    await page.waitForTimeout(300);
    const before = api.collects().length;
    await tm(page, 'track', 'after_withdrawal');
    await page.mouse.wheel(0, 200);
    await page.waitForTimeout(1500);
    expect(api.collects().length).toBe(before);
    expect(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('tm_')))).toEqual([]);
    expect(await stateOf(page)).toBeNull();
    await tm(page, 'consent', 'granted'); // explicit consent in this tab
    await expect.poll(() => of(api, 'pageview').length).toBe(3);
    await other.close();
  });

  test('B deny then re-grant (new visitor id) → A stays closed and never overwrites the new id', async ({ page, context, servers: { site, api } }) => {
    const other = await twoGranted(page, context, site, api);
    const first = await stateOf(page);
    await tm(other, 'consent', 'denied');
    await tm(other, 'consent', 'granted');
    await expect.poll(() => of(api, 'pageview').length).toBe(3);
    const fresh = await other.evaluate(() => Object.entries(localStorage).find(([k]) => k.endsWith('_anon'))?.[1]);
    expect(fresh).not.toBe(first);
    const before = api.collects().length;
    await tm(page, 'track', 'stale_tab');
    await page.goto(`${api.origin}/away`); // pagehide of the closed tab
    await page.waitForTimeout(1000);
    expect(api.collects().length).toBe(before);
    expect(await other.evaluate(() => Object.entries(localStorage).find(([k]) => k.endsWith('_anon'))?.[1])).toBe(fresh);
    await other.close();
  });
});

test('P-M2E-03 D-2: A in bfcache while B withdraws → restored A sends no pageview and writes nothing @bfcache', async ({ page, context, servers: { site, api } }) => {
  await page.addInitScript(() => {
    (window as unknown as { __restored: number }).__restored = 0;
    addEventListener('pageshow', (e) => {
      if ((e as PageTransitionEvent).persisted) (window as unknown as { __restored: number }).__restored++;
    });
  });
  site.page = { install: 'inline', attrs: snippet(api) };
  await page.goto(`${site.origin}/a`);
  await tm(page, 'consent', 'granted');
  await expect.poll(() => of(api, 'pageview').length).toBe(1);
  await page.goto(`${api.origin}/away`); // A goes into bfcache
  const other = await context.newPage();
  await other.goto(`${site.origin}/b`);
  await tm(other, 'consent', 'granted');
  await expect.poll(() => of(api, 'pageview').length).toBe(2);
  await tm(other, 'consent', 'denied');
  await other.close();
  const before = api.collects().length;
  await page.evaluate(() => history.back());
  await page.waitForFunction(() => location.pathname === '/a');
  const restored = await page.evaluate(() => (window as unknown as { __restored?: number }).__restored ?? 0);
  test.skip(restored === 0, 'bfcache did not restore in this engine run: NOT RUN (never PASS)');
  await page.waitForTimeout(1500);
  expect(api.collects().length).toBe(before);
  expect(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('tm_')))).toEqual([]);
});
