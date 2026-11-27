// Data quality (query data-quality, M2). Only observable counts: rejections by reason (counted by receive date,
// query-decisions r2 Q9), excluded and cleaned events (E), click without exposure (section-goal clicks, Q5),
// engagement coverage (P), seq gap, memory-ID visitors, clock-adjusted events. Filters are not applied here
// (meta.filters null, Q1), so only the period is sent. No claim of complete PII removal or key authenticity.
import type { ApiClient, DateRange } from '../api/client.ts';
import { useI18n } from '../i18n/I18n.tsx';
import { qualityAttention } from '../lib/attention.ts';
import { REJECTION_KEYS } from '../lib/labels.ts';
import { useResource } from '../lib/resource.ts';
import { AttentionList } from '../ui/AttentionList.tsx';
import { CountBarCell, CountValue, RatioValue } from '../ui/Ratio.tsx';
import { ErrorBlock, LoadingBlock, Notice } from '../ui/States.tsx';
import { hasFilters, RangeForm, type ViewOptions } from './OverviewScreen.tsx';

type Props = {
  api: ApiClient;
  siteId: string;
  range: DateRange;
  options?: ViewOptions;
  onRangeChange: (r: DateRange) => void;
};

export function QualityScreen({ api, siteId, range, options = {}, onRangeChange }: Props) {
  const { m } = useI18n();
  const t = m.quality;
  const { from, to } = range;
  const { state, reload } = useResource(() => api.dataQuality(siteId, { from, to }), [api, siteId, from, to]);
  const d = state.kind === 'ready' ? state.value.data : null;
  const maxRejected = d ? Math.max(0, ...REJECTION_KEYS.map((k) => d.rejected[k])) : 0;

  return (
    <>
      <RangeForm key={`${from}~${to}`} range={range} onApply={onRangeChange} />
      {hasFilters(options.filters) ? <p className="caption">{t.noFilters}</p> : null}
      <Notice tone="info" title={m.overview.scopeTitle}>
        {m.overview.observation}
      </Notice>
      {state.kind === 'loading' ? <LoadingBlock label={t.loading} /> : null}
      {state.kind === 'error' ? <ErrorBlock error={state.error} onRetry={reload} /> : null}
      {state.kind === 'ready' ? (
        <>
          <AttentionList items={qualityAttention(state.value.data)} />
          <section className="card stack" aria-labelledby="dq-rej">
            <h2 id="dq-rej">{t.rejTitle}</h2>
            <p className="caption">{t.rejCaption}</p>
            {maxRejected === 0 ? <p className="muted">{t.rejNone}</p> : null}
            <div className="table-scroll" role="region" aria-label={t.rejTable} tabIndex={0}>
              <table className="data-table">
                <caption>{t.rejTableCaption}</caption>
                <thead>
                  <tr>
                    <th scope="col">{t.colReason}</th>
                    <th scope="col" className="num-col">
                      {t.colCount}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {REJECTION_KEYS.map((k) => (
                    <tr key={k}>
                      <th scope="row">{m.labels.rejection[k]}</th>
                      <td className="num-col">
                        <CountBarCell value={state.value.data.rejected[k]} max={maxRejected} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {maxRejected > 0 ? <p className="caption">{m.common.barNote}</p> : null}
          </section>

          <section className="card stack" aria-label={t.excludedTitle}>
            <h2>{t.excludedTitle}</h2>
            <p className="caption">{t.excludedCaption}</p>
            <p className="caption">{t.excludedCaption2}</p>
            <div className="metric-grid">
              <CountValue label={t.bot} value={state.value.data.bot_events} />
              <CountValue label={t.internal} value={state.value.data.internal_events} />
            </div>
          </section>

          <section className="card stack" aria-label={t.signalsTitle}>
            <h2>{t.signalsTitle}</h2>
            <p className="caption">{t.signalsCaption}</p>
            <div className="metric-grid">
              <CountValue label={t.suspicious} value={state.value.data.suspicious_events} sub={t.suspiciousSub} />
              <CountValue label={t.orphan} value={state.value.data.orphan_events} sub={t.orphanSub} />
              <CountValue label={t.masked} value={state.value.data.masked_path_events} sub={t.collectedBasis} />
              <CountValue label={t.propUnregistered} value={state.value.data.prop_unregistered} sub={t.collectedBasis} />
              <CountValue label={t.propInvalid} value={state.value.data.prop_invalid} sub={t.collectedBasis} />
            </div>
          </section>

          <section className="card stack" aria-labelledby="dq-ratio">
            <h2 id="dq-ratio">{t.ratiosTitle}</h2>
            <div className="metric-grid">
              <RatioValue label={t.coverage} ratio={state.value.data.engagement_coverage} sub={t.coverageSub} bar />
              <RatioValue label={t.seqGap} ratio={state.value.data.seq_gap} sub={t.seqGapSub} bar />
              <RatioValue label={t.memoryId} ratio={state.value.data.memory_id} bar />
              <RatioValue label={t.clock} ratio={state.value.data.clock_adjusted} sub={t.clockSub} bar />
              <CountValue label={t.cwe} value={state.value.data.click_without_exposure} sub={t.cweSub} />
            </div>
            <p className="caption">{t.memoryNote}</p>
          </section>
        </>
      ) : null}
    </>
  );
}
