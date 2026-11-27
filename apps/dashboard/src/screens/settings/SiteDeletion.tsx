// Site deletion (M3, DELETE /sites/{id} with SiteDeleteRequest {confirm_name}, owner; architect ADR-007 addendum).
// The typed name must equal the site name exactly (no trim, no case folding), as the server checks. 202 is shown as
// "삭제 요청이 접수되었습니다"; "gone" is shown only after a later site list no longer contains the site, otherwise the
// accepted state stays. The ledger keeps pseudonymous records for replay after a restore; earlier backups and exported
// files are managed separately (privacy CODE f2cf1b43).
import type { SiteDetail } from '@trackmaru/contracts/admin';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { ApiRequestError, type ApiClient } from '../../api/client.ts';
import { changeErrSaid, fixed, Parts, said, useAdminMessages, type Said } from '../../i18n/useAdminMessages.tsx';
import { outcomeUnknown } from '../../ui/States.tsx';

const MISMATCH = fixed((a) => a.siteDeletion.mismatch);

type Check = 'checking' | 'gone' | 'listed' | 'failed';
type Props = { api: ApiClient; site: SiteDetail; onGone: () => void };

export function SiteDeletion({ api, site, onGone }: Props) {
  const l = useAdminMessages();
  const { a } = l;
  const t = a.siteDeletion;
  const id = useId();
  const [typed, setTyped] = useState('');
  const [fieldError, setFieldError] = useState<Said | null>(null);
  const [alert, setAlert] = useState<Said | null>(null);
  const [pending, setPending] = useState(false);
  const [check, setCheck] = useState<Check | null>(null);
  const busy = useRef(false);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  async function confirmGone() {
    setCheck('checking');
    try {
      const list = await api.listSites();
      if (live.current) setCheck(list.sites.some((s) => s.site_id === site.site_id) ? 'listed' : 'gone');
    } catch {
      if (live.current) setCheck('failed');
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy.current || check !== null) return;
    setAlert(null);
    if (typed !== site.name) {
      setFieldError(MISMATCH);
      return;
    }
    setFieldError(null);
    busy.current = true;
    setPending(true);
    try {
      await api.deleteSite(site.site_id, { confirm_name: typed });
      if (!live.current) return;
      setPending(false);
      void confirmGone();
    } catch (err) {
      if (!live.current) return;
      setPending(false);
      if (err instanceof ApiRequestError && err.fields.includes('/confirm_name')) setFieldError(MISMATCH);
      setAlert(
        outcomeUnknown(err)
          ? said((x) => x.a.siteDeletion.unknown(err instanceof ApiRequestError && err.status === 503 ? x.a.visitorDeletion.unavailable : ''))
          : changeErrSaid(err, (x) => x.siteDeletion.failed, { kept: true }),
      );
    } finally {
      busy.current = false;
    }
  }

  return (
    <section className="card stack danger-zone" aria-labelledby={`${id}-h`}>
      <h2 id={`${id}-h`}>{t.title}</h2>
      {check === null ? (
        <form className="stack" onSubmit={(e) => void submit(e)} noValidate aria-label={t.form}>
          <p>{t.notice}</p>
          <div className="field">
            <label htmlFor={`${id}-name`}>{t.name}</label>
            <input
              id={`${id}-name`}
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              autoComplete="off"
              spellCheck={false}
              aria-invalid={fieldError ? true : undefined}
              aria-describedby={[`${id}-name-hint`, fieldError ? `${id}-name-err` : ''].filter(Boolean).join(' ')}
            />
            <span id={`${id}-name-hint`} className="field-hint">
              <Parts parts={t.nameHint(site.name)} />
            </span>
            {fieldError ? (
              <span id={`${id}-name-err`} className="field-error">
                {fieldError.text(l)}
              </span>
            ) : null}
          </div>
          {alert ? (
            <p role="alert" className="form-error">
              {alert.text(l)}
            </p>
          ) : null}
          <div className="row">
            <button type="submit" className="btn btn-danger" disabled={pending}>
              {t.submit}
            </button>
          </div>
          <div aria-live="polite">{pending ? <p>{a.common.requesting}</p> : null}</div>
        </form>
      ) : (
        <div className="stack" aria-live="polite">
          <p>{a.visitorDeletion.accepted}</p>
          {check === 'checking' ? <p className="muted">{t.checking}</p> : null}
          {check === 'gone' ? (
            <>
              <p>{t.gone}</p>
              <div className="row">
                <button type="button" className="btn btn-primary" onClick={onGone}>
                  {t.toSites}
                </button>
              </div>
            </>
          ) : null}
          {check === 'listed' || check === 'failed' ? (
            <>
              <p>
                {check === 'listed' ? t.listed : t.checkFailed}
              </p>
              <div className="row">
                <button type="button" className="btn btn-secondary" onClick={() => void confirmGone()}>
                  {t.recheck}
                </button>
              </div>
            </>
          ) : null}
          <p className="caption">{t.ledger}</p>
        </div>
      )}
    </section>
  );
}
