// Korean/English locale and analysis visuals in real engines (2026-11-16 request). Contract-example mocks via
// page.route; no backend. Covers: locale toggle → <html lang>, remembered across reload and navigation, back to Korean;
// traffic chart series selector by keyboard, visible value labels, chart/table switch; small-sample (n=1) rate bars;
// 360 px layout without page scroll; axe WCAG A/AA (incl. contrast) in English.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { DataQualityResponse, OverviewResponse } from '@trackmaru/contracts/query';

const require = createRequire(import.meta.url);
const example = <T = unknown>(p: string): T => JSON.parse(readFileSync(require.resolve(`@trackmaru/contracts/examples/${p}`), 'utf8')) as T;

const SITE = '00000000-0000-4000-8000-000000000100';
const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
const OVERVIEW = `/sites/${SITE}/overview?from=2026-11-20&to=2026-11-20`;

async function mockApi(page: Page, over: Record<string, unknown> = {}) {
  const json = (body: unknown, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });
  const site = `/api/v1/sites/${SITE}`;
  const table: Record<string, () => unknown> = {
    '/api/v1/auth/state': () => over.authState ?? { setup_required: false, authenticated: true },
    '/api/v1/auth/me': () => example('admin/Me.json'),
    '/api/v1/sites': () => example('admin/SiteList.json'),
    [site]: () => example('admin/SiteDetail.json'),
    [`${site}/overview`]: () => over.overview ?? example('query/OverviewResponse.json'),
    [`${site}/annotations`]: () => example('query/AnnotationsResponse.json'),
    [`${site}/pages`]: () => over.pages ?? example('query/PagesResponse.mixed.json'),
    [`${site}/sources`]: () => example('query/SourcesResponse.json'),
    [`${site}/devices`]: () => example('query/DevicesResponse.json'),
    [`${site}/goal-metrics`]: () => example('query/GoalMetricsResponse.json'),
    [`${site}/data-quality`]: () => over.dataQuality ?? example('query/DataQualityResponse.json'),
    [`${site}/goals`]: () => example('admin/GoalList.json'),
  };
  await page.route('**/api/v1/**', async (route) => {
    const p = new URL(route.request().url()).pathname;
    if (/\/pages\/[^/]+\/sections$/.test(p)) return route.fulfill(json(example('query/SectionsResponse.json')));
    if (/\/pages\/[^/]+\/transitions$/.test(p)) return route.fulfill(json(example('query/TransitionsResponse.json')));
    const f = table[p];
    return route.fulfill(f ? json(f()) : json({ error: 'not_found' }, 404));
  });
}

async function axe(page: Page) {
  const r = await new AxeBuilder({ page }).withTags(WCAG).analyze();
  return r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`);
}

const noHorizontalScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

/** A week of daily buckets with a zero day, for a chart with several bars and readable value labels. */
function weekOverview() {
  const res = example<OverviewResponse>('query/OverviewResponse.json');
  res.meta.from = '2026-11-14';
  res.meta.to = '2026-11-20';
  res.data.series = [3, 1, 0, 5, 2, 4, 3].map((s, i) => ({ date: `2026-11-${14 + i}`, sessions: s, visitors: Math.min(s, 2), pageviews: s * 2 }));
  return res;
}

test.describe('locale', () => {
  test('Korean by default; English toggle sets lang, survives reload and navigation; back to Korean', async ({ page }) => {
    await mockApi(page);
    await page.goto(OVERVIEW);
    await expect(page.getByRole('heading', { name: '개요', level: 1 })).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('lang', 'ko');

    await page.getByRole('button', { name: 'English' }).click();
    await expect(page.getByRole('heading', { name: 'Overview', level: 1 })).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(page.getByRole('region', { name: 'Traffic trend' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Query conditions' }).getByText('Bots and internal traffic excluded')).toBeVisible();

    await page.reload();
    await expect(page.getByRole('heading', { name: 'Overview', level: 1 })).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');

    await page.getByRole('navigation', { name: 'Site menu' }).getByRole('link', { name: 'Pages' }).click();
    await expect(page.getByRole('columnheader', { name: 'Pageviews (P)' })).toBeVisible();
    // Server data stays verbatim (paths are not translated).
    await expect(page.getByRole('link', { name: '/pricing' }).first()).toBeVisible();

    await page.getByRole('button', { name: '한국어' }).click();
    await expect(page.getByRole('columnheader', { name: '페이지뷰 (P)' })).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('lang', 'ko');
  });

  test('the switch is available before sign-in and is remembered', async ({ page }) => {
    await mockApi(page, { authState: { setup_required: false, authenticated: false } });
    await page.goto('/login');
    const en = page.getByRole('button', { name: 'English' });
    await expect(en).toBeVisible();
    await en.click();
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(page.getByRole('button', { name: 'English' })).toHaveAttribute('aria-pressed', 'true');
  });
});

test.describe('analysis visuals', () => {
  test('traffic chart: keyboard series selector, visible values, chart/table switch with exact values', async ({ page }) => {
    await mockApi(page, { overview: weekOverview() });
    await page.goto(`/sites/${SITE}/overview?from=2026-11-14&to=2026-11-20`);
    const card = page.getByRole('region', { name: '트래픽 추이' });
    await expect(card.getByRole('img', { name: /일별 세션 \(시작일\)/ })).toBeVisible();
    await expect(card.locator('.tc-value')).toHaveText(['3', '1', '0', '5', '2', '4', '3']);
    await expect(card.locator('rect.chart-zero')).toHaveCount(1);

    await card.getByRole('radio', { name: '세션' }).focus();
    await page.keyboard.press('ArrowRight');
    await expect(card.getByRole('radio', { name: '방문자' })).toBeChecked();
    await expect(card.getByRole('img', { name: /일별 방문자/ })).toBeVisible();
    await page.keyboard.press('ArrowRight');
    await expect(card.getByRole('img', { name: /일별 페이지뷰/ })).toBeVisible();
    await expect(card.locator('.tc-value')).toHaveText(['6', '2', '0', '10', '4', '8', '6']);

    await card.getByRole('button', { name: '표로 보기' }).click();
    const table = card.getByRole('region', { name: '일별 페이지뷰 (발생일) 표' });
    await expect(table.getByRole('row', { name: /2026-11-17 10/ })).toBeVisible();
    await card.getByRole('button', { name: '차트로 보기' }).click();
    await expect(card.getByRole('img')).toBeVisible();
  });

  test('n = 1: 1/1 (100.0%) is shown with "Small sample" and a hatched bar with n=1; points to check say so (English)', async ({ page }) => {
    const res = example<OverviewResponse>('query/OverviewResponse.json');
    res.meta.provisional = true;
    res.data.session_basis.sessions = 1;
    res.data.session_basis.visitors = 1;
    res.data.session_basis.bounce = { num: 1, den: 1, den_type: 'session', low_sample: true, rate: 1 };
    res.data.event_basis.pageviews = 1;
    res.data.series = [{ date: '2026-11-20', sessions: 1, visitors: 1, pageviews: 1 }];
    await mockApi(page, { overview: res });
    await page.addInitScript(() => window.localStorage.setItem('trackmaru.locale', 'en'));
    await page.goto(OVERVIEW);
    const current = page.getByRole('region', { name: /Session basis/ });
    const bounce = current.getByRole('group', { name: 'Bounced sessions (per session)' });
    await expect(bounce).toContainText('1/1 (100.0%)');
    await expect(bounce).toContainText('Small sample');
    await expect(bounce.locator('.rate-bar-low')).toBeVisible();
    await expect(bounce.getByText('n=1')).toBeVisible();
    await expect(page.getByRole('region', { name: 'Points to check' })).toContainText('Small sample: 1 session in this period.');
    // One bucket: one bar, value and date visible; the axis keeps its 0–5 floor.
    const card = page.getByRole('region', { name: 'Traffic trend' });
    await expect(card.locator('rect[data-value]')).toHaveCount(1);
    await expect(card.locator('.tc-ytick')).toHaveText(['5', '0']);
    expect(await axe(page)).toEqual([]);
  });

  test('English 360 px: overview, pages and quality fit without page scroll; axe clean', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    const dq = example<DataQualityResponse>('query/DataQualityResponse.json');
    dq.data.internal_events = 27;
    dq.data.orphan_events = 1;
    await mockApi(page, { overview: weekOverview(), dataQuality: dq });
    await page.addInitScript(() => window.localStorage.setItem('trackmaru.locale', 'en'));

    await page.goto(`/sites/${SITE}/overview?from=2026-11-14&to=2026-11-20`);
    await expect(page.getByRole('region', { name: 'Traffic trend' })).toBeVisible();
    expect(await noHorizontalScroll(page)).toBe(true);
    expect(await axe(page)).toEqual([]);

    await page.goto(`/sites/${SITE}/pages?from=2026-11-20&to=2026-11-20`);
    await expect(page.getByRole('columnheader', { name: 'Pageviews (P)' })).toBeVisible();
    expect(await noHorizontalScroll(page)).toBe(true);
    expect(await axe(page)).toEqual([]);

    await page.goto(`/sites/${SITE}/quality?from=2026-11-20&to=2026-11-20`);
    const box = page.getByRole('region', { name: 'Points to check' });
    await expect(box).toContainText('27 internal traffic events');
    await expect(box).toContainText('1 event not attached to a session.');
    expect(await noHorizontalScroll(page)).toBe(true);
    expect(await axe(page)).toEqual([]);
  });

  test('mobile Overview keeps period controls and preserves the filter draft across disclosure and locale changes', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await mockApi(page);
    await page.addInitScript(() => window.localStorage.setItem('trackmaru.locale', 'en'));
    await page.goto(`${OVERVIEW}&path_group=blog`);
    const button = page.getByRole('button', { name: 'Filters', exact: true });
    await expect(button).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByRole('form', { name: 'Filters' })).toBeHidden();
    await expect(page.getByRole('form', { name: 'Period' })).toBeVisible();
    await expect(page.getByText('Path group: blog')).toBeVisible();
    await button.focus();
    await page.keyboard.press('Enter');
    const group = page.getByRole('textbox', { name: 'Path group' });
    await expect(group).toHaveValue('blog');
    await group.fill('draft');
    await button.click();
    await expect(group).toBeHidden();

    await page.getByRole('button', { name: 'Menu', exact: true }).click();
    await page.getByRole('button', { name: '한국어' }).click();
    await page.getByRole('button', { name: '메뉴', exact: true }).click();
    await page.getByRole('button', { name: '필터', exact: true }).click();
    await expect(page.getByRole('textbox', { name: '경로 그룹' })).toHaveValue('draft');
    await expect(page.getByText('경로 그룹: blog')).toBeVisible();
    await page.setViewportSize({ width: 1280, height: 900 });
    await expect(page.getByRole('button', { name: '필터', exact: true })).toBeHidden();
    await expect(page.getByRole('form', { name: '필터' })).toBeVisible();
  });

  test('desktop: overview traffic and points to check side by side; ranking bars on sources', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await mockApi(page, { overview: weekOverview() });
    await page.goto(`/sites/${SITE}/overview?from=2026-11-14&to=2026-11-20`);
    const traffic = await page.getByRole('region', { name: '트래픽 추이' }).boundingBox();
    const points = await page.getByRole('region', { name: '확인할 점' }).boundingBox();
    expect(points!.x).toBeGreaterThan(traffic!.x + traffic!.width - 1);
    await page.goto(`/sites/${SITE}/sources?from=2026-11-20&to=2026-11-20`);
    await expect(page.getByRole('table', { name: '유입 호스트' }).locator('.rank-bar').first()).toBeVisible();
    expect(await axe(page)).toEqual([]);
  });
});
