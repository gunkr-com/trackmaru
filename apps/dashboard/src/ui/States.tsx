// Loading / error / notice blocks (UX 상태별 다음 행동). Loading never shows provisional zeros.
import type { ReactNode } from 'react';
import { ApiRequestError } from '../api/client.ts';
import { useI18n } from '../i18n/I18n.tsx';
import { ko, type Messages } from '../i18n/ko.ts';

export function LoadingBlock({ label }: { label: string }) {
  return (
    <div role="status" aria-busy="true" aria-live="polite" className="loading">
      <span className="skeleton" aria-hidden="true" />
      <span className="skeleton skeleton-short" aria-hidden="true" />
      <span className="sr-only">{label}</span>
    </div>
  );
}

export function errorMessage(err: unknown, m: Messages = ko): string {
  const e = m.errors;
  if (!(err instanceof ApiRequestError)) return e.unknown;
  if (err.status === 0) return e.network;
  if (err.status === 401) return e.expired;
  if (err.status === 503) return e.unavailable;
  if (err.status === 404) return e.notFound;
  if (err.code === 'csrf') return e.csrf;
  if (err.status === 403) return e.forbidden;
  if (err.status === 429) return e.rateLimited;
  if (err.status === 400) return e.badRequest;
  return e.server;
}

/** No answer, or a 5xx after the request may already have been applied: the result of a change is unknown. */
export function outcomeUnknown(err: unknown): boolean {
  return !(err instanceof ApiRequestError) || err.status === 0 || err.status >= 500;
}

/**
 * Message for a failed change (save, delete, rotate, invite; DSH-M2-ERR01). A definite server answer keeps its reason
 * (csrf → reload, 403, 429, 400 …); an unknown outcome never claims that nothing changed.
 */
export function changeErrorMessage(err: unknown, failed: string, opts: { kept?: boolean } = {}, m: Messages = ko): string {
  const kept = opts.kept ? m.errors.kept : '';
  if (outcomeUnknown(err)) return `${m.errors.outcomeUnknown}${kept}`;
  return `${failed}${kept} ${errorMessage(err, m)}`;
}

export function ErrorBlock({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const { m } = useI18n();
  return (
    <div className="notice notice-error">
      <p role="alert">{errorMessage(error, m)}</p>
      {onRetry ? (
        <button type="button" className="btn btn-secondary" onClick={onRetry}>
          {m.common.retry}
        </button>
      ) : null}
    </div>
  );
}

export function Notice({ tone, title, children }: { tone: 'info' | 'warn' | 'error'; title: string; children: ReactNode }) {
  return (
    <div className={`notice notice-${tone}`}>
      <strong className="notice-title">{title}</strong> <span>{children}</span>
    </div>
  );
}
