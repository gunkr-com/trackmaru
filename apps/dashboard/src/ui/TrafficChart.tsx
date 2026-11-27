// Traffic chart (no chart library): one series at a time, because each overview series has its own counting basis
// (sessions/visitors by session start, pageviews by event date) and must not share an axis with another. Bars and grid
// are a stretched SVG; all text (axis, values, labels) is HTML so it stays crisp at 360px and on desktop.
// Labels are server strings used verbatim (date buckets, hourly labels with UTC offset). null is "no value" and is never
// drawn as 0; 0 is a visible baseline marker. The table view keeps the exact values.
import { useId, useState } from 'react';
import { useI18n } from '../i18n/I18n.tsx';
import { formatCount } from '../lib/format.ts';

/** key: unique row key (defaults to label); detail: optional extra table column (e.g. hourly start in UTC). */
export type ChartPoint = { label: string; value: number | null; key?: string; detail?: string };
/** basis: how this series counts dates (shown next to the title; empty for a plain chart). */
export type TrafficSeries = { id: string; name: string; title: string; basis: string; note?: string; points: ChartPoint[] };

type Props = {
  /** Context of the chart (the card heading); not rendered. */
  heading?: string;
  series: TrafficSeries[];
  /** Table header of the label column (default: date). */
  labelHeader?: string;
  /** Header of the optional detail column; shown only when given. */
  detailHeader?: string;
  /** Axis tick text from the label (default: date without the year, MM-DD; the table keeps the full label). */
  tick?: (label: string) => string;
  /** Text when there are no buckets (default: no dates). */
  emptyText?: string;
};

const W = 1000;
const H = 160;
const MIN_TOP = 5;
const ZERO_H = 2;
/** Per-bar value labels only when they can be read. */
const MAX_VALUE_LABELS = 16;
const DENSE_VALUES = 7;

const dateTick = (label: string) => label.slice(5);

/** Integer axis with a floor of 0–5 (so 1–3 visits do not fill the chart) and two readable steps above it. */
export function niceScale(max: number): { top: number; ticks: number[] } {
  if (!(max > MIN_TOP)) return { top: MIN_TOP, ticks: [0, MIN_TOP] };
  const raw = max / 2;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((f) => f * mag).find((s) => s >= raw)!;
  return { top: step * 2, ticks: [0, step, step * 2] };
}

export function TrafficChart({ series, labelHeader, detailHeader, tick = dateTick, emptyText }: Props) {
  const { m } = useI18n();
  const [selected, setSelected] = useState(series[0]?.id ?? '');
  const [asTable, setAsTable] = useState(false);
  const viewId = useId();
  const groupName = useId();
  const current = series.find((s) => s.id === selected) ?? series[0];
  if (!current || current.points.length === 0) return <p className="muted">{emptyText ?? m.chart.noPoints}</p>;

  const points = current.points;
  const n = points.length;
  const values = points.map((p) => p.value).filter((v): v is number => v !== null);
  const maxValue = values.length ? Math.max(...values) : 0;
  const missing = n - values.length;
  const { top, ticks } = niceScale(maxValue);
  const slot = W / n;
  const barW = Math.min(slot * 0.7, n === 1 ? 64 : 48);
  const showValues = n <= MAX_VALUE_LABELS;
  const longLabels = points.some((p) => tick(p.label).length > 6);
  const step = Math.ceil(n / (longLabels ? 4 : 6));
  const peakIndex = values.length ? points.findIndex((p) => p.value === maxValue) : -1;
  const summary = m.chart.summary(current.title, n, missing, formatCount(maxValue));
  const center = (i: number) => ((i + 0.5) / n) * 100;
  const heightOf = (v: number) => (v === 0 ? ZERO_H : Math.max(ZERO_H, (v / top) * H));

  return (
    <div className="chart tc">
      <div className="chart-toolbar tc-toolbar">
        {series.length > 1 ? (
          <div role="radiogroup" aria-label={m.chart.selector} className="tc-series">
            {series.map((s) => (
              <label key={s.id} className={s.id === current.id ? 'tc-option tc-option-on' : 'tc-option'}>
                <input type="radio" name={groupName} value={s.id} checked={s.id === current.id} onChange={() => setSelected(s.id)} />
                <span>{s.name}</span>
              </label>
            ))}
          </div>
        ) : null}
        <button type="button" className="btn btn-secondary btn-sm" aria-controls={viewId} aria-expanded={asTable} onClick={() => setAsTable((v) => !v)}>
          {asTable ? m.chart.showChart : m.chart.showTable}
        </button>
      </div>
      <p className="tc-basis">
        <strong>{current.title}</strong>
        {current.basis ? ` · ${current.basis}` : null}
      </p>
      {current.note ? <p className="caption">{current.note}</p> : null}
      {/* aria-controls names this wrapper, which exists in both views (DSH-m02). */}
      <div id={viewId}>
        {asTable ? (
          <div className="table-scroll" role="region" aria-label={m.chart.table(current.title)} tabIndex={0}>
            <table className="data-table">
              <caption>{current.title}</caption>
              <thead>
                <tr>
                  <th scope="col">{labelHeader ?? m.chart.dateHeader}</th>
                  {detailHeader ? <th scope="col">{detailHeader}</th> : null}
                  <th scope="col" className="num-col">
                    {current.name}
                  </th>
                </tr>
              </thead>
              <tbody>
                {points.map((p) => (
                  <tr key={p.key ?? p.label}>
                    <th scope="row" className="num">
                      {p.label}
                    </th>
                    {detailHeader ? <td className="num">{p.detail ?? ''}</td> : null}
                    <td className="num num-col">{p.value === null ? m.format.noValue : formatCount(p.value)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <>
            <div className="tc-plot">
              <div className="tc-yaxis" aria-hidden="true">
                {[...ticks].reverse().map((t) => (
                  <span key={t} className="tc-ytick num" style={{ bottom: `${(t / top) * 100}%` }}>
                    {formatCount(t)}
                  </span>
                ))}
              </div>
              <div className="tc-area">
                <svg role="img" aria-label={summary} viewBox={`0 0 ${W} ${H}`} className="tc-svg" preserveAspectRatio="none">
                  {ticks.map((t) => (
                    <line key={t} x1="0" x2={W} y1={H - (t / top) * H} y2={H - (t / top) * H} className={t === 0 ? 'chart-axis' : 'chart-grid'} vectorEffect="non-scaling-stroke" />
                  ))}
                  {points.map((p, i) => {
                    if (p.value === null) return null;
                    const h = heightOf(p.value);
                    return (
                      <rect
                        key={p.key ?? p.label}
                        data-value={p.value}
                        x={i * slot + (slot - barW) / 2}
                        y={H - h}
                        width={barW}
                        height={h}
                        className={p.value === 0 ? 'chart-bar chart-zero' : i === peakIndex ? 'chart-bar chart-peak' : 'chart-bar'}
                      />
                    );
                  })}
                </svg>
                {showValues ? (
                  <div className={n > DENSE_VALUES ? 'tc-values tc-values-dense' : 'tc-values'} aria-hidden="true">
                    {points.map((p, i) => (
                      <span
                        key={p.key ?? p.label}
                        className={p.value === null ? 'tc-value tc-missing' : 'tc-value num'}
                        style={{ left: `${center(i)}%`, bottom: p.value === null ? '0%' : `${(heightOf(p.value) / H) * 100}%` }}
                      >
                        {p.value === null ? m.format.noValue : formatCount(p.value)}
                      </span>
                    ))}
                  </div>
                ) : null}
              </div>
            </div>
            <div className="tc-xaxis" aria-hidden="true">
              {points.map((p, i) =>
                i % step === 0 ? (
                  <span
                    key={p.key ?? p.label}
                    className={`tc-xtick chart-tick num${n > 1 && i === 0 ? ' tc-xtick-start' : ''}${n > 1 && center(i) > 85 ? ' tc-xtick-end' : ''}${(i / step) % 2 === 1 ? ' tc-xtick-odd' : ''}`}
                    style={{ left: `${center(i)}%` }}
                  >
                    {tick(p.label)}
                  </span>
                ) : null,
              )}
            </div>
            <p className="caption tc-notes">
              {values.length > 0 && maxValue === 0 ? m.chart.allZero : peakIndex >= 0 ? m.chart.peak(points[peakIndex]!.label, formatCount(maxValue)) : null}
              {missing > 0 ? <span> {m.chart.missingCount(missing)}</span> : null}
              {values.length > 0 && maxValue < MIN_TOP ? <span> {m.chart.floorNote}</span> : null}
            </p>
          </>
        )}
      </div>
    </div>
  );
}
