#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."

root=$(mktemp -d)
export PGHOST="$root" PGPORT=55434 PGUSER=postgres PGDATABASE=postgres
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
SQL

for migration in supabase/migrations/*.sql; do "${sql[@]}" -1 -f "$migration"; done
"${sql[@]}" -c 'create database seed_unmarked template postgres'
"${sql[@]}" -c 'create database seed_collision template postgres'

if PGDATABASE=seed_unmarked "${sql[@]}" -f supabase/seed.sql >"$root/unmarked.log" 2>&1; then
  echo 'Seed accepted without explicit demo session marker' >&2
  exit 1
fi
grep -F 'demo seed disabled' "$root/unmarked.log"
test "$(PGDATABASE=seed_unmarked "${sql[@]}" -c 'select count(*) from public.organizations')" = 0

PGDATABASE=seed_collision "${sql[@]}" <<'SQL'
insert into auth.users(id) values('b1000000-0000-4000-8000-000000000001');
insert into public.organizations(id,name,time_zone)
values('a1000000-0000-4000-8000-000000000001','Organização real incompatível','UTC');
SQL
if PGDATABASE=seed_collision PGOPTIONS='-c aldodsack.demo_seed=enabled' \
  "${sql[@]}" -f supabase/seed.sql >"$root/collision.log" 2>&1; then
  echo 'Seed accepted a fixed UUID collision' >&2
  exit 1
fi
grep -F 'demo seed identity collision' "$root/collision.log"
test "$(PGDATABASE=seed_collision "${sql[@]}" -c 'select count(*) from auth.users')" = 1
test "$(PGDATABASE=seed_collision "${sql[@]}" -c 'select count(*) from public.organizations')" = 1
test "$(PGDATABASE=seed_collision "${sql[@]}" -c 'select count(*) from public.profiles')" = 0
test "$(PGDATABASE=seed_collision "${sql[@]}" -c 'select count(*) from public.organization_members')" = 0
test "$(PGDATABASE=seed_collision "${sql[@]}" -c 'select count(*) from public.products')" = 0

PGOPTIONS='-c aldodsack.demo_seed=enabled' "${sql[@]}" -f supabase/seed.sql
PGOPTIONS='-c aldodsack.demo_seed=enabled' "${sql[@]}" -f supabase/seed.sql

"${sql[@]}" <<'SQL'
do $$
declare org uuid := 'a1000000-0000-4000-8000-000000000001';
begin
  if (select count(*) from public.organization_members where organization_id=org) <> 4 then
    raise exception 'seed role count mismatch';
  end if;
  if (select count(distinct business_role) from public.organization_members where organization_id=org) <> 4 then
    raise exception 'seed does not cover all business roles';
  end if;
  if (select count(*) from public.warehouses where organization_id=org) <> 2 then
    raise exception 'seed warehouse count mismatch';
  end if;
  if (select count(*) from public.kit_components where organization_id=org) <> 2 then
    raise exception 'seed kit count mismatch';
  end if;
  if (select count(*) from public.listing_mappings where organization_id=org
      and variation_id='d1000000-0000-4000-8000-000000000001') <> 2 then
    raise exception 'seed cross-marketplace mapping mismatch';
  end if;
  if (select count(*) from public.orders where organization_id=org) <> 1
     or (select count(*) from public.order_payments where organization_id=org) <> 1 then
    raise exception 'seed order financial count mismatch';
  end if;
  if (select count(*) from public.sync_jobs where organization_id=org
      and status in ('confirmed','dead_letter')) <> 2 then
    raise exception 'seed sync states mismatch';
  end if;
  if exists(select from public.integration_token_refs where organization_id=org) then
    raise exception 'seed must not create credentials';
  end if;
end $$;
SQL

echo "Idempotent demonstration seed: PASS"
