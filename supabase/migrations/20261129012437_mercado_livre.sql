create schema ml_private;
revoke all on schema ml_private from public,anon,authenticated,service_role;

create table ml_private.accounts (
  org uuid not null, channel text not null default 'ML' check(channel='ML'), account uuid not null,
  seller text unique not null, actor uuid not null references auth.users,
  cipher text not null, token_ref uuid unique not null default gen_random_uuid(),
  expires_at timestamptz not null default now(),
  rotation uuid, recovery boolean not null default false,
  stock_enabled boolean not null default false, warehouse uuid,
  primary key(org,account),
  foreign key(org,channel,account) references public.marketplace_accounts on delete cascade,
  foreign key(org,warehouse) references public.warehouses(organization_id,id)
);
create table ml_private.locations (
  org uuid not null, account uuid not null, store text not null, node text not null, warehouse uuid not null,
  primary key(org,account,store,node), unique(org,account,warehouse),
  foreign key(org,account) references ml_private.accounts on delete cascade,
  foreign key(org,warehouse) references public.warehouses(organization_id,id)
);
create table ml_private.transactions (
  hash text primary key references public.integration_oauth(state_hash) on delete cascade,
  session text not null, verifier text not null, actor uuid not null references auth.users,
  handoff_until timestamptz
);
create table ml_private.snapshots (
  org uuid not null, account uuid not null, kind text not null, id text not null,
  updated timestamptz not null, payload jsonb not null,
  primary key(org,account,kind,id),
  foreign key(org,account) references ml_private.accounts on delete cascade
);
create function ml_private.record_event(seller_id text, event_key text)
returns boolean language plpgsql set search_path='' as $$
declare a ml_private.accounts;
begin
  select * into strict a from ml_private.accounts where seller=seller_id;
  return public.record_integration_event(a.org,'ML',a.account,event_key);
end $$;
-- Called in the same transaction as listing import or order lifecycle application.
create function ml_private.new_snapshot(org uuid,account uuid,kind text,id text,updated timestamptz,payload jsonb)
returns boolean language sql set search_path='' as $$
  with applied as (
    insert into ml_private.snapshots values($1,$2,$3,$4,$5,$6)
    on conflict on constraint snapshots_pkey do update set updated=excluded.updated,payload=excluded.payload
    where ml_private.snapshots.updated<excluded.updated returning 1
  ) select exists(select from applied)
$$;

-- Preserve the foundation lease protocol while allowing provider-specific consumers.
create function ml_private.claim_jobs(worker_id text, "limit" integer, provider text)
returns setof public.sync_jobs language plpgsql security definer set search_path = '' as $$
declare job public.sync_jobs;
begin
  if nullif(btrim(worker_id),'') is null or $2 is null or $2 not between 1 and 100 then
    raise exception 'Parâmetros de processamento inválidos';
  end if;
  for job in
    with ready as (
      select j.id from public.sync_jobs j join public.webhook_inbox e on e.id=j.event_id
      where ($3 is null or e.channel=$3) and status in ('queued','running') and available_at <= clock_timestamp()
      order by available_at,j.id limit $2 for update of j skip locked
    )
    update public.sync_jobs j set status='running', worker_id=$1, attempt=j.attempt+1,
      available_at=clock_timestamp()+interval '5 minutes'
    from ready where j.id=ready.id returning j.*
  loop
    update public.sync_attempts set outcome='expired', ended_at=clock_timestamp()
      where job_id=job.id and attempt=job.attempt-1 and ended_at is null;
    insert into public.sync_attempts (job_id,attempt,worker_id) values (job.id,job.attempt,$1);
    insert into public.integration_audit (job_id,action) values (job.id,'claimed');
    return next job;
  end loop;
end $$;

create or replace function public.claim_sync_jobs(worker_id text, "limit" integer)
returns setof public.sync_jobs language sql security definer set search_path='' as $$
  select * from ml_private.claim_jobs($1,$2,null)
$$;
