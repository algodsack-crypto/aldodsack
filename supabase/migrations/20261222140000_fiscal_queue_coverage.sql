create function public.fiscal_queue_coverage(org_id uuid)
returns table(missing_paid bigint)
language plpgsql stable security definer set search_path='' as $$begin
  if not public.has_permission('orders','read',org_id) then
    raise exception 'Sem permissão para consultar pedidos' using errcode='42501';
  end if;
  return query
    select count(*)::bigint
    from ml_private.snapshots s
    where s.org=org_id and s.kind='order' and s.payload->>'status'='paid'
      and not exists (
        select 1 from public.orders o
        where o.organization_id=s.org and o.channel='ML' and o.external_order_id=s.id
      );
end $$;
revoke all on function public.fiscal_queue_coverage(uuid) from public,anon,authenticated,service_role;
grant execute on function public.fiscal_queue_coverage(uuid) to authenticated;
