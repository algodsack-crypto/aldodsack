create function public.schedule_marketplace_catalog_scans(
  minimum_age_minutes integer default 15,
  "limit" integer default 100
)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  queued bigint;
begin
  if minimum_age_minutes is null or minimum_age_minutes not between 5 and 1440
    or $2 is null or $2 not between 1 and 100 then
    raise exception 'Parâmetros de varredura de catálogo inválidos' using errcode = '22023';
  end if;

  with eligible as (
    select account.organization_id, account.id as account_id
    from public.marketplace_accounts account
    where account.channel = 'ML'
      and account.status = 'connected'
      and account.capabilities ? 'catalog.read'
      and not exists (
        select 1
        from public.webhook_inbox inbox
        left join public.sync_jobs job on job.event_id = inbox.id
        where (inbox.organization_id, inbox.channel, inbox.account_id) =
              (account.organization_id, account.channel, account.id)
          and inbox.event_key like '["catalog",%'
          and (
            job.status in ('queued', 'running')
            or inbox.received_at >= clock_timestamp() - make_interval(mins => minimum_age_minutes)
          )
      )
    order by account.organization_id, account.id
    limit $2
  ), received as (
    insert into public.webhook_inbox (organization_id, channel, account_id, event_key)
    select organization_id, 'ML', account_id,
      jsonb_build_array(
        'catalog',
        'scheduled',
        floor(extract(epoch from clock_timestamp()) / (minimum_age_minutes * 60))::bigint
      )::text
    from eligible
    on conflict (organization_id, channel, account_id, event_key) do nothing
    returning id
  ), queued_jobs as (
    insert into public.sync_jobs (event_id)
    select id from received
    on conflict (event_id) do nothing
    returning id
  ), audited as (
    insert into public.integration_audit (job_id, action)
    select id, 'queued' from queued_jobs
  )
  select count(*) into queued from queued_jobs;

  return queued;
end
$$;

revoke all on function public.schedule_marketplace_catalog_scans(integer, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.schedule_marketplace_catalog_scans(integer, integer)
  to service_role;
