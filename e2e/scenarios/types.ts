// Shared step/visitor shapes for the M2 synthetic scenarios (SYN-B, SYN-C). SYN-A keeps its own M1 shape.
// Every expectation is SDK-level (what the built SDK must send to the collector). Query API expectations for the
// real-API runner are added per site in a later unit (scenario first again).

/** URL the page must show after a step: pathname, plus a fragment prefix when given (hash routing). */
export interface At {
  path: string;
  hash?: string;
}

export type Step =
  | { do: 'open'; url: string }
  | { do: 'consent'; choice: 'granted' | 'denied' }
  /** Click in the top document. `at`: wait for this URL afterwards (same-document or new document). */
  | { do: 'click'; selector: string; at?: At }
  /** Click inside an iframe (selector of the frame element, then of the element in it). */
  | { do: 'frameClick'; frame: string; selector: string }
  /** history.go(delta) inside the page (page.goBack() times out on a bfcache restore, V-04a). */
  | { do: 'history'; delta: number; at: At }
  /** Scroll an element (nested scroll container) to its bottom; the window does not move. */
  | { do: 'scrollInner'; selector: string }
  /** Reload the document (the CMP re-applies the stored choice → nav reload). */
  | { do: 'reload'; at: At }
  | { do: 'wait'; ms: number };

export type PageviewExp = [path: string, nav: 'initial' | 'spa' | 'bfcache' | 'reload'];

export interface M2Visitor {
  id: string;
  /** Runs only in the chromium-bfcache project; elsewhere NOT RUN (never PASS). */
  bfcache?: boolean;
  steps: Step[];
  pageviews: PageviewExp[];
  /** Per pageview (same order): expected props.q when asserted. */
  q?: Record<string, string>[];
  /** props of every click event, in order. */
  clicks: Record<string, string>[];
  /** props of every form event, in order. */
  forms: Record<string, string>[];
  /** Per pageview (same order): number of final engagements expected (default 1; 0 for a page closed by deny). */
  finals?: number[];
  /** Per pageview (same order): section ids that must be `seen` in that page's final engagement. */
  seenSections?: string[][];
  /** Per pageview (same order): the exact set of section ids in that page's final engagement, taken from the
   * site's routes (F-1 plan M, QA W-1; never derived from SDK output). Order does not matter. */
  inventory?: string[][];
}

/** Fixed non-headless desktop UA so the server bot filter keeps the traffic (plan FX-08). */
export const SYN_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36';
export const SYN_VIEWPORT = { width: 1280, height: 800 } as const;
