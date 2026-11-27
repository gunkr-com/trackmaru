// FX-05 consent gating on the built SDK (dist/stub.min.js → dist/tm.js), real engines.
// IDs: sdk-test-plan.md §2 (B-*), privacy-m1-checklist C-/S-/R-/N-.
import type { Page } from '@playwright/test';
import { events, expect, idOf, KEY, KEY_B, schemaErrors, scriptRequests, SID, SID_2, snippet, storageSnapshot, test, tm } from '../../support/harness.ts';
import type { TestServer } from '../../support/server.ts';

// SID is all digits, so SID.toUpperCase() === SID; use a UUID with hex letters for the uppercase case (Q3).
const UPPER_SID = '0000000A-0000-4000-8000-00000000010B';
const ours = (keys: string[], sid = SID) => keys.filter((k) => k.startsWith(`tm_${sid}_`));
const pageErrors = (page: Page) => {
  const errs: string[] = [];
  page.on('pageerror', (e) => errs.push(String(e)));
  return errs;
};
async function waitCollects(api: TestServer, n: number) {
  await expect.poll(() => api.collects().length, { timeout: 15_000 }).toBeGreaterThanOrEqual(n);
}

test.describe('B-FX05-1 pending → grant → deny', () => {
  test('nothing before consent; one script + one pageview at grant; nothing after deny', async ({ page, servers: { site, api } }) => {
    const errs = pageErrors(page);
    site.page = { install: 'inline', attrs: snippet(api) };
    await page.goto(`${site.origin}/start?utm_source=x`);
    const t0 = await page.evaluate(() => Date.now());
    await page.mouse.wheel(0, 2000); // scroll ~50%
    await page.click('#sentinel-id'); // pre-consent click
    await page.waitForTimeout(1500);
    expect(api.records).toEqual([]); // C-01: script, collect, preflight: 0
    const pre = await storageSnapshot(page);
    expect(pre.local).toEqual([]); // C-02
    expect(pre.session).toEqual([]);
    expect(pre.cookie).toBe('');
    expect(pre.contextCookies).toEqual([]);
    expect(pre.idb.filter((n) => n !== '<databases() unsupported>')).toEqual([]);
    expect(await page.evaluate(() => typeof (window as unknown as { trackmaru: { load?: unknown } }).trackmaru.load)).toBe('undefined');

    await tm(page, 'consent', 'granted');
    const tGrant = await page.evaluate(() => Date.now());
    await waitCollects(api, 1);
    expect(scriptRequests(api)).toHaveLength(1);
    const evs = events(api.collects());
    expect(schemaErrors(api.collects())).toEqual([]);
    expect(evs.map((e) => e.type)).toEqual(['pageview']); // pre-consent click/scroll not sent
    expect(evs[0]!.ts).toBeGreaterThanOrEqual(tGrant - 50);
    expect(evs[0]!.ts).toBeGreaterThan(t0 + 1400);
    expect(evs[0]!.props).toMatchObject({ q: { utm_source: 'x' }, nav: 'initial' });
    expect(ours((await storageSnapshot(page)).local).sort()).toEqual([`tm_${SID}_anon`, `tm_${SID}_sess`]);

    await tm(page, 'consent', 'denied');
    const before = api.records.length;
    await page.click('#sentinel-id');
    await page.evaluate(() => history.pushState(null, '', '/after-deny'));
    await page.waitForTimeout(2500);
    expect(api.records.length).toBe(before); // C-04
    expect(ours((await storageSnapshot(page)).local)).toEqual([]);
    expect(await idOf(page)).toBeNull();
    expect(errs).toEqual([]);
  });
});

test.describe('B-FX05-2 privacy signals (checked by the stub before inserting the script)', () => {
  const runs: { name: string; init: string; attrs: Record<string, string>; collects: boolean }[] = [
    { name: 'GPC true, respect default', init: `Object.defineProperty(Navigator.prototype,'globalPrivacyControl',{get:()=>true})`, attrs: {}, collects: false },
    { name: 'GPC true, data-respect-signals=false', init: `Object.defineProperty(Navigator.prototype,'globalPrivacyControl',{get:()=>true})`, attrs: { 'data-respect-signals': 'false' }, collects: true },
    { name: "DNT '1', respect default", init: `Object.defineProperty(Navigator.prototype,'doNotTrack',{get:()=>'1'})`, attrs: {}, collects: false },
    { name: "DNT 'unspecified'", init: `Object.defineProperty(Navigator.prototype,'doNotTrack',{get:()=>'unspecified'})`, attrs: {}, collects: true },
  ];
  for (const r of runs) {
    test(r.name, async ({ page, servers: { site, api } }) => {
      await page.addInitScript(r.init);
      site.page = { install: 'inline', attrs: snippet(api, r.attrs) };
      await page.goto(`${site.origin}/s`);
      await tm(page, 'consent', 'granted');
      if (r.collects) {
        await waitCollects(api, 1);
        expect(scriptRequests(api)).toHaveLength(1);
      } else {
        await page.waitForTimeout(2000);
        expect(api.records).toEqual([]); // no script request at all
        expect(await idOf(page)).toBeNull();
        expect((await storageSnapshot(page)).local).toEqual([]);
      }
    });
  }
});

test.describe('B-REF Referer / Origin / headers', () => {
  const url = '/start?utm_source=x&email=jane.doe@example.com#frag';
  for (const policy of [undefined, 'unsafe-url', 'no-referrer-when-downgrade']) {
    test(`B-REF-1/2 cross-origin api, page Referrer-Policy ${policy ?? '(none)'}`, async ({ page, servers: { site, api } }) => {
      await page.addInitScript(`(() => { window.__beacons = 0; const o = navigator.sendBeacon && navigator.sendBeacon.bind(navigator); if (o) navigator.sendBeacon = (...a) => { window.__beacons++; return o(...a); }; })()`);
      site.page = { install: 'inline', attrs: snippet(api), referrerPolicy: policy };
      await page.goto(site.origin + url);
      await tm(page, 'consent', 'granted');
      await waitCollects(api, 1);
      const [script] = scriptRequests(api);
      expect(script!.headers.referer).toBeUndefined(); // R-01 (first measurement on the real stub)
      for (const c of api.collects()) {
        expect(c.headers.referer).toBeUndefined(); // R-02
        expect(c.headers.origin).toBe(site.origin);
        expect(c.headers.cookie).toBeUndefined();
        expect(c.headers['content-type']).toBe('text/plain;charset=UTF-8');
        if (c.headers['sec-fetch-mode'] !== undefined) expect(c.headers['sec-fetch-mode']).toBe('cors');
      }
      expect(api.records.filter((r) => r.method === 'OPTIONS')).toEqual([]); // R-03: simple request
      expect(await page.evaluate(() => (window as unknown as { __beacons: number }).__beacons)).toBe(0);
    });
  }

  test('B-REF-1 same-origin install (api = page origin): script and collect carry no Referer', async ({ page, servers: { site } }) => {
    site.page = { install: 'inline', attrs: snippet(site), referrerPolicy: 'unsafe-url' };
    await page.goto(site.origin + url);
    await tm(page, 'consent', 'granted');
    await waitCollects(site, 1);
    expect(scriptRequests(site)[0]!.headers.referer).toBeUndefined();
    for (const c of site.collects()) expect(c.headers.referer).toBeUndefined();
  });

  for (const policy of ['no-referrer', 'same-origin']) {
    test(`B-REF-3 page policy ${policy}: collect Origin is the page origin (never null)`, async ({ page, servers: { site, api } }) => {
      site.page = { install: 'inline', attrs: snippet(api), referrerPolicy: policy };
      await page.goto(`${site.origin}/p`);
      await tm(page, 'consent', 'granted');
      await waitCollects(api, 1);
      for (const c of api.collects()) expect(c.headers.origin).toBe(site.origin);
    });
  }
});

test.describe('B-NS storage namespace', () => {
  test("B-NS-1 deny keeps another site's tm_<other>_* keys; two sites never share an id", async ({ page, servers: { site, api } }) => {
    site.page = { install: 'inline', attrs: snippet(api) };
    await page.goto(`${site.origin}/p`);
    await page.evaluate((k) => localStorage.setItem(k, 'other-site-visitor'), `tm_${SID_2}_anon`);
    await page.reload();
    await tm(page, 'consent', 'granted');
    await waitCollects(api, 1);
    const a1 = events(api.collects())[0]!.anon;
    expect((await storageSnapshot(page)).local).toEqual([`tm_${SID}_anon`, `tm_${SID}_sess`, `tm_${SID_2}_anon`].sort());
    await tm(page, 'consent', 'denied');
    expect((await storageSnapshot(page)).local).toEqual([`tm_${SID_2}_anon`]);
    // second site on the same origin
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await tm(page, 'consent', 'granted');
    // judge by pageviews: since M2-01 the previous page's exit engagement (final=true) can arrive last
    const pageviews = () => events(api.collects()).filter((e) => e.type === 'pageview');
    await expect.poll(() => pageviews().length).toBe(2);
    const anonSite1 = pageviews()[1]!.anon;
    site.page = { install: 'inline', attrs: snippet(api, { 'data-storage-id': SID_2 }) };
    await page.reload();
    await tm(page, 'consent', 'granted');
    await expect.poll(() => pageviews().length).toBe(3);
    const anonSite2 = pageviews()[2]!.anon;
    expect(anonSite2).not.toBe(anonSite1);
    expect(a1).not.toBe(anonSite2);
    expect((await storageSnapshot(page)).local).toEqual([`tm_${SID}_anon`, `tm_${SID}_sess`, `tm_${SID_2}_anon`, `tm_${SID_2}_sess`].sort());
  });

  test('B-NS-2 key rotation: same storage id keeps the visitor, k is the new key', async ({ page, servers: { site, api } }) => {
    site.page = { install: 'inline', attrs: snippet(api, { 'data-key': KEY }) };
    await page.goto(`${site.origin}/p`);
    await tm(page, 'consent', 'granted');
    await waitCollects(api, 1);
    const anonA = events(api.collects())[0]!.anon;
    site.page = { install: 'inline', attrs: snippet(api, { 'data-key': KEY_B }) };
    await page.reload();
    await tm(page, 'consent', 'granted');
    // the old page's exit engagement still carries the old key (correct); the new page's pageview carries KEY_B
    const withPv = () => api.collects().filter((c) => events([c]).some((e) => e.type === 'pageview'));
    await expect.poll(() => withPv().length).toBe(2);
    const last = withPv()[1]!;
    expect(JSON.parse(last.body).k).toBe(KEY_B);
    expect(events([last]).find((e) => e.type === 'pageview')!.anon).toBe(anonA);
    expect((await storageSnapshot(page)).local.filter((k) => k.endsWith('_anon'))).toEqual([`tm_${SID}_anon`]);
  });

  test('B-NS-3 storage id never sent; no site_id field', async ({ page, servers: { site, api } }) => {
    site.page = { install: 'inline', attrs: snippet(api) };
    await page.goto(`${site.origin}/p`);
    await tm(page, 'consent', 'granted');
    await tm(page, 'track', 'signup', { plan: 'basic' });
    await waitCollects(api, 1);
    await page.waitForTimeout(1500);
    for (const c of api.collects()) {
      expect(c.body).not.toContain(SID);
      expect(c.body).not.toContain('site_id');
    }
    for (const r of api.records) expect(r.path).not.toContain(SID);
    expect(schemaErrors(api.collects())).toEqual([]);
  });
});

test.describe('B-CFG invalid installs (C-05)', () => {
  const bad: [string, Record<string, string>][] = [
    ['no data-storage-id', { 'data-key': KEY }],
    ['no data-key', { 'data-storage-id': SID }],
    ['uppercase storage id', { 'data-key': KEY, 'data-storage-id': UPPER_SID }],
    ['public key as storage id', { 'data-key': KEY, 'data-storage-id': KEY }],
    ['bad key', { 'data-key': 'pk_123', 'data-storage-id': SID }],
    ['api with a path', { 'data-key': KEY, 'data-storage-id': SID, 'data-api': 'http://api.localhost:1/x' }],
  ];
  for (const debug of [false, true]) {
    test(`B-CFG-1 snippet, debug ${debug ? 'on' : 'off'}`, async ({ page, servers: { site, api } }) => {
      const errs = pageErrors(page);
      const consoleErrors: string[] = [];
      page.on('console', (m) => m.type() === 'error' && consoleErrors.push(m.text()));
      for (const [, attrs] of bad) {
        site.page = { install: 'inline', attrs: { ...(attrs['data-api'] ? {} : { 'data-api': api.origin }), ...attrs, ...(debug ? { 'data-debug': 'on' } : {}) } };
        await page.goto(`${site.origin}/p`);
        await tm(page, 'consent', 'granted');
        await tm(page, 'track', 'x');
        expect(await idOf(page)).toBeNull();
        await page.waitForTimeout(300);
        expect((await storageSnapshot(page)).local).toEqual([]);
      }
      await page.waitForTimeout(1000);
      expect(api.records).toEqual([]);
      expect(errs).toEqual([]);
      if (debug) expect(consoleErrors.filter((t) => t.includes('[trackmaru]')).length).toBe(bad.length);
      else expect(consoleErrors.filter((t) => t.includes('[trackmaru]'))).toEqual([]);
    });
  }

  test('B-CFG-2 npm ESM bundle: invalid init → disabled instance, no throw; valid init → collects after consent', async ({ page, servers: { site, api } }) => {
    const errs = pageErrors(page);
    for (const init of [{}, { key: KEY }, { storageId: SID }, { key: KEY, storageId: UPPER_SID }, { key: KEY, storageId: SID, api: 'nope' }]) {
      site.page = { install: 'esm', esmInit: { ...init } };
      await page.goto(`${site.origin}/p`);
      await page.waitForFunction(() => 'tmEsm' in window);
      const id = await page.evaluate(() => {
        const t = (window as unknown as { tmEsm: { consent(v: string): void; track(n: string): void; id(cb: (v: unknown) => void): void } }).tmEsm;
        t.consent('granted');
        t.track('x');
        return new Promise((r) => t.id(r));
      });
      expect(id).toBeNull();
      expect((await storageSnapshot(page)).local).toEqual([]);
    }
    await page.waitForTimeout(1000);
    expect(api.records).toEqual([]);
    expect(site.collects()).toEqual([]);
    expect(errs).toEqual([]);
    site.page = { install: 'esm', esmInit: { key: KEY, storageId: SID, api: api.origin } };
    await page.goto(`${site.origin}/esm`);
    await page.waitForFunction(() => 'tmEsm' in window);
    await page.waitForTimeout(500);
    expect(api.records).toEqual([]); // pending: nothing
    await page.evaluate(() => (window as unknown as { tmEsm: { consent(v: string): void } }).tmEsm.consent('granted'));
    await waitCollects(api, 1);
    expect(events(api.collects())[0]!.path).toBe('/esm');
    expect(api.collects()[0]!.headers.referer).toBeUndefined();
  });
});

test.describe('B-ID-1 id command (N-07)', () => {
  test('null while pending/denied/blocked; stored id after grant', async ({ page, servers: { site, api } }) => {
    site.page = { install: 'inline', attrs: snippet(api) };
    await page.goto(`${site.origin}/p`);
    expect(await idOf(page)).toBeNull(); // pending
    await tm(page, 'consent', 'granted');
    await waitCollects(api, 1);
    const stored = await page.evaluate((k) => localStorage.getItem(k), `tm_${SID}_anon`);
    expect(await idOf(page)).toBe(stored);
    expect(events(api.collects())[0]!.anon).toBe(stored);
    await tm(page, 'consent', 'denied');
    expect(await idOf(page)).toBeNull();
  });

  test('blocked_by_signal → null', async ({ page, servers: { site, api } }) => {
    await page.addInitScript(`Object.defineProperty(Navigator.prototype,'globalPrivacyControl',{get:()=>true})`);
    site.page = { install: 'inline', attrs: snippet(api) };
    await page.goto(`${site.origin}/p`);
    await tm(page, 'consent', 'granted');
    expect(await idOf(page)).toBeNull();
  });

  test('storage blocked after grant → memory id = event anon, idp memory', async ({ page, servers: { site, api } }) => {
    await page.addInitScript(`Object.defineProperty(window,'localStorage',{configurable:true,get(){throw new DOMException('blocked','SecurityError')}})`);
    const errs = pageErrors(page);
    site.page = { install: 'inline', attrs: snippet(api) };
    await page.goto(`${site.origin}/p`);
    await tm(page, 'consent', 'granted');
    await waitCollects(api, 1);
    const [pv] = events(api.collects());
    expect(pv!.idp).toBe('memory');
    await expect.poll(() => idOf(page)).toBe(pv!.anon);
    expect(errs).toEqual([]);
  });
});

test.describe('state and isolation', () => {
  test('B-C07 consent is not stored: reload without consent → no requests', async ({ page, servers: { site, api } }) => {
    site.page = { install: 'inline', attrs: snippet(api) };
    await page.goto(`${site.origin}/p`);
    await tm(page, 'consent', 'granted');
    await waitCollects(api, 1);
    await page.waitForTimeout(500);
    const n = api.records.length;
    const consentedPage = events(api.collects())[0]!.page;
    await page.reload();
    await page.waitForTimeout(2000);
    // only the consented page's own exit snapshot (M2-01, pagehide final=true); nothing from the reloaded page
    const after = api.records.slice(n);
    expect(after.every((r) => r.path === '/api/v1/collect')).toBe(true);
    expect(events(after).map((e) => [e.type, e.page, e.props.final])).toEqual(events(after).length ? [['engagement', consentedPage, true]] : []);
  });

  test('B-ISO-1 setItem throws, collect aborted, bad commands → no host exception', async ({ page, servers: { site, api } }) => {
    await page.addInitScript(`Storage.prototype.setItem = function () { throw new Error('quota'); }`);
    await page.route(`${api.origin}/api/v1/collect`, (r) => r.abort());
    const errs = pageErrors(page);
    site.page = { install: 'inline', attrs: snippet(api) };
    await page.goto(`${site.origin}/p`);
    await tm(page, 'consent', 42);
    await tm(page, 'nope');
    await tm(page, 'id', 'not-a-function');
    await tm(page, 'consent', 'granted');
    await page.waitForFunction(() => typeof (window as unknown as { trackmaru: { v?: string } }).trackmaru.v === 'string');
    await tm(page, 'track', null);
    await tm(page, 'track', 'ok', 'not-an-object', 5);
    await page.evaluate(() => history.pushState(null, '', '/x'));
    await page.waitForTimeout(5000); // first send + one retry, both aborted
    expect(errs).toEqual([]);
    expect(await page.evaluate(() => document.querySelector('h1')!.textContent)).toBe('Synthetic page');
  });
});

test.describe('PR2-01 stale stub reference (CMP keeps the function it saw at page load)', () => {
  test('grant and deny through the saved reference after tm.js loaded → no further collect, no keys, id null', async ({ page, servers: { site, api } }) => {
    site.page = { install: 'inline', attrs: snippet(api) };
    await page.goto(`${site.origin}/p`);
    await page.evaluate(() => {
      const w = window as unknown as { cmpRef: (...a: unknown[]) => void; trackmaru: (...a: unknown[]) => void };
      w.cmpRef = w.trackmaru;
      w.cmpRef('consent', 'granted');
    });
    await page.waitForFunction(() => typeof (window as unknown as { trackmaru: { v?: string } }).trackmaru.v === 'string');
    await expect.poll(() => api.collects().length).toBe(1);
    await page.evaluate(() => {
      const w = window as unknown as { cmpRef: (...a: unknown[]) => void };
      w.cmpRef('consent', 'denied');
      history.pushState(null, '', '/after-deny');
      w.cmpRef('track', 'x');
    });
    await page.waitForTimeout(2500);
    expect(api.collects()).toHaveLength(1);
    expect(ours((await storageSnapshot(page)).local)).toEqual([]);
    expect(await idOf(page)).toBeNull();
    expect(await page.evaluate(() => new Promise((r) => (window as unknown as { cmpRef: (c: string, cb: (v: unknown) => void) => void }).cmpRef('id', r)))).toBeNull();
  });
});

test.describe('PR2-01 host wrappers around window.trackmaru', () => {
  test('(a) wrapper installed before tm.js: grant through the wrapper → one script, one pageview, no error', async ({ page, servers: { site, api } }) => {
    const errs = pageErrors(page);
    site.page = { install: 'inline', attrs: snippet(api) };
    await page.goto(`${site.origin}/p`);
    await page.evaluate(() => {
      const w = window as unknown as { cmpRef: (...a: unknown[]) => void; trackmaru: (...a: unknown[]) => void; calls: number };
      w.cmpRef = w.trackmaru;
      w.calls = 0;
      const o = w.trackmaru;
      w.trackmaru = (...a: unknown[]) => { w.calls++; return o(...a); };
      w.trackmaru('consent', 'granted');
    });
    await expect.poll(() => api.collects().length).toBe(1);
    expect(scriptRequests(api)).toHaveLength(1);
    expect(await page.evaluate(() => (window as unknown as { calls: number }).calls)).toBe(1);
    expect(errs).toEqual([]);
  });

  test('(b) wrapper installed after tm.js: deny through the wrapper and through the kept stub both stop the SDK', async ({ page, servers: { site, api } }) => {
    for (const via of ['wrapper', 'cmpRef']) {
      api.records = [];
      site.page = { install: 'inline', attrs: snippet(api) };
      await page.goto(`${site.origin}/p-${via}`);
      await page.evaluate(() => {
        const w = window as unknown as { cmpRef: (...a: unknown[]) => void; trackmaru: (...a: unknown[]) => void };
        w.cmpRef = w.trackmaru;
        w.cmpRef('consent', 'granted');
      });
      await page.waitForFunction(() => typeof (window as unknown as { trackmaru: { v?: string } }).trackmaru.v === 'string');
      await expect.poll(() => api.collects().length).toBe(1);
      await page.evaluate((v) => {
        const w = window as unknown as { cmpRef: (...a: unknown[]) => void; trackmaru: (...a: unknown[]) => void };
        const o = w.trackmaru;
        w.trackmaru = (...a: unknown[]) => o(...a);
        (v === 'wrapper' ? w.trackmaru : w.cmpRef)('consent', 'denied');
        history.pushState(null, '', '/after-deny');
        w.trackmaru('track', 'x');
      }, via);
      await page.waitForTimeout(2500);
      expect(api.collects(), via).toHaveLength(1);
      expect(ours((await storageSnapshot(page)).local), via).toEqual([]);
      expect(await idOf(page), via).toBeNull();
      expect(await page.evaluate(() => new Promise((r) => (window as unknown as { cmpRef: (c: string, cb: (v: unknown) => void) => void }).cmpRef('id', r))), via).toBeNull();
    }
  });
});
