// Consistency of the SYN-C scenario with itself and with the static site (examples/synthetic/syn-c): selectors
// exist, hash routes start with #/, the site has no inline script or inline style (strict CSP is real), the CSP
// allows exactly self + the analytics origin for scripts, and hosts are reserved names. No browser.
import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { SYN_C_CSP, SYN_C_FORBIDDEN, SYN_C_TZ, SYN_C_VISITORS } from './syn-c.ts';

const site = (f: string) => readFileSync(new URL(`../../examples/synthetic/syn-c/${f}`, import.meta.url), 'utf8');
const FILES = ['index.html', 'app.js', 'style.css', 'frame/index.html'];
const SOURCES = () => FILES.map(site).join('\n');

test('SYN-C time zone is UTC (plan §8); the site uses real Web Components', () => {
  expect(SYN_C_TZ).toBe('UTC');
  const app = site('app.js');
  for (const tag of ['syn-view', 'syn-card', 'syn-chat-button']) {
    expect(app).toContain(`customElements.define('${tag}'`);
    expect(site('index.html')).toContain(`<${tag} `);
  }
  expect(app.match(/attachShadow\(/g)?.length).toBeGreaterThanOrEqual(2);
  expect(site('index.html')).toMatch(/<syn-card [^>]*data-tm-section="catalog"/);
  expect(site('index.html')).toMatch(/<syn-chat-button [^>]*data-tm-click="chat_widget"/);
});

test('every selector a step uses exists in the site sources', () => {
  const src = SOURCES();
  for (const v of SYN_C_VISITORS)
    for (const s of v.steps) {
      const sels = s.do === 'click' || s.do === 'scrollInner' ? [s.selector] : s.do === 'frameClick' ? [s.frame, s.selector] : [];
      for (const sel of sels) {
        const id = /^#([a-z0-9-]+)$/.exec(sel)?.[1];
        expect(id, `${v.id}: ${sel} must be a plain #id`).toBeTruthy();
        expect(src, `${v.id}: ${sel}`).toContain(`id="${id}"`);
      }
    }
});

test('hash-route steps use #/ routes; the non-route fragment step uses a plain #name', () => {
  const hashes = SYN_C_VISITORS.flatMap((v) => v.steps.flatMap((s) => ('at' in s && s.at?.hash ? [s.at.hash] : [])));
  expect(hashes.filter((h) => h.startsWith('#/')).length).toBeGreaterThanOrEqual(2);
  expect(hashes.filter((h) => !h.startsWith('#/'))).toEqual(['#top']);
});

test('strict CSP: the pages have no inline <script> body, no on* handler, no style attribute or <style>', () => {
  for (const f of ['index.html', 'frame/index.html']) {
    const html = site(f);
    expect(html, f).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/i);
    expect(html, f).not.toMatch(/\son[a-z]+=/i);
    expect(html, f).not.toMatch(/\sstyle=|<style/i);
  }
  expect(site('index.html')).toContain('<!-- TM_SNIPPET -->');
  expect(site('frame/index.html')).not.toContain('TM_SNIPPET'); // the third-party widget has no SDK
});

test('CSP header: scripts and connections only to self + the analytics origin, frames only the widget origin, no unsafe-*', () => {
  const csp = SYN_C_CSP('http://api.localhost:1', 'http://syn-c-widget.localhost:2');
  expect(csp).not.toMatch(/unsafe-|\*/);
  const dir = Object.fromEntries(csp.split(';').map((d) => d.trim().split(/\s+/)).map(([k, ...v]) => [k, v]));
  expect(dir['default-src']).toEqual(["'none'"]);
  expect(dir['script-src']).toEqual(["'self'", 'http://api.localhost:1']);
  expect(dir['connect-src']).toEqual(['http://api.localhost:1']);
  expect(dir['frame-src']).toEqual(['http://syn-c-widget.localhost:2']);
  expect(dir['style-src']).toEqual(["'self'"]);
});

test('every absolute URL in the site is a reserved name or the %%FRAME_ORIGIN%% placeholder', () => {
  for (const m of SOURCES().matchAll(/https?:\/\/([a-z0-9.-]+)/gi)) expect(m[1], m[0]).toMatch(/\.(example|localhost)$/);
  expect(site('index.html')).toContain('src="%%FRAME_ORIGIN%%/frame/"');
});

test('expectation shapes and PII sentinels present in what the visitors open', () => {
  const urls = SYN_C_VISITORS.flatMap((v) => v.steps.flatMap((s) => (s.do === 'open' ? [s.url] : []))).join('\n') + SOURCES();
  for (const s of SYN_C_FORBIDDEN) expect(urls, s).toContain(s);
  for (const v of SYN_C_VISITORS) {
    expect([v.steps[0]!.do, v.steps[1]!.do], v.id).toEqual(['open', 'consent']);
    if (v.q) expect(v.q.length, v.id).toBe(v.pageviews.length);
    if (v.seenSections) expect(v.seenSections.length, v.id).toBe(v.pageviews.length);
    for (const [path] of v.pageviews) for (const s of SYN_C_FORBIDDEN) expect(path).not.toContain(s);
  }
});
