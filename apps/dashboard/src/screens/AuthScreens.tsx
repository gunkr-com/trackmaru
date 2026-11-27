// First-run setup and login (pre-session POSTs). Failure reasons are generic; secrets are never rendered.
import type { Me } from '@trackmaru/contracts/admin';
import { useId, useState, type FormEvent, type ReactNode } from 'react';
import { ApiRequestError, type ApiClient } from '../api/client.ts';
import { LocaleSwitch } from '../i18n/I18n.tsx';
import { fixed, said, useAdminMessages, type AdminLocale, type Said } from '../i18n/useAdminMessages.tsx';
import { errorMessage } from '../ui/States.tsx';

function Field({
  label,
  type = 'text',
  value,
  onChange,
  autoComplete,
  hint,
  invalid,
}: {
  label: string;
  type?: string;
  value: string;
  onChange: (v: string) => void;
  autoComplete: string;
  hint?: string;
  invalid?: boolean;
}) {
  const id = useId();
  const hintId = `${id}-hint`;
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        type={type}
        value={value}
        autoComplete={autoComplete}
        required
        aria-invalid={invalid ? true : undefined}
        aria-describedby={hint ? hintId : undefined}
        onChange={(e) => onChange(e.target.value)}
      />
      {hint ? (
        <span id={hintId} className="field-hint">
          {hint}
        </span>
      ) : null}
    </div>
  );
}

function AuthCard({ title, intro, children }: { title: string; intro: string; children: ReactNode }) {
  return (
    <main id="main" className="auth">
      <div className="auth-card card">
        <LocaleSwitch className="auth-locale" />
        <h1>{title}</h1>
        <p className="muted">{intro}</p>
        {children}
      </div>
    </main>
  );
}

function loginError(err: unknown): Said {
  if (err instanceof ApiRequestError && (err.code === 'invalid_credentials' || err.status === 401)) return fixed((a) => a.auth.badCredentials);
  if (err instanceof ApiRequestError && err.status === 400) return fixed((a) => a.auth.badRequest);
  return said((l: AdminLocale) => errorMessage(err, l.m));
}

export function LoginScreen({ api, onDone }: { api: ApiClient; onDone: (me: Me) => void }) {
  const l = useAdminMessages();
  const { a } = l;
  const [login, setLogin] = useState('');
  const [password, setPassword] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<Said | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      const me = await api.login({ login, password });
      onDone(me);
    } catch (err) {
      setPassword('');
      setError(loginError(err));
      setPending(false);
    }
  }

  return (
    <AuthCard title={a.auth.loginTitle} intro={a.auth.loginIntro}>
      <form onSubmit={submit} noValidate>
        <Field label={a.common.loginId} value={login} onChange={setLogin} autoComplete="username" />
        <Field label={a.auth.password} type="password" value={password} onChange={setPassword} autoComplete="current-password" />
        {error ? (
          <p role="alert" className="form-error">
            {error.text(l)}
          </p>
        ) : null}
        <button type="submit" className="btn btn-primary btn-block" disabled={pending}>
          {pending ? a.auth.loggingIn : a.auth.login}
        </button>
      </form>
    </AuthCard>
  );
}

export function SetupScreen({ api, onDone, onGoLogin }: { api: ApiClient; onDone: (me: Me) => void; onGoLogin: () => void }) {
  const l = useAdminMessages();
  const { a } = l;
  const [token, setToken] = useState('');
  const [login, setLogin] = useState('');
  const [password, setPassword] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<{ said: Said; closed: boolean; fields: string[] } | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      const me = await api.setup({ setup_token: token, login, password });
      onDone(me);
    } catch (err) {
      const closed = err instanceof ApiRequestError && err.code === 'setup_closed';
      const fields = err instanceof ApiRequestError ? err.fields : [];
      setError({
        said: closed ? fixed((m) => m.auth.setupClosed) : loginError(err),
        closed,
        fields,
      });
      setPassword('');
      setPending(false);
    }
  }

  const invalid = (f: string) => error?.fields.some((x) => x === `/${f}` || x === f) ?? false;

  return (
    <AuthCard title={a.auth.setupTitle} intro={a.auth.setupIntro}>
      <form onSubmit={submit} noValidate>
        <Field label={a.auth.setupToken} type="password" value={token} onChange={setToken} autoComplete="one-time-code" invalid={invalid('setup_token')} />
        <Field label={a.common.loginId} value={login} onChange={setLogin} autoComplete="username" invalid={invalid('login')} />
        <Field
          label={a.auth.password}
          type="password"
          value={password}
          onChange={setPassword}
          autoComplete="new-password"
          hint={a.auth.passwordHint}
          invalid={invalid('password')}
        />
        {error ? (
          <p role="alert" className="form-error">
            {error.said.text(l)}
          </p>
        ) : null}
        {error?.closed ? (
          <button type="button" className="btn btn-secondary btn-block" onClick={onGoLogin}>
            {a.auth.toLogin}
          </button>
        ) : (
          <button type="submit" className="btn btn-primary btn-block" disabled={pending}>
            {pending ? a.common.creating : a.auth.createAdmin}
          </button>
        )}
      </form>
    </AuthCard>
  );
}
