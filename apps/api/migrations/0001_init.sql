-- 0001_init: M1 schema (ADR-005, plan-v2 §4.4). Runs as trackmaru_migrator with search_path=trackmaru.
-- No raw IP / UA / URL columns anywhere (CLAUDE.md CRITICAL, T-MIG-05). Goals / path rules / annotations come in M2.

create table users (
  user_id       uuid primary key,
  login         text not null unique,
  password_hash text,                      -- null until an invited user sets a password
  created_at    timestamptz not null default now()
);

create table setup_tokens (
  token_hash text primary key,             -- sha256 of the one-time token printed by `trackmaru setup-token`
  created_at timestamptz not null default now(),
  used_at    timestamptz
);

create table user_sessions (
  session_hash text primary key,           -- sha256 of the tm_session cookie value; the value itself is never stored
  user_id      uuid not null references users on delete cascade,
  csrf_token   text not null,
  created_at   timestamptz not null,
  last_seen_at timestamptz not null,
  expires_at   timestamptz not null         -- absolute expiry
);
create index user_sessions_user on user_sessions (user_id);

create table sites (
  site_id        uuid primary key,
  name           text not null,
  timezone       text not null,
  retention_days integer not null default 395 check (retention_days between 1 and 3650),
  settings       jsonb not null default '{"respect_signals": true, "query_allow": []}',
  created_at     timestamptz not null default now(),
  deleted_at     timestamptz
);

create table site_members (
  site_id    uuid not null references sites on delete cascade,
  user_id    uuid not null references users on delete cascade,
  role       text not null check (role in ('owner', 'viewer')),
  created_at timestamptz not null default now(),
  primary key (site_id, user_id)
);
create index site_members_user on site_members (user_id);

create table site_invites (
  invite_hash text primary key,            -- sha256 of the invite token (shown once)
  site_id     uuid not null references sites on delete cascade,
  user_id     uuid not null references users on delete cascade,
  role        text not null check (role in ('owner', 'viewer')),
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null,
  accepted_at timestamptz
);
create index site_invites_site on site_invites (site_id);

create table site_keys (
  key_id     uuid primary key,
  site_id    uuid not null references sites on delete cascade,
  public_key text not null unique,
  active     boolean not null default true,
  created_at timestamptz not null default now(),
  revoked_at timestamptz
);
create index site_keys_site on site_keys (site_id);

create table site_origins (
  site_id uuid not null references sites on delete cascade,
  origin  text not null,
  primary key (site_id, origin)
);

create table internal_ranges (
  site_id uuid not null references sites on delete cascade,
  cidr    cidr not null,
  primary key (site_id, cidr)
);

create table custom_prop_keys (
  site_id    uuid not null references sites on delete cascade,
  key        text not null,
  type       text not null check (type in ('slug', 'number', 'bool')),
  created_at timestamptz not null default now(),
  primary key (site_id, key)
);

create table site_config_history (
  change_id uuid primary key,
  site_id   uuid not null references sites on delete cascade,
  user_id   uuid,
  at        timestamptz not null,
  entity    text not null,
  action    text not null,
  summary   text not null
);
create index site_config_history_site on site_config_history (site_id, at);

-- Per site, per site-local day, per reason. Rejections (RejectionCounts keys) and data-quality counters.
create table ingest_rejections (
  site_id uuid not null references sites on delete cascade,
  day     date not null,
  reason  text not null,
  n       bigint not null default 0,
  primary key (site_id, day, reason)
);
create table data_quality_counters (
  site_id uuid not null references sites on delete cascade,
  day     date not null,
  counter text not null,
  n       bigint not null default 0,
  primary key (site_id, day, counter)
);

create table events (
  site_id          uuid not null references sites on delete cascade,
  event_id         uuid not null,
  type             text not null check (type in ('pageview', 'engagement', 'click', 'form', 'custom')),
  occurred_at      timestamptz not null,
  received_at      timestamptz not null,
  anon_id          uuid not null,
  id_persistence   text not null check (id_persistence in ('persistent', 'memory')),
  session_id       uuid not null,
  page_id          uuid not null,
  seq              integer not null check (seq between 1 and 10000),
  path             text not null,
  query            jsonb,
  referrer_host    text,
  nav              text,
  vw               text,
  browser          text,
  browser_major    integer,
  os               text,
  device_type      text,
  is_bot           boolean not null,
  bot_reason       text,
  is_internal      boolean not null,
  flags            text[] not null default '{}',
  sdk_version      text not null,
  contract_version integer not null,
  props            jsonb not null default '{}',
  primary key (site_id, event_id)
);
create index events_site_occurred on events (site_id, occurred_at);
create index events_site_session on events (site_id, session_id);
create index events_site_page on events (site_id, page_id);
create index events_site_anon on events (site_id, anon_id);

-- M3 deletion ledger mirror (ADR-012): anon_hmac only, never the raw anon_id.
create table deletion_ledger (
  ledger_seq   bigint primary key,
  kind         text not null check (kind in ('site', 'anon')),
  site_id      uuid not null,
  anon_hmac    text,
  requested_at timestamptz not null,
  applied_at   timestamptz not null default now()
);
create table reconcile_watermark (
  singleton  boolean primary key default true check (singleton),
  ledger_seq bigint not null default 0
);
insert into reconcile_watermark default values;

-- The runtime role reads migration state (/readyz) but never changes it.
revoke insert, update, delete, truncate on schema_migrations from trackmaru_app;
