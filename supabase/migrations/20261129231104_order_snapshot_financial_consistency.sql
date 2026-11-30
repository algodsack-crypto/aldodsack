alter function public.ingest_order_snapshot(jsonb) rename to ingest_order_snapshot_identity_checked;
revoke all on function public.ingest_order_snapshot_identity_checked(jsonb) from public,anon,authenticated,service_role;

create function public.ingest_order_snapshot(payload jsonb) returns uuid
language plpgsql security definer set search_path='' as $$
declare org uuid; ordered uuid; prior public.order_ingestion_events; event_key text; event_version bigint;
  event_time timestamptz; target text; previous text; canonical_items jsonb; incoming_items jsonb;
  line_subtotal bigint; line_discount bigint; line_fee bigint; line_freight bigint; line_tax bigint; line_total bigint;
  totals jsonb;
begin
  org:=(payload->>'organization_id')::uuid; event_key:=nullif(btrim(payload->>'event_id'),'');
  event_version:=(payload->>'version')::bigint; event_time:=(payload->>'occurred_at')::timestamptz;
  target:=payload->>'status'; totals:=payload->'totals';
  perform order_private.require_write(org);
  select o.id,o.status::text into ordered,previous from public.orders o where o.organization_id=org
    and o.channel=payload->>'channel' and o.external_order_id=payload->>'external_order_id' for update;
  if ordered is null then return public.ingest_order_snapshot_identity_checked(payload); end if;
  select * into prior from public.order_ingestion_events where organization_id=org and kind='order' and external_event_id=event_key;
  if found then return public.ingest_order_snapshot_identity_checked(payload); end if;
  if event_key is null or event_version<=0 or event_time is null
    or event_version<=(select external_version from public.orders where id=ordered)
    or event_time<(select last_event_at from public.orders where id=ordered)
    or not order_private.order_transition_allowed(previous,target) then
    return public.ingest_order_snapshot_identity_checked(payload);
  end if;
  if jsonb_typeof(payload->'items') is distinct from 'array' or jsonb_typeof(totals) is distinct from 'object' then
    raise exception 'Itens financeiros do pedido inválidos' using errcode='22023'; end if;
  if exists(select from jsonb_array_elements(payload->'items') x
    where x?'cost_snapshot_minor' or x?'captured_cost_minor') then
    insert into public.order_ingestion_events values(org,'order',event_key,ordered,event_version,event_time,target,payload,false,default);
    return ordered;
  end if;
  select jsonb_agg(jsonb_build_object(
    'variation_id',i.variation_id,'warehouse_id',i.warehouse_id,'quantity',i.quantity,
    'sku',i.sku_snapshot,'title',i.title,'unit_price_minor',i.unit_price_minor,
    'discount_minor',i.discount_minor,'fee_minor',i.fee_minor,'freight_minor',i.freight_minor,
    'tax_minor',i.tax_minor,'total_minor',i.total_minor,'currency',i.currency)
    order by i.variation_id,i.warehouse_id) into canonical_items
  from public.order_items i where i.order_id=ordered;
  select jsonb_agg(jsonb_build_object(
    'variation_id',(x->>'variation_id')::uuid,'warehouse_id',(x->>'warehouse_id')::uuid,
    'quantity',(x->>'quantity')::integer,'sku',x->>'sku','title',x->>'title',
    'unit_price_minor',(x->>'unit_price_minor')::bigint,'discount_minor',(x->>'discount_minor')::bigint,
    'fee_minor',(x->>'fee_minor')::bigint,'freight_minor',(x->>'freight_minor')::bigint,
    'tax_minor',(x->>'tax_minor')::bigint,'total_minor',(x->>'total_minor')::bigint,'currency',payload->>'currency')
    order by (x->>'variation_id')::uuid,(x->>'warehouse_id')::uuid),
    sum((x->>'unit_price_minor')::bigint*(x->>'quantity')::integer),sum((x->>'discount_minor')::bigint),
    sum((x->>'fee_minor')::bigint),sum((x->>'freight_minor')::bigint),sum((x->>'tax_minor')::bigint),
    sum((x->>'total_minor')::bigint)
  into incoming_items,line_subtotal,line_discount,line_fee,line_freight,line_tax,line_total
  from jsonb_array_elements(payload->'items') x;
  if canonical_items is distinct from incoming_items
    or row(line_subtotal,line_discount,line_fee,line_freight,line_tax,line_total) is distinct from
      row((totals->>'subtotal_minor')::bigint,(totals->>'discount_minor')::bigint,(totals->>'fee_minor')::bigint,
        (totals->>'freight_minor')::bigint,(totals->>'tax_minor')::bigint,(totals->>'total_minor')::bigint) then
    insert into public.order_ingestion_events values(org,'order',event_key,ordered,event_version,event_time,target,payload,false,default);
    return ordered;
  end if;
  return public.ingest_order_snapshot_identity_checked(payload);
end $$;

revoke all on function public.ingest_order_snapshot(jsonb) from public,anon,authenticated,service_role;
grant execute on function public.ingest_order_snapshot(jsonb) to authenticated;
