// Single-series chart with a table alternative: a thin wrapper over TrafficChart (same axis, value labels and
// missing/zero handling). Labels are server strings used verbatim; null values are not drawn and read "값 없음".
import { TrafficChart, type ChartPoint } from './TrafficChart.tsx';

export type SeriesPoint = ChartPoint;

type Props = {
  title: string;
  valueLabel: string;
  points: ChartPoint[];
  labelHeader?: string;
  detailHeader?: string;
  tick?: (label: string) => string;
};

export function SeriesChart({ title, valueLabel, points, labelHeader, detailHeader, tick }: Props) {
  return (
    <TrafficChart
      series={[{ id: 'value', name: valueLabel, title, basis: '', points }]}
      labelHeader={labelHeader}
      detailHeader={detailHeader}
      {...(tick ? { tick } : {})}
    />
  );
}
