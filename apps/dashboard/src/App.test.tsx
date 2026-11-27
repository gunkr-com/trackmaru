// App routing + auth boot (UX 사용자 여정): auth/state → setup | login | sites → install / overview.
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiError, fakeApi } from './test-support/fake-client.ts';
import { ex, FAKE_STUB, SITE_ID } from './test-support/examples.ts';
import { App } from './App.tsx';

const NOW = new Date('2026-11-20T12:00:00Z');

function go(path: string) {
  window.history.replaceState(null, '', path);
}

beforeEach(() => go('/'));
afterEach(() => go('/'));

function renderApp(over: Parameters<typeof fakeApi>[0] = {}) {
  const api = fakeApi(over);
  const utils = render(<App api={api} stub={FAKE_STUB} apiOrigin="http://localhost:8787" now={() => NOW} />);
  return { ...utils, api };
}

describe('App boot', () => {
  it('setup_required → setup screen', async () => {
    renderApp({ authState: vi.fn(async () => ({ setup_required: true, authenticated: false })) });
    expect(await screen.findByRole('heading', { name: '최초 관리자 만들기' })).toBeInTheDocument();
    expect(window.location.pathname).toBe('/setup');
  });

  it('not authenticated → login with next, then back to the original URL', async () => {
    const user = userEvent.setup();
    go(`/sites/${SITE_ID}/install`);
    const { api } = renderApp({ authState: vi.fn(async () => ({ setup_required: false, authenticated: false })) });
    expect(await screen.findByRole('heading', { name: '로그인' })).toBeInTheDocument();
    expect(window.location.pathname + window.location.search).toBe(`/login?next=%2Fsites%2F${SITE_ID}%2Finstall`);
    await user.type(screen.getByLabelText('로그인 ID'), 'owner.one');
    await user.type(screen.getByLabelText('비밀번호'), 'correct horse battery');
    await user.click(screen.getByRole('button', { name: '로그인' }));
    expect(await screen.findByRole('heading', { name: '설치' })).toBeInTheDocument();
    expect(window.location.pathname).toBe(`/sites/${SITE_ID}/install`);
    expect(api.login).toHaveBeenCalledOnce();
  });

  it('authenticated → me() (csrf) then site list', async () => {
    const { api } = renderApp();
    expect(await screen.findByRole('heading', { name: '사이트' })).toBeInTheDocument();
    expect(api.me).toHaveBeenCalled();
  });

  it('boot failure shows error with retry', async () => {
    const authState = vi.fn().mockRejectedValueOnce(apiError(0, null)).mockResolvedValueOnce(ex.authState());
    const user = userEvent.setup();
    renderApp({ authState });
    await user.click(await screen.findByRole('button', { name: '다시 시도' }));
    expect(await screen.findByRole('heading', { name: '사이트' })).toBeInTheDocument();
  });
});

describe('navigation', () => {
  it('overview without range gets a default 7-day range in the URL', async () => {
    go(`/sites/${SITE_ID}/overview`);
    const { api } = renderApp();
    expect(await screen.findByRole('heading', { name: '개요' })).toBeInTheDocument();
    // NOW is 2026-11-20 04:00 in America/Los_Angeles
    expect(window.location.search).toBe('?from=2026-11-14&to=2026-11-20');
    expect(api.overview).toHaveBeenCalledWith(SITE_ID, { from: '2026-11-14', to: '2026-11-20' });
  });

  it('creating a site goes to its install screen', async () => {
    const user = userEvent.setup();
    renderApp({ listSites: vi.fn(async () => ({ sites: [] })) });
    await user.type(await screen.findByLabelText('사이트 이름'), 'Synthetic A');
    await user.type(screen.getByLabelText('허용 Origin'), 'http://syn-a.localhost:5101');
    await user.click(screen.getByRole('button', { name: '사이트 만들기' }));
    expect(await screen.findByRole('heading', { name: '설치' })).toBeInTheDocument();
    expect(window.location.pathname).toBe(`/sites/${SITE_ID}/install`);
  });

  it('a site the user cannot see → not found (404 does not reveal existence)', async () => {
    const other = '00000000-0000-4000-8000-000000000999';
    go(`/sites/${other}/overview?from=2026-11-14&to=2026-11-20`);
    renderApp({ overview: vi.fn(async () => Promise.reject(apiError(404, 'not_found'))) });
    expect(await screen.findByRole('heading', { name: '페이지를 찾을 수 없습니다' })).toBeInTheDocument();
  });

  it('401 during use → login with next', async () => {
    go(`/sites/${SITE_ID}/overview?from=2026-11-14&to=2026-11-20`);
    renderApp({ overview: vi.fn(async () => Promise.reject(apiError(401, 'unauthenticated'))) });
    expect(await screen.findByRole('heading', { name: '로그인' })).toBeInTheDocument();
    expect(window.location.search).toContain('next=');
  });

  it('browser back restores the previous screen (popstate)', async () => {
    const user = userEvent.setup();
    renderApp();
    await user.click(await screen.findByRole('link', { name: 'Synthetic A' }));
    expect(await screen.findByRole('heading', { name: '개요' })).toBeInTheDocument();
    window.history.back();
    expect(await screen.findByRole('heading', { name: '사이트' })).toBeInTheDocument();
  });

  it('logout clears the session and returns to login', async () => {
    const user = userEvent.setup();
    go(`/sites/${SITE_ID}/install`);
    const { api } = renderApp();
    await screen.findByRole('heading', { name: '설치' });
    await user.click(screen.getByRole('button', { name: '로그아웃' }));
    expect(api.logout).toHaveBeenCalled();
    expect(await screen.findByRole('heading', { name: '로그인' })).toBeInTheDocument();
  });
});

describe('DSH-m04 state hygiene (AGY r1)', () => {
  it('401 during use clears the client CSRF token before showing login', async () => {
    go(`/sites/${SITE_ID}/overview?from=2026-11-14&to=2026-11-20`);
    const { api } = renderApp({ overview: vi.fn(async () => Promise.reject(apiError(401, 'unauthenticated'))) });
    api.setCsrf('stale-token-from-the-old-session');
    expect(await screen.findByRole('heading', { name: '로그인' })).toBeInTheDocument();
    expect(api.getCsrf()).toBeNull();
  });

  it('site list failure on a direct site URL keeps the site context (name, 개요/설치 nav) and offers retry', async () => {
    go(`/sites/${SITE_ID}/install`);
    const listSites = vi.fn().mockRejectedValueOnce(apiError(500, 'internal')).mockResolvedValue(ex.siteList());
    const user = userEvent.setup();
    renderApp({ listSites });
    await screen.findByRole('heading', { name: '설치' });
    const nav = screen.getByRole('navigation', { name: '사이트 메뉴' });
    expect(await within(nav).findByRole('link', { name: '개요' })).toBeInTheDocument();
    expect(within(nav).getByRole('link', { name: '설치' })).toHaveAttribute('aria-current', 'page');
    const bar = screen.getByRole('region', { name: '조회 조건' });
    expect(within(bar).getByText('Synthetic A')).toBeInTheDocument();
    expect(within(bar).getByText(/사이트 목록을 불러오지 못했습니다/)).toBeInTheDocument();
    await user.click(within(bar).getByRole('button', { name: '사이트 목록 다시 불러오기' }));
    await waitFor(() => expect(listSites).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(within(bar).queryByText(/사이트 목록을 불러오지 못했습니다/)).toBeNull());
    expect(within(bar).getByText('Synthetic A')).toBeInTheDocument();
  });

  it('a site list from the previous session that resolves after logout + re-login never replaces the new one', async () => {
    const old = ex.siteList();
    old.sites[0]!.name = 'Old Session Name';
    const fresh = ex.siteList();
    fresh.sites[0]!.name = 'Fresh Name';
    let releaseOld!: () => void;
    const listSites = vi
      .fn()
      .mockImplementationOnce(() => new Promise((r) => (releaseOld = () => r(old))))
      .mockImplementation(async () => fresh);
    go(`/sites/${SITE_ID}/install`);
    const user = userEvent.setup();
    renderApp({ listSites });
    await screen.findByRole('heading', { name: '설치' });
    await user.click(screen.getByRole('button', { name: '로그아웃' }));
    await user.type(await screen.findByLabelText('로그인 ID'), 'owner.one');
    await user.type(screen.getByLabelText('비밀번호'), 'correct horse battery');
    await user.click(screen.getByRole('button', { name: '로그인' }));
    await user.click(await screen.findByRole('link', { name: 'Fresh Name' }));
    const bar = screen.getByRole('region', { name: '조회 조건' });
    expect(await within(bar).findByText('Fresh Name')).toBeInTheDocument();
    releaseOld();
    await new Promise((r) => setTimeout(r, 0));
    expect(within(bar).queryByText('Old Session Name')).toBeNull();
    expect(within(bar).getByText('Fresh Name')).toBeInTheDocument();
  });
});

describe('DSH-m05 viewer role (contracts/admin-api.md: viewer = read only, site creation open to any logged-in user)', () => {
  function viewer() {
    const me = ex.me();
    me.memberships[0]!.role = 'viewer';
    const list = ex.siteList();
    list.sites[0]!.role = 'viewer';
    const detail = ex.siteDetail();
    detail.role = 'viewer';
    return { me: vi.fn(async () => me), listSites: vi.fn(async () => list), getSite: vi.fn(async () => detail) };
  }

  it('viewer sees the site list with role viewer and the create form (allowed by the contract)', async () => {
    renderApp(viewer());
    const table = await screen.findByRole('table', { name: '사이트' });
    expect(within(within(table).getByRole('row', { name: /Synthetic A/ })).getByText('viewer')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '사이트 만들기' })).toBeEnabled();
  });

  it('viewer navigates sites → overview → install; only M1 menus, no owner-only (M2) screens', async () => {
    const user = userEvent.setup();
    const { api } = renderApp(viewer());
    await user.click(await screen.findByRole('link', { name: 'Synthetic A' }));
    expect(await screen.findByRole('heading', { name: '개요' })).toBeInTheDocument();
    expect(api.overview).toHaveBeenCalled();
    const nav = screen.getByRole('navigation', { name: '사이트 메뉴' });
    expect(within(nav).getAllByRole('link').map((a) => a.textContent)).toEqual(['개요', '설치', '사이트 목록']);
    await user.click(within(nav).getByRole('link', { name: '설치' }));
    expect(await screen.findByRole('heading', { name: '설치' })).toBeInTheDocument();
    expect(api.getSite).toHaveBeenCalledWith(SITE_ID);
    expect(screen.queryByRole('link', { name: /설정|멤버|초대|키/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /설정|멤버|초대|키/ })).toBeNull();
  });
});

describe('M2 routing and server stage (query-api.md: M1 server has no M2 routes → hide, never show 404 as "not found")', () => {
  it('M2 screen URL on an M1 server: stage probe via overview, then a "not provided at this stage" notice; no M2 request', async () => {
    go(`/sites/${SITE_ID}/pages?from=2026-11-14&to=2026-11-20`);
    const { api } = renderApp();
    expect(await screen.findByRole('heading', { name: '페이지' })).toBeInTheDocument();
    expect(await screen.findByText('이 서버 단계(M1)에서는 아직 제공되지 않는 화면입니다.')).toBeInTheDocument();
    expect(api.overview).toHaveBeenCalledWith(SITE_ID, { from: '2026-11-14', to: '2026-11-20' });
    expect(api.pages).not.toHaveBeenCalled();
    expect(screen.queryByRole('heading', { name: '페이지를 찾을 수 없습니다' })).toBeNull();
    expect(screen.getByRole('link', { name: '개요로 이동' })).toHaveAttribute('href', `/sites/${SITE_ID}/overview?from=2026-11-14&to=2026-11-20`);
  });

  it('M2 screen without a period gets the default 7 days in the site time zone, keeping filters', async () => {
    go(`/sites/${SITE_ID}/sources?source=`);
    renderApp();
    await screen.findByRole('heading', { name: '유입·기기' });
    expect(window.location.search).toBe('?from=2026-11-14&to=2026-11-20&source=');
  });

  it('M2 server: the probe reveals the M2 menu', async () => {
    go(`/sites/${SITE_ID}/quality?from=2026-11-20&to=2026-11-20`);
    renderApp({ overview: vi.fn(async () => ex.overviewM2()) });
    const nav = await screen.findByRole('navigation', { name: '사이트 메뉴' });
    expect(await within(nav).findByRole('link', { name: '데이터 품질' })).toHaveAttribute('aria-current', 'page');
  });

  it('settings and goal editor URLs are recognised (not "not found")', async () => {
    go(`/sites/${SITE_ID}/goals/new`);
    renderApp();
    expect(await screen.findByRole('heading', { name: '목표 만들기' })).toBeInTheDocument();
    expect(await screen.findByText('이 서버 단계(M1)에서는 아직 제공되지 않는 화면입니다.')).toBeInTheDocument();
  });
});

describe('M2 overview wiring', () => {
  it('compare toggle and filters are written to the URL and sent to the API', async () => {
    go(`/sites/${SITE_ID}/overview?from=2026-11-14&to=2026-11-20`);
    const user = userEvent.setup();
    const { api } = renderApp({ overview: vi.fn(async () => ex.overviewM2()) });
    await user.click(await screen.findByRole('checkbox', { name: '이전 기간과 비교' }));
    expect(window.location.search).toBe('?from=2026-11-14&to=2026-11-20&compare=previous');
    await user.selectOptions(screen.getByLabelText('유입'), 'direct');
    await user.click(screen.getByRole('button', { name: '필터 적용' }));
    expect(window.location.search).toBe('?from=2026-11-14&to=2026-11-20&compare=previous&source=');
    await waitFor(() => expect(api.overview).toHaveBeenLastCalledWith(SITE_ID, { from: '2026-11-14', to: '2026-11-20', compare: true, source: '' }));
  });

  it('owner role from Me.memberships enables the annotation form', async () => {
    go(`/sites/${SITE_ID}/overview?from=2026-11-14&to=2026-11-20`);
    renderApp({ overview: vi.fn(async () => ex.overviewM2()) });
    expect(await screen.findByRole('button', { name: '변경 표시 추가' })).toBeInTheDocument();
  });
});

describe('M2 pages wiring', () => {
  it('pages list → page detail keeps the query state; back returns to the list', async () => {
    go(`/sites/${SITE_ID}/pages?from=2026-11-20&to=2026-11-20&device=desktop`);
    const user = userEvent.setup();
    const { api } = renderApp({ overview: vi.fn(async () => ex.overviewM2()) });
    await user.click(await screen.findByRole('link', { name: '/projects' }));
    expect(window.location.pathname).toBe(`/sites/${SITE_ID}/pages/%2Fprojects`);
    expect(window.location.search).toBe('?from=2026-11-20&to=2026-11-20&device=desktop');
    await screen.findByRole('table', { name: '섹션' });
    expect(api.sections).toHaveBeenCalledWith(SITE_ID, '/projects', { from: '2026-11-20', to: '2026-11-20', device: 'desktop' });
    await user.click(screen.getByRole('link', { name: '페이지 목록으로' }));
    expect(await screen.findByRole('table', { name: '페이지' })).toBeInTheDocument();
  });
});

describe('M2 goals wiring', () => {
  it('owner: goals → 목표 만들기 → save returns to the goals list', async () => {
    go(`/sites/${SITE_ID}/goals?from=2026-11-20&to=2026-11-20`);
    const user = userEvent.setup();
    const { api } = renderApp({ overview: vi.fn(async () => ex.overviewM2()) });
    await user.click((await screen.findAllByRole('link', { name: '목표 만들기' }))[0]!);
    expect(window.location.pathname).toBe(`/sites/${SITE_ID}/goals/new`);
    await user.type(await screen.findByLabelText('이름'), 'Thanks page');
    await user.type(screen.getByLabelText('경로'), '/thanks');
    await user.click(screen.getByRole('button', { name: '저장' }));
    expect(api.createGoal).toHaveBeenCalled();
    expect(window.location.pathname).toBe(`/sites/${SITE_ID}/goals`);
  });
});

describe('M2 sources wiring', () => {
  it('a referrer row filter writes source="" (direct) to the URL', async () => {
    go(`/sites/${SITE_ID}/sources?from=2026-11-20&to=2026-11-20`);
    const user = userEvent.setup();
    renderApp({ overview: vi.fn(async () => ex.overviewM2()) });
    await user.click(await screen.findByRole('button', { name: '직접 / 유입 정보 없음으로 필터' }));
    expect(window.location.search).toBe('?from=2026-11-20&to=2026-11-20&source=');
  });
});

describe('M2 quality wiring', () => {
  it('data quality screen loads with the period only', async () => {
    go(`/sites/${SITE_ID}/quality?from=2026-11-20&to=2026-11-20&device=mobile`);
    const { api } = renderApp({ overview: vi.fn(async () => ex.overviewM2()) });
    expect(await screen.findByRole('table', { name: '거부 사유' })).toBeInTheDocument();
    expect(api.dataQuality).toHaveBeenCalledWith(SITE_ID, { from: '2026-11-20', to: '2026-11-20' });
  });
});

describe('M2 settings wiring', () => {
  it('owner renames the site in settings → the top bar shows the new name (site list reloaded)', async () => {
    go(`/sites/${SITE_ID}/settings`);
    const renamed = ex.siteList();
    renamed.sites[0]!.name = 'Renamed';
    const listSites = vi.fn().mockResolvedValueOnce(ex.siteList()).mockResolvedValue(renamed);
    const user = userEvent.setup();
    renderApp({ overview: vi.fn(async () => ex.overviewM2()), listSites });
    const name = await screen.findByLabelText('사이트 이름');
    await user.clear(name);
    await user.type(name, 'Renamed');
    await user.click(screen.getByRole('button', { name: '사이트 설정 저장' }));
    const bar = screen.getByRole('region', { name: '조회 조건' });
    expect(await within(bar).findByText('Renamed')).toBeInTheDocument();
  });
});

describe('DSH-M2-AUTH01: 401 from any M2 query/admin call → login with next, CSRF and session reset', () => {
  it('pages() 401 on an M2 server → login screen with next = the pages URL', async () => {
    const url = `/sites/${SITE_ID}/pages?from=2026-11-14&to=2026-11-20`;
    go(url);
    renderApp({ overview: vi.fn(async () => ex.overviewM2()), pages: vi.fn(async () => Promise.reject(apiError(401, 'unauthenticated'))) });
    expect(await screen.findByRole('heading', { name: '로그인' })).toBeInTheDocument();
    expect(window.location.pathname + window.location.search).toBe(`/login?next=${encodeURIComponent(url)}`);
  });

  it('updateSite() 401 while saving settings → login, CSRF token cleared', async () => {
    go(`/sites/${SITE_ID}/settings`);
    const user = userEvent.setup();
    const { api } = renderApp({ overview: vi.fn(async () => ex.overviewM2()), updateSite: vi.fn(async () => Promise.reject(apiError(401, 'unauthenticated'))) });
    const name = await screen.findByLabelText('사이트 이름');
    api.setCsrf('token-of-the-expired-session');
    await user.clear(name);
    await user.type(name, 'X');
    await user.click(screen.getByRole('button', { name: '사이트 설정 저장' }));
    expect(await screen.findByRole('heading', { name: '로그인' })).toBeInTheDocument();
    expect(window.location.search).toBe(`?next=${encodeURIComponent(`/sites/${SITE_ID}/settings`)}`);
    expect(api.getCsrf()).toBeNull();
  });

  it('several parallel 401s (detail: sections + transitions) keep the original next', async () => {
    const path = `/sites/${SITE_ID}/pages/${encodeURIComponent('/pricing')}?from=2026-11-14&to=2026-11-20`;
    go(path);
    const r401 = () => vi.fn(async () => Promise.reject(apiError(401, 'unauthenticated')));
    renderApp({ overview: vi.fn(async () => ex.overviewM2()), sections: r401(), transitions: r401(), pages: r401() });
    expect(await screen.findByRole('heading', { name: '로그인' })).toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 50));
    expect(window.location.pathname + window.location.search).toBe(`/login?next=${encodeURIComponent(path)}`);
  });

  it('after re-login the user returns to the original M2 URL', async () => {
    const url = `/sites/${SITE_ID}/quality?from=2026-11-20&to=2026-11-20`;
    go(url);
    const user = userEvent.setup();
    const dataQuality = vi.fn().mockRejectedValueOnce(apiError(401, 'unauthenticated')).mockResolvedValue(ex.dataQuality());
    renderApp({ overview: vi.fn(async () => ex.overviewM2()), dataQuality });
    expect(await screen.findByRole('heading', { name: '로그인' })).toBeInTheDocument();
    await user.type(screen.getByLabelText('로그인 ID'), 'owner.one');
    await user.type(screen.getByLabelText('비밀번호'), 'correct horse battery');
    await user.click(screen.getByRole('button', { name: '로그인' }));
    await waitFor(() => expect(window.location.pathname + window.location.search).toBe(url));
    expect(await screen.findByRole('table', { name: '거부 사유' })).toBeInTheDocument();
  });

  it('a 404 on a sub-item (updateGoal: goal already deleted) keeps its meaning: no site "not found", input kept', async () => {
    go(`/sites/${SITE_ID}/goals/00000000-0000-4000-8000-000000000200`);
    const user = userEvent.setup();
    renderApp({
      overview: vi.fn(async () => ex.overviewM2()),
      listGoals: vi.fn(async () => ({ goals: [ex.goal()] })),
      updateGoal: vi.fn(async () => Promise.reject(apiError(404, 'not_found'))),
    });
    expect(await screen.findByLabelText('이름')).toHaveValue('Resume download click');
    await user.click(screen.getByRole('button', { name: '저장' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: '페이지를 찾을 수 없습니다' })).toBeNull();
    expect(screen.getByRole('heading', { name: '목표 편집' })).toBeInTheDocument();
    expect(window.location.pathname).toBe(`/sites/${SITE_ID}/goals/00000000-0000-4000-8000-000000000200`);
  });
});

describe('DSH-M2-STAGE01 / PROBE01: server stage handling in the app', () => {
  it('M1 server, overview URL with a filter → no filter sent, no 400 error, the M1 overview is shown', async () => {
    go(`/sites/${SITE_ID}/overview?from=2026-11-14&to=2026-11-20&device=mobile`);
    const overview = vi.fn(async (_s: string, q: { device?: string }) => (q.device ? Promise.reject(apiError(400, 'validation_failed', ['/device'])) : ex.overviewM1()));
    renderApp({ overview: overview as never });
    expect(await screen.findByRole('region', { name: /세션 기준/ })).toBeInTheDocument();
    expect(overview.mock.calls.every((c) => !('device' in c[1]))).toBe(true);
    expect(screen.queryByText('입력값을 확인하세요.')).toBeNull();
  });

  it.each([[apiError(503, 'unavailable'), /일시적으로/], [apiError(0, null), /연결하지 못했습니다/]])(
    'stage probe failure %# on an M2 URL → reason + retry; retry reveals the screen',
    async (err, re) => {
      go(`/sites/${SITE_ID}/pages?from=2026-11-14&to=2026-11-20`);
      const user = userEvent.setup();
      const overview = vi.fn().mockRejectedValueOnce(err).mockResolvedValue(ex.overviewM2());
      const { api } = renderApp({ overview });
      expect(await screen.findByRole('heading', { name: '페이지' })).toBeInTheDocument();
      expect(await screen.findByRole('alert')).toHaveTextContent(re);
      expect(screen.queryByText('서버 단계를 확인하는 중')).toBeNull();
      await user.click(screen.getByRole('button', { name: '다시 시도' }));
      await waitFor(() => expect(api.pages).toHaveBeenCalled());
      expect(overview).toHaveBeenCalledTimes(2);
    },
  );
});

describe('QA O-2: changing one’s own access in settings refreshes Me (server still decides permissions)', () => {
  const viewerMe = () => {
    const m = ex.me();
    m.memberships = m.memberships.map((x) => ({ ...x, role: 'viewer' as const }));
    return m;
  };
  it('self demotion → Me reloaded → owner-only sections and controls disappear', async () => {
    go(`/sites/${SITE_ID}/settings`);
    const user = userEvent.setup();
    const me = vi.fn().mockResolvedValueOnce(ex.me()).mockResolvedValue(viewerMe());
    const list = ex.siteList();
    const viewerList = { sites: list.sites.map((s) => ({ ...s, role: 'viewer' as const })) };
    const listSites = vi.fn().mockResolvedValueOnce(list).mockResolvedValue(viewerList);
    renderApp({ overview: vi.fn(async () => ex.overviewM2()), me, listSites });
    await user.selectOptions(await screen.findByLabelText('owner.one 역할'), 'viewer');
    expect(await screen.findByText('구성원·내부 IP 대역·설정 이력은 owner만 볼 수 있습니다.')).toBeInTheDocument();
    expect(me).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('heading', { name: '구성원' })).toBeNull();
    expect(screen.queryByRole('button', { name: '사이트 설정 저장' })).toBeNull();
  });

  it('self removal → no membership for this site → back to the site list', async () => {
    go(`/sites/${SITE_ID}/settings`);
    const user = userEvent.setup();
    const gone = ex.me();
    gone.memberships = [];
    const me = vi.fn().mockResolvedValueOnce(ex.me()).mockResolvedValue(gone);
    const listSites = vi.fn().mockResolvedValueOnce(ex.siteList()).mockResolvedValue({ sites: [] });
    renderApp({ overview: vi.fn(async () => ex.overviewM2()), me, listSites });
    await user.click(await screen.findByRole('button', { name: 'owner.one 내보내기' }));
    await user.click(screen.getByRole('button', { name: '내보내기 확인' }));
    await waitFor(() => expect(window.location.pathname).toBe('/sites'));
    expect(await screen.findByRole('heading', { name: '사이트', level: 1 })).toBeInTheDocument();
  });
});

describe('M3 site deletion wiring', () => {
  it('owner deletes the site in settings → list confirms it is gone → 사이트 목록 without it', async () => {
    go(`/sites/${SITE_ID}/settings`);
    const listSites = vi.fn().mockResolvedValueOnce(ex.siteList()).mockResolvedValue({ sites: [] });
    const user = userEvent.setup();
    const { api } = renderApp({ overview: vi.fn(async () => ex.overviewM2()), listSites });
    await user.type(await screen.findByLabelText('삭제 확인용 이름'), 'Synthetic A');
    await user.click(screen.getByRole('button', { name: '사이트 삭제' }));
    await user.click(await screen.findByRole('button', { name: '사이트 목록으로' }));
    expect(window.location.pathname).toBe('/sites');
    // shell, deletion confirmation, then the shell list reload and the sites screen's own list after leaving
    await waitFor(() => expect(listSites.mock.calls.length).toBeGreaterThanOrEqual(3));
    expect(api.deleteSite).toHaveBeenCalledWith(SITE_ID, { confirm_name: 'Synthetic A' });
    expect(screen.queryByText('Synthetic A')).toBeNull();
  });
});
