// Goals (query goal-metrics, M2) with the configured rules (admin GET /goals, owner+viewer). Per goal: MET-17 events
// (E, a count, never a numerator), MET-18 session conversion (S), MET-19 visitor conversion, MET-20 by section
// (exposed instances, P), by entry page (S), MET-21 by visited page (association, not causation; "after" = strictly
// after the first pageview of X, query-decisions r2 Q4). Wording: UX_GUIDE 문구 (채널 이동 클릭, 다운로드 클릭, …).
import type { Goal } from '@trackmaru/contracts/admin';
import type { GoalPathRow, GoalSummary } from '@trackmaru/contracts/query';
import type { ApiClient, DateRange } from '../api/client.ts';
import { useI18n } from '../i18n/I18n.tsx';
import type { Messages } from '../i18n/ko.ts';
import { goalKindLabel, goalRuleSummary } from '../lib/labels.ts';
import { useResource } from '../lib/resource.ts';
import { buildPath, type Filters } from '../lib/route.ts';
import { FilterBar } from '../ui/FilterBar.tsx';
import { CountValue, RatioCell, RatioValue } from '../ui/Ratio.tsx';
import { ErrorBlock, errorMessage, LoadingBlock } from '../ui/States.tsx';
import { hasFilters, RangeForm, toQuery, type QueryPatch, type ViewOptions } from './OverviewScreen.tsx';
import { linkHandler } from './PagesScreen.tsx';

type Props = {
  api: ApiClient;
  siteId: string;
  range: DateRange;
  options?: ViewOptions;
  onRangeChange: (r: DateRange) => void;
  onQueryChange?: (patch: QueryPatch) => void;
  onOpen?: (path: string) => void;
  role: 'owner' | 'viewer';
};

function caveat(g: GoalSummary, rule: Goal['rule'] | undefined, m: Messages): string | null {
  const t = m.goals;
  if (g.kind === 'channel_move' || (rule?.type === 'click' && rule.kind === 'outbound')) return t.caveatChannel;
  if (rule?.type === 'click' && rule.kind === 'download') return t.caveatDownload;
  if (rule?.type === 'form' && rule.stage === 'submit') return t.caveatSubmit;
  if (rule?.type === 'form' && rule.stage === 'success') return t.caveatSuccess;
  return null;
}

function PathTable({ caption, rows }: { caption: string; rows: GoalPathRow[] }) {
  const { m } = useI18n();
  if (rows.length === 0) return <p className="muted">{m.goals.noPaths}</p>;
  return (
    <div className="table-scroll" role="region" aria-label={m.goals.tableSuffix(caption)} tabIndex={0}>
      <table className="data-table">
        <caption>{caption}</caption>
        <thead>
          <tr>
            <th scope="col">{m.common.pathCol}</th>
            <th scope="col">{m.goals.colConversion}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.path}>
              <th scope="row" className="path-cell">
                {r.path}
              </th>
              <td>
                <RatioCell ratio={r.conversion} bar />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function GoalCard({ g, rule, editHref, onOpen }: { g: GoalSummary; rule: Goal['rule'] | undefined; editHref: string | null; onOpen?: (p: string) => void }) {
  const { m } = useI18n();
  const t = m.goals;
  const note = caveat(g, rule, m);
  return (
    <section className="card stack" aria-label={g.name}>
      <div className="row space-between">
        <h2 className="goal-name">{g.name}</h2>
        {editHref ? (
          <a href={editHref} onClick={linkHandler(onOpen, editHref)} aria-label={t.editName(g.name)}>
            {t.edit}
          </a>
        ) : null}
      </div>
      <p>
        <span className="badge">{goalKindLabel(g.kind, m)}</span> <code>{g.kind}</code>
        {rule ? (
          <>
            {' · '}
            <span className="muted">{goalRuleSummary(rule, m)}</span>
          </>
        ) : null}
      </p>
      {note ? <p className="caption">{note}</p> : null}
      <div className="metric-grid">
        <CountValue label={t.events} value={g.events} sub={t.eventsSub} />
        <RatioValue label={t.sessionConv} ratio={g.sessions} sub={t.sessionConvSub} bar />
        <RatioValue label={t.visitorConv} ratio={g.visitors} sub={t.visitorConvSub} bar />
      </div>
      <h3>{t.bySection}</h3>
      {g.by_section.length === 0 ? (
        <p className="muted">{t.noBySection}</p>
      ) : (
        <div className="table-scroll" role="region" aria-label={t.bySectionTable(g.name)} tabIndex={0}>
          <table className="data-table">
            <caption>{t.bySectionCaption(g.name)}</caption>
            <thead>
              <tr>
                <th scope="col">{m.common.pathCol}</th>
                <th scope="col">{t.colSection}</th>
                <th scope="col">{t.colConversion}</th>
              </tr>
            </thead>
            <tbody>
              {g.by_section.map((r) => (
                <tr key={`${r.path}#${r.section}`}>
                  <th scope="row" className="path-cell">
                    {r.path}
                  </th>
                  <td className="num">{r.section}</td>
                  <td>
                    <RatioCell ratio={r.conversion} bar />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <h3>{t.byEntry}</h3>
      <PathTable caption={t.byEntryCaption(g.name)} rows={g.by_entry_page} />
      <h3>{t.byVisited}</h3>
      <p className="caption">{t.byVisitedNote}</p>
      <PathTable caption={t.byVisitedCaption(g.name)} rows={g.by_visited_page} />
    </section>
  );
}

export function GoalsScreen({ api, siteId, range, options = {}, onRangeChange, onQueryChange, onOpen, role }: Props) {
  const { m } = useI18n();
  const t = m.goals;
  const filters = options.filters;
  const key = JSON.stringify(filters ?? {});
  const { from, to } = range;
  const metrics = useResource(() => api.goalMetrics(siteId, toQuery({ from, to }, { filters: JSON.parse(key) as Filters })), [api, siteId, from, to, key]);
  const configured = useResource(() => api.listGoals(siteId), [api, siteId]);
  const rules = new Map<string, Goal['rule']>(configured.state.kind === 'ready' ? configured.state.value.goals.map((g) => [g.goal_id, g.rule]) : []);
  const newHref = buildPath({ name: 'goalNew', siteId });
  const createLink =
    role === 'owner' ? (
      <a className="btn btn-primary" href={newHref} onClick={linkHandler(onOpen, newHref)}>
        {t.create}
      </a>
    ) : null;

  return (
    <>
      <div className="row space-between">
        <p className="caption">{t.intro}</p>
        {createLink}
      </div>
      <RangeForm key={`${from}~${to}`} range={range} onApply={onRangeChange} />
      <FilterBar key={key} filters={filters} onApply={(f) => onQueryChange?.({ filters: hasFilters(f) ? f : undefined })} />
      {metrics.state.kind === 'loading' ? <LoadingBlock label={t.loading} /> : null}
      {metrics.state.kind === 'error' ? <ErrorBlock error={metrics.state.error} onRetry={metrics.reload} /> : null}
      {configured.state.kind === 'error' && metrics.state.kind === 'ready' && metrics.state.value.data.goals.length > 0 ? (
        <div className="notice notice-warn">
          <p>{t.rulesError}</p>
          <p>{errorMessage(configured.state.error, m)}</p>
          <button type="button" className="btn btn-secondary" onClick={configured.reload}>
            {t.rulesRetry}
          </button>
        </div>
      ) : null}
      {metrics.state.kind === 'ready' && metrics.state.value.data.goals.length === 0 ? (
        <div className="empty card">
          <p>{t.none}</p>
          {role === 'owner' ? <p>{createLink}</p> : <p className="muted">{t.ownerOnly}</p>}
        </div>
      ) : null}
      {metrics.state.kind === 'ready'
        ? metrics.state.value.data.goals.map((g) => (
            <GoalCard
              key={g.goal_id}
              g={g}
              rule={rules.get(g.goal_id)}
              editHref={role === 'owner' ? buildPath({ name: 'goalEdit', siteId, goalId: g.goal_id }) : null}
              onOpen={onOpen}
            />
          ))
        : null}
    </>
  );
}
