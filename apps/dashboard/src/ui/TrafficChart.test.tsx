// Overview traffic chart: one series at a time (each series keeps its own counting basis), accessible series selector,
// readable axis and values, chart/table switch, and honest handling of missing / zero / single buckets.
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { I18nProvider } from '../i18n/I18n.tsx';
import { axeViolations } from '../test-support/fake-client.ts';
import { niceScale, TrafficChart, type TrafficSeries } from './TrafficChart.tsx';

const series: TrafficSeries[] = [
  {
    id: 'sessions',
    name: '세션',
    title: '일별 세션 (시작일)',
    basis: '시작일 기준',
    points: [
      { label: '2026-11-18', value: 4 },
      { label: '2026-11-19', value: 0 },
      { label: '2026-11-20', value: null },
    ],
  },
  {
    id: 'pageviews',
    name: '페이지뷰',
    title: '일별 페이지뷰 (발생일)',
    basis: '발생일 기준',
    points: [
      { label: '2026-11-18', value: 7 },
      { label: '2026-11-19', value: 2 },
      { label: '2026-11-20', value: 1 },
    ],
  },
];

describe('niceScale (integer count axis)', () => {
  it('keeps a minimum top so very low traffic does not fill the chart', () => {
    expect(niceScale(0)).toEqual({ top: 5, ticks: [0, 5] });
    expect(niceScale(1).top).toBe(5);
    expect(niceScale(3).top).toBe(5);
  });

  it('rounds the top up to a readable step with integer ticks', () => {
    expect(niceScale(7)).toEqual({ top: 10, ticks: [0, 5, 10] });
    expect(niceScale(37).top).toBe(40);
    expect(niceScale(37).ticks).toEqual([0, 20, 40]);
    expect(niceScale(1234).ticks.every((t) => Number.isInteger(t))).toBe(true);
    expect(niceScale(1234).top).toBeGreaterThanOrEqual(1234);
  });
});

describe('TrafficChart', () => {
  it('series selector is a labelled radio group; switching changes chart name and values', async () => {
    const user = userEvent.setup();
    const { container } = render(<TrafficChart heading="트래픽 추이" series={series} />);
    const group = screen.getByRole('radiogroup', { name: '표시할 지표' });
    const sessions = within(group).getByRole('radio', { name: /세션/ });
    expect(sessions).toBeChecked();
    expect(screen.getByRole('img', { name: /일별 세션 \(시작일\)/ })).toBeInTheDocument();
    await user.click(within(group).getByRole('radio', { name: /페이지뷰/ }));
    expect(screen.getByRole('img', { name: /일별 페이지뷰 \(발생일\)/ })).toBeInTheDocument();
    expect(container.querySelectorAll('rect[data-value]')).toHaveLength(3);
    // The basis of the selected series is said in words next to the chart.
    expect(screen.getByText(/발생일 기준/)).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
  });

  it('axis labels and per-bar values are readable text; zero is a visible 0, missing is not drawn as 0', () => {
    const { container } = render(<TrafficChart heading="트래픽 추이" series={series} />);
    const ticks = Array.from(container.querySelectorAll('.tc-ytick')).map((t) => t.textContent);
    expect(ticks).toEqual(['5', '0']);
    const values = Array.from(container.querySelectorAll('.tc-value')).map((v) => v.textContent);
    expect(values).toEqual(['4', '0', '값 없음']);
    // 4 and 0 drawn (0 as a baseline marker), null not drawn.
    const rects = Array.from(container.querySelectorAll('rect[data-value]'));
    expect(rects.map((r) => r.getAttribute('data-value'))).toEqual(['4', '0']);
    expect(rects[1]).toHaveClass('chart-zero');
    expect(screen.getByRole('img').getAttribute('aria-label')).toMatch(/값 없음 1/);
  });

  it('one bucket renders one labelled bar (no line, no empty chart)', () => {
    const one: TrafficSeries[] = [{ id: 'sessions', name: '세션', title: '일별 세션 (시작일)', basis: '시작일 기준', points: [{ label: '2026-11-20', value: 1 }] }];
    const { container } = render(<TrafficChart heading="트래픽 추이" series={one} />);
    expect(container.querySelectorAll('rect[data-value]')).toHaveLength(1);
    expect(container.querySelector('.tc-value')).toHaveTextContent('1');
    expect(container.querySelector('.tc-xtick')).toHaveTextContent('11-20');
    // No selector with a single series.
    expect(screen.queryByRole('radiogroup')).toBeNull();
  });

  it('400 daily buckets: bars never overlap, few axis labels, no per-bar values; zero vs missing still distinct', () => {
    const points = Array.from({ length: 400 }, (_, i) => ({
      label: `2026-${String(1 + Math.floor(i / 31) % 12).padStart(2, '0')}-${String(1 + (i % 28)).padStart(2, '0')}#${i}`,
      key: String(i),
      value: i % 50 === 0 ? null : i % 7 === 0 ? 0 : (i % 13) + 1,
    }));
    const big: TrafficSeries[] = [{ id: 'sessions', name: '세션', title: '일별 세션 (시작일)', basis: '시작일 기준', points }];
    const { container } = render(<TrafficChart heading="트래픽 추이" series={big} />);
    const rects = Array.from(container.querySelectorAll('rect[data-value]'));
    expect(rects).toHaveLength(400 - 8);
    const xs = rects.map((r) => ({ x: Number(r.getAttribute('x')), w: Number(r.getAttribute('width')) }));
    for (let i = 1; i < xs.length; i += 1) expect(xs[i - 1]!.x + xs[i - 1]!.w).toBeLessThanOrEqual(xs[i]!.x);
    expect(container.querySelectorAll('.tc-xtick').length).toBeLessThanOrEqual(8);
    expect(container.querySelectorAll('.tc-value')).toHaveLength(0);
    expect(rects.filter((r) => r.getAttribute('data-value') === '0').every((r) => r.classList.contains('chart-zero'))).toBe(true);
    expect(screen.getByRole('img').getAttribute('aria-label')).toMatch(/400/);
  });

  it('keyboard: arrow keys move between series radios; Enter toggles chart/table with a live aria-controls target', async () => {
    const user = userEvent.setup();
    const three: TrafficSeries[] = [...series, { id: 'visitors', name: '방문자', title: '일별 방문자 (시작일)', basis: '시작일 기준', points: series[0]!.points }];
    render(<TrafficChart heading="트래픽 추이" series={three} />);
    await user.tab();
    expect(screen.getByRole('radio', { name: /세션/ })).toHaveFocus();
    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('radio', { name: /페이지뷰/ })).toBeChecked();
    expect(screen.getByRole('img', { name: /일별 페이지뷰/ })).toBeInTheDocument();
    await user.keyboard('{ArrowLeft}');
    expect(screen.getByRole('radio', { name: /세션/ })).toBeChecked();
    await user.tab();
    const toggle = screen.getByRole('button', { name: '표로 보기' });
    expect(toggle).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('table', { name: '일별 세션 (시작일)' })).toBeInTheDocument();
    expect(document.getElementById(toggle.getAttribute('aria-controls') ?? '')).not.toBeNull();
  });

  it('hourly (DST 25 h day): server labels with UTC offset verbatim on the axis and in the table, plus the UTC start column', async () => {
    const user = userEvent.setup();
    const hourly: TrafficSeries[] = [
      {
        id: 'sessions',
        name: '세션',
        title: '시간별 세션 (시작 시각)',
        basis: '세션 시작 시각 기준',
        points: [
          { key: '2026-11-01T07:00:00Z', label: '00:00 -07:00', detail: '2026-11-01T07:00:00Z', value: 1 },
          { key: '2026-11-01T08:00:00Z', label: '01:00 -07:00', detail: '2026-11-01T08:00:00Z', value: 2 },
          { key: '2026-11-01T09:00:00Z', label: '01:00 -08:00', detail: '2026-11-01T09:00:00Z', value: 0 },
        ],
      },
    ];
    const { container } = render(<TrafficChart heading="트래픽 추이" series={hourly} labelHeader="시각" detailHeader="시작 시각(UTC)" tick={(l) => l} />);
    expect(Array.from(container.querySelectorAll('.tc-xtick')).map((t) => t.textContent)).toContain('01:00 -08:00');
    // Two buckets share the label "01:00" but have distinct keys: both are drawn.
    expect(container.querySelectorAll('rect[data-value]')).toHaveLength(3);
    await user.click(screen.getByRole('button', { name: '표로 보기' }));
    const table = screen.getByRole('table');
    expect(within(table).getByRole('columnheader', { name: '시작 시각(UTC)' })).toBeInTheDocument();
    expect(within(table).getByRole('row', { name: /01:00 -08:00 2026-11-01T09:00:00Z 0/ })).toBeInTheDocument();
    expect(within(table).getByRole('row', { name: /01:00 -07:00 2026-11-01T08:00:00Z 2/ })).toBeInTheDocument();
  });

  it('empty series → message only; custom empty text (hourly) is used', () => {
    const empty: TrafficSeries[] = [{ ...series[0]!, points: [] }];
    const { container, rerender } = render(<TrafficChart heading="트래픽 추이" series={empty} />);
    expect(container.querySelector('svg')).toBeNull();
    expect(screen.getByText('표시할 날짜가 없습니다.')).toBeInTheDocument();
    rerender(<TrafficChart heading="트래픽 추이" series={empty} emptyText="표시할 구간이 없습니다." />);
    expect(screen.getByText('표시할 구간이 없습니다.')).toBeInTheDocument();
  });

  it('all values missing → no bars, every bucket says 값 없음, safe axis', () => {
    const allNull: TrafficSeries[] = [{ ...series[0]!, points: series[0]!.points.map((p) => ({ ...p, value: null })) }];
    const { container } = render(<TrafficChart heading="트래픽 추이" series={allNull} />);
    expect(container.querySelectorAll('rect[data-value]')).toHaveLength(0);
    expect(Array.from(container.querySelectorAll('.tc-value')).map((v) => v.textContent)).toEqual(['값 없음', '값 없음', '값 없음']);
    expect(screen.getByRole('img').getAttribute('aria-label')).toMatch(/값 없음 3/);
    expect(screen.getByText('값 없음 3개 구간은 막대를 그리지 않습니다.')).toBeInTheDocument();
  });

  it('all values 0 → zero markers, the all-zero statement and the small-axis note', () => {
    const zeros: TrafficSeries[] = [{ ...series[0]!, points: series[0]!.points.map((p) => ({ ...p, value: 0 })) }];
    const { container } = render(<TrafficChart heading="트래픽 추이" series={zeros} />);
    expect(container.querySelectorAll('rect.chart-zero')).toHaveLength(3);
    expect(screen.getByText('이 기간 값이 모두 0입니다.')).toBeInTheDocument();
    expect(screen.getByText('값이 작아 세로축을 0–5로 그립니다.')).toBeInTheDocument();
  });

  it('table view keeps exact values and the server labels; the selector still works in table view', async () => {
    const user = userEvent.setup();
    render(<TrafficChart heading="트래픽 추이" series={series} />);
    await user.click(screen.getByRole('button', { name: '표로 보기' }));
    const region = screen.getByRole('region', { name: '일별 세션 (시작일) 표' });
    expect(within(region).getByRole('row', { name: /2026-11-20 값 없음/ })).toBeInTheDocument();
    await user.click(screen.getByRole('radio', { name: /페이지뷰/ }));
    expect(screen.getByRole('region', { name: '일별 페이지뷰 (발생일) 표' })).toBeInTheDocument();
    expect(screen.getByRole('row', { name: /2026-11-18 7/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '차트로 보기' })).toBeInTheDocument();
  });

  it('series notes are shown (e.g. daily visitors cannot be added up)', () => {
    const withNote: TrafficSeries[] = [{ ...series[0]!, note: '날짜끼리 더하지 마세요' }];
    render(<TrafficChart heading="트래픽 추이" series={withNote} />);
    expect(screen.getByText('날짜끼리 더하지 마세요')).toBeInTheDocument();
  });

  it('renders English chrome under the English locale (server labels unchanged)', async () => {
    const user = userEvent.setup();
    render(
      <I18nProvider initial="en">
        <TrafficChart heading="Traffic" series={series} />
      </I18nProvider>,
    );
    expect(screen.getByRole('radiogroup', { name: 'Metric to show' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Show table' }));
    expect(screen.getByRole('row', { name: /2026-11-20 No value/ })).toBeInTheDocument();
  });
});
