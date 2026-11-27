# Architecture decisions

## Runtime and deployment

| Decision | Approach |
| --- | --- |
| ADR-001 and ADR-002 | TypeScript in a pnpm workspace. Hono on Node.js, React and Vite for the dashboard, and PostgreSQL for durable storage. Dependencies are locked, and container base images are pinned by digest. |
| ADR-003 | Use named volumes for PostgreSQL and the application’s durable data. Run the local Compose stack from a local directory. |
| ADR-004 | JSON Schema is the source for the wire contracts. Generate TypeScript from the schemas and validate examples against them. |
| ADR-005 and ADR-006 | Use PostgreSQL for integration tests, schema migrations and calendar bucketing. Report dates and timezone offsets come from the server. |
| ADR-012 and ADR-013 | Back up the database, deletion ledger and ledger secret. The application takes a database lock and validates the ledger before accepting requests. Compose binds the app to loopback for local access or a reverse proxy. |

## Collection and reporting

| Decision | Approach |
| --- | --- |
| ADR-007 | Scope access by site role. Enforce Origin and CSRF checks according to the session state. |
| ADR-008 and ADR-011 | Validate and sanitize again on the server. Use connection or trusted forwarded IPs in memory for request controls. Raw IPs from those sources are never stored. Collected URL metadata may contain IP literals. |
| ADR-009 | Gate SDK requests and persistent identifiers on consent. Send bounded batches with the Fetch API and suppress referrer data. |
| ADR-010 and ADR-015 | Aggregate sessions, page instances and events using the denominators defined by the [metrics contract](../contracts/metrics.md). |
| ADR-016 | Measure SDK bundle size and main-thread work in representative browser scenarios, including pages with sections and DOM updates. |
| ADR-017 | Version exports separately from the collection and query contracts. Keep metric and contract versions in exported data. |
| ADR-018 | Report scroll depth for SDK builds registered for sampling version 2. The SDK reads scroll position at least 100 ms apart on eligible events. Report the counts excluded from that distribution. |
