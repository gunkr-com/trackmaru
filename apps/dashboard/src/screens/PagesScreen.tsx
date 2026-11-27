// Pages (query pages, M2). Each column has a fixed cohort (PageRow): pageviews, visitors, time medians, scroll and
// engagement coverage are P (page instances whose pageview is in range); entries, exits and exit rate are S
// (sessions starting in range, exits == exit_rate.num). Values are the server's; rows are pageviews ↓ → path ↑
// (query-decisions r2 Q7) and at most `limit` (500) of `total_rows`. Paths are collected strings: text only.
import type { MouseEvent } from 'react';
import type { ApiClient, DateRange } from '../api/client.ts';
import { useI18n } from '../i18n/I18n.tsx';
import { ko, type Messages } from '../i18n/ko.ts';
import { formatCount } from '../lib/format.ts';
import { useResource } from '../lib/resource.ts';
import { buildPath, type Filters } from '../lib/route.ts';
import { FilterBar } from '../ui/FilterBar.tsx';
import { ScrollBar } from '../ui/Bars.tsx';
import { CountBarCell, DurationCell, RatioCell } from '../ui/Ratio.tsx';
import { ErrorBlock, LoadingBlock } from '../ui/States.tsx';
import { hasFilters, RangeForm, toQuery, type QueryPatch, type ViewOptions } from './OverviewScreen.tsx';
import type { PageRow } from '@trackmaru/contracts/query';

export const COHORT_NOTE = ko.pages.cohortNote;

/** MET-16 wording (contract 2, UX_GUIDE "문구와 수치"). The 100 ms is a minimum gap between samples, not a period. */
export const SCROLL_NOTE = ko.pages.scrollNote;

function excludedNote(e: PageRow['scroll_excluded'], m: Messages): string {
  const parts: string[] = [];
  if (e.sampling_1 > 0) parts.push(m.pages.prevSdk(formatCount(e.sampling_1)));
  if (e.unknown > 0) parts.push(m.pages.unknownSdk(formatCount(e.unknown)));
  return parts.length ? m.pages.excluded(parts.join(' · ')) : '';
}

// Four row states. The server's three fields are shown as they are: nothing is added up or recomputed here, and
// "no sampling v2 data" (den 0 with exclusions) is never shown as "no snapshot".
export function scrollText(r: Pick<PageRow, 'scroll' | 'scroll_excluded'>, m: Messages = ko): string {
  const s = r.scroll;
  const note = excludedNote(r.scroll_excluded, m);
  if (s.den === 0) return note ? m.pages.noV2(note) : m.pages.noSnapshot;
  const dist = `0–24% ${formatCount(s.b0_24)} · 25–49% ${formatCount(s.b25_49)} · 50–74% ${formatCount(s.b50_74)} · 75–99% ${formatCount(s.b75_99)} · 100% ${formatCount(s.b100)} ${m.pages.snapshots(s.den)}`;
  return note ? `${dist} · ${note}` : dist;
}

export function linkHandler(onOpen: ((p: string) => void) | undefined, href: string) {
  return (e: MouseEvent<HTMLAnchorElement>) => {
    if (!onOpen || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    onOpen(href);
  };
}

type Props = {
  api: ApiClient;
  siteId: string;
  range: DateRange;
  options?: ViewOptions;
  onRangeChange: (r: DateRange) => void;
  onQueryChange?: (patch: QueryPatch) => void;
  onOpen?: (path: string) => void;
};

export function PagesScreen({ api, siteId, range, options = {}, onRangeChange, onQueryChange, onOpen }: Props) {
  const { m } = useI18n();
  const t = m.pages;
  const filters = options.filters;
  const key = JSON.stringify(filters ?? {});
  const { from, to } = range;
  const { state, reload } = useResource(() => api.pages(siteId, toQuery({ from, to }, { filters: JSON.parse(key) as Filters })), [api, siteId, from, to, key]);
  const change = (p: QueryPatch) => onQueryChange?.(p);
  // Ranking bars are relative to the largest row of this table.
  const rows = state.kind === 'ready' ? state.value.data.rows : [];
  const maxPageviews = Math.max(0, ...rows.map((r) => r.pageviews));
  const maxEntries = Math.max(0, ...rows.map((r) => r.entries));

  return (
    <>
      <RangeForm key={`${from}~${to}`} range={range} onApply={onRangeChange} />
      <FilterBar key={key} filters={filters} onApply={(f) => change({ filters: hasFilters(f) ? f : undefined })} />
      <p className="caption">{t.cohortNote}</p>
      {state.kind === 'loading' ? <LoadingBlock label={t.loading} /> : null}
      {state.kind === 'error' ? <ErrorBlock error={state.error} onRetry={reload} /> : null}
      {state.kind === 'ready' && state.value.data.rows.length === 0 ? (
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
          <p className="empty">{t.none}</p>
        )
      ) : null}
      {state.kind === 'ready' && state.value.data.rows.length > 0 ? (
        <div className="card">
          {state.value.data.total_rows > state.value.data.rows.length ? (
            <p className="caption">{t.truncated(formatCount(state.value.data.total_rows), formatCount(state.value.data.rows.length))}</p>
          ) : null}
          <div className="table-scroll" role="region" aria-label={t.tableName} tabIndex={0}>
            <table className="data-table">
              <caption className="sr-only">{t.caption}</caption>
              <thead>
                <tr>
                  <th scope="col">{m.common.pathCol}</th>
                  <th scope="col">{t.colGroup}</th>
                  <th scope="col" className="num-col">
                    {t.colPageviews}
                  </th>
                  <th scope="col" className="num-col">
                    {t.colVisitors}
                  </th>
                  <th scope="col" className="num-col">
                    {t.colEntries}
                  </th>
                  <th scope="col" className="num-col">
                    {t.colExits}
                  </th>
                  <th scope="col">{t.colExitRate}</th>
                  <th scope="col">{t.colActive}</th>
                  <th scope="col">{t.colVisible}</th>
                  <th scope="col">{t.colScroll}</th>
                  <th scope="col">{t.colCoverage}</th>
                </tr>
              </thead>
              <tbody>
                {state.value.data.rows.map((r) => {
                  const href = buildPath({ name: 'page', siteId, path: r.path, from, to, filters });
                  return (
                    <tr key={r.path}>
                      <th scope="row" className="path-cell">
                        <a href={href} onClick={linkHandler(onOpen, href)}>
                          {r.path}
                        </a>
                      </th>
                      <td>{r.group ?? <span className="muted">{m.common.none}</span>}</td>
                      <td className="num-col">
                        <CountBarCell value={r.pageviews} max={maxPageviews} />
                      </td>
                      <td className="num num-col">{formatCount(r.visitors)}</td>
                      <td className="num-col">
                        <CountBarCell value={r.entries} max={maxEntries} />
                      </td>
                      <td className="num num-col">{formatCount(r.exits)}</td>
                      <td>
                        <RatioCell ratio={r.exit_rate} bar />
                      </td>
                      <td>
                        <DurationCell ms={r.active_ms_median} />
                      </td>
                      <td>
                        <DurationCell ms={r.visible_ms_median} />
                      </td>
                      <td className="num scroll-cell">
                        {scrollText(r, m)}
                        <ScrollBar scroll={r.scroll} />
                      </td>
                      <td>
                        <RatioCell ratio={r.engagement_coverage} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="caption">{m.common.barNote}</p>
          <p className="caption">{t.scrollVsSections}</p>
          <p className="caption">{t.scrollNote}</p>
          <p className="caption">{t.scrollLegend}</p>
        </div>
      ) : null}
    </>
  );
}
