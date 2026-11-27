// Goal editor (admin-api.md goals CRUD + preview, owner only). Rules are evaluated at query time over stored events
// (retroactive). `prefix` is a plain string prefix (query-decisions r2 Q6). Saving writes config history and an
// automatic config_change annotation that keeps the goal name even after deletion (privacy O-A3 notice).
import type { GoalPreview } from '@trackmaru/contracts/admin';
import type { GoalKind } from '@trackmaru/contracts/query';
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { ApiRequestError, type ApiClient } from '../api/client.ts';
import { changeErrSaid, useAdminMessages, type AdminLocale, type Said } from '../i18n/useAdminMessages.tsx';
import { emptyForm, formFromRule, ruleFromForm, type GoalForm, type RuleType } from '../lib/goal-rule.ts';
import { goalKindLabel } from '../lib/labels.ts';
import { buildPath } from '../lib/route.ts';
import { ErrorBlock, errorMessage, LoadingBlock, Notice } from '../ui/States.tsx';
import { linkHandler } from './PagesScreen.tsx';

const KINDS: GoalKind[] = ['intent', 'channel_move', 'completion', 'content'];
const RULE_TYPES: RuleType[] = ['pageview_path', 'click', 'form', 'custom'];
/** Field errors kept as a resolver so they re-render in the active language. */
type Errs = { readonly get: (l: AdminLocale) => Record<string, string> };
const NO_ERRS: Errs = { get: () => ({}) };
const SERVER_FIELD: Record<string, string> = {
  '/name': 'goalName',
  '/rule/value': 'value',
  '/rule/host': 'host',
  '/rule/dpath': 'dpath',
  '/rule/label': 'label',
  '/rule/section': 'section',
  '/rule/form': 'form',
  '/rule/name': 'name',
  '/rule/attrs': 'attrs',
};

type Props = {
  api: ApiClient;
  siteId: string;
  goalId: string | null;
  role: 'owner' | 'viewer';
  onDone: (path: string) => void;
  onOpen?: (path: string) => void;
};

function Field({ id, label, error, hint, children }: { id: string; label: string; error?: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children}
      {hint ? (
        <span id={`${id}-hint`} className="field-hint">
          {hint}
        </span>
      ) : null}
      {error ? (
        <span id={`${id}-err`} className="field-error">
          {error}
        </span>
      ) : null}
    </div>
  );
}

export function GoalEditScreen({ api, siteId, goalId, role, onDone, onOpen }: Props) {
  const l = useAdminMessages();
  const { a, m } = l;
  const id = useId();
  const listHref = buildPath({ name: 'goals', siteId });
  const [load, setLoad] = useState<{ kind: 'loading' } | { kind: 'error'; error: unknown } | { kind: 'missing' } | { kind: 'ready' }>(
    goalId ? { kind: 'loading' } : { kind: 'ready' },
  );
  const [name, setName] = useState('');
  const [kind, setKind] = useState<GoalKind>('completion');
  const [form, setForm] = useState<GoalForm>(emptyForm());
  const [errs, setErrs] = useState<Errs>(NO_ERRS);
  const [alert, setAlert] = useState<Said | null>(null);
  const [pending, setPending] = useState(false);
  // DSH-M2-PREV01: a preview (or its failure) is kept with the rule form it was asked for and shown only while the
  // form is unchanged; name and kind are not part of the rule.
  const [preview, setPreview] = useState<{ key: string; result: GoalPreview } | { key: string; error: unknown } | null>(null);
  const previewSeq = useRef(0);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!goalId || role !== 'owner') return;
    let live = true;
    api.listGoals(siteId).then(
      (list) => {
        if (!live) return;
        const g = list.goals.find((x) => x.goal_id === goalId);
        if (!g) return setLoad({ kind: 'missing' });
        setName(g.name);
        setKind(g.kind);
        setForm(formFromRule(g.rule));
        setLoad({ kind: 'ready' });
      },
      (error: unknown) => {
        if (live) setLoad({ kind: 'error', error });
      },
    );
    return () => {
      live = false;
    };
  }, [api, siteId, goalId, role, attempt]);

  const back = (
    <p>
      <a href={listHref} onClick={linkHandler(onOpen, listHref)}>
        {a.goalEdit.backToList}
      </a>
    </p>
  );
  if (role !== 'owner') {
    return (
      <div className="empty card">
        <p>{a.goalEdit.ownerOnly}</p>
        {back}
      </div>
    );
  }
  if (load.kind === 'loading') return <LoadingBlock label={a.goalEdit.loading} />;
  if (load.kind === 'error') return <ErrorBlock error={load.error} onRetry={() => setAttempt((n) => n + 1)} />;
  if (load.kind === 'missing') {
    return (
      <div className="empty card">
        <p>{a.goalEdit.missing}</p>
        {back}
      </div>
    );
  }

  const errors = errs.get(l);
  const set = <K extends keyof GoalForm>(k: K, v: GoalForm[K]) => setForm((f) => ({ ...f, [k]: v }));
  const current = preview && preview.key === JSON.stringify(form) ? preview : null;
  const fid = (k: string) => `${id}-${k}`;
  const described = (k: string, hint = false) => [hint ? `${fid(k)}-hint` : '', errors[k] ? `${fid(k)}-err` : ''].filter(Boolean).join(' ') || undefined;
  const inv = (k: string) => (errors[k] ? true : undefined);

  function check(): ReturnType<typeof ruleFromForm> | null {
    const snapshot = form;
    const n = name.trim();
    const badName = !n || n.length > 80;
    const next: Errs = {
      get: (x) => {
        const e: Record<string, string> = { ...(ruleFromForm(snapshot, x.a.goalRule).errors ?? {}) };
        if (badName) e.goalName = x.a.goalEdit.nameLength;
        return e;
      },
    };
    setErrs(next);
    const r = ruleFromForm(snapshot, a.goalRule);
    if (r.errors || badName) {
      setAlert(null);
      return null;
    }
    return r;
  }

  async function onPreview() {
    const snapshot = form;
    const r = ruleFromForm(snapshot, a.goalRule);
    if (r.errors) return setErrs({ get: (x) => ruleFromForm(snapshot, x.a.goalRule).errors ?? {} });
    setErrs(NO_ERRS);
    const key = JSON.stringify(form);
    const seq = ++previewSeq.current;
    setPreview(null);
    try {
      const result = await api.previewGoal(siteId, { rule: r.rule });
      if (seq === previewSeq.current) setPreview({ key, result });
    } catch (error) {
      if (seq === previewSeq.current) setPreview({ key, error });
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (pending) return;
    const r = check();
    if (!r?.rule) return;
    setPending(true);
    try {
      const body = { name: name.trim(), kind, rule: r.rule };
      if (goalId) await api.updateGoal(siteId, goalId, body);
      else await api.createGoal(siteId, body);
      onDone(listHref);
    } catch (err) {
      const fields = err instanceof ApiRequestError ? err.fields : [];
      const keys = fields.map((f) => SERVER_FIELD[f]).filter((k): k is string => Boolean(k));
      setErrs({ get: (x) => Object.fromEntries(keys.map((k) => [k, x.a.goalEdit.serverRejected])) });
      setAlert(changeErrSaid(err, (x) => x.common.saveFailed, { kept: true }));
    } finally {
      setPending(false);
    }
  }

  async function remove() {
    if (!goalId) return;
    setPending(true);
    try {
      await api.deleteGoal(siteId, goalId);
      onDone(listHref);
    } catch (err) {
      setAlert(changeErrSaid(err, (x) => x.goalEdit.deleteFailed));
      setPending(false);
    }
  }

  return (
    <>
      {back}
      <Notice tone="info" title={a.goalEdit.retroTitle}>
        {a.goalEdit.retroBody}
      </Notice>
      <p className="caption">{a.goalEdit.nameCaption}</p>
      <form className="card stack goal-form" onSubmit={(e) => void submit(e)} noValidate aria-label={a.goalEdit.form}>
        <Field id={fid('goalName')} label={a.goalEdit.name} error={errors.goalName}>
          <input id={fid('goalName')} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} aria-invalid={inv('goalName')} aria-describedby={described('goalName')} />
        </Field>
        <Field id={fid('kind')} label={a.goalEdit.kind} hint={a.goalEdit.kindHint}>
          <select id={fid('kind')} value={kind} onChange={(e) => setKind(e.target.value as GoalKind)} aria-describedby={`${fid('kind')}-hint`}>
            {KINDS.map((k) => (
              <option key={k} value={k}>
                {`${goalKindLabel(k, m)} (${k})`}
              </option>
            ))}
          </select>
        </Field>
        <Field id={fid('type')} label={a.goalEdit.ruleType}>
          <select
            id={fid('type')}
            value={form.type}
            onChange={(e) => {
              set('type', e.target.value as RuleType);
              setErrs(NO_ERRS);
              setPreview(null);
            }}
          >
            {RULE_TYPES.map((v) => (
              <option key={v} value={v}>
                {a.goalEdit.ruleTypes[v]}
              </option>
            ))}
          </select>
        </Field>

        {form.type === 'pageview_path' ? (
          <>
            <Field
              id={fid('match')}
              label={a.goalEdit.match}
              hint={form.match === 'prefix' ? a.goalEdit.matchHintPrefix : form.match === 'pattern' ? a.goalEdit.matchHintPattern : a.goalEdit.matchHintExact}
            >
              <select id={fid('match')} value={form.match} onChange={(e) => set('match', e.target.value as GoalForm['match'])} aria-describedby={`${fid('match')}-hint`}>
                <option value="exact">{a.goalEdit.matchExact}</option>
                <option value="prefix">{a.goalEdit.matchPrefix}</option>
                <option value="pattern">{a.goalEdit.matchPattern}</option>
              </select>
            </Field>
            <Field id={fid('value')} label={a.goalEdit.path} error={errors.value}>
              <input id={fid('value')} value={form.value} onChange={(e) => set('value', e.target.value)} aria-invalid={inv('value')} aria-describedby={described('value')} />
            </Field>
          </>
        ) : null}

        {form.type === 'click' ? (
          <fieldset className="stack" aria-describedby={errors.click ? `${fid('click')}-err` : undefined}>
            <legend>{a.goalEdit.clickLegend}</legend>
            {errors.click ? (
              <span id={`${fid('click')}-err`} className="field-error">
                {errors.click}
              </span>
            ) : null}
            <Field id={fid('clickKind')} label={a.goalEdit.clickKind}>
              <select id={fid('clickKind')} value={form.clickKind} onChange={(e) => set('clickKind', e.target.value as GoalForm['clickKind'])}>
                <option value="">{a.goalEdit.unset}</option>
                <option value="outbound">{a.goalEdit.clickKinds.outbound}</option>
                <option value="download">{a.goalEdit.clickKinds.download}</option>
                <option value="contact">{a.goalEdit.clickKinds.contact}</option>
                <option value="tagged">{a.goalEdit.clickKinds.tagged}</option>
              </select>
            </Field>
            <Field id={fid('host')} label={a.goalEdit.host} error={errors.host} hint={a.goalEdit.hostHint}>
              <input id={fid('host')} value={form.host} onChange={(e) => set('host', e.target.value)} aria-invalid={inv('host')} aria-describedby={described('host', true)} />
            </Field>
            <Field id={fid('dpath')} label={a.goalEdit.dpath} error={errors.dpath} hint={a.goalEdit.dpathHint}>
              <input id={fid('dpath')} value={form.dpath} onChange={(e) => set('dpath', e.target.value)} aria-invalid={inv('dpath')} aria-describedby={described('dpath', true)} />
            </Field>
            <Field id={fid('scheme')} label={a.goalEdit.scheme}>
              <select id={fid('scheme')} value={form.scheme} onChange={(e) => set('scheme', e.target.value as GoalForm['scheme'])}>
                <option value="">{a.goalEdit.unset}</option>
                <option value="mailto">mailto</option>
                <option value="tel">tel</option>
              </select>
            </Field>
            <Field id={fid('label')} label={a.goalEdit.label} error={errors.label}>
              <input id={fid('label')} value={form.label} onChange={(e) => set('label', e.target.value)} aria-invalid={inv('label')} aria-describedby={described('label')} />
            </Field>
            <Field id={fid('section')} label={a.goalEdit.section} error={errors.section}>
              <input id={fid('section')} value={form.section} onChange={(e) => set('section', e.target.value)} aria-invalid={inv('section')} aria-describedby={described('section')} />
            </Field>
          </fieldset>
        ) : null}

        {form.type === 'form' ? (
          <>
            <Field id={fid('stage')} label={a.goalEdit.stage} hint={a.goalEdit.stageHint}>
              <select id={fid('stage')} value={form.stage} onChange={(e) => set('stage', e.target.value as GoalForm['stage'])} aria-describedby={`${fid('stage')}-hint`}>
                <option value="submit">{a.goalEdit.stageSubmit}</option>
                <option value="success">{a.goalEdit.stageSuccess}</option>
              </select>
            </Field>
            <Field id={fid('form')} label={a.goalEdit.formLabel} error={errors.form}>
              <input id={fid('form')} value={form.form} onChange={(e) => set('form', e.target.value)} aria-invalid={inv('form')} aria-describedby={described('form')} />
            </Field>
          </>
        ) : null}

        {form.type === 'custom' ? (
          <>
            <Field id={fid('name')} label={a.goalEdit.eventName} error={errors.name}>
              <input id={fid('name')} value={form.name} onChange={(e) => set('name', e.target.value)} aria-invalid={inv('name')} aria-describedby={described('name')} />
            </Field>
            <Field
              id={fid('attrs')}
              label={a.goalEdit.attrs}
              error={errors.attrs}
              hint={a.goalEdit.attrsHint}
            >
              <textarea id={fid('attrs')} value={form.attrs} rows={3} onChange={(e) => set('attrs', e.target.value)} aria-invalid={inv('attrs')} aria-describedby={described('attrs', true)} />
            </Field>
          </>
        ) : null}

        <div className="row">
          <button type="button" className="btn btn-secondary" onClick={() => void onPreview()}>
            {a.goalEdit.preview}
          </button>
        </div>
        <div aria-live="polite">
          {current && 'result' in current ? (
            <>
              <p className="num">{a.goalEdit.previewResult(current.result.from, current.result.to, String(current.result.matches_7d))}</p>
              {current.result.matches_7d === 0 ? <p className="field-error">{a.goalEdit.previewZero}</p> : null}
            </>
          ) : null}
        </div>
        {current && 'error' in current ? (
          <p role="alert" className="form-error">
            {a.goalEdit.previewFailed(errorMessage(current.error, m))}
          </p>
        ) : null}
        {alert ? (
          <p role="alert" className="form-error">
            {alert.text(l)}
          </p>
        ) : null}
        <div className="row">
          <button type="submit" className="btn btn-primary" disabled={pending}>
            {pending ? a.goalEdit.saving : a.goalEdit.save}
          </button>
        </div>
      </form>

      {goalId ? (
        <section className="card stack danger-zone" aria-label={a.goalEdit.deleteZone}>
          {confirmDelete ? (
            <>
              <p>{a.goalEdit.deleteNotice}</p>
              <div className="row">
                <button type="button" className="btn btn-danger" onClick={() => void remove()} disabled={pending}>
                  {a.common.confirmDelete}
                </button>
                <button type="button" className="btn btn-secondary" onClick={() => setConfirmDelete(false)}>
                  {a.common.cancel}
                </button>
              </div>
            </>
          ) : (
            <button type="button" className="btn btn-secondary" onClick={() => setConfirmDelete(true)}>
              {a.goalEdit.deleteGoal}
            </button>
          )}
        </section>
      ) : null}
    </>
  );
}
