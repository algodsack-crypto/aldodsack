-- Keep sales discovered by the fiscal screen separate from the operational import
-- watermark. A subsequent webhook must still be able to integrate stock and payments.
alter table ml_private.fiscal_snapshot_agenda drop constraint fiscal_snapshot_agenda_kind_check,
  add constraint fiscal_snapshot_agenda_kind_check check(kind in ('order','fiscal_order'));

create view ml_private.fiscal_sales with (security_invoker=true) as
  select distinct on (org,account,id) org,account,id,kind,updated,payload
  from ml_private.snapshots where kind in ('order','fiscal_order')
  order by org,account,id,updated desc,(kind='order') desc;
revoke all on ml_private.fiscal_sales from public,anon,authenticated,service_role;

-- Legacy clients keep their paid-only offset query. New clients use a stable
-- marketplace identity, independent of mutable timestamps and ERP integration.
drop function public.fiscal_queue(uuid,integer,integer);
create function public.fiscal_queue(org_id uuid,result_offset integer default 0,result_limit integer default 500,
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
   where o.organization_id=org_id and o.channel='ML' and o.status in ('paid','cancelled')
   union all
   select ml_private.fiscal_snapshot_id(org_id,s.account,s.id),s.id,s.account,'ML'::text,s.state,s.updated,
     null::text,s.currency,s.total,'snapshot'::text,s.pack,s.shipment
   from sales s where s.state in ('paid','cancelled') and s.id ~ '^[1-9][0-9]*$'
     and not exists(select 1 from public.orders o
       where o.organization_id=org_id and o.channel='ML' and o.external_order_id=s.id)
 ), ordered as (
   select q.*, q.external_order_id||':'||coalesce(q.marketplace_account_id::text,'') position_key
   from candidates q where result_after is not null or q.state='paid'
 ), page as (
   select r.* from ordered r where result_after is null or r.position_key < result_after or result_after=''
   order by r.position_key desc limit result_limit offset result_offset
 )
 select q.id,q.external_order_id,q.marketplace_account_id,q.channel,q.state,q.created_at,
   q.customer_name,q.currency,q.total_minor,q.source,q.pack,
   coalesce(a.dispatch_at,sa.dispatch_at),coalesce(a.label_available_at,sa.label_available_at),
   coalesce(a.shipment_status,sa.shipment_status),coalesce(a.shipment_substatus,sa.shipment_substatus),
   coalesce(a.logistic_type,sa.logistic_type),coalesce(a.checked_at,sa.checked_at),
   coalesce(a.sla_checked_at,sa.sla_checked_at),coalesce(a.remote_order_status,sa.remote_order_status),
   coalesce(q.shipment,a.shipment_id,sa.shipment_id),q.position_key
 from page q
 left join ml_private.fiscal_agenda a on q.source='order' and (a.org,a.order_id)=(org_id,q.id)
 left join ml_private.fiscal_snapshot_agenda sa on q.source='snapshot' and
   (sa.org,sa.account,sa.external_order_id)=(org_id,q.marketplace_account_id,q.external_order_id)
 order by q.position_key desc;
end $$;
revoke all on function public.fiscal_queue(uuid,integer,integer,text) from public,anon,authenticated,service_role;
grant execute on function public.fiscal_queue(uuid,integer,integer,text) to authenticated;
