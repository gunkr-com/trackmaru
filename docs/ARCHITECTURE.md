# Trackmaru architecture

The browser SDK reports consented activity to the collection API. PostgreSQL stores events and serves reports through the API. The React dashboard uses those reports and provides site administration in English and Korean.

| Path | Role |
| --- | --- |
| `packages/sdk/` | Browser SDK, consent stub and IIFE/ESM builds |
| `apps/api/` | Collection, reporting, authentication, operations and PostgreSQL migrations |
| `apps/dashboard/` | Analytics and administration UI served by the API |
| `contracts/` | JSON Schemas, generated TypeScript, metric definitions and synthetic fixtures |
| `deploy/` | Local Docker Compose deployment, reverse-proxy example and smoke tests |
| `e2e/`, `examples/synthetic/` | Browser tests and the local sites they exercise |

The SDK normalizes eligible events before sending them. The API validates the shared schemas and reapplies sanitization before storing an event. The dashboard reads site-scoped aggregates from the API. Metric definitions and denominator rules live in the [contracts](../contracts/metrics.md).

The app publishes readiness after database migration, deletion-ledger checks and replay, and the first retention run. See the [operator guide](OPERATIONS.md) and [architecture decisions](ADR.md).
