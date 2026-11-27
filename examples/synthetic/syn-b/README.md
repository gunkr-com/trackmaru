# SYN-B (synthetic History SPA)

React 19 single-page app with a History-API router for M2-08 (plan: claude-plan-v2.md §8 SYN-B, time zone
Asia/Seoul). Source `src/main.jsx` (react-dom/client `createRoot`, hooks); the e2e runner bundles it in memory
with esbuild (`e2e/support/react-fixture.ts`, React/esbuild are e2e devDependencies) and serves it as `/app.js`.
Synthetic content only; every host name is a reserved name (`*.example`, `*.localhost`).

- `<!-- TM_SNIPPET -->` is replaced by the e2e runner with the built inline stub and the seeded site's `data-key`,
  `data-storage-id`, `data-api`. The runner serves this directory with the SPA fallback (`/a`, `/b` → `index.html`)
  and the site's own backend endpoints `POST /inquiry` (700 ms) and `POST /subscribe` (400 ms).
- `cmp.js` is the site's consent shim (sessionStorage choice re-applied per document); the SDK stores no consent.
- `/`: `hero` and `late_offers`, which React renders 2 s after the view mounts (MutationObserver auto-detect).
- `/a`: `services` with an internal CTA link + `data-tm-click`, a modal newsletter form (rendered inside the
  section, not a portal), outbound links to
  `chat.example` (new tab) and `social.example` (+ `data-tm-click`). The runner fulfils those hosts locally.
- `/b`: `contact` with the async inquiry form (`data-tm-form` → `data-tm-success` after the response), a query-only
  `replaceState` button and a `#top` link (hash routing off).
- `/away/`: a separate document (bfcache step: leave the SPA, go back).
- Scenario and expectations: `e2e/scenarios/syn-b.ts`. Runner: `e2e/tests/syn-b.spec.ts`.
