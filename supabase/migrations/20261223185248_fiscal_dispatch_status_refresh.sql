-- Keep the marketplace cancellation state with the shipment state between refreshes.
alter table ml_private.fiscal_agenda add column remote_order_status text;
alter table ml_private.fiscal_snapshot_agenda add column remote_order_status text;

drop function public.fiscal_queue(uuid,integer,integer);
create function public.fiscal_queue(org_id uuid,result_offset integer default 0,result_limit integer default 500)
returns table(id uuid,external_order_id text,marketplace_account_id uuid,channel text,status text,created_at timestamptz,
 customer_name text,currency text,total_minor bigint,source text,pack_id text,dispatch_at timestamptz,
 label_available_at timestamptz,shipment_status text,shipment_substatus text,logistic_type text,
 agenda_checked_at timestamptz,sla_checked_at timestamptz,remote_order_status text)
language plpgsql stable security definer set search_path='' as $$begin
 if not public.has_permission('orders','read',org_id) then
   raise exception 'Sem permissão para consultar pedidos' using errcode='42501';
 end if;
 if result_offset < 0 or result_limit not between 1 and 500 then
   raise exception 'Paginação inválida' using errcode='22023';
 end if;
 return query
   select q.id,q.external_order_id,q.marketplace_account_id,q.channel,q.status,q.created_at,
     q.customer_name,q.currency,q.total_minor,q.source,q.pack_id,
     coalesce(a.dispatch_at,sa.dispatch_at),coalesce(a.label_available_at,sa.label_available_at),
     coalesce(a.shipment_status,sa.shipment_status),coalesce(a.shipment_substatus,sa.shipment_substatus),
     coalesce(a.logistic_type,sa.logistic_type),coalesce(a.checked_at,sa.checked_at),
     coalesce(a.sla_checked_at,sa.sla_checked_at),coalesce(a.remote_order_status,sa.remote_order_status)
   from (
     select * from (
       select o.id,o.external_order_id,o.marketplace_account_id,o.channel,o.status::text,o.created_at,
         c.name::text customer_name,o.currency,o.total_minor,'order'::text source,s.payload->>'pack' pack_id
       from public.orders o left join public.customers c on(c.organization_id,c.id)=(o.organization_id,o.customer_id)
         left join ml_private.snapshots s on(s.org,s.account,s.kind,s.id)=
           (o.organization_id,o.marketplace_account_id,'order',o.external_order_id)
       where o.organization_id=org_id and o.channel='ML' and o.status='paid'
       union all
       select ml_private.fiscal_snapshot_id(s.org,s.account,s.id),s.id,s.account,'ML'::text,'paid'::text,s.updated,
         null::text,s.payload->>'currency',null::bigint,'snapshot'::text,s.payload->>'pack'
       from ml_private.snapshots s
       where s.org=org_id and s.kind='order' and s.payload->>'status'='paid'
         and s.id ~ '^[1-9][0-9]*$'
         and not exists(select 1 from public.orders o
           where o.organization_id=s.org and o.channel='ML' and o.external_order_id=s.id)
     ) all_orders order by all_orders.created_at desc,all_orders.id limit result_limit offset result_offset
   ) q
   left join ml_private.fiscal_agenda a on q.source='order' and (a.org,a.order_id)=(org_id,q.id)
   left join ml_private.fiscal_snapshot_agenda sa on q.source='snapshot' and
     (sa.org,sa.account,sa.external_order_id)=(org_id,q.marketplace_account_id,q.external_order_id)
   order by q.created_at desc,q.id;
end $$;
revoke all on function public.fiscal_queue(uuid,integer,integer) from public,anon,authenticated,service_role;
grant execute on function public.fiscal_queue(uuid,integer,integer) to authenticated;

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
    from ml_private.snapshots s
    left join ml_private.fiscal_snapshot_agenda a
      on (a.org,a.account,a.external_order_id)=(s.org,s.account,s.id)
    left join lateral (
      select review.provider_status from public.marketplace_reviews review
      where (review.organization_id,review.channel,review.account_id,review.kind,review.external_id)=
        (s.org,'ML',s.account,'order',s.id)
        and review.status='open'
      order by review.created_at desc limit 1
    ) r on true
    where s.org=org_id and s.kind='order' and s.payload->>'status'='paid'
      and a.logistic_type is distinct from 'fulfillment'
      and a.shipment_substatus is distinct from 'in_warehouse'
      and a.remote_order_status is distinct from 'cancelled'
      and a.shipment_status is distinct from 'cancelled'
      and not exists (
        select 1 from public.orders o
        where o.organization_id=s.org and o.channel='ML' and o.external_order_id=s.id
      );
end $$;
revoke all on function public.fiscal_queue_coverage(uuid) from public,anon,authenticated,service_role;
grant execute on function public.fiscal_queue_coverage(uuid) to authenticated;
