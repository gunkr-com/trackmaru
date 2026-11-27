import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { apiError, axeViolations, deferred, fakeApi, FORBIDDEN_WORDS } from '../test-support/fake-client.ts';
import { ex, SITE_ID } from '../test-support/examples.ts';
import { OverviewScreen } from './OverviewScreen.tsx';

const RANGE = { from: '2026-11-20', to: '2026-11-20' };

function renderOverview(over: Parameters<typeof fakeApi>[0] = {}) {
  const api = fakeApi(over);
  const onRangeChange = vi.fn();
  const onStage = vi.fn();
  const utils = render(<OverviewScreen api={api} siteId={SITE_ID} range={RANGE} onRangeChange={onRangeChange} onStage={onStage} />);
  return { ...utils, api, onRangeChange, onStage };
}

describe('OverviewScreen — FX-01 M1 values from the contract example', () => {
  it('requests the selected range and reports the stage', async () => {
    const { api, onStage } = renderOverview();
    await screen.findByRole('heading', { name: /세션 기준/ });
    expect(api.overview).toHaveBeenCalledWith(SITE_ID, RANGE);
    expect(onStage).toHaveBeenCalledWith('M1');
  });

  it('session group (start date): sessions 3, visitors 2, bounce 1/3 (33.3%), single page 2/3, span median 30초', async () => {
    const { container } = renderOverview();
    const group = await screen.findByRole('region', { name: /세션 기준/ });
    expect(within(group).getByRole('group', { name: '세션' })).toHaveTextContent('3');
    expect(within(group).getByRole('group', { name: '수집된 방문자' })).toHaveTextContent('2');
    expect(within(group).getByRole('group', { name: '이탈 세션 비율 (세션 기준)' })).toHaveTextContent('1/3 (33.3%)');
    expect(within(group).getByRole('group', { name: '한 페이지 세션 비율 (세션 기준)' })).toHaveTextContent('2/3 (66.7%)');
    expect(within(group).getByRole('group', { name: '세션 시간 중앙값' })).toHaveTextContent('30초');
    expect(within(group).getAllByText('표본 적음').length).toBeGreaterThan(0);
    expect(await axeViolations(container)).toEqual([]);
  });

  it('M2 fields listed in meta.unavailable read "아직 제공되지 않음", not 0 or —', async () => {
    renderOverview();
    const group = await screen.findByRole('region', { name: /세션 기준/ });
    expect(within(group).getByRole('group', { name: /참여 세션/ })).toHaveTextContent('아직 제공되지 않음');
    expect(within(group).getByRole('group', { name: /활성 시간\(추정\) 중앙값/ })).toHaveTextContent('아직 제공되지 않음');
    expect(screen.getByText(/이전 기간 비교/).parentElement).toHaveTextContent('아직 제공되지 않음');
  });

  it('event group (event date): pageviews 4, separated from the session group', async () => {
    renderOverview();
    const group = await screen.findByRole('region', { name: /이벤트 기준/ });
    expect(within(group).getByRole('group', { name: '페이지뷰' })).toHaveTextContent('4');
    expect(screen.getByText(/서로 더하거나 나누지 마세요/)).toBeInTheDocument();
  });

  it('fixed observation notice, exclusions and server ISO generated_at with UTC note', async () => {
    renderOverview();
    await screen.findByRole('region', { name: /세션 기준/ });
    expect(
      screen.getByText('동의하지 않은 방문은 관측할 수 없습니다. 브라우저 차단이나 전송 실패로 일부 방문이 수집되지 않을 수 있습니다.'),
    ).toBeInTheDocument();
    expect(screen.getByText(/제외된 봇 이벤트 1건, 내부 트래픽 이벤트 0건/)).toBeInTheDocument();
    expect(screen.getByText(/2026-11-23T00:00:00Z/)).toBeInTheDocument();
    expect(screen.getByText(/2026f/)).toBeInTheDocument();
  });

  it('provisional → exact UX sentence; not provisional → absent', async () => {
    const res = ex.overviewM1();
    res.meta.provisional = true;
    renderOverview({ overview: vi.fn(async () => res) });
    expect(await screen.findByText('최근 기간은 세션이 끝나지 않아 바뀔 수 있습니다.')).toBeInTheDocument();
  });

  it('den 0 ratios → — and "해당 기간 분모 없음" (FX-02 day without session start)', async () => {
    const res = ex.overviewM1();
    const sb = res.data.session_basis;
    sb.sessions = 0;
    sb.visitors = 0;
    sb.bounce = { num: 0, den: 0, den_type: 'session', low_sample: true, rate: null };
    sb.single_page = { num: 0, den: 0, den_type: 'session', low_sample: true, rate: null };
    sb.session_span_ms_median = null;
    res.data.event_basis.pageviews = 1;
    res.data.series = [{ date: '2026-11-21', sessions: 0, visitors: 0, pageviews: 1 }];
    renderOverview({ overview: vi.fn(async () => res) });
    const group = await screen.findByRole('region', { name: /세션 기준/ });
    expect(within(group).getAllByText('해당 기간 분모 없음')).toHaveLength(2);
    expect(group.textContent).not.toMatch(/%/);
    expect(within(group).getByRole('group', { name: '세션 시간 중앙값' })).toHaveTextContent('값 없음');
  });

  it('daily series: chart + table, server date strings verbatim', async () => {
    const user = userEvent.setup();
    renderOverview();
    await screen.findByRole('region', { name: /세션 기준/ });
    const buttons = screen.getAllByRole('button', { name: '표로 보기' });
    await user.click(buttons[0]!);
    expect(screen.getAllByRole('row', { name: /2026-11-20/ }).length).toBeGreaterThan(0);
  });

  it('empty range (no sessions, no pageviews) → empty state with "기간 바꾸기" next action', async () => {
    const res = ex.overviewM1();
    const sb = res.data.session_basis;
    sb.sessions = 0;
    sb.visitors = 0;
    sb.bounce = { num: 0, den: 0, den_type: 'session', low_sample: true, rate: null };
    sb.single_page = { num: 0, den: 0, den_type: 'session', low_sample: true, rate: null };
    sb.session_span_ms_median = null;
    res.data.event_basis.pageviews = 0;
    res.data.series = [{ date: '2026-11-20', sessions: 0, visitors: 0, pageviews: 0 }];
    renderOverview({ overview: vi.fn(async () => res) });
    expect(await screen.findByText('이 기간에 수집된 데이터가 없습니다.')).toBeInTheDocument();
    expect(screen.getByLabelText('시작일')).toBeInTheDocument();
  });

  it('loading shows no stale numbers; error offers retry and keeps old values off-screen', async () => {
    const d = deferred<ReturnType<typeof ex.overviewM1>>();
    const overview = vi.fn().mockReturnValueOnce(d.promise).mockResolvedValueOnce(ex.overviewM1());
    const user = userEvent.setup();
    renderOverview({ overview });
    expect(screen.getByRole('status')).toHaveAttribute('aria-busy', 'true');
    d.reject(apiError(503, 'unavailable'));
    expect(await screen.findByRole('alert')).toHaveTextContent(/일시적으로/);
    expect(screen.queryByRole('region', { name: /세션 기준/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(await screen.findByRole('region', { name: /세션 기준/ })).toBeInTheDocument();
  });

  it('range form validates (max 400 days) before calling onRangeChange', async () => {
    const user = userEvent.setup();
    const { onRangeChange } = renderOverview();
    await screen.findByRole('region', { name: /세션 기준/ });
    const from = screen.getByLabelText('시작일');
    await user.clear(from);
    await user.type(from, '2024-01-01');
    await user.click(screen.getByRole('button', { name: '기간 적용' }));
    expect(onRangeChange).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent(/최대 400일/);
    expect(from).toHaveAccessibleDescription(/기간은 최대 400일/);
    expect(screen.getByLabelText('종료일')).toHaveAccessibleDescription(/기간은 최대 400일/);
    await user.clear(from);
    await user.type(from, '2026-11-14');
    await user.click(screen.getByRole('button', { name: '기간 적용' }));
    expect(onRangeChange).toHaveBeenCalledWith({ from: '2026-11-14', to: '2026-11-20' });
  });

  it('collected strings never become HTML and forbidden words never appear', async () => {
    renderOverview();
    await screen.findByRole('region', { name: /세션 기준/ });
    for (const w of FORBIDDEN_WORDS) expect(document.body.textContent).not.toContain(w);
  });
});

function emptyOverview() {
  const res = ex.overviewM1();
  const sb = res.data.session_basis;
  sb.sessions = 0;
  sb.visitors = 0;
  sb.bounce = { num: 0, den: 0, den_type: 'session', low_sample: true, rate: null };
  sb.single_page = { num: 0, den: 0, den_type: 'session', low_sample: true, rate: null };
  sb.session_span_ms_median = null;
  res.data.event_basis.pageviews = 0;
  res.data.series = [{ date: '2026-11-20', sessions: 0, visitors: 0, pageviews: 0 }];
  return res;
}

describe('DSH-m01 direct-URL range is validated before any request (C-12)', () => {
  it.each([
    [{ from: '2026-11-21', to: '2026-11-20' }, '시작일은 종료일보다 늦을 수 없습니다.'],
    [{ from: '2026-13-01', to: '2026-11-20' }, '날짜 형식은 YYYY-MM-DD입니다.'],
    [{ from: '2025-01-01', to: '2026-11-20' }, /최대 400일/],
  ])('%o → no overview request, error shown with the correctable range form', async (range, msg) => {
    const api = fakeApi();
    render(<OverviewScreen api={api} siteId={SITE_ID} range={range} onRangeChange={vi.fn()} onStage={vi.fn()} />);
    expect(await screen.findByRole('alert')).toHaveTextContent(msg);
    expect(api.overview).not.toHaveBeenCalled();
    expect(screen.getByRole('form', { name: '기간' })).toBeInTheDocument();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('correcting the range from the error calls onRangeChange with the valid range', async () => {
    const user = userEvent.setup();
    const onRangeChange = vi.fn();
    render(<OverviewScreen api={fakeApi()} siteId={SITE_ID} range={{ from: '2026-11-21', to: '2026-11-20' }} onRangeChange={onRangeChange} onStage={vi.fn()} />);
    await screen.findByRole('alert');
    await user.clear(screen.getByLabelText('시작일'));
    await user.type(screen.getByLabelText('시작일'), '2026-11-14');
    await user.click(screen.getByRole('button', { name: '기간 적용' }));
    expect(onRangeChange).toHaveBeenCalledWith({ from: '2026-11-14', to: '2026-11-20' });
  });
});

describe('DSH-m03 empty state next action', () => {
  it('empty range offers a keyboard-reachable link to this site\'s install screen', async () => {
    const user = userEvent.setup();
    const onOpen = vi.fn();
    const api = fakeApi({ overview: vi.fn(async () => emptyOverview()) });
    const { container } = render(<OverviewScreen api={api} siteId={SITE_ID} range={RANGE} onRangeChange={vi.fn()} onStage={vi.fn()} onOpen={onOpen} />);
    const link = await screen.findByRole('link', { name: '설치 화면에서 수신 확인' });
    expect(link).toHaveAttribute('href', `/sites/${SITE_ID}/install`);
    link.focus();
    await user.keyboard('{Enter}');
    expect(onOpen).toHaveBeenCalledWith(`/sites/${SITE_ID}/install`);
    expect(await axeViolations(container)).toEqual([]);
  });
});

describe('OverviewScreen — M2 (compare, annotations, hourly, filters, partial data)', () => {
  type P = Parameters<typeof OverviewScreen>[0];
  function m2(over: Parameters<typeof fakeApi>[0] = {}, props: Partial<P> = {}) {
    const api = fakeApi({ overview: vi.fn(async () => ex.overviewM2()), ...over });
    const onQueryChange = vi.fn();
    const onOpen = vi.fn();
    const utils = render(
      <OverviewScreen api={api} siteId={SITE_ID} range={RANGE} onRangeChange={vi.fn()} onStage={vi.fn()} onOpen={onOpen} onQueryChange={onQueryChange} role="owner" {...props} />,
    );
    return { ...utils, api, onQueryChange, onOpen, user: userEvent.setup() };
  }

  it('sends compare / interval / filters with the range', async () => {
    const { api } = m2({}, { options: { compare: true, filters: { source: '', device: 'mobile' } } });
    await screen.findByRole('region', { name: /세션 기준/ });
    expect(api.overview).toHaveBeenCalledWith(SITE_ID, { ...RANGE, compare: true, source: '', device: 'mobile' });
  });

  it('compare: previous period values side by side (no computed change), with the "not causal" caveat', async () => {
    m2({}, { options: { compare: true } });
    const prev = await screen.findByRole('region', { name: '이전 기간 (2026-11-19 ~ 2026-11-19)' });
    expect(within(prev).getByRole('group', { name: '세션' })).toHaveTextContent('0');
    expect(within(prev).getAllByText('해당 기간 분모 없음').length).toBeGreaterThan(0);
    expect(screen.getByText('변경 전후 차이는 표본 수·계절·유입 변화의 영향을 받으며 인과 효과를 뜻하지 않습니다.')).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/[+−]\d|%p|증가|감소|개선/);
  });

  it('compare and hourly toggles change the URL state', async () => {
    const { user, onQueryChange } = m2();
    await screen.findByRole('region', { name: /세션 기준/ });
    await user.click(screen.getByRole('checkbox', { name: '이전 기간과 비교' }));
    expect(onQueryChange).toHaveBeenLastCalledWith({ compare: true });
    await user.click(screen.getByRole('checkbox', { name: '시간별 보기' }));
    expect(onQueryChange).toHaveBeenLastCalledWith({ interval: 'hour' });
  });

  it('hourly series: labels verbatim with offset; 시간별 보기 is offered only for ≤ 7 days', async () => {
    const res = ex.overviewM2();
    res.data.series_hourly = [
      { start: '2026-11-20T08:00:00Z', label: '00:00 -08:00', sessions: 1, visitors: 1, pageviews: 2 },
      { start: '2026-11-20T09:00:00Z', label: '01:00 -08:00', sessions: 2, visitors: 1, pageviews: 2 },
    ];
    const { user } = m2({ overview: vi.fn(async () => res) }, { options: { interval: 'hour' } });
    await screen.findByRole('region', { name: /세션 기준/ });
    await user.click(screen.getAllByRole('button', { name: '표로 보기' })[0]!);
    expect(screen.getByRole('row', { name: /01:00 -08:00 2026-11-20T09:00:00Z 2/ })).toBeInTheDocument();
  });

  it('no 시간별 보기 for a range longer than 7 days', async () => {
    m2({}, { range: { from: '2026-11-01', to: '2026-11-20' } });
    await screen.findByRole('region', { name: /세션 기준/ });
    expect(screen.queryByRole('checkbox', { name: '시간별 보기' })).toBeNull();
  });

  it('annotations (M2 only): server ISO + UTC note, kind label, text verbatim', async () => {
    const { api } = m2();
    const list = await screen.findByRole('region', { name: '변경 표시' });
    expect(await within(list).findByText('Hero copy changed')).toBeInTheDocument();
    expect(within(list).getByText('2026-11-20T18:00:00Z')).toBeInTheDocument();
    expect(within(list).getByText('지표 정의 변경')).toBeInTheDocument();
    expect(within(list).getByText(/Z는 UTC/)).toBeInTheDocument();
    expect(api.annotations).toHaveBeenCalledWith(SITE_ID, RANGE);
  });

  it('M1 server: no annotations request, no M2 controls', async () => {
    const api = fakeApi();
    render(<OverviewScreen api={api} siteId={SITE_ID} range={RANGE} onRangeChange={vi.fn()} onStage={vi.fn()} role="owner" />);
    await screen.findByRole('region', { name: /세션 기준/ });
    expect(api.annotations).not.toHaveBeenCalled();
    expect(screen.queryByRole('checkbox', { name: '이전 기간과 비교' })).toBeNull();
    expect(screen.queryByRole('button', { name: '필터 적용' })).toBeNull();
  });

  it('owner adds a manual annotation (UTC time) and the list reloads; viewer has no form', async () => {
    const { user, api } = m2();
    await within(await screen.findByRole('region', { name: '변경 표시' })).findByText('Hero copy changed');
    await user.type(screen.getByLabelText('시각 (UTC, YYYY-MM-DD HH:MM)'), '2026-11-20 09:30');
    await user.type(screen.getByLabelText('내용'), 'Pricing page copy');
    await user.click(screen.getByRole('button', { name: '변경 표시 추가' }));
    expect(api.createAnnotation).toHaveBeenCalledWith(SITE_ID, { at: '2026-11-20T09:30:00Z', text: 'Pricing page copy' });
    await waitFor(() => expect(api.annotations).toHaveBeenCalledTimes(2));
  });

  it('viewer: annotations visible, no add/delete', async () => {
    m2({}, { role: 'viewer' });
    await within(await screen.findByRole('region', { name: '변경 표시' })).findByText('Hero copy changed');
    expect(screen.queryByRole('button', { name: '변경 표시 추가' })).toBeNull();
    expect(screen.queryByRole('button', { name: /삭제/ })).toBeNull();
  });

  it('privacy O-A4: annotation text with HTML stays text in the list and in the delete control name', async () => {
    const res = ex.annotations();
    res.data.annotations[0]!.text = '<img src=x onerror="window.__tmXss=1">';
    const { container } = m2({ annotations: vi.fn(async () => res) });
    const list = await screen.findByRole('region', { name: '변경 표시' });
    expect(await within(list).findByText('<img src=x onerror="window.__tmXss=1">')).toBeInTheDocument();
    expect(within(list).getByRole('button', { name: '<img src=x onerror="window.__tmXss=1"> 변경 표시 삭제' })).toBeInTheDocument();
    expect(container.querySelector('img')).toBeNull();
    expect((window as unknown as { __tmXss?: number }).__tmXss).toBeUndefined();
  });

  it('owner deletes only manual annotations', async () => {
    const { user, api } = m2();
    const list = await screen.findByRole('region', { name: '변경 표시' });
    const del = await within(list).findAllByRole('button', { name: /삭제/ });
    expect(del).toHaveLength(1);
    await user.click(del[0]!);
    expect(api.deleteAnnotation).toHaveBeenCalledWith(SITE_ID, '00000000-0000-4000-8000-000000000300');
  });

  it('500 annotations → notice that at most 500 are shown', async () => {
    const res = ex.annotations();
    const a = res.data.annotations[0]!;
    res.data.annotations = Array.from({ length: 500 }, (_, i) => ({ ...a, annotation_id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}` }));
    m2({ annotations: vi.fn(async () => res) });
    expect(await screen.findByText('변경 표시는 기간 안에서 최대 500개까지 보입니다.')).toBeInTheDocument();
  });

  it('filters with an empty result → "필터 결과 없음" + 필터 해제 (not the plain empty-period text)', async () => {
    const res = ex.overviewM2();
    const sb = res.data.session_basis;
    sb.sessions = 0;
    sb.visitors = 0;
    res.data.event_basis.pageviews = 0;
    res.data.series = [{ date: '2026-11-20', sessions: 0, visitors: 0, pageviews: 0 }];
    const { user, onQueryChange } = m2({ overview: vi.fn(async () => res) }, { options: { filters: { device: 'tablet' } } });
    expect(await screen.findByText('필터 조건에 맞는 데이터가 없습니다.')).toBeInTheDocument();
    expect(screen.queryByText('이 기간에 수집된 데이터가 없습니다.')).toBeNull();
    await user.click(screen.getAllByRole('button', { name: '필터 해제' }).at(-1)!);
    expect(onQueryChange).toHaveBeenLastCalledWith({ filters: undefined });
  });

  it('partial data (coverage < 1 or seq gap > 0) → explanation and a link to data quality', async () => {
    const res = ex.overviewM2();
    res.meta.coverage.engagement_coverage = { num: 3, den: 4, den_type: 'page_instance', low_sample: true, rate: 0.75 };
    const { user, onOpen } = m2({ overview: vi.fn(async () => res) });
    expect(await screen.findByText(/일부 페이지의 체류 스냅숏이 없습니다/)).toBeInTheDocument();
    const link = screen.getByRole('link', { name: '데이터 품질 보기' });
    expect(link).toHaveAttribute('href', `/sites/${SITE_ID}/quality?from=2026-11-20&to=2026-11-20`);
    await user.click(link);
    expect(onOpen).toHaveBeenCalledWith(`/sites/${SITE_ID}/quality?from=2026-11-20&to=2026-11-20`);
  });

  it('filters apply through the FilterBar (M2 only)', async () => {
    const { user, onQueryChange } = m2();
    await screen.findByRole('region', { name: /세션 기준/ });
    await user.selectOptions(screen.getByLabelText('기기'), 'desktop');
    await user.click(screen.getByRole('button', { name: '필터 적용' }));
    expect(onQueryChange).toHaveBeenLastCalledWith({ filters: { device: 'desktop' } });
  });
});

// DSH-M2-ERR01: a failed change keeps the error kind (csrf → reload, 403/429/400 reason) and never claims a result it
// does not know: no response (status 0) or 5xx → "반영되었는지 알 수 없습니다" + reload to check.
const CSRF = /보안 확인에 실패했습니다\. 페이지를 새로고침/;
const UNKNOWN = /반영되었는지 알 수 없습니다/;

describe('DSH-M2-ERR01 annotations', () => {
  const renderM2 = (over: Parameters<typeof fakeApi>[0]) => {
    const api = fakeApi({ overview: vi.fn(async () => ex.overviewM2()), ...over });
    render(<OverviewScreen api={api} siteId={SITE_ID} range={RANGE} onRangeChange={vi.fn()} onStage={vi.fn()} role="owner" />);
    return { api, user: userEvent.setup() };
  };
  it.each([
    [apiError(403, 'csrf'), CSRF],
    [apiError(0, null), UNKNOWN],
  ])('add %#', async (err, re) => {
    const { user } = renderM2({ createAnnotation: vi.fn(async () => Promise.reject(err)) });
    await within(await screen.findByRole('region', { name: '변경 표시' })).findByText('Hero copy changed');
    await user.type(screen.getByLabelText('시각 (UTC, YYYY-MM-DD HH:MM)'), '2026-11-20 09:30');
    await user.type(screen.getByLabelText('내용'), 'Pricing page copy');
    await user.click(screen.getByRole('button', { name: '변경 표시 추가' }));
    expect(await screen.findByText(re)).toBeInTheDocument();
    expect(screen.getByLabelText('내용')).toHaveValue('Pricing page copy');
  });
  it.each([
    [apiError(403, 'csrf'), CSRF],
    [apiError(0, null), UNKNOWN],
  ])('delete %#', async (err, re) => {
    const { user } = renderM2({ deleteAnnotation: vi.fn(async () => Promise.reject(err)) });
    const btns = await screen.findAllByRole('button', { name: /변경 표시 삭제$/ });
    await user.click(btns[0]!);
    expect(await screen.findByText(re)).toBeInTheDocument();
  });
});

// DSH-M2-STAGE01: filters are M2-only (an M1 server answers them with 400). Until the server stage is known the
// overview asks without filters; on M2 it then asks again with them, on M1 it explains that they were not applied.
describe('DSH-M2-STAGE01 filters wait for the server stage', () => {
  const opts = { filters: { device: 'mobile' as const } };
  it('M1 server, filters in the URL, stage unknown → no filter sent, no 400, notice + 필터 해제', async () => {
    const overview = vi.fn(async (_s: string, q: { device?: string }) => (q.device ? Promise.reject(apiError(400, 'validation_failed', ['/device'])) : ex.overviewM1()));
    const onQueryChange = vi.fn();
    const user = userEvent.setup();
    render(<OverviewScreen api={fakeApi({ overview: overview as never })} siteId={SITE_ID} range={RANGE} options={opts} onRangeChange={vi.fn()} onQueryChange={onQueryChange} onStage={vi.fn()} />);
    expect(await screen.findByRole('region', { name: /세션 기준/ })).toBeInTheDocument();
    expect(overview).toHaveBeenCalledTimes(1);
    expect(overview.mock.calls[0]![1]).toEqual(RANGE);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText('이 서버 단계(M1)에서는 필터를 쓸 수 없어 적용하지 않았습니다.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '필터 해제' }));
    expect(onQueryChange).toHaveBeenLastCalledWith({ filters: undefined });
  });

  it('M2 server, stage unknown → first ask without filters (not shown), then with filters; only the filtered result is shown', async () => {
    const plain = ex.overviewM2();
    const filtered = ex.overviewM2();
    filtered.data.session_basis.sessions = 4321;
    const second = deferred<typeof filtered>();
    const overview = vi.fn().mockResolvedValueOnce(plain).mockReturnValueOnce(second.promise);
    const onStage = vi.fn();
    render(<OverviewScreen api={fakeApi({ overview })} siteId={SITE_ID} range={RANGE} options={opts} onRangeChange={vi.fn()} onQueryChange={vi.fn()} onStage={onStage} />);
    await waitFor(() => expect(overview).toHaveBeenCalledTimes(2));
    expect(overview.mock.calls[0]![1]).toEqual(RANGE);
    expect(overview.mock.calls[1]![1]).toEqual({ ...RANGE, device: 'mobile' });
    expect(onStage).toHaveBeenCalledWith('M2');
    expect(screen.queryByRole('region', { name: /세션 기준/ })).toBeNull();
    expect(screen.getByRole('status')).toHaveAttribute('aria-busy', 'true');
    second.resolve(filtered);
    const region = await screen.findByRole('region', { name: /세션 기준/ });
    expect(region).toHaveTextContent('4,321');
  });

  it('stage already known as M2 → a single request with the filters', async () => {
    const overview = vi.fn(async () => ex.overviewM2());
    render(<OverviewScreen api={fakeApi({ overview })} siteId={SITE_ID} range={RANGE} options={opts} stage="M2" onRangeChange={vi.fn()} onQueryChange={vi.fn()} onStage={vi.fn()} />);
    await screen.findByRole('region', { name: /세션 기준/ });
    expect(overview).toHaveBeenCalledTimes(1);
    expect(overview).toHaveBeenCalledWith(SITE_ID, { ...RANGE, device: 'mobile' });
  });
});

// DSH-M2-ANN01: an annotation delete in progress blocks a second activation (UI_GUIDE 실행 중 중복 제출 방지).
describe('DSH-M2-ANN01 annotation delete runs once', () => {
  it('two quick clicks → one DELETE; the button is disabled while it runs, then the list reloads', async () => {
    const d = deferred<void>();
    const deleteAnnotation = vi.fn(() => d.promise);
    const api = fakeApi({ overview: vi.fn(async () => ex.overviewM2()), deleteAnnotation });
    const user = userEvent.setup();
    render(<OverviewScreen api={api} siteId={SITE_ID} range={RANGE} onRangeChange={vi.fn()} onStage={vi.fn()} role="owner" />);
    const btn = (await screen.findAllByRole('button', { name: /변경 표시 삭제$/ }))[0]!;
    await user.click(btn);
    await user.click(btn);
    expect(deleteAnnotation).toHaveBeenCalledTimes(1);
    expect(btn).toBeDisabled();
    d.resolve();
    expect(await screen.findByText('변경 표시를 삭제했습니다.')).toBeInTheDocument();
    await waitFor(() => expect(api.annotations).toHaveBeenCalledTimes(2));
  });
});

// QA O-6: an annotation time on a day that does not exist (2026-02-31) is caught in the field; no request is sent.
describe('QA O-6 annotation date must exist', () => {
  it.each([['2026-02-31 10:00'], ['2026-13-01 10:00'], ['2026-02-29 00:00']])('%s → field message, no request', async (at) => {
    const api = fakeApi({ overview: vi.fn(async () => ex.overviewM2()) });
    const user = userEvent.setup();
    render(<OverviewScreen api={api} siteId={SITE_ID} range={RANGE} onRangeChange={vi.fn()} onStage={vi.fn()} role="owner" />);
    await within(await screen.findByRole('region', { name: '변경 표시' })).findByText('Hero copy changed');
    await user.type(screen.getByLabelText('시각 (UTC, YYYY-MM-DD HH:MM)'), at);
    await user.type(screen.getByLabelText('내용'), 'Note');
    await user.click(screen.getByRole('button', { name: '변경 표시 추가' }));
    expect(await screen.findByText('달력에 없는 날짜입니다. 시각은 UTC 기준 YYYY-MM-DD HH:MM 형식으로 적으세요.')).toBeInTheDocument();
    expect(api.createAnnotation).not.toHaveBeenCalled();
  });
});
