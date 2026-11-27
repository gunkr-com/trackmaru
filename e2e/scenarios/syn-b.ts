// SYN-B scenario (M2-08): React 19 SPA with a History-API router, site time zone Asia/Seoul (plan §8). Written before
// the site and runner. Source examples/synthetic/syn-b/src/main.jsx, bundled in memory by support/react-fixture.ts.
// Covers: SPA pageviews (FX-04 order), a section inserted 2 s after render found by MutationObserver auto-detect,
// async inquiry form (data-tm-form submit + data-tm-success rendered after the response), modal form, link +
// data-tm-click (decision B: tagged, destination not sent), outbound social.example / chat.example, bfcache.
// Each visitor is a fresh browser context; the site's consent shim (cmp.js) re-applies the choice per document.
import type { M2Visitor } from './types.ts';

export const SYN_B_TZ = 'Asia/Seoul';
/** POST endpoints of the site's own backend (delay in ms before the response). */
export const SYN_B_POSTS = { '/inquiry': 700, '/subscribe': 400 } as const;
/** Late section render delay used by src/main.jsx (plan: "2초 이후 삽입"). */
export const SYN_B_LATE_MS = 2000;

export const SYN_B_VISITORS: M2Visitor[] = [
  {
    id: 'B1 SPA route sequence (FX-04 order) + late section auto-detect + link with data-tm-click',
    steps: [
      { do: 'open', url: '/' },
      { do: 'consent', choice: 'granted' },
      { do: 'wait', ms: 3800 }, // late_offers appears at 2 s inside the viewport and stays ≥ 1.5 s
      { do: 'click', selector: '#nav-services', at: { path: '/a' } }, // plain internal link: no click event
      { do: 'wait', ms: 800 },
      { do: 'click', selector: '#cta-contact', at: { path: '/b' } }, // internal link + data-tm-click → tagged
      { do: 'wait', ms: 800 },
      { do: 'click', selector: '#apply-utm', at: { path: '/b' } }, // replaceState /b?utm_source=x: 0 pageviews
      { do: 'click', selector: '#to-top', at: { path: '/b', hash: '#top' } }, // hash, routing off: 0 pageviews
      { do: 'history', delta: -2, at: { path: '/a' } }, // popstate → /a
      { do: 'wait', ms: 1500 },
    ],
    pageviews: [
      ['/', 'initial'],
      ['/a', 'spa'],
      ['/b', 'spa'],
      ['/a', 'spa'],
    ],
    q: [{}, {}, {}, {}], // replaceState /b?utm_source=x happens after the /b pageview and sends nothing
    clicks: [{ kind: 'tagged', label: 'cta_contact', section: 'services' }],
    forms: [],
    seenSections: [['hero', 'late_offers'], ['services'], ['contact'], ['services']],
    // F-1 plan M: React renders the new route in the same task as pushState → no ghost of the previous route
    // (QA u2 saw hero + late_offers on /a and services on /b before the fix).
    inventory: [['hero', 'late_offers'], ['services'], ['contact'], ['services']],
  },
  {
    id: 'B2 async inquiry form: submit, success after the response, second submit (success once per page+label)',
    steps: [
      { do: 'open', url: '/b' },
      { do: 'consent', choice: 'granted' },
      { do: 'wait', ms: 600 },
      { do: 'click', selector: '#send' },
      { do: 'wait', ms: 2000 }, // response at 700 ms, then the success element is rendered
      { do: 'click', selector: '#send' },
      { do: 'wait', ms: 2000 },
    ],
    pageviews: [['/b', 'initial']],
    inventory: [['contact']],
    clicks: [],
    forms: [
      { stage: 'submit', form: 'inquiry', section: 'contact' },
      { stage: 'success', form: 'inquiry', section: 'contact' },
      { stage: 'submit', form: 'inquiry', section: 'contact' },
    ],
  },
  {
    id: 'B3 modal form + outbound chat.example (new tab) + outbound social.example with data-tm-click',
    steps: [
      { do: 'open', url: '/a' },
      { do: 'consent', choice: 'granted' },
      { do: 'wait', ms: 600 },
      { do: 'click', selector: '#open-modal' },
      { do: 'click', selector: '#nl-send' },
      { do: 'wait', ms: 1500 }, // response at 400 ms, success rendered in the modal
      { do: 'click', selector: '#out-chat' }, // target=_blank: this page stays
      { do: 'wait', ms: 500 },
      { do: 'click', selector: '#out-social' }, // same tab: the click is sent on leaving
    ],
    pageviews: [['/a', 'initial']],
    inventory: [['services']],
    clicks: [
      { kind: 'tagged', label: 'open_modal', section: 'services' },
      { kind: 'outbound', host: 'chat.example', section: 'services' },
      { kind: 'outbound', host: 'social.example', label: 'social', section: 'services' },
    ],
    forms: [
      { stage: 'submit', form: 'newsletter', section: 'services' },
      { stage: 'success', form: 'newsletter', section: 'services' },
    ],
  },
  {
    id: 'B5 reload (CMP re-applies consent) then deny: nothing is sent after the deny',
    steps: [
      { do: 'open', url: '/b' },
      { do: 'consent', choice: 'granted' },
      { do: 'wait', ms: 800 },
      { do: 'reload', at: { path: '/b' } },
      { do: 'wait', ms: 3000 }, // reload pageview (~1 s after reload, QA t1z6 W-2) + first final land before the deny
      { do: 'consent', choice: 'denied' },
      { do: 'click', selector: '#send' }, // submit after deny: no form event
      { do: 'click', selector: '#apply-utm' },
      { do: 'wait', ms: 1500 },
    ],
    pageviews: [
      ['/b', 'initial'],
      ['/b', 'reload'],
    ],
    finals: [1, 0], // deny closes the second instance without sending (queue dropped)
    inventory: [['contact'], []],
    clicks: [],
    forms: [],
  },
  {
    id: 'B4 leave the SPA for another document, back → bfcache restore of /a',
    bfcache: true,
    steps: [
      { do: 'open', url: '/a' },
      { do: 'consent', choice: 'granted' },
      { do: 'wait', ms: 600 },
      { do: 'click', selector: '#nav-help', at: { path: '/away/' } }, // real document (not data-spa)
      { do: 'wait', ms: 600 },
      { do: 'history', delta: -1, at: { path: '/a' } },
      { do: 'wait', ms: 1500 },
    ],
    pageviews: [
      ['/a', 'initial'],
      ['/away/', 'initial'],
      ['/a', 'bfcache'],
    ],
    clicks: [],
    forms: [],
  },
];

/** Strings that must never appear in any collect body (element text, input values, link queries, form data). */
export const SYN_B_FORBIDDEN = ['sentinel.input', 'SENTINEL_TEXT', 'SENTINEL_MSG', 'SENTINEL_Q', 'Synthetic studio'];
/** Before any consent, requests to the analytics origin must be 0 for every visitor. */
export const SYN_B_PRECONSENT_REQUESTS = 0;

// ---- Real SDK → real API (explicit stage M2; runs only after the parent switches the server default to M2) ----
/** One real-API run = these visitors in order, one fresh context each (B4 needs the chromium-bfcache project). */
export const SYN_B_REAL_VISITORS = SYN_B_VISITORS.filter((v) => !v.bfcache);
/** Site goal seeds (admin POST /goals, GoalCreate). */
export const SYN_B_GOALS = [
  { name: 'Inquiry sent', kind: 'completion', rule: { type: 'form', stage: 'success', form: 'inquiry' } },
  { name: 'Social channel', kind: 'channel_move', rule: { type: 'click', kind: 'outbound', host: 'social.example' } },
  { name: 'Contact CTA', kind: 'intent', rule: { type: 'click', label: 'cta_contact', section: 'services' } },
] as const;
const r4 = (num: number) => ({ num, den: 4 });
/** Fixed query expectations for one run of SYN_B_REAL_VISITORS (B1, B2, B3, B5; B5's events before its deny stay
 * stored — deny clears the browser, not the server). Section rows are derived from the collected
 * snapshots instead (support/m2check.ts sectionOracle): exposure depends on real timing. */
export const SYN_B_EXPECTED_M2 = {
  overview: { sessions: 4, visitors: 4, pageviews: 8, bounce: r4(0), single_page: r4(2), engaged: r4(4), memory_id: r4(0) },
  pages: {
    '/': { pageviews: 1, visitors: 1, entries: 1, exits: 0, exit_rate: { num: 0, den: 1 } },
    '/a': { pageviews: 3, visitors: 2, entries: 1, exits: 2, exit_rate: { num: 2, den: 2 } },
    '/b': { pageviews: 4, visitors: 3, entries: 2, exits: 2, exit_rate: { num: 2, den: 3 } },
  },
  goals: {
    'Inquiry sent': { events: 1, sessions: r4(1), visitors: r4(1) },
    'Social channel': { events: 1, sessions: r4(1), visitors: r4(1) },
    'Contact CTA': { events: 1, sessions: r4(1), visitors: r4(1) },
  },
  /** Paths whose section rows are compared with the oracle. */
  sectionPaths: ['/', '/a', '/b'],
} as const;
