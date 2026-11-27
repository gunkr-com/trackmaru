// Step runner for the M2 synthetic scenarios (SYN-B, SYN-C): URL waits incl. hash prefix, history.go, nested
// scroll without moving the window, iframe click, and the external-network guard (reserved outbound hosts are
// fulfilled locally, anything else non-local is aborted and reported; nothing reaches the real network).
import { expect, test } from '@playwright/test';
import { startServer, type TestServer } from './server.ts';
import { guardNetwork, runSteps } from './visit.ts';

let site: TestServer;
let other: TestServer;
test.beforeAll(async () => {
  site = await startServer('site', 'syn-x.localhost');
  other = await startServer('other', 'syn-x-frame.localhost');
});
test.afterAll(async () => {
  await site.close();
  await other.close();
});

const BODY = (frame: string) => `<a id="push" href="/p">p</a> <a id="hash" href="#/r/1?x=y">h</a>
<div id="cmp"><button id="cmp-accept">ok</button><button id="cmp-decline">no</button></div>
<div id="feed" style="height:100px;overflow:auto"><div style="height:1000px"></div></div>
<iframe id="fr" src="${frame}/inner" style="height:80px"></iframe><div style="height:3000px"></div>
<script>
document.getElementById('push').addEventListener('click', (e) => { e.preventDefault(); history.pushState(null, '', '/p'); });
window.__consent = [];
document.getElementById('cmp-accept').addEventListener('click', () => window.__consent.push('granted'));
</script>`;

test('runSteps: open, consent hook before the click, pushState wait, hash prefix wait, history.go, nested scroll, iframe click', async ({ page }) => {
  site.page = { install: 'none', body: BODY(other.origin) };
  other.page = { install: 'none', body: '<button id="in" onclick="window.__hit=1">in</button>' };
  const seen: string[] = [];
  await runSteps(page, site.origin, [
    { do: 'open', url: '/start' },
    { do: 'consent', choice: 'granted' },
    { do: 'click', selector: '#push', at: { path: '/p' } },
    { do: 'click', selector: '#hash', at: { path: '/p', hash: '#/r/' } },
    { do: 'history', delta: -1, at: { path: '/p' } },
    { do: 'scrollInner', selector: '#feed' },
    { do: 'frameClick', frame: '#fr', selector: '#in' },
    { do: 'wait', ms: 10 },
  ], { beforeConsent: (c) => seen.push(`before:${c}`) });
  expect(seen).toEqual(['before:granted']);
  expect(await page.evaluate(() => (window as unknown as { __consent: string[] }).__consent)).toEqual(['granted']);
  expect(await page.evaluate(() => [location.pathname, location.hash, scrollY, document.getElementById('feed')!.scrollTop > 0])).toEqual(['/p', '', 0, true]);
  expect(await page.frameLocator('#fr').locator('#in').evaluate(() => (window as unknown as { __hit?: number }).__hit)).toBe(1);
});

test('runSteps: a URL that never comes fails the step (no silent pass)', async ({ page }) => {
  site.page = { install: 'none', body: BODY(other.origin) };
  await expect(runSteps(page, site.origin, [{ do: 'open', url: '/s' }, { do: 'click', selector: '#push', at: { path: '/never' } }], { timeoutMs: 500 })).rejects.toThrow();
});

test('guardNetwork: reserved outbound hosts get a local page, other non-local hosts are aborted and listed, *.localhost passes', async ({ context, page }) => {
  const blocked = await guardNetwork(context, ['social.example', 'chat.example']);
  site.page = { install: 'none', body: '<p>x</p>' };
  await page.goto(`${site.origin}/g`);
  const r = await page.evaluate(async () => {
    const st = async (u: string) => {
      try {
        return (await fetch(u, { mode: 'no-cors' })).type;
      } catch {
        return 'failed';
      }
    };
    return [await st('https://social.example/a'), await st('https://elsewhere.example/b'), await st(`${location.origin}/local`)];
  });
  expect(r).toEqual(['opaque', 'failed', 'basic']);
  expect(blocked).toEqual(['https://elsewhere.example/b']);
  await page.goto('https://chat.example/room');
  expect(await page.textContent('body')).toContain('outbound stub');
});

test('runSteps: reload keeps the URL and makes a new document; consent hook sees every consent step in order', async ({ page }) => {
  site.page = { install: 'none', body: BODY(other.origin) };
  const seen: string[] = [];
  await runSteps(page, site.origin, [
    { do: 'open', url: '/r?x=1' },
    { do: 'consent', choice: 'granted' },
    { do: 'reload', at: { path: '/r' } },
    { do: 'consent', choice: 'denied' },
  ], { beforeConsent: (c) => seen.push(c) });
  expect(seen).toEqual(['granted', 'denied']);
  expect(await page.evaluate(() => [location.pathname + location.search, (window as unknown as { __consent: string[] }).__consent])).toEqual(['/r?x=1', []]);
});
