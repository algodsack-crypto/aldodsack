begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
\ir fixtures/inventory.psql
update organization_members set business_role='manager';

select plan(32);
select has_column('public','order_payments','captured_at','payments preserve capture time separately');
select has_column('public','orders','sales_recognized_at','orders persist one full-paid recognition timestamp');
select has_index('public','order_payments','order_payments_captured_reporting_idx','capture-period index exists');

insert into orders(id,organization_id,channel,external_order_id,status,created_at,currency,subtotal_minor,total_minor,inventory_state)
values(md5('period-order')::uuid,md5('inv-org')::uuid,'ML','PERIOD-1','paid','2026-11-29 04:00Z','BRL',4000,4000,'captured');
insert into order_items(organization_id,order_id,variation_id,warehouse_id,quantity,sku_snapshot,title,
  unit_price_minor,total_minor,cost_snapshot_minor,currency)
values(md5('inv-org')::uuid,md5('period-order')::uuid,md5('inv-var')::uuid,md5('origem')::uuid,4,
  'INV','Produto',1000,4000,250,'BRL');
insert into order_payments(id,organization_id,order_id,provider,external_payment_id,status,amount_minor,refunded_minor,
  currency,external_version,occurred_at)
values(md5('period-payment')::uuid,md5('inv-org')::uuid,md5('period-order')::uuid,'test','period-payment',
  'captured',4000,0,'BRL',1,'2026-11-29 04:00Z');

select is((select captured_at from order_payments where id=md5('period-payment')::uuid),
  '2026-11-29 04:00Z'::timestamptz,'capture timestamp is set on first capture');
update order_payments set status='partially_refunded',refunded_minor=500,external_version=2,occurred_at='2026-12-01 04:00Z'
where id=md5('period-payment')::uuid;
select is((select captured_at from order_payments where id=md5('period-payment')::uuid),
  '2026-11-29 04:00Z'::timestamptz,'later payment/refund event cannot move capture timestamp');

insert into order_refunds(organization_id,order_id,payment_id,external_refund_id,amount_minor,currency,occurred_at)
values(md5('inv-org')::uuid,md5('period-order')::uuid,md5('period-payment')::uuid,'period-refund',500,'BRL','2026-11-30 15:00Z');
insert into order_returns(id,organization_id,order_id,external_return_id,status,external_version,occurred_at,stock_restored_at)
values(md5('period-return')::uuid,md5('inv-org')::uuid,md5('period-order')::uuid,'period-return','accepted',1,
  '2026-11-30 15:00Z','2026-11-30 15:00Z');
insert into order_return_items(organization_id,return_id,variation_id,warehouse_id,quantity,reason)
values(md5('inv-org')::uuid,md5('period-return')::uuid,md5('inv-var')::uuid,md5('origem')::uuid,1,'Devolução aceita');

insert into orders(id,organization_id,channel,external_order_id,status,created_at,currency,subtotal_minor,total_minor,inventory_state)
values(md5('period-usd-order')::uuid,md5('inv-org')::uuid,'Shopee','PERIOD-USD','paid','2026-11-29 05:00Z','USD',1500,1500,'captured');
insert into order_items(organization_id,order_id,variation_id,warehouse_id,quantity,sku_snapshot,title,
  unit_price_minor,total_minor,cost_snapshot_minor,currency)
values(md5('inv-org')::uuid,md5('period-usd-order')::uuid,md5('inv-var')::uuid,md5('origem')::uuid,1,
  'INV','Produto USD',1500,1500,300,'USD');
insert into order_payments(organization_id,order_id,provider,external_payment_id,status,amount_minor,currency,external_version,occurred_at)
values(md5('inv-org')::uuid,md5('period-usd-order')::uuid,'test','period-payment-usd','captured',1500,'USD',1,'2026-11-29 05:00Z');

insert into orders(id,organization_id,channel,external_order_id,status,created_at,currency,subtotal_minor,total_minor,inventory_state)
values(md5('split-order')::uuid,md5('inv-org')::uuid,'Shopee','SPLIT-1','paid','2026-11-28 12:00Z','BRL',3000,3000,'captured');
insert into order_items(organization_id,order_id,variation_id,warehouse_id,quantity,sku_snapshot,title,
  unit_price_minor,total_minor,cost_snapshot_minor,currency)
values(md5('inv-org')::uuid,md5('split-order')::uuid,md5('inv-var')::uuid,md5('origem')::uuid,3,
  'INV','Pedido parcelado',1000,3000,200,'BRL');
insert into order_payments(id,organization_id,order_id,provider,external_payment_id,status,amount_minor,currency,external_version,occurred_at)
values(md5('split-payment-1')::uuid,md5('inv-org')::uuid,md5('split-order')::uuid,'test','split-payment-1','captured',1000,'BRL',1,'2026-11-28 12:00Z'),
  (md5('split-payment-2')::uuid,md5('inv-org')::uuid,md5('split-order')::uuid,'test','split-payment-2','captured',2000,'BRL',1,'2026-11-30 12:00Z');
insert into stock_balances(organization_id,variation_id,warehouse_id,sellable_physical,average_cost_minor)
values(md5('inv-org')::uuid,md5('inv-var')::uuid,md5('origem')::uuid,8,250);

set local role authenticated;
select set_config('request.jwt.claim.sub',md5('inv-user')::text,true);
select is((select gross_revenue_minor from report_sales(md5('inv-org')::uuid,'2026-11-29','2026-11-30','ML',50,0)
  where currency='BRL'),4000::bigint,'capture remains in its original period after later payment events');
select is((select count(*) from report_sales(md5('inv-org')::uuid,'2026-11-29','2026-11-30',null,50,0)),2::bigint,
  'sales report returns one group per currency without summing currencies');
select is((dashboard_kpis(md5('inv-org')::uuid,'2026-11-29','2026-11-30',null,'BRL')->>'gross_revenue_minor')::bigint,
  4000::bigint,'BRL dashboard excludes USD facts');
select is((dashboard_kpis(md5('inv-org')::uuid,'2026-11-29','2026-11-30',null,'USD')->>'gross_revenue_minor')::bigint,
  1500::bigint,'USD dashboard excludes BRL facts');
select throws_ok($$select dashboard_kpis(md5('inv-org')::uuid,'2026-11-29','2026-11-30',null,null)$$,
  '22023',null,'dashboard requires an explicit ISO currency');
select is((select sales_recognized_at from orders where id=md5('split-order')::uuid),'2026-11-30 12:00Z'::timestamptz,
  'split order is recognized when cumulative captures first reach its total');
select is((select count(*) from report_sales(md5('inv-org')::uuid,'2026-11-28','2026-11-29','Shopee',50,0)
  where currency='BRL'),0::bigint,'partial capture period does not recognize order sales or items');
select is((select orders from report_sales(md5('inv-org')::uuid,'2026-11-30','2026-12-01','Shopee',50,0)
  where currency='BRL'),1::bigint,'full-paid period recognizes split order once');
select is((select units from report_sales(md5('inv-org')::uuid,'2026-11-30','2026-12-01','Shopee',50,0)
  where currency='BRL'),3::bigint,'split order items are counted once at completion');
select is((select gross_revenue_minor from report_sales(md5('inv-org')::uuid,'2026-11-30','2026-12-01','Shopee',50,0)
  where currency='BRL'),3000::bigint,'split order revenue is recognized exactly once at completion');
select is((select captured_cost_minor from report_profitability(md5('inv-org')::uuid,'2026-11-30','2026-12-01','Shopee',50,0)
  where currency='BRL'),600::bigint,'split order COGS is recognized once at completion');
select is((dashboard_kpis(md5('inv-org')::uuid,'2026-11-28','2026-11-29','Shopee','BRL')->>'orders')::bigint,0::bigint,
  'dashboard excludes incomplete partial payments');
select is((dashboard_kpis(md5('inv-org')::uuid,'2026-11-30','2026-12-01','Shopee','BRL')->>'orders')::bigint,1::bigint,
  'dashboard recognizes completed split order once');
select ok(not (dashboard_kpis(md5('inv-org')::uuid,'2026-11-29','2026-11-30',null,'BRL') ? 'stock_value_minor'),
  'dashboard does not label base-cost inventory as selected transaction currency');
select is((dashboard_kpis(md5('inv-org')::uuid,'2026-11-29','2026-11-30',null,'BRL')->>'stock_value_base_minor')::bigint,2000::bigint,
  'BRL dashboard exposes inventory only as base-cost units');
select is((dashboard_kpis(md5('inv-org')::uuid,'2026-11-29','2026-11-30',null,'USD')->>'stock_value_base_minor')::bigint,2000::bigint,
  'USD selection does not relabel or convert base-cost inventory valuation');
select is((select returned_units from report_sales(md5('inv-org')::uuid,'2026-11-30','2026-12-01','ML',50,0)
  where currency='BRL'),1::bigint,'accepted physical return contributes returned quantity in acceptance period');
select is((select return_value_minor from report_sales(md5('inv-org')::uuid,'2026-11-30','2026-12-01','ML',50,0)
  where currency='BRL'),1000::bigint,'accepted return carries proportional captured item value once');
select is((select net_units from report_sales(md5('inv-org')::uuid,'2026-11-30','2026-12-01','ML',50,0)
  where currency='BRL'),(-1)::bigint,'return-only period reports negative net units');
select is((select returned_cost_minor from report_profitability(md5('inv-org')::uuid,'2026-11-30','2026-12-01','ML',50,0)
  where currency='BRL'),250::bigint,'accepted return reverses immutable captured cost once');
select is((select net_units from report_profitability(md5('inv-org')::uuid,'2026-11-30','2026-12-01','ML',50,0)
  where currency='BRL'),(-1)::bigint,'profitability exposes net physical units for accepted returns');
select is((select profit_minor from report_profitability(md5('inv-org')::uuid,'2026-11-30','2026-12-01','ML',50,0)
  where currency='BRL'),(-250)::bigint,'refund and returned cost affect profit without subtracting return value twice');
select is((select count(*) from report_profitability(md5('inv-org')::uuid,'2026-11-30','2026-12-01','ML',50,0)
  where currency='BRL'),1::bigint,'payment, refund and return joins do not duplicate report groups');

reset role;
create function pg_temp.explain_json(query text) returns jsonb language plpgsql as $$
declare result json; begin execute 'explain (format json,costs off) '||query into result; return result::jsonb; end$$;
set local enable_seqscan=off;
select matches(pg_temp.explain_json($q$select o.id from public.orders o
  where o.organization_id=md5('inv-org')::uuid and o.sales_recognized_at>='2026-11-29' and o.sales_recognized_at<'2026-11-30'$q$)::text,
  'orders_sales_recognition_reporting_idx','recognition-period predicate uses the bounded reporting index');
select matches(pg_temp.explain_json($q$select r.id from public.order_refunds r
  where r.organization_id=md5('inv-org')::uuid and r.occurred_at>='2026-11-29' and r.occurred_at<'2026-11-30'$q$)::text,
  'order_refunds_reporting_idx','refund-period predicate uses the bounded reporting index');
select matches(pg_get_functiondef('public.report_sales(uuid,date,date,text,integer,integer)'::regprocedure),
  'o.sales_recognized_at>=b.start_at and o.sales_recognized_at<b.end_at','sales RPC bounds recognized orders before aggregation');
select matches(pg_get_functiondef('public.report_profitability(uuid,date,date,text,integer,integer)'::regprocedure),
  'r.occurred_at>=b.start_at and r.occurred_at<b.end_at','profit RPC bounds refund facts before aggregation');
select * from finish();
rollback;
