import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { createPerfServer, type PerfServer } from './server.ts';

const TM = 'console.log("tm");';
const STUB = 'window.STUB=1;';
let s: PerfServer | undefined;
afterEach(async () => {
  await s?.close();
  s = undefined;
});
const start = (o: Partial<Parameters<typeof createPerfServer>[0]> = {}) => createPerfServer({ tmJs: TM, stub: STUB, ...o });

describe('perf server (measurement-only isolation headers, harness §2)', () => {
  it('site and analytics run on different 127.0.0.1 origins', async () => {
    s = await start();
    expect(s.site.origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(s.api.origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(s.site.origin).not.toBe(s.api.origin);
  });

  it('bench page: COOP same-origin + COEP require-corp, no-store, stub wired to the analytics origin', async () => {
    s = await start();
    const r = await fetch(`${s.site.origin}/bench?mode=D&n=200`);
    expect(r.status).toBe(200);
    expect(r.headers.get('cross-origin-opener-policy')).toBe('same-origin');
    expect(r.headers.get('cross-origin-embedder-policy')).toBe('require-corp');
    expect(r.headers.get('cache-control')).toBe('no-store');
    const html = await r.text();
    expect(html).toContain(`data-api="${s.api.origin}"`);
    expect(html).toContain(STUB);
    expect(html.match(/data-tm-section="sec-/g)).toHaveLength(200);
  });

  it('mode A page has no stub; bad mode or n → 400', async () => {
    s = await start();
    expect(await (await fetch(`${s.site.origin}/bench?mode=A&n=50`)).text()).not.toContain(STUB);
    expect((await fetch(`${s.site.origin}/bench?mode=E&n=200`)).status).toBe(400);
    expect((await fetch(`${s.site.origin}/bench?mode=D&n=7`)).status).toBe(400);
  });

  it('isolate:false drops the isolation headers (used only to prove the isolated=false rejection path)', async () => {
    s = await start({ isolate: false });
    const r = await fetch(`${s.site.origin}/bench?mode=D&n=50`);
    expect(r.headers.get('cross-origin-opener-policy')).toBeNull();
    expect(r.headers.get('cross-origin-embedder-policy')).toBeNull();
  });

  it('tm.js: exact bytes, CORP cross-origin, sha256 exposed; can be forced to 404 (error injection)', async () => {
    s = await start();
    const r = await fetch(`${s.api.origin}/s/v1/tm.js`);
    expect(r.headers.get('cross-origin-resource-policy')).toBe('cross-origin');
    expect(await r.text()).toBe(TM);
    expect(s.tmSha256).toBe(createHash('sha256').update(TM, 'utf8').digest('hex'));
    s.tmStatus = 404;
    expect((await fetch(`${s.api.origin}/s/v1/tm.js`)).status).toBe(404);
  });

  it('collect: CORS for the requesting origin, status queue, records event types and receive time', async () => {
    s = await start();
    s.collectStatus.push(503);
    const body = JSON.stringify({ k: 'pk', events: [{ type: 'pageview' }, { type: 'engagement', props: { sections: [{ id: 'a' }, { id: 'b' }] } }, { type: 'form', props: { stage: 'success', form: 'contact' } }] });
    const post = () => fetch(`${s!.api.origin}/api/v1/collect`, { method: 'POST', headers: { origin: s!.site.origin, 'content-type': 'text/plain;charset=UTF-8' }, body });
    const r1 = await post();
    expect(r1.status).toBe(503);
    expect(r1.headers.get('access-control-allow-origin')).toBe(s.site.origin);
    expect((await post()).status).toBe(202);
    const c = s.collects();
    expect(c).toHaveLength(2);
    expect(c[1]).toMatchObject({ status: 202, types: ['pageview', 'engagement', 'form'], engagementSections: 2, engagements: 1, formStages: ['success'] });
    expect(typeof c[1]!.t).toBe('number');
    s.reset();
    expect(s.collects()).toHaveLength(0);
  });

  it('/blank is a plain same-site page used to trigger the SDK page-exit flush by navigation', async () => {
    s = await start();
    const r = await fetch(`${s.site.origin}/blank`);
    expect(r.status).toBe(200);
    expect(await r.text()).not.toContain(STUB);
  });

  it('error page renders with the debug flag', async () => {
    s = await start();
    expect(await (await fetch(`${s.site.origin}/errors?debug=1`)).text()).toContain('data-debug="on"');
  });
});
