// Shared analysis filters (ADR-015 / query-decisions r2 Q1). path_group = PathRules group name (unknown name → empty
// result, not an error), source = entry pageview referrer host, exact ("" = direct traffic), device = entry
// device_type. All filters are AND and applied to the comparison too; they live in the URL.
import { useId, useState, type FormEvent } from 'react';
import { useI18n } from '../i18n/I18n.tsx';
import { deviceLabel } from '../lib/labels.ts';
import { DEVICES, type Device, type Filters } from '../lib/route.ts';

type SourceMode = 'all' | 'direct' | 'host';
type FilterError = 'groupTooLong' | 'hostInvalid';
const HOST = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/;

export function FilterBar({ filters, onApply }: { filters: Filters | undefined; onApply: (f: Filters) => void }) {
  const { m } = useI18n();
  const id = useId();
  const [group, setGroup] = useState(filters?.path_group ?? '');
  const [mode, setMode] = useState<SourceMode>(filters?.source === undefined ? 'all' : filters.source === '' ? 'direct' : 'host');
  const [host, setHost] = useState(filters?.source ?? '');
  const [device, setDevice] = useState<Device | ''>(filters?.device ?? '');
  const [error, setError] = useState<FilterError | null>(null);
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const groupInvalid = error === 'groupTooLong';
  const hostInvalid = error === 'hostInvalid';
  const active = filters !== undefined && Object.keys(filters).length > 0;

  function submit(e: FormEvent) {
    e.preventDefault();
    const out: Filters = {};
    const g = group.trim();
    if (g.length > 64) return setError('groupTooLong');
    if (g) out.path_group = g;
    if (mode === 'direct') out.source = '';
    if (mode === 'host') {
      const h = host.trim().toLowerCase();
      if (!h || h.length > 253 || !HOST.test(h)) return setError('hostInvalid');
      out.source = h;
    }
    if (device) out.device = device;
    setError(null);
    onApply(out);
  }

  return (
    <form className="filter-bar" onSubmit={submit} noValidate aria-label={m.filter.form}>
      <div className="field">
        <label htmlFor={`${id}-group`}>{m.filter.group}</label>
        <input
          id={`${id}-group`}
          value={group}
          onChange={(e) => setGroup(e.target.value)}
          aria-invalid={groupInvalid || undefined}
          aria-describedby={groupInvalid ? `${hintId} ${errorId}` : hintId}
        />
      </div>
      <div className="field">
        <label htmlFor={`${id}-mode`}>{m.filter.source}</label>
        <select id={`${id}-mode`} value={mode} onChange={(e) => {
          const next = e.target.value as SourceMode;
          setMode(next);
          if (next !== 'host' && hostInvalid) setError(null);
        }}>
          <option value="all">{m.filter.all}</option>
          <option value="direct">{m.labels.direct}</option>
          <option value="host">{m.filter.host}</option>
        </select>
      </div>
      {mode === 'host' ? (
        <div className="field">
          <label htmlFor={`${id}-host`}>{m.filter.hostField}</label>
          <input
            id={`${id}-host`}
            value={host}
            onChange={(e) => setHost(e.target.value)}
            aria-invalid={hostInvalid || undefined}
            aria-describedby={hostInvalid ? errorId : undefined}
          />
        </div>
      ) : null}
      <div className="field">
        <label htmlFor={`${id}-device`}>{m.filter.device}</label>
        <select id={`${id}-device`} value={device} onChange={(e) => setDevice(e.target.value as Device | '')}>
          <option value="">{m.filter.all}</option>
          {DEVICES.map((d) => (
            <option key={d} value={d}>
              {deviceLabel(d, m)}
            </option>
          ))}
        </select>
      </div>
      <button type="submit" className="btn btn-secondary">
        {m.filter.apply}
      </button>
      {active ? (
        <button type="button" className="btn btn-text" onClick={() => onApply({})}>
          {m.common.clearFilters}
        </button>
      ) : null}
      <span id={hintId} className="field-hint filter-hint">
        {m.filter.hint}
      </span>
      {error ? (
        <p id={errorId} role="alert" className="form-error filter-hint">
          {m.filter[error]}
        </p>
      ) : null}
    </form>
  );
}
