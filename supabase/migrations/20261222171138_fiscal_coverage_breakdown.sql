-- Count only non-Full paid snapshots and expose the latest ERP integration reason.
drop function public.fiscal_queue_coverage(uuid);
create function public.fiscal_queue_coverage(org_id uuid)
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
      and not exists (
        select 1 from public.orders o
        where o.organization_id=s.org and o.channel='ML' and o.external_order_id=s.id
      );
end $$;
revoke all on function public.fiscal_queue_coverage(uuid) from public,anon,authenticated,service_role;
grant execute on function public.fiscal_queue_coverage(uuid) to authenticated;
