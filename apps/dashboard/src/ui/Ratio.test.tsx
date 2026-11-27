import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { axeViolations } from '../test-support/fake-client.ts';
import { CountValue, DurationCell, DurationValue, RatioCell, RatioValue } from './Ratio.tsx';

describe('RatioValue', () => {
  it('shows fraction + server percent and names the denominator type', async () => {
    const { container } = render(
      <RatioValue label="이탈 세션" ratio={{ num: 1, den: 3, den_type: 'session', low_sample: false, rate: 1 / 3 }} />,
    );
    expect(screen.getByText('1/3')).toBeInTheDocument();
    expect(screen.getByText('(33.3%)')).toBeInTheDocument();
    expect(screen.getByRole('group', { name: '이탈 세션 (세션 기준)' })).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
  });

  it('low_sample → icon (aria-hidden) + "표본 적음" text', async () => {
    const { container } = render(
      <RatioValue label="이탈 세션" ratio={{ num: 1, den: 3, den_type: 'session', low_sample: true, rate: 1 / 3 }} />,
    );
    expect(screen.getByText('표본 적음')).toBeInTheDocument();
    expect(container.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
    expect(await axeViolations(container)).toEqual([]);
  });

  it('den 0 → — and "해당 기간 분모 없음", no percent anywhere', () => {
    const { container } = render(
      <RatioValue label="이탈 세션" ratio={{ num: 0, den: 0, den_type: 'session', low_sample: true, rate: null }} />,
    );
    expect(screen.getByText('—')).toBeInTheDocument();
    expect(screen.getByText('해당 기간 분모 없음')).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/%/);
  });

  it('null ratio listed in meta.unavailable → "아직 제공되지 않음" (not 0, not —)', () => {
    render(<RatioValue label="참여 세션" ratio={null} unavailable />);
    expect(screen.getByText('아직 제공되지 않음')).toBeInTheDocument();
    expect(screen.queryByText('—')).not.toBeInTheDocument();
  });

  it('null ratio not listed as unavailable → "값 없음"', () => {
    render(<RatioValue label="참여 세션" ratio={null} />);
    expect(screen.getByText('값 없음')).toBeInTheDocument();
  });
});

describe('CountValue / DurationValue', () => {
  it('renders 0 as 0 (a real zero)', () => {
    render(<CountValue label="세션" value={0} />);
    expect(screen.getByText('0')).toBeInTheDocument();
  });
  it('duration null + unavailable vs value', () => {
    const { rerender } = render(<DurationValue label="세션 시간 중앙값" ms={null} unavailable />);
    expect(screen.getByText('아직 제공되지 않음')).toBeInTheDocument();
    rerender(<DurationValue label="세션 시간 중앙값" ms={30000} />);
    expect(screen.getByText('30초')).toBeInTheDocument();
  });
  it('numbers use tabular figures class', () => {
    render(<CountValue label="세션" value={12} />);
    expect(screen.getByText('12')).toHaveClass('num');
  });
});

describe('table cells (M2 tables)', () => {
  it('RatioCell: fraction + server percent, low-sample text, den 0 → — + note; never recomputed', () => {
    const { container } = render(
      <table>
        <tbody>
          <tr>
            <td>
              <RatioCell ratio={{ num: 2, den: 3, den_type: 'session', low_sample: true, rate: 0.5 }} />
            </td>
            <td>
              <RatioCell ratio={{ num: 0, den: 0, den_type: 'session', low_sample: true, rate: null }} />
            </td>
          </tr>
        </tbody>
      </table>,
    );
    const cells = container.querySelectorAll('td');
    expect(cells[0]).toHaveTextContent('2/3 (50.0%)');
    expect(cells[0]).toHaveTextContent('표본 적음');
    expect(cells[1]).toHaveTextContent('—');
    expect(cells[1]).toHaveTextContent('해당 기간 분모 없음');
    expect(cells[1]).not.toHaveTextContent('%');
  });

  it('DurationCell: null → 값 없음, 0 stays 0초', () => {
    render(
      <p>
        <DurationCell ms={null} /> | <DurationCell ms={0} /> | <DurationCell ms={61000} />
      </p>,
    );
    expect(screen.getByText(/값 없음/)).toBeInTheDocument();
    expect(screen.getByText('0초')).toBeInTheDocument();
    expect(screen.getByText('1분 1초')).toBeInTheDocument();
  });
});
