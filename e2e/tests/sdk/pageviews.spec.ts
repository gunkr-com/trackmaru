// FX-04 SPA and bfcache pageviews on the built SDK. Engagement ("final engagement per route change") is M2-01:
// not sent in M1 and not asserted here (reported as pending).
import { events, expect, snippet, test, tm } from '../../support/harness.ts';
import type { TestServer } from '../../support/server.ts';

const pvs = (api: TestServer) => events(api.collects()).filter((e) => e.type === 'pageview');

test('B-FX04-1 pushState / replaceState / hash / popstate', async ({ page, servers: { site, api } }) => {
  site.page = { install: 'inline', attrs: snippet(api) };
  await page.goto(`${site.origin}/`);
  await tm(page, 'consent', 'granted');
  await expect.poll(() => pvs(api).length).toBe(1);
  await page.evaluate(() => history.pushState(null, '', '/a'));
  await page.evaluate(() => history.pushState(null, '', '/b'));
  await page.evaluate(() => history.replaceState(null, '', '/b?utm_source=x')); // same path, query only
  await page.evaluate(() => { location.hash = '#top'; }); // hash routing off
  await page.waitForTimeout(200);
  await page.evaluate(() => history.go(-2)); // popstate → /a
  await page.waitForFunction(() => location.pathname === '/a');
  await page.waitForTimeout(1500);
  expect(pvs(api).map((p) => [p.path, p.props.nav])).toEqual([['/', 'initial'], ['/a', 'spa'], ['/b', 'spa'], ['/a', 'spa']]);
  expect(new Set(pvs(api).map((p) => p.page)).size).toBe(4);
  expect(new Set(pvs(api).map((p) => p.sess)).size).toBe(1);
});

test('hash routing on (SYN-C rules): #/x is a route; fragment query never collected; #top is not a route', async ({ page, servers: { site, api } }) => {
  site.page = { install: 'inline', attrs: snippet(api, { 'data-hash-routing': 'on' }) };
  await page.goto(`${site.origin}/?utm_source=z`);
  await tm(page, 'consent', 'granted');
  await expect.poll(() => pvs(api).length).toBe(1);
  await page.evaluate(() => { location.hash = '#/x?token=t&utm_source=y'; });
  await page.waitForTimeout(200);
  await page.evaluate(() => { location.hash = '#top'; });
  await page.waitForTimeout(1500);
  expect(pvs(api).map((p) => [p.path, p.props.q])).toEqual([['/', { utm_source: 'z' }], ['/x', { utm_source: 'z' }], ['/', { utm_source: 'z' }]]);
  for (const c of api.collects()) expect(c.body).not.toContain('token');
});

test('reload → nav reload (consent called again by the CMP)', async ({ page, servers: { site, api } }) => {
  site.page = { install: 'inline', attrs: snippet(api) };
  await page.goto(`${site.origin}/r`);
  await tm(page, 'consent', 'granted');
  await expect.poll(() => pvs(api).length).toBe(1);
  await page.reload();
  await tm(page, 'consent', 'granted');
  await expect.poll(() => pvs(api).length).toBe(2);
  expect(pvs(api).map((p) => p.props.nav)).toEqual(['initial', 'reload']);
});

test('B-FX04-2 bfcache restore → nav bfcache, new page instance @bfcache', async ({ page, servers: { site, api } }) => {
  await page.addInitScript(() => {
    (window as unknown as { __restored: number }).__restored = 0;
    addEventListener('pageshow', (e) => { if ((e as PageTransitionEvent).persisted) (window as unknown as { __restored: number }).__restored++; });
  });
  site.page = { install: 'inline', attrs: snippet(api) };
  await page.goto(`${site.origin}/a`);
  await tm(page, 'consent', 'granted');
  await expect.poll(() => pvs(api).length).toBe(1);
  await page.goto(`${api.origin}/away`);
  await page.evaluate(() => history.back()); // page.goBack() times out on a bfcache restore (V-04a)
  await page.waitForFunction(() => location.pathname === '/a');
  const restored = await page.evaluate(() => (window as unknown as { __restored?: number }).__restored ?? 0);
  test.skip(restored === 0, 'bfcache did not restore in this engine run: NOT RUN (never PASS)');
  await expect.poll(() => pvs(api).length, { timeout: 15_000 }).toBe(2);
  const [first, second] = pvs(api);
  expect([second!.path, second!.props.nav]).toEqual(['/a', 'bfcache']);
  expect(second!.page).not.toBe(first!.page);
  expect(second!.seq).toBe(1);
});
