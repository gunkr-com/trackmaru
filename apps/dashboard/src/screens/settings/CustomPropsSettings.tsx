// Custom prop keys (GET owner+viewer, POST/DELETE owner). Only registered keys are stored; values are type-checked by
// the server and dropped individually otherwise. Identity-like keys are refused (400 forbidden_prop_key).
// Fixed warning text: UX_GUIDE 설정과 동의.
import type { CustomPropKey, CustomPropType } from '@trackmaru/contracts/admin';
import { useEffect, useId, useState, type FormEvent } from 'react';
import { ApiRequestError, type ApiClient } from '../../api/client.ts';
import { adminKo } from '../../i18n/admin-ko.ts';
import { changeErrSaid, fixed, Parts, useAdminMessages, type Said } from '../../i18n/useAdminMessages.tsx';
import { ErrorBlock, LoadingBlock } from '../../ui/States.tsx';

/** Korean fixed warning (UX_GUIDE); the screen shows the active locale's text. */
export const PROP_WARNING = adminKo.customProps.warning;
const KEY = /^[a-z0-9_]{1,32}$/;
const TYPES: CustomPropType[] = ['slug', 'number', 'bool'];

type Props = { api: ApiClient; siteId: string; role: 'owner' | 'viewer' };

export function CustomPropsSettings({ api, siteId, role, onChanged }: Props & { onChanged?: () => void }) {
  const l = useAdminMessages();
  const { a } = l;
  const t = a.customProps;
  const id = useId();
  const [state, setState] = useState<{ kind: 'loading' } | { kind: 'error'; error: unknown } | { kind: 'ready'; keys: CustomPropKey[] }>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [key, setKey] = useState('');
  const [type, setType] = useState<CustomPropType>('slug');
  const [error, setError] = useState<Said | null>(null);
  const [status, setStatus] = useState<Said | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  useEffect(() => {
    let live = true;
    api.listCustomPropKeys(siteId).then(
      (r) => {
        if (live) setState({ kind: 'ready', keys: r.keys });
      },
      (e: unknown) => {
        if (live) setState({ kind: 'error', error: e });
      },
    );
    return () => {
      live = false;
    };
  }, [api, siteId, attempt]);

  async function add(e: FormEvent) {
    e.preventDefault();
    const k = key.trim();
    if (!KEY.test(k)) return setError(fixed((x) => x.customProps.keyFormat));
    setError(null);
    setPending(true);
    try {
      await api.createCustomPropKey(siteId, { key: k, type });
      setKey('');
      setStatus(fixed((x) => x.customProps.registered));
      onChanged?.();
      setAttempt((n) => n + 1);
    } catch (err) {
      setError(
        err instanceof ApiRequestError && err.code === 'forbidden_prop_key'
          ? fixed((x) => x.customProps.forbidden)
          : changeErrSaid(err, (x) => x.customProps.registerFailed, { kept: true }),
      );
    } finally {
      setPending(false);
    }
  }

  async function remove(k: string) {
    setPending(true);
    try {
      await api.deleteCustomPropKey(siteId, k);
      setConfirm(null);
      setStatus(fixed((x) => x.customProps.deleted));
      onChanged?.();
      setAttempt((n) => n + 1);
    } catch (err) {
      setStatus(changeErrSaid(err, (x) => x.customProps.deleteFailed));
    } finally {
      setPending(false);
    }
  }

  const owner = role === 'owner';
  return (
    <section className="card stack" aria-labelledby={`${id}-h`}>
      <h2 id={`${id}-h`}>{t.title}</h2>
      <p className="caption">{t.warning}</p>
      <p className="caption">{t.caption}</p>
      {state.kind === 'loading' ? <LoadingBlock label={t.loading} /> : null}
      {state.kind === 'error' ? <ErrorBlock error={state.error} onRetry={() => setAttempt((n) => n + 1)} /> : null}
      {state.kind === 'ready' && state.keys.length === 0 ? <p className="muted">{t.none}</p> : null}
      {state.kind === 'ready' && state.keys.length > 0 ? (
        <div className="table-scroll" role="region" aria-label={t.table} tabIndex={0}>
          <table className="data-table">
            <caption>{t.tableCaption}</caption>
            <thead>
              <tr>
                <th scope="col">{a.common.key}</th>
                <th scope="col">{t.colType}</th>
                <th scope="col">{t.colCreated}</th>
                {owner ? <th scope="col">{a.common.delete}</th> : null}
              </tr>
            </thead>
            <tbody>
              {state.keys.map((k) => (
                <tr key={k.key}>
                  <th scope="row" className="num">
                    {k.key}
                  </th>
                  <td>{k.type}</td>
                  <td className="num">{k.created_at}</td>
                  {owner ? (
                    <td>
                      <button type="button" className="btn btn-text" onClick={() => setConfirm(k.key)} aria-label={t.deleteKey(k.key)}>
                        {a.common.delete}
                      </button>
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {owner && confirm ? (
        <div className="stack danger-zone card">
          <p>
            <Parts parts={[{ code: confirm }, t.deleteNotice]} />
          </p>
          <div className="row">
            <button type="button" className="btn btn-danger" onClick={() => void remove(confirm)} disabled={pending}>
              {a.common.confirmDelete}
            </button>
            <button type="button" className="btn btn-secondary" onClick={() => setConfirm(null)}>
              {a.common.cancel}
            </button>
          </div>
        </div>
      ) : null}
      {owner ? (
        <form className="form-grid" onSubmit={(e) => void add(e)} noValidate aria-label={t.form}>
          <div className="field">
            <label htmlFor={`${id}-key`}>{a.common.key}</label>
            <input id={`${id}-key`} value={key} onChange={(e) => setKey(e.target.value)} aria-invalid={error ? true : undefined} aria-describedby={error ? `${id}-err` : undefined} />
            {error ? (
              <span id={`${id}-err`} className="field-error">
                {error.text(l)}
              </span>
            ) : null}
          </div>
          <div className="field">
            <label htmlFor={`${id}-type`}>{t.valueType}</label>
            <select id={`${id}-type`} value={type} onChange={(e) => setType(e.target.value as CustomPropType)}>
              {TYPES.map((v) => (
                <option key={v} value={v}>
                  {t.types[v]}
                </option>
              ))}
            </select>
          </div>
          <div className="field-wide">
            <button type="submit" className="btn btn-primary" disabled={pending}>
              {t.register}
            </button>
          </div>
        </form>
      ) : null}
      <div aria-live="polite">{status ? <p>{status.text(l)}</p> : null}</div>
    </section>
  );
}
