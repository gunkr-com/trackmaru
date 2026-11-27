// M2-03 clicks and forms on the built SDK in real browsers: kind rule (ADR-009 incl. decision B), link +
// data-tm-click combination, contact scheme only, form submit attempt, async success element (SYN-B pattern),
// hidden pre-rendered success element, and no text / id / class / href query / input values in any body.
import type { Page } from '@playwright/test';
import { events, expect, schemaErrors, snippet, test, tm } from '../../support/harness.ts';
import type { TestServer } from '../../support/server.ts';

const of = (api: TestServer, type: string) => events(api.collects()).filter((e) => e.type === type);
const HOST_JS = `<script>
document.addEventListener('click', (e) => { const a = e.target.closest && e.target.closest('a[data-host-cancel]'); if (a) e.preventDefault(); });
document.addEventListener('submit', (e) => { e.preventDefault(); setTimeout(() => { document.getElementById('ok').style.display = 'block'; }, 700); });
</script><style>html,body{margin:0}</style>`;
const BODY = `<section data-tm-section="contact" style="height:600px">
<a id="out" class="sentinel-class" href="https://social.example/u/jane?ref=SENTINEL_Q" data-tm-click="insta">SENTINEL_TEXT</a>
<a id="dl" href="/files/resume.PDF?token=SENTINEL_Q">cv</a>
<a id="mail" href="mailto:jane.doe@example.com" data-host-cancel>mail</a>
<a id="cta" href="/pricing?plan=SENTINEL_Q" data-tm-click="cta_pricing" data-host-cancel>cta</a>
<button id="tag" data-tm-click="open_modal">open</button>
<button id="plain">plain</button>
<form id="f" data-tm-form="inquiry"><input id="email" name="email" value="sentinel.input@example.com"><button id="send">send</button></form>
<p id="ok" data-tm-success="inquiry" style="display:none">Thanks</p>
</section><div style="height:2000px"></div>`;

test.afterEach(({ servers: { api } }) => {
  expect(schemaErrors(api.collects())).toEqual([]);
  const all = api.collects().map((c) => c.body).join('\n');
  for (const s of ['SENTINEL_TEXT', 'SENTINEL_Q', 'sentinel-class', 'sentinel.input', 'jane.doe', '"email"']) expect(all).not.toContain(s);
});

async function open(page: Page, site: TestServer, api: TestServer) {
  await page.route('https://social.example/**', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<p>external</p>' }));
  site.page = { install: 'inline', attrs: snippet(api), head: HOST_JS, body: BODY };
  await page.goto(`${site.origin}/c`);
  await tm(page, 'consent', 'granted');
  await expect.poll(() => of(api, 'pageview').length).toBe(1);
}

test('B-CLK-1 in-page clicks: contact (scheme only), tagged button, internal CTA link (decision B), plain button nothing', async ({ page, servers: { site, api } }) => {
  await open(page, site, api);
  await page.click('#mail');
  await page.click('#tag');
  await page.click('#cta');
  await page.click('#plain');
  await expect.poll(() => of(api, 'click').length, { timeout: 5000 }).toBe(3);
  expect(of(api, 'click').map((e) => e.props)).toEqual([
    { kind: 'contact', scheme: 'mailto', section: 'contact' },
    { kind: 'tagged', label: 'open_modal', section: 'contact' },
    { kind: 'tagged', label: 'cta_pricing', section: 'contact' },
  ]);
});

test('B-CLK-2 outbound link with data-tm-click: kind outbound + label, sent on leaving the page', async ({ page, servers: { site, api } }) => {
  await open(page, site, api);
  await page.click('#out');
  await page.waitForURL('https://social.example/**');
  await expect.poll(() => of(api, 'click').length).toBe(1);
  expect(of(api, 'click')[0]!.props).toEqual({ kind: 'outbound', host: 'social.example', label: 'insta', section: 'contact' });
});

test('B-CLK-3 same-site download link: sanitized dpath and lower-case ext, no query', async ({ page, servers: { site, api } }) => {
  await open(page, site, api);
  await page.click('#dl');
  await page.waitForURL('**/files/resume.PDF**');
  await expect.poll(() => of(api, 'click').length).toBe(1);
  expect(of(api, 'click')[0]!.props).toEqual({ kind: 'download', dpath: '/files/resume.PDF', ext: 'pdf', section: 'contact' });
});

test('B-FORM-1 async form: submit attempt, then the success element rendered after the response → one success', async ({ page, servers: { site, api } }) => {
  await open(page, site, api);
  await page.waitForTimeout(800); // the hidden pre-rendered success element must not fire
  expect(of(api, 'form')).toEqual([]);
  await page.click('#send');
  await expect.poll(() => of(api, 'form').length, { timeout: 8000 }).toBe(2);
  await page.click('#send'); // a second submit: another attempt, but success stays once per page and label
  await page.waitForTimeout(2500);
  expect(of(api, 'form').map((e) => e.props)).toEqual([
    { stage: 'submit', form: 'inquiry', section: 'contact' },
    { stage: 'success', form: 'inquiry', section: 'contact' },
    { stage: 'submit', form: 'inquiry', section: 'contact' },
  ]);
});
