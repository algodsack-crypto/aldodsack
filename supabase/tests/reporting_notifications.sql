begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
\ir fixtures/inventory.psql
update organization_members set business_role='manager';

select plan(26);
select has_table('public','organization_notifications','organization notifications exist');
select has_table('public','organization_notification_states','per-user notification state exists');
select has_function('public','dashboard_kpis',array['uuid','date','date','text','text'],'dashboard KPI RPC exists');
select has_function('public','report_sales',array['uuid','date','date','text','integer','integer'],'sales report RPC exists');
select has_function('public','report_profitability',array['uuid','date','date','text','integer','integer'],'profit report RPC exists');
select has_function('public','report_inventory',array['uuid','date','date','text','integer','integer'],'inventory report RPC exists');
select has_function('public','report_sync_health',array['uuid','date','date','text','integer','integer'],'sync report RPC exists');
select has_function('public','list_notifications',array['uuid','integer','integer'],'notification feed RPC exists');
select has_function('public','set_notification_state',array['uuid','uuid','text'],'notification state RPC exists');

insert into stock_balances(organization_id,variation_id,warehouse_id,sellable_physical,damaged,average_cost_minor)
values(md5('inv-org')::uuid,md5('inv-var')::uuid,md5('origem')::uuid,8,2,250);
insert into orders(id,organization_id,channel,external_order_id,status,created_at,currency,subtotal_minor,total_minor,inventory_state)
values(md5('report-order')::uuid,md5('inv-org')::uuid,'ML','REPORT-1','paid','2026-11-29 03:30Z','BRL',2000,2000,'captured');
insert into order_items(organization_id,order_id,variation_id,warehouse_id,quantity,sku_snapshot,title,unit_price_minor,total_minor,cost_snapshot_minor,currency)
values(md5('inv-org')::uuid,md5('report-order')::uuid,md5('inv-var')::uuid,md5('origem')::uuid,2,'INV','Produto',1000,2000,250,'BRL');
insert into order_payments(id,organization_id,order_id,provider,external_payment_id,status,amount_minor,currency,external_version,occurred_at)
values(md5('report-payment')::uuid,md5('inv-org')::uuid,md5('report-order')::uuid,'test','pay-report','partially_refunded',2000,'BRL',1,'2026-11-29 03:30Z');
insert into order_refunds(organization_id,order_id,payment_id,external_refund_id,amount_minor,currency,occurred_at)
values(md5('inv-org')::uuid,md5('report-order')::uuid,md5('report-payment')::uuid,'refund-report',500,'BRL','2026-11-30 02:30Z');
insert into organization_notifications(id,organization_id,dedupe_key,kind,severity,title,message)
values(md5('notice')::uuid,md5('inv-org')::uuid,'stock:INV','stock','warning','Estoque baixo','Reponha o SKU INV');

set local role authenticated;
select set_config('request.jwt.claim.sub',md5('inv-user')::text,true);
select is((select gross_revenue_minor from report_sales(md5('inv-org')::uuid,'2026-11-29','2026-11-30','ML',50,0)),2000::bigint,
  'capture is recognized in the organization local period');
select is((select refunds_minor from report_sales(md5('inv-org')::uuid,'2026-11-29','2026-11-30','ML',50,0)),500::bigint,
  'refund is recognized by refund event local date');
select is((select net_revenue_minor from report_sales(md5('inv-org')::uuid,'2026-11-29','2026-11-30','ML',50,0)),1500::bigint,
  'net revenue subtracts refunds');
select is((select captured_cost_minor from report_profitability(md5('inv-org')::uuid,'2026-11-29','2026-11-30','ML',50,0)),500::bigint,
  'profitability uses immutable captured unit cost');
select is((select stock_value_base_minor from report_inventory(md5('inv-org')::uuid,'2026-11-01','2026-12-01',null,50,0)),2000::bigint,
  'sellable stock valuation excludes damaged quantity');
select is((select damaged_value_base_minor from report_inventory(md5('inv-org')::uuid,'2026-11-01','2026-12-01',null,50,0)),500::bigint,
  'damaged inventory value is separate');
select is((dashboard_kpis(md5('inv-org')::uuid,'2026-11-29','2026-11-30','ML','BRL')->>'gross_revenue_minor')::bigint,2000::bigint,
  'dashboard recognizes captured revenue');
select is((dashboard_kpis(md5('inv-org')::uuid,'2026-11-29','2026-11-30','ML','BRL')->>'profit_minor')::bigint,1000::bigint,
  'dashboard subtracts refund-period value and captured cost');
select is(dashboard_kpis(md5('inv-org')::uuid,'2026-11-29','2026-11-30','ML','BRL')->'top_products'->0->>'label','Produto',
  'dashboard exposes top products');
select is((select count(*) from list_notifications(md5('inv-org')::uuid,50,0)),1::bigint,'member sees its notification');
select lives_ok($$select set_notification_state(md5('inv-org')::uuid,md5('notice')::uuid,'read')$$,'notification can be marked read');
select ok((select read_at is not null from list_notifications(md5('inv-org')::uuid,50,0)),'read state is retained');
select throws_ok($$select * from report_sales(md5('inv-org')::uuid,'2026-11-29','2026-11-29',null,50,0)$$,
  '22023',null,'empty period is rejected');
select throws_ok($$select * from report_sales(md5('outside')::uuid,'2026-11-01','2026-12-01',null,50,0)$$,
  '42501',null,'guessed organization is denied');
select throws_ok($$select * from report_sales(md5('inv-org')::uuid,'2026-11-01','2026-12-01',null,501,0)$$,
  '22023',null,'report pagination is bounded');
select throws_ok($$insert into organization_notifications(organization_id,dedupe_key,kind,title,message)
  values(md5('inv-org')::uuid,'stock:INV','stock','Duplicada','Duplicada')$$,
  '42501',null,'authenticated clients cannot bypass notification dedupe or write feed rows');
reset role;
insert into orders(id,organization_id,channel,external_order_id,status,created_at,currency,subtotal_minor,total_minor,inventory_state)
values(md5('report-usd-order')::uuid,md5('inv-org')::uuid,'Shopee','REPORT-USD','paid','2026-11-29 12:00Z','USD',1000,1000,'captured');
insert into order_items(organization_id,order_id,variation_id,warehouse_id,quantity,sku_snapshot,title,unit_price_minor,total_minor,cost_snapshot_minor,currency)
values(md5('inv-org')::uuid,md5('report-usd-order')::uuid,md5('inv-var')::uuid,md5('origem')::uuid,1,'INV','Produto',1000,1000,250,'USD');
insert into order_payments(organization_id,order_id,provider,external_payment_id,status,amount_minor,currency,external_version,occurred_at)
values(md5('inv-org')::uuid,md5('report-usd-order')::uuid,'test','pay-report-usd','captured',1000,'USD',1,'2026-11-29 12:00Z');
set local role authenticated;
select set_config('request.jwt.claim.sub',md5('inv-user')::text,true);
select is((select count(distinct currency) from report_sales(md5('inv-org')::uuid,'2026-11-29','2026-11-30',null,50,0)),2::bigint,
  'report totals remain separated by ISO currency');
select * from finish();
rollback;
