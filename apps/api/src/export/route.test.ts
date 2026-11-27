// Unit: the export route (M3-09) is mounted by mountExport and sits behind site access; SQL is covered in tests/export.
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { fakeDeps } from '../../tests/support/fake-deps.ts';
import type { Env } from '../types.ts';
import { mountExport } from './route.ts';

const SITE_ID = '00000000-0000-4000-8000-000000000100';
const URL_ = `/api/v1/sites/${SITE_ID}/export?kind=config`;
const ROW = {
  event_id: '00000000-0000-4000-8000-000000000104', type: 'click', occurred_at: new Date('2026-11-20T20:01:30Z'), received_at: new Date('2026-11-20T20:01:30Z'),
  anon_id: '00000000-0000-4000-8000-000000000011', id_persistence: 'persistent', session_id: '00000000-0000-4000-8000-000000000021',
  page_id: '00000000-0000-4000-8000-000000000032', seq: 2, path: '/projects', query: null, referrer_host: null, nav: null, vw: null, browser: 'chrome',
  browser_major: 142, os: 'macos', device_type: 'desktop', is_bot: false, bot_reason: null, is_internal: false, flags: [], sdk_version: '0.1.0',
  contract_version: 1, props: { kind: 'download', dpath: '/files/resume.pdf', ext: 'pdf' },
};

describe('mountExport', () => {
  it('registers GET …/export on a stage M2 app; without a session → 401 unauthenticated', async () => {
    const app = new Hono<Env>();
    mountExport(app, fakeDeps({ stage: 'M2' }));
    const r = await app.request(URL_);
    expect(r.status).toBe(401);
    expect(await r.json()).toEqual({ error: 'unauthenticated' });
  });
  it('registers nothing on a stage M1 app (M2 endpoints feed query_csv)', async () => {
    const app = new Hono<Env>();
    mountExport(app, fakeDeps({ stage: 'M1' }));
    expect((await app.request(URL_)).status).toBe(404);
  });
});

describe('events download after the 200 has started (real node server)', () => {
  it('a DB failure mid-stream aborts the connection (the client sees an error, not a clean end) and the tx rolls back', async () => {
    const { serve } = await import('@hono/node-server');
    const http = await import('node:http');
    const state = { tx: 'none' };
    let batches = 0;
    const q = {
      async query(sql: string) {
        if (sql.includes('site_members')) return [{ site_id: SITE_ID, timezone: 'UTC', settings: { respect_signals: true, query_allow: [] }, role: 'owner' }];
        if (sql.startsWith('set transaction')) return [];
        if (sql.includes('from sites')) return [{ timezone: 'UTC' }];
        if (sql.includes('extract(epoch')) return [{ start: 0, end: 86_400_000 }];
        if (sql.includes('from events')) {
          if (batches++ > 0) throw new Error('connection lost');
          return Array.from({ length: 1000 }, (_, i) => ({ ...ROW, event_id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, k_at: '2026-11-20 00:00:00+00', k_id: ROW.event_id }));
        }
        throw new Error(`unexpected SQL ${sql}`);
      },
    };
    const db = {
      query: q.query,
      async tx<T>(fn: (x: typeof q) => Promise<T>) {
        try {
          const r = await fn(q);
          state.tx = 'commit';
          return r;
        } catch (e) {
          state.tx = 'rollback';
          throw e;
        }
      },
      tzdataVersion: async () => '2026f',
      close: async () => {},
    };
    const app = new Hono<Env>();
    app.use('*', async (c, next) => {
      c.set('user', { userId: '00000000-0000-4000-8000-000000000001', login: 'o', sessionHash: 'h', csrfToken: 't' });
      return next();
    });
    mountExport(app, fakeDeps({ stage: 'M2', db: db as never }));
    const server = await new Promise<import('node:http').Server>((resolve) => {
      const s = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' }, () => resolve(s as import('node:http').Server)) as import('node:http').Server;
    });
    try {
      const port = (server.address() as { port: number }).port;
      const out = await new Promise<{ status: number; ending: string; text: string }>((resolve) => {
        http.get({ host: '127.0.0.1', port, path: `/api/v1/sites/${SITE_ID}/export?kind=events&from=2026-11-20&to=2026-11-20` }, (res) => {
          let text = '';
          res.setEncoding('utf8');
          res.on('data', (d) => (text += d));
          res.on('end', () => resolve({ status: res.statusCode!, ending: 'clean end', text }));
          res.on('aborted', () => resolve({ status: res.statusCode!, ending: 'aborted', text }));
          res.on('error', () => resolve({ status: res.statusCode!, ending: 'aborted', text }));
        });
      });
      expect(out.status).toBe(200);
      expect(out.ending).toBe('aborted');
      // The server enqueues whole lines, yet the client may stop anywhere (here mid-line or on a newline): received bytes
      // never prove completeness — only the transport error does. Never more than header + the first batch arrives.
      expect(out.text.split('\n').length - 1).toBeLessThanOrEqual(1001);
      expect(out.text.startsWith('{"format":"trackmaru-events"')).toBe(true);
      expect(state.tx).toBe('rollback');
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  // Root-suite flake (2026-11-14): under load the writer was waiting for 'drain' (no pending read) when the
  // prefetched next batch failed; node-server then ended the chunked body cleanly with "Error: …" appended instead
  // of destroying the socket. The stream must pull a batch only while the writer is reading, so a failure always
  // reaches the writer's pending read (→ socket destroyed → client sees an abort).
  it('a slow client: no batch is prefetched while the writer waits for drain; the failure still aborts the connection', async () => {
    const { serve } = await import('@hono/node-server');
    const http = await import('node:http');
    const state = { tx: 'none' };
    let batches = 0;
    const big = `/${'p'.repeat(3000)}`; // ~3.6 MB per batch, far above socket buffers, so the paused client blocks the writer
    const q = {
      async query(sql: string) {
        if (sql.includes('site_members')) return [{ site_id: SITE_ID, timezone: 'UTC', settings: { respect_signals: true, query_allow: [] }, role: 'owner' }];
        if (sql.startsWith('set transaction')) return [];
        if (sql.includes('from sites')) return [{ timezone: 'UTC' }];
        if (sql.includes('extract(epoch')) return [{ start: 0, end: 86_400_000 }];
        if (sql.includes('from events')) {
          if (batches++ > 0) throw new Error('connection lost');
          return Array.from({ length: 1000 }, (_, i) => ({ ...ROW, path: big, event_id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, k_at: '2026-11-20 00:00:00+00', k_id: ROW.event_id }));
        }
        throw new Error(`unexpected SQL ${sql}`);
      },
    };
    const db = {
      query: q.query,
      async tx<T>(fn: (x: typeof q) => Promise<T>) {
        try {
          const r = await fn(q);
          state.tx = 'commit';
          return r;
        } catch (e) {
          state.tx = 'rollback';
          throw e;
        }
      },
      tzdataVersion: async () => '2026f',
      close: async () => {},
    };
    const app = new Hono<Env>();
    app.use('*', async (c, next) => {
      c.set('user', { userId: '00000000-0000-4000-8000-000000000001', login: 'o', sessionHash: 'h', csrfToken: 't' });
      return next();
    });
    mountExport(app, fakeDeps({ stage: 'M2', db: db as never }));
    const server = await new Promise<import('node:http').Server>((resolve) => {
      const s = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' }, () => resolve(s as import('node:http').Server)) as import('node:http').Server;
    });
    try {
      const port = (server.address() as { port: number }).port;
      const paused = { batches: -1, tx: '' };
      const out = await new Promise<{ status: number; ending: string; text: string }>((resolve) => {
        http.get({ host: '127.0.0.1', port, path: `/api/v1/sites/${SITE_ID}/export?kind=events&from=2026-11-20&to=2026-11-20` }, (res) => {
          let text = '';
          res.setEncoding('utf8');
          res.on('data', (d) => (text += d));
          res.on('end', () => resolve({ status: res.statusCode!, ending: 'clean end', text }));
          res.on('aborted', () => resolve({ status: res.statusCode!, ending: 'aborted', text }));
          res.on('error', () => resolve({ status: res.statusCode!, ending: 'aborted', text }));
          res.pause();
          setTimeout(() => {
            paused.batches = batches;
            paused.tx = state.tx;
            res.resume();
          }, 300);
        });
      });
      expect(paused).toEqual({ batches: 1, tx: 'none' }); // writer blocked → the failing batch was not pulled yet, tx still open
      expect(out.status).toBe(200);
      expect(out.ending).toBe('aborted');
      expect(out.text).not.toContain('Error: connection lost');
      expect(out.text.startsWith('{"format":"trackmaru-events"')).toBe(true);
      expect(state.tx).toBe('rollback');
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});
