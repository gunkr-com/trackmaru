// M2-10 bench fixture (V-13 bench.html shape, harness §2). Sections are rendered server-side so that no host work
// happens before the measurement window except the load driver itself. Mode switching uses contract attributes only.
import type { Mode } from './analyze.ts';

export interface StubOpts {
  stub: string;
  api: string;
  key: string;
  storageId: string;
}
export interface BenchOpts extends StubOpts {
  mode: Mode;
  sections: 50 | 200;
}

const esc = (v: string) => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** V-13: mostly 300–900 px, every 10th section 3000 px (taller than the 844 px viewport). */
export const sectionHeights = (n: number): number[] => Array.from({ length: n }, (_, i) => (i % 10 === 9 ? 3000 : 300 + ((i * 137) % 600)));

const MODE_ATTRS: Record<Mode, Record<string, string> | null> = {
  A: null,
  B: { 'data-sections': 'off' },
  C: { 'data-auto-detect': 'off' },
  D: {},
};

function stubTag(o: StubOpts, extra: Record<string, string>): string {
  const attrs = { 'data-key': o.key, 'data-storage-id': o.storageId, 'data-api': o.api, ...extra };
  return `<script${Object.entries(attrs).map(([k, v]) => ` ${k}="${esc(v)}"`).join('')}>${o.stub}</script>`;
}

// Host load driver, defined as a real function and inlined with toString() (it runs in the page, not in Node).
// Records rAF timestamps (absolute page clock) during start(); the instrument wraps these host callbacks exactly like
// in every mode, so mode A is the same-wrapper baseline.
/* eslint-disable @typescript-eslint/no-explicit-any */
export function benchDriver(w: any, LOAD: { scrollPx: number; insertEveryMs: number; churnEveryMs: number }): void {
  const clock = w.performance;
  const frames: number[] = [];
  w.__bench = {
    load: LOAD,
    frames,
    resolution() {
      let min = Infinity;
      let a = clock.now();
      const end = a + 50;
      while (a < end) {
        const b = clock.now();
        if (b > a) {
          if (b - a < min) min = b - a;
          a = b;
        }
      }
      return { minStepMs: min === Infinity ? null : min, crossOriginIsolated: w.crossOriginIsolated === true };
    },
    start(durationMs: number) {
      const d = w.document;
      const m = d.getElementById('m');
      const churn = d.getElementById('churn');
      let dir = 1;
      let inserted = 0;
      let n = 0;
      const t0 = clock.now();
      const ins = w.setInterval(() => {
        const s = d.createElement('section');
        s.setAttribute('data-tm-section', 'ins-' + inserted++);
        s.style.height = '400px';
        m.appendChild(s);
      }, LOAD.insertEveryMs);
      const ch = w.setInterval(() => {
        churn.textContent = String(++n);
      }, LOAD.churnEveryMs);
      return new Promise((done) => {
        const step = (now: number) => {
          frames.push(now);
          const max = d.documentElement.scrollHeight - w.innerHeight;
          if (w.scrollY >= max) dir = -1;
          else if (w.scrollY <= 0) dir = 1;
          w.scrollBy(0, dir * LOAD.scrollPx);
          if (now - t0 < durationMs) w.requestAnimationFrame(step);
          else {
            w.clearInterval(ins);
            w.clearInterval(ch);
            done({ inserted, churn: n });
          }
        };
        w.requestAnimationFrame(step);
      });
    },
  };
}
const DRIVER = `<script>(${benchDriver.toString()})(window, { scrollPx: 40, insertEveryMs: 250, churnEveryMs: 20 });</script>`;

const STYLE = '<style>body{margin:0;font:14px system-ui}section{border-bottom:1px solid #ccc;padding:8px;box-sizing:border-box}.churn{position:fixed;top:0;right:0;background:#ffe}</style>';

export function benchHtml(o: BenchOpts): string {
  const extra = MODE_ATTRS[o.mode];
  const install = extra === null ? '' : stubTag(o, extra);
  const sections = sectionHeights(o.sections)
    .map((h, i) => `<section data-tm-section="sec-${i}" style="height:${h}px">section ${i}</section>`)
    .join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>M2-10 bench ${o.mode}</title>${STYLE}${DRIVER}${install}</head>
<body><div class="churn" id="churn">0</div><main id="m">${sections}</main></body></html>`;
}

/** Feature page: a marked section and a success marker in the first viewport (B keeps success detection). */
export function featureHtml(o: StubOpts & { mode: Mode }): string {
  const extra = MODE_ATTRS[o.mode];
  const install = extra === null ? '' : stubTag(o, extra);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>M2-10 feature ${o.mode}</title>${install}</head>
<body><main><section data-tm-section="hero" style="height:600px"><p data-tm-success="contact">thanks</p></section>
<section data-tm-section="tail" style="height:1600px"></section></main></body></html>`;
}

/** Error-injection page: host controls that must keep working whatever the SDK hits (harness §5). */
export function errorHtml(o: StubOpts & { debug: boolean }): string {
  const host = `<script>window.__host={clicks:0,submits:0};</script>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>M2-10 errors</title>${host}${stubTag(o, o.debug ? { 'data-debug': 'on' } : {})}</head>
<body><main><section data-tm-section="hero" style="height:900px"><button id="host-btn" onclick="window.__host.clicks++">host</button>
<form id="host-form" data-tm-form="contact" onsubmit="event.preventDefault();window.__host.submits++"><button id="host-submit" type="submit">send</button></form>
<a id="out" href="https://ext.example/landing" onclick="event.preventDefault()">out</a></section>
<section data-tm-section="tail" style="height:1600px"></section></main></body></html>`;
}
