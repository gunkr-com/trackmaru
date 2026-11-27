// occurred_at (ingest-api §서버 부가값, A-11). Batch-level skew correction; out-of-window → received_at.
import { INGEST } from '@trackmaru/contracts/constants';

export function occurredAt(ts: number, sentAt: number, receivedAt: number): { at: number; adjusted: boolean } {
  const lo = receivedAt - INGEST.clock_skew_past_ms;
  const hi = receivedAt + INGEST.clock_skew_future_ms;
  const inWindow = (t: number) => t >= lo && t <= hi;
  const corrected = ts + (receivedAt - sentAt);
  if (!inWindow(corrected)) return { at: receivedAt, adjusted: true };
  // The raw client clock was outside the window even though the batch offset brought it back (FX-07(j)).
  return { at: corrected, adjusted: !inWindow(ts) };
}
