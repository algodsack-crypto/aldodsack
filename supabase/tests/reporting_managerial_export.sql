begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
\ir fixtures/inventory.psql
update organization_members set business_role='manager';

select plan(10);
select has_function('public','export_sales_orders',array['uuid','date','date','text','integer','integer'],
  'managerial order export RPC exists');

insert into customers(id,organization_id,channel,external_customer_id,name,email,phone)
values(md5('xml-customer')::uuid,md5('inv-org')::uuid,'ML','CUSTOMER-XML','Cliente & Cia','cliente@example.com','11999999999');
insert into orders(id,organization_id,channel,external_order_id,status,created_at,customer_id,currency,subtotal_minor,
  discount_minor,fee_minor,freight_minor,tax_minor,total_minor,inventory_state)
values(md5('xml-order')::uuid,md5('inv-org')::uuid,'ML','XML-ORDER-1','paid','2026-12-07 12:00Z',
  md5('xml-customer')::uuid,'BRL',10990,100,990,500,0,10390,'captured');
insert into order_items(organization_id,order_id,variation_id,warehouse_id,quantity,sku_snapshot,title,unit_price_minor,
  discount_minor,fee_minor,freight_minor,tax_minor,total_minor,cost_snapshot_minor,currency)
values(md5('inv-org')::uuid,md5('xml-order')::uuid,md5('inv-var')::uuid,md5('origem')::uuid,2,'SKU-XML',
  'Manta XML',5495,100,990,500,0,10390,2000,'BRL');
insert into order_payments(id,organization_id,order_id,provider,external_payment_id,status,amount_minor,refunded_minor,
  currency,external_version,occurred_at)
values(md5('xml-payment')::uuid,md5('inv-org')::uuid,md5('xml-order')::uuid,'Mercado Livre','PAY-XML',
  'partially_refunded',10390,1000,'BRL',1,'2026-12-07 12:05Z');
insert into order_refunds(organization_id,order_id,payment_id,external_refund_id,amount_minor,currency,occurred_at)
values(md5('inv-org')::uuid,md5('xml-order')::uuid,md5('xml-payment')::uuid,'REF-XML',1000,'BRL','2026-12-08 12:00Z');

set local role authenticated;
select set_config('request.jwt.claim.sub',md5('inv-user')::text,true);
select is((select count(*) from export_sales_orders(md5('inv-org')::uuid,'2026-12-07','2026-12-14',null,500,0)),
  1::bigint,'export includes every recognized order in the selected local period');
select is((select order_data->>'external_order_id' from export_sales_orders(md5('inv-org')::uuid,'2026-12-07','2026-12-14',null,500,0)),
  'XML-ORDER-1','export identifies the marketplace order');
select is((select order_data->'customer'->>'name' from export_sales_orders(md5('inv-org')::uuid,'2026-12-07','2026-12-14',null,500,0)),
  'Cliente & Cia','export includes customer data');
select is((select order_data->'items'->0->>'sku' from export_sales_orders(md5('inv-org')::uuid,'2026-12-07','2026-12-14',null,500,0)),
  'SKU-XML','export includes item and SKU data');
select is((select (order_data->>'refunded_minor')::bigint from export_sales_orders(md5('inv-org')::uuid,'2026-12-07','2026-12-14',null,500,0)),
  1000::bigint,'export exposes the order refund total');
select is((select total_count from export_sales_orders(md5('inv-org')::uuid,'2026-12-07','2026-12-14','ML',500,0)),
  1::bigint,'channel filter and total count match the selected export');
select is((select count(*) from export_sales_orders(md5('inv-org')::uuid,'2026-12-07','2026-12-14','Shopee',500,0)),
  0::bigint,'channel filter excludes orders from other channels');
select throws_ok($$select * from export_sales_orders(md5('inv-org')::uuid,'2026-12-07','2026-12-14',null,501,0)$$,
  '22023',null,'managerial export pagination is bounded');
reset role;
update organization_members set business_role='viewer';
set local role authenticated;
select set_config('request.jwt.claim.sub',md5('inv-user')::text,true);
select throws_ok($$select * from export_sales_orders(md5('inv-org')::uuid,'2026-12-07','2026-12-14',null,500,0)$$,
  '42501',null,'users without report export permission cannot download managerial order data');

select * from finish();
rollback;
