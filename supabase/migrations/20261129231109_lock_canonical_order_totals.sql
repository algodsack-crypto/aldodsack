alter function public.ingest_order_snapshot(jsonb) rename to ingest_order_snapshot_financial_lines_checked;
revoke all on function public.ingest_order_snapshot_financial_lines_checked(jsonb)
  from public,anon,authenticated,service_role;

create function public.ingest_order_snapshot(payload jsonb) returns uuid
language plpgsql security definer set search_path='' as $$
declare
  org uuid; ordered uuid; prior public.order_ingestion_events; event_key text; event_version bigint;
  event_time timestamptz; target text; previous text; totals jsonb; money_currency text;
  incoming_subtotal bigint; incoming_discount bigint; incoming_fee bigint; incoming_freight bigint;
  incoming_tax bigint; incoming_total bigint; line_subtotal bigint; line_discount bigint;
  line_fee bigint; line_freight bigint; line_tax bigint; line_total bigint;
  stored_currency text; stored_subtotal bigint; stored_discount bigint; stored_fee bigint;
  stored_freight bigint; stored_tax bigint; stored_total bigint; totals_consistent boolean;
begin
  org:=(payload->>'organization_id')::uuid; event_key:=nullif(btrim(payload->>'event_id'),'');
  event_version:=(payload->>'version')::bigint; event_time:=(payload->>'occurred_at')::timestamptz;
  target:=payload->>'status'; totals:=payload->'totals'; money_currency:=payload->>'currency';
  perform order_private.require_write(org);

  select e.* into prior from public.order_ingestion_events e where e.organization_id=org and e.kind='order'
    and e.external_event_id=event_key;
  if found then return public.ingest_order_snapshot_financial_lines_checked(payload); end if;

  select o.id,o.status::text,o.currency,o.subtotal_minor,o.discount_minor,o.fee_minor,o.freight_minor,
    o.tax_minor,o.total_minor
  into ordered,previous,stored_currency,stored_subtotal,stored_discount,stored_fee,stored_freight,stored_tax,stored_total
  from public.orders o where o.organization_id=org and o.channel=payload->>'channel'
    and o.external_order_id=payload->>'external_order_id' for update;

  if jsonb_typeof(payload->'items') is distinct from 'array' or jsonb_typeof(totals) is distinct from 'object' then
    return public.ingest_order_snapshot_financial_lines_checked(payload);
  end if;

  incoming_subtotal:=(totals->>'subtotal_minor')::bigint;
  incoming_discount:=(totals->>'discount_minor')::bigint;
  incoming_fee:=(totals->>'fee_minor')::bigint;
  incoming_freight:=(totals->>'freight_minor')::bigint;
  incoming_tax:=(totals->>'tax_minor')::bigint;
  incoming_total:=(totals->>'total_minor')::bigint;
  select coalesce(sum((x->>'unit_price_minor')::bigint*(x->>'quantity')::integer),0),
    coalesce(sum((x->>'discount_minor')::bigint),0),coalesce(sum((x->>'fee_minor')::bigint),0),
    coalesce(sum((x->>'freight_minor')::bigint),0),coalesce(sum((x->>'tax_minor')::bigint),0),
    coalesce(sum((x->>'total_minor')::bigint),0)
  into line_subtotal,line_discount,line_fee,line_freight,line_tax,line_total
  from jsonb_array_elements(payload->'items') x;
  totals_consistent:=row(incoming_subtotal,incoming_discount,incoming_fee,incoming_freight,incoming_tax,incoming_total)
    is not distinct from row(line_subtotal,line_discount,line_fee,line_freight,line_tax,line_total)
    and incoming_total=incoming_subtotal-incoming_discount+incoming_fee+incoming_freight+incoming_tax;

  if ordered is null then
    if not totals_consistent then
      raise exception 'Totais do pedido não reconciliam com os itens' using errcode='23514';
    end if;
    return public.ingest_order_snapshot_financial_lines_checked(payload);
  end if;

  if event_key is null or event_version<=0 or event_time is null
    or event_version<=(select external_version from public.orders where id=ordered)
    or event_time<(select last_event_at from public.orders where id=ordered)
    or not order_private.order_transition_allowed(previous,target) then
    return public.ingest_order_snapshot_financial_lines_checked(payload);
  end if;

  if not totals_consistent or
    row(money_currency,incoming_subtotal,incoming_discount,incoming_fee,incoming_freight,incoming_tax,incoming_total)
      is distinct from
    row(stored_currency,stored_subtotal,stored_discount,stored_fee,stored_freight,stored_tax,stored_total) then
    insert into public.order_ingestion_events
    values(org,'order',event_key,ordered,event_version,event_time,target,payload,false,default);
    return ordered;
  end if;

  return public.ingest_order_snapshot_financial_lines_checked(payload);
end $$;

revoke all on function public.ingest_order_snapshot(jsonb) from public,anon,authenticated,service_role;
grant execute on function public.ingest_order_snapshot(jsonb) to authenticated;
