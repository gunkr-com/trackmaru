// Overview (query-api overview). Session-basis (start date, cohort S) and event-basis (event date, E) are shown as
// separate groups and never combined. Values are the server's; ratios show the server rate; null fields listed
// in meta.unavailable read "아직 제공되지 않음". Dates and timestamps are server strings, verbatim.
import type { Annotation, OverviewResponse, SessionBasis } from '@trackmaru/contracts/query';
import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type MouseEvent } from 'react';
import type { ApiClient, DateRange, QueryOptions } from '../api/client.ts';
import { useI18n } from '../i18n/I18n.tsx';
import { ko, type Messages, type Text } from '../i18n/ko.ts';
import { overviewAttention } from '../lib/attention.ts';
import { isCalendarDate, rangeDays, rangeIssue } from '../lib/dates.ts';
import { formatCount } from '../lib/format.ts';
import { buildPath, type Filters } from '../lib/route.ts';
import { FilterBar } from '../ui/FilterBar.tsx';
import { CountValue, DurationValue, RatioValue } from '../ui/Ratio.tsx';
import { AttentionList } from '../ui/AttentionList.tsx';
import { TrafficChart, type TrafficSeries } from '../ui/TrafficChart.tsx';
import { changeErrorMessage, ErrorBlock, LoadingBlock, Notice } from '../ui/States.tsx';

/** Korean defaults (UX_GUIDE fixed sentences); screens render the active locale's version. */
export const OBSERVATION_NOTICE = ko.overview.observation;
export const PROVISIONAL_NOTICE = ko.overview.provisional;
export const COMPARE_CAVEAT = ko.overview.compareCaveat;

/** Query options of the analysis screens besides the period (URL state). */
export type ViewOptions = { compare?: boolean; interval?: 'hour'; filters?: Filters };
export type QueryPatch = { compare?: true | undefined; interval?: 'hour' | undefined; filters?: Filters | undefined };

export function toQuery(range: DateRange, o: ViewOptions = {}): QueryOptions {
  const q: QueryOptions = { from: range.from, to: range.to };
  if (o.compare) q.compare = true;
  if (o.interval === 'hour') q.interval = 'hour';
  if (o.filters?.path_group !== undefined) q.path_group = o.filters.path_group;
  if (o.filters?.source !== undefined) q.source = o.filters.source;
  if (o.filters?.device !== undefined) q.device = o.filters.device;
  return q;
}

export const hasFilters = (f: Filters | undefined) => f !== undefined && Object.keys(f).length > 0;

function follow(onOpen: ((p: string) => void) | undefined, href: string) {
  return (e: MouseEvent<HTMLAnchorElement>) => {
    if (!onOpen || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    onOpen(href);
  };
}

export function RangeForm({ range, initialError = null, onApply }: { range: DateRange; initialError?: Text | null; onApply: (r: DateRange) => void }) {
  const { m } = useI18n();
  const [from, setFrom] = useState(range.from);
  const [to, setTo] = useState(range.to);
  // Kept as a message function so a shown error follows a later locale switch.
  const [error, setError] = useState<Text | null>(() => initialError);
  const id = useId();
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const description = error ? `${hintId} ${errorId}` : hintId;

  function submit(e: FormEvent) {
    e.preventDefault();
    const issue = rangeIssue(from, to);
    setError(() => issue);
    if (!issue) onApply({ from, to });
  }

  return (
    <form className="range-form" onSubmit={submit} noValidate aria-label={m.range.form}>
      <div className="field">
        <label htmlFor={`${id}-from`}>{m.range.from}</label>
        <input
          id={`${id}-from`}
          className="num"
          inputMode="numeric"
          value={from}
          aria-describedby={description}
          aria-invalid={error ? true : undefined}
          onChange={(e) => setFrom(e.target.value)}
        />
      </div>
      <div className="field">
        <label htmlFor={`${id}-to`}>{m.range.to}</label>
        <input
          id={`${id}-to`}
          className="num"
          inputMode="numeric"
          value={to}
          aria-describedby={description}
          aria-invalid={error ? true : undefined}
          onChange={(e) => setTo(e.target.value)}
        />
      </div>
      <button type="submit" className="btn btn-secondary">
        {m.range.apply}
      </button>
      <span id={hintId} className="field-hint range-hint">
        {m.range.hint}
      </span>
      {error ? (
        <p id={errorId} role="alert" className="form-error range-hint">
          {error(m)}
        </p>
      ) : null}
    </form>
  );
}

function SessionMetrics({ sb, un }: { sb: SessionBasis; un: (path: string) => boolean }) {
  const { m } = useI18n();
  const t = m.overview;
  // Rate bars are neutral (one colour, no good/bad thresholds); small samples are hatched with their n.
  return (
    <div className="metric-grid">
      <CountValue label={t.sessions} value={sb.sessions} />
      <CountValue label={t.visitors} value={sb.visitors} sub={t.visitorsSub} />
      <RatioValue label={t.bounce} ratio={sb.bounce} bar />
      <RatioValue label={t.singlePage} ratio={sb.single_page} bar />
      <DurationValue label={t.spanMedian} ms={sb.session_span_ms_median} unavailable={un('session_basis.session_span_ms_median')} />
      <RatioValue label={t.engaged} ratio={sb.engaged} unavailable={un('session_basis.engaged')} bar />
      <DurationValue label={t.activeMedian} ms={sb.session_active_ms_median} unavailable={un('session_basis.session_active_ms_median')} />
      <RatioValue label={t.memoryId} ratio={sb.memory_id} unavailable={un('session_basis.memory_id')} />
    </div>
  );
}

/** The overview series as chart series: one at a time, each with its counting basis (query-api overview). */
function trafficSeries(data: OverviewResponse['data'], hourly: boolean, m: ReturnType<typeof useI18n>['m']): TrafficSeries[] {
  const t = m.overview;
  if (hourly && data.series_hourly) {
    const h = data.series_hourly;
    const pts = (pick: (p: (typeof h)[number]) => number) => h.map((p) => ({ key: p.start, label: p.label, detail: p.start, value: pick(p) }));
    return [
      { id: 'sessions', name: t.seriesSessions, title: t.hourlySessions, basis: t.basisStartHour, points: pts((p) => p.sessions) },
      { id: 'visitors', name: t.seriesVisitors, title: t.hourlyVisitors, basis: t.basisStartHour, note: t.visitorsNote, points: pts((p) => p.visitors) },
      { id: 'pageviews', name: t.seriesPageviews, title: t.hourlyPageviews, basis: t.basisEventHour, points: pts((p) => p.pageviews) },
    ];
  }
  const pts = (pick: (p: (typeof data.series)[number]) => number) => data.series.map((p) => ({ label: p.date, value: pick(p) }));
  return [
    { id: 'sessions', name: t.seriesSessions, title: t.dailySessions, basis: t.basisStart, points: pts((p) => p.sessions) },
    { id: 'visitors', name: t.seriesVisitors, title: t.dailyVisitors, basis: t.basisStart, note: t.visitorsNote, points: pts((p) => p.visitors) },
    { id: 'pageviews', name: t.seriesPageviews, title: t.dailyPageviews, basis: t.basisEvent, points: pts((p) => p.pageviews) },
  ];
}

type BodyProps = {
  res: OverviewResponse;
  siteId: string;
  onOpen?: (path: string) => void;
  filtered: boolean;
  hourly: boolean;
  onClearFilters: () => void;
};

function OverviewBody({ res, siteId, onOpen, filtered, hourly, onClearFilters }: BodyProps) {
  const { m } = useI18n();
  const t = m.overview;
  const installHref = buildPath({ name: 'install', siteId });
  const qualityHref = buildPath({ name: 'quality', siteId, from: res.meta.from, to: res.meta.to });
  const cov = res.meta.coverage;
  const partialCoverage = cov !== null && cov.engagement_coverage !== null && cov.engagement_coverage.rate !== null && cov.engagement_coverage.rate < 1;
  const partialSeq = cov !== null && cov.seq_gap !== null && cov.seq_gap.rate !== null && cov.seq_gap.rate > 0;
  const { meta, data } = res;
  const un = (path: string) => meta.unavailable.includes(path);
  const sb = data.session_basis;
  const empty = sb.sessions === 0 && data.event_basis.pageviews === 0;
  const hourlySeries = hourly && data.series_hourly !== null;

  return (
    <>
      {meta.provisional ? (
        <Notice tone="warn" title={t.provisionalTitle}>
          {t.provisional}
        </Notice>
      ) : null}
      <Notice tone="info" title={t.scopeTitle}>
        {t.observation}
      </Notice>
      {meta.unavailable.length > 0 ? <p className="caption">{t.unavailableCaption(meta.stage, m.format.unavailable)}</p> : null}

      {partialCoverage || partialSeq ? (
        <Notice tone="warn" title={t.partialTitle}>
          {partialCoverage ? t.partialCoverage : ''}
          {partialSeq ? t.partialSeq : ''}
          <a href={qualityHref} onClick={follow(onOpen, qualityHref)}>
            {t.toQuality}
          </a>
        </Notice>
      ) : null}

      {empty && filtered ? (
        <div className="empty card">
          <p>{m.common.noFilterMatch}</p>
          <p>
            <button type="button" className="btn btn-secondary" onClick={onClearFilters}>
              {m.common.clearFilters}
            </button>
          </p>
        </div>
      ) : empty ? (
        <div className="empty card">
          <p>{t.empty}</p>
          <p className="muted">{t.emptyHint}</p>
          <p>
            <a href={installHref} onClick={follow(onOpen, installHref)}>
              {t.toInstall}
            </a>
          </p>
        </div>
      ) : (
        <>
          <div className="overview-top">
            <section className="card frame traffic-card" aria-labelledby="ov-traffic">
              <h2 id="ov-traffic">{t.traffic}</h2>
              {/* Server period totals (never sums of the series: daily visitors repeat across days). */}
              <ul className="period-totals" aria-label={t.totals}>
                {(
                  [
                    [t.visitors, sb.visitors, t.totalsVisitorsBasis],
                    [t.sessions, sb.sessions, t.totalsSessionsBasis],
                    [t.pageviews, data.event_basis.pageviews, t.totalsPageviewsBasis],
                  ] as const
                ).map(([label, value, basis]) => (
                  <li key={label}>
                    <span className="metric-label">{label}</span> <span className="num total-value">{formatCount(value)}</span>{' '}
                    <span className="caption">{basis}</span>
                  </li>
                ))}
              </ul>
              <p className="caption">{t.trafficCaption}</p>
              <TrafficChart
                key={hourlySeries ? 'hour' : 'day'}
                heading={t.traffic}
                series={trafficSeries(data, hourlySeries, m)}
                {...(hourlySeries ? { labelHeader: t.hourHeader, detailHeader: t.hourStart, tick: (l: string) => l, emptyText: m.chart.noBuckets } : {})}
              />
            </section>
            <AttentionList
              items={overviewAttention(res)}
              link={meta.stage === 'M2' ? { href: qualityHref, label: m.attention.toQuality, onOpen } : undefined}
            />
          </div>
          <div className="frames">
            <section className="card frame" aria-labelledby="ov-session">
              <h2 id="ov-session">{t.sessionGroup}</h2>
              <p className="caption">{t.sessionCaption}</p>
              <SessionMetrics sb={sb} un={un} />
              <p className="compare-line">
                <span>{t.compareLabel}</span>{' '}
                <span className="muted">{un('compare') ? m.format.unavailable : data.compare ? `${data.compare.from} ~ ${data.compare.to}` : t.noCompare}</span>
              </p>
            </section>

            <section className="card frame" aria-labelledby="ov-event">
              <h2 id="ov-event">{t.eventGroup}</h2>
              <p className="caption">{t.eventCaption}</p>
              <div className="metric-grid">
                <CountValue label={t.pageviews} value={data.event_basis.pageviews} />
              </div>
            </section>
          </div>
          <p className="caption">{t.basisWarning}</p>
          {data.compare ? (
            <section className="card frame" aria-label={t.prevPeriodName(data.compare.from, data.compare.to)}>
              <h2>
                {t.prevPeriod} <span className="num">{data.compare.from} ~ {data.compare.to}</span>
              </h2>
              <p className="caption">{t.compareCaveat}</p>
              <h3>{t.sessionGroup}</h3>
              <SessionMetrics sb={data.compare.session_basis} un={un} />
              <h3>{t.eventGroup}</h3>
              <div className="metric-grid">
                <CountValue label={t.pageviews} value={data.compare.event_basis.pageviews} />
              </div>
            </section>
          ) : null}
        </>
      )}

      <p className="caption">
        {t.exclusions(meta.exclusions.bot_events, meta.exclusions.internal_events)}
        <span className="num">{meta.generated_at}</span>
        {t.utcNote}
        {t.tz(meta.tz, meta.tzdata)}
      </p>
    </>
  );
}

const ANNOTATIONS_MAX = 500;
const UTC_INPUT = /^(\d{4}-\d{2}-\d{2}) (\d{2}):(\d{2})$/;

/** Change markers of the period (query annotations, M2). Owners add or delete manual ones (admin-api.md). */
function Annotations({ api, siteId, range, role }: { api: ApiClient; siteId: string; range: DateRange; role: 'owner' | 'viewer' }) {
  const { m } = useI18n();
  const t = m.annotations;
  const id = useId();
  const [state, setState] = useState<{ kind: 'loading' } | { kind: 'error'; error: unknown } | { kind: 'ready'; items: Annotation[] }>({ kind: 'loading' });
  const [at, setAt] = useState('');
  const [text, setText] = useState('');
  const [formError, setFormError] = useState<Text | null>(null);
  const [pending, setPending] = useState(false);
  // DSH-M2-ANN01: one delete at a time (a ref so two clicks in the same tick cannot both start).
  const [deleting, setDeleting] = useState<string | null>(null);
  const deletingRef = useRef(false);
  const [message, setMessage] = useState<Text | null>(null);
  const { from, to } = range;

  const load = useCallback(() => {
    setState({ kind: 'loading' });
    let live = true;
    api.annotations(siteId, { from, to }).then(
      (res) => {
        if (live) setState({ kind: 'ready', items: res.data.annotations });
      },
      (error: unknown) => {
        if (live) setState({ kind: 'error', error });
      },
    );
    return () => {
      live = false;
    };
  }, [api, siteId, from, to]);
  useEffect(load, [load]);

  async function add(e: FormEvent) {
    e.preventDefault();
    const mt = UTC_INPUT.exec(at.trim());
    if (!mt || Number(mt[2]) > 23 || Number(mt[3]) > 59) return setFormError(() => (x: Messages) => x.annotations.atInvalid);
    // QA O-6: a day that does not exist (2026-02-31) is caught here instead of a generic server 400.
    if (!isCalendarDate(mt[1]!)) return setFormError(() => (x: Messages) => x.annotations.dateInvalid);
    const body = text.trim();
    if (!body || body.length > 200) return setFormError(() => (x: Messages) => x.annotations.textInvalid);
    setPending(true);
    setFormError(null);
    try {
      await api.createAnnotation(siteId, { at: `${mt[1]}T${mt[2]}:${mt[3]}:00Z`, text: body });
      setAt('');
      setText('');
      setMessage(() => (x: Messages) => x.annotations.added);
      load();
    } catch (err) {
      setFormError(() => (x: Messages) => changeErrorMessage(err, x.annotations.saveFailed, { kept: true }, x));
    } finally {
      setPending(false);
    }
  }

  async function remove(a: Annotation) {
    if (deletingRef.current) return;
    deletingRef.current = true;
    setDeleting(a.annotation_id);
    try {
      await api.deleteAnnotation(siteId, a.annotation_id);
      setMessage(() => (x: Messages) => x.annotations.deleted);
      load();
    } catch (err) {
      setMessage(() => (x: Messages) => changeErrorMessage(err, x.annotations.deleteFailed, {}, x));
    } finally {
      deletingRef.current = false;
      setDeleting(null);
    }
  }

  return (
    <section className="card stack" aria-label={t.title}>
      <h2>{t.title}</h2>
      <p className="caption">
        {t.caption}
        {m.overview.compareCaveat}
      </p>
      {state.kind === 'loading' ? <LoadingBlock label={t.loading} /> : null}
      {state.kind === 'error' ? <ErrorBlock error={state.error} onRetry={load} /> : null}
      {state.kind === 'ready' && state.items.length === 0 ? <p className="muted">{t.none}</p> : null}
      {state.kind === 'ready' && state.items.length > 0 ? (
        <ul className="plain annotations">
          {state.items.map((a) => (
            <li key={a.annotation_id}>
              <span className="num">{a.at}</span> · <span className="badge">{t.kinds[a.kind]}</span> · <span>{a.text}</span>
              {role === 'owner' && a.kind === 'manual' ? (
                <button type="button" className="btn btn-text" onClick={() => void remove(a)} disabled={deleting !== null} aria-label={t.deleteName(a.text)}>
                  {t.delete}
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {state.kind === 'ready' && state.items.length >= ANNOTATIONS_MAX ? (
        <p className="caption">{t.max}</p>
      ) : null}
      {role === 'owner' ? (
        <form className="form-grid" onSubmit={(e) => void add(e)} noValidate aria-label={t.form}>
          <div className="field">
            <label htmlFor={`${id}-at`}>{t.at}</label>
            <input id={`${id}-at`} className="num" value={at} onChange={(e) => setAt(e.target.value)} aria-invalid={formError ? true : undefined} />
          </div>
          <div className="field">
            <label htmlFor={`${id}-text`}>{t.text}</label>
            <input id={`${id}-text`} value={text} maxLength={200} onChange={(e) => setText(e.target.value)} />
          </div>
          {formError ? (
            <p role="alert" className="form-error field-wide">
              {formError(m)}
            </p>
          ) : null}
          <div className="field-wide">
            <button type="submit" className="btn btn-secondary" disabled={pending}>
              {t.add}
            </button>
          </div>
        </form>
      ) : null}
      <div aria-live="polite" className="sr-only">
        {message ? message(m) : ''}
      </div>
    </section>
  );
}

export function OverviewScreen({
  api,
  siteId,
  range,
  options = {},
  onRangeChange,
  onQueryChange,
  onStage,
  onOpen,
  role = 'viewer',
  stage = null,
}: {
  api: ApiClient;
  siteId: string;
  range: DateRange;
  options?: ViewOptions;
  onRangeChange: (r: DateRange) => void;
  onQueryChange?: (patch: QueryPatch) => void;
  onStage: (stage: 'M1' | 'M2') => void;
  onOpen?: (path: string) => void;
  role?: 'owner' | 'viewer';
  /** Server stage if the app already knows it (meta.stage of an earlier answer for this site). */
  stage?: 'M1' | 'M2' | null;
}) {
  const { m } = useI18n();
  const [state, setState] = useState<{ kind: 'loading' } | { kind: 'error'; error: unknown } | { kind: 'ready'; res: OverviewResponse }>({ kind: 'loading' });
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filtersId = useId();
  const { from, to } = range;
  // A range from the URL is checked before any request, like the form (C-12, DSH-m01).
  const invalid = rangeIssue(from, to);
  const compare = options.compare === true;
  const hourlyAllowed = !invalid && rangeDays(from, to) <= 7;
  const hourly = options.interval === 'hour' && hourlyAllowed;
  const filters = options.filters;
  const filterKey = JSON.stringify(filters ?? {});
  // DSH-M2-STAGE01: filters are M2-only (M1 answers them with 400). They are sent only once the stage is known to be
  // M2; with an unknown stage the overview first asks without them and, on M2, asks again with them.
  const [seen, setSeen] = useState<{ siteId: string; stage: 'M1' | 'M2' } | null>(null);
  const knownStage = stage ?? (seen?.siteId === siteId ? seen.stage : null);
  const wantFilters = hasFilters(filters);
  const sendFilters = wantFilters && knownStage === 'M2';
  const queryFilters = sendFilters ? filterKey : '{}';
  const waitForStage = useRef(false);
  waitForStage.current = wantFilters && knownStage === null;

  const load = useCallback(() => {
    if (invalid) return;
    setState({ kind: 'loading' });
    let live = true;
    const parsed = JSON.parse(queryFilters) as Filters;
    const probing = waitForStage.current;
    api.overview(siteId, toQuery({ from, to }, { compare, interval: hourly ? 'hour' : undefined, filters: parsed })).then(
      (res) => {
        if (!live) return;
        setSeen({ siteId, stage: res.meta.stage });
        onStage(res.meta.stage);
        // M2 and filters wanted: this unfiltered answer only told the stage; the filtered request follows.
        if (probing && res.meta.stage === 'M2') return;
        setState({ kind: 'ready', res });
      },
      (error: unknown) => {
        if (live) setState({ kind: 'error', error });
      },
    );
    return () => {
      live = false;
    };
  }, [api, siteId, from, to, compare, hourly, queryFilters, onStage, invalid]);

  useEffect(load, [load]);

  const m2 = state.kind === 'ready' && state.res.meta.stage === 'M2';
  const change = (patch: QueryPatch) => onQueryChange?.(patch);

  return (
    <>
      <div className="page-head">
        <h1>{m.overview.title}</h1>
      </div>
      <RangeForm key={`${from}~${to}`} range={range} initialError={invalid} onApply={onRangeChange} />
      {m2 ? (
        <>
          <div className="view-toggles">
            <label className="check">
              <input type="checkbox" checked={compare} onChange={(e) => change({ compare: e.target.checked ? true : undefined })} />
              {m.overview.compareToggle}
            </label>
            {hourlyAllowed ? (
              <label className="check">
                <input type="checkbox" checked={hourly} onChange={(e) => change({ interval: e.target.checked ? 'hour' : undefined })} />
                {m.overview.hourlyToggle}
              </label>
            ) : null}
          </div>
          <div className="overview-filters">
            <button
              type="button"
              className="btn btn-secondary overview-filter-toggle"
              aria-controls={filtersId}
              aria-expanded={filtersOpen}
              onClick={() => setFiltersOpen((open) => !open)}
            >
              {m.filter.form}
            </button>
            <div id={filtersId} className={filtersOpen ? undefined : 'overview-filters-collapsed'}>
              <FilterBar key={filterKey} filters={filters} onApply={(f) => change({ filters: hasFilters(f) ? f : undefined })} />
            </div>
          </div>
        </>
      ) : null}
      {invalid ? null : (
        <>
          <div aria-live="polite" className="sr-only">
            {state.kind === 'ready' ? m.overview.loaded(from, to) : ''}
          </div>
          {state.kind === 'loading' ? <LoadingBlock label={m.overview.loading} /> : null}
          {state.kind === 'error' ? <ErrorBlock error={state.error} onRetry={load} /> : null}
          {state.kind === 'ready' && wantFilters && state.res.meta.stage === 'M1' ? (
            <div className="notice notice-info">
              <p>{m.overview.m1Filters}</p>
              <button type="button" className="btn btn-secondary" onClick={() => change({ filters: undefined })}>
                {m.common.clearFilters}
              </button>
            </div>
          ) : null}
          {state.kind === 'ready' ? (
            <OverviewBody
              res={state.res}
              siteId={siteId}
              onOpen={onOpen}
              filtered={sendFilters}
              hourly={hourly}
              onClearFilters={() => change({ filters: undefined })}
            />
          ) : null}
          {m2 ? <Annotations api={api} siteId={siteId} range={range} role={role} /> : null}
        </>
      )}
    </>
  );
}
