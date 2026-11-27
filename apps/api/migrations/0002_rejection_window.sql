-- 0002_rejection_window: exact rolling-24 h rejection counts for GET /sites/{id}/install-status (INST-01).
-- ingest_rejections keeps site-local *day* counters (data quality); they cannot answer "in the last 24 h".
-- This operational aggregate stores only site, server receive time, reason and count — no IP / UA / URL / identifier.
-- Rows older than 48 h are pruned on every write (the window needs 24 h; the rest is clock-skew margin).
create table ingest_rejection_window (
  site_id uuid not null references sites on delete cascade,
  at      timestamptz not null,           -- server clock when the request was rejected
  reason  text not null,                  -- RejectionCounts key
  n       bigint not null check (n > 0),
  primary key (site_id, at, reason)
);
