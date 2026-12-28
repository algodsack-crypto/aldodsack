create function public.fiscal_dispatch_items(org_id uuid,order_ids uuid[])
returns table(order_id uuid,product_key text,title text,quantity integer)
language plpgsql stable security definer set search_path='' as $$
begin
  if not public.has_permission('orders','read',org_id) then
    raise exception 'Sem permissão para consultar pedidos' using errcode='42501';
  end if;
  if order_ids is null or cardinality(order_ids)>500 or array_ndims(order_ids)>1
    or array_position(order_ids,null) is not null then
    raise exception 'Lote de pedidos inválido' using errcode='22023';
  end if;
  if cardinality(order_ids)=0 then return; end if;

  return query
  -- Match the dispatch cursor before expanding lines, regardless of the queue page.
  with pending as materialized (
    select ml_private.fiscal_snapshot_id(s.org,s.account,s.id) id,s.account,
      -- Older discovery records only carry the header of the sale.
      coalesce(s.payload->'lines',op.payload->'lines') lines
    from ml_private.fiscal_sales s
    left join ml_private.snapshots op on s.kind='fiscal_order' and
      (op.org,op.account,op.kind,op.id)=(s.org,s.account,'order',s.id) and op.payload->>'status'='paid'
    left join ml_private.fiscal_snapshot_agenda a on (a.org,a.account,a.external_order_id)=(s.org,s.account,s.id)
    where s.org=org_id and s.payload->>'status'='paid' and s.id ~ '^[1-9][0-9]*$'
      and ml_private.fiscal_snapshot_id(s.org,s.account,s.id)=any(order_ids)
      and ml_private.pending_dispatch(a.dispatch_at,s.updated,a.shipment_status,a.shipment_substatus,
        a.logistic_type,a.remote_order_status)
      and not exists(select from public.orders o where o.organization_id=s.org and o.channel='ML'
        and o.external_order_id=s.id)
  ), lines as (
    select s.id,s.account,
      case when jsonb_typeof(coalesce(x->'listingId',x->'listing'))='string'
        then nullif(btrim(coalesce(x->>'listingId',x->>'listing')),'') end listing,
      case when jsonb_typeof(coalesce(x->'variationId',x->'variation'))='string'
        then coalesce(x->>'variationId',x->>'variation') end variant,
      nullif(btrim(x->>'sku'),'') sku,nullif(btrim(x->>'title'),'') name,
      case when jsonb_typeof(x->'quantity')='number' then (x->>'quantity')::numeric end qty
    from pending s
    cross join lateral jsonb_array_elements(case when jsonb_typeof(s.lines)='array' then s.lines end) x
  ), checked as (
    -- A partial basket could be mistaken for a single-product shipment.
    select l.*,bool_and(l.listing is not null and l.variant is not null and l.qty is not null
      and l.qty between 1 and 2147483647 and l.qty=trunc(l.qty)) over (partition by l.id) complete
    from lines l
  ), external_items as (
    select l.id,l.account,l.listing,l.variant,l.qty::integer quantity,m.variation_id,
      coalesce(l.name,b.title,l.listing) name,
      coalesce(l.sku,nullif(btrim(lv.external_sku),''),
        case when l.variant='' then nullif(btrim(item.payload->>'sku'),'')
        else (select nullif(btrim(v->>'sku'),'') from jsonb_array_elements(
          case when jsonb_typeof(item.payload->'variants')='array' then item.payload->'variants' end) v
          where v->>'id'=l.variant limit 1) end) sku
    from checked l
    left join public.listings b on (b.organization_id,b.channel,b.account_id,b.external_listing_id)=
      (org_id,'ML',l.account,l.listing)
    left join public.listing_variations lv on (lv.organization_id,lv.channel,lv.account_id,
      lv.external_listing_id,lv.external_variation_id)=(org_id,'ML',l.account,l.listing,l.variant)
    left join public.listing_mappings m on (m.organization_id,m.channel,m.account_id,
      m.external_listing_id,m.external_variation_id)=(org_id,'ML',l.account,l.listing,l.variant)
    left join ml_private.snapshots item on (item.org,item.account,item.kind,item.id)=(org_id,l.account,'item',l.listing)
    where l.complete
  ), items as (
    -- The ML worker writes the listing ID into both sku_snapshot and title.
    select o.id,i.variation_id,i.quantity,null::text external_key,null::text external_title
    from public.orders o
    join public.order_items i on (i.organization_id,i.order_id)=(o.organization_id,o.id)
    left join ml_private.fiscal_agenda a on (a.org,a.order_id)=(o.organization_id,o.id)
    where o.organization_id=org_id and o.id=any(order_ids) and o.channel='ML' and o.status='paid'
      and ml_private.pending_dispatch(a.dispatch_at,o.created_at,a.shipment_status,a.shipment_substatus,
        a.logistic_type,a.remote_order_status)
      and not exists(select from ml_private.fiscal_sales s
        where (s.org,s.account,s.id)=(o.organization_id,o.marketplace_account_id,o.external_order_id)
          and s.payload->>'status'='cancelled')
    union all
    select e.id,e.variation_id,e.quantity,
      coalesce('sku:'||e.sku||':','')||'ml:'||e.account||':'||e.listing||':'||e.variant,e.name
    from external_items e
  )
  select i.id,coalesce('sku:'||v.sku||':'||v.id,i.external_key),coalesce(p.name,i.external_title),i.quantity
  from items i
  left join public.variations v on (v.organization_id,v.id)=(org_id,i.variation_id)
  left join public.products p on (p.organization_id,p.id)=(v.organization_id,v.product_id);
end $$;
revoke all on function public.fiscal_dispatch_items(uuid,uuid[]) from public,anon,authenticated,service_role;
grant execute on function public.fiscal_dispatch_items(uuid,uuid[]) to authenticated;
