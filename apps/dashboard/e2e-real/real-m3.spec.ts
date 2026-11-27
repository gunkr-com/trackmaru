// Real-API M3 settings round trip (no page.route, no fake client): built dashboard + real API + per-run PostgreSQL
// behind one origin (global-setup.ts), FX-01 replayed through the real collect endpoint (fx-replay.ts).
// Covered now: retention_days (PATCH + config history) and export (events / config / query_csv incl. the r1d page
// path for sections and transitions). Every downloaded file is compared with the real API answer for the same request
// (exported_at aside), and the saved file name is the safe ASCII pattern, never the page path.
// Deletions (backend t1vn ready): visitor deletion of a replayed anon_id disappears from the next events export, and a
// scratch site deleted in the UI is gone from the list and answers 404; the FX-01 site stays.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type BrowserContext, type Download, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { defaultRange } from '../src/lib/dates.ts';
import { collectBody, shiftFixture, type FxBatch } from './fx-replay.ts';

const require = createRequire(import.meta.url);
const json = (spec: string) => JSON.parse(readFileSync(require.resolve(spec), 'utf8'));

type State = { base: string; setupToken: string };
const state = (): State => JSON.parse(readFileSync(process.env.TM_E2E_STATE!, 'utf8')) as State;

const fx01 = json('@trackmaru/contracts/fixtures/FX-01.json') as { sites: Array<{ tz: string; origins: string[] }>; batches: FxBatch[] };
const S1 = fx01.sites[0]!;
const TZ = S1.tz;
const SITE_ORIGIN = S1.origins[0]!;
const LOGIN = 'owner_one';
const PASSWORD = 'correct horse battery staple';
const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
const SAFE_NAME = /^[A-Za-z0-9._-]+$/;

let context: BrowserContext;
let page: Page;
let base: string;
let siteId: string;
let publicKey: string;
let range: { from: string; to: string };
let accepted = 0;
let eventsText = '';
const foreign: string[] = [];
const consoleErrors: string[] = [];

const site = (path: string) => `${base}/sites/${siteId}${path}`;

async function axe(p: Page) {
  await expect.poll(() => p.evaluate(() => document.getAnimations().length)).toBe(0);
  const r = await new AxeBuilder({ page: p }).withTags(WCAG).analyze();
  return r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`);
}

/** Click the export button and capture the request URL and the saved download. */
async function download(): Promise<{ url: URL; file: Download; text: string }> {
  const req = page.waitForRequest((r) => new URL(r.url()).pathname === `/api/v1/sites/${siteId}/export`);
  const dl = page.waitForEvent('download');
  await page.getByRole('button', { name: '내보내기 파일 받기' }).click();
  const url = new URL((await req).url());
  const file = await dl;
  // createReadStream works for local and remote (Linux Firefox run-server) browsers; path() is local only.
  const chunks: Buffer[] = [];
  for await (const c of await file.createReadStream()) chunks.push(c as Buffer);
  return { url, file, text: Buffer.concat(chunks).toString('utf8') };
}

/** The real API answer for the same export request, with the r1d common headers checked. */
async function apiExport(search: string) {
  const r = await page.request.get(`${base}/api/v1/sites/${siteId}/export${search}`);
  expect(r.status(), `GET export${search}`).toBe(200);
  const h = r.headers();
  expect(h['content-disposition']).toMatch(/^attachment/);
  expect(h['cache-control']).toBe('no-store');
  expect(h['x-content-type-options']).toBe('nosniff');
  return { text: await r.text(), type: h['content-type'] ?? '' };
}

/** JSONL / JSON equality apart from the per-request exported_at. */
const withoutExportedAt = (v: unknown): unknown => {
  if (Array.isArray(v)) return v.map(withoutExportedAt);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).filter(([k]) => k !== 'exported_at').map(([k, x]) => [k, withoutExportedAt(x)]));
  return v;
};
const jsonl = (t: string) => t.trimEnd().split('\n').map((l) => withoutExportedAt(JSON.parse(l)));

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }) => {
  base = state().base;
  context = await browser.newContext({ acceptDownloads: true });
  // CSP violations of the dashboard itself (backend static CSP in TM_E2E_STATIC=api mode), collected in every engine.
  await context.addInitScript(() => {
    const w = window as unknown as { __csp: string[] };
    w.__csp = [];
    document.addEventListener('securitypolicyviolation', (e) =>
      w.__csp.push(`${e.violatedDirective} ${e.blockedURI} @${e.sourceFile}:${e.lineNumber}:${e.columnNumber} ${e.sample}`),
    );
  });
  page = await context.newPage();
  page.on('request', (r) => {
    if (!r.url().startsWith(base) && !r.url().startsWith('data:') && !r.url().startsWith('blob:')) foreign.push(r.url());
  });
  page.on('console', (m) => {
    if (m.type() === 'error') consoleErrors.push(m.text());
  });
  page.on('pageerror', (e) => consoleErrors.push(String(e)));
});

test.afterAll(async () => {
  await context.close();
});

test('1. sign in → create the FX-01 site in the UI → key from the real install snippet', async () => {
  const auth = await (await page.request.get(`${base}/api/v1/auth/state`)).json();
  await page.goto(base);
  if (auth.setup_required) {
    await page.getByLabel('설정 토큰').fill(state().setupToken);
    await page.getByLabel('로그인 ID').fill(LOGIN);
    await page.getByLabel('비밀번호').fill(PASSWORD);
    await page.getByRole('button', { name: '관리자 만들기' }).click();
  } else {
    await page.getByLabel('로그인 ID').fill(LOGIN);
    await page.getByLabel('비밀번호').fill(PASSWORD);
    await page.getByRole('button', { name: '로그인' }).click();
  }
  await expect(page.getByRole('heading', { name: '사이트', exact: true })).toBeVisible();
  await page.getByLabel('사이트 이름').fill('FX-01 S1');
  await page.getByLabel('시간대').selectOption(TZ);
  await page.getByLabel('허용 Origin').fill(SITE_ORIGIN);
  await page.getByRole('button', { name: '사이트 만들기' }).click();
  await expect(page.getByRole('heading', { name: '설치' })).toBeVisible();
  siteId = /^\/sites\/([0-9a-f-]{36})\/install$/.exec(new URL(page.url()).pathname)![1]!;
  const snippet = (await page.getByLabel('설치 스니펫').textContent()) ?? '';
  publicKey = /data-key="(pk_[0-9A-Za-z]{24})"/.exec(snippet)![1]!;
  range = defaultRange(TZ, new Date());
});

test('2. replay FX-01 through the real collect endpoint', async () => {
  for (const [i, b] of shiftFixture(fx01.batches, Date.now()).entries()) {
    const res = await fetch(`${base}/api/v1/collect`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=UTF-8', Origin: b.delivery.origin ?? SITE_ORIGIN, 'User-Agent': b.delivery.agent },
      body: collectBody(b, publicKey, Date.now()),
    });
    expect(res.status, `batch ${i}`).toBe(b.expect_status ?? 202);
    accepted += (await res.json()).accepted as number;
  }
  expect(accepted).toBeGreaterThan(0);
});

test('3. retention: longer saves directly; shorter needs the confirmation; server value and config history follow', async () => {
  await page.goto(site('/settings'));
  const field = page.getByLabel('보존 기간(일)');
  await expect(field).toHaveValue('395');
  await expect(page.getByText(/변경한 보존 기간은 다음 정리 작업이나 서버 재시작 뒤에 반영되며/).first()).toBeVisible();
  await field.fill('400');
  await page.getByRole('button', { name: '사이트 설정 저장' }).click();
  await expect(page.getByText('저장했습니다.')).toBeVisible();
  expect((await (await page.request.get(`${base}/api/v1/sites/${siteId}`)).json()).retention_days).toBe(400);

  await field.fill('390');
  const confirm = page.getByRole('checkbox', { name: /보존 기간을 줄이면/ });
  await page.getByRole('button', { name: '사이트 설정 저장' }).click();
  await expect(confirm).toHaveAttribute('aria-invalid', 'true');
  expect((await (await page.request.get(`${base}/api/v1/sites/${siteId}`)).json()).retention_days).toBe(400);
  await confirm.check();
  await page.getByRole('button', { name: '사이트 설정 저장' }).click();
  await expect(page.getByText('저장했습니다.')).toBeVisible();
  expect((await (await page.request.get(`${base}/api/v1/sites/${siteId}`)).json()).retention_days).toBe(390);
  const history = (await (await page.request.get(`${base}/api/v1/sites/${siteId}/config-history`)).json()) as { changes: Array<{ entity: string }> };
  expect(history.changes.filter((c) => c.entity === 'retention').length).toBeGreaterThanOrEqual(2);
  expect(await axe(page)).toEqual([]);
});

test('4. export events (default 7 days): download = API answer (exported_at aside), all replayed events, safe name', async () => {
  await page.goto(site('/settings'));
  const { url, file, text } = await download();
  const search = `?kind=events&from=${range.from}&to=${range.to}`;
  expect(url.search).toBe(search);
  expect(file.suggestedFilename()).toBe(`trackmaru-events-${range.from}-${range.to}.jsonl`);
  const api = await apiExport(search);
  expect(api.type).toMatch(/^application\/x-ndjson/);
  expect(jsonl(text)).toEqual(jsonl(api.text));
  eventsText = text;
  const lines = text.trimEnd().split('\n');
  expect(JSON.parse(lines[0]!)).toMatchObject({ format: 'trackmaru-events', site_id: siteId, tz: TZ, from: range.from, to: range.to });
  expect(lines.length - 1).toBe(accepted);
  await expect(page.getByText(`파일을 받았습니다: trackmaru-events-${range.from}-${range.to}.jsonl`)).toBeVisible();
});

test('5. export config: download = API answer, carries the saved retention', async () => {
  await page.getByRole('radio', { name: '설정 (JSON)' }).check();
  const { url, file, text } = await download();
  expect(url.search).toBe('?kind=config');
  expect(file.suggestedFilename()).toBe('trackmaru-config.json');
  const api = await apiExport('?kind=config');
  expect(withoutExportedAt(JSON.parse(text))).toEqual(withoutExportedAt(JSON.parse(api.text)));
  expect(text).toContain('390');
});

test('6. export query_csv pages: download bytes = API bytes', async () => {
  await page.getByRole('radio', { name: '조회 결과 (CSV)' }).check();
  await page.getByLabel('조회 화면').selectOption('pages');
  const { url, file, text } = await download();
  const search = `?kind=query_csv&endpoint=pages&from=${range.from}&to=${range.to}`;
  expect(url.search).toBe(search);
  expect(file.suggestedFilename()).toBe(`trackmaru-query_csv-pages-${range.from}-${range.to}.csv`);
  const api = await apiExport(search);
  expect(api.type).toMatch(/^text\/csv/);
  expect(text).toBe(api.text);
  expect(text.split('\n').length).toBeGreaterThan(1);
});

for (const endpoint of ['sections', 'transitions'] as const) {
  test(`7. export query_csv ${endpoint} with the r1d page path: invalid path blocked, then download = API, name without the path`, async () => {
    await page.getByLabel('조회 화면').selectOption(endpoint);
    const requests: string[] = [];
    const onReq = (r: { url(): string }) => {
      if (new URL(r.url()).pathname.endsWith('/export')) requests.push(r.url());
    };
    page.on('request', onReq);
    await page.getByLabel('페이지 경로').fill('pricing?x=1');
    await page.getByRole('button', { name: '내보내기 파일 받기' }).click();
    await expect(page.getByText('페이지 경로는 /로 시작하고 ?·#·공백 없이 512자까지 적으세요.')).toBeVisible();
    page.off('request', onReq);
    expect(requests).toEqual([]);

    await page.getByLabel('페이지 경로').fill('/');
    const { url, file, text } = await download();
    const search = `?kind=query_csv&endpoint=${endpoint}&from=${range.from}&to=${range.to}&path=%2F`;
    expect(url.search).toBe(search);
    expect(file.suggestedFilename()).toBe(`trackmaru-query_csv-${endpoint}-${range.from}-${range.to}.csv`);
    expect(file.suggestedFilename()).toMatch(SAFE_NAME);
    const api = await apiExport(search);
    expect(text).toBe(api.text);
  });
}

test('8. visitor deletion: a replayed anon_id → 202 accepted wording → gone from the next events export; ID not kept', async () => {
  const rows = eventsText.trimEnd().split('\n').slice(1).map((l) => JSON.parse(l) as { anon_id: string });
  const counts = new Map<string, number>();
  for (const r of rows) counts.set(r.anon_id, (counts.get(r.anon_id) ?? 0) + 1);
  const [anon, n] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]!;
  expect(n).toBeGreaterThan(0);
  const events = `?kind=events&from=${range.from}&to=${range.to}`;
  await page.goto(site('/settings'));
  await page.getByLabel('방문자 ID').fill(anon);
  await page.getByRole('checkbox', { name: '이 방문자의 서버 데이터를 지우며 되돌릴 수 없음을 확인했습니다.' }).check();
  const post = page.waitForResponse((r) => r.url().endsWith('/visitor-deletions'));
  await page.getByRole('button', { name: '방문자 데이터 삭제 요청' }).click();
  const res = await post;
  expect(res.status()).toBe(202);
  expect(res.request().postDataJSON()).toEqual({ anon_id: anon });
  const seq = (await res.json()).ledger_seq as number;
  await expect(page.getByText('삭제 요청이 접수되었습니다.')).toBeVisible();
  await expect(page.getByText(new RegExp(`접수 번호 ${seq}\\.`))).toBeVisible();
  await expect(page.getByLabel('방문자 ID')).toHaveValue('');
  expect(page.url()).not.toContain(anon);
  expect(await page.evaluate(() => JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage), document.body.innerText]))).not.toContain(anon);
  const after = (await apiExport(events)).text.trimEnd().split('\n').slice(1).map((l) => JSON.parse(l) as { anon_id: string });
  expect(after.filter((r) => r.anon_id === anon)).toEqual([]);
  expect(after.length).toBe(rows.length - n);
  expect(await axe(page)).toEqual([]);
});

test('9. site deletion: a scratch site created in the UI → exact name → 202 → list confirms → 사이트 목록; 404 after; FX-01 stays', async () => {
  await page.goto(`${base}/sites`);
  await page.getByLabel('사이트 이름').fill('Scratch delete');
  await page.getByLabel('시간대').selectOption(TZ);
  await page.getByLabel('허용 Origin').fill('http://scratch.localhost:5199');
  await page.getByRole('button', { name: '사이트 만들기' }).click();
  await expect(page.getByRole('heading', { name: '설치' })).toBeVisible();
  const scratch = /^\/sites\/([0-9a-f-]{36})\/install$/.exec(new URL(page.url()).pathname)![1]!;
  await page.goto(`${base}/sites/${scratch}/settings`);
  await page.getByLabel('삭제 확인용 이름').fill('scratch delete');
  await page.getByRole('button', { name: '사이트 삭제' }).click();
  await expect(page.getByText(/사이트 이름이 정확히 같지 않습니다/)).toBeVisible();
  expect((await page.request.get(`${base}/api/v1/sites/${scratch}`)).status()).toBe(200);
  await page.getByLabel('삭제 확인용 이름').fill('Scratch delete');
  const del = page.waitForResponse((r) => r.request().method() === 'DELETE');
  await page.getByRole('button', { name: '사이트 삭제' }).click();
  const res = await del;
  expect(res.status()).toBe(202);
  expect(res.request().postDataJSON()).toEqual({ confirm_name: 'Scratch delete' });
  await expect(page.getByText('삭제 요청이 접수되었습니다.')).toBeVisible();
  await expect(page.getByText('사이트 목록에서 사라진 것을 확인했습니다.')).toBeVisible();
  expect(await axe(page)).toEqual([]);
  await page.getByRole('button', { name: '사이트 목록으로' }).click();
  await expect(page).toHaveURL(new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/sites$`));
  await expect(page.getByRole('heading', { name: '사이트', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'FX-01 S1', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Scratch delete', exact: true })).toHaveCount(0);
  expect((await page.request.get(`${base}/api/v1/sites/${scratch}`)).status()).toBe(404);
  const list = (await (await page.request.get(`${base}/api/v1/sites`)).json()) as { sites: Array<{ site_id: string }> };
  expect(list.sites.map((x) => x.site_id)).toContain(siteId);
  expect(list.sites.map((x) => x.site_id)).not.toContain(scratch);
});

test('10. no foreign request, console clean, no CSP violation, axe clean; api static mode: CSP + cache headers', async () => {
  const doc = await page.goto(site('/settings'));
  await expect(page.getByRole('heading', { name: '데이터 내보내기' })).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { __csp: string[] }).__csp)).toEqual([]);
  if (process.env.TM_E2E_STATIC === 'api') {
    const h = doc!.headers();
    test.info().annotations.push({ type: 'static', description: `document CSP: ${h['content-security-policy']}` });
    expect(h['content-security-policy']).toContain("default-src 'self'");
    expect(h['content-security-policy']).toContain("script-src 'self'");
    expect(h['content-security-policy']).toContain("style-src 'self'");
    expect(h['cache-control']).toContain('no-cache');
    const asset = await page.evaluate(() => (document.querySelector('script[type=module]') as HTMLScriptElement).src);
    const a = await page.request.get(asset);
    expect(a.status()).toBe(200);
    expect(a.headers()['cache-control']).toContain('immutable');
  }
  expect(await axe(page)).toEqual([]);
  expect(foreign).toEqual([]);
  expect(consoleErrors).toEqual([]);
});
