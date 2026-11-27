// Site settings (PATCH /sites/{id}, owner; viewer reads). Only changed fields are sent (SiteUpdate minProperties 1);
// settings is always the full SiteSettings object. respect_signals feeds the snippet and query_allow needs the
// snippet attribute too, so both show the fixed redeploy warning (UX 설정과 동의). Time zone changes are recomputed
// at query time for past periods as well. retention_days (1~3650) is editable by the owner; it is not presented as an
// approved operational value, it applies at the next cleanup run or server restart (a longer period restores nothing),
// and shrinking it needs an explicit irreversible-deletion confirmation. The
// viewer's "owner only" notice is shown once by SettingsScreen (QA O-7).
import type { SiteDetail } from '@trackmaru/contracts/admin';
import { useId, useMemo, useState, type FormEvent } from 'react';
import { ApiRequestError, type ApiClient } from '../../api/client.ts';
import { adminKo } from '../../i18n/admin-ko.ts';
import { changeErrSaid, fixed, useAdminMessages, type Said } from '../../i18n/useAdminMessages.tsx';
import { formatCount } from '../../lib/format.ts';
import { timeZones } from '../SitesScreen.tsx';

/** Korean fixed warning (UX_GUIDE); the screen shows the active locale's text. */
export const REDEPLOY_WARNING = adminKo.general.redeployWarning;
const QUERY_KEY = /^[a-z0-9_]{1,32}$/;
const RETENTION = /^[0-9]{1,4}$/;
const RETENTION_MAX = 3650;

type Props = { api: ApiClient; site: SiteDetail; role: 'owner' | 'viewer'; onSaved: () => void };

export function GeneralSettings({ api, site, role, onSaved }: Props) {
  const l = useAdminMessages();
  const { a } = l;
  const g = a.general;
  const id = useId();
  const zones = useMemo(() => {
    const z = timeZones();
    return z.includes(site.timezone) ? z : [site.timezone, ...z];
  }, [site.timezone]);
  const [name, setName] = useState(site.name);
  const [tz, setTz] = useState(site.timezone);
  const [respect, setRespect] = useState(site.settings.respect_signals);
  const [allow, setAllow] = useState(site.settings.query_allow.join('\n'));
  const [retentionText, setRetentionText] = useState(String(site.retention_days));
  const [shrinkOk, setShrinkOk] = useState(false);
  const [errs, setErrors] = useState<Record<string, Said>>({});
  const [alert, setAlert] = useState<Said | null>(null);
  const [status, setStatus] = useState<Said | null>(null);
  const errors: Record<string, string> = Object.fromEntries(Object.entries(errs).map(([k, v]) => [k, v.text(l)]));
  const [redeploy, setRedeploy] = useState(false);
  const [pending, setPending] = useState(false);

  const retentionCaption = <span className="muted">{g.retentionCaption}</span>;
  const retention = (
    <p>
      {g.retentionLead}
      <span className="num">{g.retentionDays(formatCount(site.retention_days))}</span> {retentionCaption}
    </p>
  );

  if (role !== 'owner') {
    return (
      <section className="card stack" aria-labelledby={`${id}-h`}>
        <h2 id={`${id}-h`}>{g.title}</h2>
        <dl className="kv">
          <dt>{g.name}</dt>
          <dd>{site.name}</dd>
          <dt>{a.common.timezone}</dt>
          <dd>{site.timezone}</dd>
          <dt>{g.signals}</dt>
          <dd>{site.settings.respect_signals ? g.respected : g.notRespected}</dd>
          <dt>{g.queryAllow}</dt>
          <dd>{site.settings.query_allow.length ? site.settings.query_allow.join(', ') : g.queryAllowNone}</dd>
        </dl>
        {retention}
      </section>
    );
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (pending) return;
    const keys = allow
      .split('\n')
      .map((k) => k.trim())
      .filter(Boolean);
    const found: Record<string, Said> = {};
    const n = name.trim();
    if (!n || n.length > 80) found.name = fixed((x) => x.general.nameLength);
    const days = RETENTION.test(retentionText) ? Number(retentionText) : NaN;
    if (!(days >= 1 && days <= RETENTION_MAX)) found.retention = fixed((x) => x.general.retentionRange);
    else if (days < site.retention_days && !shrinkOk) found.shrink = fixed((x) => x.general.shrinkRequired);
    if (keys.length > 20) found.allow = fixed((x) => x.general.allowMax);
    else if (keys.some((k) => !QUERY_KEY.test(k))) found.allow = fixed((x) => x.general.allowFormat);
    setErrors(found);
    setStatus(null);
    if (Object.keys(found).length) return;

    const body: Parameters<ApiClient['updateSite']>[1] = {};
    if (n !== site.name) body.name = n;
    if (tz !== site.timezone) body.timezone = tz;
    if (days !== site.retention_days) body.retention_days = days;
    const settingsChanged = respect !== site.settings.respect_signals || keys.join('\n') !== site.settings.query_allow.join('\n');
    if (settingsChanged) body.settings = { respect_signals: respect, query_allow: keys as never };
    if (Object.keys(body).length === 0) {
      setStatus(fixed((x) => x.general.noChange));
      return;
    }
    setPending(true);
    setAlert(null);
    try {
      await api.updateSite(site.site_id, body);
      // QA O-5: once shown, a later save of another field does not hide it (redeploy state is unknown here).
      setRedeploy((shown) => shown || settingsChanged);
      setStatus(fixed((x) => x.general.saved));
      onSaved();
    } catch (err) {
      if (err instanceof ApiRequestError && err.code === 'forbidden_prop_key') {
        setErrors({ allow: fixed((x) => x.general.forbiddenKey) });
      } else if (err instanceof ApiRequestError && err.fields.includes('/retention_days')) {
        setErrors({ retention: fixed((x) => x.general.retentionRange) });
      }
      setAlert(changeErrSaid(err, (x) => x.common.saveFailed, { kept: true }));
    } finally {
      setPending(false);
    }
  }

  const desc = (k: string, hint: boolean) => [hint ? `${id}-${k}-hint` : '', errors[k] ? `${id}-${k}-err` : ''].filter(Boolean).join(' ') || undefined;

  return (
    <section className="card stack" aria-labelledby={`${id}-h`}>
      <h2 id={`${id}-h`}>{g.title}</h2>
      <form className="stack" onSubmit={(e) => void submit(e)} noValidate aria-label={g.form}>
        <div className="field">
          <label htmlFor={`${id}-name`}>{g.siteName}</label>
          <input id={`${id}-name`} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} aria-invalid={errors.name ? true : undefined} aria-describedby={desc('name', false)} />
          {errors.name ? (
            <span id={`${id}-name-err`} className="field-error">
              {errors.name}
            </span>
          ) : null}
        </div>
        <div className="field">
          <label htmlFor={`${id}-tz`}>{a.common.timezone}</label>
          <select id={`${id}-tz`} value={tz} onChange={(e) => setTz(e.target.value)} aria-describedby={`${id}-tz-hint`}>
            {zones.map((z) => (
              <option key={z} value={z}>
                {z}
              </option>
            ))}
          </select>
          <span id={`${id}-tz-hint`} className="field-hint">
            {g.tzHint}
          </span>
        </div>
        <label className="check">
          <input type="checkbox" checked={respect} onChange={(e) => setRespect(e.target.checked)} />
          {g.respectCheck}
        </label>
        <p className="caption">{g.respectCaption}</p>
        <div className="field">
          <label htmlFor={`${id}-allow`}>{g.allowLabel}</label>
          <textarea
            id={`${id}-allow`}
            rows={3}
            value={allow}
            onChange={(e) => setAllow(e.target.value)}
            aria-invalid={errors.allow ? true : undefined}
            aria-describedby={desc('allow', true)}
          />
          <span id={`${id}-allow-hint`} className="field-hint">
            {g.allowHint}
          </span>
          {errors.allow ? (
            <span id={`${id}-allow-err`} className="field-error">
              {errors.allow}
            </span>
          ) : null}
        </div>
        <div className="field">
          <label htmlFor={`${id}-ret`}>{g.retentionLabel}</label>
          <input
            id={`${id}-ret`}
            inputMode="numeric"
            value={retentionText}
            onChange={(e) => setRetentionText(e.target.value)}
            aria-invalid={errors.retention ? true : undefined}
            aria-describedby={desc('ret', true)}
          />
          <span id={`${id}-ret-hint`} className="field-hint">
            {g.retentionHintLead}
            {retentionCaption}
          </span>
          {errors.retention ? (
            <span id={`${id}-ret-err`} className="field-error">
              {errors.retention}
            </span>
          ) : null}
        </div>
        {RETENTION.test(retentionText) && Number(retentionText) >= 1 && Number(retentionText) < site.retention_days ? (
          <div className="field">
            <label className="check">
              <input
                type="checkbox"
                checked={shrinkOk}
                onChange={(e) => setShrinkOk(e.target.checked)}
                aria-invalid={errors.shrink ? true : undefined}
                aria-describedby={errors.shrink ? `${id}-shrink-err` : undefined}
              />
              {g.shrinkCheck}
            </label>
            {errors.shrink ? (
              <span id={`${id}-shrink-err`} className="field-error">
                {errors.shrink}
              </span>
            ) : null}
          </div>
        ) : null}
        {alert ? (
          <p role="alert" className="form-error">
            {alert.text(l)}
          </p>
        ) : null}
        <div className="row">
          <button type="submit" className="btn btn-primary" disabled={pending}>
            {g.submit}
          </button>
        </div>
        <div aria-live="polite">
          {status ? <p>{status.text(l)}</p> : null}
          {redeploy ? <p className="field-error">{g.redeployWarning}</p> : null}
        </div>
      </form>
    </section>
  );
}
