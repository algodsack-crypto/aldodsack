create or replace function public.finish_sync_reconciliation_job(job_id uuid,generation integer,worker text,outcome text,
  error_code text,error_message text,retry_after_seconds integer,provider_version text,observed_quantity integer)
returns boolean language plpgsql security definer set search_path='' as $$
declare current_job public.sync_jobs;final_status text;delay_seconds integer;latest_version bigint;
begin
  if outcome not in('confirmed','retry','dead_letter','conflict') then raise exception 'Resultado inválido' using errcode='22023';end if;
  select * into current_job from public.sync_jobs j where j.id=$1 for update;
  if current_job.id is null or current_job.status not in('leased','processing') or current_job.attempt<>generation
    or current_job.worker_id<>worker or current_job.lease_expires_at<=clock_timestamp() then return false;end if;
  if outcome in('confirmed','conflict') then
    perform pg_advisory_xact_lock(3102,hashtext(current_job.organization_id::text||current_job.variation_id::text));
    select o.version into latest_version from public.inventory_outbox o where o.organization_id=current_job.organization_id
      and(o.payload->>'variation_id')::uuid=current_job.variation_id order by o.version desc limit 1;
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
    worker_id=null,lease_expires_at=null,
    last_error_code=case when final_status='confirmed' then null else error_code end,
    last_error_message=case when final_status='confirmed' then null else sync_private.sanitize(error_message) end,
    provider_version=$8,observed_quantity=$9,confirmed_at=case when final_status='confirmed' then clock_timestamp() else confirmed_at end,
    retention_until=case when final_status in('dead_letter','conflict') then clock_timestamp()+interval '365 days' else retention_until end,
    updated_at=clock_timestamp() where id=$1;
  update public.sync_job_attempts a set ended_at=clock_timestamp(),outcome=final_status,
    error_code=case when final_status='confirmed' then null else $5 end,
    sanitized_message=case when final_status='confirmed' then null else sync_private.sanitize($6) end
    where a.job_id=$1 and a.attempt=$2;
  if final_status='conflict' then
    insert into public.sync_conflicts(organization_id,job_id,channel,account_id,external_listing_id,
      external_variation_id,variation_id,source_version,central_quantity,external_quantity,external_version)
    values(current_job.organization_id,current_job.id,current_job.channel,current_job.account_id,
      current_job.external_listing_id,current_job.external_variation_id,current_job.variation_id,
      current_job.source_version,current_job.desired_quantity,coalesce($9,current_job.desired_quantity),$8)
    on conflict do nothing;
  elsif final_status='confirmed' then
    update public.sync_conflicts c set status='resolved',resolution='central',resolved_at=clock_timestamp()
      where c.organization_id=current_job.organization_id and c.status='open'
        and(c.channel,c.account_id,c.external_listing_id,c.external_variation_id,c.variation_id)=
          (current_job.channel,current_job.account_id,current_job.external_listing_id,current_job.external_variation_id,current_job.variation_id)
        and c.central_quantity=current_job.desired_quantity;
    update public.sync_jobs j set status='superseded',last_error_code=null,
      last_error_message='Resolvida por sincronização posterior.',updated_at=clock_timestamp()
      where j.id<>current_job.id and j.status in('dead_letter','conflict')
        and(j.organization_id,j.channel,j.account_id,j.external_listing_id,j.external_variation_id,j.variation_id)=
          (current_job.organization_id,current_job.channel,current_job.account_id,current_job.external_listing_id,
           current_job.external_variation_id,current_job.variation_id);
  end if;
  return true;
end $$;

update public.sync_jobs set last_error_code=null,last_error_message=null
where status='confirmed' and(last_error_code is not null or last_error_message is not null);

update public.sync_jobs failed set status='superseded',last_error_code=null,
  last_error_message='Resolvida por sincronização posterior.',updated_at=clock_timestamp()
where failed.status in('dead_letter','conflict') and exists(
  select from public.sync_jobs confirmed where confirmed.status='confirmed'
    and(confirmed.organization_id,confirmed.channel,confirmed.account_id,confirmed.external_listing_id,
        confirmed.external_variation_id,confirmed.variation_id)=
       (failed.organization_id,failed.channel,failed.account_id,failed.external_listing_id,
        failed.external_variation_id,failed.variation_id)
    and confirmed.updated_at>failed.updated_at
);

update public.sync_jobs set status='superseded',last_error_code=null,
  last_error_message='Estoque Full permanece sob controle do Mercado Livre.',updated_at=clock_timestamp()
where status='dead_letter' and last_error_code='unsupported_stock';
