-- 0003_m2_config: M2-05 site configuration read by the query worker (agreed with query t1xs, ADR-015 / query-decisions §5-2).
-- Rules are stored exactly as the frozen contract shapes (GoalRule, PathRule) and evaluated at query time (retroactive).
-- No personal data: names and rule texts are operator configuration.

-- Goals: hard delete (goal-metrics needs no deleted filter); list order = created_at, goal_id. GoalList max 100.
create table goals (
  goal_id    uuid primary key,
  site_id    uuid not null references sites on delete cascade,
  name       text not null check (char_length(name) between 1 and 80),
  kind       text not null check (kind in ('intent', 'channel_move', 'completion', 'content')),
  rule       jsonb not null,                 -- GoalRule
  created_at timestamptz not null
);
create index goals_site on goals (site_id, created_at, goal_id);

-- Path rules: PUT replaces the whole list; evaluation order = position ascending (first matching normalize wins).
create table path_rules (
  site_id  uuid not null references sites on delete cascade,
  position integer not null check (position between 0 and 99),
  rule     jsonb not null,                   -- PathRule
  primary key (site_id, position)
);

-- Annotations: manual (owner) or automatic (created_by null). Query lists them by (at, annotation_id) within a period.
create table annotations (
  annotation_id uuid primary key,
  site_id       uuid not null references sites on delete cascade,
  at            timestamptz not null,
  kind          text not null check (kind in ('manual', 'definition_change', 'config_change')),
  text          text not null check (char_length(text) between 1 and 200),
  created_by    uuid references users on delete set null,
  created_at    timestamptz not null
);
create index annotations_site_at on annotations (site_id, at, annotation_id);
