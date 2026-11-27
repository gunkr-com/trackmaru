// M3 settings flows in real engines (contract-example mocks via page.route; the real-API run follows once backend
// M3-01~04/07 and query M3-09 are implemented). Retention, export download, visitor deletion, site deletion,
// viewer hiding. axe WCAG A/AA incl. color-contrast at 1280/360, no horizontal scroll, no foreign request, and the
// visitor ID never appears in the URL, console or browser storage.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type Request } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const example = (p: string): Record<string, unknown> => JSON.parse(readFileSync(require.resolve(`@trackmaru/contracts/examples/${p}`), 'utf8'));

const SITE = '00000000-0000-4000-8000-000000000100';
const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
const ANON = '3f2a6b1c-9d4e-4a7b-8c5d-0e1f2a3b4c5d';
const EVENTS_FILE = 'trackmaru-events-2026-11-14-2026-11-20.jsonl';
const EVENTS_BODY = '{"format":"trackmaru-events"}\n';

type Mock = { me?: unknown; deleted: boolean; exportStatus?: number; calls: Request[] };

async function mockApi(page: Page, over: Partial<Mock> = {}): Promise<Mock> {
  const state: Mock = { deleted: false, calls: [], ...over };
  const json = (body: unknown, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });
  const site = `/api/v1/sites/${SITE}`;
  const table: Record<string, () => unknown> = {
    '/api/v1/auth/state': () => ({ setup_required: false, authenticated: true }),
    '/api/v1/auth/me': () => state.me ?? example('admin/Me.json'),
    '/api/v1/sites': () => (state.deleted ? { sites: [] } : example('admin/SiteList.json')),
    [site]: () => example('admin/SiteDetail.json'),
    [`${site}/overview`]: () => example('query/OverviewResponse.json'),
    [`${site}/annotations`]: () => example('query/AnnotationsResponse.json'),
    [`${site}/path-rules`]: () => example('admin/PathRules.json'),
    [`${site}/internal-ranges`]: () => example('admin/InternalRanges.json'),
    [`${site}/custom-prop-keys`]: () => example('admin/CustomPropKeyList.json'),
    [`${site}/members`]: () => example('admin/MemberList.json'),
    [`${site}/config-history`]: () => example('admin/ConfigHistory.json'),
  };
  await page.route('**/api/v1/**', async (route) => {
    const req = route.request();
    const p = new URL(req.url()).pathname;
    state.calls.push(req);
    if (p === `${site}/export`) {
      if (state.exportStatus) return route.fulfill(json({ error: 'unavailable' }, state.exportStatus));
      if (new URL(req.url()).searchParams.get('kind') === 'query_csv') {
        // A server-chosen name that carries the page path: the UI must not use it (safe ASCII pattern only).
        return route.fulfill({
          status: 200,
          contentType: 'text/csv; charset=utf-8',
          headers: { 'Content-Disposition': 'attachment; filename="sections-order-id.csv"' },
          body: 'section_id,views\nhero,1\n',
        });
      }
      return route.fulfill({
        status: 200,
        contentType: 'application/x-ndjson',
        headers: { 'Content-Disposition': `attachment; filename="${EVENTS_FILE}"` },
        body: EVENTS_BODY,
      });
    }
    if (p === `${site}/visitor-deletions` && req.method() === 'POST') return route.fulfill(json({ ledger_seq: 5 }, 202));
    if (p === site && req.method() === 'DELETE') {
      state.deleted = true;
      return route.fulfill(json({ ledger_seq: 6 }, 202));
    }
    if (p === site && req.method() === 'PATCH') return route.fulfill(json(example('admin/SiteDetail.json')));
    const f = table[p];
    return route.fulfill(f ? json(f()) : json({ error: 'not_found' }, 404));
  });
  return state;
}

function watch(page: Page, baseURL: string) {
  const foreign: string[] = [];
  const errors: string[] = [];
  const consoleText: string[] = [];
  page.on('request', (r) => {
    if (!r.url().startsWith(baseURL) && !r.url().startsWith('data:') && !r.url().startsWith('blob:')) foreign.push(r.url());
  });
  page.on('console', (m) => {
    consoleText.push(m.text());
    if (m.type() === 'error') errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(String(e)));
  return { foreign, errors, consoleText };
}

async function axe(page: Page) {
  // Contrast is judged on the settled screen: a button that just left its disabled (pending) state is still running
  // its 150 ms background transition while the text colour has already switched (mock run 25, Chromium).
  await expect.poll(() => page.evaluate(() => document.getAnimations().length)).toBe(0);
  const r = await new AxeBuilder({ page }).withTags(WCAG).analyze();
  return r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`);
}

const noHorizontalScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

test.use({ timezoneId: 'America/Los_Angeles' });

test.describe('M3 settings', () => {
  test.beforeEach(async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-11-20T12:00:00Z'));
  });

  test('owner: M3 sections, shrink confirmation, axe clean 1280/360, no horizontal scroll, console clean', async ({ page, baseURL }) => {
    const w = watch(page, baseURL!);
    await mockApi(page);
    await page.goto(`/sites/${SITE}/settings`);
    for (const name of ['데이터 내보내기', '데이터 삭제', '사이트 삭제']) await expect(page.getByRole('heading', { name })).toBeVisible();
    await page.getByLabel('보존 기간(일)').fill('30');
    await expect(page.getByRole('checkbox', { name: /보존 기간을 줄이면/ })).toBeVisible();
    await page.getByRole('radio', { name: '조회 결과 (CSV)' }).check();
    await expect(page.getByLabel('조회 화면')).toBeVisible();
    expect(await axe(page)).toEqual([]);
    expect(await noHorizontalScroll(page)).toBe(true);
    await page.setViewportSize({ width: 360, height: 800 });
    expect(await noHorizontalScroll(page)).toBe(true);
    expect(await axe(page)).toEqual([]);
    expect(w.foreign).toEqual([]);
    expect(w.errors).toEqual([]);
  });

  test('retention: a shorter period is sent only after the confirmation (PATCH retention_days)', async ({ page }) => {
    const m = await mockApi(page);
    await page.goto(`/sites/${SITE}/settings`);
    await page.getByLabel('보존 기간(일)').fill('30');
    await page.getByRole('button', { name: '사이트 설정 저장' }).click();
    await expect(page.getByRole('checkbox', { name: /보존 기간을 줄이면/ })).toHaveAttribute('aria-invalid', 'true');
    expect(m.calls.filter((r) => r.method() === 'PATCH')).toEqual([]);
    await page.getByRole('checkbox', { name: /보존 기간을 줄이면/ }).check();
    const patch = page.waitForRequest((r) => r.method() === 'PATCH');
    await page.getByRole('button', { name: '사이트 설정 저장' }).click();
    expect((await patch).postDataJSON()).toEqual({ retention_days: 30 });
    await expect(page.getByText('저장했습니다.')).toBeVisible();
  });

  test('export: a real browser download with the server file name and body; GET without CSRF', async ({ page }) => {
    await mockApi(page);
    await page.goto(`/sites/${SITE}/settings`);
    const req = page.waitForRequest((r) => new URL(r.url()).pathname.endsWith('/export'));
    const dl = page.waitForEvent('download');
    await page.getByRole('button', { name: '내보내기 파일 받기' }).click();
    const r = await req;
    expect(new URL(r.url()).search).toBe('?kind=events&from=2026-11-14&to=2026-11-20');
    expect(r.method()).toBe('GET');
    expect(await r.headerValue('x-csrf-token')).toBeNull();
    const d = await dl;
    expect(d.suggestedFilename()).toBe(EVENTS_FILE);
    expect(readFileSync((await d.path())!, 'utf8')).toBe(EVENTS_BODY);
    await expect(page.getByText(`파일을 받았습니다: ${EVENTS_FILE}`)).toBeVisible();
    expect(new URL(page.url()).pathname).toBe(`/sites/${SITE}/settings`);
  });

  test('export r1d: sections + normalized path → path query param; saved under the safe pattern, not the server name', async ({ page }) => {
    await mockApi(page);
    await page.goto(`/sites/${SITE}/settings`);
    await page.getByRole('radio', { name: '조회 결과 (CSV)' }).check();
    await page.getByLabel('조회 화면').selectOption('sections');
    await page.getByRole('button', { name: '내보내기 파일 받기' }).click();
    await expect(page.getByText('페이지 경로는 /로 시작하고 ?·#·공백 없이 512자까지 적으세요.')).toBeVisible();
    await page.getByLabel('페이지 경로').fill('/order/:id');
    const req = page.waitForRequest((r) => new URL(r.url()).pathname.endsWith('/export'));
    const dl = page.waitForEvent('download');
    await page.getByRole('button', { name: '내보내기 파일 받기' }).click();
    expect(new URL((await req).url()).search).toBe('?kind=query_csv&endpoint=sections&from=2026-11-14&to=2026-11-20&path=%2Forder%2F%3Aid');
    const d = await dl;
    expect(d.suggestedFilename()).toBe('trackmaru-query_csv-sections-2026-11-14-2026-11-20.csv');
    expect(readFileSync((await d.path())!, 'utf8')).toBe('section_id,views\nhero,1\n');
    expect(await axe(page)).toEqual([]);
  });

  test('export 503: alert, no download', async ({ page }) => {
    await mockApi(page, { exportStatus: 503 });
    await page.goto(`/sites/${SITE}/settings`);
    let downloaded = false;
    page.on('download', () => {
      downloaded = true;
    });
    await page.getByRole('button', { name: '내보내기 파일 받기' }).click();
    await expect(page.getByRole('alert').filter({ hasText: '내보내지 못했습니다.' })).toContainText('서버를 일시적으로 사용할 수 없습니다');
    expect(downloaded).toBe(false);
  });

  test('visitor deletion: body-only ID, 202 accepted wording, ID gone from page, URL, console and storage', async ({ page, baseURL }) => {
    const w = watch(page, baseURL!);
    await mockApi(page);
    await page.goto(`/sites/${SITE}/settings`);
    await page.getByLabel('방문자 ID').fill(ANON);
    await page.getByRole('checkbox', { name: '이 방문자의 서버 데이터를 지우며 되돌릴 수 없음을 확인했습니다.' }).check();
    const post = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/visitor-deletions'));
    await page.getByRole('button', { name: '방문자 데이터 삭제 요청' }).click();
    const r = await post;
    expect(r.postDataJSON()).toEqual({ anon_id: ANON });
    expect(r.url()).not.toContain(ANON);
    expect(await r.headerValue('content-type')).toBe('application/json');
    await expect(page.getByText('삭제 요청이 접수되었습니다.')).toBeVisible();
    await expect(page.getByLabel('방문자 ID')).toHaveValue('');
    expect(page.url()).not.toContain(ANON);
    const stored = await page.evaluate(() => JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage)]));
    expect(stored).not.toContain(ANON);
    expect(await page.evaluate(() => document.body.innerText)).not.toContain(ANON);
    expect(w.consoleText.join('\n')).not.toContain(ANON);
    expect(await axe(page)).toEqual([]);
  });

  test('site deletion: exact name → DELETE with JSON body → accepted → list confirms → 사이트 목록', async ({ page }) => {
    await mockApi(page);
    await page.goto(`/sites/${SITE}/settings`);
    await page.getByLabel('삭제 확인용 이름').fill('synthetic a');
    await page.getByRole('button', { name: '사이트 삭제' }).click();
    await expect(page.getByText(/사이트 이름이 정확히 같지 않습니다/)).toBeVisible();
    await page.getByLabel('삭제 확인용 이름').fill('Synthetic A');
    const del = page.waitForRequest((r) => r.method() === 'DELETE');
    await page.getByRole('button', { name: '사이트 삭제' }).click();
    const r = await del;
    expect(r.postDataJSON()).toEqual({ confirm_name: 'Synthetic A' });
    expect(await r.headerValue('content-type')).toBe('application/json');
    await expect(page.getByText('삭제 요청이 접수되었습니다.')).toBeVisible();
    await expect(page.getByText('사이트 목록에서 사라진 것을 확인했습니다.')).toBeVisible();
    expect(await axe(page)).toEqual([]);
    await page.getByRole('button', { name: '사이트 목록으로' }).click();
    await expect(page).toHaveURL(/\/sites$/);
  });

  test('viewer: M3 sections hidden, notice shown, no export or deletion request', async ({ page }) => {
    const me = example('admin/Me.json') as { memberships: Array<{ role: string }> };
    me.memberships[0]!.role = 'viewer';
    const m = await mockApi(page, { me });
    await page.goto(`/sites/${SITE}/settings`);
    await expect(page.getByText('내보내기·데이터 삭제·사이트 삭제는 owner만 할 수 있습니다.')).toBeVisible();
    for (const name of ['데이터 내보내기', '데이터 삭제', '사이트 삭제']) expect(await page.getByRole('heading', { name }).count()).toBe(0);
    expect(m.calls.filter((r) => /\/(export|visitor-deletions)$/.test(new URL(r.url()).pathname) || r.method() === 'DELETE')).toEqual([]);
    expect(await axe(page)).toEqual([]);
  });
});
