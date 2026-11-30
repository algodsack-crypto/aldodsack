begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
\ir fixtures/inventory.psql
update organization_members set business_role='manager';

insert into organizations(id,name) values(md5('other-order-org')::uuid,'Outra operação');
insert into auth.users(id) values(md5('other-order-user')::uuid);
insert into profiles(id,display_name) values(md5('other-order-user')::uuid,'Outro usuário');
insert into organization_members(organization_id,user_id,role,business_role)
values(md5('other-order-org')::uuid,md5('other-order-user')::uuid,'owner','administrator');
insert into products(id,organization_id,name)
values(md5('other-order-product')::uuid,md5('other-order-org')::uuid,'Produto externo');
insert into variations(id,organization_id,product_id,sku)
values(md5('other-order-variation')::uuid,md5('other-order-org')::uuid,md5('other-order-product')::uuid,'OUTSIDE');
insert into warehouses(id,organization_id,name)
values(md5('other-order-warehouse')::uuid,md5('other-order-org')::uuid,'Externo');

select plan(59);
select has_table('public','customers','normalized customers exist');
select has_table('public','customer_addresses','customer addresses exist');
select has_table('public','order_payments','payments exist');
select has_table('public','order_shipments','shipments exist');
select has_table('public','order_returns','returns exist');
select has_table('public','order_refunds','refunds exist');
select has_table('public','order_notes','notes exist');
select has_function('public','ingest_order_snapshot',array['jsonb'],'order snapshot RPC exists');
select has_function('public','record_payment_event',array['jsonb'],'payment event RPC exists');
select has_function('public','record_return_event',array['jsonb'],'return event RPC exists');
select has_function('public','search_orders',array['uuid','timestamptz','timestamptz','text','text','text','text','integer'],'bounded search RPC exists');
select has_function('public','get_order_details',array['uuid','uuid'],'detail RPC exists');
select has_function('public','add_order_note',array['uuid','uuid','text'],'note RPC exists');

set local role authenticated;
select set_config('request.jwt.claim.sub',md5('inv-user')::uuid::text,true);
select lives_ok($$select stock_receipt(md5('inv-org')::uuid,md5('inv-var')::uuid,md5('origem')::uuid,
  10,250,'purchase','order-stock','Estoque para pedidos')$$,'stock fixture');

create function pg_temp.snapshot(external_id text,event_id text,event_version bigint,event_status text,event_time timestamptz)
returns uuid language sql as $$
select ingest_order_snapshot(jsonb_build_object(
  'organization_id',md5('inv-org')::uuid,'event_id',event_id,'version',event_version,
  'occurred_at',event_time,'channel','ML','external_order_id',external_id,'status',event_status,
  'currency','BRL','customer',jsonb_build_object('external_id','buyer-1','name','Cliente Teste','email','cliente@example.test'),
  'shipping_address',jsonb_build_object('label','Entrega','line1','Rua Um, 10','city','São Paulo','region','SP','postal_code','01000-000','country_code','BR'),
  'totals',jsonb_build_object('subtotal_minor',2000,'discount_minor',100,'fee_minor',200,'freight_minor',300,'tax_minor',50,'total_minor',2450),
  'items',jsonb_build_array(jsonb_build_object('variation_id',md5('inv-var')::uuid,'warehouse_id',md5('origem')::uuid,
    'sku','INV','title','Produto','quantity',2,'unit_price_minor',1000,'discount_minor',100,'fee_minor',200,
    'freight_minor',300,'tax_minor',50,'total_minor',2450)),
  'shipment',jsonb_build_object('external_shipment_id','ship-'||external_id,'status',case when event_status='shipped' then 'shipped' when event_status='confirmed' then 'ready' else 'pending' end,
    'carrier','Correios','tracking_code','BR123')
))$$;

select lives_ok($$select pg_temp.snapshot('ORDER-1','order-1',1,'pending','2026-11-29 10:00Z')$$,'pending order reserves stock');
select is((select array[physical,reserved,available] from stock_balances where variation_id=md5('inv-var')::uuid),
  array[10,2,8]::bigint[],'pending snapshot reserves without capture');
select is(pg_temp.snapshot('ORDER-1','order-1',1,'pending','2026-11-29 10:00Z'),
  (select id from orders where external_order_id='ORDER-1'),'identical order replay returns original');
select is((select count(*) from order_ingestion_events where external_event_id='order-1'),1::bigint,'order replay stores one event');
select is((select total_minor from orders where external_order_id='ORDER-1'),2450::bigint,'explicit commercial total retained');
select is((select cost_snapshot_minor from order_items i join orders o on o.id=i.order_id where o.external_order_id='ORDER-1'),null::bigint,'cost not captured while pending');
select lives_ok($$select pg_temp.snapshot('ORDER-1','order-2',2,'confirmed','2026-11-29 10:05Z')$$,'pending order confirms');

select lives_ok($$select record_payment_event(jsonb_build_object('organization_id',md5('inv-org')::uuid,'event_id','pay-1','version',1,
  'occurred_at','2026-11-29T10:06:00Z','channel','ML','external_order_id','ORDER-1','provider','mercado_pago',
  'external_payment_id','payment-1','status','pending','amount_minor',2450,'currency','BRL'))$$,'payment starts pending');
select lives_ok($$select record_payment_event(jsonb_build_object('organization_id',md5('inv-org')::uuid,'event_id','pay-2','version',2,
  'occurred_at','2026-11-29T10:07:00Z','channel','ML','external_order_id','ORDER-1','provider','mercado_pago',
  'external_payment_id','payment-1','status','authorized','amount_minor',2450,'currency','BRL'))$$,'payment authorizes');
select lives_ok($$select record_payment_event(jsonb_build_object('organization_id',md5('inv-org')::uuid,'event_id','pay-3','version',3,
  'occurred_at','2026-11-29T10:08:00Z','channel','ML','external_order_id','ORDER-1','provider','mercado_pago',
  'external_payment_id','payment-1','status','captured','amount_minor',2450,'currency','BRL'))$$,'captured payment captures reservation');
select is((select array[physical,reserved,available] from stock_balances where variation_id=md5('inv-var')::uuid),
  array[8,0,8]::bigint[],'capture preserves reservation lifecycle');
select is((select cost_snapshot_minor from order_items i join orders o on o.id=i.order_id where o.external_order_id='ORDER-1'),250::bigint,'capture snapshots immutable unit cost');
reset role;
select throws_ok($$update order_items set cost_snapshot_minor=999 where order_id=(select id from orders where external_order_id='ORDER-1')$$,
  '23514',null,'captured cost snapshot is immutable');
set local role authenticated;

select lives_ok($$select record_payment_event(jsonb_build_object('organization_id',md5('inv-org')::uuid,'event_id','refund-1','version',4,
  'occurred_at','2026-11-29T10:09:00Z','channel','ML','external_order_id','ORDER-1','provider','mercado_pago',
  'external_payment_id','payment-1','status','partially_refunded','amount_minor',2450,'currency','BRL',
  'refund',jsonb_build_object('external_refund_id','r-1','amount_minor',500)))$$,'partial refund recorded');
select is((select refunded_minor from order_payments where external_payment_id='payment-1'),500::bigint,'partial refund amount accumulated');
select is((select status::text from order_payments where external_payment_id='payment-1'),'partially_refunded','partial refund status explicit');
select is((select physical from stock_balances where variation_id=md5('inv-var')::uuid),8::bigint,'refund never restores stock');
select is(record_payment_event(jsonb_build_object('organization_id',md5('inv-org')::uuid,'event_id','refund-1','version',4,
  'occurred_at','2026-11-29T10:09:00Z','channel','ML','external_order_id','ORDER-1','provider','mercado_pago',
  'external_payment_id','payment-1','status','partially_refunded','amount_minor',2450,'currency','BRL',
  'refund',jsonb_build_object('external_refund_id','r-1','amount_minor',500))),
  (select id from order_payments where external_payment_id='payment-1'),'refund replay returns payment');
select is((select count(*) from order_refunds),1::bigint,'refund replay inserts once');
select throws_ok($$select record_payment_event(jsonb_build_object('organization_id',md5('inv-org')::uuid,'event_id','refund-too-large','version',5,
  'occurred_at','2026-11-29T10:10:00Z','channel','ML','external_order_id','ORDER-1','provider','mercado_pago',
  'external_payment_id','payment-1','status','refunded','amount_minor',2450,'currency','BRL',
  'refund',jsonb_build_object('external_refund_id','r-2','amount_minor',3000)))$$,'23514',null,'refund cannot exceed captured amount');

select lives_ok($$select pg_temp.snapshot('ORDER-1','order-3',3,'shipped','2026-11-29 10:11Z')$$,'paid order ships');
create function pg_temp.return_event(event_id text,event_version bigint,event_status text,event_time timestamptz)
returns uuid language sql as $$
select record_return_event(jsonb_build_object('organization_id',md5('inv-org')::uuid,'event_id',event_id,'version',event_version,
  'occurred_at',event_time,'channel','ML','external_order_id','ORDER-1','external_return_id','return-1','status',event_status,
  'items',jsonb_build_array(jsonb_build_object('variation_id',md5('inv-var')::uuid,'warehouse_id',md5('origem')::uuid,'quantity',2,'reason','Arrependimento'))))$$;
select lives_ok($$select pg_temp.return_event('ret-1',1,'requested','2026-11-29 10:12Z')$$,'return requested after shipment');
select lives_ok($$select pg_temp.return_event('ret-2',2,'authorized','2026-11-29 10:13Z')$$,'return authorized');
select lives_ok($$select pg_temp.return_event('ret-3',3,'in_transit','2026-11-29 10:14Z')$$,'return in transit');
select lives_ok($$select pg_temp.return_event('ret-4',4,'received','2026-11-29 10:15Z')$$,'return received');
select lives_ok($$select pg_temp.return_event('ret-5',5,'inspected','2026-11-29 10:16Z')$$,'return inspected');
select lives_ok($$select pg_temp.return_event('ret-6',6,'accepted','2026-11-29 10:17Z')$$,'accepted return restores stock');
select is((select physical from stock_balances where variation_id=md5('inv-var')::uuid),10::bigint,'accepted return restores stock once');
select is(pg_temp.return_event('ret-6',6,'accepted','2026-11-29 10:17Z'),
  (select id from order_returns where external_return_id='return-1'),'accepted return replay returns original');
select is((select physical from stock_balances where variation_id=md5('inv-var')::uuid),10::bigint,'accepted return replay does not restore twice');
select is((select count(*) from stock_movements where idempotency_key like 'return:%'),1::bigint,'accepted return has one restore movement');

select lives_ok($$select pg_temp.snapshot('ORDER-CANCEL','cancel-1',1,'pending','2026-11-29 11:00Z')$$,'second order reserves');
select lives_ok($$select pg_temp.snapshot('ORDER-CANCEL','cancel-2',2,'cancelled','2026-11-29 11:01Z')$$,'uncaptured cancellation releases');
select is((select reserved from stock_balances where variation_id=md5('inv-var')::uuid),0,'cancellation releases reservation');
select lives_ok($$select pg_temp.snapshot('ORDER-REVIEW','review-1',1,'pending','2026-11-29 12:00Z')$$,'review fixture');
select lives_ok($$select pg_temp.snapshot('ORDER-REVIEW','review-3',3,'shipped','2026-11-29 12:02Z')$$,'out-of-order snapshot is retained for review');
select is((select status::text from orders where external_order_id='ORDER-REVIEW'),'pending','invalid transition preserves canonical status for review');
select is((select external_version from orders where external_order_id='ORDER-REVIEW'),1::bigint,'invalid transition cannot advance version');

select throws_ok($$select ingest_order_snapshot(jsonb_build_object('organization_id',md5('inv-org')::uuid,
  'event_id','bad-currency','version',1,'occurred_at','2026-11-29T13:00:00Z','channel','ML',
  'external_order_id','BAD-CURRENCY','status','pending','currency','REAL',
  'totals',jsonb_build_object('subtotal_minor',100,'discount_minor',0,'fee_minor',0,'freight_minor',0,'tax_minor',0,'total_minor',100),
  'items',jsonb_build_array(jsonb_build_object('variation_id',md5('inv-var')::uuid,'warehouse_id',md5('origem')::uuid,
    'sku','INV','title','Produto','quantity',1,'unit_price_minor',100,'discount_minor',0,'fee_minor',0,
    'freight_minor',0,'tax_minor',0,'total_minor',100))))$$,'22023',null,'invalid currency is rejected');

reset role;
select set_config('request.jwt.claim.sub',md5('inv-user')::uuid::text,true);
set local role authenticated;
select throws_ok($$select ingest_order_snapshot(jsonb_build_object('organization_id',md5('inv-org')::uuid,'event_id','cross-tenant','version',1,
  'occurred_at','2026-11-29T14:00:00Z','channel','ML','external_order_id','CROSS','status','pending','currency','BRL',
  'totals',jsonb_build_object('subtotal_minor',100,'discount_minor',0,'fee_minor',0,'freight_minor',0,'tax_minor',0,'total_minor',100),
  'items',jsonb_build_array(jsonb_build_object('variation_id',md5('other-order-variation')::uuid,'warehouse_id',md5('other-order-warehouse')::uuid,
    'sku','OUTSIDE','title','Externo','quantity',1,'unit_price_minor',100,'discount_minor',0,'fee_minor',0,'freight_minor',0,'tax_minor',0,'total_minor',100))))$$,
  '23503',null,'cross-tenant item references are rejected');
select throws_ok($$select get_order_details(md5('other-order-org')::uuid,(select id from orders where external_order_id='ORDER-1'))$$,
  '42501',null,'cross-tenant order detail is denied');
select lives_ok($$select add_order_note(md5('inv-org')::uuid,(select id from orders where external_order_id='ORDER-1'),'Conferido com o cliente')$$,'authorized note');
select is((select count(*) from search_orders(
  md5('inv-org')::uuid,
  (select created_at-interval '1 second' from orders where external_order_id='ORDER-1'),
  (select created_at+interval '1 second' from orders where external_order_id='ORDER-1'),
  'Cliente','INV','ML','shipped',200)),1::bigint,'server filters combine date customer SKU channel and status');
select is((get_order_details(md5('inv-org')::uuid,(select id from orders where external_order_id='ORDER-1'))->'notes'->0->>'body'),'Conferido com o cliente','details include notes');
select throws_ok($$select search_orders(md5('inv-org')::uuid,null,null,null,null,null,null,501)$$,'22023',null,'server result limit is bounded');
select * from finish();
rollback;
