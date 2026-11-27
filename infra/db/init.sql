-- Idempotent DB bootstrap, run as superuser via stdin: `pnpm db:up` (ADR-006). Owner after M0-07: backend.
-- Roles: trackmaru_migrator owns the app schema (runs migrations); trackmaru_app is the runtime role
-- (DML only, no CREATE anywhere, no file access). Passwords are local-dev-only placeholders.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'trackmaru_migrator') THEN
    CREATE ROLE trackmaru_migrator LOGIN PASSWORD 'trackmaru_migrator_dev';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'trackmaru_app') THEN
    CREATE ROLE trackmaru_app LOGIN PASSWORD 'trackmaru_app_dev';
  END IF;
END
$$;

GRANT CONNECT ON DATABASE trackmaru TO trackmaru_migrator, trackmaru_app;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
CREATE SCHEMA IF NOT EXISTS trackmaru AUTHORIZATION trackmaru_migrator;
GRANT USAGE ON SCHEMA trackmaru TO trackmaru_app;
ALTER DEFAULT PRIVILEGES FOR ROLE trackmaru_migrator IN SCHEMA trackmaru
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO trackmaru_app;
ALTER DEFAULT PRIVILEGES FOR ROLE trackmaru_migrator IN SCHEMA trackmaru
  GRANT USAGE, SELECT ON SEQUENCES TO trackmaru_app;

-- tzdata version actually used by this server (ADR-006, V-09): fixed file, first line only, fixed search_path.
CREATE OR REPLACE FUNCTION public.trackmaru_tzdata_version() RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $$
  SELECT regexp_replace(split_part(pg_read_file('/usr/share/zoneinfo/tzdata.zi', 0, 64), E'\n', 1), '^# version ', '')
$$;
REVOKE ALL ON FUNCTION public.trackmaru_tzdata_version() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.trackmaru_tzdata_version() TO trackmaru_app, trackmaru_migrator;
