// Site list + create (admin-api: GET/POST /api/v1/sites). Any logged-in user may create; the creator is owner.
import type { SiteList } from '@trackmaru/contracts/admin';
import { useCallback, useEffect, useId, useMemo, useState, type FormEvent, type MouseEvent } from 'react';
import { ApiRequestError, type ApiClient } from '../api/client.ts';
import { errSaid, fixed, useAdminMessages, type Said } from '../i18n/useAdminMessages.tsx';
import { buildPath } from '../lib/route.ts';
import { ErrorBlock, LoadingBlock } from '../ui/States.tsx';

export function timeZones(): string[] {
  const zones = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [];
  return Array.from(new Set(['UTC', ...zones]));
}

function browserZone(zones: string[]): string {
  const z = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return zones.includes(z) ? z : 'UTC';
}

function CreateSiteForm({ api, onCreated }: { api: ApiClient; onCreated: (siteId: string) => void }) {
  const l = useAdminMessages();
  const { a } = l;
  const zones = useMemo(timeZones, []);
  const [name, setName] = useState('');
  const [tz, setTz] = useState(() => browserZone(zones));
  const [origins, setOrigins] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<Said | null>(null);
  const [invalid, setInvalid] = useState<Set<string>>(new Set());
  const ids = { name: useId(), tz: useId(), origins: useId(), originsHint: useId() };

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (pending) return;
    const list = origins
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
    const bad = new Set<string>();
    if (!name.trim()) bad.add('name');
    if (list.length === 0) bad.add('origins');
    if (bad.size) {
      setInvalid(bad);
      setError(fixed((m) => m.sites.required));
      return;
    }
    setPending(true);
    setError(null);
    setInvalid(new Set());
    try {
      const created = await api.createSite({ name: name.trim(), timezone: tz, origins: [list[0]!, ...list.slice(1)] });
      onCreated(created.site.site_id);
    } catch (err) {
      const fields = err instanceof ApiRequestError ? err.fields : [];
      setInvalid(new Set(fields.map((f) => f.replace(/^\//, '').split('/')[0]!)));
      setError(
        err instanceof ApiRequestError && err.status === 400 ? fixed((m) => m.sites.badInput) : errSaid(err),
      );
      setPending(false);
    }
  }

  return (
    <section className="card" aria-labelledby={`${ids.name}-h`}>
      <h2 id={`${ids.name}-h`}>{a.sites.createTitle}</h2>
      <form onSubmit={submit} noValidate className="form-grid">
        <div className="field">
          <label htmlFor={ids.name}>{a.sites.name}</label>
          <input id={ids.name} value={name} maxLength={80} required aria-invalid={invalid.has('name') || undefined} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor={ids.tz}>{a.common.timezone}</label>
          <select id={ids.tz} value={tz} aria-invalid={invalid.has('timezone') || undefined} onChange={(e) => setTz(e.target.value)}>
            {zones.map((z) => (
              <option key={z} value={z}>
                {z}
              </option>
            ))}
          </select>
        </div>
        <div className="field field-wide">
          <label htmlFor={ids.origins}>{a.sites.origins}</label>
          <textarea
            id={ids.origins}
            rows={3}
            value={origins}
            required
            aria-invalid={invalid.has('origins') || undefined}
            aria-describedby={ids.originsHint}
            onChange={(e) => setOrigins(e.target.value)}
          />
          <span id={ids.originsHint} className="field-hint">
            {a.sites.originsHint}
          </span>
        </div>
        {error ? (
          <p role="alert" className="form-error field-wide">
            {error.text(l)}
          </p>
        ) : null}
        <div className="field-wide">
          <button type="submit" className="btn btn-primary" disabled={pending}>
            {pending ? a.common.creating : a.sites.create}
          </button>
        </div>
      </form>
    </section>
  );
}

export function SitesScreen({ api, onOpen, onCreated }: { api: ApiClient; onOpen: (path: string) => void; onCreated: (siteId: string) => void }) {
  const { a } = useAdminMessages();
  const [state, setState] = useState<{ kind: 'loading' } | { kind: 'error'; error: unknown } | { kind: 'ready'; list: SiteList }>({ kind: 'loading' });

  const load = useCallback(() => {
    setState({ kind: 'loading' });
    let live = true;
    api.listSites().then(
      (list) => {
        if (live) setState({ kind: 'ready', list });
      },
      (error: unknown) => {
        if (live) setState({ kind: 'error', error });
      },
    );
    return () => {
      live = false;
    };
  }, [api]);

  useEffect(load, [load]);

  const follow = (href: string) => (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    onOpen(href);
  };

  return (
    <>
      <div className="page-head">
        <h1>{a.sites.title}</h1>
      </div>
      {state.kind === 'loading' ? <LoadingBlock label={a.sites.loading} /> : null}
      {state.kind === 'error' ? <ErrorBlock error={state.error} onRetry={load} /> : null}
      {state.kind === 'ready' && state.list.sites.length === 0 ? <p className="empty">{a.sites.empty}</p> : null}
      {state.kind === 'ready' && state.list.sites.length > 0 ? (
        <div className="card">
          <div className="table-scroll" role="region" aria-label={a.sites.table} tabIndex={0}>
            <table className="data-table">
              <caption className="sr-only">{a.sites.caption}</caption>
              <thead>
                <tr>
                  <th scope="col">{a.sites.colSite}</th>
                  <th scope="col">{a.common.timezone}</th>
                  <th scope="col">{a.common.role}</th>
                  <th scope="col">{a.sites.colLast}</th>
                  <th scope="col">{a.sites.colInstall}</th>
                </tr>
              </thead>
              <tbody>
                {state.list.sites.map((s) => {
                  const overview = buildPath({ name: 'overview', siteId: s.site_id, from: null, to: null });
                  const install = buildPath({ name: 'install', siteId: s.site_id });
                  return (
                    <tr key={s.site_id}>
                      <th scope="row">
                        <a href={overview} onClick={follow(overview)}>
                          {s.name}
                        </a>
                      </th>
                      <td>{s.timezone}</td>
                      <td>{s.role}</td>
                      <td className="num">{s.last_received_at ?? <span className="muted">{a.sites.noReceipt}</span>}</td>
                      <td>
                        <a href={install} onClick={follow(install)}>
                          {a.sites.installGuide}<span className="sr-only"> ({s.name})</span>
                        </a>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="caption">{a.sites.isoNote}</p>
        </div>
      ) : null}
      {state.kind === 'ready' ? <CreateSiteForm api={api} onCreated={onCreated} /> : null}
    </>
  );
}
