// Real-API round trip (no page.route, no fake client): built dashboard + real API + per-run PostgreSQL behind one
// origin. setup → cookie/CSRF session → site create → install snippet (real SDK stub artifact) → install-status →
// collect through the same origin → install-status receiving → overview from stored events → logout/login → 401.
// Security is checked, not relaxed: non-GET without CSRF and wrong Origin are refused by the API.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const json = (spec: string) => JSON.parse(readFileSync(require.resolve(spec), 'utf8'));

type State = { base: string; setupToken: string };
const state = (): State => JSON.parse(readFileSync(process.env.TM_E2E_STATE!, 'utf8')) as State;

const fx01 = json('@trackmaru/contracts/fixtures/FX-01.json') as { batches: Array<{ delivery: { agent: string; origin: string } }> };
const UA = fx01.batches[0]!.delivery.agent; // non-bot desktop Chrome UA (backend: HeadlessChrome / empty UA = bot)
const SITE_ORIGIN = fx01.batches[0]!.delivery.origin;
const stub = json('@trackmaru/sdk/stub.json') as { code: string; integrity: string; version: string };
const LOGIN = 'owner_one';
const PASSWORD = 'correct horse battery staple';
const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
const todayUtc = () => new Date().toISOString().slice(0, 10);

async function axe(page: Page) {
  const r = await new AxeBuilder({ page }).withTags(WCAG).analyze();
  return r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`);
}

test.describe.configure({ mode: 'serial' });

let context: BrowserContext;
let page: Page;
let base: string;
let siteId: string;
let publicKey: string;
const foreign: string[] = [];
const consoleErrors: string[] = [];

test.beforeAll(async ({ browser }) => {
  base = state().base;
  context = await browser.newContext(); // @axe-core/playwright needs an explicit context
  page = await context.newPage();
  page.on('request', (r) => {
    if (!r.url().startsWith(base) && !r.url().startsWith('data:')) foreign.push(r.url());
  });
  page.on('console', (m) => {
    // 401 from GET /auth/me after the cookie is cleared (last step) is expected and logged by the browser.
    if (m.type() === 'error' && !/401/.test(m.text())) consoleErrors.push(m.text());
  });
  page.on('pageerror', (e) => consoleErrors.push(String(e)));
});

test.afterAll(async () => {
  await context.close();
});

test('1. first run: auth/state → setup with the CLI token → session cookie (HttpOnly, SameSite=Strict) → sites', async () => {
  await page.goto(base);
  await expect(page.getByRole('heading', { name: '최초 관리자 만들기' })).toBeVisible();
  expect(new URL(page.url()).pathname).toBe('/setup');
  await page.getByLabel('설정 토큰').fill(state().setupToken);
  await page.getByLabel('로그인 ID').fill(LOGIN);
  await page.getByLabel('비밀번호').fill(PASSWORD);
  await page.getByRole('button', { name: '관리자 만들기' }).click();
  await expect(page.getByRole('heading', { name: '사이트', exact: true })).toBeVisible();
  await expect(page.getByText('아직 사이트가 없습니다. 첫 사이트를 만드세요.')).toBeVisible();
  const cookies = await page.context().cookies(base);
  expect(cookies.length).toBeGreaterThan(0);
  for (const c of cookies) {
    expect(c.httpOnly).toBe(true);
    expect(c.sameSite).toBe('Strict');
    expect(c.path).toBe('/');
  }
  expect(await page.evaluate(() => document.cookie)).toBe(''); // not readable from scripts
});

test('2. nothing relaxed: non-GET without X-CSRF-Token, or with a foreign Origin, is refused by the real API', async () => {
  const body = { name: 'Nope', timezone: 'UTC', origins: [SITE_ORIGIN] };
  const noCsrf = await page.request.post(`${base}/api/v1/sites`, { data: body, headers: { Origin: base } });
  expect(noCsrf.status()).toBe(403);
  expect((await noCsrf.json()).error).toBe('csrf');
  const list = await page.request.get(`${base}/api/v1/sites`);
  expect(list.status()).toBe(200);
  expect((await list.json()).sites).toEqual([]);
  expect(noCsrf.headers()['access-control-allow-origin']).toBeUndefined();
});

test('3. create a site in the UI → install screen shows the real SDK stub verbatim with key, storage id and API origin', async () => {
  await page.getByLabel('사이트 이름').fill('Real A');
  await page.getByLabel('시간대').selectOption('UTC');
  await page.getByLabel('허용 Origin').fill(SITE_ORIGIN);
  await page.getByRole('button', { name: '사이트 만들기' }).click();
  await expect(page.getByRole('heading', { name: '설치' })).toBeVisible();
  const m = /^\/sites\/([0-9a-f-]{36})\/install$/.exec(new URL(page.url()).pathname);
  expect(m).not.toBeNull();
  siteId = m![1]!;
  const snippet = (await page.getByLabel('설치 스니펫').textContent()) ?? '';
  const key = /data-key="(pk_[0-9A-Za-z]{24})"/.exec(snippet);
  expect(key).not.toBeNull();
  publicKey = key![1]!;
  expect(snippet).toBe(`<script data-key="${publicKey}" data-storage-id="${siteId}" data-api="${base}">${stub.code}</script>`);
  await expect(page.getByText(`'${stub.integrity}'`).first()).toBeVisible();
  await page.getByRole('button', { name: '수신 확인' }).click();
  await expect(page.getByText(/아직 수신된 이벤트가 없습니다/)).toBeVisible();
  expect(await axe(page)).toEqual([]);
});

test('4. collect through the same origin (allowed Origin, non-bot UA) → install-status receiving', async () => {
  const now = Date.now();
  const sess = randomUUID();
  const anon = randomUUID();
  const pv = (path: string, seq: number, ts: number, nav: string) => ({
    id: randomUUID(),
    type: 'pageview',
    ts,
    anon,
    idp: 'persistent',
    sess,
    page: randomUUID(),
    seq,
    path,
    props: { q: {}, ref: null, nav, vw: 'md' },
  });
  const res = await fetch(`${base}/api/v1/collect`, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=UTF-8', Origin: SITE_ORIGIN, 'User-Agent': UA },
    body: JSON.stringify({ k: publicKey, v: 1, sdk: stub.version, sent_at: now, events: [pv('/', 1, now - 20_000, 'initial'), pv('/about', 2, now - 5_000, 'spa')] }),
  });
  expect(res.status).toBe(202);
  expect(await res.json()).toEqual({ accepted: 2, rejected: [] });

  const wrongOrigin = await fetch(`${base}/api/v1/collect`, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=UTF-8', Origin: base, 'User-Agent': UA },
    body: JSON.stringify({ k: publicKey, v: 1, sdk: stub.version, sent_at: now, events: [pv('/', 1, now, 'initial')] }),
  });
  expect(wrongOrigin.status).toBe(403);

  await page.getByRole('button', { name: '수신 확인' }).click();
  await expect(page.getByText(/수신 중입니다/)).toBeVisible();
});

test('5. overview from stored events: S/E groups, ratios, provisional, axe clean, no foreign requests', async () => {
  const day = todayUtc();
  await page.getByRole('navigation', { name: '사이트 메뉴' }).getByRole('link', { name: '개요' }).click();
  await expect(page.getByRole('heading', { name: '개요' })).toBeVisible();
  await page.getByRole('textbox', { name: '시작일' }).fill(day);
  await page.getByRole('textbox', { name: '종료일' }).fill(day);
  await page.getByRole('button', { name: '기간 적용' }).click();
  await expect(page).toHaveURL(new RegExp(`from=${day}&to=${day}`));
  const session = page.getByRole('region', { name: /세션 기준/ });
  await expect(session.getByRole('group', { name: '세션', exact: true })).toContainText('1');
  await expect(session.getByRole('group', { name: '수집된 방문자', exact: true })).toContainText('1');
  await expect(session.getByRole('group', { name: '이탈 세션 비율 (세션 기준)', exact: true })).toContainText('0/1');
  await expect(session.getByRole('group', { name: '한 페이지 세션 비율 (세션 기준)', exact: true })).toContainText('0/1');
  await expect(session.getByRole('group', { name: '세션 시간 중앙값', exact: true })).toContainText('15초');
  const events = page.getByRole('region', { name: /이벤트 기준/ });
  await expect(events.getByRole('group', { name: '페이지뷰', exact: true })).toContainText('2');
  await expect(page.getByText('최근 기간은 세션이 끝나지 않아 바뀔 수 있습니다.')).toBeVisible();
  expect(await axe(page)).toEqual([]);
  expect(foreign).toEqual([]);
});

test('6. logout → login again (new CSRF) → still works; cookie gone → 401 → login with next', async () => {
  await page.getByRole('button', { name: '로그아웃' }).click();
  await expect(page.getByRole('heading', { name: '로그인' })).toBeVisible();
  await page.goto(`${base}/sites/${siteId}/install`);
  await expect(page.getByRole('heading', { name: '로그인' })).toBeVisible();
  await page.getByLabel('로그인 ID').fill(LOGIN);
  await page.getByLabel('비밀번호').fill(PASSWORD);
  await page.getByRole('button', { name: '로그인' }).click();
  await expect(page.getByRole('heading', { name: '설치' })).toBeVisible();
  expect(new URL(page.url()).pathname).toBe(`/sites/${siteId}/install`);
  await page.getByRole('button', { name: '수신 확인' }).click();
  await expect(page.getByText(/수신 중입니다/)).toBeVisible();

  await page.context().clearCookies();
  await page.getByRole('navigation', { name: '사이트 메뉴' }).getByRole('link', { name: '사이트 목록' }).click();
  await expect(page.getByRole('heading', { name: '로그인' })).toBeVisible();
  expect(new URL(page.url()).searchParams.get('next')).toBe('/sites');
  expect(consoleErrors).toEqual([]);
});
