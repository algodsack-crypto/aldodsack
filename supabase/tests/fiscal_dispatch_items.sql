begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
select plan(14);
\ir fixtures/inventory.psql

insert into marketplace_accounts(organization_id,channel,id,name)
values(md5('inv-org')::uuid,'ML',md5('dispatch-account')::uuid,'Expedição');
insert into ml_private.accounts(org,account,seller,actor,cipher)
values(md5('inv-org')::uuid,md5('dispatch-account')::uuid,'71',md5('inv-user')::uuid,'fixture');
insert into listings(organization_id,channel,account_id,external_listing_id,title,price,status)
values(md5('inv-org')::uuid,'ML',md5('dispatch-account')::uuid,'MLB1','Anúncio',10,'active');
insert into listing_variations(organization_id,channel,account_id,external_listing_id,external_variation_id)
select md5('inv-org')::uuid,'ML',md5('dispatch-account')::uuid,'MLB1',v from unnest(array['11','12','13']) v;
insert into listing_mappings values
 (md5('inv-org')::uuid,'ML',md5('dispatch-account')::uuid,'MLB1','11',md5('inv-var')::uuid);

insert into ml_private.snapshots(org,account,kind,id,updated,payload)
select md5('inv-org')::uuid,md5('dispatch-account')::uuid,kind,id,updated,payload::jsonb
from (values
 ('order','101',now(),'{"status":"paid","lines":[{"listingId":"MLB1","variationId":"11","quantity":9}]}'),
 ('order','102',now()-interval '1 hour','{"status":"paid","lines":[{"listing":"MLB1","variation":"11","quantity":2}]}'),
 ('fiscal_order','102',now(),'{"status":"paid"}'),
 ('order','103',now()-interval '1 hour','{"status":"paid","lines":[{"listingId":"MLB1","variationId":"11","quantity":8}]}'),
 ('fiscal_order','103',now(),'{"status":"paid","lines":[
    {"listingId":"MLB1","variationId":"12","quantity":3},{"listingId":"MLB1","variationId":"13","quantity":4}]}'),
 ('fiscal_order','104',now(),'{"status":"paid","totalMinor":500}'),
 ('order','105',now(),'{"status":"paid","lines":[null,{},{"listingId":"","quantity":1},
    {"listingId":"MLB2","quantity":0},{"listingId":"MLB2","quantity":-1},{"listingId":"MLB2","quantity":1.5},
    {"listingId":"MLB2","quantity":2147483648},{"listingId":"MLB2","quantity":"x"}]}'),
 ('order','106',now(),'{"status":"paid","lines":{"quantity":1}}'),
 ('order','107',now(),'{"status":"paid","lines":[{"listingId":"MLB3","variationId":"","quantity":5}]}'),
 ('fiscal_order','108',now(),'{"status":"cancelled","lines":[{"listingId":"MLB1","variationId":"11","quantity":1}]}'),
 ('order','109',now(),'{"status":"paid","lines":[{"listingId":"MLB1","variationId":"11","quantity":1}]}'),
 ('order','110',now(),'{"status":"paid","lines":[
    {"listingId":"MLB1","variationId":"11","quantity":1},{"listingId":"MLB2","variationId":"","quantity":2147483648}]}'),
 ('fiscal_order','111',now(),'{"status":"paid","lines":[
    {"listingId":"MLB4","variationId":"","quantity":6,"sku":"SKU4","title":"Título da venda"}]}'),
 ('item','MLB1',now(),'{"variants":[{"id":"12","sku":"EXT"},{"id":"13","sku":"EXT"}]}')
) s(kind,id,updated,payload);
insert into ml_private.fiscal_snapshot_agenda(org,account,external_order_id,shipment_status)
values(md5('inv-org')::uuid,md5('dispatch-account')::uuid,'109','shipped');
insert into orders(organization_id,id,channel,external_order_id,status,marketplace_account_id)
values(md5('inv-org')::uuid,md5('dispatch-order')::uuid,'ML','101','paid',md5('dispatch-account')::uuid);
insert into order_items(organization_id,order_id,variation_id,warehouse_id,quantity,sku_snapshot,title)
values(md5('inv-org')::uuid,md5('dispatch-order')::uuid,md5('inv-var')::uuid,md5('origem')::uuid,1,'MLB1','MLB1');

select ok(not has_function_privilege('anon','public.fiscal_dispatch_items(uuid,uuid[])','execute'),'anonymous access denied');
-- Include stale snapshot IDs to exercise the RPC independently of the queue filters.
create temporary table requested as
select ml_private.fiscal_snapshot_id(org,account,id) id from ml_private.snapshots
where org=md5('inv-org')::uuid and kind in ('order','fiscal_order');
grant select on requested to authenticated;
set local role authenticated;
select set_config('request.jwt.claim.sub',md5('inv-user')::text,true);

select results_eq($$
  select d.* from fiscal_dispatch_items(md5('inv-org')::uuid,
    array(select id from fiscal_queue(md5('inv-org')::uuid,0,500,''))) d
  order by d.quantity
$$,$$
  select q.id,e.key,e.title,e.qty from fiscal_queue(md5('inv-org')::uuid,0,500,'') q
  join (values
    ('101','sku:INV:'||md5('inv-var')::uuid,'Produto',1),
    ('102','sku:INV:'||md5('inv-var')::uuid,'Produto',2),
    ('103','sku:EXT:ml:'||md5('dispatch-account')::uuid||':MLB1:12','Anúncio',3),
    ('103','sku:EXT:ml:'||md5('dispatch-account')::uuid||':MLB1:13','Anúncio',4),
    ('107','ml:'||md5('dispatch-account')::uuid||':MLB3:','MLB3',5),
    ('111','sku:SKU4:ml:'||md5('dispatch-account')::uuid||':MLB4:','Título da venda',6)
  ) e(ext,key,title,qty) on q.external_order_id=e.ext order by e.qty
$$,'ERP and mapped lines share a key, distinct variants survive, missing or malformed lines add nothing');
select is((select count(*) from fiscal_dispatch_items(md5('inv-org')::uuid,
  array(select id from fiscal_queue(md5('inv-org')::uuid) where external_order_id='110'))),
  0::bigint,'a partial basket cannot pass as a single-product sale');
select is((select count(*) from fiscal_dispatch_items(md5('inv-org')::uuid,array(select id from requested))),
  5::bigint,'ignore duplicate IDs, replaced, cancelled and shipped snapshots');
select is((select count(*) from fiscal_dispatch_items(md5('inv-org')::uuid,array_fill(md5('dispatch-order')::uuid,array[500]))),
  1::bigint,'500 IDs allowed without multiplying a sale');
select is((select count(*) from fiscal_dispatch_items(md5('inv-org')::uuid,'{}')),0::bigint,'empty batch');
select throws_ok($$select * from fiscal_dispatch_items(md5('inv-org')::uuid,array_fill(gen_random_uuid(),array[501]))$$,
  '22023','Lote de pedidos inválido','reject oversized input before deduplication');
select throws_ok($$select * from fiscal_dispatch_items(md5('inv-org')::uuid,null)$$,
  '22023','Lote de pedidos inválido','reject null batch');
select throws_ok($$select * from fiscal_dispatch_items(md5('inv-org')::uuid,array[null::uuid])$$,
  '22023','Lote de pedidos inválido','reject null IDs');
select throws_ok($$select * from fiscal_dispatch_items(md5('inv-org')::uuid,array[[gen_random_uuid()]])$$,
  '22023','Lote de pedidos inválido','reject nested arrays');
select throws_ok($$select * from fiscal_dispatch_items(md5('other-org')::uuid,array[md5('dispatch-order')::uuid])$$,
  '42501','Sem permissão para consultar pedidos','organization permission required');
reset role;
insert into organizations values(md5('other-org')::uuid,'Outra loja');
insert into organization_members(organization_id,user_id,role)
values(md5('other-org')::uuid,md5('inv-user')::uuid,'member');
set local role authenticated;
select is((select count(*) from fiscal_dispatch_items(md5('other-org')::uuid,
  array_append(array(select id from requested),md5('dispatch-order')::uuid))),0::bigint,'isolate two accessible organizations');
reset role;
update ml_private.snapshots set payload='{"status":"cancelled"}' where org=md5('inv-org')::uuid and id='101';
set local role authenticated;
select is((select count(*) from fiscal_dispatch_items(md5('inv-org')::uuid,array[md5('dispatch-order')::uuid])),
  0::bigint,'remote cancellation hides a locally paid sale');
reset role;
delete from role_permissions where role='operator' and module='orders' and action='read';
set local role authenticated;
select throws_ok($$select * from fiscal_dispatch_items(md5('inv-org')::uuid,'{}')$$,
  '42501','Sem permissão para consultar pedidos','membership alone does not grant orders read');
select * from finish();
rollback;
