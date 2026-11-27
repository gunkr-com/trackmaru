// URL sanitization in a real browser (B-R2-01, B-U-1 = FX-07(i) SDK side). Bodies must not contain page text,
// input values, ids or classes.
import { events, expect, schemaErrors, snippet, test, tm } from '../../support/harness.ts';

test.describe('B-R2-01 default query keys are exactly the 5 utm keys', () => {
  const runs: [string, Record<string, string>, Record<string, string>][] = [
    ['default', {}, { utm_source: 's' }],
    ['data-query-allow="utm_id"', { 'data-query-allow': 'utm_id' }, { utm_source: 's', utm_id: 'x' }],
    ['data-query-allow="session_id,utm_id"', { 'data-query-allow': 'session_id,utm_id' }, { utm_source: 's', utm_id: 'x' }],
  ];
  for (const [name, attrs, q] of runs) {
    test(name, async ({ page, servers: { site, api } }) => {
      site.page = { install: 'inline', attrs: snippet(api, attrs) };
      await page.goto(`${site.origin}/p?utm_id=x&utm_xyz=y&utm_source=s&session_id=abc`);
      await tm(page, 'consent', 'granted');
      await expect.poll(() => api.collects().length).toBe(1);
      expect(events(api.collects())[0]!.props.q).toEqual(q);
    });
  }
});

test('B-U-1 path masking, host-only referrer, no fragment, no page content', async ({ page, servers: { site, api } }) => {
  site.page = { install: 'inline', attrs: snippet(api) };
  const target = `${site.origin}/u/jane.doe@example.com/orders/123456789012?email=a@example.com&utm_source=x&token=abc#access_token=zzz`;
  await page.goto(`${api.origin}/link?to=${encodeURIComponent(target)}`);
  await page.click('#go');
  await page.waitForURL(/\/orders\//);
  await tm(page, 'consent', 'granted');
  await expect.poll(() => api.collects().length).toBe(1);
  const [pv] = events(api.collects());
  expect(pv!.path).toBe('/u/[email]/orders/[num]');
  expect(pv!.props.q).toEqual({ utm_source: 'x' });
  expect(pv!.props.ref).toBe('api.localhost'); // host only (cross-origin referrer)
  const body = api.collects().map((c) => c.body).join('\n');
  for (const s of ['jane.doe', 'example.com', 'access_token', 'zzz', 'token', 'sentinel', 'SENTINEL_TEXT', 'sentinel-id', 'sentinel-class', '123456789012']) {
    expect(body).not.toContain(s);
  }
  expect(schemaErrors(api.collects())).toEqual([]);
});
