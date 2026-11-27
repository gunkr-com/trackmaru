// Minimal path router state (no router dependency). Site, period, comparison and filters live in the URL
// (UX: 사이트·날짜·필터는 URL에 유지하고 새로고침·뒤로가기에 복원). Filter meaning: ADR-015 / query-decisions r2 Q1.
// `source=` (empty) is direct traffic and must survive the URL, so presence and emptiness are kept apart.
export type Device = 'desktop' | 'mobile' | 'tablet' | 'other' | 'unknown';
export const DEVICES: readonly Device[] = ['desktop', 'mobile', 'tablet', 'other', 'unknown'];

export type Filters = { path_group?: string; source?: string; device?: Device };

/** Query state shared by the analysis screens. Optional keys are absent when not set in the URL. */
export type QueryState = {
  from: string | null;
  to: string | null;
  compare?: true;
  interval?: 'hour';
  filters?: Filters;
};

export type AnalysisName = 'overview' | 'pages' | 'goals' | 'sources' | 'quality';

export type Route =
  | { name: 'setup' }
  | { name: 'login'; next: string | null }
  | { name: 'sites' }
  | { name: 'install'; siteId: string }
  | ({ name: AnalysisName; siteId: string } & QueryState)
  | ({ name: 'page'; siteId: string; path: string } & QueryState)
  | { name: 'goalNew'; siteId: string }
  | { name: 'goalEdit'; siteId: string; goalId: string }
  | { name: 'settings'; siteId: string }
  | { name: 'notFound' };

// Builders accept the query keys loosely (from/to may be omitted, compare as boolean).
export type QueryInput = { from?: string | null; to?: string | null; compare?: boolean; interval?: 'day' | 'hour'; filters?: Filters };
export type RouteInput =
  | Exclude<Route, { from: string | null }>
  | ({ name: AnalysisName; siteId: string } & QueryInput)
  | ({ name: 'page'; siteId: string; path: string } & QueryInput);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ANALYSIS: readonly AnalysisName[] = ['overview', 'pages', 'goals', 'sources', 'quality'];

export function safeNext(next: string | null): string | null {
  if (!next || !next.startsWith('/') || next.startsWith('//') || next.startsWith('/\\')) return null;
  return next;
}

function parseQuery(q: URLSearchParams): QueryState {
  const state: QueryState = { from: q.get('from'), to: q.get('to') };
  if (q.get('compare') === 'previous') state.compare = true;
  if (q.get('interval') === 'hour') state.interval = 'hour';
  const filters: Filters = {};
  const pg = q.get('path_group');
  if (pg !== null && pg.length > 0 && pg.length <= 64) filters.path_group = pg;
  const src = q.get('source');
  if (src !== null && src.length <= 253) filters.source = src;
  const dev = q.get('device');
  if (dev !== null && (DEVICES as readonly string[]).includes(dev)) filters.device = dev as Device;
  if (Object.keys(filters).length > 0) state.filters = filters;
  return state;
}

function decodePath(segment: string): string | null {
  try {
    const p = decodeURIComponent(segment);
    return p.startsWith('/') ? p : null;
  } catch {
    return null;
  }
}

export function parseRoute(pathname: string, search: string): Route {
  const q = new URLSearchParams(search);
  const parts = pathname.split('/').filter(Boolean);
  if (parts.length === 0 || (parts.length === 1 && parts[0] === 'sites')) return { name: 'sites' };
  if (parts.length === 1 && parts[0] === 'setup') return { name: 'setup' };
  if (parts.length === 1 && parts[0] === 'login') return { name: 'login', next: safeNext(q.get('next')) };
  if (parts[0] === 'sites' && parts.length >= 3 && UUID.test(parts[1]!)) {
    const siteId = parts[1]!;
    const view = parts[2]!;
    if (parts.length === 3) {
      if (view === 'install') return { name: 'install', siteId };
      if (view === 'settings') return { name: 'settings', siteId };
      if ((ANALYSIS as readonly string[]).includes(view)) return { name: view as AnalysisName, siteId, ...parseQuery(q) };
    }
    if (parts.length === 4 && view === 'pages') {
      const path = decodePath(parts[3]!);
      if (path) return { name: 'page', siteId, path, ...parseQuery(q) };
    }
    if (parts.length === 4 && view === 'goals') {
      if (parts[3] === 'new') return { name: 'goalNew', siteId };
      if (UUID.test(parts[3]!)) return { name: 'goalEdit', siteId, goalId: parts[3]! };
    }
  }
  return { name: 'notFound' };
}

function queryPart(r: QueryInput): string {
  const q = new URLSearchParams();
  if (r.from) q.set('from', r.from);
  if (r.to) q.set('to', r.to);
  if (r.compare) q.set('compare', 'previous');
  if (r.interval === 'hour') q.set('interval', 'hour');
  if (r.filters?.path_group !== undefined) q.set('path_group', r.filters.path_group);
  if (r.filters?.source !== undefined) q.set('source', r.filters.source);
  if (r.filters?.device !== undefined) q.set('device', r.filters.device);
  const s = q.toString();
  return s ? `?${s}` : '';
}

export function buildPath(route: RouteInput): string {
  switch (route.name) {
    case 'setup':
      return '/setup';
    case 'login':
      return route.next ? `/login?next=${encodeURIComponent(route.next)}` : '/login';
    case 'sites':
      return '/sites';
    case 'install':
      return `/sites/${route.siteId}/install`;
    case 'settings':
      return `/sites/${route.siteId}/settings`;
    case 'goalNew':
      return `/sites/${route.siteId}/goals/new`;
    case 'goalEdit':
      return `/sites/${route.siteId}/goals/${route.goalId}`;
    case 'page':
      return `/sites/${route.siteId}/pages/${encodeURIComponent(route.path)}${queryPart(route)}`;
    case 'notFound':
      return '/';
    default:
      return `/sites/${route.siteId}/${route.name}${queryPart(route)}`;
  }
}

/** The shared query state of an analysis route (to carry it to another screen). */
export function queryOf(route: Route | RouteInput): QueryInput {
  if (!('from' in route) && !('to' in route)) return {};
  const r = route as QueryInput;
  const out: QueryInput = { from: r.from ?? null, to: r.to ?? null };
  if (r.compare) out.compare = true;
  if (r.interval === 'hour') out.interval = 'hour';
  if (r.filters && Object.keys(r.filters).length > 0) out.filters = { ...r.filters };
  return out;
}

export function withQuery<T extends RouteInput>(route: T, q: QueryInput): T {
  return { ...route, ...q } as T;
}
