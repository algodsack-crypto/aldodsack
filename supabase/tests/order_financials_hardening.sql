begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
\ir fixtures/inventory.psql
update organization_members set business_role='manager';
insert into warehouses(id,organization_id,name) values(md5('other-warehouse')::uuid,md5('inv-org')::uuid,'Outro');
insert into variations(id,organization_id,product_id,sku) values
  (md5('other-variation')::uuid,md5('inv-org')::uuid,md5('inv-prod')::uuid,'OTHER'),
  (md5('kit-variation')::uuid,md5('inv-org')::uuid,md5('inv-prod')::uuid,'KIT');
insert into kit_components(organization_id,kit_id,component_id,quantity)
values(md5('inv-org')::uuid,md5('kit-variation')::uuid,md5('inv-var')::uuid,2);
select plan(48);
set local role authenticated;
select set_config('request.jwt.claim.sub',md5('inv-user')::uuid::text,true);
select lives_ok($$select stock_receipt(md5('inv-org')::uuid,md5('inv-var')::uuid,md5('origem')::uuid,
  30,250,'purchase','hardening-stock','Estoque')$$,'stock fixture');

create function pg_temp.items(variation uuid,warehouse uuid,quantity integer,total bigint) returns jsonb
language sql immutable as $$select jsonb_build_array(jsonb_build_object('variation_id',variation,'warehouse_id',warehouse,
  'sku','SKU','title','Produto','quantity',quantity,'unit_price_minor',total/quantity,'discount_minor',0,
  'fee_minor',0,'freight_minor',0,'tax_minor',0,'total_minor',total))$$;
create function pg_temp.snapshot(external_id text,event_id text,event_version bigint,event_status text,event_time timestamptz,
  lines jsonb,total bigint) returns uuid language sql as $$select ingest_order_snapshot(jsonb_build_object(
  'organization_id',md5('inv-org')::uuid,'event_id',event_id,'version',event_version,'occurred_at',event_time,
  'channel','ML','external_order_id',external_id,'status',event_status,'currency','BRL',
  'totals',jsonb_build_object('subtotal_minor',total,'discount_minor',0,'fee_minor',0,'freight_minor',0,'tax_minor',0,'total_minor',total),
  'items',lines))$$;
create function pg_temp.payment(external_order text,payment text,event_id text,event_version bigint,event_status text,
  amount bigint,event_time timestamptz,refund jsonb default null) returns uuid language sql as $$
select record_payment_event(jsonb_strip_nulls(jsonb_build_object('organization_id',md5('inv-org')::uuid,'event_id',event_id,
  'version',event_version,'occurred_at',event_time,'channel','ML','external_order_id',external_order,
  'provider','test','external_payment_id',payment,'status',event_status,'amount_minor',amount,'currency','BRL','refund',refund)))$$;
create function pg_temp.return_event(external_order text,external_return text,event_id text,event_version bigint,
  event_status text,event_time timestamptz,lines jsonb) returns uuid language sql as $$
select record_return_event(jsonb_build_object('organization_id',md5('inv-org')::uuid,'event_id',event_id,'version',event_version,
  'occurred_at',event_time,'channel','ML','external_order_id',external_order,'external_return_id',external_return,
  'status',event_status,'items',lines))$$;

select lives_ok($$select pg_temp.snapshot('PAY','pay-order-1',1,'pending','2026-11-29 08:00Z',
  pg_temp.items(md5('inv-var')::uuid,md5('origem')::uuid,2,1000),1000)$$,'payment order reserves');
select lives_ok($$select pg_temp.snapshot('PAY','pay-order-2',2,'confirmed','2026-11-29 08:01Z',
  pg_temp.items(md5('inv-var')::uuid,md5('origem')::uuid,2,1000),1000)$$,'payment order confirms');
select lives_ok($$select pg_temp.payment('PAY','zero','zero-1',1,'pending',0,'2026-11-29 08:02Z')$$,'zero payment pending');
select lives_ok($$select pg_temp.payment('PAY','zero','zero-2',2,'authorized',0,'2026-11-29 08:03Z')$$,'zero payment authorized');
select lives_ok($$select pg_temp.payment('PAY','zero','zero-3',3,'captured',0,'2026-11-29 08:04Z')$$,'zero payment captured record');
select is((select status::text||':'||inventory_state from orders where external_order_id='PAY'),'confirmed:reserved','zero capture does not pay or capture order');
select lives_ok($$select pg_temp.payment('PAY','part','part-1',1,'pending',400,'2026-11-29 08:05Z')$$,'partial payment pending');
select lives_ok($$select pg_temp.payment('PAY','part','part-2',2,'authorized',400,'2026-11-29 08:06Z')$$,'partial payment authorized');
select lives_ok($$select pg_temp.payment('PAY','part','part-3',3,'captured',400,'2026-11-29 08:07Z')$$,'partial payment captured record');
select is((select status::text||':'||inventory_state from orders where external_order_id='PAY'),'confirmed:reserved','partial aggregate does not capture stock');
select lives_ok($$select pg_temp.payment('PAY','rest','rest-1',1,'pending',600,'2026-11-29 08:08Z')$$,'remainder pending');
select lives_ok($$select pg_temp.payment('PAY','rest','rest-2',2,'authorized',600,'2026-11-29 08:09Z')$$,'remainder authorized');
select lives_ok($$select pg_temp.payment('PAY','rest','rest-3',3,'captured',600,'2026-11-29 08:10Z')$$,'aggregate reaches order total');
select is((select status::text||':'||inventory_state from orders where external_order_id='PAY'),'paid:captured','aggregate captured total pays and captures once');
select throws_ok($$select pg_temp.payment('PAY','rest','bad-refund',4,'refunded',600,'2026-11-29 08:11Z',
  '{"external_refund_id":"bad","amount_minor":100}')$$,'23514',null,'refunded status requires full refunded amount');
select lives_ok($$select pg_temp.payment('PAY','rest','partial-refund',4,'partially_refunded',600,'2026-11-29 08:11Z',
  '{"external_refund_id":"partial","amount_minor":100}')$$,'partial status accepts strict partial amount');
select throws_ok($$select pg_temp.payment('PAY','rest','bad-partial-refund',5,'partially_refunded',600,'2026-11-29 08:12Z',
  '{"external_refund_id":"full-as-partial","amount_minor":500}')$$,'23514',null,'partial status rejects fully refunded amount');

select lives_ok($$select pg_temp.snapshot('RETURN','return-order-1',1,'pending','2026-11-29 09:00Z',
  pg_temp.items(md5('inv-var')::uuid,md5('origem')::uuid,2,1000),1000)$$,'return order pending');
select lives_ok($$select pg_temp.snapshot('RETURN','return-order-2',2,'confirmed','2026-11-29 09:01Z',
  pg_temp.items(md5('inv-var')::uuid,md5('origem')::uuid,2,1000),1000)$$,'return order confirmed');
select lives_ok($$select pg_temp.snapshot('RETURN','return-order-3',3,'paid','2026-11-29 09:02Z',
  pg_temp.items(md5('inv-var')::uuid,md5('origem')::uuid,2,1000),1000)$$,'return order paid');
select lives_ok($$select pg_temp.snapshot('RETURN','return-order-4',4,'shipped','2026-11-29 09:03Z',
  pg_temp.items(md5('inv-var')::uuid,md5('origem')::uuid,2,1000),1000)$$,'return order shipped');
select throws_ok($$select pg_temp.return_event('RETURN','wrong-sku','wrong-sku-1',1,'requested','2026-11-29 09:04Z',
  jsonb_build_array(jsonb_build_object('variation_id',md5('other-variation')::uuid,'warehouse_id',md5('origem')::uuid,'quantity',1)))$$,
  '23514',null,'return rejects unrelated SKU');
select throws_ok($$select pg_temp.return_event('RETURN','wrong-place','wrong-place-1',1,'requested','2026-11-29 09:04Z',
  jsonb_build_array(jsonb_build_object('variation_id',md5('inv-var')::uuid,'warehouse_id',md5('other-warehouse')::uuid,'quantity',1)))$$,
  '23514',null,'return rejects unrelated warehouse');
select throws_ok($$select pg_temp.return_event('RETURN','too-many','too-many-1',1,'requested','2026-11-29 09:04Z',
  jsonb_build_array(jsonb_build_object('variation_id',md5('inv-var')::uuid,'warehouse_id',md5('origem')::uuid,'quantity',3)))$$,
  '23514',null,'return rejects quantity above sold line');
select lives_ok($$select pg_temp.snapshot('RETURN','return-cost-tamper',5,'delivered','2026-11-29 09:04Z',
  (select jsonb_agg(value||jsonb_build_object('cost_snapshot_minor',999)) from jsonb_array_elements(
    pg_temp.items(md5('inv-var')::uuid,md5('origem')::uuid,2,1000))),1000)$$,
  'provider snapshot cost tamper is retained for review');
select is((select status::text||':'||external_version from orders where external_order_id='RETURN'),'shipped:4',
  'provider cannot change server-owned captured cost snapshot');
select lives_ok($$do $block$declare lines jsonb:=jsonb_build_array(jsonb_build_object('variation_id',md5('inv-var')::uuid,
  'warehouse_id',md5('origem')::uuid,'quantity',1)); begin
  perform pg_temp.return_event('RETURN','valid-return','valid-return-1',1,'requested','2026-11-29 09:05Z',lines);
  perform pg_temp.return_event('RETURN','valid-return','valid-return-2',2,'authorized','2026-11-29 09:06Z',lines);
  perform pg_temp.return_event('RETURN','valid-return','valid-return-3',3,'in_transit','2026-11-29 09:07Z',lines);
  perform pg_temp.return_event('RETURN','valid-return','valid-return-4',4,'received','2026-11-29 09:08Z',lines);
  perform pg_temp.return_event('RETURN','valid-return','valid-return-5',5,'inspected','2026-11-29 09:09Z',lines);
  perform pg_temp.return_event('RETURN','valid-return','valid-return-6',6,'accepted','2026-11-29 09:10Z',lines);
end $block$;$$,'valid accepted return restores sold line');
select lives_ok($$do $block$declare lines jsonb:=jsonb_build_array(jsonb_build_object('variation_id',md5('inv-var')::uuid,
  'warehouse_id',md5('origem')::uuid,'quantity',2)); begin
  perform pg_temp.return_event('RETURN','over-return','over-return-1',1,'requested','2026-11-29 09:11Z',lines);
  perform pg_temp.return_event('RETURN','over-return','over-return-2',2,'authorized','2026-11-29 09:12Z',lines);
  perform pg_temp.return_event('RETURN','over-return','over-return-3',3,'in_transit','2026-11-29 09:13Z',lines);
  perform pg_temp.return_event('RETURN','over-return','over-return-4',4,'received','2026-11-29 09:14Z',lines);
  perform pg_temp.return_event('RETURN','over-return','over-return-5',5,'inspected','2026-11-29 09:15Z',lines);
end $block$;$$,'second return reaches inspection');
select throws_ok($$select pg_temp.return_event('RETURN','over-return','over-return-6',6,'accepted','2026-11-29 09:16Z',
  jsonb_build_array(jsonb_build_object('variation_id',md5('inv-var')::uuid,'warehouse_id',md5('origem')::uuid,'quantity',2)))$$,
  '23514',null,'aggregate accepted returns cannot exceed sold quantity');

select lives_ok($$do $block$declare lines jsonb:=pg_temp.items(md5('kit-variation')::uuid,md5('origem')::uuid,2,1000); begin
  perform pg_temp.snapshot('KIT-ORDER','kit-order-1',1,'pending','2026-11-29 09:20Z',lines,1000);
  perform pg_temp.snapshot('KIT-ORDER','kit-order-2',2,'confirmed','2026-11-29 09:21Z',lines,1000);
  perform pg_temp.snapshot('KIT-ORDER','kit-order-3',3,'paid','2026-11-29 09:22Z',lines,1000);
  perform pg_temp.snapshot('KIT-ORDER','kit-order-4',4,'shipped','2026-11-29 09:23Z',lines,1000);
end $block$;$$,'kit order sells expanded components');
select lives_ok($$do $block$declare lines jsonb:=jsonb_build_array(jsonb_build_object('variation_id',md5('kit-variation')::uuid,
  'warehouse_id',md5('origem')::uuid,'quantity',1)); begin
  perform pg_temp.return_event('KIT-ORDER','kit-return','kit-return-1',1,'requested','2026-11-29 09:24Z',lines);
  perform pg_temp.return_event('KIT-ORDER','kit-return','kit-return-2',2,'authorized','2026-11-29 09:25Z',lines);
  perform pg_temp.return_event('KIT-ORDER','kit-return','kit-return-3',3,'in_transit','2026-11-29 09:26Z',lines);
  perform pg_temp.return_event('KIT-ORDER','kit-return','kit-return-4',4,'received','2026-11-29 09:27Z',lines);
  perform pg_temp.return_event('KIT-ORDER','kit-return','kit-return-5',5,'inspected','2026-11-29 09:28Z',lines);
  perform pg_temp.return_event('KIT-ORDER','kit-return','kit-return-6',6,'accepted','2026-11-29 09:29Z',lines);
end $block$;$$,'accepted kit return expands to components');
select is((select count(*) from stock_movements where idempotency_key like 'return:%' and variation_id=md5('kit-variation')::uuid),
  0::bigint,'kit return never moves kit SKU directly');
select is((select quantity from stock_movements where idempotency_key like
  'return:'||(select id from order_returns where external_return_id='kit-return')::text||':%'
  and variation_id=md5('inv-var')::uuid),2,'one returned kit restores two components');

select lives_ok($$select pg_temp.snapshot('CHANGE','change-1',1,'pending','2026-11-29 10:00Z',
  pg_temp.items(md5('inv-var')::uuid,md5('origem')::uuid,1,500),500)$$,'change fixture pending');
select lives_ok($$select pg_temp.snapshot('CHANGE','change-invalid',3,'confirmed','2026-11-29 10:02Z',
  pg_temp.items(md5('inv-var')::uuid,md5('origem')::uuid,1,900),900)$$,'changed line price and totals are retained for review');
select is((select status::text||':'||external_version||':'||total_minor from orders where external_order_id='CHANGE'),
  'pending:1:500','changed line cannot mutate canonical order');
select lives_ok($$select pg_temp.snapshot('CHANGE','change-valid',2,'confirmed','2026-11-29 10:01Z',
  pg_temp.items(md5('inv-var')::uuid,md5('origem')::uuid,1,500),500)$$,'valid event proceeds after rejected newer event');
select is((select status::text||':'||external_version from orders where external_order_id='CHANGE'),'confirmed:2','canonical state advances without terminal review status');
select lives_ok($$select pg_temp.payment('CHANGE','stale-payment','stale-payment-1',1,'pending',500,'2026-11-29 10:03Z')$$,
  'stale payment fixture');
select lives_ok($$select pg_temp.payment('CHANGE','stale-payment','stale-payment-old',1,'authorized',500,'2026-11-29 10:02Z')$$,
  'stale payment event is retained for review');
select is((select p.status::text||':'||o.status::text from order_payments p join orders o on o.id=p.order_id
  where p.external_payment_id='stale-payment'),'pending:confirmed','stale payment preserves canonical payment and order');
select lives_ok($$select pg_temp.payment('CHANGE','stale-payment','stale-payment-2',2,'authorized',500,'2026-11-29 10:04Z')$$,
  'valid payment proceeds after stale event');
select is((select status::text from order_payments where external_payment_id='stale-payment'),'authorized','payment canonical state advances');
select is((select count(*) from order_ingestion_events where external_event_id in('change-invalid','stale-payment-old') and not accepted),
  2::bigint,'rejected events remain reviewable');
select throws_ok($$select ingest_order_snapshot(jsonb_build_object('organization_id',md5('inv-org')::uuid,
  'event_id','initial-bad-totals','version',1,'occurred_at','2026-11-29T11:00:00Z','channel','ML',
  'external_order_id','INITIAL-BAD','status','pending','currency','BRL',
  'totals',jsonb_build_object('subtotal_minor',700,'discount_minor',0,'fee_minor',0,'freight_minor',0,'tax_minor',0,'total_minor',700),
  'items',pg_temp.items(md5('inv-var')::uuid,md5('origem')::uuid,1,500)))$$,
  '23514',null,'initial snapshot rejects totals inconsistent with lines');
reset role;
insert into orders(id,organization_id,channel,external_order_id,status,currency,subtotal_minor,total_minor,external_version,last_event_at)
values(md5('legacy-total-order')::uuid,md5('inv-org')::uuid,'ML','LEGACY-TOTAL','pending','BRL',700,700,1,'2026-11-29 11:10Z');
insert into order_items(organization_id,order_id,variation_id,warehouse_id,quantity,sku_snapshot,title,unit_price_minor,total_minor,currency)
values(md5('inv-org')::uuid,md5('legacy-total-order')::uuid,md5('inv-var')::uuid,md5('origem')::uuid,1,'SKU','Produto',500,500,'BRL');
set local role authenticated;
select set_config('request.jwt.claim.sub',md5('inv-user')::uuid::text,true);
select lives_ok($$select pg_temp.snapshot('LEGACY-TOTAL','legacy-total-change',2,'confirmed','2026-11-29 11:11Z',
  pg_temp.items(md5('inv-var')::uuid,md5('origem')::uuid,1,500),500)$$,
  'later snapshot with changed order totals is retained for review');
select is((select status::text||':'||external_version||':'||subtotal_minor||':'||total_minor from orders
  where external_order_id='LEGACY-TOTAL'),'pending:1:700:700','later snapshot cannot replace canonical order totals');
select * from finish();
rollback;
