// Shared real SDK → real API → M2 query run for SYN-B / SYN-C (M2-08 unit 2). Production entry as is: per-run DB
// clone + `node apps/api/src/server.ts` (support/realapi.ts). The server's default stage must be M2 (parent switch);
// until then the visitors still run against the real API (SDK-level checks on what reached the collector) and the
// stage check fails with "NOT RUN" — never PASS. Goals are created after the visitors (evaluated at query time).
import { expect, test, type Browser } from '@playwright/test';
import { SYN_UA, SYN_VIEWPORT, type M2Visitor } from '../scenarios/types.ts';
import { events, queryErrors, schemaErrors, type Ev } from './harness.ts';
import { checkVisitor, sectionOracle } from './m2check.ts';
import { siteLocalDate, startRealEnv } from './realapi.ts';
import { compareM2, fetchM2, type M2Expected } from './realcmp.ts';
import { startSyntheticSite, type SyntheticOptions } from './synthetic.ts';
import { guardNetwork, quiet, runSteps } from './visit.ts';

export const finalsWanted = (v: M2Visitor) => v.pageviews.reduce((n, _, i) => n + (v.finals?.[i] ?? 1), 0);
export const stageOf = (body: unknown): string => {
  const s = (body as { meta?: { stage?: unknown } } | null)?.meta?.stage;
  return typeof s === 'string' ? s : 'unknown';
};

export interface RealRunSpec {
  project: string;
  site: { name: string; host: string; opts: SyntheticOptions | ((analyticsOrigin: string) => SyntheticOptions) };
  /** Snippet attributes besides key / storage id / api (e.g. data-hash-routing). */
  extraAttrs?: Record<string, string>;
  siteName: string;
  tz: string;
  visitors: M2Visitor[];
  outbound: string[];
  goals: readonly { name: string }[];
  expected: M2Expected;
  forbidden: readonly string[];
  preconsent: number;
}

export async function realM2Run(browser: Browser, spec: RealRunSpec): Promise<void> {
  // Chromium sends keepalive requests made during unload (pagehide flush) with the browser's own headless UA, not
  // the context's userAgent override (observed 2026-11-14: exactly those events were classified is_bot). So the
  // real-API run launches its own Chromium whose browser-level UA is the same fixed SYN_UA (plan FX-08).
  const own = browser.browserType().name() === 'chromium' ? await browser.browserType().launch({ args: [`--user-agent=${SYN_UA}`] }) : null;
  browser = own ?? browser;
  const env = await startRealEnv(spec.project);
  const opts = typeof spec.site.opts === 'function' ? spec.site.opts(env.origin) : spec.site.opts;
  const site = await startSyntheticSite(spec.site.name, spec.site.host, {}, opts);
  try {
    const owner = await env.setupOwner();
    const { siteId, publicKey } = await env.createSite(owner, { name: spec.siteName, timezone: spec.tz, origins: [site.origin] });
    site.attrs = { 'data-key': publicKey, 'data-storage-id': siteId, 'data-api': env.origin, ...spec.extraAttrs };
    const from = siteLocalDate(spec.tz, Date.now());
    const collected: Ev[] = [];
    /** Collect answers that were not a clean accept (status ≠ 202 or rejected[] non-empty), with the visitor id. */
    const notAccepted: { visitor: string; status?: number; response?: string }[] = [];
    /** Collect requests that did not carry the context's fixed UA (engine default during unload/navigation). */
    const uaOther: string[] = [];
    const collects = () => env.edge.records.filter((r) => r.method === 'POST' && r.path === '/api/v1/collect');
    for (const v of spec.visitors) {
      env.edge.records = [];
      const ctx = await browser.newContext({ userAgent: SYN_UA, timezoneId: spec.tz, viewport: SYN_VIEWPORT });
      const blocked = await guardNetwork(ctx, spec.outbound);
      const page = await ctx.newPage();
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(String(e)));
      let consents = 0;
      await runSteps(page, site.origin, v.steps, {
        beforeConsent: () => {
          if (consents++ === 0) expect(env.edge.records.length, `${v.id}: requests to the analytics origin before consent`).toBe(spec.preconsent);
        },
      });
      await page.goto('about:blank'); // pagehide → the last page's final
      const want = finalsWanted(v);
      await expect
        .poll(() => events(collects()).filter((e) => e.type === 'engagement' && e.props.final === true).length >= want, { timeout: 10_000 })
        .toBe(true)
        .catch(() => undefined); // a missing final still fails checkVisitor below
      await ctx.close();
      await quiet(env.edge);
      const evs = events(collects());
      expect(schemaErrors(collects()), v.id).toEqual([]);
      expect(checkVisitor(v, evs), v.id).toEqual([]);
      expect([errors, blocked], v.id).toEqual([[], []]);
      for (const r of collects()) {
        let rejected = 0;
        try {
          rejected = ((JSON.parse(r.response ?? '{}') as { rejected?: unknown[] }).rejected ?? []).length;
        } catch {
          rejected = -1;
        }
        if (r.status !== 202 || rejected !== 0) notAccepted.push({ visitor: v.id, status: r.status, response: r.response });
      }
      // Request headers the server's bot rule reads: was the context's fixed UA really on every collect request?
      const uaOf = (r: (typeof env.edge.records)[number]) => {
        const ua = String(r.headers['user-agent'] ?? '');
        return ua === SYN_UA ? 'fixed' : `OTHER:${ua.replace(/[0-9.]+/g, '#').slice(0, 90)}`;
      };
      test.info().annotations.push({
        type: `collect-headers ${v.id.slice(0, 2)}`,
        description: JSON.stringify(collects().map((r) => [uaOf(r), String(r.headers['sec-ch-ua'] ?? '-').slice(0, 80), events([r]).map((e) => `${e.type}${e.props.final === true ? ':final' : ''}`)])),
      });
      for (const u of collects().map(uaOf).filter((x) => x !== 'fixed')) uaOther.push(`${v.id.slice(0, 2)} ${u}`);
      collected.push(...evs);
    }
    test.info().annotations.push({ type: 'collect-not-accepted', description: JSON.stringify(notAccepted) });
    const to = siteLocalDate(spec.tz, Date.now());
    const stage = stageOf((await env.overview(owner, siteId, from, to)).body);
    test.info().annotations.push({ type: 'server-stage', description: stage });
    expect(stage, 'server default stage must be M2 (parent switch pending): the M2 comparison is NOT RUN').toBe('M2');
    for (const g of spec.goals) expect((await env.post(owner, `/api/v1/sites/${siteId}/goals`, g)).status, g.name).toBe(201);
    await expect
      .poll(async () => ((await env.overview(owner, siteId, from, to)).body as { data?: { event_basis?: { pageviews?: number } } }).data?.event_basis?.pageviews ?? -1, { timeout: 20_000 })
      .toBe(spec.expected.overview.pageviews)
      .catch(() => undefined); // a different count is reported with every other mismatch by compareM2 below
    const { responses, raw } = await fetchM2(env.get, owner, siteId, from, to, spec.expected);
    const dq = await env.get(owner, `/api/v1/sites/${siteId}/data-quality?from=${from}&to=${to}`);
    test.info().annotations.push({ type: 'data-quality', description: JSON.stringify(dq) });
    test.info().annotations.push({ type: 'collect-ua-not-fixed', description: JSON.stringify(uaOther) });
    expect(queryErrors('DataQualityResponse', dq.body), 'data-quality').toEqual([]);
    const dqData = (dq.body as { data: { bot_events: number; internal_events: number; suspicious_events: number } }).data;
    // FX-08: the synthetic traffic must not be removed by the bot / internal rules (UA differences are recorded above).
    expect.soft([dqData.bot_events, dqData.internal_events, dqData.suspicious_events], 'bot / internal / suspicious events').toEqual([0, 0, 0]);
    for (const r of raw) {
      expect(r.status, r.name).toBe(200);
      expect(queryErrors(r.def, r.body), r.name).toEqual([]);
    }
    test.info().annotations.push({ type: 'responses', description: JSON.stringify(raw.map((r) => [r.name, r.body])) });
    const oracle = Object.fromEntries(spec.expected.sectionPaths.map((p) => [p, sectionOracle(collected, p)]));
    expect.soft(notAccepted, 'every collect accepted with rejected: []').toEqual([]);
    expect(compareM2(spec.expected, responses, oracle)).toEqual([]);
    const all = JSON.stringify(raw);
    for (const s of spec.forbidden) expect(all, `forbidden ${s} in query responses`).not.toContain(s);
    expect(env.apiLog(), 'no user agent in server logs (R2-03)').not.toContain(SYN_UA.slice(0, 11));
  } finally {
    await site.close();
    await env.close();
    await own?.close();
  }
}
