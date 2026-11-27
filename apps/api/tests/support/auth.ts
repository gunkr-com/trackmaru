// Authenticated test client: keeps the tm_session cookie and csrf token like the dashboard would.
import { issueSetupToken } from '../../src/auth/setup-token.ts';
import { createDb } from '../../src/db/pool.ts';
import type { TestDb } from './db.ts';
import type { RawResponse, TestServer } from './server.ts';

export const ORIGIN = 'http://localhost:8787'; // testConfig().publicOrigin
export const PASSWORD = 'correct horse battery';

export function cookieFrom(res: RawResponse): string | undefined {
  const set = res.headers['set-cookie'] ?? [];
  const c = set.find((s) => s.startsWith('tm_session='));
  const v = c?.split(';')[0]!.slice('tm_session='.length);
  return v || undefined;
}

export class Client {
  cookie?: string;
  csrf?: string;
  readonly srv: TestServer;
  constructor(srv: TestServer) {
    this.srv = srv;
  }

  async call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<RawResponse> {
    const h: Record<string, string> = { origin: ORIGIN, ...headers };
    if (this.cookie) h.cookie = `tm_session=${this.cookie}`;
    if (this.csrf && method !== 'GET' && method !== 'HEAD') h['x-csrf-token'] = this.csrf;
    let payload: string | undefined;
    if (body !== undefined) {
      payload = typeof body === 'string' ? body : JSON.stringify(body);
      h['content-type'] ??= 'application/json';
    }
    const res = await this.srv.req(method, path, { headers: h, body: payload });
    const c = cookieFrom(res);
    if (c) this.cookie = c;
    if (res.status < 300 && res.text && /^application\/json\b/.test(res.headers['content-type'] ?? '')) {
      const j = res.json();
      if (j && typeof j.csrf_token === 'string') this.csrf = j.csrf_token;
    }
    return res;
  }
  get = (p: string, h?: Record<string, string>) => this.call('GET', p, undefined, h);
  post = (p: string, b?: unknown, h?: Record<string, string>) => this.call('POST', p, b, h);
  patch = (p: string, b?: unknown, h?: Record<string, string>) => this.call('PATCH', p, b, h);
  put = (p: string, b?: unknown, h?: Record<string, string>) => this.call('PUT', p, b, h);
  del = (p: string, h?: Record<string, string>) => this.call('DELETE', p, undefined, h);
}

export async function setupToken(db: TestDb): Promise<string> {
  const d = createDb({ connectionString: db.appUrl });
  try {
    return await issueSetupToken(d);
  } finally {
    await d.close();
  }
}

export async function setupOwner(srv: TestServer, db: TestDb, login = 'owner_one'): Promise<Client> {
  const c = new Client(srv);
  const r = await c.post('/api/v1/auth/setup', { setup_token: await setupToken(db), login, password: PASSWORD });
  if (r.status !== 201) throw new Error(`setup failed ${r.status} ${r.text}`);
  return c;
}

export async function loginAs(srv: TestServer, login: string, password = PASSWORD): Promise<Client> {
  const c = new Client(srv);
  const r = await c.post('/api/v1/auth/login', { login, password });
  if (r.status !== 200) throw new Error(`login failed ${r.status} ${r.text}`);
  return c;
}

export async function createSite(owner: Client, over: Record<string, unknown> = {}) {
  const r = await owner.post('/api/v1/sites', { name: 'Site One', timezone: 'America/Los_Angeles', origins: ['https://site-one.example'], ...over });
  if (r.status !== 201) throw new Error(`create site failed ${r.status} ${r.text}`);
  return r.json() as { site: { site_id: string }; key: { key_id: string; public_key: string } };
}

export async function addMember(owner: Client, siteId: string, login: string, role: 'owner' | 'viewer'): Promise<Client> {
  const inv = await owner.post(`/api/v1/sites/${siteId}/members`, { login, role });
  if (inv.status !== 201) throw new Error(`invite failed ${inv.status} ${inv.text}`);
  const c = new Client(owner.srv);
  const acc = await c.post('/api/v1/auth/accept-invite', { invite_token: inv.json().invite_token, password: PASSWORD });
  if (acc.status !== 200) throw new Error(`accept failed ${acc.status} ${acc.text}`);
  return c;
}
