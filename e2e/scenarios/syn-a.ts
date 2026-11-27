// SYN-A scenario (M1-07): static MPA, site time zone America/Los_Angeles. Written before the runner (TDD).
// Each visitor is a fresh browser context. The site's own consent shim (examples/synthetic/syn-a/cmp.js) calls
// trackmaru('consent', …) on every page from its own sessionStorage choice, like a real CMP.
// Expected values are the overview M1 fields (query.fields_by_stage.overview.M1). They are checked against
// collected events now (test collector) and against GET overview once the real API (M1-02/04/05) is ready.

export type Step =
  | { do: 'open'; path: string }
  | { do: 'consent'; choice: 'granted' | 'denied' }
  | { do: 'click'; selector: string; expectPath: string }
  | { do: 'wait'; ms: number };

export interface Visitor {
  id: string;
  /** Privacy signal emulation for this context. */
  signal?: 'gpc' | 'dnt';
  steps: Step[];
  /** Pageview paths this visitor must produce, in order (SDK-level expectation). */
  pageviews: string[];
}

/** Fixed non-headless desktop UA so the server bot filter keeps the traffic (plan M1-07, FX-08). */
export const SYN_A_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36';
export const SYN_A_TZ = 'America/Los_Angeles';

export const SYN_A_VISITORS: Visitor[] = [
  {
    id: 'V1 two pages',
    steps: [
      { do: 'open', path: '/' },
      { do: 'consent', choice: 'granted' },
      { do: 'wait', ms: 1500 },
      { do: 'click', selector: '#nav-projects', expectPath: '/projects/' },
      { do: 'wait', ms: 1500 },
    ],
    pageviews: ['/', '/projects/'],
  },
  {
    id: 'V2 single page (bounce)',
    steps: [
      { do: 'open', path: '/about/?utm_source=newsletter&utm_medium=email' },
      { do: 'consent', choice: 'granted' },
      { do: 'wait', ms: 1500 },
    ],
    pageviews: ['/about/'],
  },
  {
    id: 'V3 denies',
    steps: [
      { do: 'open', path: '/' },
      { do: 'consent', choice: 'denied' },
      { do: 'click', selector: '#nav-projects', expectPath: '/projects/' },
      { do: 'wait', ms: 1500 },
    ],
    pageviews: [],
  },
  {
    id: 'V4 GPC',
    signal: 'gpc',
    steps: [
      { do: 'open', path: '/contact/' },
      { do: 'consent', choice: 'granted' },
      { do: 'wait', ms: 1500 },
    ],
    pageviews: [],
  },
];

/** Overview M1 expectations for one run of SYN_A_VISITORS (metrics.md MET-01..05, MET-07). */
export const SYN_A_EXPECTED_OVERVIEW_M1 = {
  'session_basis.sessions': 2,
  'session_basis.visitors': 2,
  'session_basis.bounce': { num: 1, den: 2 },
  'session_basis.single_page': { num: 1, den: 2 },
  'event_basis.pageviews': 3,
  /** V1 span = ts(/projects/) − ts(/) (≈ the 1.5 s wait), V2 span = 0. Exact value comes from the collected events;
   * the median rule for two sessions is the backend's (metrics.md MET-07) and is compared against the API response. */
  'session_basis.session_span_ms_median': 'derived',
} as const;

/** Before any consent, requests to the analytics origin must be 0 for every visitor. */
export const SYN_A_PRECONSENT_REQUESTS = 0;
