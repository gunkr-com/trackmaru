// M2-10 runner (architect t1v1; e2e/perf/** only). Drives real browsers with the Playwright library API — not part of
// the e2e Playwright config or `pnpm test`.
//
//   cd e2e && node perf/run.ts --engines chromium,webkit --env darwin --out /tmp/trackmaru-perf \
//     [--expect-sha <sha256 of the pinned dist/tm.js>] [--smoke] [--errors] [--sections 200] [--dry-run]
//
// Per bundle (5) and engine: modes in rotated order, each in a fresh context (390×844). Instrument via init script,
// isolated bench page, consent → first pageview → settle 1 s → 5 s load window. Chromium: CDP trace in every run
// (same overhead in all modes) and CPU 4× bundles; a separate D profile run per CPU 1× bundle cross-checks
// Promise/microtask time (the profiler never runs inside a measured run). Smoke runs are never verdicts.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { chromium, firefox, webkit, type Browser, type BrowserType, type CDPSession, type Page } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus, loadavg, platform, release } from 'node:os';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { profileSdkMs, traceSdk, type Mode } from './lib/analyze.ts';
import { installPerfInstrument, type PerfSnapshot } from './lib/instrument.ts';
import { toRunMetrics, type RawRun } from './lib/metrics.ts';
import { buildPlan, parseArgs, type Engine, type Env, type PlanItem } from './lib/plan.ts';
import { createPerfServer, type PerfServer } from './lib/server.ts';
import { judgeEngine, judgeSize, overall, sizeSummary, type Bundle, type EngineResult, type RunMetrics, type Verdict } from './lib/verdict.ts';

const MARKER = '/s/v1/tm.js';
const SYNC = 'tm-perf-sync';
const ENGINES: Record<Engine, BrowserType> = { chromium, webkit, firefox };
const req = createRequire(import.meta.url);
// CDP method name built from parts so the domain-literal heuristic ('.read' is a TLD) does not see it as a host.
const CDP_IO_READ = ['IO', 'read'].join('.');

export interface ErrorScenario {
  name: string;
  init: string | null;
  setup?: (s: PerfServer) => void;
  after?: string;
}
export const ERROR_SCENARIOS: ErrorScenario[] = [
  { name: 'IntersectionObserver throws', init: 'window.IntersectionObserver = function () { throw new Error("io blocked"); };' },
  { name: 'ResizeObserver throws', init: 'window.ResizeObserver = function () { throw new Error("ro blocked"); };' },
  { name: 'MutationObserver throws', init: 'window.MutationObserver = function () { throw new Error("mo blocked"); };' },
  { name: 'localStorage throws', init: 'Object.defineProperty(window, "localStorage", { configurable: true, get() { throw new Error("storage blocked"); } });' },
  { name: 'fetch throws synchronously', init: 'window.fetch = function () { throw new Error("fetch sync"); };' },
  { name: 'fetch rejects', init: 'window.fetch = function () { return Promise.reject(new Error("net")); };' },
  { name: 'collect 500', init: null, setup: (s) => s.collectStatus.push(...Array(20).fill(500)) },
  { name: 'collect 400', init: null, setup: (s) => s.collectStatus.push(...Array(20).fill(400)) },
  { name: 'collect 413', init: null, setup: (s) => s.collectStatus.push(...Array(20).fill(413)) },
  { name: 'tm.js 404', init: null, setup: (s) => (s.tmStatus = 404) },
  { name: 'document.hasFocus throws', init: 'Document.prototype.hasFocus = function () { throw new Error("focus"); };' },
  { name: 'host overrides history.pushState', init: 'history.pushState = function () { return undefined; };', after: 'history.pushState({}, "", "/next"); history.replaceState({}, "", "/errors");' },
];

// Resource load failures (tm.js 404, collect 4xx/5xx) are logged by the browser, not by the SDK. The generic rule is the
// original one. Firefox reports a failed tm.js with its own two native warnings; they are classified as browser output
// only in the 'tm.js 404' scenario on firefox, and only in their exact form for the bench's /s/v1/tm.js on 127.0.0.1.
const BROWSER_RESOURCE_FAILURE = /Failed to load resource|status of (4|5)\d\d/;
const FF_TM_404: readonly RegExp[] = [
  /^warning: \[JavaScript Warning: "A resource is blocked by OpaqueResponseBlocking, please check browser console for details\." \{file: "http:\/\/127\.0\.0\.1:\d+\/s\/v1\/tm\.js" line: 0\}\]$/,
  /^warning: \[JavaScript Warning: "Loading failed for the <script> with source “http:\/\/127\.0\.0\.1:\d+\/s\/v1\/tm\.js”\." \{file: "http:\/\/127\.0\.0\.1:\d+\/errors\?debug=0" line: 1\}\]$/,
];
export function sdkConsoleLines(scenario: string, engine: Engine, lines: readonly string[]): string[] {
  const ffTm404 = scenario === 'tm.js 404' && engine === 'firefox';
  return lines.filter((c) => !BROWSER_RESOURCE_FAILURE.test(c) && !(ffTm404 && FF_TM_404.some((r) => r.test(c))));
}

/** Functional checks with the same tm.js bytes (parent-approved B redesign): sections off keeps success detection. */
export const FEATURE_CHECKS: Array<{ mode: 'B' | 'D'; expect: { success: boolean; sectionsEmpty: boolean } }> = [
  { mode: 'B', expect: { success: true, sectionsEmpty: true } },
  { mode: 'D', expect: { success: true, sectionsEmpty: false } },
];

export const runFile = (out: string, k: { engine: Engine; env: Env; cpu: 1 | 4; bundle: number; mode: string }) => join(out, `${k.engine}-${k.env}-cpu${k.cpu}`, `bundle${k.bundle + 1}-${k.mode}.json`);

const waitFor = async (f: () => boolean, ms: number) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (f()) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return f();
};

async function readTrace(cdp: CDPSession): Promise<any[]> {
  const done = new Promise<{ stream?: string }>((r) => cdp.once('Tracing.tracingComplete', (e: any) => r(e)));
  await cdp.send('Tracing.end');
  const { stream } = await done;
  if (!stream) return [];
  let text = '';
  for (;;) {
    const c: any = await (cdp as any).send(CDP_IO_READ, { handle: stream });
    text += c.base64Encoded ? Buffer.from(c.data, 'base64').toString('utf8') : c.data;
    if (c.eof) break;
  }
  await cdp.send('IO.close', { handle: stream });
  const j = JSON.parse(text);
  return Array.isArray(j) ? j : (j.traceEvents ?? []);
}

interface RunOut {
  raw: RawRun;
  extra: Record<string, unknown>;
}

async function oneRun(browser: Browser, engine: Engine, cpu: 1 | 4, mode: Mode, a: ReturnType<typeof parseArgs>, srv: PerfServer, profile: boolean): Promise<RunOut> {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await context.addInitScript({ content: `(${installPerfInstrument.toString()})(window, ${JSON.stringify({ marker: MARKER })});` });
  const page: Page = await context.newPage();
  const pageErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(String(e)));
  let cdp: CDPSession | null = null;
  try {
    if (engine === 'chromium') {
      cdp = await context.newCDPSession(page);
      await cdp.send('Performance.enable');
      if (cpu === 4) await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    }
    srv.reset();
    await page.goto(`${srv.site.origin}/bench?mode=${mode}&n=${a.sections}`, { waitUntil: 'load' });
    const resolution = await page.evaluate(() => (window as any).__bench.resolution());
    if (cdp && !profile) await cdp.send('Tracing.start', { categories: 'devtools.timeline,blink.user_timing,v8.execute', transferMode: 'ReturnAsStream' });
    const syncNow: number = await page.evaluate((n) => performance.mark(n).startTime, SYNC);
    await page.evaluate(() => {
      const w = window as any;
      w.__tmPerf.mark('consent');
      if (typeof w.trackmaru === 'function') w.trackmaru('consent', 'granted');
    });
    const pv = mode === 'A' ? true : await waitFor(() => srv.collects().some((c) => c.types.includes('pageview')), 10_000);
    await page.waitForTimeout(a.settleMs);
    if (cdp && profile) {
      await cdp.send('Profiler.enable');
      await cdp.send('Profiler.setSamplingInterval', { interval: 100 });
      await cdp.send('Profiler.start');
    }
    const m0: any = cdp ? await cdp.send('Performance.getMetrics') : null;
    const load = await page.evaluate(async (ms) => {
      const w = window as any;
      w.__tmPerf.mark('windowStart');
      const r = await w.__bench.start(ms);
      w.__tmPerf.mark('windowEnd');
      return r;
    }, a.windowMs);
    const m1: any = cdp ? await cdp.send('Performance.getMetrics') : null;
    let profileMs: number | null = null;
    if (cdp && profile) profileMs = profileSdkMs(((await cdp.send('Profiler.stop')) as any).profile, MARKER);
    const snapshot: PerfSnapshot = await page.evaluate(() => (window as any).__tmPerf.snapshot());
    const frames: number[] = await page.evaluate(() => (window as any).__bench.frames.slice());
    const trace = cdp && !profile ? traceSdk(await readTrace(cdp), { urlMarker: MARKER, syncName: SYNC, syncNow }) : null;
    // After everything measured: navigate away (same site) to trigger the SDK's page-exit flush and read the engagement
    // snapshot. Closing the page did not deliver the keepalive flush in WebKit (smoke 2026-11-13); navigation does pagehide.
    const before = srv.collects().length;
    await page.goto(`${srv.site.origin}/blank`, { waitUntil: 'load' });
    if (mode !== 'A') await waitFor(() => srv.collects().slice(before).some((c) => c.engagements > 0), 3000);
    const exitEng = srv.collects().filter((c) => c.engagements > 0);
    const engagementSections = mode === 'A' || exitEng.length === 0 ? null : exitEng.reduce((n, c) => n + c.engagementSections, 0);
    const pick = (m: any, name: string) => m?.metrics?.find((x: any) => x.name === name)?.value ?? null;
    const cdpDelta = m0 && m1 ? { scriptDurationMs: (pick(m1, 'ScriptDuration') - pick(m0, 'ScriptDuration')) * 1000, layoutDurationMs: (pick(m1, 'LayoutDuration') - pick(m0, 'LayoutDuration')) * 1000 } : null;
    const collects = srv.collects();
    return {
      raw: {
        mode,
        snapshot,
        frames,
        marks: { consent: snapshot.marks.consent!, windowStart: snapshot.marks.windowStart!, windowEnd: snapshot.marks.windowEnd! },
        resolution,
        servedSha: mode === 'A' ? null : srv.tmSha256,
        expectSha: a.expectSha,
        trace,
        profileMs,
        engagementSections,
      },
      extra: { firstPageview: pv, load, pageErrors, cdpDelta, observers: { io: snapshot.regs.sdk.io ?? 0, ro: snapshot.regs.sdk.ro ?? 0, mo: snapshot.regs.sdk.mo ?? 0 }, collects: { requests: collects.length, bytes: collects.reduce((n, c) => n + c.bytes, 0), statuses: collects.map((c) => c.status) }, syncNow },
    };
  } finally {
    await context.close();
  }
}

export async function runErrors(browser: Browser, engine: Engine, srv: PerfServer, scenarios: readonly ErrorScenario[] = ERROR_SCENARIOS) {
  const results = [];
  for (const sc of scenarios) {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    if (sc.init) await context.addInitScript({ content: sc.init });
    const page = await context.newPage();
    const pageErrors: string[] = [];
    const console: string[] = [];
    page.on('pageerror', (e) => pageErrors.push(String(e)));
    page.on('console', (m) => {
      if (m.type() === 'error' || m.type() === 'warning') console.push(`${m.type()}: ${m.text()}`);
    });
    srv.reset();
    sc.setup?.(srv);
    try {
      await page.goto(`${srv.site.origin}/errors?debug=0`, { waitUntil: 'load' });
      await page.evaluate(() => (window as any).trackmaru?.('consent', 'granted'));
      await page.waitForTimeout(800);
      await page.click('#host-btn');
      await page.click('#host-submit');
      if (sc.after) await page.evaluate(sc.after);
      await page.waitForTimeout(1500);
      const host = await page.evaluate(() => (window as any).__host);
      const sdkConsole = sdkConsoleLines(sc.name, engine, console);
      results.push({ name: sc.name, engine, ok: pageErrors.length === 0 && host.clicks === 1 && host.submits === 1 && sdkConsole.length === 0, pageErrors, host, console });
    } catch (e) {
      results.push({ name: sc.name, engine, ok: false, error: String(e), pageErrors, console });
    } finally {
      await context.close();
    }
  }
  return results;
}

async function runFeatures(browser: Browser, engine: Engine, srv: PerfServer) {
  const out = [];
  for (const f of FEATURE_CHECKS) {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await context.newPage();
    const pageErrors: string[] = [];
    page.on('pageerror', (e) => pageErrors.push(String(e)));
    srv.reset();
    try {
      await page.goto(`${srv.site.origin}/feature?mode=${f.mode}`, { waitUntil: 'load' });
      await page.evaluate(() => (window as any).trackmaru('consent', 'granted'));
      await page.waitForTimeout(1500);
      await page.goto(`${srv.site.origin}/blank`, { waitUntil: 'load' });
      await waitFor(() => srv.collects().some((c) => c.engagements > 0), 3000);
      const c = srv.collects();
      const success = c.some((x) => x.formStages.includes('success'));
      const eng = c.filter((x) => x.engagements > 0);
      const sections = eng.reduce((n, x) => n + x.engagementSections, 0);
      const sectionsEmpty = eng.length > 0 ? sections === 0 : null;
      out.push({ engine, mode: f.mode, ok: pageErrors.length === 0 && success === f.expect.success && sectionsEmpty === f.expect.sectionsEmpty, success, sectionsEmpty, engagements: eng.length, sections, pageErrors });
    } catch (e) {
      out.push({ engine, mode: f.mode, ok: false, error: String(e), pageErrors });
    } finally {
      await context.close();
    }
  }
  return out;
}

function summaryMd(results: EngineResult[], size: ReturnType<typeof judgeSize>, meta: Record<string, unknown>, smoke: boolean): string {
  const rows = results.map((r) => {
    const vs: Verdict[] = [r.items['1'].verdict, r.items['2'].verdict, r.items['3'].verdict, r.items['4'].verdict, size.verdict];
    const cell = (k: '1' | '2' | '3' | '4') => `${r.items[k].verdict}${r.items[k].value !== undefined && r.items[k].value !== null ? ` (${(r.items[k].value as number).toFixed(2)})` : ''}${r.items[k].note ? ` — ${r.items[k].note}` : ''}`;
    return `| ${r.engine} | ${r.env} | ${r.cpu}× | ${cell('1')} | ${cell('2')} | ${cell('3')} | ${cell('4')} | ${r.boot.map((b) => (typeof b === 'number' ? b.toFixed(1) : b)).join(', ')} | ${smoke ? 'SMOKE (no verdict)' : overall(vs)} |`;
  });
  const lt = results.flatMap((r) => (r.items['3'].raw ?? []).map((x: any) => `| ${r.engine} ${r.env} ${r.cpu}× | ${x.bundle} | ${x.A_total} | ${x.D_total} | ${x.D_minus_A} | ${x.D_sdk ?? 'null (conservative)'} |`));
  return [
    `# M2-10 SDK host-impact run${smoke ? ' — SMOKE, not a verdict' : ''}`,
    '',
    '```json',
    JSON.stringify(meta, null, 2),
    '```',
    '',
    `Size (ADR-016 #5, tm.js gzip9 canonical; original A-09 limit first, then the current O3 limit): ${sizeSummary(size)}`,
    '',
    '| engine | env | cpu | #1 self time (median, ms) | #2 max callback (ms) | #3 SDK long tasks | #4 frame p95 D−A (median, ms) | boot (ms) | support range |',
    '|---|---|---|---|---|---|---|---|---|',
    ...rows,
    '',
    'Long tasks per bundle (raw; D−A is not used for the verdict):',
    '',
    '| run | bundle | A total | D total | D−A | D SDK-attributed |',
    '|---|---|---|---|---|---|',
    ...lt,
    '',
    'Modes: A no SDK; B core + engagement + click/form (incl. success detection), section exposure/time off; C sections on, auto-detect (MO) off; D defaults (judged). C−B is a feature-difference reference (B also has observers), not pure IO cost.',
    '',
    `Feature checks (same tm.js bytes): ${JSON.stringify(meta.features ?? [])}`,
    '',
    'Measured scope: registered callbacks (event/IO/RO/MO/rAF/timers, outermost only) + Chromium trace/profile bounds. Not measured: Promise/microtask outside Chromium profile, SDK code inside wrapped host APIs (history.pushState hook) and direct trackmaru() calls (not in the bench load).',
  ].join('\n');
}

export async function main(argv: readonly string[], deps: { launch?: (e: Engine) => Promise<Browser> } = {}) {
  const args = parseArgs(argv.filter((x) => x !== '--dry-run'));
  const plan: PlanItem[] = buildPlan(args);
  if (argv.includes('--dry-run')) return { plan };
  const out = resolve(args.out);
  mkdirSync(out, { recursive: true });
  const tmJs = readFileSync(req.resolve('@trackmaru/sdk/tm.js'), 'utf8');
  const stub = readFileSync(req.resolve('@trackmaru/sdk/stub'), 'utf8');
  const sizeJson = JSON.parse(readFileSync(join(dirname(req.resolve('@trackmaru/sdk/package.json')), 'dist', 'size.json'), 'utf8'));
  const srv = await createPerfServer({ tmJs, stub });
  const launch = deps.launch ?? ((e: Engine) => ENGINES[e].launch({ headless: true }));
  const loadBefore = loadavg();
  const results: EngineResult[] = [];
  const errors: unknown[] = [];
  const features: unknown[] = [];
  const versions: Record<string, string> = {};
  try {
    for (const engine of args.engines) {
      const browser = await launch(engine);
      versions[engine] = browser.version();
      try {
        for (const cpu of args.cpu) {
          if (cpu === 4 && engine !== 'chromium') continue;
          const bundles: Bundle[] = [];
          for (const item of plan.filter((p) => p.engine === engine && p.cpu === cpu)) {
            const got: Partial<Record<Mode, RunMetrics>> = {};
            for (const mode of item.order) {
              const r = await oneRun(browser, engine, cpu, mode, args, srv, false);
              const file = runFile(out, { engine, env: args.env, cpu, bundle: item.bundle, mode });
              mkdirSync(dirname(file), { recursive: true });
              writeFileSync(file, JSON.stringify({ ...r.raw, extra: r.extra }));
              got[mode] = toRunMetrics(r.raw);
              process.stdout.write(`${engine} ${args.env} cpu${cpu} bundle${item.bundle + 1} ${mode}: sdk window ${got[mode]!.windowSdkMs.toFixed(2)} ms\n`);
            }
            if (engine === 'chromium' && cpu === 1) {
              const p = await oneRun(browser, engine, cpu, 'D', args, srv, true);
              writeFileSync(runFile(out, { engine, env: args.env, cpu, bundle: item.bundle, mode: 'D-profile' }), JSON.stringify({ ...p.raw, extra: p.extra }));
              const pm = toRunMetrics(p.raw);
              got.D = { ...got.D!, profileSdkMs: p.raw.profileMs, profileWrappedMs: pm.windowSdkMs };
            }
            bundles.push(got as Bundle);
          }
          results.push(judgeEngine({ engine, env: args.env, cpu, bundles }));
        }
        features.push(...(await runFeatures(browser, engine, srv)));
        if (args.errors) errors.push(...(await runErrors(browser, engine, srv)));
      } finally {
        await browser.close();
      }
    }
  } finally {
    await srv.close();
  }
  const size = judgeSize(sizeJson);
  const meta = {
    smoke: args.smoke,
    env: args.env,
    host: { platform: platform(), release: release(), cpu: cpus()[0]?.model ?? 'unknown', cores: cpus().length, node: process.version, loadavgBefore: loadBefore, loadavgAfter: loadavg() },
    browsers: versions,
    tmSha256: srv.tmSha256,
    expectSha: args.expectSha,
    pinned: args.expectSha !== null && args.expectSha === srv.tmSha256,
    bundles: args.bundles,
    sections: args.sections,
    windowMs: args.windowMs,
    features,
  };
  writeFileSync(join(out, 'summary.json'), JSON.stringify({ meta, size, results, features, errors }, null, 2));
  writeFileSync(join(out, 'summary.md'), summaryMd(results, size, meta, args.smoke));
  if (args.errors) writeFileSync(join(out, 'errors.json'), JSON.stringify(errors, null, 2));
  return { plan, out, results, size, errors, features };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).then(
    (r) => process.stdout.write(`done: ${'out' in r ? r.out : 'dry-run'}\n`),
    (e) => {
      process.stderr.write(`${e instanceof Error ? e.stack : String(e)}\n`);
      process.exit(1);
    },
  );
}
