-- Canonical production migration version.
create or replace function sync_private.scope_inbox_job()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.event_id is not null then
    select e.organization_id, e.channel, e.account_id
      into new.organization_id, new.channel, new.account_id
    from public.webhook_inbox e
    where e.id = new.event_id;
  end if;
  return new;
end
$$;

update public.sync_jobs j
set organization_id = e.organization_id,
    channel = e.channel,
    account_id = e.account_id,
    updated_at = greatest(j.updated_at, clock_timestamp())
from public.webhook_inbox e
where j.event_id = e.id
  and (j.organization_id, j.channel, j.account_id)
      is distinct from (e.organization_id, e.channel, e.account_id);
