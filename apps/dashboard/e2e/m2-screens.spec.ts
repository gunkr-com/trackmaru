// M2 dashboard screens in real engines (contract-example mocks via page.route; the real-API M2 run comes when the
// backend opens stage M2). axe WCAG A/AA incl. color-contrast, 1280/360 layout, keyboard, no foreign requests.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const example = (p: string): Record<string, unknown> => JSON.parse(readFileSync(require.resolve(`@trackmaru/contracts/examples/${p}`), 'utf8'));

const SITE = '00000000-0000-4000-8000-000000000100';
const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
const Q = 'from=2026-11-20&to=2026-11-20';

type Overrides = Partial<Record<string, unknown>>;

/** Contract examples for every M2 endpoint; overrides by endpoint key (e.g. 'overview', 'pages'). */
async function mockApi(page: Page, over: Overrides = {}) {
  const json = (body: unknown, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });
  const site = `/api/v1/sites/${SITE}`;
  const table: Record<string, () => unknown> = {
    '/api/v1/auth/state': () => ({ setup_required: false, authenticated: true }),
    '/api/v1/auth/me': () => over.me ?? example('admin/Me.json'),
    '/api/v1/sites': () => example('admin/SiteList.json'),
    [site]: () => over.site ?? example('admin/SiteDetail.json'),
    [`${site}/overview`]: () => over.overview ?? example('query/OverviewResponse.json'),
    [`${site}/annotations`]: () => over.annotations ?? example('query/AnnotationsResponse.json'),
    [`${site}/pages`]: () => over.pages ?? example('query/PagesResponse.json'),
    [`${site}/sources`]: () => over.sources ?? example('query/SourcesResponse.json'),
    [`${site}/devices`]: () => over.devices ?? example('query/DevicesResponse.json'),
    [`${site}/goal-metrics`]: () => over.goalMetrics ?? example('query/GoalMetricsResponse.json'),
    [`${site}/data-quality`]: () => over.dataQuality ?? example('query/DataQualityResponse.json'),
    [`${site}/goals`]: () => over.goals ?? example('admin/GoalList.json'),
    [`${site}/path-rules`]: () => example('admin/PathRules.json'),
    [`${site}/internal-ranges`]: () => example('admin/InternalRanges.json'),
    [`${site}/custom-prop-keys`]: () => example('admin/CustomPropKeyList.json'),
    [`${site}/members`]: () => example('admin/MemberList.json'),
    [`${site}/config-history`]: () => example('admin/ConfigHistory.json'),
  };
  await page.route('**/api/v1/**', async (route) => {
    const p = new URL(route.request().url()).pathname;
    if (/\/pages\/[^/]+\/sections$/.test(p)) return route.fulfill(json(over.sections ?? example('query/SectionsResponse.json')));
    if (/\/pages\/[^/]+\/transitions$/.test(p)) return route.fulfill(json(over.transitions ?? example('query/TransitionsResponse.json')));
    const f = table[p];
    return route.fulfill(f ? json(f()) : json({ error: 'not_found' }, 404));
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

const noHorizontalScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

test.describe('M2 screens', () => {
  test('overview M2: compare + annotations + filters, axe clean at 1280 and 360, console clean', async ({ page, baseURL }) => {
    const w = watch(page, baseURL!);
    await mockApi(page);
    await page.goto(`/sites/${SITE}/overview?${Q}&compare=previous&source=`);
    await expect(page.getByRole('region', { name: '이전 기간 (2026-11-19 ~ 2026-11-19)' })).toBeVisible();
    await expect(page.getByRole('region', { name: '변경 표시' }).getByText('Hero copy changed')).toBeVisible();
    await expect(page.getByRole('region', { name: '조회 조건' }).getByText(/유입: 직접 \/ 유입 정보 없음/)).toBeVisible();
    await expect(page.getByRole('navigation', { name: '사이트 메뉴' }).getByRole('link', { name: '데이터 품질' })).toBeVisible();
    expect(await axe(page)).toEqual([]);
    expect(await noHorizontalScroll(page)).toBe(true);
    await page.setViewportSize({ width: 360, height: 800 });
    expect(await noHorizontalScroll(page)).toBe(true);
    expect(await axe(page)).toEqual([]);
    expect(w.foreign).toEqual([]);
    expect(w.errors).toEqual([]);
  });

  test('overview M2: compare toggle by keyboard writes the URL', async ({ page }) => {
    await mockApi(page);
    await page.goto(`/sites/${SITE}/overview?${Q}`);
    const box = page.getByRole('checkbox', { name: '이전 기간과 비교' });
    await box.focus();
    await page.keyboard.press('Space');
    await expect(page).toHaveURL(/compare=previous/);
  });

  test('pages list + detail: axe clean, tables stay inside their own scroller at 360, keyboard reaches the detail link', async ({ page, baseURL }) => {
    const w = watch(page, baseURL!);
    await mockApi(page);
    await page.goto(`/sites/${SITE}/pages?${Q}`);
    await expect(page.getByRole('table', { name: '페이지' })).toBeVisible();
    expect(await axe(page)).toEqual([]);
    await page.setViewportSize({ width: 360, height: 800 });
    expect(await noHorizontalScroll(page)).toBe(true);
    expect(await axe(page)).toEqual([]);
    await page.getByRole('link', { name: '/projects' }).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('table', { name: '섹션' })).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/sites/${SITE}/pages/%2Fprojects\\?${Q}`));
    expect(await noHorizontalScroll(page)).toBe(true);
    expect(await axe(page)).toEqual([]);
    await page.setViewportSize({ width: 1280, height: 900 });
    expect(await axe(page)).toEqual([]);
    expect(w.foreign).toEqual([]);
    expect(w.errors).toEqual([]);
  });

  test('page detail with 50 sections shows the top-50 notice', async ({ page }) => {
    const res = example('query/SectionsResponse.json') as { data: { sections: Array<Record<string, unknown>> } };
    const base = res.data.sections[0]!;
    res.data.sections = Array.from({ length: 50 }, (_, i) => ({ ...base, id: `s${i}` }));
    await mockApi(page, { sections: res });
    await page.goto(`/sites/${SITE}/pages/%2F?${Q}`);
    await expect(page.getByText('inventory 상위 50개 섹션까지 표시합니다. 나머지 섹션은 이 표에 없습니다.')).toBeVisible();
  });

  test('goals + goal editor: axe clean 1280/360, prefix help, no horizontal scroll', async ({ page, baseURL }) => {
    const w = watch(page, baseURL!);
    const goal = example('admin/Goal.json');
    await mockApi(page, { goals: { goals: [goal] } });
    await page.goto(`/sites/${SITE}/goals?${Q}`);
    await expect(page.getByRole('region', { name: 'Resume download click', exact: true })).toBeVisible();
    await expect(page.getByText('다운로드 클릭 · 경로 /files/resume*')).toBeVisible();
    expect(await axe(page)).toEqual([]);
    await page.setViewportSize({ width: 360, height: 800 });
    expect(await noHorizontalScroll(page)).toBe(true);
    expect(await axe(page)).toEqual([]);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.getByRole('link', { name: '목표 만들기' }).first().click();
    await expect(page.getByLabel('이름')).toBeVisible();
    await page.getByLabel('일치 방식').selectOption('prefix');
    await expect(page.getByText(/\/projects는 \/projectsx에도 맞습니다/)).toBeVisible();
    expect(await axe(page)).toEqual([]);
    await page.setViewportSize({ width: 360, height: 800 });
    expect(await noHorizontalScroll(page)).toBe(true);
    expect(await axe(page)).toEqual([]);
    expect(w.foreign).toEqual([]);
    expect(w.errors).toEqual([]);
  });

  test('annotation text with HTML stays text in a real engine (privacy O-A4)', async ({ page }) => {
    const res = example('query/AnnotationsResponse.json') as { data: { annotations: Array<{ text: string }> } };
    res.data.annotations[0]!.text = '<img src=x onerror="window.__tmXss=1">';
    await mockApi(page, { annotations: res });
    await page.goto(`/sites/${SITE}/overview?${Q}`);
    await expect(page.getByRole('region', { name: '변경 표시' }).getByText('<img src=x onerror="window.__tmXss=1">')).toBeVisible();
    expect(await page.evaluate(() => (window as unknown as { __tmXss?: number }).__tmXss)).toBeUndefined();
    expect(await page.locator('img[src="x"]').count()).toBe(0);
  });

  test('sources & devices: axe clean 1280/360, row filter writes source="" to the URL, no foreign requests', async ({ page, baseURL }) => {
    const w = watch(page, baseURL!);
    await mockApi(page);
    await page.goto(`/sites/${SITE}/sources?${Q}`);
    await expect(page.getByRole('table', { name: '유입 호스트' })).toBeVisible();
    await expect(page.getByRole('table', { name: '기기 유형' })).toBeVisible();
    expect(await axe(page)).toEqual([]);
    await page.setViewportSize({ width: 360, height: 800 });
    expect(await noHorizontalScroll(page)).toBe(true);
    expect(await axe(page)).toEqual([]);
    await page.getByRole('button', { name: '직접 / 유입 정보 없음으로 필터' }).click();
    await expect(page).toHaveURL(new RegExp(`${Q}&source=$`));
    expect(w.foreign).toEqual([]);
    expect(w.errors).toEqual([]);
  });

  test('data quality: axe clean 1280/360, observation notice, no horizontal scroll', async ({ page, baseURL }) => {
    const w = watch(page, baseURL!);
    await mockApi(page);
    await page.goto(`/sites/${SITE}/quality?${Q}`);
    await expect(page.getByRole('table', { name: '거부 사유' })).toBeVisible();
    await expect(page.getByText(/동의하지 않은 방문은 관측할 수 없습니다/)).toBeVisible();
    expect(await axe(page)).toEqual([]);
    await page.setViewportSize({ width: 360, height: 800 });
    expect(await noHorizontalScroll(page)).toBe(true);
    expect(await axe(page)).toEqual([]);
    expect(w.foreign).toEqual([]);
    expect(w.errors).toEqual([]);
  });

  test('settings (owner): all sections, axe clean 1280/360, key rotation confirm step, no horizontal scroll', async ({ page, baseURL }) => {
    const w = watch(page, baseURL!);
    await mockApi(page);
    await page.goto(`/sites/${SITE}/settings`);
    await expect(page.getByLabel('사이트 이름')).toHaveValue('Synthetic A');
    await expect(page.getByRole('table', { name: '설정 이력' })).toBeVisible();
    await expect(page.getByRole('table', { name: '구성원' })).toBeVisible();
    expect(await axe(page)).toEqual([]);
    await page.getByRole('button', { name: '키 교체' }).click();
    await expect(page.getByText(/이전 키는 바로 폐기되어/)).toBeVisible();
    expect(await axe(page)).toEqual([]);
    await page.setViewportSize({ width: 360, height: 800 });
    expect(await noHorizontalScroll(page)).toBe(true);
    expect(await axe(page)).toEqual([]);
    expect(w.foreign).toEqual([]);
    expect(w.errors).toEqual([]);
  });

  test('settings (viewer): read-only, owner-only sections hidden and never requested', async ({ page }) => {
    const me = example('admin/Me.json') as { memberships: Array<{ role: string }> };
    me.memberships[0]!.role = 'viewer';
    const requested: string[] = [];
    page.on('request', (r) => requested.push(new URL(r.url()).pathname));
    await mockApi(page, { me });
    await page.goto(`/sites/${SITE}/settings`);
    await expect(page.getByText('1. 정규화 /order/:id')).toBeVisible();
    await expect(page.getByText('구성원·내부 IP 대역·설정 이력은 owner만 볼 수 있습니다.')).toBeVisible();
    expect(await page.getByRole('heading', { name: '구성원' }).count()).toBe(0);
    expect(requested.filter((p) => /\/(members|internal-ranges|config-history)$/.test(p))).toEqual([]);
    expect(await axe(page)).toEqual([]);
  });
});

// DSH-M2-OVF01: an 80-character unbroken goal name (GoalCreate maxLength 80) wraps inside its card at 360 px.
test('goals: 80-character unbroken goal name stays inside 360 px (card title, edit link)', async ({ page }) => {
  const goal = example('admin/Goal.json') as { goal_id: string; name: string };
  const gm = example('query/GoalMetricsResponse.json') as { data: { goals: Array<{ goal_id: string; name: string }> } };
  const long = 'G'.repeat(80);
  goal.name = long;
  for (const g of gm.data.goals) if (g.goal_id === goal.goal_id) g.name = long;
  gm.data.goals[0]!.name = long;
  await mockApi(page, { goals: { goals: [goal] }, goalMetrics: gm });
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto(`/sites/${SITE}/goals?${Q}`);
  await expect(page.getByRole('heading', { name: long }).first()).toBeVisible();
  expect(await page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth])).toEqual([360, 360]);
  const box = await page.getByRole('heading', { name: long }).first().boundingBox();
  expect(box!.x + box!.width).toBeLessThanOrEqual(360);
  expect(await axe(page)).toEqual([]);
});

// DSH-M2-OVF02: top bar filter badges carry collected strings (source host ≤ 253, path_group ≤ 64, unbroken) and must
// wrap inside 360 px instead of widening the page.
test.describe('top bar filter badges at 360 px', () => {
  const SRC = `${'s'.repeat(240)}.example.com`.slice(0, 253);
  const GROUP = 'g'.repeat(64);
  const width = (page: Page) => page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
  for (const [name, query, loaded] of [
    ['source 253 + path_group 64 (overview)', `/overview?${Q}&source=${SRC}&path_group=${GROUP}`, { role: 'region', name: /세션 기준/ }],
    ['source 253 + path_group 64 (pages)', `/pages?${Q}&source=${SRC}&path_group=${GROUP}`, { role: 'table', name: '페이지' }],
    ['path_group 64 alone (overview)', `/overview?${Q}&path_group=${GROUP}`, { role: 'region', name: /세션 기준/ }],
  ] as const) {
    test(name, async ({ page }) => {
      await mockApi(page);
      await page.setViewportSize({ width: 360, height: 800 });
      await page.goto(`/sites/${SITE}${query}`);
      // Measure after the screen's data has rendered (WebKit settled late in QA r2).
      await expect(page.getByRole(loaded.role, { name: loaded.name }).first()).toBeVisible();
      const bar = page.getByRole('region', { name: '조회 조건' });
      await expect(bar.getByRole('button', { name: '필터 해제' })).toBeVisible();
      await expect(bar.getByText(new RegExp(GROUP))).toBeVisible();
      expect(await width(page)).toEqual([360, 360]);
      const badges = bar.locator('.filters .badge');
      for (let i = 0; i < (await badges.count()); i++) {
        const b = await badges.nth(i).boundingBox();
        expect(b!.x + b!.width).toBeLessThanOrEqual(360);
      }
    });
  }
});
