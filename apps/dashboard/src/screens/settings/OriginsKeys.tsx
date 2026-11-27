// Allowed origins (PUT /origins, owner) and public keys (POST /keys, owner). A rotation issues a new key and revokes
// the current active key in the same step; the revoked key gets 403 immediately (no grace period). Only data-key in
// the snippet changes; data-storage-id (= site_id) stays, so visitor identity continues.
import type { SiteDetail, SiteKey } from '@trackmaru/contracts/admin';
import { useId, useState, type FormEvent } from 'react';
import type { ApiClient } from '../../api/client.ts';
import { changeErrSaid, fixed, said, useAdminMessages, type Said } from '../../i18n/useAdminMessages.tsx';
import { changeErrorMessage, outcomeUnknown } from '../../ui/States.tsx';

const ORIGIN = /^https?:\/\/([a-z0-9.-]+|\[[0-9a-f:]+\])(:([0-9]{1,4}|[1-5][0-9]{4}|6[0-4][0-9]{3}|65[0-4][0-9]{2}|655[0-2][0-9]|6553[0-5]))?$/;

type Props = { api: ApiClient; site: SiteDetail; role: 'owner' | 'viewer'; onSaved: () => void };

export function OriginsKeys({ api, site, role, onSaved }: Props) {
  const l = useAdminMessages();
  const { a } = l;
  const k_ = a.keys;
  const id = useId();
  const owner = role === 'owner';
  const [origins, setOrigins] = useState(site.origins.join('\n'));
  const [originError, setOriginError] = useState<Said | null>(null);
  const [originStatus, setOriginStatus] = useState<Said | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [keyStatus, setKeyStatus] = useState<Said | null>(null);
  const [newKey, setNewKey] = useState<SiteKey | null>(null);
  const [pending, setPending] = useState(false);
  const active = site.keys.find((k) => k.active) ?? null;

  async function saveOrigins(e: FormEvent) {
    e.preventDefault();
    const list = origins
      .split('\n')
      .map((o) => o.trim())
      .filter(Boolean);
    if (list.length === 0 || list.length > 50 || list.some((o) => o.length > 300 || !ORIGIN.test(o))) {
      setOriginError(fixed((x) => x.origins.format));
      return;
    }
    setOriginError(null);
    setPending(true);
    try {
      await api.putOrigins(site.site_id, { origins: [list[0]!, ...list.slice(1)] });
      setOriginStatus(fixed((x) => x.origins.saved));
      onSaved();
    } catch (err) {
      setOriginError(changeErrSaid(err, (x) => x.common.saveFailed, { kept: true }));
    } finally {
      setPending(false);
    }
  }

  async function rotate() {
    setPending(true);
    try {
      const k = await api.rotateKey(site.site_id, { revoke_key_id: active?.key_id ?? null });
      setNewKey(k);
      setConfirm(false);
      setKeyStatus(fixed((x) => x.keys.issued));
      onSaved();
    } catch (err) {
      setKeyStatus(
        outcomeUnknown(err)
          ? said((x) => x.a.keys.unknown(changeErrorMessage(err, '', {}, x.m)))
          : changeErrSaid(err, (x) => x.keys.failed),
      );
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      <section className="card stack" aria-labelledby={`${id}-o`}>
        <h2 id={`${id}-o`}>{a.origins.title}</h2>
        {owner ? (
          <form className="stack" onSubmit={(e) => void saveOrigins(e)} noValidate aria-label={a.origins.form}>
            <div className="field">
              <label htmlFor={`${id}-origins`}>{a.origins.label}</label>
              <textarea
                id={`${id}-origins`}
                rows={3}
                value={origins}
                onChange={(e) => setOrigins(e.target.value)}
                aria-invalid={originError ? true : undefined}
                aria-describedby={originError ? `${id}-origins-err` : undefined}
              />
              {originError ? (
                <span id={`${id}-origins-err`} className="field-error">
                  {originError.text(l)}
                </span>
              ) : null}
            </div>
            <div className="row">
              <button type="submit" className="btn btn-primary" disabled={pending}>
                {a.origins.save}
              </button>
            </div>
            <div aria-live="polite">{originStatus ? <p>{originStatus.text(l)}</p> : null}</div>
          </form>
        ) : (
          <ul className="plain">
            {site.origins.map((o) => (
              <li key={o} className="num">
                {o}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="card stack" aria-labelledby={`${id}-k`}>
        <h2 id={`${id}-k`}>{k_.title}</h2>
        <p className="caption">{k_.caption}</p>
        <div className="table-scroll" role="region" aria-label={k_.table} tabIndex={0}>
          <table className="data-table">
            <caption>{k_.tableCaption}</caption>
            <thead>
              <tr>
                <th scope="col">{a.common.key}</th>
                <th scope="col">{k_.colState}</th>
                <th scope="col">{k_.colCreated}</th>
                <th scope="col">{k_.colRevoked}</th>
              </tr>
            </thead>
            <tbody>
              {site.keys.map((k) => (
                <tr key={k.key_id}>
                  <th scope="row" className="num">
                    {k.public_key}
                  </th>
                  <td>{k.active ? k_.active : k_.revoked}</td>
                  <td className="num">{k.created_at}</td>
                  <td className="num">{k.revoked_at ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {owner ? (
          confirm ? (
            <div className="stack">
              <p>{k_.rotateNotice}</p>
              <div className="row">
                <button type="button" className="btn btn-danger" onClick={() => void rotate()} disabled={pending}>
                  {k_.confirmRotate}
                </button>
                <button type="button" className="btn btn-secondary" onClick={() => setConfirm(false)}>
                  {a.common.cancel}
                </button>
              </div>
            </div>
          ) : (
            <div className="row">
              <button type="button" className="btn btn-secondary" onClick={() => setConfirm(true)}>
                {k_.rotate}
              </button>
            </div>
          )
        ) : null}
        <div aria-live="polite">
          {keyStatus ? <p>{keyStatus.text(l)}</p> : null}
          {newKey ? (
            <p>
              {k_.newKey}
              <code>{newKey.public_key}</code>
            </p>
          ) : null}
        </div>
      </section>
    </>
  );
}
