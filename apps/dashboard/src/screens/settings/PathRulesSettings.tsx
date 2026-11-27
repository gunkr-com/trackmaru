// Path rules (GET owner+viewer, PUT owner). Evaluated in order; the first matching normalize rule rewrites the path to
// the pattern text; group rules name paths for the path_group filter and page rows. Applied at query time to stored
// events (retroactive). Edited as one rule per line: "normalize /order/:id" or "group <name> /blog/*".
import type { PathRule } from '@trackmaru/contracts/admin';
import { useEffect, useId, useState, type FormEvent } from 'react';
import type { ApiClient } from '../../api/client.ts';
import { adminKo, type AdminMessages } from '../../i18n/admin-ko.ts';
import { changeErrSaid, fixed, said, useAdminMessages, type Said } from '../../i18n/useAdminMessages.tsx';
import { ErrorBlock, LoadingBlock } from '../../ui/States.tsx';

const NORMALIZE = /^\/([A-Za-z0-9._~%-]+|:[a-z_]{1,32})?(\/([A-Za-z0-9._~%-]+|:[a-z_]{1,32}))*$/;
const GROUP_NAME = /^[a-z0-9_.:-]{1,64}$/;
const GROUP_PATTERN = /^\/[^?#\s]*$/;

export function ruleLine(r: PathRule): string {
  return r.kind === 'normalize' ? `normalize ${r.pattern}` : `group ${r.name} ${r.pattern}`;
}

export function parseRuleLines(text: string, msg: AdminMessages['pathRules'] = adminKo.pathRules): { rules: PathRule[] } | { error: string } {
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length > 100) return { error: msg.max };
  const rules: PathRule[] = [];
  for (const [i, line] of lines.entries()) {
    const parts = line.split(/\s+/);
    const line_ = i + 1;
    if (parts[0] === 'normalize' && parts.length === 2) {
      const pattern = parts[1]!;
      if (pattern.length > 256 || !NORMALIZE.test(pattern)) return { error: msg.normalizeBad(line_) };
      rules.push({ kind: 'normalize', pattern });
    } else if (parts[0] === 'group' && parts.length === 3) {
      const [, name, pattern] = parts as [string, string, string];
      if (!GROUP_NAME.test(name)) return { error: msg.groupNameBad(line_) };
      if (pattern.length > 256 || !GROUP_PATTERN.test(pattern)) return { error: msg.groupPatternBad(line_) };
      rules.push({ kind: 'group', name, pattern });
    } else {
      return { error: msg.formatBad(line_) };
    }
  }
  return { rules };
}

type Props = { api: ApiClient; siteId: string; role: 'owner' | 'viewer' };

export function PathRulesSettings({ api, siteId, role, onChanged }: Props & { onChanged?: () => void }) {
  const l = useAdminMessages();
  const t = l.a.pathRules;
  const id = useId();
  const [state, setState] = useState<{ kind: 'loading' } | { kind: 'error'; error: unknown } | { kind: 'ready'; rules: PathRule[] }>({ kind: 'loading' });
  const [text, setText] = useState('');
  const [error, setError] = useState<Said | null>(null);
  const [alert, setAlert] = useState<Said | null>(null);
  const [status, setStatus] = useState<Said | null>(null);
  const [pending, setPending] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    api.getPathRules(siteId).then(
      (r) => {
        if (!live) return;
        setState({ kind: 'ready', rules: r.rules });
        setText(r.rules.map(ruleLine).join('\n'));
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
    const snapshot = text;
    const parsed = parseRuleLines(snapshot);
    if ('error' in parsed) return setError(said((x) => (parseRuleLines(snapshot, x.a.pathRules) as { error: string }).error));
    setError(null);
    setAlert(null);
    setPending(true);
    try {
      const saved = await api.putPathRules(siteId, { rules: parsed.rules });
      setState({ kind: 'ready', rules: saved.rules });
      setStatus(fixed((a) => a.pathRules.saved));
      onChanged?.();
    } catch (err) {
      setAlert(changeErrSaid(err, (a) => a.common.saveFailed, { kept: true }));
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
      {state.kind === 'ready' && role !== 'owner' ? (
        state.rules.length === 0 ? (
          <p className="muted">{t.none}</p>
        ) : (
          <ol className="plain">
            {state.rules.map((r, i) => (
              <li key={`${i}-${ruleLine(r)}`} className="num">
                {r.kind === 'normalize' ? t.normalizeItem(String(i + 1), r.pattern) : t.groupItem(String(i + 1), r.name, r.pattern)}
              </li>
            ))}
          </ol>
        )
      ) : null}
      {state.kind === 'ready' && role === 'owner' ? (
        <form className="stack" onSubmit={(e) => void save(e)} noValidate aria-label={t.form}>
          <div className="field">
            <label htmlFor={`${id}-rules`}>{t.label}</label>
            <textarea
              id={`${id}-rules`}
              className="num"
              rows={5}
              value={text}
              onChange={(e) => setText(e.target.value)}
              aria-invalid={error ? true : undefined}
              aria-describedby={`${id}-hint${error ? ` ${id}-err` : ''}`}
            />
            <span id={`${id}-hint`} className="field-hint">
              {t.hint}
            </span>
            {error ? (
              <span id={`${id}-err`} className="field-error">
                {error.text(l)}
              </span>
            ) : null}
          </div>
          {alert ? (
            <p role="alert" className="form-error">
              {alert.text(l)}
            </p>
          ) : null}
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
