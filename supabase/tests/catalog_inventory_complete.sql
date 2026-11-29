begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
\ir fixtures/inventory.psql
update organization_members set business_role='manager';
insert into organizations(id,name) values(md5('outside')::uuid,'Outra');
insert into variations(id,organization_id,product_id,sku)
select md5(s)::uuid,md5('inv-org')::uuid,md5('inv-prod')::uuid,s from unnest(array['KIT','PACK','EXTRA']) s;
select plan(44);
create function pg_temp.id(text) returns uuid language sql immutable as 'select md5($1)::uuid';
create function pg_temp.save(s text, fields jsonb) returns uuid language sql as $$
 select save_catalog_item(pg_temp.id('inv-org'),jsonb_build_object('sku',s,'produto','Produto','variation_id',
 (select id from variations where sku=s)) || fields)
$$;
set local role authenticated;
select set_config('request.jwt.claim.sub',pg_temp.id('inv-user')::text,true);
select is(pg_temp.save('INV','{"ean":"000123","marca":"Marca","categoria":"Casa","fornecedor":"Fábrica","imagens":["https://example.org/a.jpg"],"minimo":2,"reposicao":5,"maximo":12}'),
 pg_temp.id('inv-var'),'editing retains variation identity');
select is((select categoria from catalog_items where sku='INV'),'Casa','category projection');
select has_table('public','brands','organization brands exist');
select is((select name from brands where organization_id=pg_temp.id('inv-org')),'Marca','saved brand is organization scoped');
select throws_ok($$select pg_temp.save('EXTRA','{"ean":"000123"}')$$,'23505',null,'tenant barcode uniqueness');
select throws_ok($$select save_catalog_item(pg_temp.id('outside'),'{"produto":"Outro","sku":"X"}')$$,'42501',null,'foreign catalog denied');
select lives_ok($$select pg_temp.save('KIT','{"componentes":[{"sku":"INV","quantity":2}]}')$$,'kit definition');
select lives_ok($$select pg_temp.save('PACK','{"componentes":[{"sku":"KIT","quantity":2}]}')$$,'nested kit');
select throws_ok($$select pg_temp.save('INV','{"componentes":[{"sku":"PACK","quantity":1}]}')$$,'23514',null,'transitive cycle');
select throws_ok($$select pg_temp.save('KIT','{"componentes":[{"sku":"KIT","quantity":1}]}')$$,'23514',null,'direct cycle');
create function pg_temp.receive(q int,c bigint,k text,source text default 'purchase') returns uuid language sql as $$
 select stock_receipt(pg_temp.id('inv-org'),pg_temp.id('inv-var'),pg_temp.id('origem'),q,c,source,k,'Compra')
$$;
create function pg_temp.condition(op text,q int,k text) returns uuid language sql as $$
 select stock_reclassify(pg_temp.id('inv-org'),pg_temp.id('inv-var'),pg_temp.id('origem'),op,q,k,'Conferência')
$$;
select lives_ok($$select pg_temp.receive(4,100,'r1')$$,'first receipt');
select lives_ok($$select pg_temp.receive(4,300,'r2')$$,'second receipt');
select is((select average_cost_minor from stock_balances),200::numeric,'weighted cost');
select is(pg_temp.receive(4,300,'r2'),(select id from stock_movements where idempotency_key='r2'),'receipt retry');
select throws_ok($$select pg_temp.receive(4,400,'r2')$$,'22023',null,'changed cost retry denied');
select lives_ok($$select pg_temp.condition('damage',3,'d1')$$,'damage reclassification');
select lives_ok($$select pg_temp.condition('incoming',5,'i1')$$,'pending purchase');
select is((select array[physical,reserved,damaged,incoming,available] from stock_balances),array[8,0,3,5,5]::bigint[],'informational and damaged stock excluded');
select is(sku_available(pg_temp.id('inv-org'),pg_temp.id('KIT'),pg_temp.id('origem')),2,'kit floors component availability');
select is(sku_available(pg_temp.id('inv-org'),pg_temp.id('PACK'),pg_temp.id('origem')),1,'nested component availability');
select is((select suggested from replenishment where sku='INV' and warehouse_id=pg_temp.id('origem')),2::bigint,'suggest to maximum net of expected receipts');
select throws_ok($$select pg_temp.condition('damage',6,'bad')$$,'23514',null,'cannot damage unavailable units');
select is((select count(*) from inventory_outbox),4::bigint,'one event per commit, none for retry or failed write');
select lives_ok($$select pg_temp.receive(2,200,'r3','incoming')$$,'explicit receipt');
select is((select array[incoming,available] from stock_balances),array[3,7],'receipt consumes incoming');
select is((select cost_minor from stock_movements where idempotency_key='r1'),100::numeric,'historical unit cost retained');
select lives_ok($$select stock_transfer(pg_temp.id('inv-org'),pg_temp.id('inv-var'),pg_temp.id('origem'),pg_temp.id('destino'),2,'t1','Transferência')$$,'transfer');
select is((select average_cost_minor from stock_balances where warehouse_id=pg_temp.id('destino')),200::numeric,'transferred value follows stock');
select is((preview_catalog_import(pg_temp.id('inv-org'),'[{"produto":"A","sku":"A"},{"sku":""}]','bad')->'errors'->0->>'line')::integer,3,'row error includes physical spreadsheet line');
select throws_ok($$select apply_catalog_import(pg_temp.id('inv-org'),'bad')$$,'22023',null,'invalid batch blocked');
select is((preview_catalog_import(pg_temp.id('inv-org'),'[{"produto":"A","sku":"A"}]','good')->>'affected')::integer,1,'preview affected count');
select is(apply_catalog_import(pg_temp.id('inv-org'),'good'),apply_catalog_import(pg_temp.id('inv-org'),'good'),'batch replay returns same confirmation');
select lives_ok($$select assign_stock_bin(pg_temp.id('inv-org'),pg_temp.id('inv-var'),pg_temp.id('origem'),'A-4')$$,'assign picking address');
select is((select bin from sku_locations),'A-4','bin belongs to warehouse and SKU');
select lives_ok($$select create_stock_warehouse(pg_temp.id('inv-org'),'Novo')$$,'provision transfer destination');
select lives_ok($$select pg_temp.condition('in_transit',2,'send')$$,'dispatch expected stock');
select is((select array[incoming,in_transit,available] from stock_balances where warehouse_id=pg_temp.id('origem')),array[1,2,5],'transit does not add availability');
select lives_ok($$select pg_temp.receive(2,400,'arrival','in_transit')$$,'accept transferred purchase');
reset role;
insert into marketplace_accounts(organization_id,channel,id,name) values(pg_temp.id('inv-org'),'ML',pg_temp.id('account'),'Conta');
insert into listings values(pg_temp.id('inv-org'),'ML',pg_temp.id('account'),'ML1','Kit',10,'active');
insert into listing_variations values(pg_temp.id('inv-org'),'ML',pg_temp.id('account'),'ML1','');
insert into listing_mappings values(pg_temp.id('inv-org'),'ML',pg_temp.id('account'),'ML1','',pg_temp.id('KIT'));
set local role authenticated;
select is((select available from listing_stock),4::bigint,'listing sums buildable kits at each warehouse');
reset role;
create function pg_temp.reject_event() returns trigger language plpgsql as $$begin raise exception 'simulated outbox failure'; end$$;
create trigger reject_event before insert on inventory_outbox for each row execute function pg_temp.reject_event();
set local role authenticated;
select throws_ok($$select pg_temp.receive(1,100,'fail-event')$$,'P0001','simulated outbox failure','outbox failure aborts transaction');
select is((select available from stock_balances where warehouse_id=pg_temp.id('origem')),7,'outbox failure rolls back physical credit');
select is((select count(*) from stock_movements where idempotency_key='fail-event'),0::bigint,'outbox failure rolls back ledger');
select set_config('request.jwt.claim.sub',pg_temp.id('outside-user')::text,true);
select is((select count(*) from inventory_outbox),0::bigint,'foreign outbox hidden');
select throws_ok($$select pg_temp.receive(1,100,'foreign')$$,'42501',null,'foreign stock denied');
select * from finish();
rollback;
