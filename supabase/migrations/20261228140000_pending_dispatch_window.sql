-- A known deadline always takes precedence over the sale date. Only recent sales
-- with no deadline may enter the SLA lookup. Never substitute a guessed deadline.
create function ml_private.pending_dispatch(deadline timestamptz, received timestamptz,
 shipment text, substatus text, logistics text, remote_status text)
returns boolean language sql stable set search_path='' as $$
 select logistics is distinct from 'fulfillment'
   and remote_status is distinct from 'cancelled'
   and coalesce(shipment,'') not in ('cancelled','shipped','delivered','returned','not_delivered')
   and coalesce(substatus,'') not in ('in_warehouse','in_hub','picked_up','dropped_off')
   and (coalesce(deadline,received) at time zone 'America/Sao_Paulo')::date
     between (now() at time zone 'America/Sao_Paulo')::date-1
         and (now() at time zone 'America/Sao_Paulo')::date+6
$$;
revoke all on function ml_private.pending_dispatch(timestamptz,timestamptz,text,text,text,text)
 from public,anon,authenticated,service_role;

create or replace function public.fiscal_queue(org_id uuid,result_offset integer default 0,result_limit integer default 500,
 result_after text default null)
returns table(id uuid,external_order_id text,marketplace_account_id uuid,channel text,status text,created_at timestamptz,
 customer_name text,currency text,total_minor bigint,source text,pack_id text,dispatch_at timestamptz,
 label_available_at timestamptz,shipment_status text,shipment_substatus text,logistic_type text,
 agenda_checked_at timestamptz,sla_checked_at timestamptz,remote_order_status text,shipment_id text,queue_cursor text)
language plpgsql stable security definer set search_path='' as $$begin
 if not public.has_permission('orders','read',org_id) then
   raise exception 'Sem permissão para consultar pedidos' using errcode='42501';
 end if;
 if result_offset is null or result_offset < 0 or result_limit is null or result_limit not between 1 and 500 then
   raise exception 'Paginação inválida' using errcode='22023';
 end if;
 return query
 with sales as materialized (
   select s.account,s.id,s.updated,s.payload->>'status' state,s.payload->>'pack' pack,
     s.payload->>'shipmentId' shipment,s.payload->>'currency' currency,(s.payload->>'totalMinor')::bigint total
   from ml_private.fiscal_sales s where s.org=org_id
 ), candidates as (
   select o.id,o.external_order_id,o.marketplace_account_id,o.channel,
     case when s.state='cancelled' then 'cancelled' else o.status::text end state,o.created_at,
     c.name::text customer_name,o.currency,o.total_minor,'order'::text source,s.pack,s.shipment
   from public.orders o left join public.customers c on(c.organization_id,c.id)=(o.organization_id,o.customer_id)
     left join sales s on(s.account,s.id)=(o.marketplace_account_id,o.external_order_id)
   where o.organization_id=org_id and o.channel='ML' and o.status='paid'
     and s.state is distinct from 'cancelled'
   union all
   select ml_private.fiscal_snapshot_id(org_id,s.account,s.id),s.id,s.account,'ML'::text,s.state,s.updated,
     null::text,s.currency,s.total,'snapshot'::text,s.pack,s.shipment
   from sales s where s.state='paid' and s.id ~ '^[1-9][0-9]*$'
     and not exists(select 1 from public.orders o
       where o.organization_id=org_id and o.channel='ML' and o.external_order_id=s.id)
 ), ordered as (
   select q.*, q.external_order_id||':'||coalesce(q.marketplace_account_id::text,'') position_key
   from candidates q
 )
 select q.id,q.external_order_id,q.marketplace_account_id,q.channel,q.state,q.created_at,
   q.customer_name,q.currency,q.total_minor,q.source,q.pack,
   coalesce(a.dispatch_at,sa.dispatch_at),coalesce(a.label_available_at,sa.label_available_at),
   coalesce(a.shipment_status,sa.shipment_status),coalesce(a.shipment_substatus,sa.shipment_substatus),
   coalesce(a.logistic_type,sa.logistic_type),coalesce(a.checked_at,sa.checked_at),
   coalesce(a.sla_checked_at,sa.sla_checked_at),coalesce(a.remote_order_status,sa.remote_order_status),
   coalesce(q.shipment,a.shipment_id,sa.shipment_id),q.position_key
 from ordered q
 left join ml_private.fiscal_agenda a on q.source='order' and (a.org,a.order_id)=(org_id,q.id)
 left join ml_private.fiscal_snapshot_agenda sa on q.source='snapshot' and
   (sa.org,sa.account,sa.external_order_id)=(org_id,q.marketplace_account_id,q.external_order_id)
 where (result_after is null or result_after='' or q.position_key < result_after)
   -- The offset-only API is also used by historical reports. Restrict the dispatch cursor before LIMIT.
   and (result_after is null or ml_private.pending_dispatch(
     coalesce(a.dispatch_at,sa.dispatch_at),q.created_at,coalesce(a.shipment_status,sa.shipment_status),
     coalesce(a.shipment_substatus,sa.shipment_substatus),coalesce(a.logistic_type,sa.logistic_type),
     coalesce(a.remote_order_status,sa.remote_order_status)))
 order by q.position_key desc limit result_limit offset result_offset;
end $$;
revoke all on function public.fiscal_queue(uuid,integer,integer,text) from public,anon,authenticated,service_role;
grant execute on function public.fiscal_queue(uuid,integer,integer,text) to authenticated;

create or replace function public.fiscal_queue_coverage(org_id uuid)
returns table(missing_paid bigint,insufficient_stock bigint,unmapped_line bigint)
language plpgsql stable security definer set search_path='' as $$begin
  if not public.has_permission('orders','read',org_id) then
    raise exception 'Sem permissão para consultar pedidos' using errcode='42501';
  end if;
  return query
    select count(*)::bigint,
      count(*) filter (where r.provider_status='insufficient_stock')::bigint,
      count(*) filter (where r.provider_status='unmapped_line')::bigint
    from ml_private.fiscal_sales s
    left join ml_private.fiscal_snapshot_agenda a
      on (a.org,a.account,a.external_order_id)=(s.org,s.account,s.id)
    left join lateral (
      select review.provider_status from public.marketplace_reviews review
      where (review.organization_id,review.channel,review.account_id,review.kind,review.external_id)=
        (s.org,'ML',s.account,'order',s.id)
        and review.status='open'
      order by review.created_at desc limit 1
    ) r on true
    where s.org=org_id and s.payload->>'status'='paid'
      and ml_private.pending_dispatch(a.dispatch_at,s.updated,a.shipment_status,
        a.shipment_substatus,a.logistic_type,a.remote_order_status)
      and not exists (
        select 1 from public.orders o
        where o.organization_id=s.org and o.channel='ML' and o.external_order_id=s.id
      );
end $$;
revoke all on function public.fiscal_queue_coverage(uuid) from public,anon,authenticated,service_role;
grant execute on function public.fiscal_queue_coverage(uuid) to authenticated;
