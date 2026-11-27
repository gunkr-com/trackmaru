// App: auth boot (GET /auth/state → setup | login | me), URL routing, and the M1 screens.
// 401 from any call (lib/guard.ts) → login with next; 404 on a site-level call → not found (does not reveal whether the site exists).
import type { Me, SiteSummary } from '@trackmaru/contracts/admin';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiRequestError, type ApiClient } from './api/client.ts';
import { guardClient } from './lib/guard.ts';
import { useI18n } from './i18n/I18n.tsx';
import type { StubArtifact } from './install/stub-artifact.ts';
import { defaultRange } from './lib/dates.ts';
import { buildPath, parseRoute, queryOf, type Route, type RouteInput } from './lib/route.ts';
import { LoginScreen, SetupScreen } from './screens/AuthScreens.tsx';
import { InstallScreen, type ClipboardLike } from './screens/InstallScreen.tsx';
import { GoalEditScreen } from './screens/GoalEditScreen.tsx';
import { GoalsScreen } from './screens/GoalsScreen.tsx';
import { OverviewScreen, type QueryPatch } from './screens/OverviewScreen.tsx';
import { PageDetailScreen } from './screens/PageDetailScreen.tsx';
import { PagesScreen } from './screens/PagesScreen.tsx';
import { QualityScreen } from './screens/QualityScreen.tsx';
import { SettingsScreen } from './screens/SettingsScreen.tsx';
import { SitesScreen } from './screens/SitesScreen.tsx';
import { SourcesScreen } from './screens/SourcesScreen.tsx';
import { Shell, type ShellPage, type ShellSite } from './ui/Shell.tsx';
import { ErrorBlock, LoadingBlock } from './ui/States.tsx';

type Props = {
  api: ApiClient;
  stub: StubArtifact | null;
  apiOrigin: string;
  now?: () => Date;
  clipboard?: ClipboardLike;
};

const currentRoute = () => parseRoute(window.location.pathname, window.location.search);
const currentPath = () => window.location.pathname + window.location.search;

const noClipboard: ClipboardLike = { writeText: () => Promise.reject(new Error('clipboard unavailable')) };

export function App({ api, stub, apiOrigin, now = () => new Date(), clipboard }: Props) {
  const { m } = useI18n();
  const [route, setRoute] = useState<Route>(currentRoute);
  const [boot, setBoot] = useState<{ kind: 'booting' } | { kind: 'error'; error: unknown } | { kind: 'done' }>({ kind: 'booting' });
  const [me, setMe] = useState<Me | null>(null);
  const [sites, setSites] = useState<SiteSummary[] | null>(null);
  const [stage, setStage] = useState<'M1' | 'M2' | null>(null);
  // DSH-M2-PROBE01: a failed stage probe shows its reason and a retry instead of waiting forever.
  const [probe, setProbe] = useState<{ error: unknown } | null>(null);
  const [bootTry, setBootTry] = useState(0);
  // Site list failure must not drop the current site context (DSH-m04): the shell falls back to SiteDetail.
  const [sitesError, setSitesError] = useState(false);
  const [siteFallback, setSiteFallback] = useState<ShellSite | null>(null);
  // Session generation: responses started in an earlier session (before logout / 401) are ignored.
  const session = useRef(0);

  const navigate = useCallback((path: string, replace = false) => {
    if (replace) window.history.replaceState(null, '', path);
    else window.history.pushState(null, '', path);
    setRoute(currentRoute());
    document.getElementById('main')?.focus?.();
  }, []);

  useEffect(() => {
    const onPop = () => setRoute(currentRoute());
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const resetSession = useCallback(() => {
    session.current += 1;
    setMe(null);
    setSites(null);
    setSitesError(false);
    setSiteFallback(null);
  }, []);

  const toLogin = useCallback(() => {
    const r = currentRoute();
    api.setCsrf(null);
    resetSession();
    // Several requests of one screen may fail with 401 together: the first one keeps the original URL as next.
    if (r.name === 'login') return setRoute(r);
    navigate(buildPath({ name: 'login', next: r.name === 'setup' ? null : currentPath() }), true);
  }, [api, navigate, resetSession]);

  // Screens get a client that reacts to 401 (session gone, every call) and 404 (site not visible, site-level calls).
  const guarded = useMemo<ApiClient>(() => guardClient(api, { onUnauthorized: toLogin, onSiteNotFound: () => setRoute({ name: 'notFound' }) }), [api, toLogin]);

  // Boot.
  useEffect(() => {
    let live = true;
    setBoot({ kind: 'booting' });
    (async () => {
      const state = await api.authState();
      if (!live) return;
      if (state.setup_required) {
        navigate('/setup', true);
      } else if (!state.authenticated) {
        toLogin();
      } else {
        const m = await api.me();
        if (!live) return;
        setMe(m);
        const r = currentRoute();
        if (r.name === 'login' || r.name === 'setup') navigate(r.name === 'login' && r.next ? r.next : '/sites', true);
      }
      setBoot({ kind: 'done' });
    })().catch((error: unknown) => {
      if (!live) return;
      if (error instanceof ApiRequestError && error.status === 401) {
        toLogin();
        setBoot({ kind: 'done' });
      } else setBoot({ kind: 'error', error });
    });
    return () => {
      live = false;
    };
  }, [api, navigate, toLogin, bootTry]);

  // Site summaries for the shell (site name, time zone for the default period).
  const loadSites = useCallback(() => {
    const started = session.current;
    guarded.listSites().then(
      (list) => {
        if (session.current !== started) return;
        setSitesError(false);
        setSites(list.sites);
      },
      () => {
        if (session.current !== started) return;
        setSitesError(true);
        setSites([]);
      },
    );
  }, [guarded]);

  const retrySites = () => {
    setSitesError(false);
    setSites(null);
  };

  useEffect(() => {
    if (me && sites === null) loadSites();
  }, [me, sites, loadSites]);

  const siteId = 'siteId' in route ? route.siteId : null;
  // Analysis screens share the period/compare/filters in the URL.
  const ranged = route.name === 'overview' || route.name === 'pages' || route.name === 'goals' || route.name === 'sources' || route.name === 'quality' || route.name === 'page';
  const listed = siteId && sites ? (sites.find((s) => s.site_id === siteId) ?? null) : null;
  const site: ShellSite | null = listed ?? (siteFallback && siteFallback.site_id === siteId ? siteFallback : null);

  // List failed: keep the shell's site context (name, time zone, 개요/설치) from SiteDetail.
  useEffect(() => {
    if (!siteId || !sitesError || listed || siteFallback?.site_id === siteId) return;
    let live = true;
    const started = session.current;
    guarded.getSite(siteId).then(
      (d) => {
        if (live && session.current === started) setSiteFallback({ site_id: d.site_id, name: d.name, timezone: d.timezone });
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [siteId, sitesError, listed, siteFallback, guarded]);

  // Analysis screen without a period → default 7 days in the site time zone, written to the URL (other query keys kept).
  // If the summary is not in the cached list (e.g. just created), ask the server; a 404 becomes "not found".
  useEffect(() => {
    if (!ranged || !('from' in route) || (route.from && route.to) || sites === null) return;
    let live = true;
    const apply = (timeZone: string) => {
      if (!live) return;
      const r = defaultRange(timeZone, now());
      navigate(buildPath({ ...route, from: r.from, to: r.to }), true);
    };
    if (site) apply(site.timezone);
    else guarded.getSite(route.siteId).then((d) => apply(d.timezone), () => undefined);
    return () => {
      live = false;
    };
  }, [route, ranged, site, sites, now, navigate, guarded]);

  useEffect(() => {
    setStage(null);
    setProbe(null);
  }, [siteId]);

  // Server stage (meta.stage) decides whether M2 screens exist. The overview screen reports it; any other site screen
  // asks overview once for the current (or default) period. M1 servers answer M2 routes with 404, which must not be
  // shown as "not found".
  useEffect(() => {
    if (!siteId || stage !== null || probe !== null || route.name === 'overview' || route.name === 'install' || !site) return;
    const r = 'from' in route && route.from && route.to ? { from: route.from, to: route.to } : defaultRange(site.timezone, now());
    let live = true;
    guarded.overview(siteId, r).then(
      (res) => {
        if (live) setStage(res.meta.stage);
      },
      (error: unknown) => {
        // 401 → login and 404 → not found are handled by the guarded client.
        if (live && !(error instanceof ApiRequestError && (error.status === 401 || error.status === 404))) setProbe({ error });
      },
    );
    return () => {
      live = false;
    };
  }, [siteId, stage, probe, route, site, now, guarded]);

  // QA O-2: after a change of one's own role or membership, reload Me (roles) and the site list. Without a membership
  // for the current site the user goes back to the site list. The server still decides every permission.
  const refreshAccess = useCallback(() => {
    const started = session.current;
    const here = siteId;
    api.me().then(
      (m) => {
        if (session.current !== started) return;
        setMe(m);
        setSites(null);
        if (here && !m.memberships.some((x) => x.site_id === here)) navigate('/sites', true);
      },
      (err: unknown) => {
        if (session.current === started && err instanceof ApiRequestError && err.status === 401) toLogin();
      },
    );
  }, [api, siteId, navigate, toLogin]);

  const onAuthed = (m: Me, next: string | null) => {
    resetSession();
    setMe(m);
    navigate(next ?? '/sites', true);
  };

  const logout = async () => {
    try {
      await api.logout();
    } catch {
      // The server session may already be gone; the client token is cleared either way.
    }
    resetSession();
    navigate('/login', true);
  };

  if (boot.kind === 'booting') {
    return (
      <main id="main" className="auth">
        <LoadingBlock label={m.app.booting} />
      </main>
    );
  }
  if (boot.kind === 'error') {
    return (
      <main id="main" className="auth">
        <ErrorBlock error={boot.error} onRetry={() => setBootTry((n) => n + 1)} />
      </main>
    );
  }

  // Before sign-in there is no shell: the auth screens carry their own language switch.
  if (route.name === 'setup') return <SetupScreen api={api} onDone={(u) => onAuthed(u, null)} onGoLogin={() => navigate('/login', true)} />;
  if (route.name === 'login' || !me) return <LoginScreen api={api} onDone={(u) => onAuthed(u, route.name === 'login' ? route.next : null)} />;

  const query = 'from' in route ? queryOf(route) : undefined;
  // Site role for owner-only controls (admin-api.md: owner changes settings, viewer reads).
  const role: 'owner' | 'viewer' = (siteId && me.memberships.find((m) => m.site_id === siteId)?.role) || listed?.role || 'viewer';
  const shell = (current: ShellPage, period: { from: string; to: string } | null, body: React.ReactNode) => (
    <Shell
      login={me.user.login}
      site={site}
      stage={stage}
      current={current}
      period={period}
      query={query}
      here={'from' in route ? route : undefined}
      siteListError={sitesError}
      onRetrySites={retrySites}
      onNavigate={(p) => navigate(p)}
      onLogout={logout}
    >
      {body}
    </Shell>
  );

  if (route.name === 'notFound') {
    return shell(
      'sites',
      null,
      <div className="page-head stack">
        <h1>{m.app.notFoundTitle}</h1>
        <p className="muted">{m.app.notFoundBody}</p>
        <p>
          <a
            href="/sites"
            onClick={(e) => {
              e.preventDefault();
              navigate('/sites');
            }}
          >
            {m.app.toSites}
          </a>
        </p>
      </div>,
    );
  }

  if (route.name === 'sites') {
    return shell(
      'sites',
      null,
      <SitesScreen
        api={guarded}
        onOpen={(p) => navigate(p)}
        onCreated={(id) => {
          setSites(null);
          navigate(buildPath({ name: 'install', siteId: id }));
        }}
      />,
    );
  }

  if (route.name === 'install') {
    return shell(
      'install',
      null,
      <InstallScreen api={guarded} siteId={route.siteId} stub={stub} apiOrigin={apiOrigin} clipboard={clipboard ?? navigator.clipboard ?? noClipboard} />,
    );
  }

  if (route.name === 'overview') {
    if (!route.from || !route.to) return shell('overview', null, <LoadingBlock label={m.app.choosingRange} />);
    const period = { from: route.from, to: route.to };
    return shell(
      'overview',
      period,
      <OverviewScreen
        api={guarded}
        siteId={route.siteId}
        range={period}
        options={{ compare: route.compare, interval: route.interval, filters: route.filters }}
        onRangeChange={(r) => navigate(buildPath({ ...route, from: r.from, to: r.to }))}
        onQueryChange={(patch) => navigate(buildPath({ ...route, ...patch }))}
        onStage={setStage}
        stage={stage}
        onOpen={(p) => navigate(p)}
        role={role}
      />,
    );
  }

  // M2 screens (query-api.md M2, admin-api.md M2).
  const m2 = M2_SCREENS[route.name];
  const current: ShellPage = m2.menu;
  const period = 'from' in route && route.from && route.to ? { from: route.from, to: route.to } : null;
  if ('from' in route && !period) return shell(current, null, <LoadingBlock label={m.app.choosingRange} />);
  const head = (
    <div className="page-head">
      <h1>{m.app.titles[route.name]}</h1>
    </div>
  );
  if (stage === null && probe) {
    return shell(current, period, <>{head}<ErrorBlock error={probe.error} onRetry={() => setProbe(null)} /></>);
  }
  if (stage === null) return shell(current, period, <>{head}<LoadingBlock label={m.app.probing} /></>);
  if (stage === 'M1') {
    return shell(
      current,
      period,
      <>
        {head}
        <StageNotice
          overviewHref={buildPath({ name: 'overview', siteId: route.siteId, from: period?.from ?? null, to: period?.to ?? null })}
          onOpen={(p) => navigate(p)}
        />
      </>,
    );
  }
  const onRange = (r: { from: string; to: string }) => navigate(buildPath({ ...(route as RouteInput), from: r.from, to: r.to } as RouteInput));
  const onQuery = (patch: QueryPatch) => navigate(buildPath({ ...(route as RouteInput), ...patch } as RouteInput));
  const options = 'from' in route ? { compare: route.compare, interval: route.interval, filters: route.filters } : {};
  if (route.name === 'pages' && period) {
    return shell(
      current,
      period,
      <>
        {head}
        <PagesScreen api={guarded} siteId={route.siteId} range={period} options={options} onRangeChange={onRange} onQueryChange={onQuery} onOpen={(p) => navigate(p)} />
      </>,
    );
  }
  if (route.name === 'page' && period) {
    return shell(
      current,
      period,
      <>
        {head}
        <PageDetailScreen
          api={guarded}
          siteId={route.siteId}
          path={route.path}
          range={period}
          options={options}
          onRangeChange={onRange}
          onOpen={(p) => navigate(p)}
        />
      </>,
    );
  }
  if (route.name === 'goals' && period) {
    return shell(
      current,
      period,
      <>
        {head}
        <GoalsScreen api={guarded} siteId={route.siteId} range={period} options={options} onRangeChange={onRange} onQueryChange={onQuery} onOpen={(p) => navigate(p)} role={role} />
      </>,
    );
  }
  if (route.name === 'goalNew' || route.name === 'goalEdit') {
    return shell(
      current,
      null,
      <>
        {head}
        <GoalEditScreen
          key={route.name === 'goalEdit' ? route.goalId : 'new'}
          api={guarded}
          siteId={route.siteId}
          goalId={route.name === 'goalEdit' ? route.goalId : null}
          role={role}
          onDone={(p) => navigate(p)}
          onOpen={(p) => navigate(p)}
        />
      </>,
    );
  }
  if (route.name === 'sources' && period) {
    return shell(
      current,
      period,
      <>
        {head}
        <SourcesScreen api={guarded} siteId={route.siteId} range={period} options={options} onRangeChange={onRange} onQueryChange={onQuery} />
      </>,
    );
  }
  if (route.name === 'quality' && period) {
    return shell(
      current,
      period,
      <>
        {head}
        <QualityScreen api={guarded} siteId={route.siteId} range={period} options={options} onRangeChange={onRange} />
      </>,
    );
  }
  if (route.name === 'settings') {
    return shell(
      current,
      null,
      <>
        {head}
        <SettingsScreen api={guarded} siteId={route.siteId} role={role} onSiteChanged={() => setSites(null)} selfId={me.user.user_id} onAccessChanged={refreshAccess}
          onSiteDeleted={() => {
            setSites(null);
            navigate('/sites');
          }}
        />
      </>,
    );
  }
  return shell(current, period, <>{head}<p className="muted">{m.app.preparing}</p></>);
}

type M2Name = 'pages' | 'page' | 'goals' | 'goalNew' | 'goalEdit' | 'sources' | 'quality' | 'settings';
const M2_SCREENS: Record<M2Name, { menu: ShellPage }> = {
  pages: { menu: 'pages' },
  page: { menu: 'pages' },
  goals: { menu: 'goals' },
  goalNew: { menu: 'goals' },
  goalEdit: { menu: 'goals' },
  sources: { menu: 'sources' },
  quality: { menu: 'quality' },
  settings: { menu: 'settings' },
};

function StageNotice({ overviewHref, onOpen }: { overviewHref: string; onOpen: (path: string) => void }) {
  const { m } = useI18n();
  return (
    <div className="empty card">
      <p>{m.app.stageNotice}</p>
      <p className="muted">{m.app.stageNoticeHint}</p>
      <p>
        <a
          href={overviewHref}
          onClick={(e) => {
            if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
            e.preventDefault();
            onOpen(overviewHref);
          }}
        >
          {m.app.toOverview}
        </a>
      </p>
    </div>
  );
}
