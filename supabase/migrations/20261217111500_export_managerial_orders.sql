create function public.export_sales_orders(org_id uuid,period_start date,period_end date,channel_filter text default null,
  page_limit integer default 500,page_offset integer default 0)
returns table(order_data jsonb,total_count bigint)
language plpgsql stable security definer set search_path='' as $$
declare b record;
begin
  if not public.has_permission('reports','export',org_id) then
    raise exception 'Sem permissão para exportar relatórios' using errcode='42501';
  end if;
  select * into b from reporting_private.bounds(org_id,period_start,period_end);
  if page_limit not between 1 and 500 or page_offset not between 0 and 100000
    or length(coalesce(channel_filter,''))>32 then
    raise exception 'Paginação inválida' using errcode='22023';
  end if;
  return query with filtered as(
    select o.*,c.name customer_name,c.email customer_email,c.phone customer_phone
    from public.orders o left join public.customers c
      on (c.organization_id,c.id)=(o.organization_id,o.customer_id)
    where o.organization_id=org_id and o.sales_recognized_at>=b.start_at and o.sales_recognized_at<b.end_at
      and (nullif(btrim(channel_filter),'') is null or o.channel=btrim(channel_filter))
  ), paged as(
    select f.*,count(*) over() export_count from filtered f
    order by f.sales_recognized_at,f.id limit page_limit offset page_offset
  )
  select jsonb_build_object(
    'external_order_id',p.external_order_id,'channel',p.channel,'status',p.status::text,'currency',p.currency,
    'created_at',p.created_at,'sales_recognized_at',p.sales_recognized_at,'subtotal_minor',p.subtotal_minor,
    'discount_minor',p.discount_minor,'fee_minor',p.fee_minor,'freight_minor',p.freight_minor,'tax_minor',p.tax_minor,
    'total_minor',p.total_minor,'refunded_minor',coalesce((select sum(r.amount_minor) from public.order_refunds r
      where r.organization_id=org_id and r.order_id=p.id),0),
    'customer',jsonb_build_object('name',p.customer_name,'email',p.customer_email,'phone',p.customer_phone),
    'items',coalesce((select jsonb_agg(jsonb_build_object('sku',i.sku_snapshot,'title',i.title,'quantity',i.quantity,
      'unit_price_minor',i.unit_price_minor,'discount_minor',i.discount_minor,'fee_minor',i.fee_minor,
      'freight_minor',i.freight_minor,'tax_minor',i.tax_minor,'total_minor',i.total_minor,'currency',i.currency)
      order by i.sku_snapshot,i.variation_id,i.warehouse_id) from public.order_items i
      where i.organization_id=org_id and i.order_id=p.id),'[]'::jsonb),
    'payments',coalesce((select jsonb_agg(jsonb_build_object('provider',pay.provider,
      'external_payment_id',pay.external_payment_id,'status',pay.status::text,'amount_minor',pay.amount_minor,
      'refunded_minor',pay.refunded_minor,'currency',pay.currency,'occurred_at',pay.occurred_at)
      order by pay.occurred_at,pay.id) from public.order_payments pay
      where pay.organization_id=org_id and pay.order_id=p.id),'[]'::jsonb),
    'refunds',coalesce((select jsonb_agg(jsonb_build_object('external_refund_id',r.external_refund_id,
      'amount_minor',r.amount_minor,'currency',r.currency,'occurred_at',r.occurred_at) order by r.occurred_at,r.id)
      from public.order_refunds r where r.organization_id=org_id and r.order_id=p.id),'[]'::jsonb)
  ),p.export_count from paged p;
end$$;

revoke all on function public.export_sales_orders(uuid,date,date,text,integer,integer)
  from public,anon,authenticated,service_role;
grant execute on function public.export_sales_orders(uuid,date,date,text,integer,integer) to authenticated;
