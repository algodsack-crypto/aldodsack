create index fiscal_agenda_org_dispatch on ml_private.fiscal_agenda(org,dispatch_at);
create index fiscal_snapshot_agenda_org_dispatch on ml_private.fiscal_snapshot_agenda(org,dispatch_at);
create index fiscal_recent_sales on ml_private.snapshots(org,updated)
  where kind in ('order','fiscal_order');

-- Drive both reads from indexed deadlines. Only the queue also discovers recent
-- sales without a deadline, including sales with no agenda row yet.
create function ml_private.fiscal_day_entries(org_id uuid,dispatch_day date,include_undated boolean)
returns table(order_id uuid,account uuid,external_id text,state text,received timestamptz,
  customer_id uuid,currency text,total_minor text,pack text,shipment text,agenda_shipment text,
  dispatch_at timestamptz,label_available_at timestamptz,shipment_status text,shipment_substatus text,
  logistic_type text,checked_at timestamptz,sla_checked_at timestamptz,remote_order_status text)
language sql stable set search_path='' as $$
  with bounds as (
    select dispatch_day::timestamp at time zone 'America/Sao_Paulo' lo,
      (dispatch_day+1)::timestamp at time zone 'America/Sao_Paulo' hi,
      (now() at time zone 'America/Sao_Paulo')::date today
  ), order_keys as (
    select a.order_id from ml_private.fiscal_agenda a cross join bounds b
    where a.org=org_id and a.dispatch_at>=b.lo and a.dispatch_at<b.hi
    union all
    select o.id from public.orders o cross join bounds b
    left join ml_private.fiscal_agenda a on (a.org,a.order_id)=(o.organization_id,o.id)
    where include_undated and o.organization_id=org_id and o.channel='ML' and o.status='paid'
      and a.dispatch_at is null
      and o.created_at>=(b.today-1)::timestamp at time zone 'America/Sao_Paulo'
      and o.created_at<(b.today+7)::timestamp at time zone 'America/Sao_Paulo'
  ), snapshot_keys as (
    select a.account,a.external_order_id from ml_private.fiscal_snapshot_agenda a cross join bounds b
    where a.org=org_id and a.dispatch_at>=b.lo and a.dispatch_at<b.hi
    union all
    select distinct s.account,s.id from ml_private.snapshots s cross join bounds b
    left join ml_private.fiscal_snapshot_agenda a on (a.org,a.account,a.external_order_id)=(s.org,s.account,s.id)
    where include_undated and s.org=org_id and s.kind in ('order','fiscal_order')
      and a.dispatch_at is null
      and s.updated>=(b.today-1)::timestamp at time zone 'America/Sao_Paulo'
      and s.updated<(b.today+7)::timestamp at time zone 'America/Sao_Paulo'
  ), candidates as (
    select o.id order_id,o.marketplace_account_id account,o.external_order_id external_id,
      o.status::text state,o.created_at,o.customer_id,o.currency,o.total_minor,
      a.shipment_id,a.dispatch_at,a.label_available_at,a.shipment_status,a.shipment_substatus,
      a.logistic_type,a.checked_at,a.sla_checked_at,a.remote_order_status
    from order_keys k join public.orders o on (o.organization_id,o.id)=(org_id,k.order_id)
    left join ml_private.fiscal_agenda a on (a.org,a.order_id)=(org_id,k.order_id)
    where o.channel='ML' and o.status in ('paid','shipped')
    union all
    select null,k.account,k.external_order_id,null,null,null,null,null,
      a.shipment_id,a.dispatch_at,a.label_available_at,a.shipment_status,a.shipment_substatus,
      a.logistic_type,a.checked_at,a.sla_checked_at,a.remote_order_status
    from snapshot_keys k
    left join ml_private.fiscal_snapshot_agenda a on (a.org,a.account,a.external_order_id)=
      (org_id,k.account,k.external_order_id)
    where not exists(select from public.orders o
      where (o.organization_id,o.channel,o.external_order_id)=(org_id,'ML',k.external_order_id))
  )
  select q.order_id,q.account,q.external_id,coalesce(q.state,s.payload->>'status'),
    coalesce(q.created_at,s.updated),q.customer_id,
    coalesce(q.currency,s.payload->>'currency'),coalesce(q.total_minor::text,s.payload->>'totalMinor'),
    s.payload->>'pack',s.payload->>'shipmentId',q.shipment_id,q.dispatch_at,q.label_available_at,
    q.shipment_status,q.shipment_substatus,q.logistic_type,q.checked_at,q.sla_checked_at,q.remote_order_status
  from candidates q
  left join lateral (
    select f.updated,f.payload from ml_private.fiscal_sales f
    where (f.org,f.account,f.id)=(org_id,q.account,q.external_id) limit 1
  ) s on true
  where s.payload->>'status' is distinct from 'cancelled'
$$;
revoke all on function ml_private.fiscal_day_entries(uuid,date,boolean) from public,anon,authenticated,service_role;

create function public.fiscal_day_queue(org_id uuid,dispatch_day date,result_after text default '',
  result_limit integer default 500,result_offset integer default 0)
returns table(id uuid,external_order_id text,marketplace_account_id uuid,channel text,status text,created_at timestamptz,
 customer_name text,currency text,total_minor bigint,source text,pack_id text,dispatch_at timestamptz,
 label_available_at timestamptz,shipment_status text,shipment_substatus text,logistic_type text,
 agenda_checked_at timestamptz,sla_checked_at timestamptz,remote_order_status text,shipment_id text,queue_cursor text)
language plpgsql stable security definer set search_path='' as $$
declare today date := (now() at time zone 'America/Sao_Paulo')::date;
begin
  if not public.has_permission('orders','read',org_id) then
    raise exception 'Sem permissão para consultar pedidos' using errcode='42501';
  end if;
  if dispatch_day is null or dispatch_day not between today-1 and today+6 then
    raise exception 'Dia de despacho inválido' using errcode='22023';
  end if;
  if result_offset is null or result_offset<0 or result_limit is null or result_limit not between 1 and 500 then
    raise exception 'Paginação inválida' using errcode='22023';
  end if;

  return query
  with pending as (
    select e.*,e.external_id||':'||coalesce(e.account::text,'') position_key
    from ml_private.fiscal_day_entries(org_id,dispatch_day,true) e
    where e.state='paid' and (e.order_id is not null or e.external_id ~ '^[1-9][0-9]*$')
      and ml_private.pending_dispatch(e.dispatch_at,e.received,e.shipment_status,e.shipment_substatus,
        e.logistic_type,e.remote_order_status)
  )
  select coalesce(q.order_id,ml_private.fiscal_snapshot_id(org_id,q.account,q.external_id)),
    q.external_id,q.account,'ML'::text,q.state,q.received,c.name::text,q.currency,q.total_minor::bigint,
    case when q.order_id is null then 'snapshot' else 'order' end,q.pack,q.dispatch_at,
    q.label_available_at,q.shipment_status,q.shipment_substatus,q.logistic_type,q.checked_at,
    q.sla_checked_at,q.remote_order_status,coalesce(q.shipment,q.agenda_shipment),q.position_key
  from pending q
  left join public.customers c on (c.organization_id,c.id)=(org_id,q.customer_id)
  where coalesce(result_after,'')='' or q.position_key<result_after
  order by q.position_key desc limit result_limit offset result_offset;
end $$;
revoke all on function public.fiscal_day_queue(uuid,date,text,integer,integer) from public,anon,authenticated,service_role;
grant execute on function public.fiscal_day_queue(uuid,date,text,integer,integer) to authenticated;

create function public.fiscal_day_summary(org_id uuid,dispatch_day date)
returns table(missing_paid bigint,insufficient_stock bigint,unmapped_line bigint,dispatched bigint)
language plpgsql stable security definer set search_path='' as $$
declare today date := (now() at time zone 'America/Sao_Paulo')::date;
begin
  if not public.has_permission('orders','read',org_id) then
    raise exception 'Sem permissão para consultar pedidos' using errcode='42501';
  end if;
  if dispatch_day is null or dispatch_day not between today-1 and today+6 then
    raise exception 'Dia de despacho inválido' using errcode='22023';
  end if;

  return query
  with entries as (
    select e.*,e.order_id is null and e.state='paid' and ml_private.pending_dispatch(
      e.dispatch_at,e.received,e.shipment_status,e.shipment_substatus,e.logistic_type,e.remote_order_status) missing
    from ml_private.fiscal_day_entries(org_id,dispatch_day,false) e
  )
  select count(*) filter (where e.missing),
    count(*) filter (where r.provider_status='insufficient_stock'),
    count(*) filter (where r.provider_status='unmapped_line'),
    count(distinct (e.account,coalesce('shipment:'||coalesce(nullif(e.shipment,''),nullif(e.agenda_shipment,'')),
      'pack:'||nullif(e.pack,''),'order:'||e.external_id))) filter (
      where (e.order_id is not null or (e.state in ('paid','shipped','delivered') and e.external_id ~ '^[1-9][0-9]*$'))
        and e.remote_order_status is distinct from 'cancelled'
        and e.logistic_type is distinct from 'fulfillment'
        and e.shipment_substatus is distinct from 'in_warehouse'
        and e.shipment_status is distinct from 'cancelled'
        and (e.shipment_status in ('shipped','delivered','returned','not_delivered')
          or e.shipment_substatus in ('dropped_off','in_hub','picked_up')))
  from entries e
  left join lateral (
    select review.provider_status from public.marketplace_reviews review
    where e.missing and (review.organization_id,review.channel,review.account_id,review.kind,review.external_id)=
      (org_id,'ML',e.account,'order',e.external_id) and review.status='open'
    order by review.created_at desc limit 1
  ) r on true;
end $$;
revoke all on function public.fiscal_day_summary(uuid,date) from public,anon,authenticated,service_role;
grant execute on function public.fiscal_day_summary(uuid,date) to authenticated;
