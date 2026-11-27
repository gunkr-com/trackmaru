// Consistency of the SYN-B scenario with itself and with the static site (examples/synthetic/syn-b): every
// selector a step uses exists in the site, expectations have the right shape, hosts are reserved names, POST
// endpoints are the ones the site calls. Runs in the `support` project (no browser).
import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { SYN_B_FORBIDDEN, SYN_B_LATE_MS, SYN_B_POSTS, SYN_B_TZ, SYN_B_VISITORS } from './syn-b.ts';

const site = (f: string) => readFileSync(new URL(`../../examples/synthetic/syn-b/${f}`, import.meta.url), 'utf8');
const APP = 'src/main.jsx'; // the React app (bundled by support/react-fixture.ts)
const SOURCES = () => ['index.html', APP, 'away/index.html'].map(site).join('\n');
const CLICK_KEYS = new Set(['kind', 'label', 'section', 'host', 'scheme', 'dpath', 'ext']);
const FORM_KEYS = new Set(['stage', 'form', 'section']);

test('SYN-B is a real React app: react-dom/client createRoot, hooks; time zone and late delay are the plan values', () => {
  expect(site(APP)).toMatch(/from 'react-dom\/client'/);
  expect(site(APP)).toContain('createRoot(');
  expect(site(APP)).toContain('useEffect(');
  expect(site('index.html')).toContain('<script src="/app.js" defer></script>');
  expect(SYN_B_TZ).toBe('Asia/Seoul');
  expect(SYN_B_LATE_MS).toBe(2000);
  expect(site(APP)).toContain('LATE_MS = 2000');
});

test('every #id a step clicks exists in the site sources', () => {
  const src = SOURCES();
  for (const v of SYN_B_VISITORS)
    for (const s of v.steps)
      if (s.do === 'click') {
        const id = /^#([a-z0-9-]+)$/.exec(s.selector)?.[1];
        expect(id, `${v.id}: selector ${s.selector} must be a plain #id`).toBeTruthy();
        expect(src, `${v.id}: ${s.selector}`).toContain(`id="${id}"`);
      }
});

test('expectation shapes: one consent step first after open, pageview list non-empty, props keys from the contract', () => {
  for (const v of SYN_B_VISITORS) {
    expect(v.steps[0]!.do, v.id).toBe('open');
    expect(v.steps[1]!.do, v.id).toBe('consent');
    expect(v.pageviews.length, v.id).toBeGreaterThan(0);
    expect(v.pageviews[0]![1], v.id).toBe('initial');
    if (v.seenSections) expect(v.seenSections.length, v.id).toBe(v.pageviews.length);
    for (const c of v.clicks) for (const k of Object.keys(c)) expect(CLICK_KEYS.has(k), `${v.id}: click key ${k}`).toBe(true);
    for (const f of v.forms) for (const k of Object.keys(f)) expect(FORM_KEYS.has(k), `${v.id}: form key ${k}`).toBe(true);
    if (v.bfcache) expect(v.pageviews.at(-1)![1]).toBe('bfcache');
    else expect(v.pageviews.some((p) => p[1] === 'bfcache'), v.id).toBe(false);
  }
});

test('outbound hosts and every absolute link in the site use reserved names only', () => {
  for (const v of SYN_B_VISITORS) for (const c of v.clicks) if (c.host) expect(c.host).toMatch(/\.example$/);
  for (const m of SOURCES().matchAll(/https?:\/\/([a-z0-9.-]+)/gi)) expect(m[1], m[0]).toMatch(/\.(example|localhost)$/);
});

test('the site calls exactly the POST endpoints the runner serves', () => {
  const app = site(APP);
  for (const p of Object.keys(SYN_B_POSTS)) expect(app).toContain(`'${p}'`);
  // every POST goes through send('<path>', …), the app's only fetch call site
  expect(app.match(/fetch\(/g)?.length).toBe(1);
  const used = [...app.matchAll(/send\('([^']+)'/g)].map((m) => m[1]).sort();
  expect(used).toEqual(Object.keys(SYN_B_POSTS).sort());
});

test('forbidden sentinels are present in the site (so their absence in bodies means something)', () => {
  const src = SOURCES();
  for (const s of SYN_B_FORBIDDEN) expect(src, s).toContain(s);
});

test('B5 reload + deny: reload step, then a deny step, and nothing expected after it', () => {
  const v = SYN_B_VISITORS.find((x) => x.id.startsWith('B5'))!;
  const kinds = v.steps.map((s) => (s.do === 'consent' ? `consent:${s.choice}` : s.do));
  expect(kinds.indexOf('reload')).toBeGreaterThan(kinds.indexOf('consent:granted'));
  expect(kinds.indexOf('consent:denied')).toBeGreaterThan(kinds.indexOf('reload'));
  expect(kinds.slice(kinds.indexOf('consent:denied') + 1)).toContain('click'); // an interaction after deny must send nothing
  expect(v.pageviews).toEqual([['/b', 'initial'], ['/b', 'reload']]);
  expect(v.finals).toEqual([1, 0]); // the page instance closed by deny sends no final
  expect([v.clicks, v.forms]).toEqual([[], []]);
});

// F-1 plan M (QA W-1): the expected inventory per route comes from the site's routes, independently of the SDK.
test('inventory: one entry per pageview; each route lists exactly the data-tm-section slugs its view renders', () => {
  const app = site(APP);
  const view = (name: string) => app.slice(app.indexOf(`function ${name}(`), app.indexOf('\nfunction ', app.indexOf(`function ${name}(`) + 1));
  const slugs = (name: string) => [...view(name).matchAll(/data-tm-section="([a-z0-9_]+)"/g)].map((m) => m[1]).sort();
  const ROUTE: Record<string, string> = { '/': 'Home', '/a': 'Services', '/b': 'Contact' };
  expect(app).not.toMatch(/function App\([\s\S]*data-tm-section/); // no layout-level section outside the views
  for (const v of SYN_B_VISITORS) {
    if (!v.inventory) continue;
    expect(v.inventory.length, v.id).toBe(v.pageviews.length);
    v.pageviews.forEach(([path], i) => {
      if (v.finals?.[i] === 0) return expect(v.inventory![i], `${v.id} #${i}`).toEqual([]);
      expect([...v.inventory![i]!].sort(), `${v.id} #${i} ${path}`).toEqual(slugs(ROUTE[path]!));
    });
  }
  expect(SYN_B_VISITORS.find((x) => x.id.startsWith('B1'))!.inventory).toEqual([['hero', 'late_offers'], ['services'], ['contact'], ['services']]);
});
