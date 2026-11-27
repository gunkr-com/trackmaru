-- 0004_site_daily_usage: M2-06 site daily quota (ADR-008, stage 'M2' only). Operational counter, not stored volume:
-- n = event attempts received at ingest step 8 (before per-event validation; resends, duplicates and later-invalid
-- events count). A rejected batch never adds to n (conditional upsert). warned_at marks the once-per-site-day log
-- warning. Only site, site-local day and counts: no IP / UA / identifiers.
create table site_daily_usage (
  site_id   uuid not null references sites on delete cascade,
  day       date not null,
  n         bigint not null check (n >= 0),
  warned_at timestamptz,
  primary key (site_id, day)
);
