create schema if not exists sync_private;
revoke all on schema sync_private from public,anon,authenticated;

alter table public.inventory_outbox
  add column dispatch_status text not null default 'pending'
    check(dispatch_status in('pending','leased','dispatched')),
  add column dispatch_worker text,
  add column dispatch_lease_expires_at timestamptz,
  add column dispatched_at timestamptz,
  add column dispatch_attempt integer not null default 0 check(dispatch_attempt>=0);
create index inventory_outbox_dispatch_ready_idx
  on public.inventory_outbox(dispatch_status,dispatch_lease_expires_at,version)
  where dispatch_status<>'dispatched';

alter table public.sync_jobs drop constraint if exists sync_jobs_status_check;
alter table public.sync_jobs alter column event_id drop not null;
alter table public.sync_jobs
  add column organization_id uuid references public.organizations(id) on delete cascade,
  add column job_kind text not null default 'inbox',
  add column channel text,
  add column account_id uuid,
  add column external_listing_id text,
  add column external_variation_id text,
  add column variation_id uuid,
  add column source_outbox_version bigint references public.inventory_outbox(version),
  add column source_version bigint,
  add column desired_quantity integer check(desired_quantity>=0),
  add column payload jsonb not null default '{}'::jsonb check(jsonb_typeof(payload)='object'),
  add column idempotency_key text,
  add column lease_expires_at timestamptz,
  add column last_error_code text,
  add column last_error_message text,
  add column provider_version text,
  add column observed_quantity integer check(observed_quantity>=0),
  add column confirmed_at timestamptz,
  add column created_at timestamptz not null default clock_timestamp(),
  add column updated_at timestamptz not null default clock_timestamp(),
  add column retention_until timestamptz not null default clock_timestamp()+interval '90 days';
update public.sync_jobs j set organization_id=e.organization_id from public.webhook_inbox e where e.id=j.event_id;
alter table public.sync_jobs alter column organization_id set not null;
create function sync_private.scope_inbox_job() returns trigger language plpgsql set search_path='' as $$
begin
  if new.organization_id is null and new.event_id is not null then
    select e.organization_id into new.organization_id from public.webhook_inbox e where e.id=new.event_id;
  end if;
  return new;
end $$;
create trigger scope_inbox_job before insert or update of event_id on public.sync_jobs
for each row execute function sync_private.scope_inbox_job();
alter table public.sync_jobs add constraint sync_jobs_status_check check(status in
  ('queued','running','done','failed','pending','leased','processing','confirmed','superseded','dead_letter','conflict'));
alter table public.sync_jobs add constraint sync_jobs_kind_check check(job_kind in('inbox','stock_write','reconcile'));
alter table public.sync_jobs add constraint sync_jobs_marketplace_fk foreign key(organization_id,channel,account_id)
  references public.marketplace_accounts(organization_id,channel,id) on delete cascade;
alter table public.sync_jobs add constraint sync_jobs_variation_fk foreign key(organization_id,variation_id)
  references public.variations(organization_id,id);
create unique index sync_jobs_idempotency_idx on public.sync_jobs(idempotency_key) where idempotency_key is not null;
create index sync_jobs_reconciliation_ready_idx on public.sync_jobs(available_at,id)
  where job_kind<>'inbox' and status in('pending','leased','processing');
create index sync_jobs_target_version_idx on public.sync_jobs
  (organization_id,channel,account_id,external_listing_id,external_variation_id,source_version desc)
  where job_kind<>'inbox';

create table public.sync_job_attempts(
  job_id uuid not null references public.sync_jobs(id) on delete cascade,
  attempt integer not null check(attempt>0), worker_id text not null,
  started_at timestamptz not null default clock_timestamp(), ended_at timestamptz,
  outcome text, error_code text, sanitized_message text,
  primary key(job_id,attempt)
);
create table public.sync_conflicts(
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  job_id uuid not null references public.sync_jobs(id) on delete cascade,
  channel text not null, account_id uuid not null, external_listing_id text not null,
  external_variation_id text not null default '', variation_id uuid not null,
  source_version bigint not null, central_quantity integer not null check(central_quantity>=0),
  external_quantity integer not null check(external_quantity>=0), external_version text,
  status text not null default 'open' check(status in('open','resolved')),
  resolution text check(resolution is null or resolution in('central','external')),
  resolved_by uuid references auth.users(id), resolved_at timestamptz,
  created_at timestamptz not null default clock_timestamp(),
  retention_until timestamptz not null default clock_timestamp()+interval '365 days',
  foreign key(organization_id,channel,account_id) references public.marketplace_accounts(organization_id,channel,id),
  foreign key(organization_id,variation_id) references public.variations(organization_id,id)
);
create index sync_conflicts_org_status_idx on public.sync_conflicts(organization_id,status,created_at desc);
create unique index sync_conflicts_one_open_per_job_idx on public.sync_conflicts(job_id) where status='open';

alter table public.sync_job_attempts enable row level security;
alter table public.sync_conflicts enable row level security;
revoke all on public.sync_job_attempts,public.sync_conflicts from public,anon,authenticated,service_role;
grant select,insert,update,delete on public.sync_job_attempts,public.sync_conflicts to service_role;
grant select on public.sync_jobs,public.sync_job_attempts,public.sync_conflicts to authenticated;
create policy sync_jobs_tenant_read on public.sync_jobs for select to authenticated using
  (organization_id in(select organization_id from public.organization_members where user_id=(select auth.uid())));
create policy sync_attempts_tenant_read on public.sync_job_attempts for select to authenticated using
  (job_id in(select id from public.sync_jobs));
create policy sync_conflicts_tenant_read on public.sync_conflicts for select to authenticated using
  (organization_id in(select organization_id from public.organization_members where user_id=(select auth.uid())));

create function sync_private.sanitize(value text) returns text language sql immutable set search_path='' as $$
  select left(regexp_replace(regexp_replace(coalesce(value,'Erro do provedor'),
    '(?i)(bearer|token|secret|authorization)[[:space:]:=]+[^[:space:],;]+','\1 [removido]','g'),
    '[\r\n\t]+',' ','g'),500)
$$;

create function public.dispatch_inventory_outbox(worker_id text,"limit" integer)
returns setof public.inventory_outbox language plpgsql security definer set search_path='' as $$
declare source public.inventory_outbox; quantity integer;
begin
  if nullif(btrim(worker_id),'') is null or $2 not between 1 and 100 then
    raise exception 'Parâmetros de processamento inválidos' using errcode='22023';
  end if;
  for source in
    with ready as(
      select o.version from public.inventory_outbox o
      where o.dispatch_status='pending' or (o.dispatch_status='leased' and o.dispatch_lease_expires_at<=clock_timestamp())
      order by o.version limit $2 for update skip locked
    ) update public.inventory_outbox o set dispatch_status='leased',dispatch_worker=$1,
      dispatch_lease_expires_at=clock_timestamp()+interval '2 minutes',dispatch_attempt=o.dispatch_attempt+1
      from ready where o.version=ready.version returning o.*
  loop
    select coalesce(sum(b.available),0)::integer into quantity from public.stock_balances b
      where b.organization_id=source.organization_id and b.variation_id=(source.payload->>'variation_id')::uuid;
    insert into public.sync_jobs(organization_id,job_kind,channel,account_id,external_listing_id,
      external_variation_id,variation_id,source_outbox_version,source_version,desired_quantity,payload,
      idempotency_key,status,available_at)
    select m.organization_id,'stock_write',m.channel,m.account_id,m.external_listing_id,
      m.external_variation_id,m.variation_id,source.version,source.version,quantity,
      jsonb_build_object('source_created_at',source.created_at,'schema_version',source.schema_version),
      concat('stock:',source.version,':',m.channel,':',m.account_id,':',m.external_listing_id,':',m.external_variation_id),
      'pending',clock_timestamp()
    from public.listing_mappings m join public.marketplace_accounts a
      on(a.organization_id,a.channel,a.id)=(m.organization_id,m.channel,m.account_id)
    where m.organization_id=source.organization_id and m.variation_id=(source.payload->>'variation_id')::uuid
      and a.status='connected' and a.capabilities ? 'stock.write'
    on conflict(idempotency_key) where idempotency_key is not null do nothing;
    update public.inventory_outbox set dispatch_status='dispatched',dispatch_worker=null,
      dispatch_lease_expires_at=null,dispatched_at=clock_timestamp() where version=source.version and dispatch_worker=$1;
    return next source;
  end loop;
end $$;

create function public.reclaim_expired_sync_leases() returns integer
language plpgsql security definer set search_path='' as $$
declare affected integer;
begin
  with expired as(
    update public.sync_jobs set status='pending',worker_id=null,lease_expires_at=null,
      available_at=clock_timestamp(),last_error_code='lease_expired',last_error_message='Processamento expirado; tarefa recuperada.',
      updated_at=clock_timestamp()
    where job_kind<>'inbox' and status in('leased','processing') and lease_expires_at<=clock_timestamp()
    returning id,attempt
  ),attempts as(
    update public.sync_job_attempts a set ended_at=clock_timestamp(),outcome='expired',error_code='lease_expired'
    from expired e where(a.job_id,a.attempt)=(e.id,e.attempt) and a.ended_at is null returning 1
  ) select count(*) into affected from expired;
  return affected;
end $$;

create function public.claim_sync_reconciliation_jobs(worker_id text,"limit" integer)
returns setof public.sync_jobs language plpgsql security definer set search_path='' as $$
declare job public.sync_jobs;
begin
  if nullif(btrim(worker_id),'') is null or $2 not between 1 and 100 then
    raise exception 'Parâmetros de processamento inválidos' using errcode='22023';
  end if;
  perform public.reclaim_expired_sync_leases();
  update public.sync_jobs j set status='superseded',updated_at=clock_timestamp(),last_error_code='newer_source',
    last_error_message='Substituída por uma versão mais recente do estoque.'
  where j.job_kind<>'inbox' and j.status='pending' and exists(select from public.sync_jobs newer
    where newer.organization_id=j.organization_id and newer.channel=j.channel and newer.account_id=j.account_id
      and newer.external_listing_id=j.external_listing_id and newer.external_variation_id=j.external_variation_id
      and newer.source_version>j.source_version);
  for job in
    with ready as(
      select id from public.sync_jobs where job_kind<>'inbox' and status='pending' and available_at<=clock_timestamp()
      order by available_at,id limit $2 for update skip locked
    ) update public.sync_jobs j set status='leased',worker_id=$1,attempt=j.attempt+1,
      lease_expires_at=clock_timestamp()+interval '5 minutes',updated_at=clock_timestamp()
      from ready where j.id=ready.id returning j.*
  loop
    insert into public.sync_job_attempts(job_id,attempt,worker_id) values(job.id,job.attempt,$1);
    return next job;
  end loop;
end $$;

create function public.start_sync_reconciliation_job(job_id uuid,generation integer,worker text)
returns boolean language plpgsql security definer set search_path='' as $$
declare current_job public.sync_jobs;
begin
  select * into current_job from public.sync_jobs where id=job_id for update;
  if current_job.id is null or current_job.status<>'leased' or current_job.attempt<>generation
    or current_job.worker_id<>worker or current_job.lease_expires_at<=clock_timestamp() then return false; end if;
  if exists(select from public.inventory_outbox o where o.organization_id=current_job.organization_id
    and (o.payload->>'variation_id')::uuid=current_job.variation_id and o.version>current_job.source_version) then
    update public.sync_jobs set status='superseded',worker_id=null,lease_expires_at=null,
      last_error_code='newer_source',last_error_message='Substituída por uma versão mais recente do estoque.',
      updated_at=clock_timestamp() where id=job_id;
    update public.sync_job_attempts set ended_at=clock_timestamp(),outcome='superseded'
      where job_id=$1 and attempt=generation;
    return false;
  end if;
  update public.sync_jobs set status='processing',updated_at=clock_timestamp() where id=job_id;
  return true;
end $$;

create function public.finish_sync_reconciliation_job(job_id uuid,generation integer,worker text,outcome text,
  error_code text,error_message text,retry_after_seconds integer,provider_version text,observed_quantity integer)
returns boolean language plpgsql security definer set search_path='' as $$
declare current_job public.sync_jobs; final_status text; delay_seconds integer;
begin
  if outcome not in('confirmed','retry','dead_letter','conflict') then raise exception 'Resultado inválido' using errcode='22023'; end if;
  select * into current_job from public.sync_jobs where id=job_id for update;
  if current_job.id is null or current_job.status not in('leased','processing') or current_job.attempt<>generation
    or current_job.worker_id<>worker or current_job.lease_expires_at<=clock_timestamp() then return false; end if;
  if outcome='confirmed' and exists(select from public.inventory_outbox o where o.organization_id=current_job.organization_id
    and (o.payload->>'variation_id')::uuid=current_job.variation_id and o.version>current_job.source_version) then
    final_status:='superseded'; error_code:='newer_source'; error_message:='Confirmação antiga substituída por estoque mais recente.';
  elsif outcome='confirmed' and observed_quantity is distinct from current_job.desired_quantity then
    final_status:='conflict'; error_code:='readback_mismatch'; error_message:='O provedor confirmou uma quantidade diferente.';
  elsif outcome='retry' and current_job.attempt>=10 then final_status:='dead_letter';
  else final_status:=outcome; end if;
  delay_seconds:=least(3600,greatest(coalesce(retry_after_seconds,0),power(2,least(current_job.attempt,11))::integer));
  update public.sync_jobs set status=case when final_status='retry' then 'pending' else final_status end,
    available_at=case when final_status='retry' then clock_timestamp()+make_interval(secs=>delay_seconds)+random()*interval '1 second' else available_at end,
    worker_id=null,lease_expires_at=null,last_error_code=error_code,last_error_message=sync_private.sanitize(error_message),
    provider_version=$8,observed_quantity=$9,confirmed_at=case when final_status='confirmed' then clock_timestamp() else confirmed_at end,
    retention_until=case when final_status in('dead_letter','conflict') then clock_timestamp()+interval '365 days' else retention_until end,
    updated_at=clock_timestamp() where id=job_id;
  update public.sync_job_attempts a set ended_at=clock_timestamp(),outcome=final_status,error_code=$5,
    sanitized_message=sync_private.sanitize($6) where a.job_id=$1 and a.attempt=$2;
  if final_status='conflict' then
    insert into public.sync_conflicts(organization_id,job_id,channel,account_id,external_listing_id,
      external_variation_id,variation_id,source_version,central_quantity,external_quantity,external_version)
    values(current_job.organization_id,current_job.id,current_job.channel,current_job.account_id,
      current_job.external_listing_id,current_job.external_variation_id,current_job.variation_id,
      current_job.source_version,current_job.desired_quantity,coalesce($9,current_job.desired_quantity),$8)
    on conflict(job_id) where status='open' do nothing;
  end if;
  return true;
end $$;

create function public.schedule_sync_reconciliation("limit" integer default 100)
returns integer language plpgsql security definer set search_path='' as $$
declare inserted integer;
begin
  if $1 not between 1 and 1000 then raise exception 'Limite inválido' using errcode='22023'; end if;
  with candidates as(
    select m.*,o.version,o.created_at source_created_at,coalesce(sum(b.available),0)::integer quantity
    from public.listing_mappings m join public.marketplace_accounts a
      on(a.organization_id,a.channel,a.id)=(m.organization_id,m.channel,m.account_id)
    join lateral(select io.version,io.created_at from public.inventory_outbox io where io.organization_id=m.organization_id
      and (io.payload->>'variation_id')::uuid=m.variation_id order by io.version desc limit 1)o on true
    left join public.stock_balances b on(b.organization_id,b.variation_id)=(m.organization_id,m.variation_id)
    where a.status='connected' and a.capabilities ?& array['stock.read','stock.write']
    group by m.organization_id,m.channel,m.account_id,m.external_listing_id,m.external_variation_id,m.variation_id,o.version,o.created_at
    order by m.organization_id,m.channel,m.account_id,m.external_listing_id limit $1
  ),created as(
    insert into public.sync_jobs(organization_id,job_kind,channel,account_id,external_listing_id,
      external_variation_id,variation_id,source_outbox_version,source_version,desired_quantity,payload,idempotency_key,status)
    select organization_id,'reconcile',channel,account_id,external_listing_id,external_variation_id,variation_id,
      version,version,quantity,jsonb_build_object('source_created_at',source_created_at),
      concat('reconcile:',date_trunc('hour',clock_timestamp()),':',channel,':',account_id,':',external_listing_id,':',external_variation_id),'pending'
    from candidates on conflict(idempotency_key) where idempotency_key is not null do nothing returning 1
  ) select count(*) into inserted from created;
  return inserted;
end $$;

create function public.purge_sync_history("limit" integer default 1000)
returns integer language plpgsql security definer set search_path='' as $$
declare removed integer:=0; batch integer;
begin
  if $1 not between 1 and 10000 then raise exception 'Limite inválido' using errcode='22023'; end if;
  with expired as(select id from public.sync_conflicts where retention_until<=clock_timestamp()
    order by retention_until limit $1 for update skip locked)
  delete from public.sync_conflicts c using expired e where c.id=e.id;
  get diagnostics removed=row_count;
  with expired as(select id from public.sync_jobs where retention_until<=clock_timestamp()
    and status in('confirmed','superseded','dead_letter') order by retention_until limit $1 for update skip locked),
  attempts as(delete from public.sync_job_attempts a using expired e where a.job_id=e.id),
  deleted as(delete from public.sync_jobs j using expired e where j.id=e.id returning 1)
  select count(*) into batch from deleted;
  removed:=removed+batch;
  with expired as(select o.version from public.inventory_outbox o where o.dispatch_status='dispatched'
    and o.created_at<=clock_timestamp()-interval '90 days' and not exists(select from public.sync_jobs j where j.source_outbox_version=o.version)
    order by o.version limit $1 for update skip locked),
  deleted as(delete from public.inventory_outbox o using expired e where o.version=e.version returning 1)
  select count(*) into batch from deleted;
  return removed+batch;
end $$;

create function public.retry_sync_job(org_id uuid,job_id uuid) returns void
language plpgsql security definer set search_path='' as $$
begin
  if not public.has_permission('sync','retry',org_id) then raise exception 'Sem permissão' using errcode='42501'; end if;
  update public.sync_jobs set status='pending',available_at=clock_timestamp(),worker_id=null,lease_expires_at=null,
    attempt=0,last_error_code=null,last_error_message=null,updated_at=clock_timestamp()
    where id=job_id and organization_id=org_id and status in('pending','dead_letter');
  if not found then raise exception 'Tarefa indisponível para nova tentativa' using errcode='22023'; end if;
  insert into public.organization_audit_log(organization_id,actor_id,action,details)
    values(org_id,auth.uid(),'sync.job.retried',jsonb_build_object('job_id',job_id));
end $$;

create function public.resolve_sync_conflict(org_id uuid,conflict_id uuid,resolution text,expected_source_version bigint)
returns void language plpgsql security definer set search_path='' as $$
declare conflict public.sync_conflicts; current_quantity integer; latest_version bigint; delta integer;
  balance record; used integer; sequence integer:=0; target_warehouse uuid;
begin
  if not public.has_permission('sync','resolve',org_id) then raise exception 'Sem permissão' using errcode='42501'; end if;
  if resolution not in('central','external') then raise exception 'Resolução inválida' using errcode='22023'; end if;
  select * into conflict from public.sync_conflicts where id=conflict_id and organization_id=org_id and status='open' for update;
  if conflict.id is null then raise exception 'Conflito indisponível' using errcode='22023'; end if;
  if conflict.source_version<>expected_source_version then raise exception 'Conflito desatualizado' using errcode='40001'; end if;
  select coalesce(sum(available),0)::integer into current_quantity from public.stock_balances
    where organization_id=org_id and variation_id=conflict.variation_id;
  if resolution='central' then
    select o.version into latest_version from public.inventory_outbox o where o.organization_id=org_id
      and (o.payload->>'variation_id')::uuid=conflict.variation_id order by o.version desc limit 1;
    update public.sync_jobs set status='pending',attempt=0,desired_quantity=current_quantity,
      source_version=coalesce(latest_version,source_version),source_outbox_version=coalesce(latest_version,source_outbox_version),
      available_at=clock_timestamp(),last_error_code=null,last_error_message=null,updated_at=clock_timestamp()
      where id=conflict.job_id;
  elsif current_quantity<>conflict.external_quantity then
    if not public.has_permission('inventory','adjust',org_id) then raise exception 'Sem permissão para ajustar estoque' using errcode='42501'; end if;
    delta:=conflict.external_quantity-current_quantity;
    if delta>0 then
      select warehouse_id into target_warehouse from public.stock_balances where organization_id=org_id
        and variation_id=conflict.variation_id order by warehouse_id limit 1 for update;
      if target_warehouse is null then raise exception 'SKU sem depósito para ajuste' using errcode='22023'; end if;
      perform from inventory_private.apply_inventory_command(org_id,conflict.variation_id,target_warehouse,'adjust_in',delta,
        concat('sync-conflict:',conflict.id,':1'),auth.uid(),'Conflito de sincronização: estoque externo aceito',null,null);
    else
      delta:=-delta;
      for balance in select warehouse_id,available from public.stock_balances where organization_id=org_id
        and variation_id=conflict.variation_id and available>0 order by available desc,warehouse_id for update
      loop
        exit when delta=0;sequence:=sequence+1;used:=least(delta,balance.available);
        perform from inventory_private.apply_inventory_command(org_id,conflict.variation_id,balance.warehouse_id,'adjust_out',used,
          concat('sync-conflict:',conflict.id,':',sequence),auth.uid(),'Conflito de sincronização: estoque externo aceito',null,null);
        delta:=delta-used;
      end loop;
      if delta>0 then raise exception 'Estoque disponível insuficiente para aceitar o valor externo' using errcode='23514'; end if;
    end if;
  end if;
  update public.sync_conflicts set status='resolved',resolution=$3,resolved_by=auth.uid(),resolved_at=clock_timestamp()
    where id=conflict.id;
  if resolution='external' then update public.sync_jobs set status='confirmed',confirmed_at=clock_timestamp(),
    observed_quantity=conflict.external_quantity,updated_at=clock_timestamp() where id=conflict.job_id; end if;
  insert into public.organization_audit_log(organization_id,actor_id,action,details)
    values(org_id,auth.uid(),'sync.conflict.resolved',jsonb_build_object('conflict_id',conflict.id,'resolution',resolution,
      'source_version',expected_source_version));
end $$;

create function public.sync_connection_health(org_id uuid)
returns table(channel text,account_id uuid,account_name text,connection_status text,pending bigint,processing bigint,
  confirmed bigint,dead_letter bigint,conflicts bigint,last_activity_at timestamptz)
language plpgsql stable security definer set search_path='' as $$
begin
  if not public.has_permission('sync','read',org_id) then raise exception 'Sem permissão' using errcode='42501'; end if;
  return query select a.channel,a.id,a.name,a.status,
    count(j.id) filter(where j.status='pending'),count(j.id) filter(where j.status in('leased','processing')),
    count(j.id) filter(where j.status='confirmed'),count(j.id) filter(where j.status='dead_letter'),
    count(c.id) filter(where c.status='open'),max(j.updated_at)
  from public.marketplace_accounts a left join public.sync_jobs j on(j.organization_id,j.channel,j.account_id)=(a.organization_id,a.channel,a.id)
  left join public.sync_conflicts c on c.job_id=j.id and c.status='open'
  where a.organization_id=org_id and a.channel in('ML','Shopee') group by a.channel,a.id,a.name,a.status order by a.channel,a.name;
end $$;

do $$ declare fn regprocedure; begin
  for fn in select p.oid::regprocedure from pg_proc p where p.pronamespace='public'::regnamespace and p.proname in
    ('dispatch_inventory_outbox','reclaim_expired_sync_leases','claim_sync_reconciliation_jobs',
     'start_sync_reconciliation_job','finish_sync_reconciliation_job','schedule_sync_reconciliation','purge_sync_history') loop
    execute format('revoke all on function %s from public,anon,authenticated,service_role',fn);
    execute format('grant execute on function %s to service_role',fn);
  end loop;
  for fn in select p.oid::regprocedure from pg_proc p where p.pronamespace='public'::regnamespace and p.proname in
    ('retry_sync_job','resolve_sync_conflict','sync_connection_health') loop
    execute format('revoke all on function %s from public,anon,authenticated,service_role',fn);
    execute format('grant execute on function %s to authenticated',fn);
  end loop;
end $$;
