# SYN-A (synthetic MPA)

Framework-free static multi-page site for M1-07 (plan: claude-plan-v2.md §7 SYN-A, time zone America/Los_Angeles).
Synthetic content only; every host name is a reserved name (`*.example`, `*.localhost`).

- `<!-- TM_SNIPPET -->` is replaced by the e2e runner with the built inline stub (`@trackmaru/sdk/stub`) and the
  seeded site's `data-key`, `data-storage-id`, `data-api`. Nothing here is a real install.
- `cmp.js` is the site's consent shim (stands in for a CMP): the choice is kept in the site's own sessionStorage and
  re-applied on every page with `trackmaru('consent', …)`; the SDK stores no consent.
- `data-tm-section`, the PDF download, `mailto:` and the outbound link are M2 inputs (sections, clicks); in M1 only
  pageviews are sent. `/contact/` has no `data-tm-*` markup on purpose.
- Scenario and expected overview values: `e2e/scenarios/syn-a.ts`. Runner: `e2e/tests/syn-a.spec.ts`.
