import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { axeViolations } from '../test-support/fake-client.ts';
import { SeriesChart } from './SeriesChart.tsx';

const points = [
  { label: '2026-11-18', value: 4 },
  { label: '2026-11-19', value: 0 },
  { label: '2026-11-20', value: null },
];

describe('SeriesChart (chart + table alternative, UI_GUIDE 컴포넌트)', () => {
  it('chart has an accessible name; table toggle is keyboard reachable and announced', async () => {
    const user = userEvent.setup();
    const { container } = render(<SeriesChart title="일별 페이지뷰" valueLabel="페이지뷰" points={points} />);
    expect(screen.getByRole('img', { name: /일별 페이지뷰/ })).toBeInTheDocument();
    await user.tab();
    const toTable = screen.getByRole('button', { name: '표로 보기' });
    expect(toTable).toHaveFocus();
    await user.keyboard('{Enter}');
    const table = screen.getByRole('table', { name: '일별 페이지뷰' });
    expect(within(table).getAllByRole('row')).toHaveLength(4);
    expect(await axeViolations(container)).toEqual([]);
  });

  it('server date labels are shown verbatim; 0 stays 0; null shows "값 없음" and is not drawn', async () => {
    const user = userEvent.setup();
    const { container } = render(<SeriesChart title="일별 페이지뷰" valueLabel="페이지뷰" points={points} />);
    expect(container.querySelectorAll('rect[data-value]')).toHaveLength(2); // 4 and 0 drawn, null not drawn
    await user.click(screen.getByRole('button', { name: '표로 보기' }));
    expect(screen.getByRole('row', { name: /2026-11-19/ })).toHaveTextContent('0');
    expect(screen.getByRole('row', { name: /2026-11-20/ })).toHaveTextContent('값 없음');
  });

  it('empty series renders no chart lines, only the empty message', () => {
    const { container } = render(<SeriesChart title="일별 페이지뷰" valueLabel="페이지뷰" points={[]} />);
    expect(container.querySelector('svg')).toBeNull();
    expect(screen.getByText('표시할 날짜가 없습니다.')).toBeInTheDocument();
  });
});

describe('DSH-m02 toggle aria-controls never dangles', () => {
  it('the element named by aria-controls exists in chart view and in table view', async () => {
    const user = userEvent.setup();
    render(<SeriesChart title="일별 페이지뷰" valueLabel="페이지뷰" points={points} />);
    const toggle = screen.getByRole('button', { name: '표로 보기' });
    const target = () => document.getElementById(toggle.getAttribute('aria-controls') ?? '');
    expect(toggle.getAttribute('aria-controls')).toBeTruthy();
    expect(target()).not.toBeNull();
    expect(within(target()!).getByRole('img', { name: /일별 페이지뷰/ })).toBeInTheDocument();
    await user.click(toggle);
    expect(target()).not.toBeNull();
    expect(within(target()!).getByRole('table')).toBeInTheDocument();
  });
});

describe('hourly series (HourlyPoint label "HH:00 ±HH:MM", repeated across days)', () => {
  const hourly = [
    { key: '2026-11-01T07:00:00Z', label: '00:00 -07:00', value: 1, detail: '2026-11-01T07:00:00Z' },
    { key: '2026-11-01T08:00:00Z', label: '01:00 -07:00', value: 2, detail: '2026-11-01T08:00:00Z' },
    { key: '2026-11-01T09:00:00Z', label: '01:00 -08:00', value: 0, detail: '2026-11-01T09:00:00Z' },
    { key: '2026-11-02T08:00:00Z', label: '00:00 -08:00', value: null, detail: '2026-11-02T08:00:00Z' },
  ];

  it('axis ticks show the server label verbatim (offset kept), table has 시각 + server start (UTC) columns', async () => {
    const user = userEvent.setup();
    const { container } = render(
      <SeriesChart title="시간별 세션" valueLabel="세션" points={hourly} labelHeader="시각" detailHeader="시작 시각(UTC)" tick={(l) => l} />,
    );
    expect(Array.from(container.querySelectorAll('.chart-tick')).map((t) => t.textContent)).toContain('01:00 -08:00');
    await user.click(screen.getByRole('button', { name: '표로 보기' }));
    const table = screen.getByRole('table');
    expect(within(table).getByRole('columnheader', { name: '시각' })).toBeInTheDocument();
    expect(within(table).getByRole('columnheader', { name: '시작 시각(UTC)' })).toBeInTheDocument();
    expect(within(table).getByRole('row', { name: /01:00 -08:00 2026-11-01T09:00:00Z 0/ })).toBeInTheDocument();
    expect(within(table).getAllByRole('row')).toHaveLength(5);
  });
});
