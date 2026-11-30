alter table public.marketplace_accounts add column status text not null default 'disconnected'
  check (status in ('disconnected','pending','connected','expired','error'));

-- Store only the opaque identifier of an encrypted secret.
create table public.integration_token_refs (
  organization_id uuid not null, channel text not null, account_id uuid not null,
  token_ref uuid not null unique,
  primary key (organization_id, channel, account_id),
  foreign key (organization_id, channel, account_id) references public.marketplace_accounts on delete cascade
);

create table public.integration_oauth (
  state_hash text primary key check (state_hash ~ '^[0-9a-f]{64}$'),
  organization_id uuid not null, channel text not null, account_id uuid not null,
  expires_at timestamptz not null, consumed_at timestamptz,
  foreign key (organization_id, channel, account_id) references public.marketplace_accounts on delete cascade
);

create table public.webhook_inbox (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null, channel text not null, account_id uuid not null,
  event_key text not null check (btrim(event_key) <> ''),
  received_at timestamptz not null default now(),
  unique (organization_id, channel, account_id, event_key),
  foreign key (organization_id, channel, account_id) references public.marketplace_accounts
);

-- A job inherits its immutable account scope from the inbox record.
create table public.sync_jobs (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null unique references public.webhook_inbox,
  status text not null default 'queued' check (status in ('queued','running','done','failed')),
  available_at timestamptz not null default now(),
  attempt integer not null default 0,
  worker_id text
);
create index sync_jobs_ready on public.sync_jobs (available_at, id) where status in ('queued','running');

create table public.sync_attempts (
  job_id uuid not null references public.sync_jobs,
  attempt integer not null, worker_id text not null,
  started_at timestamptz not null default clock_timestamp(),
  ended_at timestamptz, outcome text,
  primary key (job_id, attempt)
);
create table public.integration_audit (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references public.sync_jobs,
  action text not null, recorded_at timestamptz not null default clock_timestamp()
);

do $$
declare rel text;
begin
  foreach rel in array array['integration_token_refs','integration_oauth','webhook_inbox',
                             'sync_jobs','sync_attempts','integration_audit'] loop
    execute format('alter table public.%I enable row level security',rel);
    execute format('revoke all on public.%I from public, anon, authenticated, service_role',rel);
  end loop;
end $$;
grant select,insert,update,delete on public.integration_token_refs to service_role;
grant insert (state_hash,organization_id,channel,account_id,expires_at) on public.integration_oauth to service_role;
grant select on public.webhook_inbox,public.sync_jobs,public.sync_attempts,public.integration_audit to service_role;

create function public.consume_oauth_state(org uuid, provider text, account uuid, digest text)
returns boolean language sql security definer set search_path = '' as $$
  with consumed as (
    update public.integration_oauth set consumed_at = clock_timestamp()
    where (organization_id, channel, account_id, state_hash) = (org, provider, account, digest)
      and consumed_at is null and expires_at > clock_timestamp() returning 1
  ) select exists(select from consumed)
$$;

create function public.record_integration_event(org uuid, provider text, account uuid, event_key text)
returns boolean language sql security definer set search_path = '' as $$
  with received as (
    insert into public.webhook_inbox (organization_id,channel,account_id,event_key)
    values (org,provider,account,$4) on conflict (organization_id,channel,account_id,event_key)
    do nothing returning id
  ), queued as (
    insert into public.sync_jobs (event_id) select id from received returning id
  ), audited as (
    insert into public.integration_audit (job_id,action) select id,'queued' from queued
  ) select exists(select from queued)
$$;

create function public.claim_sync_jobs(worker_id text, "limit" integer)
returns setof public.sync_jobs language plpgsql security definer set search_path = '' as $$
declare job public.sync_jobs;
begin
  if nullif(btrim(worker_id),'') is null or $2 is null or $2 not between 1 and 100 then
    raise exception 'Parâmetros de processamento inválidos';
  end if;
  for job in
    with ready as (
      select id from public.sync_jobs where status in ('queued','running') and available_at <= clock_timestamp()
      order by available_at,id limit $2 for update skip locked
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

create function public.finish_sync_job(job uuid, generation integer, worker text, outcome text)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if outcome is null or outcome not in ('done','failed','retry') then raise exception 'Resultado inválido'; end if;
  update public.sync_jobs set status=case when outcome='retry' then 'queued' else outcome end,
    worker_id=null, available_at=clock_timestamp()+interval '1 second' * power(2,least(attempt,12))
    where id=job and attempt=generation and worker_id=worker and status='running' and available_at>clock_timestamp();
  if not found then return false; end if;
  update public.sync_attempts set outcome=$4, ended_at=clock_timestamp() where job_id=job and attempt=generation;
  insert into public.integration_audit(job_id,action) values(job,outcome);
  return true;
end $$;

revoke all on function public.consume_oauth_state(uuid,text,uuid,text),
  public.record_integration_event(uuid,text,uuid,text), public.claim_sync_jobs(text,integer),
  public.finish_sync_job(uuid,integer,text,text) from public,anon,authenticated,service_role;
grant execute on function public.consume_oauth_state(uuid,text,uuid,text),
  public.record_integration_event(uuid,text,uuid,text), public.claim_sync_jobs(text,integer),
  public.finish_sync_job(uuid,integer,text,text) to service_role;
