// Small visual bars placed next to exact numbers. They are aria-hidden: the exact value (and for ratios the fraction,
// server percent and small-sample text) is always in the same cell as text. Bars use one neutral colour; nothing is
// coloured good/bad. Rate bars draw the server rate only and nothing when the denominator is 0.
import type { Ratio, ScrollBuckets } from '@trackmaru/contracts/query';
import { formatCount } from '../lib/format.ts';
import { useI18n } from '../i18n/I18n.tsx';

const pct = (x: number) => `${Math.max(0, Math.min(100, Math.round(x * 1000) / 10))}%`;

/** Length relative to the largest value of the same table (a ranking aid, not a share of a total). */
export function RankBar({ value, max }: { value: number; max: number }) {
  const w = max > 0 && value > 0 ? pct(value / max) : '0%';
  return (
    <span className="rank-bar" aria-hidden="true">
      <span className="bar-fill" style={{ width: w }} />
    </span>
  );
}

/** Fill = server rate. Small samples get a hatched pattern and "n=den" so 1/1 does not read as a settled 100%. */
export function RateBar({ ratio }: { ratio: Ratio }) {
  const { m } = useI18n();
  if (ratio.den === 0 || ratio.rate === null) return null;
  return (
    <span className={ratio.low_sample ? 'rate-bar rate-bar-low' : 'rate-bar'} aria-hidden="true">
      <span className="rate-track">
        <span className="bar-fill" style={{ width: pct(ratio.rate) }} />
      </span>
      {ratio.low_sample ? <span className="rate-n num">{m.format.sampleN(formatCount(ratio.den))}</span> : null}
    </span>
  );
}

const SCROLL_KEYS = ['b0_24', 'b25_49', 'b50_74', 'b75_99', 'b100'] as const;

/** Stacked scroll-depth distribution of the sampling v2 snapshots (bucket / den). Nothing when den is 0. */
export function ScrollBar({ scroll }: { scroll: ScrollBuckets }) {
  if (scroll.den === 0) return null;
  return (
    <span className="scroll-bar" aria-hidden="true">
      {SCROLL_KEYS.map((k, i) => (
        <span key={k} className={`scroll-seg scroll-seg-${i}`} style={{ width: pct(scroll[k] / scroll.den) }} />
      ))}
    </span>
  );
}
