// Exit flush and retry on the built SDK (R-04, constants sdk.exit_flush_*, ingest limits).
import { events, expect, snippet, test, tm } from '../../support/harness.ts';

const EXIT_MAX = 61_440;
const MAX_BODY = 32_768;

test('B-EXIT-1 leaving with a large queue: ≤ 50 events and ≤ 32 KiB per batch, ≤ 61,440 B in flight', async ({ page, servers: { site, api } }) => {
  site.page = { install: 'inline', attrs: snippet(api) };
  await page.goto(`${site.origin}/p`);
  await tm(page, 'consent', 'granted');
  await expect.poll(() => api.collects().length).toBe(1);
  api.records = [];
  const away = `${api.origin}/away`;
  await page.evaluate((to) => {
    const t = (window as unknown as { trackmaru: (...a: unknown[]) => void }).trackmaru;
    for (let i = 0; i < 400; i++) t('track', 'bulk_event', { n: i, plan: 'abcdefghijklmnopqrstuvwxyz_0123', ok: true });
    location.href = to; // pagehide → exit flush
  }, away);
  await page.waitForURL(away);
  await page.waitForTimeout(1500);
  const collects = api.collects();
  expect(collects.length).toBeGreaterThan(0);
  for (const c of collects) {
    expect(Buffer.byteLength(c.body)).toBeLessThanOrEqual(MAX_BODY);
    expect(JSON.parse(c.body).events.length).toBeLessThanOrEqual(50);
  }
  const total = collects.reduce((s, c) => s + Buffer.byteLength(c.body), 0);
  expect(total).toBeLessThanOrEqual(EXIT_MAX);
  const ids = events(collects).map((e) => e.id);
  expect(new Set(ids).size).toBe(ids.length); // no duplicates within the exit
  test.info().annotations.push({ type: 'exit-bytes', description: `${total} B in ${collects.length} batches, ${ids.length}/400 events` });
});

test('retry: 503 → the same event ids are sent once more, then nothing', async ({ page, servers: { site, api } }) => {
  api.collectStatus = [503, 503];
  site.page = { install: 'inline', attrs: snippet(api) };
  await page.goto(`${site.origin}/p`);
  await tm(page, 'consent', 'granted');
  await expect.poll(() => api.collects().length, { timeout: 15_000 }).toBe(2);
  await page.waitForTimeout(6000);
  const c = api.collects();
  expect(c).toHaveLength(2);
  expect(events([c[1]!]).map((e) => e.id)).toEqual(events([c[0]!]).map((e) => e.id));
});

test('no retry on 400', async ({ page, servers: { site, api } }) => {
  api.collectStatus = [400];
  site.page = { install: 'inline', attrs: snippet(api) };
  await page.goto(`${site.origin}/p`);
  await tm(page, 'consent', 'granted');
  await expect.poll(() => api.collects().length).toBe(1);
  await page.waitForTimeout(5000);
  expect(api.collects()).toHaveLength(1);
});
