create table ml_private.fiscal_agenda(
  org uuid not null,
  order_id uuid not null,
  shipment_id text,
  dispatch_at timestamptz,
  label_available_at timestamptz,
  shipment_status text,
  shipment_substatus text,
  checked_at timestamptz not null default now(),
  primary key(org,order_id),
  foreign key(org,order_id) references public.orders(organization_id,id) on delete cascade
);
revoke all on ml_private.fiscal_agenda from public,anon,authenticated,service_role;

create function public.fiscal_queue(org_id uuid,result_offset integer default 0,result_limit integer default 500)
returns table(id uuid,external_order_id text,marketplace_account_id uuid,channel text,status text,created_at timestamptz,
 customer_name text,currency text,total_minor bigint)
language plpgsql stable security definer set search_path='' as $$begin
 if not public.has_permission('orders','read',org_id) then
   raise exception 'Sem permissão para consultar pedidos' using errcode='42501';
 end if;
 if result_offset < 0 or result_limit not between 1 and 500 then
   raise exception 'Paginação inválida' using errcode='22023';
 end if;
 return query select o.id,o.external_order_id,o.marketplace_account_id,o.channel,o.status::text,o.created_at,c.name,o.currency,o.total_minor
 from public.orders o left join public.customers c on(c.organization_id,c.id)=(o.organization_id,o.customer_id)
 where o.organization_id=org_id and o.channel='ML' and o.status='paid'
 order by o.created_at desc,o.id limit result_limit offset result_offset;
end $$;
revoke all on function public.fiscal_queue(uuid,integer,integer) from public,anon,authenticated,service_role;
grant execute on function public.fiscal_queue(uuid,integer,integer) to authenticated;
