begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
\ir fixtures/inventory.psql
update organization_members set business_role='manager';
select plan(8);

set local role authenticated;
select set_config('request.jwt.claim.sub',md5('inv-user')::uuid::text,true);
do $$begin perform stock_receipt(md5('inv-org')::uuid,md5('inv-var')::uuid,md5('origem')::uuid,
  2,250,'purchase','financial-recovery-stock','Estoque para recuperação'); end$$;
do $$begin perform ingest_order_snapshot(jsonb_build_object(
  'organization_id',md5('inv-org')::uuid,'event_id','recovery-order-1','version',1,
  'occurred_at','2026-12-15T10:00:00Z','channel','ML','external_order_id','RECOVERY-1','status','pending','currency','BRL',
  'totals',jsonb_build_object('subtotal_minor',0,'discount_minor',0,'fee_minor',0,'freight_minor',0,'tax_minor',0,'total_minor',0),
  'items',jsonb_build_array(jsonb_build_object('variation_id',md5('inv-var')::uuid,'warehouse_id',md5('origem')::uuid,
    'sku','INV','title','Produto','quantity',1,'unit_price_minor',0,'discount_minor',0,'fee_minor',0,
    'freight_minor',0,'tax_minor',0,'total_minor',0)))); end$$;
reset role;

select lives_ok($$select order_private.refresh_order_financial_lines(jsonb_build_object(
  'organization_id',md5('inv-org')::uuid,'channel','ML','external_order_id','RECOVERY-1','currency','BRL',
  'totals',jsonb_build_object('subtotal_minor',2495,'discount_minor',0,'fee_minor',0,'freight_minor',0,'tax_minor',0,'total_minor',2495),
  'items',jsonb_build_array(jsonb_build_object('variation_id',md5('inv-var')::uuid,'warehouse_id',md5('origem')::uuid,
    'sku','INV','title','Produto recuperado','quantity',1,'unit_price_minor',2495,'discount_minor',0,'fee_minor',0,
    'freight_minor',0,'tax_minor',0,'total_minor',2495))))$$,'zero-valued imported order can be financially repaired');
select is((select total_minor from orders where external_order_id='RECOVERY-1'),2495::bigint,'order total is repaired');
select is((select unit_price_minor from order_items i join orders o on o.id=i.order_id
  where o.external_order_id='RECOVERY-1'),2495::bigint,'order line price is repaired');
select throws_ok($$select order_private.refresh_order_financial_lines(jsonb_build_object(
  'organization_id',md5('inv-org')::uuid,'channel','ML','external_order_id','RECOVERY-1','currency','BRL',
  'totals',jsonb_build_object('subtotal_minor',3000,'discount_minor',0,'fee_minor',0,'freight_minor',0,'tax_minor',0,'total_minor',3000),
  'items',jsonb_build_array(jsonb_build_object('variation_id',md5('inv-var')::uuid,'warehouse_id',md5('origem')::uuid,
    'sku','INV','title','Produto','quantity',1,'unit_price_minor',3000,'discount_minor',0,'fee_minor',0,
    'freight_minor',0,'tax_minor',0,'total_minor',3000))))$$,'23514',null,'nonzero financial values cannot be overwritten');

set local role authenticated;
do $$begin perform ingest_order_snapshot(jsonb_build_object(
  'organization_id',md5('inv-org')::uuid,'event_id','recovery-order-2','version',2,
  'occurred_at','2026-12-15T10:01:00Z','channel','ML','external_order_id','RECOVERY-1','status','confirmed','currency','BRL',
  'totals',jsonb_build_object('subtotal_minor',2495,'discount_minor',0,'fee_minor',0,'freight_minor',0,'tax_minor',0,'total_minor',2495),
  'items',jsonb_build_array(jsonb_build_object('variation_id',md5('inv-var')::uuid,'warehouse_id',md5('origem')::uuid,
    'sku','INV','title','Produto recuperado','quantity',1,'unit_price_minor',2495,'discount_minor',0,'fee_minor',0,
    'freight_minor',0,'tax_minor',0,'total_minor',2495)))); end$$;
do $$begin perform record_payment_event(jsonb_build_object('organization_id',md5('inv-org')::uuid,'event_id','recovery-pay-1','version',1,
  'occurred_at','2026-12-15T10:02:00Z','channel','ML','external_order_id','RECOVERY-1','provider','Mercado Livre',
  'external_payment_id','RECOVERY-PAY','status','pending','amount_minor',2495,'currency','BRL')); end$$;
do $$begin perform record_payment_event(jsonb_build_object('organization_id',md5('inv-org')::uuid,'event_id','recovery-pay-2','version',2,
  'occurred_at','2026-12-15T10:03:00Z','channel','ML','external_order_id','RECOVERY-1','provider','Mercado Livre',
  'external_payment_id','RECOVERY-PAY','status','authorized','amount_minor',2495,'currency','BRL')); end$$;
do $$begin perform record_payment_event(jsonb_build_object('organization_id',md5('inv-org')::uuid,'event_id','recovery-pay-3','version',3,
  'occurred_at','2026-12-15T10:04:00Z','channel','ML','external_order_id','RECOVERY-1','provider','Mercado Livre',
  'external_payment_id','RECOVERY-PAY','status','captured','amount_minor',2495,'currency','BRL')); end$$;
select is((select status::text from order_payments where external_payment_id='RECOVERY-PAY'),'captured','payment reaches captured status');
select is((select captured_at from order_payments where external_payment_id='RECOVERY-PAY'),
  '2026-12-15T10:04:00Z'::timestamptz,'capture time is retained');
select is((select sales_recognized_at from orders where external_order_id='RECOVERY-1'),
  '2026-12-15T10:04:00Z'::timestamptz,'sale is recognized for reporting');
select is((select count(*) from report_sales(md5('inv-org')::uuid,'2026-12-15','2026-12-16',null,50,0)),
  1::bigint,'repaired sale appears in the report');

select * from finish();
rollback;
