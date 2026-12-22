-- Stable fiscal identity for orders awaiting catalog or stock integration.
create function ml_private.fiscal_snapshot_id(org_id uuid,account_id uuid,external_id text)
returns uuid language sql immutable set search_path='' as $$
  select md5(org_id::text || ':' || account_id::text || ':' || external_id)::uuid
$$;
revoke all on function ml_private.fiscal_snapshot_id(uuid,uuid,text) from public,anon,authenticated,service_role;

-- Keep the canonical agenda's order FK; snapshot cache follows snapshot deletion.
create table ml_private.fiscal_snapshot_agenda(
  org uuid not null,
  account uuid not null,
  kind text not null default 'order' check(kind='order'),
  external_order_id text not null,
  shipment_id text,
  dispatch_at timestamptz,
  label_available_at timestamptz,
  shipment_status text,
  shipment_substatus text,
  checked_at timestamptz not null default now(),
  sla_checked_at timestamptz,
  primary key(org,account,external_order_id),
  foreign key(org,account,kind,external_order_id) references ml_private.snapshots(org,account,kind,id) on delete cascade
);
revoke all on ml_private.fiscal_snapshot_agenda from public,anon,authenticated,service_role;

drop function public.fiscal_queue(uuid,integer,integer);
create function public.fiscal_queue(org_id uuid,result_offset integer default 0,result_limit integer default 500)
returns table(id uuid,external_order_id text,marketplace_account_id uuid,channel text,status text,created_at timestamptz,
 customer_name text,currency text,total_minor bigint,source text)
language plpgsql stable security definer set search_path='' as $$begin
 if not public.has_permission('orders','read',org_id) then
   raise exception 'Sem permissão para consultar pedidos' using errcode='42501';
 end if;
 if result_offset < 0 or result_limit not between 1 and 500 then
   raise exception 'Paginação inválida' using errcode='22023';
 end if;
 return query
   select q.id,q.external_order_id,q.marketplace_account_id,q.channel,q.status,q.created_at,
     q.customer_name,q.currency,q.total_minor,q.source
   from (
     select o.id,o.external_order_id,o.marketplace_account_id,o.channel,o.status::text,o.created_at,
       c.name::text customer_name,o.currency,o.total_minor,'order'::text source
     from public.orders o left join public.customers c on(c.organization_id,c.id)=(o.organization_id,o.customer_id)
     where o.organization_id=org_id and o.channel='ML' and o.status='paid'
     union all
     select ml_private.fiscal_snapshot_id(s.org,s.account,s.id),s.id,s.account,'ML'::text,'paid'::text,s.updated,
       null::text,s.payload->>'currency',null::bigint,'snapshot'::text
     from ml_private.snapshots s
     where s.org=org_id and s.kind='order' and s.payload->>'status'='paid'
       and s.id ~ '^[1-9][0-9]*$'
       and not exists(select 1 from public.orders o
         where o.organization_id=s.org and o.channel='ML' and o.external_order_id=s.id)
   ) q order by q.created_at desc,q.id limit result_limit offset result_offset;
end $$;
revoke all on function public.fiscal_queue(uuid,integer,integer) from public,anon,authenticated,service_role;
grant execute on function public.fiscal_queue(uuid,integer,integer) to authenticated;
