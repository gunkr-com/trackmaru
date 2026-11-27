// SYN-C scenario (M2-08): hash routing + Web Components, nested scroll container, cross-origin iframe, strict CSP
// with install path 2 (stub copied to the site's own origin as /tm-stub.js, sdk-api.md §1), time zone UTC (plan §8).
// Written before the site and runner. The snippet carries data-hash-routing="on".
// Expectations are SDK-level. Limits recorded, not asserted as features: nested scroll is not measured (window
// scroll_pct only, plan §4.3), clicks inside a shadow root are seen at the host element (event retargeting), and
// real iframe focus cannot be reproduced headless (focus emulation; V-05 → NOT RUN).
import type { M2Visitor } from './types.ts';

export const SYN_C_TZ = 'UTC';
export const SYN_C_ATTRS = { 'data-hash-routing': 'on' } as const;

/** Strict CSP for the SYN-C pages: no inline script/style, scripts only from self + the analytics origin. */
export const SYN_C_CSP = (api: string, frame: string) =>
  `default-src 'none'; script-src 'self' ${api}; connect-src ${api}; style-src 'self'; img-src 'self'; frame-src ${frame}; base-uri 'none'; form-action 'none'; object-src 'none'`;

const UTM = { utm_source: 'newsletter' };

export const SYN_C_VISITORS: M2Visitor[] = [
  {
    id: 'C1 hash routes with PII traps in path, query and fragment',
    steps: [
      { do: 'open', url: '/?email=a@syn-c.example&utm_source=newsletter&token=SENTINEL_TOKEN#access_token=SENTINEL_HASH' },
      { do: 'consent', choice: 'granted' },
      { do: 'wait', ms: 800 },
      { do: 'click', selector: '#nav-catalog', at: { path: '/', hash: '#/catalog' } },
      { do: 'wait', ms: 800 },
      { do: 'click', selector: '#nav-orders', at: { path: '/', hash: '#/u/' } },
      { do: 'wait', ms: 800 },
      { do: 'click', selector: '#nav-top', at: { path: '/', hash: '#top' } }, // not a route → path back to "/"
      { do: 'wait', ms: 1500 },
    ],
    pageviews: [
      ['/', 'initial'],
      ['/catalog', 'spa'],
      ['/u/[email]/orders/[num]', 'spa'],
      ['/', 'spa'],
    ],
    q: [UTM, UTM, UTM, UTM],
    clicks: [],
    forms: [],
  },
  {
    id: 'C2 web component section + shadow-DOM button, nested scroll container, cross-origin iframe click',
    steps: [
      { do: 'open', url: '/#/catalog' },
      { do: 'consent', choice: 'granted' },
      { do: 'wait', ms: 1500 },
      { do: 'click', selector: '#chat-button' }, // <syn-chat-button data-tm-click> host; the real button is in its shadow root
      { do: 'scrollInner', selector: '#feed' }, // only the nested container moves
      { do: 'wait', ms: 800 },
      { do: 'frameClick', frame: '#widget', selector: '#frame-btn' },
      { do: 'wait', ms: 1500 },
    ],
    pageviews: [['/catalog', 'initial']],
    q: [{}],
    clicks: [{ kind: 'tagged', label: 'chat_widget', section: 'catalog' }],
    forms: [],
    seenSections: [['catalog']],
  },
];

/** Strings that must never appear in any collect body (PII traps, element text, the widget's input value). */
export const SYN_C_FORBIDDEN = ['jane.doe', 'a@syn-c', 'SENTINEL_TOKEN', 'SENTINEL_HASH', 'access_token', '123456789012', 'SENTINEL_FRAME', 'SENTINEL_TEXT'];
/** Before any consent, requests to the analytics origin must be 0; CSP violations must be 0 for every visitor. */
export const SYN_C_PRECONSENT_REQUESTS = 0;
export const SYN_C_CSP_VIOLATIONS = 0;

// ---- Real SDK → real API (explicit stage M2; runs only after the parent switches the server default to M2) ----
export const SYN_C_GOALS = [{ name: 'Chat widget', kind: 'channel_move', rule: { type: 'click', label: 'chat_widget' } }] as const;
const r2 = (num: number) => ({ num, den: 2 });
/** Fixed query expectations for one run of SYN_C_VISITORS (sections: oracle from the collected snapshots). */
export const SYN_C_EXPECTED_M2 = {
  overview: { sessions: 2, visitors: 2, pageviews: 5, bounce: r2(0), single_page: r2(1), engaged: r2(2), memory_id: r2(0) },
  pages: {
    '/': { pageviews: 2, visitors: 1, entries: 1, exits: 1, exit_rate: { num: 1, den: 1 } },
    '/catalog': { pageviews: 2, visitors: 2, entries: 1, exits: 1, exit_rate: { num: 1, den: 2 } },
    '/u/[email]/orders/[num]': { pageviews: 1, visitors: 1, entries: 0, exits: 0, exit_rate: { num: 0, den: 1 } },
  },
  goals: { 'Chat widget': { events: 1, sessions: r2(1), visitors: r2(1) } },
  sectionPaths: ['/catalog'],
} as const;
