// Internal ranges (GET/PUT /internal-ranges, owner only — hidden for viewers, no request). Events from these networks
// are marked internal at ingest and excluded from the default metrics; the visitor IP is never stored, but the
// ranges entered here are stored as settings, and marking is not retroactive (privacy O-A2 wording).
import { useEffect, useId, useState, type FormEvent } from 'react';
import type { ApiClient } from '../../api/client.ts';
import { changeErrSaid, fixed, said, useAdminMessages, type Said } from '../../i18n/useAdminMessages.tsx';
import { ErrorBlock, LoadingBlock } from '../../ui/States.tsx';

const CIDR =
  /^(((25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])\.){3}(25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])\/(3[0-2]|[12]?[0-9])|[0-9a-f:]{2,39}\/(12[0-8]|1[01][0-9]|[1-9]?[0-9]))$/;

export function InternalRangesSettings({ api, siteId, onChanged }: { api: ApiClient; siteId: string; onChanged?: () => void }) {
  const l = useAdminMessages();
  const t = l.a.internal;
  const id = useId();
  const [state, setState] = useState<{ kind: 'loading' } | { kind: 'error'; error: unknown } | { kind: 'ready' }>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [text, setText] = useState('');
  const [error, setError] = useState<Said | null>(null);
  const [status, setStatus] = useState<Said | null>(null);
  const [pending, setPending] = useState(false);

  useEffect(() => {
    let live = true;
    api.getInternalRanges(siteId).then(
      (r) => {
        if (!live) return;
        setText(r.cidrs.join('\n'));
        setState({ kind: 'ready' });
      },
      (e: unknown) => {
        if (live) setState({ kind: 'error', error: e });
      },
    );
    return () => {
      live = false;
    };
  }, [api, siteId, attempt]);

  async function save(e: FormEvent) {
    e.preventDefault();
    const cidrs = text
      .split('\n')
      .map((c) => c.trim().toLowerCase())
      .filter(Boolean);
    if (cidrs.length > 50) return setError(fixed((a) => a.internal.max));
    const bad = cidrs.findIndex((c) => c.length > 49 || !CIDR.test(c));
    if (bad >= 0) return setError(said((x) => x.a.internal.lineBad(bad + 1)));
    setError(null);
    setPending(true);
    try {
      await api.putInternalRanges(siteId, { cidrs });
      setStatus(fixed((a) => a.internal.saved));
      onChanged?.();
    } catch (err) {
      setError(changeErrSaid(err, (a) => a.common.saveFailed, { kept: true }));
    } finally {
      setPending(false);
    }
  }

  return (
    <section className="card stack" aria-labelledby={`${id}-h`}>
      <h2 id={`${id}-h`}>{t.title}</h2>
      <p className="caption">{t.caption}</p>
      {state.kind === 'loading' ? <LoadingBlock label={t.loading} /> : null}
      {state.kind === 'error' ? <ErrorBlock error={state.error} onRetry={() => setAttempt((n) => n + 1)} /> : null}
      {state.kind === 'ready' ? (
        <form className="stack" onSubmit={(e) => void save(e)} noValidate aria-label={t.form}>
          <div className="field">
            <label htmlFor={`${id}-cidrs`}>{t.label}</label>
            <textarea
              id={`${id}-cidrs`}
              className="num"
              rows={3}
              value={text}
              onChange={(e) => setText(e.target.value)}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? `${id}-err` : undefined}
            />
            {error ? (
              <span id={`${id}-err`} className="field-error">
                {error.text(l)}
              </span>
            ) : null}
          </div>
          <div className="row">
            <button type="submit" className="btn btn-primary" disabled={pending}>
              {t.save}
            </button>
          </div>
          <div aria-live="polite">{status ? <p>{status.text(l)}</p> : null}</div>
        </form>
      ) : null}
    </section>
  );
}
