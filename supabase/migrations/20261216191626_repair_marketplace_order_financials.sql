create or replace function ml_private.new_snapshot(org uuid,account uuid,kind text,id text,updated timestamptz,payload jsonb)
returns boolean language sql set search_path='' as $$
  with applied as (
    insert into ml_private.snapshots values($1,$2,$3,$4,$5,$6)
    on conflict on constraint snapshots_pkey do update set updated=excluded.updated,payload=excluded.payload
    where ml_private.snapshots.updated<excluded.updated
      or (ml_private.snapshots.updated=excluded.updated and ml_private.snapshots.payload is distinct from excluded.payload)
    returning 1
  ) select exists(select from applied)
$$;

create function order_private.refresh_order_financial_lines(payload jsonb) returns uuid
language plpgsql security definer set search_path='' as $$
declare
  org uuid; ordered public.orders; totals jsonb; incoming_items jsonb; stored_items jsonb;
  incoming_subtotal bigint; incoming_discount bigint; incoming_fee bigint; incoming_freight bigint;
  incoming_tax bigint; incoming_total bigint; line_subtotal bigint; line_discount bigint;
  line_fee bigint; line_freight bigint; line_tax bigint; line_total bigint;
begin
  if jsonb_typeof(payload) is distinct from 'object' or pg_column_size(payload)>262144
    or jsonb_typeof(payload->'items') is distinct from 'array'
    or jsonb_array_length(payload->'items') not between 1 and 200
    or jsonb_typeof(payload->'totals') is distinct from 'object' then
    raise exception 'Snapshot financeiro inválido' using errcode='22023';
  end if;
  org:=(payload->>'organization_id')::uuid; totals:=payload->'totals';
  perform order_private.require_write(org);
  select o.* into ordered from public.orders o where o.organization_id=org
    and o.channel=payload->>'channel' and o.external_order_id=payload->>'external_order_id' for update;
  if not found then return null; end if;
  if ordered.currency is distinct from payload->>'currency' then
    raise exception 'Moeda do pedido divergente' using errcode='23514';
  end if;
  if exists(select from jsonb_array_elements(payload->'items') x
    where x?'cost_snapshot_minor' or x?'captured_cost_minor') then
    raise exception 'Custo capturado não pode ser importado' using errcode='23514';
  end if;

  select jsonb_agg(jsonb_build_object('variation_id',i.variation_id,'warehouse_id',i.warehouse_id,
    'quantity',i.quantity) order by i.variation_id,i.warehouse_id) into stored_items
  from public.order_items i where i.order_id=ordered.id;
  select jsonb_agg(jsonb_build_object('variation_id',(x->>'variation_id')::uuid,
    'warehouse_id',(x->>'warehouse_id')::uuid,'quantity',(x->>'quantity')::integer)
    order by (x->>'variation_id')::uuid,(x->>'warehouse_id')::uuid),
    sum((x->>'unit_price_minor')::bigint*(x->>'quantity')::integer),sum((x->>'discount_minor')::bigint),
    sum((x->>'fee_minor')::bigint),sum((x->>'freight_minor')::bigint),sum((x->>'tax_minor')::bigint),
    sum((x->>'total_minor')::bigint)
  into incoming_items,line_subtotal,line_discount,line_fee,line_freight,line_tax,line_total
  from jsonb_array_elements(payload->'items') x;
  if stored_items is distinct from incoming_items then
    raise exception 'Itens financeiros não pertencem ao pedido' using errcode='23503';
  end if;

  incoming_subtotal:=(totals->>'subtotal_minor')::bigint;
  incoming_discount:=(totals->>'discount_minor')::bigint;
  incoming_fee:=(totals->>'fee_minor')::bigint;
  incoming_freight:=(totals->>'freight_minor')::bigint;
  incoming_tax:=(totals->>'tax_minor')::bigint;
  incoming_total:=(totals->>'total_minor')::bigint;
  if row(incoming_subtotal,incoming_discount,incoming_fee,incoming_freight,incoming_tax,incoming_total)
      is distinct from row(line_subtotal,line_discount,line_fee,line_freight,line_tax,line_total)
    or incoming_total<>incoming_subtotal-incoming_discount+incoming_fee+incoming_freight+incoming_tax then
    raise exception 'Totais financeiros não reconciliam' using errcode='23514';
  end if;
  if row(ordered.subtotal_minor,ordered.discount_minor,ordered.fee_minor,ordered.freight_minor,
      ordered.tax_minor,ordered.total_minor) is distinct from row(0::bigint,0::bigint,0::bigint,0::bigint,0::bigint,0::bigint)
    and row(ordered.subtotal_minor,ordered.discount_minor,ordered.fee_minor,ordered.freight_minor,
      ordered.tax_minor,ordered.total_minor) is distinct from
      row(incoming_subtotal,incoming_discount,incoming_fee,incoming_freight,incoming_tax,incoming_total) then
    raise exception 'Totais financeiros já consolidados' using errcode='23514';
  end if;
  if exists(
    select from public.order_items i join jsonb_array_elements(payload->'items') x
      on i.order_id=ordered.id and i.variation_id=(x->>'variation_id')::uuid
      and i.warehouse_id=(x->>'warehouse_id')::uuid
    where row(i.unit_price_minor,i.discount_minor,i.fee_minor,i.freight_minor,i.tax_minor,i.total_minor)
        is distinct from row(0::bigint,0::bigint,0::bigint,0::bigint,0::bigint,0::bigint)
      and row(i.unit_price_minor,i.discount_minor,i.fee_minor,i.freight_minor,i.tax_minor,i.total_minor)
        is distinct from row((x->>'unit_price_minor')::bigint,(x->>'discount_minor')::bigint,
          (x->>'fee_minor')::bigint,(x->>'freight_minor')::bigint,(x->>'tax_minor')::bigint,
          (x->>'total_minor')::bigint)
  ) then raise exception 'Itens financeiros já consolidados' using errcode='23514'; end if;

  update public.order_items i set sku_snapshot=x.value->>'sku',title=x.value->>'title',
    unit_price_minor=(x.value->>'unit_price_minor')::bigint,
    discount_minor=(x.value->>'discount_minor')::bigint,fee_minor=(x.value->>'fee_minor')::bigint,
    freight_minor=(x.value->>'freight_minor')::bigint,tax_minor=(x.value->>'tax_minor')::bigint,
    total_minor=(x.value->>'total_minor')::bigint,currency=payload->>'currency'
  from jsonb_array_elements(payload->'items') x(value)
  where i.order_id=ordered.id and i.variation_id=(x.value->>'variation_id')::uuid
    and i.warehouse_id=(x.value->>'warehouse_id')::uuid;
  update public.orders set subtotal_minor=incoming_subtotal,discount_minor=incoming_discount,fee_minor=incoming_fee,
    freight_minor=incoming_freight,tax_minor=incoming_tax,total_minor=incoming_total,updated_at=now()
  where id=ordered.id;
  return ordered.id;
end $$;

revoke all on function order_private.refresh_order_financial_lines(jsonb) from public,anon,authenticated,service_role;
