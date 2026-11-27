# Browser testing

Run the [contributor checks](../CONTRIBUTING.md#run-the-checks) to build the SDK and dashboard and install Chromium and WebKit. Tests use local synthetic sites and fixture data.

- `TM_REAL_API=1 pnpm test:e2e --workers=2` tests the built SDK. It covers consent, route and tab changes, and the path from SDK collection through the API to PostgreSQL-backed reports.
- `pnpm --filter @trackmaru/dashboard test:browser --workers=2` uses contract examples to exercise navigation, English and Korean text, mobile layout and accessibility.
- `pnpm --filter @trackmaru/dashboard test:real` runs dashboard checks against the real API and needs the development PostgreSQL container from `pnpm db:up`.

The browser may skip a back-forward cache assertion if it cannot reproduce a cache restore. Record the browser, result and skip reason when reporting a failure.
