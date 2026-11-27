// M1 dashboard in real engines: axe (WCAG A/AA incl. color-contrast), layout at 1280/360, keyboard, reduced
// motion, no third-party requests, no console errors, and contrast regressions R-01..R-03 (dashboard-test-plan §7).
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const example = (p: string): unknown => JSON.parse(readFileSync(require.resolve(`@trackmaru/contracts/examples/${p}`), 'utf8'));

const SITE = '00000000-0000-4000-8000-000000000100';
const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
const OVERVIEW = `/sites/${SITE}/overview?from=2026-11-20&to=2026-11-20`;

type Mock = { authenticated?: boolean; setup?: boolean; overview?: unknown; siteList?: unknown; siteDetail?: unknown };

async function mockApi(page: Page, opts: Mock = {}) {
  const json = (body: unknown, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });
  await page.route('**/api/v1/**', async (route) => {
    const url = new URL(route.request().url());
    const p = url.pathname;
    if (p === '/api/v1/auth/state') return route.fulfill(json({ setup_required: opts.setup ?? false, authenticated: opts.authenticated ?? true }));
    if (p === '/api/v1/auth/me') return route.fulfill(json(example('admin/Me.json')));
    if (p === '/api/v1/sites') return route.fulfill(json(opts.siteList ?? example('admin/SiteList.json')));
    if (p === `/api/v1/sites/${SITE}`) return route.fulfill(json(opts.siteDetail ?? example('admin/SiteDetail.json')));
    if (p === `/api/v1/sites/${SITE}/install-status`) return route.fulfill(json(example('admin/InstallStatus.json')));
    if (p === `/api/v1/sites/${SITE}/overview`) return route.fulfill(json(opts.overview ?? example('query/OverviewResponse.m1.json')));
    return route.fulfill(json({ error: 'not_found' }, 404));
  });
}

function watch(page: Page, baseURL: string) {
  const foreign: string[] = [];
  const errors: string[] = [];
  page.on('request', (r) => {
    if (!r.url().startsWith(baseURL) && !r.url().startsWith('data:')) foreign.push(r.url());
  });
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(String(e)));
  return { foreign, errors };
}

async function axe(page: Page) {
  const r = await new AxeBuilder({ page }).withTags(WCAG).analyze();
  return r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`);
}

async function noHorizontalScroll(page: Page) {
  return page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
}

const rgb = (hex: string) => {
  const n = parseInt(hex.slice(1), 16);
  return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
};


type Ratio = { num: number; den: number; den_type: string; low_sample: boolean; rate: number | null };
type Overview = {
  meta: { provisional: boolean };
  data: {
    session_basis: { sessions: number; visitors: number; bounce: Ratio; single_page: Ratio; session_span_ms_median: number | null };
    event_basis: { pageviews: number };
    series: Array<{ date: string; sessions: number; visitors: number; pageviews: number }>;
  };
};
/** FX-02-like day: no session start (den 0), one pageview; pageviews 0 too → empty state. */
function noSessionOverview(pageviews: number): Overview {
  const res = example('query/OverviewResponse.m1.json') as Overview;
  const sb = res.data.session_basis;
  const den0 = (): Ratio => ({ num: 0, den: 0, den_type: 'session', low_sample: true, rate: null });
  sb.sessions = 0;
  sb.visitors = 0;
  sb.bounce = den0();
  sb.single_page = den0();
  sb.session_span_ms_median = null;
  res.data.event_basis.pageviews = pageviews;
  res.data.series = [{ date: '2026-11-20', sessions: 0, visitors: 0, pageviews }];
  return res;
}
const XSS = '<img src=x onerror="window.__tmXss=1">';

test.describe('M1 screens', () => {
  test('login: axe clean, labels, no foreign requests', async ({ page, baseURL }) => {
    const w = watch(page, baseURL!);
    await mockApi(page, { authenticated: false });
    await page.goto('/');
    await expect(page.getByRole('heading', { name: '로그인' })).toBeVisible();
    expect(await axe(page)).toEqual([]);
    expect(w.foreign).toEqual([]);
    expect(w.errors).toEqual([]);
  });

  test('setup: axe clean', async ({ page }) => {
    await mockApi(page, { authenticated: false, setup: true });
    await page.goto('/');
    await expect(page.getByRole('heading', { name: '최초 관리자 만들기' })).toBeVisible();
    expect(await axe(page)).toEqual([]);
  });

  test('sites: axe clean at 1280', async ({ page }) => {
    await mockApi(page);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/sites');
    await expect(page.getByRole('heading', { name: '사이트', exact: true })).toBeVisible();
    expect(await axe(page)).toEqual([]);
    expect(await noHorizontalScroll(page)).toBe(true);
  });

  test('install: real SDK stub artifact verbatim + CSP hash, axe clean, no horizontal scroll at 1280/360', async ({ page, baseURL }) => {
    const stub = JSON.parse(readFileSync(require.resolve('@trackmaru/sdk/stub.json'), 'utf8')) as { code: string; integrity: string };
    await mockApi(page);
    await page.goto(`/sites/${SITE}/install`);
    await expect(page.getByRole('heading', { name: '설치' })).toBeVisible();
    await expect(page.getByText(/SDK stub 빌드 산출물을 찾지 못했습니다/)).toHaveCount(0);
    const snippet = (await page.getByLabel('설치 스니펫').textContent()) ?? '';
    expect(snippet).toContain(`data-api="${baseURL}">${stub.code}</script>`);
    await expect(page.getByText(`'${stub.integrity}'`).first()).toBeVisible();
    expect(await axe(page)).toEqual([]);
    expect(await noHorizontalScroll(page)).toBe(true);
    await page.setViewportSize({ width: 360, height: 800 });
    expect(await noHorizontalScroll(page)).toBe(true);
  });

  test('overview 1280: axe clean, no horizontal scroll, M1 values, console clean', async ({ page, baseURL }) => {
    const w = watch(page, baseURL!);
    await mockApi(page);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(OVERVIEW);
    await expect(page.getByRole('heading', { name: '세션 기준 (시작일)' })).toBeVisible();
    await expect(page.getByRole('group', { name: '이탈 세션 비율 (세션 기준)' })).toContainText('1/3 (33.3%)');
    expect(await axe(page)).toEqual([]);
    expect(await noHorizontalScroll(page)).toBe(true);
    expect(w.foreign).toEqual([]);
    expect(w.errors).toEqual([]);
  });

  test('overview 360 (mobile): no page horizontal scroll, drawer by keyboard, axe clean', async ({ page, browserName }) => {
    await mockApi(page);
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto(OVERVIEW);
    await expect(page.getByRole('heading', { name: '세션 기준 (시작일)' })).toBeVisible();
    expect(await noHorizontalScroll(page)).toBe(true);
    const toggle = page.getByRole('button', { name: '메뉴' });
    await expect(toggle).toBeVisible();
    await expect(page.getByRole('link', { name: '개요' })).toBeHidden();
    await toggle.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('link', { name: '개요' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('link', { name: '개요' })).toBeHidden();
    await expect(toggle).toBeFocused();
    expect(await axe(page)).toEqual([]);
    expect(browserName).toBeTruthy();
  });

  test('keyboard: skip link first, visible focus ring ≥ 2px', async ({ page, browserName }) => {
    await mockApi(page);
    await page.goto(OVERVIEW);
    await expect(page.getByRole('heading', { name: '세션 기준 (시작일)' })).toBeVisible();
    // WebKit on macOS moves Tab only between form fields; Option+Tab reaches links/buttons (V-10).
    await page.keyboard.press(browserName === 'webkit' ? 'Alt+Tab' : 'Tab');
    const skip = page.getByRole('link', { name: '본문으로 건너뛰기' });
    await expect(skip).toBeFocused();
    const outline = await skip.evaluate((el) => {
      const cs = getComputedStyle(el);
      return { style: cs.outlineStyle, width: parseFloat(cs.outlineWidth) };
    });
    expect(outline.style).not.toBe('none');
    expect(outline.width).toBeGreaterThanOrEqual(2);
  });

  test('reduced motion removes transitions', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await mockApi(page);
    await page.goto(OVERVIEW);
    const btn = page.getByRole('button', { name: '기간 적용' });
    await expect(btn).toBeVisible();
    const d = await btn.evaluate((el) => getComputedStyle(el).transitionDuration);
    expect(d.split(',').every((x) => parseFloat(x) === 0)).toBe(true);
  });

  test('contrast regressions R-01..R-03 (computed colours)', async ({ page }) => {
    await mockApi(page);
    await page.goto(OVERVIEW);
    await expect(page.getByRole('heading', { name: '세션 기준 (시작일)' })).toBeVisible();
    const r = await page.evaluate(() => {
      const textColors = new Set<string>();
      for (const el of Array.from(document.querySelectorAll('body *'))) {
        const own = Array.from(el.childNodes).some((n) => n.nodeType === 3 && n.textContent!.trim());
        if (own) textColors.add(getComputedStyle(el).color);
      }
      const inputs = Array.from(document.querySelectorAll('input, select, textarea')).map((el) => getComputedStyle(el).borderTopColor);
      return { textColors: [...textColors], inputs };
    });
    // R-01: accent #087F8C is never used as text colour (links/accents use #066870)
    expect(r.textColors).not.toContain(rgb('#087F8C'));
    // R-02: control identifying border is #7B8794
    expect(r.inputs.length).toBeGreaterThan(0);
    for (const c of r.inputs) expect(c).toBe(rgb('#7B8794'));
    // R-03: #8F99A6 is never a text colour
    expect(r.textColors).not.toContain(rgb('#8F99A6'));
  });

  // DSH-m06: states that were only covered in jsdom, now in real engines.
  test('overview 360: table view stays inside its own scroller, no page horizontal scroll, axe clean', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await mockApi(page);
    await page.goto(OVERVIEW);
    await page.getByRole('button', { name: '표로 보기' }).first().click();
    const region = page.getByRole('region', { name: '일별 세션 (시작일) 표' });
    await expect(region.getByRole('row', { name: /2026-11-20/ })).toBeVisible();
    expect(await noHorizontalScroll(page)).toBe(true);
    const box = await region.boundingBox();
    expect(box!.x + box!.width).toBeLessThanOrEqual(360);
    expect(await axe(page)).toEqual([]);
  });

  test('sites 360: 5-column table and create form fit; no page horizontal scroll; axe clean', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await mockApi(page);
    await page.goto('/sites');
    await expect(page.getByRole('table', { name: '사이트' })).toBeVisible();
    await expect(page.getByRole('button', { name: '사이트 만들기' })).toBeVisible();
    expect(await noHorizontalScroll(page)).toBe(true);
    const form = await page.getByRole('button', { name: '사이트 만들기' }).boundingBox();
    expect(form!.x + form!.width).toBeLessThanOrEqual(360);
    expect(await axe(page)).toEqual([]);
  });

  test('den 0 → — with "해당 기간 분모 없음", provisional banner, axe clean', async ({ page }) => {
    const res = noSessionOverview(1);
    res.meta.provisional = true;
    await mockApi(page, { overview: res });
    await page.goto(OVERVIEW);
    await expect(page.getByText('최근 기간은 세션이 끝나지 않아 바뀔 수 있습니다.')).toBeVisible();
    const session = page.getByRole('region', { name: /세션 기준/ });
    await expect(session.getByText('해당 기간 분모 없음')).toHaveCount(2);
    await expect(session.getByRole('group', { name: '이탈 세션 비율 (세션 기준)' })).toContainText('—');
    expect(await session.textContent()).not.toMatch(/%/);
    expect(await axe(page)).toEqual([]);
  });

  test('empty range → empty state; the install link is reachable by keyboard and opens install', async ({ page, browserName }) => {
    await mockApi(page, { overview: noSessionOverview(0) });
    await page.goto(OVERVIEW);
    await expect(page.getByText('이 기간에 수집된 데이터가 없습니다.')).toBeVisible();
    expect(await axe(page)).toEqual([]);
    const link = page.getByRole('link', { name: '설치 화면에서 수신 확인' });
    await link.focus();
    await expect(link).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { name: '설치' })).toBeVisible();
    expect(new URL(page.url()).pathname).toBe(`/sites/${SITE}/install`);
    expect(browserName).toBeTruthy();
  });

  test('a site name with HTML stays text in the list and the top bar (no element, no script run)', async ({ page }) => {
    const list = example('admin/SiteList.json') as { sites: Array<{ name: string }> };
    list.sites[0]!.name = XSS;
    const detail = example('admin/SiteDetail.json') as { name: string };
    detail.name = XSS;
    await mockApi(page, { siteList: list, siteDetail: detail });
    await page.goto('/sites');
    await expect(page.getByRole('link', { name: XSS, exact: true })).toBeVisible();
    await page.goto(`/sites/${SITE}/install`);
    await expect(page.getByRole('region', { name: '조회 조건' }).getByText(XSS)).toBeVisible();
    expect(await page.evaluate(() => (window as unknown as { __tmXss?: number }).__tmXss)).toBeUndefined();
    expect(await page.locator('img[src="x"]').count()).toBe(0);
  });
});
