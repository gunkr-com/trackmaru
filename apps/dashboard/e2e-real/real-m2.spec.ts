// Real-API M2 round trip (no page.route, no fake client, no fixed responses): built dashboard + real API + per-run
// PostgreSQL behind one origin (global-setup.ts). Data comes from the frozen FX-01 fixture sent through the real
// collect endpoint (event ts shifted in parallel into the last hours, sent_at = real send time; fx-replay.ts). Every
// screen value is checked twice: the UI shows what the real API answers for the same query, and the API answer
// equals FX-01 `expected.m2` (hand-calculated canon) where the fixture defines it.
//
// Stage: this spec needs the server at stage M2. Until the parent switches it, step 2 fails on purpose (M2 routes
// answer 404 at M1) and the remaining serial steps are skipped. The server default stage is NOT changed here.
// The real SDK (tm.js) leg is owned by the SDK worker's real-API runner (agreed with t1vm); it is not repeated here.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { formatDurationMs } from '../src/lib/format.ts';
import { clockSkewBoundMs, collectBody, queryRange, shiftFixture, withinSkew, type FxBatch } from './fx-replay.ts';

const require = createRequire(import.meta.url);
const json = (spec: string) => JSON.parse(readFileSync(require.resolve(spec), 'utf8'));

type State = { base: string; setupToken: string };
const state = (): State => JSON.parse(readFileSync(process.env.TM_E2E_STATE!, 'utf8')) as State;

type Ratio = { num: number; den: number; den_type: string; low_sample: boolean; rate: number | null };
type GoalRule = Record<string, unknown> & { type: string };
const fx01 = json('@trackmaru/contracts/fixtures/FX-01.json') as {
  sites: Array<{ tz: string; origins: string[]; goals: Array<{ alias: string; name: string; kind: string; rule: GoalRule }> }>;
  batches: FxBatch[];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- frozen fixture JSON
  expected: { m2: Record<string, any> };
};
const S1 = fx01.sites[0]!;
const TZ = S1.tz;
const SITE_ORIGIN = S1.origins[0]!;
const X = fx01.expected.m2;
const XO = X['overview 2026-11-20..2026-11-20'];
const XP = X['pages 2026-11-20..2026-11-20 path=/'];
const XS = X['sections path=/'];
const XT = X['transitions path=/'];
const XG = X.goals;
const stub = json('@trackmaru/sdk/stub.json') as { code: string; version: string };
const LOGIN = 'owner_one';
const PASSWORD = 'correct horse battery staple';
const VIEWER = 'viewer_two';
const VIEWER_PASSWORD = 'viewer horse battery staple';
const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

const frac = (r: Ratio) => `${r.num}/${r.den}`;
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Metric group by its visible label (ratio groups are named "label (den type)"). */
const group = (scope: Locator | Page, label: string) => scope.getByRole('group', { name: new RegExp(`^${esc(label)}( \\(|$)`) });
const rowOf = (table: Locator, header: string) => table.getByRole('row').filter({ has: table.page().getByRole('rowheader', { name: header, exact: true }) });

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
let range: { from: string; to: string };
/** Set by the replay step: bound of the per-batch clock correction drift (fx-replay.ts clockSkewBoundMs). */
let skewBoundMs: number;
const foreign: string[] = [];
const consoleErrors: string[] = [];
const ownerOnlyGets: string[] = [];

const q = () => `from=${range.from}&to=${range.to}`;
const site = (path: string) => `${base}/sites/${siteId}${path}`;
async function api(path: string) {
  const r = await page.request.get(`${base}/api/v1/sites/${siteId}${path}`);
  expect(r.status(), `GET ${path}`).toBe(200);
  return r.json();
}

test.beforeAll(async ({ browser }) => {
  base = state().base;
  context = await browser.newContext();
  page = await context.newPage();
  page.on('request', (r) => {
    if (!r.url().startsWith(base) && !r.url().startsWith('data:')) foreign.push(r.url());
  });
  page.on('console', (m) => {
    // Expected browser logs: 401 in the session-loss step, 403/404 in the boundary checks.
    if (m.type() === 'error' && !/\b(401|403|404)\b/.test(m.text())) consoleErrors.push(m.text());
  });
  page.on('pageerror', (e) => consoleErrors.push(String(e)));
});

test.afterAll(async () => {
  await context.close();
});

test('1. sign in (first-run setup or login) → create the FX-01 site in the UI → key from the real install snippet', async () => {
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
  expect(snippet).toBe(`<script data-key="${publicKey}" data-storage-id="${siteId}" data-api="${base}">${stub.code}</script>`);
  range = queryRange(TZ, Date.now());
});

test('2. server stage is M2 (overview meta.stage, an M2 route answers 200) — fails at M1 until the parent switch', async () => {
  const ov = await page.request.get(`${base}/api/v1/sites/${siteId}/overview?${q()}`);
  expect(ov.status()).toBe(200);
  const stage = (await ov.json()).meta.stage as string;
  const m2 = await page.request.get(`${base}/api/v1/sites/${siteId}/pages?${q()}`);
  test.info().annotations.push({ type: 'server-stage', description: `overview meta.stage=${stage}; GET /pages → ${m2.status()}` });
  expect.soft(stage, 'overview meta.stage').toBe('M2');
  expect(m2.status(), 'GET /pages (M2 route)').toBe(200);
});

test('3. goals CRUD in the UI: the three FX-01 goals (preview before data = 0 + warning), edit and delete a scratch goal', async () => {
  await page.goto(site(`/goals?${q()}`));
  await expect(page.getByRole('heading', { name: '목표', exact: true })).toBeVisible();
  for (const g of S1.goals) {
    await page.getByRole('link', { name: '목표 만들기' }).first().click();
    await expect(page.getByRole('heading', { name: '목표 만들기' })).toBeVisible();
    await page.getByLabel('이름').fill(g.name);
    await page.getByLabel('종류').selectOption(g.kind);
    await page.getByLabel('규칙 유형').selectOption(g.rule.type);
    if (g.rule.type === 'click') {
      await page.getByLabel('클릭 종류').selectOption(String(g.rule.kind));
      if (g.rule.host) await page.getByLabel('링크 호스트').fill(String(g.rule.host));
      if (g.rule.dpath) await page.getByLabel('링크 경로').fill(String(g.rule.dpath));
    } else if (g.rule.type === 'pageview_path') {
      await page.getByLabel('일치 방식').selectOption(String(g.rule.match));
      await page.getByLabel('경로').fill(String(g.rule.value));
    }
    await page.getByRole('button', { name: '최근 일치 미리보기' }).click();
    await expect(page.getByText(/일치 0건$/)).toBeVisible();
    await expect(page.getByText(/최근 7일 동안 일치한 이벤트가 없습니다/)).toBeVisible();
    await page.getByRole('button', { name: '저장' }).click();
    await expect(page.getByRole('heading', { name: '목표', exact: true })).toBeVisible();
  }
  // The editor sent exactly the fixture rules (server answer, not the form state).
  const saved = (await api('/goals')).goals as Array<{ name: string; kind: string; rule: GoalRule }>;
  for (const g of S1.goals) expect(saved.find((s) => s.name === g.name)).toMatchObject({ kind: g.kind, rule: g.rule });

  await page.getByRole('link', { name: '목표 만들기' }).first().click();
  await page.getByLabel('이름').fill('Scratch goal');
  await page.getByLabel('경로').fill('/scratch');
  await page.getByRole('button', { name: '저장' }).click();
  await page.getByRole('link', { name: 'Scratch goal 편집' }).click();
  await expect(page.getByLabel('이름')).toHaveValue('Scratch goal');
  await page.getByLabel('이름').fill('Scratch goal 2');
  await page.getByRole('button', { name: '저장' }).click();
  await page.getByRole('link', { name: 'Scratch goal 2 편집' }).click();
  await page.getByRole('button', { name: '목표 삭제' }).click();
  await page.getByRole('button', { name: '삭제 확인' }).click();
  await expect(page.getByRole('heading', { name: '목표', exact: true })).toBeVisible();
  const after = (await api('/goals')).goals as Array<{ name: string }>;
  expect(after.map((g) => g.name).sort()).toEqual(S1.goals.map((g) => g.name).sort());
  expect(await axe(page)).toEqual([]);
});

test('4. path rules saved in settings come back from the server (reload shows the same lines)', async () => {
  await page.goto(site('/settings'));
  const box = page.getByLabel('경로 규칙 (한 줄에 하나, 위에서부터 평가)');
  await box.fill('group projects /projects/*');
  await page.getByRole('button', { name: '경로 규칙 저장' }).click();
  await expect(page.getByText('경로 규칙을 저장했습니다.')).toBeVisible();
  const rules = (await api('/path-rules')).rules as unknown[];
  expect(rules).toHaveLength(1);
  await page.reload();
  await expect(page.getByLabel('경로 규칙 (한 줄에 하나, 위에서부터 평가)')).toHaveValue('group projects /projects/*');
});

test('5. replay FX-01 through the real collect endpoint (allowed Origin, fixture UA, shifted ts, real sent_at)', async () => {
  const batches = shiftFixture(fx01.batches, Date.now());
  const roundTrips: number[] = [];
  for (const [i, b] of batches.entries()) {
    const sentAt = Date.now();
    const res = await fetch(`${base}/api/v1/collect`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=UTF-8', Origin: b.delivery.origin ?? SITE_ORIGIN, 'User-Agent': b.delivery.agent },
      body: collectBody(b, publicKey, sentAt),
    });
    roundTrips.push(Date.now() - sentAt);
    skewBoundMs = clockSkewBoundMs(roundTrips);
    expect(res.status, `batch ${i}`).toBe(b.expect_status ?? 202);
    expect(await res.json(), `batch ${i}`).toEqual({ accepted: b.events.length, rejected: [] });
  }
});

test('6. overview shows the server values, and they equal FX-01 expected m2 (sessions, visitors, ratios, medians, pageviews)', async () => {
  await page.goto(site(`/overview?${q()}`));
  const res = await api(`/overview?${q()}`);
  const sb = res.data.session_basis;
  expect(res.meta.stage).toBe('M2');
  expect({ sessions: sb.sessions, visitors: sb.visitors, bounce: frac(sb.bounce), single: frac(sb.single_page), engaged: frac(sb.engaged) }).toEqual({
    sessions: XO.session_basis.sessions,
    visitors: XO.session_basis.visitors,
    bounce: frac(XO.session_basis.bounce),
    single: frac(XO.session_basis.single_page),
    engaged: frac(XO.session_basis.engaged),
  });
  // Durations whose events come from different batches move by the per-batch clock correction (run3: span 29999 vs
  // 30000); compare within the measured bound and print the values on failure.
  const dur = { span: sb.session_span_ms_median, active: sb.session_active_ms_median, bound: skewBoundMs };
  expect(withinSkew(sb.session_span_ms_median, XO.session_basis.session_span_ms_median, skewBoundMs), JSON.stringify(dur)).toBe(true);
  expect(withinSkew(sb.session_active_ms_median, XO.session_basis.session_active_ms_median, skewBoundMs), JSON.stringify(dur)).toBe(true);
  expect(res.data.event_basis.pageviews).toBe(XO.event_basis.pageviews);
  expect(res.meta.exclusions.bot_events).toBe(X['meta.exclusions.bot_events']);

  const session = page.getByRole('region', { name: /세션 기준/ });
  await expect(group(session, '세션')).toContainText(String(sb.sessions));
  await expect(group(session, '수집된 방문자')).toContainText(String(sb.visitors));
  await expect(group(session, '이탈 세션 비율')).toContainText(frac(sb.bounce));
  await expect(group(session, '한 페이지 세션 비율')).toContainText(frac(sb.single_page));
  await expect(group(session, '참여 세션 비율')).toContainText(frac(sb.engaged));
  // UI = API exactly: the screen formats the server median (floor to whole seconds), so 29999 ms shows '29초'.
  await expect(group(session, '세션 시간 중앙값')).toContainText(formatDurationMs(sb.session_span_ms_median));
  await expect(group(session, '활성 시간(추정) 중앙값')).toContainText(formatDurationMs(sb.session_active_ms_median));
  await expect(group(page.getByRole('region', { name: /이벤트 기준/ }), '페이지뷰')).toContainText(String(res.data.event_basis.pageviews));
  expect(await axe(page)).toEqual([]);
});

test('7. compare = previous: the previous period comes from the server and is shown side by side (no computed change)', async () => {
  await page.getByRole('checkbox', { name: '이전 기간과 비교' }).check();
  await expect(page).toHaveURL(/compare=previous/);
  const res = await api(`/overview?${q()}&compare=previous`);
  const prev = page.getByRole('region', { name: `이전 기간 (${res.data.compare.from} ~ ${res.data.compare.to})` });
  await expect(prev).toBeVisible();
  await expect(group(prev, '세션')).toContainText(String(res.data.compare.session_basis.sessions));
  await expect(page.getByText(/증가|감소|%p/)).toHaveCount(0);
});

test('8. annotation: add a manual note (UTC) → listed from the server → delete once', async () => {
  const at = new Date(Date.now() - 60_000).toISOString();
  const text = 'FX-01 replay note';
  await page.getByLabel('시각 (UTC, YYYY-MM-DD HH:MM)').fill(`${at.slice(0, 10)} ${at.slice(11, 16)}`);
  await page.getByLabel('내용').fill(text);
  await page.getByRole('button', { name: '변경 표시 추가' }).click();
  await expect(page.getByText('변경 표시를 추가했습니다.')).toBeVisible();
  const list = page.getByRole('region', { name: '변경 표시' });
  await expect(list.getByText(text)).toBeVisible();
  const anns = (await api(`/annotations?${q()}`)).data.annotations as Array<{ text: string; kind: string; at: string }>;
  // `at` is common DateTime (RFC 3339, UTC 'Z'); the real server sends fractional seconds (`…:00.000Z`), so compare the
  // instant (minute entered in the UI) and the UTC suffix, not the exact string.
  const saved = anns.find((a) => a.text === text)!;
  expect(saved.kind).toBe('manual');
  expect(saved.at).toMatch(/Z$/);
  expect(Date.parse(saved.at)).toBe(Date.parse(`${at.slice(0, 16)}:00Z`));
  // Goal creation in step 3 made config_change annotations on the server (admin-api.md).
  expect(anns.some((a) => a.kind === 'config_change')).toBe(true);
  await list.getByRole('button', { name: `${text} 변경 표시 삭제` }).click();
  await expect(page.getByText('변경 표시를 삭제했습니다.')).toBeVisible();
  const left = (await api(`/annotations?${q()}`)).data.annotations as Array<{ text: string }>;
  expect(left.some((a) => a.text === text)).toBe(false);
});

test('9. pages and page detail show the server values (= FX-01: "/" row, sections, transitions)', async () => {
  await page.goto(site(`/pages?${q()}`));
  const res = await api(`/pages?${q()}`);
  const root = (res.data.rows as Array<Record<string, unknown> & { path: string; exit_rate: Ratio }>).find((r) => r.path === '/')!;
  expect({ pv: root.pageviews, entries: root.entries, exits: root.exits, exit: frac(root.exit_rate) }).toEqual({ pv: XP.pageviews, entries: XP.entries, exits: XP.exits, exit: frac(XP.exit_rate) });
  const table = page.getByRole('table', { name: '페이지' });
  const row = rowOf(table, '/');
  await expect(row).toContainText(String(root.pageviews));
  await expect(row).toContainText(frac(root.exit_rate));
  expect(await axe(page)).toEqual([]);

  await row.getByRole('link', { name: '/', exact: true }).click();
  // h1 is the screen title '페이지 상세'; the h2 names the path (PageDetailScreen.tsx) — match the h2 exactly.
  await expect(page.getByRole('heading', { name: '페이지 상세: /', exact: true })).toBeVisible();
  const sec = (await api(`/pages/${encodeURIComponent('/')}/sections?${q()}`)).data.sections as Array<{ id: string; inventory: number; seen: Ratio; exposed: Ratio }>;
  const secTable = page.getByRole('table', { name: '섹션' });
  for (const id of Object.keys(XS)) {
    const s = sec.find((x) => x.id === id)!;
    expect({ inv: s.inventory, seen: frac(s.seen), exposed: frac(s.exposed) }).toEqual({ inv: XS[id].inventory, seen: frac(XS[id].seen), exposed: frac(XS[id].exposed) });
    const r = rowOf(secTable, id);
    await expect(r).toContainText(frac(s.seen));
    await expect(r).toContainText(frac(s.exposed));
  }
  const tr = (await api(`/pages/${encodeURIComponent('/')}/transitions?${q()}`)).data as { next: Array<{ path: string; count: number }>; exits: number };
  expect({ next: tr.next.map((n) => [n.path, n.count]), exits: tr.exits }).toEqual({ next: XT.next.map((n: { path: string; count: number }) => [n.path, n.count]), exits: XT.exits });
  const next = page.getByRole('table', { name: '다음 경로' });
  for (const n of tr.next) await expect(rowOf(next, n.path)).toContainText(String(n.count));
  await expect(page.getByRole('region', { name: '이전·다음 경로 (세션 기준)' }).getByText(`종료 ${tr.exits}`)).toBeVisible();
  expect(await axe(page)).toEqual([]);
});

test('10. goals screen shows the server metrics (= FX-01 G_res, G_soc incl. section contact, G_proj)', async () => {
  await page.goto(site(`/goals?${q()}`));
  const res = await api(`/goal-metrics?${q()}`);
  const byName = new Map((res.data.goals as Array<{ name: string; events: number; sessions: Ratio; visitors: Ratio; by_section: Array<{ path: string; section: string; conversion: Ratio }> }>).map((g) => [g.name, g]));
  for (const g of S1.goals) {
    const m = byName.get(g.name)!;
    const x = XG[g.alias];
    if (x.events !== undefined) expect(m.events).toBe(x.events);
    expect(frac(m.sessions)).toBe(frac(x.sessions));
    if (x.visitors) expect(frac(m.visitors)).toBe(frac(x.visitors));
    const card = page.getByRole('region', { name: g.name, exact: true });
    await expect(group(card, '세션 전환율')).toContainText(frac(m.sessions));
    await expect(group(card, '방문자 전환율')).toContainText(frac(m.visitors));
    await expect(group(card, '목표 이벤트 수 (이벤트 기준)')).toContainText(String(m.events));
  }
  const soc = byName.get('Social channel move')!;
  const contact = soc.by_section.find((r) => r.path === '/' && r.section === 'contact')!;
  expect(frac(contact.conversion)).toBe(frac(XG.G_soc['by_section path=/ section=contact']));
  await expect(rowOf(page.getByRole('table', { name: /^Social channel move: 섹션 노출 대비 전환/ }), '/')).toContainText(frac(contact.conversion));
  expect(await axe(page)).toEqual([]);
});

test('11. sources & devices and data quality show the server rows and counts', async () => {
  await page.goto(site(`/sources?${q()}`));
  const src = await api(`/sources?${q()}`);
  const dev = await api(`/devices?${q()}`);
  await expect(page.getByRole('table', { name: '유입 호스트' }).getByRole('row')).toHaveCount(src.data.referrers.length + 1);
  for (const [caption, key] of [
    ['기기 유형', 'device_type'],
    ['브라우저', 'browser'],
    ['운영체제', 'os'],
    ['뷰포트 구간', 'viewport'],
  ] as const) {
    const rows = dev.data[key] as Array<{ value: string; sessions: number }>;
    const t = page.getByRole('table', { name: caption });
    await expect(t.getByRole('row')).toHaveCount(rows.length + 1);
    for (const r of rows) await expect(t).toContainText(String(r.sessions));
  }
  expect(await axe(page)).toEqual([]);

  await page.goto(site(`/quality?${q()}`));
  const dq = (await api(`/data-quality?${q()}`)).data;
  expect(dq.bot_events).toBe(X['meta.exclusions.bot_events']);
  const excluded = page.getByRole('region', { name: '기본 지표에서 제외된 이벤트 (이벤트 기준)' });
  await expect(group(excluded, '봇 이벤트')).toContainText(String(dq.bot_events));
  await expect(group(excluded, '내부 트래픽 이벤트')).toContainText(String(dq.internal_events));
  await expect(group(page.getByRole('region', { name: '의심·정제 신호 (이벤트 기준)' }), '의심 이벤트')).toContainText(String(dq.suspicious_events));
  await expect(group(page, '체류 스냅숏 비율')).toContainText(frac(dq.engagement_coverage));
  expect(await axe(page)).toEqual([]);
});

test('12. settings: rename + query_allow → redeploy warning; history reloads; key rotation → old key 403, new key 202', async () => {
  await page.goto(site('/settings'));
  await page.getByLabel('사이트 이름').fill('FX-01 S1 renamed');
  // 'ref' is allowed by SiteSettings.query_allow; e.g. 'ref_code' hits the forbidden `(^|_)code(_|$)` pattern and
  // the real server answers 400 forbidden_prop_key (run4).
  await page.getByLabel('쿼리 허용 키 (한 줄에 하나)').fill('ref');
  await page.getByRole('button', { name: '사이트 설정 저장' }).click();
  await expect(page.getByText(/새 스니펫을 사이트에 다시 배포해 주세요/)).toBeVisible();
  const detail = await (await page.request.get(`${base}/api/v1/sites/${siteId}`)).json();
  expect(detail).toMatchObject({ name: 'FX-01 S1 renamed', settings: { query_allow: ['ref'] } });
  const history = page.getByRole('table', { name: '설정 이력' });
  await expect(history.getByRole('row').filter({ hasText: '사이트 설정' }).first()).toBeVisible();

  await page.getByRole('button', { name: '키 교체' }).click();
  await page.getByRole('button', { name: '교체 확인' }).click();
  await expect(page.getByText(/새 키를 발급했습니다/)).toBeVisible();
  const keys = (await (await page.request.get(`${base}/api/v1/sites/${siteId}`)).json()).keys as Array<{ public_key: string; active: boolean }>;
  const fresh = keys.find((k) => k.active)!.public_key;
  expect(fresh).not.toBe(publicKey);
  // One more pageview (new event and page ids, its own path) so the FX-01 numbers above are not touched.
  const one = (key: string) => {
    const b = shiftFixture([fx01.batches[0]!], Date.now())[0]!;
    const events = b.events.map((e) => ({ ...e, id: randomUUID(), page: randomUUID(), path: '/rotation-check' }));
    return fetch(`${base}/api/v1/collect`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=UTF-8', Origin: SITE_ORIGIN, 'User-Agent': b.delivery.agent },
      body: collectBody({ ...b, events }, key, Date.now()),
    });
  };
  expect((await one(publicKey)).status).toBe(403);
  expect((await one(fresh)).status).toBe(202);
  expect(await axe(page)).toEqual([]);
});

test('13. owner/viewer boundary: invite in the UI → accept with the real API → viewer reads, cannot change, owner-only GETs never sent', async ({ browser }) => {
  await page.goto(site('/settings'));
  await page.getByLabel('로그인 ID').fill(VIEWER);
  // The members table also has '<login> 역할' selects (MembersSettings.tsx); the invite form's label is exactly '역할'.
  await page.getByLabel('역할', { exact: true }).selectOption('viewer');
  await page.getByRole('button', { name: '초대' }).click();
  const token = ((await page.getByRole('region', { name: '초대 토큰' }).locator('code').textContent()) ?? '').trim();
  expect(token).toMatch(/^[0-9A-Za-z_-]{32,128}$/);

  const vctx = await browser.newContext();
  const vpage = await vctx.newPage();
  vpage.on('request', (r) => {
    if (/\/(members|internal-ranges|config-history)(\?|$)/.test(new URL(r.url()).pathname)) ownerOnlyGets.push(r.url());
  });
  const accepted = await vpage.request.post(`${base}/api/v1/auth/accept-invite`, { data: { invite_token: token, password: VIEWER_PASSWORD }, headers: { Origin: base } });
  expect(accepted.status()).toBe(200);
  const me = await accepted.json();
  expect(me.memberships).toEqual([{ site_id: siteId, role: 'viewer' }]);

  // Step 12 added one rotation-check pageview (its own session), so FX-01 + 1 here; the viewer screen = the viewer's API.
  const vres = await vpage.request.get(`${base}/api/v1/sites/${siteId}/overview?${q()}`);
  expect(vres.status()).toBe(200);
  const vsessions = (await vres.json()).data.session_basis.sessions as number;
  expect(vsessions).toBe(XO.session_basis.sessions + 1);
  await vpage.goto(site(`/overview?${q()}`));
  await expect(group(vpage.getByRole('region', { name: /세션 기준/ }), '세션')).toContainText(String(vsessions));
  await vpage.goto(site(`/goals?${q()}`));
  await expect(vpage.getByRole('region', { name: S1.goals[0]!.name, exact: true })).toBeVisible();
  await expect(vpage.getByRole('link', { name: '목표 만들기' })).toHaveCount(0);
  await vpage.goto(site('/settings'));
  // QA O-7: the owner-only notice is shown exactly once (SettingsScreen), not repeated by the site section.
  await expect(vpage.getByText('설정은 owner만 바꿀 수 있습니다.')).toHaveCount(1);
  await expect(vpage.getByText('설정은 owner만 바꿀 수 있습니다.')).toBeVisible();
  await expect(vpage.getByRole('button', { name: '사이트 설정 저장' })).toHaveCount(0);
  await expect(vpage.getByRole('heading', { name: '구성원' })).toHaveCount(0);
  const patch = await vpage.request.patch(`${base}/api/v1/sites/${siteId}`, { data: { name: 'viewer edit' }, headers: { Origin: base, 'X-CSRF-Token': me.csrf_token } });
  expect(patch.status()).toBe(403);
  expect((await patch.json()).error).toBe('forbidden');
  expect(ownerOnlyGets).toEqual([]);
  await vctx.close();
});

test('14. session lost on an M2 screen → the next in-app request gets 401 → login with next → back to that screen', async () => {
  await page.goto(site(`/goals?${q()}`));
  await expect(page.getByRole('heading', { name: '목표', exact: true })).toBeVisible();
  // The heading renders before goalMetrics/listGoals answer (GoalsScreen.tsx:135-136); clearing cookies then makes those
  // in-flight requests the 401 (run8 went to login before the menu click). Let the screen finish loading first.
  await expect(page.getByRole('region', { name: S1.goals[0]!.name, exact: true })).toBeVisible();
  await page.waitForLoadState('networkidle');
  await page.context().clearCookies();
  await page.getByRole('navigation', { name: '사이트 메뉴' }).getByRole('link', { name: '페이지' }).click();
  await expect(page.getByRole('heading', { name: '로그인' })).toBeVisible();
  const next = new URL(page.url()).searchParams.get('next')!;
  expect(next).toBe(`/sites/${siteId}/pages?${q()}`);
  await page.getByLabel('로그인 ID').fill(LOGIN);
  await page.getByLabel('비밀번호').fill(PASSWORD);
  await page.getByRole('button', { name: '로그인' }).click();
  await expect(page.getByRole('table', { name: '페이지' })).toBeVisible();
  expect(new URL(page.url()).pathname + new URL(page.url()).search).toBe(next);
  expect(foreign).toEqual([]);
  expect(consoleErrors).toEqual([]);
});
