// Config history (GET /config-history, owner only). Server summaries are shown as text, verbatim.
import type { ConfigChange } from '@trackmaru/contracts/admin';
import { useId } from 'react';
import type { ApiClient } from '../../api/client.ts';
import { useAdminMessages } from '../../i18n/useAdminMessages.tsx';
import { useResource } from '../../lib/resource.ts';
import { ErrorBlock, LoadingBlock } from '../../ui/States.tsx';


/** `refresh` changes after each successful settings change on the screen (QA O-4). */
export function ConfigHistory({ api, siteId, refresh = 0 }: { api: ApiClient; siteId: string; refresh?: number }) {
  const { a } = useAdminMessages();
  const h = a.history;
  const entity: Record<ConfigChange['entity'], string> = h.entity;
  const action: Record<ConfigChange['action'], string> = h.action;
  const id = useId();
  const { state, reload } = useResource(() => api.configHistory(siteId), [api, siteId, refresh]);
  return (
    <section className="card stack" aria-labelledby={`${id}-h`}>
      <h2 id={`${id}-h`}>{h.title}</h2>
      <p className="caption">{h.caption}</p>
      {state.kind === 'loading' ? <LoadingBlock label={h.loading} /> : null}
      {state.kind === 'error' ? <ErrorBlock error={state.error} onRetry={reload} /> : null}
      {state.kind === 'ready' && state.value.changes.length === 0 ? <p className="muted">{h.none}</p> : null}
      {state.kind === 'ready' && state.value.changes.length > 0 ? (
        <div className="table-scroll" role="region" aria-label={h.table} tabIndex={0}>
          <table className="data-table">
            <caption>{h.tableCaption}</caption>
            <thead>
              <tr>
                <th scope="col">{h.colAt}</th>
                <th scope="col">{h.colEntity}</th>
                <th scope="col">{h.colAction}</th>
                <th scope="col">{h.colSummary}</th>
                <th scope="col">{h.colUser}</th>
              </tr>
            </thead>
            <tbody>
              {state.value.changes.map((c) => (
                <tr key={c.change_id}>
                  <th scope="row" className="num">
                    {c.at}
                  </th>
                  <td>{entity[c.entity]}</td>
                  <td>{action[c.action]}</td>
                  <td>{c.summary}</td>
                  <td className="num">{c.user_id ?? h.auto}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </section>
  );
}
