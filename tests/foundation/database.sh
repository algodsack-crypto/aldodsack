#!/usr/bin/env bash
# Run as an unprivileged user with PostgreSQL 17 binaries and pgTAP installed.
set -euo pipefail
cd "$(dirname "$0")/../.."
root=$(mktemp -d)
export PGHOST="$root" PGPORT=55432 PGUSER=postgres PGDATABASE=postgres
unset PGSERVICE PGHOSTADDR PGOPTIONS
trap 'pg_ctl -D "$root/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$root"' EXIT
initdb -D "$root/data" -U postgres -A trust --no-locale >/dev/null
pg_ctl -D "$root/data" -o "-k $root -p $PGPORT -c listen_addresses=''" -l "$root/server.log" -w start >/dev/null
sql=(psql -XqAt -v ON_ERROR_STOP=1)
"${sql[@]}" <<'SQL'
create role anon;
create role authenticated;
create role service_role bypassrls;
create schema extensions;
grant usage on schema extensions to anon, authenticated, service_role;
create schema auth;
create table auth.users(id uuid primary key);
create schema storage;
create table storage.buckets(
  id text primary key, name text not null, public boolean not null default false,
  file_size_limit bigint, allowed_mime_types text[]
);
create table storage.objects(
  id uuid primary key default gen_random_uuid(), bucket_id text not null references storage.buckets(id),
  name text not null, unique(bucket_id,name)
);
create function auth.uid() returns uuid language sql stable as $$
select coalesce(nullif(current_setting('request.jwt.claim.sub', true),''),
nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub')::uuid
$$;
grant usage on schema auth to authenticated;
create database upgrade_test template postgres;
SQL
for migration in supabase/migrations/*.sql; do "${sql[@]}" -1 -f "$migration"; done
for suite in supabase/tests/*.sql; do
  if [[ -n "${DATABASE_SUITE:-}" && "${suite##*/}" != "$DATABASE_SUITE" ]]; then continue; fi
  "${sql[@]}" -f "$suite" >"$root/results"
  case "${suite##*/}" in
    adjustment_reason.sql|listing_mapping.sql|order_lifecycle.sql)
      # These procedural SQL suites signal failure by raising an exception.
      ;;
    *)
      # prove checks plan cardinality, numbering and failed assertions.
      # Reject skip-all plans too: each pgTAP suite must run assertions.
      if ! grep -Eq '^1\.\.[1-9][0-9]*([[:space:]]|$)' "$root/results"; then
        echo "Missing positive TAP plan: $suite" >&2
        exit 1
      fi
      if ! prove --exec cat "$root/results"; then cat "$root/results"; exit 1; fi
      ;;
  esac
  if grep -Eq '^not ok|^# (Looks like|Failed)' "$root/results"; then cat "$root/results"; exit 1; fi
  echo "PASS $suite"
done
if [[ -n "${DATABASE_SUITE:-}" ]]; then exit 0; fi
if [[ "${DATABASE_CORE_ONLY:-0}" == 1 ]]; then
  TMPDIR=/dev/shm bash supabase/tests/ai-action-race.sh
  exit 0
fi
"${sql[@]}" -c "create database scenario_test template postgres"
PGDATABASE=scenario_test "${sql[@]}" -f tests/foundation/store.psql
PGDATABASE=scenario_test FOUNDATION_SOCKET="$PGHOST" npx --no-install vitest run --environment jsdom tests/foundation/scenario.test.jsx tests/foundation/ai-tool-reads.test.jsx
if [[ -n "${DENO_BIN:-}" ]]; then
  "${sql[@]}" -c 'create database ml_scenario template postgres'
  PGDATABASE=ml_scenario "${sql[@]}" -f supabase/tests/fixtures/inventory.psql
  ML_TEST_DATABASE=ml_scenario ML_TEST_SOCKET="$PGHOST" ML_TEST_PORT="$PGPORT" "$DENO_BIN" test \
    --no-config --no-lock --allow-env --allow-net --allow-read --allow-write \
    supabase/functions/marketplace-worker/runtime.deno.ts
fi
bash supabase/tests/ai-action-race.sh
bash supabase/tests/integration-race.sh
bash supabase/tests/inventory-race.sh
bash supabase/tests/catalog-transfer-race.sh
bash supabase/tests/kit-order-race.sh
PGDATABASE=upgrade_test bash supabase/tests/order-upgrade.sh
