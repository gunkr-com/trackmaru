// Visual summaries on the analysis screens (2026-11-16 request): traffic chart with series selector, neutral rate bars,
// attention points from real data, ranking bars next to exact numbers. Values stay the server's; nothing is inferred.
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { axeViolations, fakeApi } from '../test-support/fake-client.ts';
import { ex, SITE_ID } from '../test-support/examples.ts';
import { GoalsScreen } from './GoalsScreen.tsx';
import { OverviewScreen } from './OverviewScreen.tsx';
import { PageDetailScreen } from './PageDetailScreen.tsx';
import { PagesScreen } from './PagesScreen.tsx';
import { QualityScreen } from './QualityScreen.tsx';
import { SourcesScreen } from './SourcesScreen.tsx';

const RANGE = { from: '2026-11-20', to: '2026-11-20' };

function overview(over: Parameters<typeof fakeApi>[0] = {}) {
  const api = fakeApi({ overview: vi.fn(async () => ex.overviewM2()), ...over });
  return render(<OverviewScreen api={api} siteId={SITE_ID} range={RANGE} onRangeChange={vi.fn()} onStage={vi.fn()} stage="M2" role="viewer" />);
}

describe('Overview visuals', () => {
  it('traffic card: sessions / visitors / pageviews selector with the counting basis of each', async () => {
    const user = userEvent.setup();
    const { container } = overview();
    const card = await screen.findByRole('region', { name: '트래픽 추이' });
    const group = within(card).getByRole('radiogroup', { name: '표시할 지표' });
    expect(within(group).getAllByRole('radio').map((r) => r.closest('label')?.textContent)).toEqual([
      expect.stringMatching(/^세션/),
      expect.stringMatching(/^방문자/),
      expect.stringMatching(/^페이지뷰/),
    ]);
    await user.click(within(group).getByRole('radio', { name: /방문자/ }));
    expect(within(card).getByRole('img', { name: /일별 방문자/ })).toBeInTheDocument();
    // Daily visitors are counted per day; the card says they are not to be added up.
    expect(within(card).getByText(/더하면/)).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
  });

  it('traffic card starts with the server period totals (visitors, sessions, pageviews), not sums of the daily series', async () => {
    const res = ex.overviewM2();
    res.meta.from = '2026-11-19';
    res.data.session_basis.sessions = 4;
    res.data.session_basis.visitors = 3;
    res.data.event_basis.pageviews = 9;
    // Daily visitors add up to 4, but the same visitor came on both days: the period has 3 visitors.
    res.data.series = [
      { date: '2026-11-19', sessions: 2, visitors: 2, pageviews: 5 },
      { date: '2026-11-20', sessions: 2, visitors: 2, pageviews: 4 },
    ];
    overview({ overview: vi.fn(async () => res) });
    const card = await screen.findByRole('region', { name: '트래픽 추이' });
    const totals = within(card).getByRole('list', { name: '기간 합계' });
    const items = within(totals).getAllByRole('listitem');
    expect(items.map((i) => i.textContent)).toEqual([
      expect.stringMatching(/^수집된 방문자\s*3\s*세션 시작 기준/),
      expect.stringMatching(/^세션\s*4\s*시작일 기준/),
      expect.stringMatching(/^페이지뷰\s*9\s*발생일 기준/),
    ]);
    // The detailed groups below stay the only metric groups (no duplicate accessible names).
    expect(within(totals).queryAllByRole('group')).toHaveLength(0);
    expect(within(screen.getByRole('region', { name: '세션 기준 (시작일)' })).getAllByRole('group', { name: '수집된 방문자' })).toHaveLength(1);
  });

  it('bounce / single page / engaged get neutral rate bars with fraction and small-sample label, no severity words', async () => {
    const { container } = overview();
    const group = await screen.findByRole('region', { name: /세션 기준/ });
    const bounce = within(group).getByRole('group', { name: '이탈 세션 비율 (세션 기준)' });
    expect(bounce).toHaveTextContent('1/3 (33.3%)');
    expect(bounce.querySelector('.rate-bar')).toHaveClass('rate-bar-low');
    expect(within(bounce).getByText('n=3')).toBeInTheDocument();
    expect(container.querySelector('.rate-bar-bad, .rate-bar-good')).toBeNull();
    expect(container.textContent).not.toMatch(/나쁨|좋음|위험|양호|높음|낮음/);
  });

  it('attention points come from the response: small sample (n) and excluded bot events, with the quality link', async () => {
    overview();
    const box = await screen.findByRole('region', { name: '확인할 점' });
    const items = within(box).getAllByRole('listitem');
    expect(items[0]).toHaveTextContent(/표본 적음/);
    expect(items[0]).toHaveTextContent(/세션 3개/);
    expect(items[1]).toHaveTextContent(/봇 이벤트 1건/);
    expect(within(box).getByRole('link', { name: '데이터 품질 화면에서 자세히 보기' })).toBeInTheDocument();
  });

  it('no attention items → a plain statement, not a quality verdict', async () => {
    const res = ex.overviewM2();
    res.data.session_basis.bounce.low_sample = false;
    res.meta.exclusions = { bot_events: 0, internal_events: 0 };
    overview({ overview: vi.fn(async () => res) });
    const box = await screen.findByRole('region', { name: '확인할 점' });
    expect(box).toHaveTextContent('이 기간 응답에 표시할 주의 신호가 없습니다.');
  });
});

describe('ranking and proportion bars next to exact values', () => {
  it('Pages: pageview bars relative to the top row, exit-rate bar, scroll distribution bar; numbers unchanged', async () => {
    const api = fakeApi({ pages: vi.fn(async () => ex.pagesMixed()) });
    const { container } = render(<PagesScreen api={api} siteId={SITE_ID} range={RANGE} onRangeChange={vi.fn()} />);
    const table = await screen.findByRole('table');
    expect(table.querySelectorAll('.rank-bar').length).toBeGreaterThan(0);
    expect(table.querySelector('.rank-bar .bar-fill')).toHaveStyle({ width: '100%' });
    expect(table.querySelectorAll('.rate-bar').length).toBeGreaterThan(0);
    expect(table.querySelectorAll('.scroll-bar').length).toBeGreaterThan(0);
    expect(container.querySelector('img')).toBeNull();
    expect(await axeViolations(container)).toEqual([]);
  });

  it('Sources/devices: session bars per table', async () => {
    const api = fakeApi();
    render(<SourcesScreen api={api} siteId={SITE_ID} range={RANGE} onRangeChange={vi.fn()} />);
    const table = await screen.findByRole('table', { name: '유입 호스트' });
    expect(table.querySelectorAll('.rank-bar').length).toBe(ex.sources().data.referrers.length * 1);
    expect(await screen.findByRole('table', { name: '기기 유형' })).toBeInTheDocument();
    expect(screen.getByRole('table', { name: '기기 유형' }).querySelectorAll('.rank-bar').length).toBe(ex.devices().data.device_type.length);
    expect(screen.getByText(/막대 길이는 이 표에서 가장 큰 값 대비입니다/)).toBeInTheDocument();
  });

  it('Goals: conversion rate bars in the summary and tables', async () => {
    const api = fakeApi();
    const { container } = render(<GoalsScreen api={api} siteId={SITE_ID} range={RANGE} onRangeChange={vi.fn()} role="viewer" />);
    expect((await screen.findAllByRole('group', { name: /세션 전환율/ })).length).toBeGreaterThan(0);
    expect(container.querySelectorAll('.rate-bar').length).toBeGreaterThan(0);
  });

  it('Page detail: section seen/exposed bars and transition count bars', async () => {
    const api = fakeApi();
    render(<PageDetailScreen api={api} siteId={SITE_ID} path="/pricing" range={RANGE} onRangeChange={vi.fn()} />);
    const sections = await screen.findByRole('region', { name: '섹션 표' });
    expect(sections.querySelectorAll('.rate-bar').length).toBeGreaterThan(0);
    const prev = await screen.findAllByRole('table');
    expect(prev.some((t) => t.querySelector('.rank-bar'))).toBe(true);
  });

  it('Quality: attention list + rejection reason bars; all-zero reasons say so', async () => {
    const d = ex.dataQuality();
    d.data.rejected.too_large = 5;
    d.data.rejected.origin_denied = 2;
    d.data.internal_events = 27;
    d.data.orphan_events = 1;
    const api = fakeApi({ dataQuality: vi.fn(async () => d) });
    const { container } = render(<QualityScreen api={api} siteId={SITE_ID} range={RANGE} onRangeChange={vi.fn()} />);
    const box = await screen.findByRole('region', { name: '확인할 점' });
    expect(within(box).getAllByRole('listitem')[0]).toHaveTextContent(/크기 초과 5건/);
    expect(box).toHaveTextContent(/내부 트래픽 이벤트 27건/);
    expect(box).toHaveTextContent(/세션에 속하지 못한 이벤트 1건/);
    expect(screen.getByRole('table', { name: '거부 사유' }).querySelectorAll('.rank-bar').length).toBe(8);
    expect(await axeViolations(container)).toEqual([]);
  });
});
