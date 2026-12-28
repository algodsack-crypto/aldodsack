create function public.fiscal_dispatched_counts(org_id uuid)
returns table(dispatch_day date,dispatched bigint)
language plpgsql stable security definer set search_path='' as $$
declare
  today date := (now() at time zone 'America/Sao_Paulo')::date;
begin
  if not public.has_permission('orders','read',org_id) then
    raise exception 'Sem permissão para consultar pedidos' using errcode='42501';
  end if;

  return query
  -- Match fiscal_queue's source precedence without its pending filter or page limit.
  with sales as materialized (
    select s.account,s.id,s.payload->>'status' state,s.payload->>'shipmentId' shipment,
      s.payload->>'pack' pack
    from ml_private.fiscal_sales s where s.org=org_id
  ), agendas as (
    select o.marketplace_account_id account,o.external_order_id,
      coalesce(nullif(s.shipment,''),a.shipment_id) shipment,s.pack,
      a.dispatch_at,a.shipment_status,a.shipment_substatus,a.logistic_type,a.remote_order_status
    from public.orders o
    join ml_private.fiscal_agenda a on (a.org,a.order_id)=(o.organization_id,o.id)
    left join sales s on (s.account,s.id)=(o.marketplace_account_id,o.external_order_id)
    where o.organization_id=org_id and o.channel='ML' and o.status in ('paid','shipped')
      and s.state is distinct from 'cancelled'
    union all
    select s.account,s.id,coalesce(nullif(s.shipment,''),a.shipment_id),s.pack,
      a.dispatch_at,a.shipment_status,a.shipment_substatus,a.logistic_type,a.remote_order_status
    from sales s
    join ml_private.fiscal_snapshot_agenda a on (a.org,a.account,a.external_order_id)=(org_id,s.account,s.id)
    where s.state in ('paid','shipped','delivered') and s.id ~ '^[1-9][0-9]*$'
      and not exists(select from public.orders o
        where o.organization_id=org_id and o.channel='ML' and o.external_order_id=s.id)
  )
  select (a.dispatch_at at time zone 'America/Sao_Paulo')::date,
    count(distinct (a.account,coalesce('shipment:'||nullif(a.shipment,''),
      'pack:'||nullif(a.pack,''),'order:'||a.external_order_id)))
  from agendas a
  where (a.dispatch_at at time zone 'America/Sao_Paulo')::date between today-1 and today+6
    and a.remote_order_status is distinct from 'cancelled'
    and a.logistic_type is distinct from 'fulfillment'
    and a.shipment_substatus is distinct from 'in_warehouse'
    and a.shipment_status is distinct from 'cancelled'
    and (a.shipment_status in ('shipped','delivered','returned','not_delivered')
      or a.shipment_substatus in ('dropped_off','in_hub','picked_up'))
  group by 1 order by 1;
end $$;
revoke all on function public.fiscal_dispatched_counts(uuid) from public,anon,authenticated,service_role;
grant execute on function public.fiscal_dispatched_counts(uuid) to authenticated;
