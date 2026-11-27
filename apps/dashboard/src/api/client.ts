// Fetch client for the admin + query API (contracts/admin-api.md, query-api.md). Injected into screens so tests
// use a fake client instead of request interception (architect decision).
//
// CSRF rules (constants.json auth):
// - pre-session POST (setup, login, accept-invite): JSON body, no X-CSRF-Token; the browser sends Origin.
//   Success always rotates the session, so the client adopts the new csrf_token from Me.
// - any other non-GET: X-CSRF-Token bound to the session; JSON body only when there is a body.
import type {
  AnnotationCreate,
  AuthState,
  ConfigHistory,
  CustomPropKey,
  CustomPropKeyCreate,
  CustomPropKeyList,
  DeletionAccepted,
  Goal,
  GoalCreate,
  GoalList,
  GoalPreview,
  GoalPreviewRequest,
  GoalUpdate,
  InstallStatus,
  InternalRanges,
  KeyRotateRequest,
  LoginRequest,
  Me,
  MemberInvite,
  MemberInvited,
  MemberList,
  MemberRoleUpdate,
  OriginsPut,
  PathRules,
  SetupRequest,
  SiteCreate,
  SiteCreated,
  SiteDeleteRequest,
  SiteDetail,
  SiteKey,
  SiteList,
  SiteUpdate,
  VisitorDeletionRequest,
} from '@trackmaru/contracts/admin';
import type { ExportRequest } from '@trackmaru/contracts/export';
import type {
  Annotation,
  AnnotationsResponse,
  ApiError,
  DataQualityResponse,
  DevicesResponse,
  GoalMetricsResponse,
  OverviewResponse,
  PagesResponse,
  QueryParams,
  SectionsResponse,
  SourcesResponse,
  TransitionsResponse,
} from '@trackmaru/contracts/query';

export class ApiRequestError extends Error {
  readonly status: number;
  readonly body: ApiError | null;
  constructor(status: number, body: ApiError | null) {
    super(body?.error ?? (status === 0 ? 'network_error' : `http_${status}`));
    this.name = 'ApiRequestError';
    this.status = status;
    this.body = body;
  }
  get code(): ApiError['error'] | null {
    return this.body?.error ?? null;
  }
  get fields(): string[] {
    return this.body?.fields ?? [];
  }
}

export type DateRange = { from: string; to: string };
export type Device = NonNullable<QueryParams['device']>;
/** Query string of every query endpoint (QueryParams). `source: ''` = direct traffic and is sent explicitly. */
export type QueryOptions = DateRange & {
  compare?: boolean;
  interval?: 'day' | 'hour';
  path_group?: string;
  source?: string;
  device?: Device;
  limit?: number;
  top?: number;
};

export function queryString(q: QueryOptions): string {
  const p = new URLSearchParams({ from: q.from, to: q.to });
  if (q.compare) p.set('compare', 'previous');
  if (q.interval === 'hour') p.set('interval', 'hour');
  if (q.path_group !== undefined) p.set('path_group', q.path_group);
  if (q.source !== undefined) p.set('source', q.source);
  if (q.device !== undefined) p.set('device', q.device);
  if (q.limit !== undefined) p.set('limit', String(q.limit));
  if (q.top !== undefined) p.set('top', String(q.top));
  return p.toString();
}

/** A downloaded export (export.md). The body stays in memory until the screen saves it. */
export type ExportFile = { blob: Blob; filename: string };

const LOCAL_DATE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;

/**
 * Download file name (M3-09 agreed pattern). Built only from the kind/endpoint enums and validated dates, so it is
 * always safe ASCII and never carries a server-chosen name, free text or the page path (t1tw r1d instruction).
 */
export function exportFilename(req: ExportRequest): string {
  if (req.kind === 'config') return 'trackmaru-config.json';
  const ext = req.kind === 'events' ? 'jsonl' : 'csv';
  const dates = [req.from, req.to].filter((d): d is string => d !== undefined && LOCAL_DATE.test(d));
  return ['trackmaru', req.kind, ...(req.endpoint ? [req.endpoint] : []), ...dates].join('-') + `.${ext}`;
}

export interface ApiClient {
  authState(): Promise<AuthState>;
  me(): Promise<Me>;
  setup(req: SetupRequest): Promise<Me>;
  login(req: LoginRequest): Promise<Me>;
  logout(): Promise<void>;
  listSites(): Promise<SiteList>;
  createSite(req: SiteCreate): Promise<SiteCreated>;
  getSite(siteId: string): Promise<SiteDetail>;
  installStatus(siteId: string): Promise<InstallStatus>;
  overview(siteId: string, q: QueryOptions): Promise<OverviewResponse>;
  // M2 query (query-api.md)
  pages(siteId: string, q: QueryOptions): Promise<PagesResponse>;
  sections(siteId: string, path: string, q: QueryOptions): Promise<SectionsResponse>;
  transitions(siteId: string, path: string, q: QueryOptions): Promise<TransitionsResponse>;
  sources(siteId: string, q: QueryOptions): Promise<SourcesResponse>;
  devices(siteId: string, q: QueryOptions): Promise<DevicesResponse>;
  goalMetrics(siteId: string, q: QueryOptions): Promise<GoalMetricsResponse>;
  dataQuality(siteId: string, q: QueryOptions): Promise<DataQualityResponse>;
  annotations(siteId: string, q: QueryOptions): Promise<AnnotationsResponse>;
  // M1/M2 admin (admin-api.md)
  updateSite(siteId: string, req: SiteUpdate): Promise<SiteDetail>;
  putOrigins(siteId: string, req: OriginsPut): Promise<SiteDetail>;
  rotateKey(siteId: string, req: KeyRotateRequest): Promise<SiteKey>;
  listGoals(siteId: string): Promise<GoalList>;
  createGoal(siteId: string, req: GoalCreate): Promise<Goal>;
  updateGoal(siteId: string, goalId: string, req: GoalUpdate): Promise<Goal>;
  deleteGoal(siteId: string, goalId: string): Promise<void>;
  previewGoal(siteId: string, req: GoalPreviewRequest): Promise<GoalPreview>;
  getPathRules(siteId: string): Promise<PathRules>;
  putPathRules(siteId: string, req: PathRules): Promise<PathRules>;
  getInternalRanges(siteId: string): Promise<InternalRanges>;
  putInternalRanges(siteId: string, req: InternalRanges): Promise<InternalRanges>;
  listCustomPropKeys(siteId: string): Promise<CustomPropKeyList>;
  createCustomPropKey(siteId: string, req: CustomPropKeyCreate): Promise<CustomPropKey>;
  deleteCustomPropKey(siteId: string, key: string): Promise<void>;
  listMembers(siteId: string): Promise<MemberList>;
  inviteMember(siteId: string, req: MemberInvite): Promise<MemberInvited>;
  updateMemberRole(siteId: string, userId: string, req: MemberRoleUpdate): Promise<MemberList>;
  removeMember(siteId: string, userId: string): Promise<void>;
  configHistory(siteId: string): Promise<ConfigHistory>;
  createAnnotation(siteId: string, req: AnnotationCreate): Promise<Annotation>;
  deleteAnnotation(siteId: string, annotationId: string): Promise<void>;
  // M3 (admin-api.md, export.md)
  /** The only DELETE with a JSON body (SiteDeleteRequest, architect ADR-007 addendum). */
  deleteSite(siteId: string, req: SiteDeleteRequest): Promise<DeletionAccepted>;
  requestVisitorDeletion(siteId: string, req: VisitorDeletionRequest): Promise<DeletionAccepted>;
  exportData(siteId: string, req: ExportRequest): Promise<ExportFile>;
  setCsrf(token: string | null): void;
  getCsrf(): string | null;
}

type Mode = 'get' | 'preSession' | 'session';

export function createApiClient(opts: { fetch: typeof fetch; baseUrl?: string }): ApiClient {
  const base = opts.baseUrl ?? '';
  let csrf: string | null = null;

  async function send(mode: Mode, method: string, path: string, body: unknown, accept: string): Promise<Response> {
    const headers: Record<string, string> = { Accept: accept };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (mode === 'session' && csrf) headers['X-CSRF-Token'] = csrf;
    const init: RequestInit = { method, headers, credentials: 'same-origin' };
    if (body !== undefined) init.body = JSON.stringify(body);
    let res: Response;
    try {
      res = await opts.fetch(`${base}${path}`, init);
    } catch {
      throw new ApiRequestError(0, null);
    }
    if (!res.ok) {
      let err: ApiError | null = null;
      try {
        const parsed: unknown = await res.json();
        if (parsed && typeof parsed === 'object' && typeof (parsed as ApiError).error === 'string') err = parsed as ApiError;
      } catch {
        err = null;
      }
      throw new ApiRequestError(res.status, err);
    }
    return res;
  }

  async function request<T>(mode: Mode, method: string, path: string, body?: unknown): Promise<T> {
    const res = await send(mode, method, path, body, 'application/json');
    if (res.status === 204) return undefined as T;
    return (await res.json()) as T;
  }

  async function download(path: string, req: ExportRequest): Promise<ExportFile> {
    const res = await send('get', 'GET', path, undefined, '*/*');
    let blob: Blob;
    try {
      blob = await res.blob();
    } catch {
      throw new ApiRequestError(0, null); // connection lost while streaming: no complete file
    }
    return { blob, filename: exportFilename(req) };
  }

  const site = (id: string) => `/api/v1/sites/${encodeURIComponent(id)}`;

  async function preSession(path: string, body: unknown): Promise<Me> {
    const me = await request<Me>('preSession', 'POST', path, body);
    csrf = me.csrf_token;
    return me;
  }

  return {
    authState: () => request<AuthState>('get', 'GET', '/api/v1/auth/state'),
    me: async () => {
      const me = await request<Me>('get', 'GET', '/api/v1/auth/me');
      csrf = me.csrf_token;
      return me;
    },
    setup: (req) => preSession('/api/v1/auth/setup', req),
    login: (req) => preSession('/api/v1/auth/login', req),
    logout: async () => {
      try {
        await request<void>('session', 'POST', '/api/v1/auth/logout');
      } finally {
        csrf = null;
      }
    },
    listSites: () => request<SiteList>('get', 'GET', '/api/v1/sites'),
    createSite: (req) => request<SiteCreated>('session', 'POST', '/api/v1/sites', req),
    getSite: (id) => request<SiteDetail>('get', 'GET', site(id)),
    installStatus: (id) => request<InstallStatus>('get', 'GET', `${site(id)}/install-status`),
    overview: (id, q) => request<OverviewResponse>('get', 'GET', `${site(id)}/overview?${queryString(q)}`),
    pages: (id, q) => request<PagesResponse>('get', 'GET', `${site(id)}/pages?${queryString(q)}`),
    sections: (id, path, q) => request<SectionsResponse>('get', 'GET', `${site(id)}/pages/${encodeURIComponent(path)}/sections?${queryString(q)}`),
    transitions: (id, path, q) =>
      request<TransitionsResponse>('get', 'GET', `${site(id)}/pages/${encodeURIComponent(path)}/transitions?${queryString(q)}`),
    sources: (id, q) => request<SourcesResponse>('get', 'GET', `${site(id)}/sources?${queryString(q)}`),
    devices: (id, q) => request<DevicesResponse>('get', 'GET', `${site(id)}/devices?${queryString(q)}`),
    goalMetrics: (id, q) => request<GoalMetricsResponse>('get', 'GET', `${site(id)}/goal-metrics?${queryString(q)}`),
    dataQuality: (id, q) => request<DataQualityResponse>('get', 'GET', `${site(id)}/data-quality?${queryString(q)}`),
    annotations: (id, q) => request<AnnotationsResponse>('get', 'GET', `${site(id)}/annotations?${queryString(q)}`),
    updateSite: (id, req) => request<SiteDetail>('session', 'PATCH', site(id), req),
    putOrigins: (id, req) => request<SiteDetail>('session', 'PUT', `${site(id)}/origins`, req),
    rotateKey: (id, req) => request<SiteKey>('session', 'POST', `${site(id)}/keys`, req),
    listGoals: (id) => request<GoalList>('get', 'GET', `${site(id)}/goals`),
    createGoal: (id, req) => request<Goal>('session', 'POST', `${site(id)}/goals`, req),
    updateGoal: (id, g, req) => request<Goal>('session', 'PATCH', `${site(id)}/goals/${encodeURIComponent(g)}`, req),
    deleteGoal: (id, g) => request<void>('session', 'DELETE', `${site(id)}/goals/${encodeURIComponent(g)}`),
    previewGoal: (id, req) => request<GoalPreview>('session', 'POST', `${site(id)}/goals/preview`, req),
    getPathRules: (id) => request<PathRules>('get', 'GET', `${site(id)}/path-rules`),
    putPathRules: (id, req) => request<PathRules>('session', 'PUT', `${site(id)}/path-rules`, req),
    getInternalRanges: (id) => request<InternalRanges>('get', 'GET', `${site(id)}/internal-ranges`),
    putInternalRanges: (id, req) => request<InternalRanges>('session', 'PUT', `${site(id)}/internal-ranges`, req),
    listCustomPropKeys: (id) => request<CustomPropKeyList>('get', 'GET', `${site(id)}/custom-prop-keys`),
    createCustomPropKey: (id, req) => request<CustomPropKey>('session', 'POST', `${site(id)}/custom-prop-keys`, req),
    deleteCustomPropKey: (id, key) => request<void>('session', 'DELETE', `${site(id)}/custom-prop-keys/${encodeURIComponent(key)}`),
    listMembers: (id) => request<MemberList>('get', 'GET', `${site(id)}/members`),
    inviteMember: (id, req) => request<MemberInvited>('session', 'POST', `${site(id)}/members`, req),
    updateMemberRole: (id, u, req) => request<MemberList>('session', 'PATCH', `${site(id)}/members/${encodeURIComponent(u)}`, req),
    removeMember: (id, u) => request<void>('session', 'DELETE', `${site(id)}/members/${encodeURIComponent(u)}`),
    configHistory: (id) => request<ConfigHistory>('get', 'GET', `${site(id)}/config-history`),
    createAnnotation: (id, req) => request<Annotation>('session', 'POST', `${site(id)}/annotations`, req),
    deleteAnnotation: (id, a) => request<void>('session', 'DELETE', `${site(id)}/annotations/${encodeURIComponent(a)}`),
    deleteSite: (id, req) => request<DeletionAccepted>('session', 'DELETE', site(id), req),
    requestVisitorDeletion: (id, req) => request<DeletionAccepted>('session', 'POST', `${site(id)}/visitor-deletions`, req),
    exportData: (id, req) => {
      const p = new URLSearchParams({ kind: req.kind });
      if (req.endpoint !== undefined) p.set('endpoint', req.endpoint);
      if (req.from !== undefined) p.set('from', req.from);
      if (req.to !== undefined) p.set('to', req.to);
      if (req.path !== undefined) p.set('path', req.path); // r1d: only query_csv sections/transitions
      return download(`${site(id)}/export?${p.toString()}`, req);
    },
    setCsrf: (t) => {
      csrf = t;
    },
    getCsrf: () => csrf,
  };
}
