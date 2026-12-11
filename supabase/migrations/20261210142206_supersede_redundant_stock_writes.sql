-- Canonical production migration version.
create or replace function sync_private.supersede_redundant_stock_writes()
returns trigger language plpgsql set search_path='' as $$
begin
  if new.status='confirmed' and new.job_kind='stock_write' then
    update public.sync_jobs pending set status='superseded',worker_id=null,lease_expires_at=null,
      last_error_code=null,last_error_message='Substituída por sincronização idêntica já confirmada.',
      updated_at=clock_timestamp()
    where pending.id<>new.id and pending.status='pending' and pending.job_kind='stock_write'
      and(pending.organization_id,pending.channel,pending.account_id,pending.external_listing_id,
        pending.external_variation_id,pending.variation_id)=
        (new.organization_id,new.channel,new.account_id,new.external_listing_id,
          new.external_variation_id,new.variation_id)
      and pending.source_version<=new.source_version
      and pending.desired_quantity=new.desired_quantity;
  end if;
  return new;
end $$;

drop trigger if exists supersede_redundant_stock_writes on public.sync_jobs;
create trigger supersede_redundant_stock_writes
after update of status on public.sync_jobs
for each row when(old.status is distinct from new.status and new.status='confirmed')
execute function sync_private.supersede_redundant_stock_writes();

update public.sync_jobs pending set status='superseded',worker_id=null,lease_expires_at=null,
  last_error_code=null,last_error_message='Substituída por sincronização idêntica já confirmada.',
  updated_at=clock_timestamp()
where pending.status='pending' and pending.job_kind='stock_write' and exists(
  select from public.sync_jobs confirmed
  where confirmed.id<>pending.id and confirmed.status='confirmed' and confirmed.job_kind='stock_write'
    and(confirmed.organization_id,confirmed.channel,confirmed.account_id,confirmed.external_listing_id,
      confirmed.external_variation_id,confirmed.variation_id)=
      (pending.organization_id,pending.channel,pending.account_id,pending.external_listing_id,
        pending.external_variation_id,pending.variation_id)
    and confirmed.source_version>=pending.source_version
    and confirmed.desired_quantity=pending.desired_quantity
);
