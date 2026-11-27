// Visual bars next to exact numbers. They are decorative (aria-hidden) because the exact value is always in the same
// cell as text. Rate bars draw the server rate only; den 0 draws nothing; small samples get a distinct pattern and an
// "n=" label so 1/1 (100%) does not look like a definite result.
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { Ratio } from '@trackmaru/contracts/query';
import { I18nProvider } from '../i18n/I18n.tsx';
import { RankBar, RateBar, ScrollBar } from './Bars.tsx';

const r = (p: Partial<Ratio>): Ratio => ({ num: 1, den: 3, den_type: 'session', low_sample: false, rate: 1 / 3, ...p });
const fill = (el: Element | null) => (el?.querySelector('.bar-fill') as HTMLElement | null)?.style.width;

describe('RankBar', () => {
  it('length is relative to the largest row; 0 has no fill; hidden from assistive tech', () => {
    const { container, rerender } = render(<RankBar value={5} max={10} />);
    const bar = container.querySelector('.rank-bar');
    expect(bar).toHaveAttribute('aria-hidden', 'true');
    expect(fill(bar)).toBe('50%');
    rerender(<RankBar value={0} max={10} />);
    expect(fill(container.querySelector('.rank-bar'))).toBe('0%');
    rerender(<RankBar value={3} max={0} />);
    expect(fill(container.querySelector('.rank-bar'))).toBe('0%');
  });
});

describe('RateBar', () => {
  it('uses the server rate (not num/den)', () => {
    const { container } = render(<RateBar ratio={r({ num: 1, den: 3, rate: 0.5 })} />);
    expect(fill(container.querySelector('.rate-bar'))).toBe('50%');
  });

  it('den 0 / rate null → no bar at all', () => {
    const { container } = render(<RateBar ratio={r({ num: 0, den: 0, rate: null })} />);
    expect(container.querySelector('.rate-bar')).toBeNull();
  });

  it('low sample → distinct pattern and a visible n label (1/1 is not a definite 100%)', () => {
    const { container } = render(<RateBar ratio={r({ num: 1, den: 1, rate: 1, low_sample: true })} />);
    expect(container.querySelector('.rate-bar')).toHaveClass('rate-bar-low');
    expect(screen.getByText('n=1')).toBeInTheDocument();
  });
});

describe('ScrollBar (scroll depth distribution of sampling v2)', () => {
  it('segments are bucket/den of the server buckets; den 0 → nothing', () => {
    const s = { b0_24: 1, b25_49: 1, b50_74: 0, b75_99: 0, b100: 2, den: 4 };
    const { container, rerender } = render(<ScrollBar scroll={s} />);
    const segs = Array.from(container.querySelectorAll('.scroll-seg')) as HTMLElement[];
    expect(segs.map((x) => x.style.width)).toEqual(['25%', '25%', '0%', '0%', '50%']);
    expect(container.querySelector('.scroll-bar')).toHaveAttribute('aria-hidden', 'true');
    rerender(<ScrollBar scroll={{ ...s, b0_24: 0, b25_49: 0, b100: 0, den: 0 }} />);
    expect(container.querySelector('.scroll-bar')).toBeNull();
  });

  it('legend text follows the locale', () => {
    render(
      <I18nProvider initial="en">
        <RateBar ratio={r({ num: 1, den: 1, rate: 1, low_sample: true })} />
      </I18nProvider>,
    );
    expect(screen.getByText('n=1')).toBeInTheDocument();
  });
});
