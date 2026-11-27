# SYN-C (synthetic hash-routed Web Components site, strict CSP)

Static site for M2-08 (plan: claude-plan-v2.md §8 SYN-C, time zone UTC). Synthetic content only; every host name
is a reserved name (`*.example`, `*.localhost`).

- Install path 2 (contracts/sdk-api.md §1): the runner serves the built stub as the site's own `/tm-stub.js` and
  replaces `<!-- TM_SNIPPET -->` with `<script src="/tm-stub.js" data-key data-storage-id data-api
  data-hash-routing="on">`. Every page response carries a strict CSP (`e2e/scenarios/syn-c.ts` `SYN_C_CSP`):
  scripts only from self + the analytics origin, connections only to the analytics origin, no inline script or
  style. The pages therefore have no inline `<script>`, `on*` handler, `style` attribute or `<style>`.
- `app.js`: native Web Components (`customElements.define`, `attachShadow`): `<syn-view>` (route text),
  `<syn-card data-tm-section="catalog">` (light-DOM host with shadow content), `<syn-chat-button
  data-tm-click="chat_widget">` (the real button is in its shadow root; the click reaches the SDK at the host).
- Hash routes `#/`, `#/catalog`, `#/u/<email>/orders/<number>?token=…` (PII traps), and a plain `#top` fragment.
- `#feed` is a nested scroll container: the SDK measures window scroll only, so scrolling it does not change
  `scroll_pct` ("not measured", plan §4.3).
- `frame/` is served from a second origin (`syn-c-widget.localhost`) as a cross-origin iframe (`%%FRAME_ORIGIN%%`).
  Headless browsers emulate focus, so the iframe focus limit (V-05) is NOT RUN here.
- `cmp.js` is the site's consent shim (sessionStorage choice re-applied per document); the SDK stores no consent.
- Scenario and expectations: `e2e/scenarios/syn-c.ts`. Runner: `e2e/tests/syn-c.spec.ts`.
