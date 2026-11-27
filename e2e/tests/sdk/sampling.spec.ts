// Scroll sampling 2 on the built SDK 0.2.0 (metrics_version 2, contract major 2): the build identifies itself as
// sdk "0.2.0" / v 2 in real collect bodies, the first scroll of a page is read at once, and a scroll at least
// SCROLL_SAMPLE_MS (100 ms) after the last read is read again.
// Only deterministic positive cases run here. The accepted losses (a peak between two samples, a skipped final
// position) are specified with supplied clocks in packages/sdk/src/instance.scroll-sampling.test.ts: a browser
// delivers at most one scroll event per frame and real timing would make a "skipped" assertion racy.
import type { Page } from '@playwright/test';
import { events, expect, parseCollect, schemaErrors, snippet, test, tm } from '../../support/harness.ts';
import type { TestServer } from '../../support/server.ts';

const of = (api: TestServer, type: string) => events(api.collects()).filter((e) => e.type === type);
const batches = (api: TestServer) => api.collects().map((r) => parseCollect(r.body).batch);

/** Scrolls the window once and resolves in the page's own scroll listener, which runs after the SDK's capture
 * listener: the depth the SDK could read for this event and the event time on the page's performance clock. */
const scrollOnce = (page: Page, y: number) =>
  page.evaluate(
    (to) =>
      new Promise<{ pct: number; at: number }>((res) => {
        addEventListener(
          'scroll',
          () => res({ pct: Math.floor(100 * Math.min(1, (scrollY + innerHeight) / document.documentElement.scrollHeight)), at: performance.now() }),
          { once: true },
        );
        scrollTo(0, to);
      }),
    y,
  );

test.afterEach(({ servers: { api } }) => {
  expect(schemaErrors(api.collects())).toEqual([]);
});

test('B-SMP-1 built SDK sends sdk "0.2.0" and v 2; the first scroll of a page is sampled at once', async ({ page, servers: { site, api } }) => {
  site.page = { install: 'inline', attrs: snippet(api) };
  await page.goto(`${site.origin}/s1`);
  await tm(page, 'consent', 'granted');
  await expect.poll(() => of(api, 'pageview').length).toBe(1);
  expect(await page.evaluate(() => (window as unknown as { trackmaru: { v?: string } }).trackmaru.v)).toBe('0.2.0');
  const start = await page.evaluate(() => Math.floor(100 * Math.min(1, (scrollY + innerHeight) / document.documentElement.scrollHeight)));
  const deep = await scrollOnce(page, 2500);
  expect(deep.pct).toBeGreaterThan(start);
  await page.goto(`${api.origin}/away`); // pagehide → final snapshot
  await expect.poll(() => of(api, 'engagement').length).toBe(1);
  expect(of(api, 'engagement')[0]).toMatchObject({ path: '/s1', props: { final: true, scroll_pct: deep.pct } });
  expect(batches(api).length).toBeGreaterThan(0);
  for (const b of batches(api)) expect([b.sdk, b.v]).toEqual(['0.2.0', 2]);
});

test('B-SMP-2 a scroll at least 100 ms after the last sample is sampled again', async ({ page, servers: { site, api } }) => {
  site.page = { install: 'inline', attrs: snippet(api) };
  await page.goto(`${site.origin}/s2`);
  await tm(page, 'consent', 'granted');
  await expect.poll(() => of(api, 'pageview').length).toBe(1);
  const first = await scrollOnce(page, 1000);
  await page.waitForTimeout(300);
  const second = await scrollOnce(page, 3000);
  expect(second.at - first.at).toBeGreaterThanOrEqual(200); // premise: well over SCROLL_SAMPLE_MS between the two events
  expect(second.pct).toBeGreaterThan(first.pct);
  await page.goto(`${api.origin}/away`);
  await expect.poll(() => of(api, 'engagement').length).toBe(1);
  expect(of(api, 'engagement')[0]).toMatchObject({ path: '/s2', props: { final: true, scroll_pct: second.pct } });
});
