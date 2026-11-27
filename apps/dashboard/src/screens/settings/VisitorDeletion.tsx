// Visitor deletion (M3, POST /sites/{id}/visitor-deletions, owner) in the settings "데이터 삭제" area (UX 설정과 동의).
// CMP withdrawal only clears that browser's queue and identifiers; server data needs this request. The server answers
// 202 for unknown IDs too (existence is not revealed) and repeats are idempotent, so an unknown outcome (503, no
// answer) is reported as "not confirmed, retry is safe", never as "not accepted". The visitor ID is sent only in the
// body, never logged or stored, and cleared once the request is accepted. Privacy (CODE f2cf1b43): the deletion ledger
// keeps pseudonymous records for replay after a restore; earlier backups and exported files are managed separately;
// keeping consent can add new data under the same ID (order: check the ID, withdraw consent, then request deletion).
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { ApiRequestError, type ApiClient } from '../../api/client.ts';
import { adminKo } from '../../i18n/admin-ko.ts';
import { changeErrSaid, fixed, said, useAdminMessages, type Said } from '../../i18n/useAdminMessages.tsx';
import { outcomeUnknown } from '../../ui/States.tsx';

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
/** Korean fixed text; the screens show the active locale's text. */
export const DELETION_ACCEPTED = adminKo.visitorDeletion.accepted;

type Props = { api: ApiClient; siteId: string };

export function VisitorDeletion({ api, siteId }: Props) {
  const l = useAdminMessages();
  const { a } = l;
  const t = a.visitorDeletion;
  const id = useId();
  const [anon, setAnon] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [errs, setErrors] = useState<{ anon?: Said; confirm?: Said }>({});
  const [alert, setAlert] = useState<Said | null>(null);
  const errors = { anon: errs.anon?.text(l), confirm: errs.confirm?.text(l) };
  const [accepted, setAccepted] = useState<number | null>(null);
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy.current) return;
    const value = anon.trim();
    const found: typeof errs = {};
    if (!UUID_V4.test(value)) found.anon = fixed((x) => x.visitorDeletion.idFormat);
    if (!confirmed) found.confirm = fixed((x) => x.visitorDeletion.confirmRequired);
    setErrors(found);
    setAlert(null);
    setAccepted(null);
    if (found.anon || found.confirm) return;
    busy.current = true;
    setPending(true);
    try {
      const res = await api.requestVisitorDeletion(siteId, { anon_id: value });
      if (!live.current) return;
      setAnon('');
      setConfirmed(false);
      setAccepted(res.ledger_seq);
    } catch (err) {
      if (!live.current) return;
      if (err instanceof ApiRequestError && err.fields.includes('/anon_id')) setErrors({ anon: fixed((x) => x.visitorDeletion.idFormat) });
      setAlert(
        outcomeUnknown(err)
          ? said((x) => x.a.visitorDeletion.unknown(err instanceof ApiRequestError && err.status === 503 ? x.a.visitorDeletion.unavailable : ''))
          : changeErrSaid(err, (x) => x.visitorDeletion.failed, { kept: true }),
      );
    } finally {
      busy.current = false;
      if (live.current) setPending(false);
    }
  }

  return (
    <section className="card stack danger-zone" aria-labelledby={`${id}-h`}>
      <h2 id={`${id}-h`}>{t.title}</h2>
      <p>{t.intro}</p>
      <p className="caption">{t.order}</p>
      <form className="stack" onSubmit={(e) => void submit(e)} noValidate aria-label={t.form}>
        <div className="field">
          <label htmlFor={`${id}-anon`}>{t.id}</label>
          <input
            id={`${id}-anon`}
            value={anon}
            onChange={(e) => setAnon(e.target.value)}
            autoComplete="off"
            spellCheck={false}
            aria-invalid={errors.anon ? true : undefined}
            aria-describedby={[`${id}-anon-hint`, errors.anon ? `${id}-anon-err` : ''].filter(Boolean).join(' ')}
          />
          <span id={`${id}-anon-hint`} className="field-hint">
            {t.idHint}
          </span>
          {errors.anon ? (
            <span id={`${id}-anon-err`} className="field-error">
              {errors.anon}
            </span>
          ) : null}
        </div>
        <div className="field">
          <label className="check">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(e) => setConfirmed(e.target.checked)}
              aria-invalid={errors.confirm ? true : undefined}
              aria-describedby={errors.confirm ? `${id}-confirm-err` : undefined}
            />
            {t.confirmCheck}
          </label>
          {errors.confirm ? (
            <span id={`${id}-confirm-err`} className="field-error">
              {errors.confirm}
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
        <div aria-live="polite">
          {pending ? <p>{a.common.requesting}</p> : null}
          {accepted !== null ? (
            <>
              <p>{t.accepted}</p>
              <p className="caption">
                {t.receipt(String(accepted))}
                {t.ledger}
              </p>
            </>
          ) : null}
        </div>
      </form>
    </section>
  );
}
