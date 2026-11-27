#!/bin/sh
# One-shot DB bootstrap for deploy/compose.yaml (M3-05, architect). Runs inside the app image (psql 18.7):
#   1. infra/db/init.sql as the superuser (roles, schema, tzdata function; idempotent, owner backend), then
#   2. sets the two role passwords from the environment. Passwords never appear on a command line.
# Env: PGHOST, TM_PG_SUPERUSER_PASSWORD, TM_APP_DB_PASSWORD, TM_MIGRATOR_DB_PASSWORD (each 32+ chars of [A-Za-z0-9]).
set -eu

check() {
  # $1 = variable name. URL-safe on purpose: the app connection strings embed these passwords.
  eval "v=\${$1:-}"
  if ! printf '%s' "$v" | grep -Eq '^[A-Za-z0-9]{32,}$'; then
    echo "db-init: $1 must be at least 32 characters of [A-Za-z0-9] (e.g. openssl rand -hex 32)" >&2
    exit 2
  fi
}
check TM_PG_SUPERUSER_PASSWORD
check TM_APP_DB_PASSWORD
check TM_MIGRATOR_DB_PASSWORD
: "${PGHOST:?PGHOST is required}"

export PGPASSWORD="$TM_PG_SUPERUSER_PASSWORD"
export PGUSER=postgres PGDATABASE=trackmaru

psql -X -q -v ON_ERROR_STOP=1 -f /app/infra/db/init.sql
psql -X -q -v ON_ERROR_STOP=1 <<'SQL'
\getenv app_pw TM_APP_DB_PASSWORD
\getenv mig_pw TM_MIGRATOR_DB_PASSWORD
ALTER ROLE trackmaru_app PASSWORD :'app_pw';
ALTER ROLE trackmaru_migrator PASSWORD :'mig_pw';
SQL
echo "db-init: roles, schema and tzdata function ready"
