// Shared interfaces between modules (backend-test-plan §0a). Stable boundary for a later query-worker split.
import type { HttpBindings } from '@hono/node-server';
import type { Db } from './db/pool.ts';

export interface Clock {
  now(): Date;
}

export type LogFields = Record<string, string | number | boolean | null>;
export interface Logger {
  info(event: string, fields?: LogFields): void;
  warn(event: string, fields?: LogFields): void;
  error(event: string, fields?: LogFields): void;
}

export interface Limits {
  collectPerKeyPerMin: number;
  collectPerPeerPerMin: number;
  authPerPeerPerMin: number;
  authPerLoginPerMin: number;
  // M2-06 (ADR-008, stage 'M2' only). Provisional local assumptions, not measured recommendations.
  quotaSiteDaily: number; // event attempts per site and site-local day, counted at ingest step 8
  suspiciousPeerEventsPerMin: number; // events per (site, peer) and minute before 'suspicious' is flagged
}

export interface AppConfig {
  publicOrigin: string; // the dashboard/API origin; pre-session POSTs must carry exactly this Origin
  cookieSecure: boolean; // false only for http://localhost development
  trustProxy: string[]; // CIDRs whose X-Forwarded-For is honoured
  limits: Limits;
  migrationsDir: string;
}

// Deletion-ledger state (M3, ADR-012). ready() = status 'ok'; every /api request is 503 'unavailable' otherwise.
// status() feeds /readyz; a fake without it reports ready() → 'ok' / 'fail_closed'.
export type LedgerStatus = 'ok' | 'replaying' | 'fail_closed';
export interface LedgerState {
  ready(): boolean;
  status?(): LedgerStatus;
}

// Ledger-first deletions (admin routes). Absent → the deletion routes answer 503 'unavailable'.
export interface Deletions {
  deleteVisitor(siteId: string, anonId: string): Promise<number>;
  deleteSite(siteId: string): Promise<number>;
}

export interface AppDeps {
  db: Db;
  clock: Clock;
  config: AppConfig;
  logger: Logger;
  ledger: LedgerState;
  deletions?: Deletions;
  static?: { dashboard: string | null; sdk: string | null }; // M3-05, absolute start-checked roots; absent = no static
  tzdata: string; // ADR-006: read once at start from the DB function, 'unknown' when unavailable
  metrics?: { observe(method: string, route: string, status: number): void };
  // Q10 / ADR-015: M2 routes and M2 overview fields exist only on an 'M2' app. The production server and the test
  // server pass it explicitly (DEFAULT_STAGE); absent (unit fakeDeps) falls back to DEFAULT_STAGE. Read it via stageOf().
  stage?: Stage;
}

export type Stage = 'M1' | 'M2';
// Single stage switch point (ADR-015 Q10). Switched to 'M2' with parent approval (2026-11-14). No env var: there is
// no path to a partial M2 in production; 'M1' remains a test-only option ({ stage: 'M1' }).
export const DEFAULT_STAGE: Stage = 'M2';
export const stageOf = (deps: Pick<AppDeps, 'stage'>): Stage => deps.stage ?? DEFAULT_STAGE;

export type Role = 'owner' | 'viewer';

export interface SessionUser {
  userId: string;
  login: string;
  sessionHash: string;
  csrfToken: string;
}

export interface SiteContext {
  siteId: string;
  tz: string;
  role: Role;
  settings: { respect_signals: boolean; query_allow: string[] };
}

export interface Env {
  Bindings: Partial<HttpBindings>;
  // pagePath: decoded SitePath of the encoded pages/{key} segment, set only by the raw path guard (§0b).
  Variables: { user: SessionUser | undefined; site: SiteContext; bodyJson: unknown; pagePath?: string };
}
