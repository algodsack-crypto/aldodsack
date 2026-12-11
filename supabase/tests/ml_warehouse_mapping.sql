begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
\ir fixtures/inventory.psql
update organization_members set business_role='manager' where organization_id=md5('inv-org')::uuid;

select plan(18);
select has_table('ml_private','stock_products','ordinary User Products are persisted separately from Full');
select has_table('ml_private','stock_exclusions','provider-managed stock targets are persisted separately');
select has_function('ml_private','save_stock_location',array['uuid','uuid','uuid','text','text','jsonb'],
  'trusted stock location mapping function exists');

insert into warehouses values(md5('principal')::uuid,md5('inv-org')::uuid,'Principal');
insert into stock_balances(organization_id,variation_id,warehouse_id,sellable_physical)
values(md5('inv-org')::uuid,md5('inv-var')::uuid,md5('principal')::uuid,0);
insert into marketplace_accounts(organization_id,channel,id,name,status,capabilities)
values(md5('inv-org')::uuid,'ML',md5('ml-map')::uuid,'ML','connected','["stock.read","stock.write"]');
insert into ml_private.accounts(org,account,seller,actor,cipher,stock_enabled,warehouse)
values(md5('inv-org')::uuid,md5('ml-map')::uuid,'700',md5('inv-user')::uuid,'cipher',true,md5('principal')::uuid);
insert into listings values
 (md5('inv-org')::uuid,'ML',md5('ml-map')::uuid,'MLB1','Comum A',10,'active'),
 (md5('inv-org')::uuid,'ML',md5('ml-map')::uuid,'MLB2','Comum B',10,'active'),
 (md5('inv-org')::uuid,'ML',md5('ml-map')::uuid,'MLB3','Full',10,'active');
insert into listing_variations(organization_id,channel,account_id,external_listing_id,external_variation_id) values
 (md5('inv-org')::uuid,'ML',md5('ml-map')::uuid,'MLB1',''),
 (md5('inv-org')::uuid,'ML',md5('ml-map')::uuid,'MLB2',''),
 (md5('inv-org')::uuid,'ML',md5('ml-map')::uuid,'MLB3','');
insert into listing_mappings values
 (md5('inv-org')::uuid,'ML',md5('ml-map')::uuid,'MLB1','',md5('inv-var')::uuid),
 (md5('inv-org')::uuid,'ML',md5('ml-map')::uuid,'MLB2','',md5('inv-var')::uuid),
 (md5('inv-org')::uuid,'ML',md5('ml-map')::uuid,'MLB3','',md5('inv-var')::uuid);

set local role authenticated;
select set_config('request.jwt.claim.sub',md5('inv-user')::text,true);
select * from apply_inventory_command(md5('inv-org')::uuid,md5('inv-var')::uuid,md5('principal')::uuid,
  'adjust_in',208,'ml-map-stock',md5('inv-user')::uuid,'Contagem inicial');
reset role;

select throws_ok($$select ml_private.save_stock_location(md5('inv-org')::uuid,md5('ml-map')::uuid,
  md5('principal')::uuid,'','node','[]')$$,'22023',null,'blank location is rejected');
select throws_ok($$select ml_private.save_stock_location(md5('inv-org')::uuid,md5('ml-map')::uuid,
  md5('destino')::uuid,'1','node','[{"listing":"MLB1","variation":"","product":"MLBU1"}]')$$,
  '22023',null,'a warehouse outside the connected account assignment is rejected');
select throws_ok($$select ml_private.save_stock_location(md5('inv-org')::uuid,md5('ml-map')::uuid,
  md5('principal')::uuid,'1','node','[{"listing":"FOREIGN","variation":"","product":"MLBU1"}]')$$,
  '22023',null,'foreign eligible mappings are rejected');

select is(ml_private.save_stock_location(md5('inv-org')::uuid,md5('ml-map')::uuid,md5('principal')::uuid,
  '1','node','[{"listing":"MLB1","variation":"","product":"MLBU1"},
  {"listing":"MLB2","variation":"","product":"MLBU2"}]'),2,'two ordinary listings are queued');
select is((select count(*) from ml_private.locations where org=md5('inv-org')::uuid and account=md5('ml-map')::uuid),1::bigint,
  'one external location is persisted');
select is((select count(*) from ml_private.stock_products where org=md5('inv-org')::uuid and account=md5('ml-map')::uuid),2::bigint,
  'only the two provider-validated ordinary User Products are persisted');
select is((select count(*) from ml_private.stock_exclusions where org=md5('inv-org')::uuid
  and account=md5('ml-map')::uuid and external_listing_id='MLB3'),1::bigint,
  'the omitted Full listing is remembered as provider-managed');
select is((select count(*) from sync_jobs where account_id=md5('ml-map')::uuid and status='pending'),2::bigint,
  'only eligible ordinary listings receive jobs');
select is((select count(*) from sync_jobs where account_id=md5('ml-map')::uuid and desired_quantity=208),2::bigint,
  'every ordinary listing receives the Principal warehouse balance');

delete from sync_jobs where account_id=md5('ml-map')::uuid;
update inventory_outbox set dispatch_status='dispatched',dispatched_at=clock_timestamp();
set local role authenticated;
select set_config('request.jwt.claim.sub',md5('inv-user')::text,true);
select * from apply_inventory_command(md5('inv-org')::uuid,md5('inv-var')::uuid,md5('principal')::uuid,
  'adjust_out',1,'ml-map-sale',md5('inv-user')::uuid,'Venda em anúncio vinculado');
reset role;
set local role service_role;
select is((select count(*) from dispatch_inventory_outbox('ml-map-dispatch',10)),1::bigint,
  'the new central stock event is dispatched once');
select is((select count(*) from sync_jobs where account_id=md5('ml-map')::uuid),2::bigint,
  'future inventory changes fan out only to ordinary mapped User Products');
select is((select count(*) from sync_jobs where external_listing_id='MLB3'),0::bigint,
  'Full never receives a central stock job');
select is((select count(*) from sync_jobs where desired_quantity=207),2::bigint,
  'a sale publishes the same decremented Principal quantity to both ordinary listings');
reset role;

insert into stock_balances(organization_id,variation_id,warehouse_id,sellable_physical)
values(md5('inv-org')::uuid,md5('inv-var')::uuid,md5('destino')::uuid,50)
on conflict(organization_id,variation_id,warehouse_id)do update set sellable_physical=50;
insert into sync_conflicts(id,organization_id,job_id,channel,account_id,external_listing_id,external_variation_id,
  variation_id,source_version,central_quantity,external_quantity,status)
select md5('ml-map-conflict')::uuid,organization_id,id,channel,account_id,external_listing_id,external_variation_id,
  variation_id,source_version,desired_quantity,190,'open' from sync_jobs where account_id=md5('ml-map')::uuid limit 1;
set local role authenticated;
select set_config('request.jwt.claim.sub',md5('inv-user')::text,true);
select throws_ok($$select resolve_sync_conflict(md5('inv-org')::uuid,md5('ml-map-conflict')::uuid,'external',
  (select source_version from sync_conflicts where id=md5('ml-map-conflict')::uuid))$$,
  '22023',null,'Mercado Livre stock can never replace the central ERP stock');
select resolve_sync_conflict(md5('inv-org')::uuid,md5('ml-map-conflict')::uuid,'central',
  (select source_version from sync_conflicts where id=md5('ml-map-conflict')::uuid));
select is((select desired_quantity from sync_jobs where id=(select job_id from sync_conflicts
  where id=md5('ml-map-conflict')::uuid)),207,'central conflict resolution keeps the mapped Principal quantity');
reset role;

select * from finish();
rollback;
