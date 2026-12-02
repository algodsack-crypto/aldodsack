-- Expose the effective channel without granting authenticated clients access to the inbox.
create function public.ai_read_sync_jobs(org_id uuid, channel_filter text default null,
  page_limit integer default 20, page_offset integer default 0)
returns table(organization_id uuid, id uuid, channel text, job_kind text, status text,
  attempt integer, available_at timestamptz, updated_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
begin
  if public.has_permission('ai','operate',org_id) is not true
    or public.has_permission('sync','read',org_id) is not true then
    raise insufficient_privilege;
  end if;
  if page_limit is null or page_limit not between 1 and 51
    or page_offset is null or page_offset not between 0 and 5000
    or (channel_filter is not null and channel_filter not in ('ML','Shopee')) then
    raise invalid_parameter_value;
  end if;
  return query
    select j.organization_id, j.id, coalesce(j.channel,e.channel), j.job_kind, j.status,
      j.attempt, j.available_at, j.updated_at
    from public.sync_jobs j
    left join public.webhook_inbox e on e.id=j.event_id and e.organization_id=j.organization_id
    where j.organization_id=org_id
      and (channel_filter is null or coalesce(j.channel,e.channel)=channel_filter)
    order by j.updated_at desc,j.id limit page_limit offset page_offset;
end $$;

revoke all on function public.ai_read_sync_jobs(uuid,text,integer,integer) from public,anon,authenticated,service_role;
grant execute on function public.ai_read_sync_jobs(uuid,text,integer,integer) to authenticated;
