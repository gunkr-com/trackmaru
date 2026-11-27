// Sources & devices (query sources + devices, M2). Every row attributes sessions in S to their entry pageview:
// referrer host (null = direct / no referrer), UTM source/medium/campaign of the entry pageview, and the server's
// reduced UA (device type, browser, OS) plus the SDK viewport bucket. Stored slugs are mapped for display; unknown
// values are shown verbatim. Raw UA strings and addresses are never stored or shown. Collected strings are text only.
import type { CountRow } from '@trackmaru/contracts/query';
import type { ApiClient, DateRange } from '../api/client.ts';
import { useI18n } from '../i18n/I18n.tsx';
import type { Messages } from '../i18n/ko.ts';
import { formatCount } from '../lib/format.ts';
import { browserLabel, deviceLabel, osLabel, referrerLabel, utmLabel, viewportLabel } from '../lib/labels.ts';
import { useResource } from '../lib/resource.ts';
import { DEVICES, type Device, type Filters } from '../lib/route.ts';
import { FilterBar } from '../ui/FilterBar.tsx';
import { CountBarCell } from '../ui/Ratio.tsx';
import { ErrorBlock, LoadingBlock } from '../ui/States.tsx';
import { hasFilters, RangeForm, toQuery, type QueryPatch, type ViewOptions } from './OverviewScreen.tsx';

type Props = {
  api: ApiClient;
  siteId: string;
  range: DateRange;
  options?: ViewOptions;
  onRangeChange: (r: DateRange) => void;
  onQueryChange?: (patch: QueryPatch) => void;
};

const maxOf = (xs: number[]) => Math.max(0, ...xs);

function CountTable({
  caption,
  rows,
  label,
  onFilter,
}: {
  caption: string;
  rows: CountRow[];
  label: (v: string, m: Messages) => string;
  onFilter?: (v: string) => void;
}) {
  const { m } = useI18n();
  const t = m.sources;
  if (rows.length === 0) return <p className="muted">{t.emptyTable(caption)}</p>;
  const max = maxOf(rows.map((r) => r.sessions));
  return (
    <div className="table-scroll" role="region" aria-label={m.chart.table(caption)} tabIndex={0}>
      <table className="data-table">
        <caption>{caption}</caption>
        <thead>
          <tr>
            <th scope="col">{t.colValue}</th>
            <th scope="col" className="num-col">
              {t.colSessions}
            </th>
            {onFilter ? <th scope="col">{m.common.filter}</th> : null}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.value}>
              <th scope="row">{label(r.value, m)}</th>
              <td className="num-col">
                <CountBarCell value={r.sessions} max={max} />
              </td>
              {onFilter ? (
                <td>
                  <button type="button" className="btn btn-text" onClick={() => onFilter(r.value)} aria-label={t.filterBy(label(r.value, m))}>
                    {m.common.filter}
                  </button>
                </td>
              ) : null}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function SourcesScreen({ api, siteId, range, options = {}, onRangeChange, onQueryChange }: Props) {
  const { m } = useI18n();
  const t = m.sources;
  const filters = options.filters;
  const key = JSON.stringify(filters ?? {});
  const { from, to } = range;
  const q = () => toQuery({ from, to }, { filters: JSON.parse(key) as Filters });
  const sources = useResource(() => api.sources(siteId, q()), [api, siteId, from, to, key]);
  const devices = useResource(() => api.devices(siteId, q()), [api, siteId, from, to, key]);
  const change = (p: QueryPatch) => onQueryChange?.(p);
  const addFilter = (f: Filters) => change({ filters: { ...(filters ?? {}), ...f } });

  const maxReferrer = sources.state.kind === 'ready' ? maxOf(sources.state.value.data.referrers.map((r) => r.sessions)) : 0;
  const maxUtm = sources.state.kind === 'ready' ? maxOf(sources.state.value.data.utm.map((u) => u.sessions)) : 0;
  const empty =
    sources.state.kind === 'ready' &&
    devices.state.kind === 'ready' &&
    sources.state.value.data.referrers.length === 0 &&
    devices.state.value.data.device_type.length === 0;

  return (
    <>
      <RangeForm key={`${from}~${to}`} range={range} onApply={onRangeChange} />
      <FilterBar key={key} filters={filters} onApply={(f) => change({ filters: hasFilters(f) ? f : undefined })} />
      <p className="caption">{t.caption}</p>
      <p className="caption">{m.common.barNote}</p>

      {empty ? (
        hasFilters(filters) ? (
          <div className="empty card">
            <p>{m.common.noFilterMatch}</p>
            <p>
              <button type="button" className="btn btn-secondary" onClick={() => change({ filters: undefined })}>
                {m.common.clearFilters}
              </button>
            </p>
          </div>
        ) : (
          <p className="empty">{t.noSessions}</p>
        )
      ) : null}

      <section className="card stack" aria-labelledby="src-h">
        <h2 id="src-h">{t.sourcesTitle}</h2>
        {sources.state.kind === 'loading' ? <LoadingBlock label={t.loadingSources} /> : null}
        {sources.state.kind === 'error' ? <ErrorBlock error={sources.state.error} onRetry={sources.reload} /> : null}
        {sources.state.kind === 'ready' && sources.state.value.data.referrers.length > 0 ? (
          <div className="table-scroll" role="region" aria-label={m.chart.table(t.referrers)} tabIndex={0}>
            <table className="data-table">
              <caption>{t.referrers}</caption>
              <thead>
                <tr>
                  <th scope="col">{t.referrers}</th>
                  <th scope="col" className="num-col">
                    {t.colSessions}
                  </th>
                  <th scope="col" className="num-col">
                    {t.colVisitors}
                  </th>
                  <th scope="col">{m.common.filter}</th>
                </tr>
              </thead>
              <tbody>
                {sources.state.value.data.referrers.map((r) => (
                  <tr key={r.host ?? '(direct)'}>
                    <th scope="row" className="path-cell">
                      {referrerLabel(r.host, m)}
                    </th>
                    <td className="num-col">
                      <CountBarCell value={r.sessions} max={maxReferrer} />
                    </td>
                    <td className="num num-col">{formatCount(r.visitors)}</td>
                    <td>
                      <button type="button" className="btn btn-text" onClick={() => addFilter({ source: r.host ?? '' })} aria-label={t.filterBy(referrerLabel(r.host, m))}>
                        {m.common.filter}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
        {sources.state.kind === 'ready' ? (
          sources.state.value.data.utm.length === 0 ? (
            <p className="muted">{t.noUtm}</p>
          ) : (
            <div className="table-scroll" role="region" aria-label={m.chart.table('UTM')} tabIndex={0}>
              <table className="data-table">
                <caption>UTM</caption>
                <thead>
                  <tr>
                    <th scope="col">{t.utmSource}</th>
                    <th scope="col">{t.utmMedium}</th>
                    <th scope="col">{t.utmCampaign}</th>
                    <th scope="col" className="num-col">
                      {t.colSessions}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {sources.state.value.data.utm.map((u, i) => (
                    <tr key={`${i}-${u.source}-${u.medium}-${u.campaign}`}>
                      <th scope="row">{utmLabel(u.source, m)}</th>
                      <td>{utmLabel(u.medium, m)}</td>
                      <td>{utmLabel(u.campaign, m)}</td>
                      <td className="num-col">
                        <CountBarCell value={u.sessions} max={maxUtm} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        ) : null}
      </section>

      <section className="card stack" aria-labelledby="dev-h">
        <h2 id="dev-h">{t.devicesTitle}</h2>
        <p className="caption">{t.devicesCaption}</p>
        {devices.state.kind === 'loading' ? <LoadingBlock label={t.loadingDevices} /> : null}
        {devices.state.kind === 'error' ? <ErrorBlock error={devices.state.error} onRetry={devices.reload} /> : null}
        {devices.state.kind === 'ready' ? (
          <div className="frames">
            <CountTable
              caption={t.deviceType}
              rows={devices.state.value.data.device_type}
              label={deviceLabel}
              onFilter={(v) => {
                if ((DEVICES as readonly string[]).includes(v)) addFilter({ device: v as Device });
              }}
            />
            <CountTable caption={t.browser} rows={devices.state.value.data.browser} label={browserLabel} />
            <CountTable caption={t.os} rows={devices.state.value.data.os} label={osLabel} />
            <CountTable caption={t.viewport} rows={devices.state.value.data.viewport} label={viewportLabel} />
          </div>
        ) : null}
      </section>
    </>
  );
}
