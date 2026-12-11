-- Canonical production migration version.
create or replace function sync_private.enqueue_latest_stock_write(
  source_job public.sync_jobs,
  generation integer,
  reason text
)
returns uuid language plpgsql set search_path='' as $$
declare
  latest public.inventory_outbox;
  quantity integer;
  queued uuid;
  key text;
begin
  select * into latest
  from public.inventory_outbox outbox
  where outbox.organization_id=source_job.organization_id
    and(outbox.payload->>'variation_id')::uuid=source_job.variation_id
  order by outbox.version desc
  limit 1;

  if latest.version is null then return null; end if;
  quantity:=sync_private.job_stock_quantity(source_job);

  select job.id into queued
  from public.sync_jobs job
  where job.organization_id=source_job.organization_id
    and job.channel=source_job.channel
    and job.account_id=source_job.account_id
    and job.external_listing_id=source_job.external_listing_id
    and job.external_variation_id=source_job.external_variation_id
    and job.variation_id=source_job.variation_id
    and job.job_kind='stock_write'
    and job.source_version=latest.version
    and job.desired_quantity=quantity
    and job.status in('pending','leased','processing','confirmed')
  order by case job.status
    when 'confirmed' then 0
    when 'processing' then 1
    when 'leased' then 2
    else 3
  end,job.priority desc,job.created_at
  limit 1;

  if queued is not null then return queued; end if;

  key:=concat('compensate:',source_job.id,':',generation,':',latest.version,':',reason);
  insert into public.sync_jobs(
    organization_id,job_kind,channel,account_id,external_listing_id,
    external_variation_id,variation_id,source_outbox_version,source_version,
    desired_quantity,payload,idempotency_key,status,available_at,priority
  ) values(
    source_job.organization_id,'stock_write',source_job.channel,source_job.account_id,
    source_job.external_listing_id,source_job.external_variation_id,source_job.variation_id,
    latest.version,latest.version,quantity,
    jsonb_build_object('source_created_at',latest.created_at,'compensates_job',source_job.id),
    key,'pending',clock_timestamp(),1000
  )
  on conflict(idempotency_key) where idempotency_key is not null do update set
    desired_quantity=excluded.desired_quantity,
    source_outbox_version=excluded.source_outbox_version,
    source_version=excluded.source_version,
    payload=excluded.payload,
    priority=greatest(public.sync_jobs.priority,1000),
    available_at=clock_timestamp(),
    status=case when public.sync_jobs.status in('leased','processing')
      then public.sync_jobs.status else 'pending' end,
    updated_at=clock_timestamp()
  returning id into queued;

  return queued;
end $$;

create or replace function sync_private.defer_nonwritable_listing_stock_job()
returns trigger language plpgsql set search_path='' as $$
declare listing_status text;
begin
  if new.status<>'pending' or new.job_kind not in('stock_write','reconcile') then
    return new;
  end if;

  select listing.status into listing_status
  from public.listings listing
  where listing.organization_id=new.organization_id
    and listing.channel=new.channel
    and listing.account_id=new.account_id
    and listing.external_listing_id=new.external_listing_id;

  if listing_status is not null and listing_status not in('active','paused') then
    new.status:='superseded';
    new.worker_id:=null;
    new.lease_expires_at:=null;
    new.last_error_code:='listing_not_writable';
    new.last_error_message:='Aguardando o anúncio ficar ativo para sincronizar o estoque.';
    new.updated_at:=clock_timestamp();
  end if;

  return new;
end $$;

drop trigger if exists defer_nonwritable_listing_stock_job on public.sync_jobs;
create trigger defer_nonwritable_listing_stock_job
before insert or update of status on public.sync_jobs
for each row
execute function sync_private.defer_nonwritable_listing_stock_job();

with duplicates as(
  select job.id,row_number() over(
    partition by job.organization_id,job.channel,job.account_id,
      job.external_listing_id,job.external_variation_id,job.variation_id,
      job.source_version,job.desired_quantity
    order by job.priority desc,job.created_at,job.id
  ) as position
  from public.sync_jobs job
  where job.status='pending' and job.job_kind='stock_write'
)
update public.sync_jobs job
set status='superseded',worker_id=null,lease_expires_at=null,
  last_error_code=null,
  last_error_message='Substituída por sincronização idêntica já existente.',
  updated_at=clock_timestamp()
from duplicates
where duplicates.id=job.id and duplicates.position>1;

update public.sync_jobs job
set status='superseded',worker_id=null,lease_expires_at=null,
  last_error_code='listing_not_writable',
  last_error_message='Aguardando o anúncio ficar ativo para sincronizar o estoque.',
  updated_at=clock_timestamp()
from public.listings listing
where job.status in('pending','dead_letter','conflict')
  and job.job_kind in('stock_write','reconcile')
  and listing.organization_id=job.organization_id
  and listing.channel=job.channel
  and listing.account_id=job.account_id
  and listing.external_listing_id=job.external_listing_id
  and listing.status not in('active','paused');
