// App shell: sidebar (drawer below 768px), top controls (site, period, site time zone, exclusions), main.
// UI_GUIDE 레이아웃. M1 shows only the screens that exist in M1 (meta.stage M1 hides M2 menus).
import type { SiteSummary } from '@trackmaru/contracts/admin';
import { useEffect, useId, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { LocaleSwitch, useI18n } from '../i18n/I18n.tsx';
import { filterSummary } from '../lib/labels.ts';
import { buildPath, type AnalysisName, type QueryInput, type RouteInput } from '../lib/route.ts';

export type ShellPage = AnalysisName | 'settings' | 'install' | 'sites';
/** What the shell needs about the current site; from the site list, or from SiteDetail when the list failed. */
export type ShellSite = Pick<SiteSummary, 'site_id' | 'name' | 'timezone'>;

type Props = {
  login: string;
  site: ShellSite | null;
  stage: 'M1' | 'M2' | null;
  current: ShellPage;
  period: { from: string; to: string } | null;
  /** Shared query state (period, compare, filters) carried by the analysis links. */
  query?: QueryInput;
  /** Current route, to build the "clear filters" target (defaults to the current analysis screen). */
  here?: RouteInput;
  siteListError?: boolean;
  onRetrySites?: () => void;
  onNavigate: (path: string) => void;
  onLogout: () => void;
  children: ReactNode;
};

const M2_ANALYSIS: AnalysisName[] = ['overview', 'pages', 'goals', 'sources', 'quality'];

export function Shell({ login, site, stage, current, period, query, here, siteListError = false, onRetrySites, onNavigate, onLogout, children }: Props) {
  const { m } = useI18n();
  const t = m.shell;
  const [open, setOpen] = useState(false);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const navId = useId();

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        toggleRef.current?.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);

  const q: QueryInput = query ?? { from: period?.from ?? null, to: period?.to ?? null };
  const links: Array<{ page: ShellPage; label: string; href: string }> = [];
  if (site && stage === 'M2') {
    for (const page of M2_ANALYSIS) links.push({ page, label: t[page], href: buildPath({ name: page, siteId: site.site_id, ...q }) });
    links.push({ page: 'settings', label: t.settings, href: buildPath({ name: 'settings', siteId: site.site_id }) });
    links.push({ page: 'install', label: t.install, href: buildPath({ name: 'install', siteId: site.site_id }) });
  } else if (site) {
    links.push({ page: 'overview', label: t.overview, href: buildPath({ name: 'overview', siteId: site.site_id, from: q.from ?? null, to: q.to ?? null }) });
    links.push({ page: 'install', label: t.install, href: buildPath({ name: 'install', siteId: site.site_id }) });
  }
  links.push({ page: 'sites', label: t.sites, href: buildPath({ name: 'sites' }) });

  const filters = filterSummary(q.filters, m);
  const clearTarget = () => {
    if (here) return buildPath({ ...here, filters: undefined } as RouteInput);
    const page = ((M2_ANALYSIS as string[]).includes(current) ? current : 'overview') as AnalysisName;
    return buildPath({ name: page, siteId: site!.site_id, ...q, filters: undefined });
  };

  const follow = (href: string) => (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    setOpen(false);
    onNavigate(href);
  };

  return (
    <div className="shell">
      <a className="skip-link" href="#main">
        {t.skip}
      </a>
      <header className="sidebar">
        <div className="brand-row">
          <span className="brand">
            <svg aria-hidden="true" focusable="false" width="16" height="16" viewBox="0 0 16 16">
              <rect x="1" y="1" width="14" height="14" rx="3" fill="currentColor" />
            </svg>
            Trackmaru
          </span>
          <button
            ref={toggleRef}
            type="button"
            className="btn btn-secondary menu-toggle"
            aria-expanded={open}
            aria-controls={navId}
            onClick={() => setOpen((v) => !v)}
          >
            {t.menu}
          </button>
        </div>
        <nav id={navId} aria-label={t.nav} className={open ? 'nav nav-open' : 'nav'}>
          <ul>
            {links.map((l) => (
              <li key={l.page}>
                <a href={l.href} aria-current={l.page === current ? 'page' : undefined} onClick={follow(l.href)}>
                  {l.label}
                </a>
              </li>
            ))}
          </ul>
          <div className="account">
            <span className="muted">{login}</span>
            <button type="button" className="btn btn-text" onClick={onLogout}>
              {t.logout}
            </button>
            <LocaleSwitch />
          </div>
        </nav>
      </header>
      <div className="content">
        <section className="topbar" aria-label={t.conditions}>
          {site ? (
            <>
              <span className="topbar-item">
                <span className="muted">{t.site}</span> <strong>{site.name}</strong>
              </span>
              {period ? (
                <span className="topbar-item num">
                  <span className="muted">{t.period}</span> {period.from} ~ {period.to}
                </span>
              ) : null}
              <span className="topbar-item">
                <span className="muted">{t.timezone}</span> {site.timezone}
              </span>
              <span className="badge badge-accent">{t.excluded}</span>
              {q.compare ? <span className="topbar-item">{t.comparing}</span> : null}
              {filters.length > 0 ? (
                <span className="topbar-item filters">
                  <span className="muted">{t.filters}</span>
                  {filters.map((f) => (
                    <span key={f} className="badge">
                      {f}
                    </span>
                  ))}
                  <button type="button" className="btn btn-text" onClick={() => onNavigate(clearTarget())}>
                    {m.common.clearFilters}
                  </button>
                </span>
              ) : null}
            </>
          ) : (
            <span className="topbar-item muted">{t.chooseSite}</span>
          )}
          {siteListError ? (
            <span className="topbar-item">
              {t.siteListError}{' '}
              {onRetrySites ? (
                <button type="button" className="btn btn-text" onClick={onRetrySites}>
                  {t.siteListRetry}
                </button>
              ) : null}
            </span>
          ) : null}
        </section>
        <main id="main" tabIndex={-1} className="main">
          {children}
        </main>
      </div>
    </div>
  );
}
