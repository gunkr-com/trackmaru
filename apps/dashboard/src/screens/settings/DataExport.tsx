// Data export (M3-09, export.md: GET /sites/{id}/export, owner). The file is fetched first so an ApiError can be shown
// instead of a broken download, then saved from memory through a temporary object URL. Nothing is kept afterwards.
// r1d: query_csv sections/transitions need the normalized page path (SitePath); no other request sends a path.
import type { SiteDetail } from '@trackmaru/contracts/admin';
import { QUERY } from '@trackmaru/contracts/constants';
import type { ExportRequest } from '@trackmaru/contracts/export';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { ApiRequestError, type ApiClient, type ExportFile } from '../../api/client.ts';
import { fixed, said, useAdminMessages, type Said } from '../../i18n/useAdminMessages.tsx';
import { defaultRange, validateRange } from '../../lib/dates.ts';
import { errorMessage } from '../../ui/States.tsx';

type Kind = ExportRequest['kind'];
type Endpoint = NonNullable<ExportRequest['endpoint']>;

const KINDS: Kind[] = ['events', 'config', 'query_csv'];
const ENDPOINTS: Endpoint[] = ['overview', 'pages', 'sections', 'transitions', 'sources', 'devices', 'goal-metrics', 'data-quality'];
/** query_csv endpoints that need a page path (ExportRequest if/then, r1d). */
const PATH_ENDPOINTS: readonly Endpoint[] = ['sections', 'transitions'];
/** SitePath (common.schema.json): starts with '/', no query, fragment or whitespace, at most 512 characters. */
const SITE_PATH = /^\/[^?#\s]{0,511}$/;
const PATH_ERROR = fixed((a) => a.exportData.pathError);

/** Save an in-memory file with its download name; the object URL lives only for the click. */
export function saveFile(file: ExportFile): void {
  const url = URL.createObjectURL(file.blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = file.filename;
  a.rel = 'noopener';
  a.hidden = true;
  document.body.appendChild(a);
  try {
    a.click();
  } finally {
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }
}

type Props = { api: ApiClient; site: SiteDetail; now?: () => Date; save?: (file: ExportFile) => void };

export function DataExport({ api, site, now = () => new Date(), save = saveFile }: Props) {
  const l = useAdminMessages();
  const t = l.a.exportData;
  const id = useId();
  const [initial] = useState(() => defaultRange(site.timezone, now()));
  const [kind, setKind] = useState<Kind>('events');
  const [endpoint, setEndpoint] = useState<Endpoint>('overview');
  const [from, setFrom] = useState(initial.from);
  const [to, setTo] = useState(initial.to);
  const [path, setPath] = useState('');
  const [errs, setErrors] = useState<Record<string, Said>>({});
  const [alert, setAlert] = useState<Said | null>(null);
  const [status, setStatus] = useState<Said | null>(null);
  const errors: Record<string, string> = Object.fromEntries(Object.entries(errs).map(([k, v]) => [k, v.text(l)]));
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  // A result that arrives after this section is gone (other site / route) is dropped, never saved.
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  const dated = kind !== 'config';
  const needsPath = kind === 'query_csv' && PATH_ENDPOINTS.includes(endpoint);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy.current) return;
    setStatus(null);
    setAlert(null);
    const [f0, t0] = [from, to];
    const rangeError = dated && validateRange(f0, t0) !== null ? said((x) => validateRange(f0, t0, x.m) ?? '') : null;
    const sitePath = path.trim();
    const pathError = needsPath && !SITE_PATH.test(sitePath) ? PATH_ERROR : null;
    setErrors({ ...(rangeError ? { range: rangeError, from: rangeError } : {}), ...(pathError ? { path: pathError } : {}) });
    if (rangeError || pathError) return;
    const req: ExportRequest =
      kind === 'config'
        ? { kind }
        : kind === 'events'
          ? { kind, from, to }
          : needsPath
            ? { kind, endpoint, from, to, path: sitePath }
            : { kind, endpoint, from, to };
    busy.current = true;
    setPending(true);
    try {
      const file = await api.exportData(site.site_id, req);
      if (!live.current) return;
      save(file);
      setStatus(said((x) => x.a.exportData.received(file.filename)));
    } catch (err) {
      if (!live.current) return;
      if (err instanceof ApiRequestError && err.status === 400) {
        const f: Record<string, Said> = {};
        for (const k of ['from', 'to', 'endpoint']) if (err.fields.includes(`/${k}`)) f[k] = fixed((a) => a.exportData.checkValue);
        if (err.fields.includes('/path')) f.path = PATH_ERROR;
        setErrors(f);
      }
      setAlert(said((x) => x.a.exportData.failed(errorMessage(err, x.m))));
    } finally {
      busy.current = false;
      if (live.current) setPending(false);
    }
  }

  const invalid = (k: string) => (errors[k] ? true : undefined);

  return (
    <section className="card stack" aria-labelledby={`${id}-h`}>
      <h2 id={`${id}-h`}>{t.title}</h2>
      <p className="caption">{t.caption}</p>
      <p className="caption">{t.keepCaption}</p>
      <form className="stack" onSubmit={(e) => void submit(e)} noValidate aria-label={t.form}>
        <fieldset>
          <legend>{t.what}</legend>
          {KINDS.map((k) => (
            <label key={k} className="check">
              <input type="radio" name={`${id}-kind`} value={k} checked={kind === k} onChange={() => setKind(k)} />
              {t.kinds[k]}
            </label>
          ))}
        </fieldset>
        {kind === 'query_csv' ? (
          <div className="field">
            <label htmlFor={`${id}-ep`}>{t.endpoint}</label>
            <select id={`${id}-ep`} value={endpoint} onChange={(e) => setEndpoint(e.target.value as Endpoint)} aria-invalid={invalid('endpoint')}>
              {ENDPOINTS.map((v) => (
                <option key={v} value={v}>
                  {t.endpoints[v]}
                </option>
              ))}
            </select>
          </div>
        ) : null}
        {needsPath ? (
          <div className="field">
            <label htmlFor={`${id}-path`}>{t.path}</label>
            <input
              id={`${id}-path`}
              value={path}
              onChange={(e) => setPath(e.target.value)}
              autoComplete="off"
              spellCheck={false}
              aria-invalid={invalid('path')}
              aria-describedby={[`${id}-path-hint`, errors.path ? `${id}-path-err` : ''].filter(Boolean).join(' ')}
            />
            <span id={`${id}-path-hint`} className="field-hint">
              {t.pathHint}
            </span>
            {errors.path ? (
              <span id={`${id}-path-err`} className="field-error">
                {errors.path}
              </span>
            ) : null}
          </div>
        ) : null}
        {dated ? (
          <div className="row">
            <div className="field">
              <label htmlFor={`${id}-from`}>{t.from}</label>
              <input
                id={`${id}-from`}
                type="date"
                value={from}
                onChange={(e) => setFrom(e.target.value)}
                aria-invalid={invalid('from')}
                aria-describedby={errors.range ? `${id}-range-err` : undefined}
              />
            </div>
            <div className="field">
              <label htmlFor={`${id}-to`}>{t.to}</label>
              <input id={`${id}-to`} type="date" value={to} onChange={(e) => setTo(e.target.value)} aria-invalid={invalid('to')} />
            </div>
          </div>
        ) : null}
        {dated && errors.range ? (
          <span id={`${id}-range-err`} className="field-error">
            {errors.range}
          </span>
        ) : null}
        {dated ? <p className="caption">{t.rangeCaption(site.timezone, String(QUERY.max_range_days))}</p> : null}
        {alert ? (
          <p role="alert" className="form-error">
            {alert.text(l)}
          </p>
        ) : null}
        <div className="row">
          <button type="submit" className="btn btn-primary" disabled={pending}>
            {t.submit}
          </button>
        </div>
        <div aria-live="polite">{pending ? <p>{t.downloading}</p> : status ? <p>{status.text(l)}</p> : null}</div>
      </form>
    </section>
  );
}
