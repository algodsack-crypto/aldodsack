alter table public.sync_jobs add column priority integer not null default 0;
create index sync_jobs_priority_ready_idx on public.sync_jobs(priority desc,available_at,id)
  where job_kind<>'inbox' and status='pending';

create table sync_private.schedule_cursor(
  singleton boolean primary key default true check(singleton),
  organization_id uuid, channel text, account_id uuid,
  external_listing_id text, external_variation_id text
);
insert into sync_private.schedule_cursor(singleton) values(true) on conflict do nothing;
revoke all on sync_private.schedule_cursor from public,anon,authenticated,service_role;

create function sync_private.enqueue_latest_stock_write(source_job public.sync_jobs,generation integer,reason text)
returns uuid language plpgsql set search_path='' as $$
declare latest public.inventory_outbox; quantity integer; queued uuid; key text;
begin
  select * into latest from public.inventory_outbox o where o.organization_id=source_job.organization_id
    and (o.payload->>'variation_id')::uuid=source_job.variation_id order by o.version desc limit 1;
  if latest.version is null then return null; end if;
  select coalesce(sum(b.available),0)::integer into quantity from public.stock_balances b
    where b.organization_id=source_job.organization_id and b.variation_id=source_job.variation_id;
  key:=concat('compensate:',source_job.id,':',generation,':',latest.version,':',reason);
  insert into public.sync_jobs(organization_id,job_kind,channel,account_id,external_listing_id,
    external_variation_id,variation_id,source_outbox_version,source_version,desired_quantity,payload,
    idempotency_key,status,available_at,priority)
  values(source_job.organization_id,'stock_write',source_job.channel,source_job.account_id,
    source_job.external_listing_id,source_job.external_variation_id,source_job.variation_id,latest.version,
    latest.version,quantity,jsonb_build_object('source_created_at',latest.created_at,'compensates_job',source_job.id),
    key,'pending',clock_timestamp(),1000)
  on conflict(idempotency_key) where idempotency_key is not null do update set
    desired_quantity=excluded.desired_quantity,source_outbox_version=excluded.source_outbox_version,
    source_version=excluded.source_version,payload=excluded.payload,priority=greatest(public.sync_jobs.priority,1000),
    available_at=clock_timestamp(),status=case when public.sync_jobs.status in('leased','processing')
      then public.sync_jobs.status else 'pending' end,updated_at=clock_timestamp()
  returning id into queued;
  return queued;
end $$;

create function sync_private.guard_sync_stock_write(job_id uuid,generation integer,worker text,phase text,written_version bigint)
returns jsonb language plpgsql security definer set search_path='' as $$
declare job public.sync_jobs; latest_version bigint; quantity integer; owns_lease boolean;
begin
  if phase not in('before','after') then raise exception 'Fase inválida' using errcode='22023'; end if;
  select * into job from public.sync_jobs j where j.id=job_id for update;
  if job.id is null then return jsonb_build_object('allowed',false); end if;
  perform pg_advisory_xact_lock(3102,hashtext(job.organization_id::text||job.variation_id::text));
  select o.version into latest_version from public.inventory_outbox o where o.organization_id=job.organization_id
    and (o.payload->>'variation_id')::uuid=job.variation_id order by o.version desc limit 1;
  select coalesce(sum(b.available),0)::integer into quantity from public.stock_balances b
    where b.organization_id=job.organization_id and b.variation_id=job.variation_id;
  owns_lease:=job.status in('leased','processing') and job.attempt=generation and job.worker_id=worker
    and job.lease_expires_at>clock_timestamp();
  if phase='before' and (not owns_lease or latest_version is distinct from job.source_version) then
    if latest_version>job.source_version then perform sync_private.enqueue_latest_stock_write(job,generation,'before'); end if;
    if job.attempt=generation and job.worker_id=worker then
      update public.sync_jobs set status='superseded',worker_id=null,lease_expires_at=null,
        last_error_code='newer_source',last_error_message='Compensação prioritária criada para o estoque mais recente.',
        updated_at=clock_timestamp() where id=job.id;
    end if;
    update public.sync_job_attempts a set ended_at=clock_timestamp(),outcome='superseded',error_code='newer_source'
      where a.job_id=job.id and a.attempt=generation and a.ended_at is null;
    return jsonb_build_object('allowed',false,'sourceVersion',latest_version,'desiredQuantity',quantity);
  end if;
  if phase='after' and (not owns_lease or latest_version>written_version) then
    perform sync_private.enqueue_latest_stock_write(job,generation,'after');
    if job.attempt=generation and job.worker_id=worker then
      update public.sync_jobs set status='superseded',worker_id=null,lease_expires_at=null,
        last_error_code='compensation_queued',last_error_message='Gravação antiga compensada pelo estoque mais recente.',
        updated_at=clock_timestamp() where id=job.id;
    end if;
    update public.sync_job_attempts a set ended_at=clock_timestamp(),outcome='superseded',error_code='compensation_queued'
      where a.job_id=job.id and a.attempt=generation and a.ended_at is null;
    return jsonb_build_object('allowed',false,'sourceVersion',latest_version,'desiredQuantity',quantity);
  end if;
  if phase='before' then update public.sync_jobs set status='processing',updated_at=clock_timestamp() where id=job.id; end if;
  return jsonb_build_object('allowed',true,'sourceVersion',job.source_version,'desiredQuantity',job.desired_quantity);
end $$;

create or replace function public.start_sync_reconciliation_job(job_id uuid,generation integer,worker text)
returns boolean language sql security definer set search_path='' as $$
  select coalesce((sync_private.guard_sync_stock_write($1,$2,$3,'before',null)->>'allowed')::boolean,false)
$$;

create or replace function public.claim_sync_reconciliation_jobs(worker_id text,"limit" integer)
returns setof public.sync_jobs language plpgsql security definer set search_path='' as $$
declare job public.sync_jobs;
begin
  if nullif(btrim(worker_id),'') is null or $2 not between 1 and 100 then
    raise exception 'Parâmetros de processamento inválidos' using errcode='22023';
  end if;
  perform public.reclaim_expired_sync_leases();
  for job in
    with ready as(
      select id from public.sync_jobs where job_kind<>'inbox' and status='pending' and available_at<=clock_timestamp()
      order by priority desc,available_at,id limit $2 for update skip locked
    ) update public.sync_jobs j set status='leased',worker_id=$1,attempt=j.attempt+1,
      lease_expires_at=clock_timestamp()+interval '5 minutes',updated_at=clock_timestamp()
      from ready where j.id=ready.id returning j.*
  loop
    insert into public.sync_job_attempts(job_id,attempt,worker_id) values(job.id,job.attempt,$1);
    return next job;
  end loop;
end $$;

create or replace function public.finish_sync_reconciliation_job(job_id uuid,generation integer,worker text,outcome text,
  error_code text,error_message text,retry_after_seconds integer,provider_version text,observed_quantity integer)
returns boolean language plpgsql security definer set search_path='' as $$
declare current_job public.sync_jobs; final_status text; delay_seconds integer; latest_version bigint;
begin
  if outcome not in('confirmed','retry','dead_letter','conflict') then raise exception 'Resultado inválido' using errcode='22023'; end if;
  select * into current_job from public.sync_jobs where id=job_id for update;
  if current_job.id is null or current_job.status not in('leased','processing') or current_job.attempt<>generation
    or current_job.worker_id<>worker or current_job.lease_expires_at<=clock_timestamp() then return false; end if;
  if outcome in('confirmed','conflict') then
    perform pg_advisory_xact_lock(3102,hashtext(current_job.organization_id::text||current_job.variation_id::text));
    select o.version into latest_version from public.inventory_outbox o where o.organization_id=current_job.organization_id
      and (o.payload->>'variation_id')::uuid=current_job.variation_id order by o.version desc limit 1;
  end if;
  if outcome in('confirmed','conflict') and latest_version>current_job.source_version then
    perform sync_private.enqueue_latest_stock_write(current_job,generation,'finish');
    final_status:='superseded';error_code:='compensation_queued';
    error_message:='Resultado antigo; compensação prioritária criada para o estoque mais recente.';
  elsif outcome='confirmed' and observed_quantity is distinct from current_job.desired_quantity then
    final_status:='conflict';error_code:='readback_mismatch';error_message:='O provedor confirmou uma quantidade diferente.';
  elsif outcome='retry' and current_job.attempt>=10 then final_status:='dead_letter';
  else final_status:=outcome;end if;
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

create or replace function public.schedule_sync_reconciliation("limit" integer default 100)
returns integer language plpgsql security definer set search_path='' as $$
declare state sync_private.schedule_cursor; candidate record; processed integer:=0; inserted integer:=0;
begin
  if $1 not between 1 and 1000 then raise exception 'Limite inválido' using errcode='22023'; end if;
  select * into state from sync_private.schedule_cursor where singleton for update;
  for candidate in
    select m.*,o.version,o.created_at source_created_at,
      (select coalesce(sum(b.available),0)::integer from public.stock_balances b
       where(b.organization_id,b.variation_id)=(m.organization_id,m.variation_id)) quantity
    from public.listing_mappings m join public.marketplace_accounts a
      on(a.organization_id,a.channel,a.id)=(m.organization_id,m.channel,m.account_id)
    join lateral(select io.version,io.created_at from public.inventory_outbox io where io.organization_id=m.organization_id
      and (io.payload->>'variation_id')::uuid=m.variation_id order by io.version desc limit 1)o on true
    where a.status='connected' and a.capabilities ?& array['stock.read','stock.write']
      and (state.organization_id is null or row(m.organization_id,m.channel,m.account_id,m.external_listing_id,m.external_variation_id)>
        row(state.organization_id,state.channel,state.account_id,state.external_listing_id,state.external_variation_id))
    order by m.organization_id,m.channel,m.account_id,m.external_listing_id,m.external_variation_id limit $1
  loop
    processed:=processed+1;
    insert into public.sync_jobs(organization_id,job_kind,channel,account_id,external_listing_id,
      external_variation_id,variation_id,source_outbox_version,source_version,desired_quantity,payload,idempotency_key,status)
    values(candidate.organization_id,'reconcile',candidate.channel,candidate.account_id,candidate.external_listing_id,
      candidate.external_variation_id,candidate.variation_id,candidate.version,candidate.version,candidate.quantity,
      jsonb_build_object('source_created_at',candidate.source_created_at),
      concat('reconcile:',date_trunc('hour',clock_timestamp()),':',candidate.channel,':',candidate.account_id,':',
        candidate.external_listing_id,':',candidate.external_variation_id),'pending')
    on conflict(idempotency_key) where idempotency_key is not null do nothing;
    if found then inserted:=inserted+1;end if;
    update sync_private.schedule_cursor set organization_id=candidate.organization_id,channel=candidate.channel,
      account_id=candidate.account_id,external_listing_id=candidate.external_listing_id,
      external_variation_id=candidate.external_variation_id where singleton;
  end loop;
  if processed<$1 then update sync_private.schedule_cursor set organization_id=null,channel=null,account_id=null,
    external_listing_id=null,external_variation_id=null where singleton;end if;
  return inserted;
end $$;

create or replace function public.resolve_sync_conflict(org_id uuid,conflict_id uuid,resolution text,expected_source_version bigint)
returns void language plpgsql security definer set search_path='' as $$
declare conflict public.sync_conflicts;current_quantity integer;latest_version bigint;delta integer;
  balance record;used integer;sequence integer:=0;target_warehouse uuid;
begin
  if not public.has_permission('sync','resolve',org_id) then raise exception 'Sem permissão' using errcode='42501';end if;
  if resolution not in('central','external') then raise exception 'Resolução inválida' using errcode='22023';end if;
  select * into conflict from public.sync_conflicts where id=conflict_id and organization_id=org_id and status='open' for update;
  if conflict.id is null then raise exception 'Conflito indisponível' using errcode='22023';end if;
  perform pg_advisory_xact_lock(3102,hashtext(org_id::text||conflict.variation_id::text));
  select o.version into latest_version from public.inventory_outbox o where o.organization_id=org_id
    and (o.payload->>'variation_id')::uuid=conflict.variation_id order by o.version desc limit 1;
  if conflict.source_version is distinct from expected_source_version or latest_version is distinct from expected_source_version then
    raise exception 'Conflito desatualizado' using errcode='40001';end if;
  select coalesce(sum(available),0)::integer into current_quantity from public.stock_balances
    where organization_id=org_id and variation_id=conflict.variation_id;
  if resolution='central' then
    update public.sync_jobs set status='pending',attempt=0,desired_quantity=current_quantity,
      source_version=latest_version,source_outbox_version=latest_version,priority=1000,
      available_at=clock_timestamp(),last_error_code=null,last_error_message=null,updated_at=clock_timestamp()
      where id=conflict.job_id;
  elsif current_quantity<>conflict.external_quantity then
    if not public.has_permission('inventory','adjust',org_id) then raise exception 'Sem permissão para ajustar estoque' using errcode='42501';end if;
    delta:=conflict.external_quantity-current_quantity;
    if delta>0 then
      select warehouse_id into target_warehouse from public.stock_balances where organization_id=org_id
        and variation_id=conflict.variation_id order by warehouse_id limit 1 for update;
      if target_warehouse is null then raise exception 'SKU sem depósito para ajuste' using errcode='22023';end if;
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
      if delta>0 then raise exception 'Estoque disponível insuficiente para aceitar o valor externo' using errcode='23514';end if;
    end if;
  end if;
  update public.sync_conflicts set status='resolved',resolution=$3,resolved_by=auth.uid(),resolved_at=clock_timestamp()
    where id=conflict.id;
  if resolution='external' then update public.sync_jobs set status='confirmed',confirmed_at=clock_timestamp(),
    observed_quantity=conflict.external_quantity,updated_at=clock_timestamp() where id=conflict.job_id;end if;
  insert into public.organization_audit_log(organization_id,actor_id,action,details)
    values(org_id,auth.uid(),'sync.conflict.resolved',jsonb_build_object('conflict_id',conflict.id,'resolution',resolution,
      'source_version',expected_source_version));
end $$;

create function sync_private.install_sync_scheduler(url_secret_name text,key_secret_name text)
returns boolean language plpgsql security definer set search_path='' as $$
declare available integer;command text;
begin
  if url_secret_name!~'^[a-zA-Z0-9_-]{1,80}$' or key_secret_name!~'^[a-zA-Z0-9_-]{1,80}$' then
    raise exception 'Nome de segredo inválido' using errcode='22023';end if;
  if to_regnamespace('cron') is null or to_regnamespace('net') is null or to_regnamespace('vault') is null
    or to_regprocedure('cron.schedule(text,text,text)') is null then return false;end if;
  execute 'select count(*) from vault.decrypted_secrets where name=any($1)' into available
    using array[url_secret_name,key_secret_name];
  if available<>2 then return false;end if;
  command:=format($command$select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name=%L)||'/functions/v1/sync-scheduler',
    headers := jsonb_build_object('Content-Type','application/json','Authorization','Bearer '||
      (select decrypted_secret from vault.decrypted_secrets where name=%L)),body := '{}'::jsonb);$command$,
    url_secret_name,key_secret_name);
  execute 'select cron.unschedule(jobid) from cron.job where jobname=$1' using 'aldodsack-sync-scheduler';
  execute 'select cron.schedule($1,$2,$3)' using 'aldodsack-sync-scheduler','* * * * *',command;
  return true;
end $$;

do $$begin
  if exists(select from pg_available_extensions where name='pg_cron') then execute 'create extension if not exists pg_cron';end if;
  if exists(select from pg_available_extensions where name='pg_net') then execute 'create extension if not exists pg_net';end if;
  if exists(select from pg_available_extensions where name='supabase_vault') then execute 'create extension if not exists supabase_vault';end if;
  perform sync_private.install_sync_scheduler('project_url','sync_scheduler_key');
end $$;

revoke all on function sync_private.guard_sync_stock_write(uuid,integer,text,text,bigint),
  sync_private.install_sync_scheduler(text,text) from public,anon,authenticated,service_role;
grant usage on schema sync_private to service_role;
grant execute on function sync_private.guard_sync_stock_write(uuid,integer,text,text,bigint) to service_role;
