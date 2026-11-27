// Contract Ratio (common.schema.json): den = 0 → rate null; low_sample when den < LOW_SAMPLE_DEN.
import { METRICS } from '@trackmaru/contracts/constants';

export type DenType = 'session' | 'visitor' | 'pageview' | 'page_instance' | 'section_inventory' | 'section_seen' | 'section_exposed' | 'event' | 'seq_slot';

export interface Ratio<D extends DenType = DenType> {
  num: number;
  den: number;
  den_type: D;
  low_sample: boolean;
  rate: number | null;
}

export function ratio<D extends DenType>(num: number, den: number, den_type: D): Ratio<D> {
  if (num > den) throw new Error(`ratio numerator ${num} > denominator ${den} (${den_type})`);
  return { num, den, den_type, low_sample: den < METRICS.LOW_SAMPLE_DEN, rate: den === 0 ? null : num / den };
}
