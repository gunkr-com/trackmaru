// Metric value cells. 0 is a real zero; null is "값 없음" or, when the server lists the field in
// meta.unavailable, "아직 제공되지 않음". Ratios show fraction + server percent and never recompute. Text follows the locale.
import type { Ratio } from '@trackmaru/contracts/query';
import type { ReactNode } from 'react';
import { useI18n } from '../i18n/I18n.tsx';
import { denTypeLabel, formatCount, formatDurationMs, ratioParts } from '../lib/format.ts';
import { RankBar, RateBar } from './Bars.tsx';

function Missing({ unavailable }: { unavailable?: boolean | undefined }) {
  const { m } = useI18n();
  return <span className="metric-missing">{unavailable ? m.format.unavailable : m.format.noValue}</span>;
}

export function LowSampleBadge() {
  const { m } = useI18n();
  return (
    <span className="badge badge-warn">
      <svg aria-hidden="true" focusable="false" width="12" height="12" viewBox="0 0 12 12">
        <path d="M6 1.5 11 10.5H1Z" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
        <path d="M6 5v2.5M6 9v.01" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
      {m.format.lowSample}
    </span>
  );
}

function Metric({ name, label, children, sub }: { name: string; label: string; children: ReactNode; sub?: ReactNode }) {
  return (
    <div role="group" aria-label={name} className="metric">
      <span className="metric-label">{label}</span>
      <span className="metric-value">{children}</span>
      {sub ? <span className="metric-sub">{sub}</span> : null}
    </div>
  );
}

export function RatioValue({
  label,
  ratio,
  unavailable,
  sub,
  bar = false,
}: {
  label: string;
  ratio: Ratio | null;
  unavailable?: boolean;
  sub?: ReactNode;
  /** Neutral rate bar under the value (server rate; nothing for den 0). */
  bar?: boolean;
}) {
  const { m } = useI18n();
  if (ratio === null) {
    return (
      <Metric name={label} label={label} sub={sub}>
        <Missing unavailable={unavailable} />
      </Metric>
    );
  }
  const p = ratioParts(ratio, m);
  return (
    <Metric name={`${label} (${denTypeLabel(ratio.den_type, m)})`} label={label} sub={sub}>
      {p.den0 ? (
        <>
          <span className="num big">—</span> <span className="metric-note">{p.note}</span>
        </>
      ) : (
        <>
          <span className="num big">{p.fraction}</span> <span className="num pct">({p.percent})</span>
        </>
      )}
      {ratio.low_sample && !p.den0 ? (
        <>
          {' '}
          <LowSampleBadge />
        </>
      ) : null}
      {bar ? <RateBar ratio={ratio} /> : null}
    </Metric>
  );
}

export function CountValue({ label, value, sub }: { label: string; value: number | null; sub?: ReactNode }) {
  return (
    <Metric name={label} label={label} sub={sub}>
      {value === null ? <Missing /> : <span className="num big">{formatCount(value)}</span>}
    </Metric>
  );
}

export function DurationValue({ label, ms, unavailable, sub }: { label: string; ms: number | null; unavailable?: boolean; sub?: ReactNode }) {
  const { m } = useI18n();
  return (
    <Metric name={label} label={label} sub={sub}>
      {ms === null ? <Missing unavailable={unavailable} /> : <span className="num big">{formatDurationMs(ms, m)}</span>}
    </Metric>
  );
}

/** Table cell: server fraction + percent; den 0 → — + note; low sample as text (never colour only). */
export function RatioCell({ ratio, bar = false }: { ratio: Ratio; bar?: boolean }) {
  const { m } = useI18n();
  const p = ratioParts(ratio, m);
  if (p.den0) {
    return (
      <span className="ratio-cell">
        <span className="num">—</span> <span className="metric-note">{p.note}</span>
      </span>
    );
  }
  return (
    <span className="ratio-cell">
      <span className="num">
        {p.fraction} ({p.percent})
      </span>
      {ratio.low_sample ? (
        <>
          {' '}
          <LowSampleBadge />
        </>
      ) : null}
      {bar ? <RateBar ratio={ratio} /> : null}
    </span>
  );
}

/** Table cell: null → 값 없음 (no snapshot), 0 stays a real 0. */
export function DurationCell({ ms }: { ms: number | null }) {
  const { m } = useI18n();
  return ms === null ? <span className="metric-missing">{m.format.noValue}</span> : <span className="num">{formatDurationMs(ms, m)}</span>;
}

/** Table count cell with a ranking bar relative to the table's largest value; the exact number stays as text. */
export function CountBarCell({ value, max }: { value: number; max: number }) {
  return (
    <span className="count-bar-cell">
      <span className="num">{formatCount(value)}</span>
      <RankBar value={value} max={max} />
    </span>
  );
}
