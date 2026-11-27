// M2-02 sections on the built SDK with real IntersectionObserver / ResizeObserver / rAF (FX-09, FX-14, dynamic
// marking). Real time, so durations are checked with tolerances; the exact arithmetic is in the unit tests.
// Headless focus is emulated (always focused); visibility/focus gating is proven by unit tests only.
import type { Page } from '@playwright/test';
import { events, expect, schemaErrors, snippet, test, tm } from '../../support/harness.ts';
import type { TestServer } from '../../support/server.ts';

type Sec = { id: string; seen: boolean; vis_ms: number; act_ms: number; max_run_ms: number; first_ms: number | null };
const finals = (api: TestServer) => events(api.collects()).filter((e) => e.type === 'engagement' && e.props.final === true);
const sectionsOf = (api: TestServer) => finals(api)[0]!.props.sections as Sec[];
const block = (h: number, slug?: string) => `<div ${slug ? `data-tm-section="${slug}" ` : ''}style="height:${h}px;margin:0"></div>`;
const scrollTo = (page: Page, y: number) => page.evaluate((v) => window.scrollTo(0, v), y);

test.use({ viewport: { width: 1000, height: 800 } });
test.afterEach(({ servers: { api } }) => {
  expect(schemaErrors(api.collects())).toEqual([]);
});

async function open(page: Page, site: TestServer, api: TestServer, body: string, attrs: Record<string, string> = {}) {
  site.page = { install: 'inline', attrs: snippet(api, attrs), head: '<style>html,body{margin:0}</style>', body };
  await page.goto(`${site.origin}/s`);
  await tm(page, 'consent', 'granted');
  await expect.poll(() => events(api.collects()).filter((e) => e.type === 'pageview').length).toBe(1);
}
async function leave(page: Page, api: TestServer) {
  await page.goto(`${api.origin}/away`);
  await expect.poll(() => finals(api).length).toBe(1);
}

test('B-FX14 huge section: 200 px visible is not met, 600 px is; shrinking to 400 px keeps the run', async ({ page, servers: { site, api } }) => {
  await open(page, site, api, `${block(1200)}<div id="huge" data-tm-section="huge" style="height:10000px"></div>${block(3000)}`);
  await scrollTo(page, 600); // 200 px of the section visible (25% of the viewport, ratio 0.02)
  await page.waitForTimeout(800);
  await scrollTo(page, 1000); // 600 px visible (75% of the viewport)
  await page.waitForTimeout(1500);
  await page.evaluate(() => (document.getElementById('huge')!.style.height = '400px')); // fully visible, ratio 1
  await page.waitForTimeout(1000);
  await scrollTo(page, 0);
  await page.waitForTimeout(300);
  await leave(page, api);
  const [huge] = sectionsOf(api);
  test.info().annotations.push({ type: 'huge', description: JSON.stringify(huge) });
  expect(huge).toMatchObject({ id: 'huge', seen: true });
  expect(huge!.max_run_ms).toBeGreaterThanOrEqual(2200); // one run across the size change (≈ 2500)
  expect(huge!.max_run_ms).toBeLessThan(3500);
  expect(huge!.vis_ms - huge!.max_run_ms).toBeLessThanOrEqual(100); // no second run
  expect(huge!.first_ms!).toBeGreaterThanOrEqual(800); // not met while only 200 px were visible
});

test('B-FX09 tall section in view 1.5 s → long run; fast section passing ~0.4 s → seen with a short run', async ({ page, servers: { site, api } }) => {
  await open(page, site, api, `${block(1000)}${block(2000, 'tall')}${block(1000)}${block(300, 'fast')}${block(3000)}`);
  await scrollTo(page, 900); // tall: 700 px visible (87.5% of the viewport, ratio 0.35)
  await page.waitForTimeout(1500);
  await scrollTo(page, 3900); // fast fully visible, tall gone
  await page.waitForTimeout(400);
  await scrollTo(page, 5000);
  await page.waitForTimeout(300);
  await leave(page, api);
  const [tall, fast] = sectionsOf(api);
  test.info().annotations.push({ type: 'sections', description: JSON.stringify([tall, fast]) });
  expect([tall!.id, tall!.seen, fast!.id, fast!.seen]).toEqual(['tall', true, 'fast', true]);
  expect(tall!.max_run_ms).toBeGreaterThanOrEqual(1300);
  expect(tall!.max_run_ms).toBeLessThan(2500);
  expect(fast!.max_run_ms).toBeGreaterThanOrEqual(150);
  expect(fast!.max_run_ms).toBeLessThan(1000); // glimpsed, not exposed (EXPOSE_MIN_RUN_MS at query time)
});

test('B-SEC-DYN a section inserted after load is found (MutationObserver + debounce) and measured', async ({ page, servers: { site, api } }) => {
  await open(page, site, api, `<div id="slot"></div>${block(3000)}`);
  await page.evaluate(() => {
    const el = document.createElement('div');
    el.setAttribute('data-tm-section', 'late');
    el.style.height = '300px';
    document.getElementById('slot')!.appendChild(el);
  });
  await page.waitForTimeout(2000);
  await leave(page, api);
  const [late] = sectionsOf(api);
  expect(late).toMatchObject({ id: 'late', seen: true });
  expect(late!.max_run_ms).toBeGreaterThanOrEqual(1000);
});

test('data-sections="off" → sections: [] with marked elements on the page', async ({ page, servers: { site, api } }) => {
  await open(page, site, api, `${block(300, 'hero')}${block(3000)}`, { 'data-sections': 'off' });
  await page.waitForTimeout(500);
  await leave(page, api);
  expect(sectionsOf(api)).toEqual([]);
});

test('the snapshot carries no element text, ids, classes or positions', async ({ page, servers: { site, api } }) => {
  await open(page, site, api, `<div id="sentinel-id" class="sentinel-class" data-tm-section="hero" style="height:300px">SENTINEL_TEXT</div>${block(3000)}`);
  await page.waitForTimeout(500);
  await leave(page, api);
  const body = api.collects().map((c) => c.body).join('\n');
  for (const s of ['SENTINEL_TEXT', 'sentinel-id', 'sentinel-class', '"top"', '"bottom"']) expect(body).not.toContain(s);
  expect(Object.keys(sectionsOf(api)[0]!).sort()).toEqual(['act_ms', 'first_ms', 'id', 'max_run_ms', 'seen', 'vis_ms']);
});
