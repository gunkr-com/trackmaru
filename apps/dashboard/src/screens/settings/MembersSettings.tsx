// Members (owner only, admin-api.md). The invite token is shown once and can be hidden; expiry is the server ISO
// string (Z = UTC). The last owner cannot be demoted or removed (409 conflict).
import type { Member, MemberInvited } from '@trackmaru/contracts/admin';
import { useEffect, useId, useState, type FormEvent } from 'react';
import { ApiRequestError, type ApiClient } from '../../api/client.ts';
import { changeErrSaid, fixed, said, useAdminMessages, type Said } from '../../i18n/useAdminMessages.tsx';
import { ErrorBlock, LoadingBlock } from '../../ui/States.tsx';

const LOGIN = /^[a-z0-9_.@+-]{3,64}$/;
type Role = 'owner' | 'viewer';

type Props = {
  api: ApiClient;
  siteId: string;
  /** Current user: a successful change of one's own role or membership refreshes the app's access (QA O-2). */
  selfId?: string;
  onSelfChanged?: () => void;
  /** Any successful change (config history reload, QA O-4). */
  onChanged?: () => void;
};

export function MembersSettings({ api, siteId, selfId, onSelfChanged, onChanged }: Props) {
  const l = useAdminMessages();
  const { a } = l;
  const t = a.members;
  const id = useId();
  const [state, setState] = useState<{ kind: 'loading' } | { kind: 'error'; error: unknown } | { kind: 'ready'; members: Member[] }>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [login, setLogin] = useState('');
  const [role, setRole] = useState<Role>('viewer');
  const [error, setError] = useState<Said | null>(null);
  const [status, setStatus] = useState<Said | null>(null);
  const [invited, setInvited] = useState<MemberInvited | null>(null);
  const [confirm, setConfirm] = useState<Member | null>(null);
  const [pending, setPending] = useState(false);

  useEffect(() => {
    let live = true;
    api.listMembers(siteId).then(
      (r) => {
        if (live) setState({ kind: 'ready', members: r.members });
      },
      (e: unknown) => {
        if (live) setState({ kind: 'error', error: e });
      },
    );
    return () => {
      live = false;
    };
  }, [api, siteId, attempt]);

  const conflict = (err: unknown): Said =>
    err instanceof ApiRequestError && err.status === 409 ? fixed((x) => x.members.lastOwner) : changeErrSaid(err, (x) => x.members.changeFailed);

  async function invite(e: FormEvent) {
    e.preventDefault();
    const lid = login.trim();
    if (!LOGIN.test(lid)) return setError(fixed((x) => x.members.loginFormat));
    setError(null);
    setPending(true);
    try {
      setInvited(await api.inviteMember(siteId, { login: lid, role }));
      setLogin('');
      setAttempt((n) => n + 1);
      onChanged?.();
    } catch (err) {
      setError(changeErrSaid(err, (x) => x.members.inviteFailed, { kept: true }));
    } finally {
      setPending(false);
    }
  }

  async function changeRole(m: Member, next: Role) {
    if (pending) return;
    setPending(true);
    try {
      const r = await api.updateMemberRole(siteId, m.user_id, { role: next });
      setState({ kind: 'ready', members: r.members });
      setStatus(said((x) => x.a.members.roleChanged(m.login, next)));
      onChanged?.();
      if (m.user_id === selfId) onSelfChanged?.();
    } catch (err) {
      setStatus(conflict(err));
    } finally {
      setPending(false);
    }
  }

  async function remove(m: Member) {
    setPending(true);
    try {
      await api.removeMember(siteId, m.user_id);
      setConfirm(null);
      setStatus(said((x) => x.a.members.removed(m.login)));
      setAttempt((n) => n + 1);
      onChanged?.();
      if (m.user_id === selfId) onSelfChanged?.();
    } catch (err) {
      setStatus(conflict(err));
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
        <div className="table-scroll" role="region" aria-label={t.table} tabIndex={0}>
          <table className="data-table">
            <caption>{t.tableCaption}</caption>
            <thead>
              <tr>
                <th scope="col">{a.common.loginId}</th>
                <th scope="col">{a.common.role}</th>
                <th scope="col">{t.colState}</th>
                <th scope="col">{t.colRemove}</th>
              </tr>
            </thead>
            <tbody>
              {state.members.map((m) => (
                <tr key={m.user_id}>
                  <th scope="row">{m.login}</th>
                  <td>
                    <select aria-label={t.roleOf(m.login)} value={m.role} disabled={pending} onChange={(e) => void changeRole(m, e.target.value as Role)}>
                      <option value="owner">owner</option>
                      <option value="viewer">viewer</option>
                    </select>
                  </td>
                  <td>{m.pending ? t.pending : t.joined}</td>
                  <td>
                    <button type="button" className="btn btn-text" onClick={() => setConfirm(m)} disabled={pending} aria-label={t.removeOf(m.login)}>
                      {t.remove}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {confirm ? (
        <div className="stack danger-zone card">
          <p>{t.removeNotice(confirm.login)}</p>
          <div className="row">
            <button type="button" className="btn btn-danger" onClick={() => void remove(confirm)} disabled={pending}>
              {t.confirmRemove}
            </button>
            <button type="button" className="btn btn-secondary" onClick={() => setConfirm(null)}>
              {a.common.cancel}
            </button>
          </div>
        </div>
      ) : null}
      <form className="form-grid" onSubmit={(e) => void invite(e)} noValidate aria-label={t.inviteForm}>
        <div className="field">
          <label htmlFor={`${id}-login`}>{a.common.loginId}</label>
          <input id={`${id}-login`} value={login} onChange={(e) => setLogin(e.target.value)} aria-invalid={error ? true : undefined} aria-describedby={error ? `${id}-err` : undefined} />
          {error ? (
            <span id={`${id}-err`} className="field-error">
              {error.text(l)}
            </span>
          ) : null}
        </div>
        <div className="field">
          <label htmlFor={`${id}-role`}>{a.common.role}</label>
          <select id={`${id}-role`} value={role} onChange={(e) => setRole(e.target.value as Role)}>
            <option value="viewer">viewer</option>
            <option value="owner">owner</option>
          </select>
        </div>
        <div className="field-wide">
          <button type="submit" className="btn btn-primary" disabled={pending}>
            {t.invite}
          </button>
        </div>
      </form>
      {invited ? (
        <div className="card stack" role="region" aria-label={t.token}>
          <p>{t.tokenOnce}</p>
          <p>
            <code>{invited.invite_token}</code>
          </p>
          <p>
            {t.expiresLead}
            <span className="num">{invited.expires_at}</span>
            {t.expiresTail}
          </p>
          <div className="row">
            <button type="button" className="btn btn-secondary" onClick={() => setInvited(null)}>
              {t.hideToken}
            </button>
          </div>
        </div>
      ) : null}
      <div aria-live="polite">{status ? <p>{status.text(l)}</p> : null}</div>
    </section>
  );
}
