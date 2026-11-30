alter table public.orders add column sales_recognized_at timestamptz;

with payment_running as(
  select p.order_id,p.captured_at,p.id,
    sum(p.amount_minor) over(partition by p.order_id order by p.captured_at,p.id rows unbounded preceding) running_total
  from public.order_payments p join public.orders o on (o.organization_id,o.id)=(p.organization_id,p.order_id)
  where p.captured_at is not null and p.currency=o.currency
), completion as(
  select r.order_id,min(r.captured_at) completion_at from payment_running r join public.orders o on o.id=r.order_id
  where r.running_total>=o.total_minor group by r.order_id
)
update public.orders o set sales_recognized_at=c.completion_at from completion c where c.order_id=o.id;

create function order_private.recognize_fully_paid_order() returns trigger
language plpgsql set search_path='' as $$
declare order_total bigint; order_currency text; completion timestamptz;
begin
  if new.captured_at is null then return new; end if;
  select o.total_minor,o.currency into strict order_total,order_currency from public.orders o
    where o.organization_id=new.organization_id and o.id=new.order_id for update;
  if (select o.sales_recognized_at from public.orders o where o.id=new.order_id) is not null then return new; end if;
  with running as(
    select p.captured_at,p.id,sum(p.amount_minor) over(order by p.captured_at,p.id rows unbounded preceding) running_total
    from public.order_payments p where p.organization_id=new.organization_id and p.order_id=new.order_id
      and p.currency=order_currency and p.captured_at is not null
  ) select min(r.captured_at) into completion from running r where r.running_total>=order_total;
  if completion is not null then update public.orders set sales_recognized_at=completion
    where organization_id=new.organization_id and id=new.order_id and sales_recognized_at is null; end if;
  return new;
end$$;
create trigger recognize_fully_paid_order after insert or update of status,amount_minor,currency,captured_at
on public.order_payments for each row execute function order_private.recognize_fully_paid_order();

create index orders_sales_recognition_reporting_idx
  on public.orders(organization_id,sales_recognized_at,channel,currency,id) where sales_recognized_at is not null;

create or replace function public.report_sales(org_id uuid,period_start date,period_end date,channel_filter text default null,
  page_limit integer default 100,page_offset integer default 0)
returns table(period_date date,channel text,currency text,orders bigint,units bigint,returned_units bigint,net_units bigint,
  gross_revenue_minor bigint,return_value_minor bigint,refunds_minor bigint,net_revenue_minor bigint,
  fees_minor bigint,freight_minor bigint,total_count bigint)
language plpgsql stable security definer set search_path='' as $$
declare b record;
begin
  perform reporting_private.require_read(org_id); select * into b from reporting_private.bounds(org_id,period_start,period_end);
  if page_limit not between 1 and 500 or page_offset not between 0 and 100000 then raise exception 'Paginação inválida' using errcode='22023'; end if;
  return query with recognized_orders as(
    select o.id,o.channel,o.currency,o.sales_recognized_at,o.total_minor,o.fee_minor,o.freight_minor
    from public.orders o where o.organization_id=org_id and o.sales_recognized_at>=b.start_at and o.sales_recognized_at<b.end_at
      and (channel_filter is null or channel_filter='' or o.channel=channel_filter)
  ), captured as(
    select (o.sales_recognized_at at time zone b.time_zone)::date local_date,o.channel,o.currency,
      count(*)::bigint order_count,sum(o.total_minor)::bigint gross,sum(o.fee_minor)::bigint fees,
      sum(o.freight_minor)::bigint freight,
      sum((select coalesce(sum(i.quantity),0) from public.order_items i where i.order_id=o.id))::bigint units
    from recognized_orders o group by 1,o.channel,o.currency
  ), refund_facts as(
    select r.occurred_at,r.amount_minor,r.currency,o.channel from public.order_refunds r
    join public.orders o on (o.organization_id,o.id)=(r.organization_id,r.order_id)
    where r.organization_id=org_id and r.occurred_at>=b.start_at and r.occurred_at<b.end_at
      and (channel_filter is null or channel_filter='' or o.channel=channel_filter)
  ), refunds as(
    select (f.occurred_at at time zone b.time_zone)::date local_date,f.channel,f.currency,sum(f.amount_minor)::bigint amount
    from refund_facts f group by 1,f.channel,f.currency
  ), return_facts as(
    select rt.occurred_at,o.channel,o.currency,ri.quantity::bigint returned_units,
      round(oi.total_minor::numeric*ri.quantity/oi.quantity)::bigint return_value
    from public.order_returns rt join public.orders o on (o.organization_id,o.id)=(rt.organization_id,rt.order_id)
    join public.order_return_items ri on (ri.organization_id,ri.return_id)=(rt.organization_id,rt.id)
    join public.order_items oi on oi.order_id=rt.order_id and oi.variation_id=ri.variation_id and oi.warehouse_id=ri.warehouse_id
    where rt.organization_id=org_id and rt.status='accepted' and rt.occurred_at>=b.start_at and rt.occurred_at<b.end_at
      and (channel_filter is null or channel_filter='' or o.channel=channel_filter)
  ), physical_returns as(
    select (f.occurred_at at time zone b.time_zone)::date local_date,f.channel,f.currency,
      sum(f.returned_units)::bigint returned_units,sum(f.return_value)::bigint return_value
    from return_facts f group by 1,f.channel,f.currency
  ), keys as(
    select c.local_date,c.channel,c.currency from captured c union select r.local_date,r.channel,r.currency from refunds r
    union select pr.local_date,pr.channel,pr.currency from physical_returns pr
  ), rows as(
    select k.local_date,k.channel,k.currency,coalesce(c.order_count,0)::bigint orders,coalesce(c.units,0)::bigint units,
      coalesce(pr.returned_units,0)::bigint returned_units,coalesce(c.gross,0)::bigint gross,
      coalesce(pr.return_value,0)::bigint return_value,coalesce(r.amount,0)::bigint refunded,
      coalesce(c.fees,0)::bigint fees,coalesce(c.freight,0)::bigint freight
    from keys k left join captured c using(local_date,channel,currency) left join refunds r using(local_date,channel,currency)
    left join physical_returns pr using(local_date,channel,currency)
  ) select x.local_date,x.channel,x.currency,x.orders,x.units,x.returned_units,x.units-x.returned_units,
    x.gross,x.return_value,x.refunded,x.gross-x.refunded,x.fees,x.freight,count(*) over()
  from rows x order by x.local_date desc,x.channel,x.currency limit page_limit offset page_offset;
end$$;

create or replace function public.report_profitability(org_id uuid,period_start date,period_end date,channel_filter text default null,
  page_limit integer default 100,page_offset integer default 0)
returns table(period_date date,channel text,currency text,units bigint,returned_units bigint,net_units bigint,captured_revenue_minor bigint,refunds_minor bigint,
  return_value_minor bigint,captured_cost_minor bigint,returned_cost_minor bigint,net_cost_minor bigint,
  profit_minor bigint,margin_percent numeric,total_count bigint)
language plpgsql stable security definer set search_path='' as $$
declare b record;
begin
  perform reporting_private.require_read(org_id); select * into b from reporting_private.bounds(org_id,period_start,period_end);
  if page_limit not between 1 and 500 or page_offset not between 0 and 100000 then raise exception 'Paginação inválida' using errcode='22023'; end if;
  return query with recognized_orders as(
    select o.id,o.channel,o.currency,o.sales_recognized_at,o.total_minor from public.orders o
    where o.organization_id=org_id and o.sales_recognized_at>=b.start_at and o.sales_recognized_at<b.end_at
      and (channel_filter is null or channel_filter='' or o.channel=channel_filter)
  ), paid as(
    select (o.sales_recognized_at at time zone b.time_zone)::date local_date,o.channel,o.currency,
      sum(o.total_minor)::bigint revenue,
      sum((select coalesce(sum(i.cost_snapshot_minor*i.quantity),0) from public.order_items i where i.order_id=o.id))::bigint cost,
      sum((select coalesce(sum(i.quantity),0) from public.order_items i where i.order_id=o.id))::bigint units
    from recognized_orders o group by 1,o.channel,o.currency
  ), refund_facts as(
    select r.occurred_at,r.amount_minor,r.currency,o.channel from public.order_refunds r
    join public.orders o on (o.organization_id,o.id)=(r.organization_id,r.order_id)
    where r.organization_id=org_id and r.occurred_at>=b.start_at and r.occurred_at<b.end_at
      and (channel_filter is null or channel_filter='' or o.channel=channel_filter)
  ), refunds as(
    select (f.occurred_at at time zone b.time_zone)::date local_date,f.channel,f.currency,sum(f.amount_minor)::bigint amount
    from refund_facts f group by 1,f.channel,f.currency
  ), return_facts as(
    select rt.occurred_at,o.channel,o.currency,round(oi.total_minor::numeric*ri.quantity/oi.quantity)::bigint return_value,
      coalesce(oi.cost_snapshot_minor,0)*ri.quantity::bigint returned_cost,ri.quantity::bigint returned_units
    from public.order_returns rt join public.orders o on (o.organization_id,o.id)=(rt.organization_id,rt.order_id)
    join public.order_return_items ri on (ri.organization_id,ri.return_id)=(rt.organization_id,rt.id)
    join public.order_items oi on oi.order_id=rt.order_id and oi.variation_id=ri.variation_id and oi.warehouse_id=ri.warehouse_id
    where rt.organization_id=org_id and rt.status='accepted' and rt.occurred_at>=b.start_at and rt.occurred_at<b.end_at
      and (channel_filter is null or channel_filter='' or o.channel=channel_filter)
  ), physical_returns as(
    select (f.occurred_at at time zone b.time_zone)::date local_date,f.channel,f.currency,
      sum(f.return_value)::bigint return_value,sum(f.returned_cost)::bigint returned_cost,sum(f.returned_units)::bigint returned_units
    from return_facts f group by 1,f.channel,f.currency
  ), keys as(
    select p.local_date,p.channel,p.currency from paid p union select r.local_date,r.channel,r.currency from refunds r
    union select pr.local_date,pr.channel,pr.currency from physical_returns pr
  ), rows as(
    select k.local_date,k.channel,k.currency,coalesce(p.revenue,0)::bigint revenue,coalesce(r.amount,0)::bigint refunded,
      coalesce(pr.return_value,0)::bigint return_value,coalesce(p.cost,0)::bigint cost,
      coalesce(pr.returned_cost,0)::bigint returned_cost,coalesce(p.units,0)::bigint units,
      coalesce(pr.returned_units,0)::bigint returned_units
    from keys k left join paid p using(local_date,channel,currency) left join refunds r using(local_date,channel,currency)
    left join physical_returns pr using(local_date,channel,currency)
  ) select x.local_date,x.channel,x.currency,x.units,x.returned_units,x.units-x.returned_units,
    x.revenue,x.refunded,x.return_value,x.cost,x.returned_cost,x.cost-x.returned_cost,
    x.revenue-x.refunded-x.cost+x.returned_cost,
    case when x.revenue-x.refunded=0 then 0 else round((x.revenue-x.refunded-x.cost+x.returned_cost)*100.0/(x.revenue-x.refunded),2) end,
    count(*) over() from rows x order by x.local_date desc,x.channel,x.currency limit page_limit offset page_offset;
end$$;

drop function public.report_inventory(uuid,date,date,text,integer,integer);
create function public.report_inventory(org_id uuid,period_start date,period_end date,channel_filter text default null,
  page_limit integer default 100,page_offset integer default 0)
returns table(sku text,product text,warehouse text,sellable_quantity bigint,damaged_quantity bigint,incoming_quantity bigint,
  average_cost_base_minor bigint,stock_value_base_minor bigint,damaged_value_base_minor bigint,minimum_stock integer,replenishment_quantity bigint,total_count bigint)
language plpgsql stable security definer set search_path='' as $$begin
  perform reporting_private.require_read(org_id); perform reporting_private.bounds(org_id,period_start,period_end);
  if page_limit not between 1 and 500 or page_offset not between 0 and 100000 then raise exception 'Paginação inválida' using errcode='22023'; end if;
  return query select v.sku,p.name,w.name,b.sellable_physical::bigint,b.damaged::bigint,b.incoming::bigint,
    round(b.average_cost_minor)::bigint,round(b.sellable_physical*b.average_cost_minor)::bigint,
    round(b.damaged*b.average_cost_minor)::bigint,v.minimum_stock,greatest(v.reorder_point-b.available,0)::bigint,count(*) over()
  from public.stock_balances b join public.variations v on (v.organization_id,v.id)=(b.organization_id,b.variation_id)
  join public.products p on (p.organization_id,p.id)=(v.organization_id,v.product_id)
  join public.warehouses w on (w.organization_id,w.id)=(b.organization_id,b.warehouse_id)
  where b.organization_id=org_id order by v.sku,w.name limit page_limit offset page_offset;
end$$;

create or replace function public.dashboard_kpis(org_id uuid,period_start date,period_end date,channel_filter text,currency_filter text)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare b record; result jsonb; order_count bigint; unit_count bigint; returned_units bigint; gross bigint; refunded bigint;
  return_value bigint; fees bigint; freight bigint; captured_cost bigint; returned_cost bigint;
begin
  perform reporting_private.require_read(org_id,'dashboard'); select * into b from reporting_private.bounds(org_id,period_start,period_end);
  if currency_filter is null or currency_filter!~'^[A-Z]{3}$' then raise exception 'Moeda obrigatória' using errcode='22023'; end if;
  with recognized_orders as(
    select o.id,o.total_minor,o.fee_minor,o.freight_minor from public.orders o
    where o.organization_id=org_id and o.currency=currency_filter
      and o.sales_recognized_at>=b.start_at and o.sales_recognized_at<b.end_at
      and (channel_filter is null or channel_filter='' or o.channel=channel_filter)
  ) select count(*),coalesce(sum((select sum(i.quantity) from public.order_items i where i.order_id=o.id)),0),
      coalesce(sum(o.total_minor),0),coalesce(sum(o.fee_minor),0),coalesce(sum(o.freight_minor),0),
      coalesce(sum((select sum(coalesce(i.cost_snapshot_minor,0)*i.quantity) from public.order_items i where i.order_id=o.id)),0)
    into order_count,unit_count,gross,fees,freight,captured_cost from recognized_orders o;
  select coalesce(sum(r.amount_minor),0) into refunded from public.order_refunds r join public.orders o on o.id=r.order_id
    where r.organization_id=org_id and r.currency=currency_filter and r.occurred_at>=b.start_at and r.occurred_at<b.end_at
      and (channel_filter is null or channel_filter='' or o.channel=channel_filter);
  select coalesce(sum(ri.quantity),0),coalesce(sum(round(oi.total_minor::numeric*ri.quantity/oi.quantity)),0),
      coalesce(sum(coalesce(oi.cost_snapshot_minor,0)*ri.quantity),0)
    into returned_units,return_value,returned_cost from public.order_returns rt
    join public.orders o on (o.organization_id,o.id)=(rt.organization_id,rt.order_id)
    join public.order_return_items ri on (ri.organization_id,ri.return_id)=(rt.organization_id,rt.id)
    join public.order_items oi on oi.order_id=rt.order_id and oi.variation_id=ri.variation_id and oi.warehouse_id=ri.warehouse_id
    where rt.organization_id=org_id and o.currency=currency_filter and rt.status='accepted'
      and rt.occurred_at>=b.start_at and rt.occurred_at<b.end_at
      and (channel_filter is null or channel_filter='' or o.channel=channel_filter);
  select jsonb_build_object('orders',order_count,'units',unit_count,'returned_units',returned_units,
    'net_units',unit_count-returned_units,'gross_revenue_minor',gross,'return_value_minor',return_value,
    'refunds_minor',refunded,'net_revenue_minor',gross-refunded,'fees_minor',fees,'freight_minor',freight,
    'captured_cost_minor',captured_cost,'returned_cost_minor',returned_cost,'net_cost_minor',captured_cost-returned_cost,
    'profit_minor',gross-refunded-captured_cost+returned_cost,
    'stock_value_base_minor',coalesce((select round(sum(s.sellable_physical*s.average_cost_minor)) from public.stock_balances s where s.organization_id=org_id),0),
    'low_stock',coalesce((select count(*) from public.variations v left join lateral(select coalesce(sum(s.available),0) available from public.stock_balances s where s.organization_id=v.organization_id and s.variation_id=v.id)x on true where v.organization_id=org_id and x.available<=v.reorder_point),0),
    'out_of_stock',coalesce((select count(*) from public.variations v left join lateral(select coalesce(sum(s.available),0) available from public.stock_balances s where s.organization_id=v.organization_id and s.variation_id=v.id)x on true where v.organization_id=org_id and x.available<=0),0),
    'listings',coalesce((select count(*) from public.listings l where l.organization_id=org_id),0),
    'unmapped',coalesce((select count(*) from public.listing_variations lv where lv.organization_id=org_id and not exists(select from public.listing_mappings lm where (lm.organization_id,lm.channel,lm.account_id,lm.external_listing_id,lm.external_variation_id)=(lv.organization_id,lv.channel,lv.account_id,lv.external_listing_id,lv.external_variation_id))),0),
    'integration_issues',coalesce((select count(*) from public.marketplace_accounts a where a.organization_id=org_id and a.status in('expired','error')),0),
    'top_products',coalesce((select jsonb_agg(jsonb_build_object('label',x.title,'units',x.units) order by x.units desc,x.title) from(
      select oi.title,sum(oi.quantity)::bigint units from public.order_items oi join public.orders o on o.id=oi.order_id
      where o.organization_id=org_id and o.currency=currency_filter and o.sales_recognized_at>=b.start_at and o.sales_recognized_at<b.end_at
        and (channel_filter is null or channel_filter='' or o.channel=channel_filter)
      group by oi.title order by units desc,oi.title limit 5)x),'[]'::jsonb),
    'top_channels',coalesce((select jsonb_agg(jsonb_build_object('label',x.channel,'revenue_minor',x.revenue) order by x.revenue desc,x.channel) from(
      select o.channel,sum(o.total_minor)::bigint-coalesce((select sum(r.amount_minor) from public.order_refunds r join public.orders ro on ro.id=r.order_id
        where r.organization_id=org_id and r.currency=currency_filter and ro.channel=o.channel and r.occurred_at>=b.start_at and r.occurred_at<b.end_at),0) revenue
      from public.orders o where o.organization_id=org_id and o.currency=currency_filter
        and o.sales_recognized_at>=b.start_at and o.sales_recognized_at<b.end_at
        and (channel_filter is null or channel_filter='' or o.channel=channel_filter)
      group by o.channel order by revenue desc,o.channel)x),'[]'::jsonb),'currency',currency_filter) into result;
  return result;
end$$;

revoke all on function public.report_inventory(uuid,date,date,text,integer,integer) from public,anon,authenticated,service_role;
grant execute on function public.report_inventory(uuid,date,date,text,integer,integer) to authenticated,service_role;
