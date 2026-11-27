// Page detail (M2): sections of one normalized path (cohort P; MET-13 inventory, MET-14 seen/exposed/glimpsed,
// MET-15 medians, MET-20 section goals) and transitions (cohort S). Sections are the top 50 by inventory
// (query-decisions r2 Q7; the schema allows 50 rows and has no truncation flag, so 50 rows → fixed notice).
// "노출" means ≥1 s on screen, never "read". Values are the server's; ids and paths are text only.
import type { ApiClient, DateRange } from '../api/client.ts';
import { useI18n } from '../i18n/I18n.tsx';
import { formatCount } from '../lib/format.ts';
import { useResource } from '../lib/resource.ts';
import { buildPath, type Filters } from '../lib/route.ts';
import { CountBarCell, DurationCell, RatioCell } from '../ui/Ratio.tsx';
import { ErrorBlock, LoadingBlock, Notice } from '../ui/States.tsx';
import { RangeForm, toQuery, type ViewOptions } from './OverviewScreen.tsx';
import { linkHandler } from './PagesScreen.tsx';

const MAX_SECTIONS = 50;

type Props = {
  api: ApiClient;
  siteId: string;
  path: string;
  range: DateRange;
  options?: ViewOptions;
  onRangeChange: (r: DateRange) => void;
  onOpen?: (path: string) => void;
};

export function PageDetailScreen({ api, siteId, path, range, options = {}, onRangeChange, onOpen }: Props) {
  const { m } = useI18n();
  const t = m.pageDetail;
  const filters = options.filters;
  const key = JSON.stringify(filters ?? {});
  const { from, to } = range;
  const q = () => toQuery({ from, to }, { filters: JSON.parse(key) as Filters });
  const sections = useResource(() => api.sections(siteId, path, q()), [api, siteId, path, from, to, key]);
  const transitions = useResource(() => api.transitions(siteId, path, q()), [api, siteId, path, from, to, key]);
  const back = buildPath({ name: 'pages', siteId, from, to, filters });
  const maxInventory = sections.state.kind === 'ready' ? Math.max(0, ...sections.state.value.data.sections.map((x) => x.inventory)) : 0;

  return (
    <>
      <div className="page-head stack">
        <p>
          <a href={back} onClick={linkHandler(onOpen, back)}>
            {t.back}
          </a>
        </p>
        <h2 className="path-title">
          {t.title}
          <span className="num">{path}</span>
        </h2>
      </div>
      <RangeForm key={`${from}~${to}`} range={range} onApply={onRangeChange} />

      <section className="card stack" aria-labelledby="pd-sections">
        <h2 id="pd-sections">{t.sections}</h2>
        <p className="caption">{t.sectionsCaption}</p>
        {sections.state.kind === 'loading' ? <LoadingBlock label={t.loadingSections} /> : null}
        {sections.state.kind === 'error' ? <ErrorBlock error={sections.state.error} onRetry={sections.reload} /> : null}
        {sections.state.kind === 'ready' && !sections.state.value.data.marking_present ? (
          <Notice tone="info" title={t.noMarkingTitle}>
            {t.noMarking1}
            <code>data-tm-section</code>
            {t.noMarking2}
            <code>trackmaru("scan")</code>
            {t.noMarking3}
          </Notice>
        ) : null}
        {sections.state.kind === 'ready' && sections.state.value.data.marking_present && sections.state.value.data.sections.length === 0 ? (
          <p className="empty">{t.noSections}</p>
        ) : null}
        {sections.state.kind === 'ready' && sections.state.value.data.sections.length > 0 ? (
          <>
            <div className="table-scroll" role="region" aria-label={t.sectionsTable} tabIndex={0}>
              <table className="data-table">
                <caption className="sr-only">{t.sectionsCaptionShort}</caption>
                <thead>
                  <tr>
                    <th scope="col">{t.colSection}</th>
                    <th scope="col" className="num-col">
                      {t.colInventory}
                    </th>
                    <th scope="col">{t.colSeen}</th>
                    <th scope="col">{t.colExposed}</th>
                    <th scope="col">{t.colGlimpsed}</th>
                    <th scope="col">{t.colVis}</th>
                    <th scope="col">{t.colAct}</th>
                    <th scope="col" className="num-col">
                      {t.colClicks}
                    </th>
                    <th scope="col">{t.colGoals}</th>
                  </tr>
                </thead>
                <tbody>
                  {sections.state.value.data.sections.map((s) => (
                    <tr key={s.id}>
                      <th scope="row" className="num">
                        {s.id}
                      </th>
                      <td className="num-col">
                        <CountBarCell value={s.inventory} max={maxInventory} />
                      </td>
                      <td>
                        <RatioCell ratio={s.seen} bar />
                      </td>
                      <td>
                        <RatioCell ratio={s.exposed} bar />
                      </td>
                      <td>
                        <RatioCell ratio={s.glimpsed_of_seen} bar />
                      </td>
                      <td>
                        <DurationCell ms={s.vis_ms_median} />
                      </td>
                      <td>
                        <DurationCell ms={s.act_ms_median} />
                      </td>
                      <td className="num num-col">{formatCount(s.clicks)}</td>
                      <td>
                        {s.goals.length === 0 ? (
                          <span className="muted">{m.common.none}</span>
                        ) : (
                          <ul className="plain">
                            {s.goals.map((g) => (
                              <li key={g.goal_id}>
                                {g.name}: <RatioCell ratio={g.conversion} bar /> · {t.clickWithoutExposure(formatCount(g.click_without_exposure))}
                              </li>
                            ))}
                          </ul>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {sections.state.value.data.sections.length >= MAX_SECTIONS ? (
              <p className="caption">{t.top50}</p>
            ) : null}
            <p className="caption">{t.goalNote}</p>
            <p className="caption">{m.common.barNote}</p>
          </>
        ) : null}
      </section>

      <section className="card stack" aria-label={t.transitions}>
        <h2>{t.transitions}</h2>
        <p className="caption">{t.transitionsCaption}</p>
        {transitions.state.kind === 'loading' ? <LoadingBlock label={t.loadingTransitions} /> : null}
        {transitions.state.kind === 'error' ? <ErrorBlock error={transitions.state.error} onRetry={transitions.reload} /> : null}
        {transitions.state.kind === 'ready' ? (
          <>
            <p>
              <span className="badge">{t.entries(formatCount(transitions.state.value.data.entries))}</span>{' '}
              <span className="badge">{t.exits(formatCount(transitions.state.value.data.exits))}</span>
            </p>
            <div className="frames">
              {(['previous', 'next'] as const).map((side) => {
                const items = transitions.state.kind === 'ready' ? transitions.state.value.data[side] : [];
                const title = side === 'previous' ? t.previous : t.next;
                const maxCount = Math.max(0, ...items.map((i) => i.count));
                return items.length === 0 ? (
                  <p key={side} className="muted">
                    {t.sideNone(title)}
                  </p>
                ) : (
                  <div key={side} className="table-scroll" role="region" aria-label={m.chart.table(title)} tabIndex={0}>
                    <table className="data-table">
                      <caption>{title}</caption>
                      <thead>
                        <tr>
                          <th scope="col">{m.common.pathCol}</th>
                          <th scope="col" className="num-col">
                            {t.colPairs}
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {items.map((i) => (
                          <tr key={i.path}>
                            <th scope="row" className="path-cell">
                              {i.path}
                            </th>
                            <td className="num-col">
                              <CountBarCell value={i.count} max={maxCount} />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                );
              })}
            </div>
          </>
        ) : null}
      </section>
    </>
  );
}
