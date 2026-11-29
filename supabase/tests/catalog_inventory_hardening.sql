begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
\ir fixtures/inventory.psql

insert into auth.users(id) values(md5('manager')::uuid),(md5('operator')::uuid);
insert into organization_members(organization_id,user_id,role,business_role) values
  (md5('inv-org')::uuid,md5('manager')::uuid,'owner','manager'),
  (md5('inv-org')::uuid,md5('operator')::uuid,'member','operator');
update organization_members set business_role='manager' where user_id=md5('inv-user')::uuid;

select plan(62);

select is(has_table_privilege('authenticated','products','INSERT'),false,'products reject direct insert');
select is(has_table_privilege('authenticated','products','UPDATE'),false,'products reject direct update');
select is(has_table_privilege('authenticated','products','DELETE'),false,'products reject direct delete');
select is(has_table_privilege('authenticated','variations','INSERT'),false,'variations reject direct insert');
select is(has_table_privilege('authenticated','variations','UPDATE'),false,'variations reject direct update');
select is(has_table_privilege('authenticated','variations','DELETE'),false,'variations reject direct delete');
select is(has_table_privilege('authenticated','warehouses','INSERT'),false,'warehouses reject direct insert');
select is(has_table_privilege('authenticated','warehouses','UPDATE'),false,'warehouses reject direct update');
select is(has_table_privilege('authenticated','warehouses','DELETE'),false,'warehouses reject direct delete');
select is(has_column_privilege('authenticated','products','organization_id','INSERT'),false,'products organization insert is revoked');
select is(has_column_privilege('authenticated','products','name','INSERT'),false,'products name insert is revoked');
select is(has_column_privilege('authenticated','products','name','UPDATE'),false,'products name update is revoked');
select is(has_column_privilege('authenticated','variations','organization_id','INSERT'),false,'variations organization insert is revoked');
select is(has_column_privilege('authenticated','variations','product_id','INSERT'),false,'variations product insert is revoked');
select is(has_column_privilege('authenticated','variations','sku','INSERT'),false,'variations SKU insert is revoked');
select is(has_column_privilege('authenticated','variations','product_id','UPDATE'),false,'variations product update is revoked');
select is(has_column_privilege('authenticated','variations','sku','UPDATE'),false,'variations SKU update is revoked');
select is(has_column_privilege('authenticated','warehouses','organization_id','INSERT'),false,'warehouses organization insert is revoked');
select is(has_column_privilege('authenticated','warehouses','name','INSERT'),false,'warehouses name insert is revoked');
select is(has_column_privilege('authenticated','warehouses','name','UPDATE'),false,'warehouses name update is revoked');
select is((select attgenerated::text from pg_attribute where attrelid='stock_balances'::regclass and attname='physical'),
  '','physical is maintained without a stored generated-column rewrite');

set local role authenticated;
select set_config('request.jwt.claim.sub',md5('manager')::uuid::text,true);
select throws_ok($$select save_catalog_item(md5('inv-org')::uuid,
  jsonb_build_object('produto','Grande','sku','BIG','descricao',repeat('x',10001)))$$,
  '22023',null,'catalog text limits are enforced');
select throws_ok($$select save_catalog_item(md5('inv-org')::uuid,
  jsonb_build_object('produto','Imagens','sku','IMG','imagens',
    (select jsonb_agg('https://example.test/'||n) from generate_series(1,21)n)))$$,
  '22023',null,'image count is bounded');
select throws_ok($$select save_catalog_item(md5('inv-org')::uuid,
  '{"produto":"Atributos","sku":"ATTR","atributos":[]}'::jsonb)$$,
  '22023',null,'attributes must be an object');

select lives_ok($$select preview_catalog_import(md5('inv-org')::uuid,
  '[{"produto":"Mesmo","sku":"S1"},{"produto":"Mesmo","sku":"S2"}]','distinct-products')$$,
  'ungrouped import previews');
select lives_ok($$select apply_catalog_import(md5('inv-org')::uuid,'distinct-products')$$,'ungrouped import applies');
select is((select count(*) from products where name='Mesmo'),2::bigint,'equal names do not merge products');
select is((preview_catalog_import(md5('inv-org')::uuid,
  '[{"produto":"Agrupado","sku":"G1","grupo":"G"},{"produto":"Agrupado","sku":"G2","grupo":"G"}]',
  'grouped')->>'grouping'),'grupo','preview states explicit grouping');
select lives_ok($$select apply_catalog_import(md5('inv-org')::uuid,'grouped')$$,'grouped import applies');
select is((select count(*) from products where name='Agrupado'),1::bigint,'explicit group merges variations');

select is(create_stock_warehouse(md5('inv-org')::uuid,'  Novo  '),
  create_stock_warehouse(md5('inv-org')::uuid,'novo'),'warehouse names are normalized and unique');

reset role;
insert into products(id,organization_id,name) values(md5('kit-product')::uuid,md5('inv-org')::uuid,'Kits');
insert into variations(id,organization_id,product_id,sku,minimum_stock,reorder_point,maximum_stock) values
  (md5('leaf-a')::uuid,md5('inv-org')::uuid,md5('kit-product')::uuid,'LEAF-A',2,20,20),
  (md5('leaf-b')::uuid,md5('inv-org')::uuid,md5('kit-product')::uuid,'LEAF-B',2,5,20),
  (md5('kit')::uuid,md5('inv-org')::uuid,md5('kit-product')::uuid,'KIT',2,5,20),
  (md5('nested')::uuid,md5('inv-org')::uuid,md5('kit-product')::uuid,'NESTED',2,5,20);
insert into kit_components values
  (md5('inv-org')::uuid,md5('kit')::uuid,md5('leaf-a')::uuid,2),
  (md5('inv-org')::uuid,md5('kit')::uuid,md5('leaf-b')::uuid,1),
  (md5('inv-org')::uuid,md5('nested')::uuid,md5('kit')::uuid,2),
  (md5('inv-org')::uuid,md5('nested')::uuid,md5('leaf-a')::uuid,1);

set local role authenticated;
select set_config('request.jwt.claim.sub',md5('manager')::uuid::text,true);
select lives_ok($$select stock_receipt(md5('inv-org')::uuid,md5('leaf-a')::uuid,md5('origem')::uuid,
  20,100,'purchase','leaf-a-stock','Compra')$$,'leaf A stocked');
select lives_ok($$select stock_receipt(md5('inv-org')::uuid,md5('leaf-b')::uuid,md5('origem')::uuid,
  20,100,'purchase','leaf-b-stock','Compra')$$,'leaf B stocked');
select lives_ok($$select stock_reclassify(md5('inv-org')::uuid,md5('leaf-a')::uuid,md5('origem')::uuid,
  'incoming',4,'leaf-a-incoming','Compra prevista')$$,'leaf incoming recorded');
select is((select suggested from replenishment where variation_id=md5('leaf-a')::uuid and warehouse_id=md5('origem')::uuid),0::bigint,
  'component replenishment nets incoming stock');
select is((select count(*) from replenishment where variation_id in(md5('kit')::uuid,md5('nested')::uuid)),0::bigint,
  'kits do not emit misleading replenishment suggestions');

select lives_ok($$select apply_order_event(md5('inv-org')::uuid,'ML','kit-order','1','pending',
  jsonb_build_array(
    jsonb_build_object('variation_id',md5('kit')::uuid,'warehouse_id',md5('origem')::uuid,'quantity',1),
    jsonb_build_object('variation_id',md5('nested')::uuid,'warehouse_id',md5('origem')::uuid,'quantity',1)))$$,
  'shared nested kit reserves leaves');
select is((select quantity from order_inventory_allocations where variation_id=md5('leaf-a')::uuid and
  order_id=(select id from orders where external_order_id='kit-order')),7,'shared leaf A is consolidated');
select is((select quantity from order_inventory_allocations where variation_id=md5('leaf-b')::uuid and
  order_id=(select id from orders where external_order_id='kit-order')),3,'shared leaf B is consolidated');
select is((select reserved from stock_balances where variation_id=md5('leaf-a')::uuid),7,'leaf A reserved');
select is((select reserved from stock_balances where variation_id=md5('leaf-b')::uuid),3,'leaf B reserved');
select is((select count(*) from stock_balances where variation_id in(md5('kit')::uuid,md5('nested')::uuid)),0::bigint,
  'kit SKUs never receive direct balances');
select is(apply_order_event(md5('inv-org')::uuid,'ML','kit-order','1','pending',
  jsonb_build_array(
    jsonb_build_object('variation_id',md5('kit')::uuid,'warehouse_id',md5('origem')::uuid,'quantity',1),
    jsonb_build_object('variation_id',md5('nested')::uuid,'warehouse_id',md5('origem')::uuid,'quantity',1))),
  (select id from orders where external_order_id='kit-order'),'kit reservation replay returns order');
select is((select count(*) from stock_movements where operation='reserve' and variation_id in(md5('leaf-a')::uuid,md5('leaf-b')::uuid)),
  2::bigint,'kit reservation replay creates no movement');
select lives_ok($$select apply_order_event(md5('inv-org')::uuid,'ML','kit-order','2','paid','[]')$$,'kit capture succeeds');
select is((select array[sellable_physical,reserved] from stock_balances where variation_id=md5('leaf-a')::uuid),
  array[13,0],'capture consumes consolidated leaf A');
select is((select array[sellable_physical,reserved] from stock_balances where variation_id=md5('leaf-b')::uuid),
  array[17,0],'capture consumes consolidated leaf B');

select lives_ok($$select apply_order_event(md5('inv-org')::uuid,'ML','kit-cancel','1','pending',
  jsonb_build_array(jsonb_build_object('variation_id',md5('nested')::uuid,
    'warehouse_id',md5('origem')::uuid,'quantity',1)))$$,'nested kit reserves before cancellation');
select throws_ok($$select apply_inventory_command(md5('inv-org')::uuid,md5('leaf-a')::uuid,md5('origem')::uuid,
  'release',5,'direct-kit-release',auth.uid(),null,null,(select reservation_id from order_inventory_allocations
    where order_id=(select id from orders where external_order_id='kit-cancel') and variation_id=md5('leaf-a')::uuid))$$,
  '42501',null,'direct release cannot bypass nested kit order');
select throws_ok($$select apply_inventory_command(md5('inv-org')::uuid,md5('leaf-b')::uuid,md5('origem')::uuid,
  'capture',2,'direct-kit-capture',auth.uid(),null,null,(select reservation_id from order_inventory_allocations
    where order_id=(select id from orders where external_order_id='kit-cancel') and variation_id=md5('leaf-b')::uuid))$$,
  '42501',null,'direct capture cannot bypass nested kit order');
select lives_ok($$select apply_order_event(md5('inv-org')::uuid,'ML','kit-cancel','2','cancelled','[]')$$,
  'nested kit cancellation releases leaves');
select is((select reserved from stock_balances where variation_id=md5('leaf-a')::uuid),0,'cancel releases nested leaf A');
select is((select reserved from stock_balances where variation_id=md5('leaf-b')::uuid),0,'cancel releases nested leaf B');

select set_config('request.jwt.claim.sub',md5('operator')::uuid::text,true);
select ok(has_permission('inventory','transfer',md5('inv-org')::uuid),'operator can transfer');
select ok(has_permission('inventory','receive',md5('inv-org')::uuid),'operator can receive');
select ok(has_permission('inventory','reserve',md5('inv-org')::uuid),'operator can reserve');
select is(has_permission('inventory','adjust',md5('inv-org')::uuid),false,'operator cannot adjust');
select is(has_permission('inventory','capture',md5('inv-org')::uuid),false,'operator cannot capture');
select is(has_permission('inventory','write_off',md5('inv-org')::uuid),false,'operator cannot write off');
select throws_ok($$select stock_reclassify(md5('inv-org')::uuid,md5('leaf-a')::uuid,md5('origem')::uuid,
  'damage',1,'operator-damage','Avaria')$$,'42501',null,'server denies operator write-off');
select throws_ok($$select apply_inventory_command(md5('inv-org')::uuid,md5('leaf-a')::uuid,md5('origem')::uuid,
  'adjust_out',1,'operator-adjust',auth.uid(),'Contagem')$$,'42501',null,'server denies operator adjustment');
select throws_ok($$select apply_order_event(md5('inv-org')::uuid,'ML','operator-paid','1','paid',
  jsonb_build_array(jsonb_build_object('variation_id',md5('kit')::uuid,'warehouse_id',md5('origem')::uuid,'quantity',1)))$$,
  '42501',null,'server denies operator capture');

select * from finish();
rollback;
