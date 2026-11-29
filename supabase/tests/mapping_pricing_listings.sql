begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
\ir fixtures/inventory.psql

select plan(49);

select has_table('public','listing_mapping_suggestions','mapping suggestions are persisted');
select has_table('public','listing_mapping_history','mapping history is persisted');
select has_table('public','mapping_conflicts','mapping conflicts are persisted');
select has_table('public','price_settings','price settings are persisted');
select has_table('public','price_history','price history is persisted');
select has_function('public','suggest_listing_mappings',array['uuid'],'mapping suggestion RPC exists');
select has_function('public','preview_price_change',array['uuid','jsonb'],'price preview RPC exists');
select has_function('public','apply_price_change',array['uuid','uuid','text'],'price apply RPC exists');
select has_function('public','preview_listing_bulk_command',array['uuid','jsonb'],'listing preview RPC exists');
select has_function('public','resolve_listing_mappings',array['uuid','jsonb','text'],'batch conflict resolution RPC exists');

update organization_members set business_role='manager';
insert into organizations(id,name) values(md5('outside')::uuid,'Outra loja');
update variations set ean='789001',cost_minor=500 where id=md5('inv-var')::uuid;
insert into products(id,organization_id,name) values
  (md5('map-product')::uuid,md5('inv-org')::uuid,'Caneca Azul'),
  (md5('other-product')::uuid,md5('outside')::uuid,'Outro');
insert into variations(id,organization_id,product_id,sku,ean,cost_minor) values
  (md5('sku-other')::uuid,md5('inv-org')::uuid,md5('map-product')::uuid,'OTHER','789999',700),
  (md5('sku-tie-a')::uuid,md5('inv-org')::uuid,md5('map-product')::uuid,'ABC-1','111-222',100),
  (md5('sku-tie-b')::uuid,md5('inv-org')::uuid,md5('map-product')::uuid,'abc1','111222',100),
  (md5('outside-var')::uuid,md5('outside')::uuid,md5('other-product')::uuid,'INV','789001',100);
insert into marketplace_accounts(organization_id,channel,id,name,status,listing_write_enabled,capabilities) values
  (md5('inv-org')::uuid,'ML',md5('map-account')::uuid,'Conta','connected',true,
   '["listing.edit","price.write"]'),
  (md5('outside')::uuid,'ML',md5('outside-account')::uuid,'Outra','connected',true,
   '["listing.edit","price.write"]');
insert into listings(organization_id,channel,account_id,external_listing_id,title,price,status) values
  (md5('inv-org')::uuid,'ML',md5('map-account')::uuid,'EAN','Produto por EAN',10,'active'),
  (md5('inv-org')::uuid,'ML',md5('map-account')::uuid,'RANK','Produto por prioridade',10,'active'),
  (md5('inv-org')::uuid,'ML',md5('map-account')::uuid,'TIE','Produto empatado',10,'active'),
  (md5('inv-org')::uuid,'ML',md5('map-account')::uuid,'TIE2','Outro produto empatado',10,'active'),
  (md5('inv-org')::uuid,'ML',md5('map-account')::uuid,'SIM','Caneca Azul especial',10,'active'),
  (md5('outside')::uuid,'ML',md5('outside-account')::uuid,'FOREIGN','Produto externo',10,'active');
insert into listing_variations(organization_id,channel,account_id,external_listing_id,external_variation_id,external_sku,barcode,attributes) values
  (md5('inv-org')::uuid,'ML',md5('map-account')::uuid,'EAN','1',null,'789-001','{}'),
  (md5('inv-org')::uuid,'ML',md5('map-account')::uuid,'RANK','1','OTHER','789001','{}'),
  (md5('inv-org')::uuid,'ML',md5('map-account')::uuid,'TIE','1','ABC 1','111 222','{}'),
  (md5('inv-org')::uuid,'ML',md5('map-account')::uuid,'TIE2','1','ABC-1','111-222','{}'),
  (md5('inv-org')::uuid,'ML',md5('map-account')::uuid,'SIM','1',null,null,'{"cor":"azul"}'),
  (md5('outside')::uuid,'ML',md5('outside-account')::uuid,'FOREIGN','1','INV','789001','{}');

set local role authenticated;
select set_config('request.jwt.claim.sub',md5('inv-user')::text,true);
select lives_ok($$select suggest_listing_mappings(md5('inv-org')::uuid)$$,'suggestions run for the selected tenant');
select is((select variation_id from listing_mappings where external_listing_id='EAN'),md5('inv-var')::uuid,
  'unique normalized barcode maps automatically');
select is((select variation_id from listing_mappings where external_listing_id='RANK'),md5('inv-var')::uuid,
  'barcode ranks above a different exact SKU');
select is((select confidence_bps from listing_mapping_suggestions where external_listing_id='EAN'),10000,
  'exact automatic match keeps full confidence');
select is((select count(*) from listing_mappings where external_listing_id='TIE'),0::bigint,
  'normalized ties never auto-map');
select is((select count(*) from mapping_conflicts where external_listing_id='TIE' and status='open'),1::bigint,
  'duplicate normalized matches persist a conflict');
select lives_ok(format('select resolve_listing_mappings(%L,%L::jsonb,%L)',md5('inv-org')::uuid,
  jsonb_build_array(
    jsonb_build_object('suggestion_id',(select id from listing_mapping_suggestions where external_listing_id='TIE'),
      'chosen_variation_id',md5('sku-tie-a')::uuid),
    jsonb_build_object('suggestion_id',(select id from listing_mapping_suggestions where external_listing_id='TIE2'),
      'chosen_variation_id',md5('sku-tie-b')::uuid)), 'map'),
  'batch conflict resolution accepts a different candidate for each suggestion');
select is((select variation_id from listing_mappings where external_listing_id='TIE'),md5('sku-tie-a')::uuid,
  'chosen conflict candidate becomes the mapping');
select is((select variation_id from listing_mappings where external_listing_id='TIE2'),md5('sku-tie-b')::uuid,
  'second conflict keeps its own chosen candidate');
select is((select count(*) from mapping_conflicts where external_listing_id in('TIE','TIE2') and status='resolved'),2::bigint,
  'each matching conflict is closed');
select is((select count(*) from listing_mapping_history where external_listing_id in('TIE','TIE2')
  and action='conflict_resolved'),2::bigint,'each conflict resolution is retained in mapping history');
select is((select count(*) from listing_mapping_suggestions where external_listing_id='SIM' and match_kind='similarity'),1::bigint,
  'title similarity persists only a suggestion');
select is((select count(*) from listing_mappings where external_listing_id='SIM'),0::bigint,
  'similarity never auto-maps');
select is((select count(*) from listing_mapping_suggestions where organization_id=md5('outside')::uuid),0::bigint,
  'suggestion RPC does not inspect another tenant');

select is((preview_price_change(md5('inv-org')::uuid,jsonb_build_array(jsonb_build_object(
  'variation_id',md5('inv-var')::uuid,'channel','central','price_minor',1001,'minimum_price_minor',800,
  'cost_minor',500,'discount_bps',333,'marketplace_fee_bps',1000,'payment_fee_bps',250,
  'freight_minor',101,'tax_minor',99)))->'items'->0->>'profit_minor')::bigint,143::bigint,
  'fees use basis points and round half away only at the final minor unit');
select throws_ok($$select preview_price_change(md5('inv-org')::uuid,jsonb_build_array(jsonb_build_object(
  'variation_id',md5('inv-var')::uuid,'channel','central','price_minor',799,'minimum_price_minor',800)))$$,
  '23514',null,'price below minimum is rejected');

select preview_price_change(md5('inv-org')::uuid,jsonb_build_array(jsonb_build_object(
  'variation_id',md5('inv-var')::uuid,'channel','central','price_minor',1200,'minimum_price_minor',800,
  'cost_minor',500,'markup_bps',14000,'target_margin_bps',2500))) as preview \gset price_
select lives_ok(format('select apply_price_change(%L,%L,%L)',md5('inv-org')::uuid,
  (:'price_preview'::jsonb->>'token')::uuid,:'price_preview'::jsonb->>'hash'),'matching price preview applies');
select is((select price_minor from price_settings where variation_id=md5('inv-var')::uuid),1200::bigint,
  'applied central price uses minor units');
select is((select count(*) from price_history where variation_id=md5('inv-var')::uuid),1::bigint,
  'price apply writes immutable history');
select throws_ok(format('select apply_price_change(%L,%L,%L)',md5('inv-org')::uuid,
  (:'price_preview'::jsonb->>'token')::uuid,'wrong-hash'),'22023',null,'wrong or reused preview hash is rejected');

select preview_price_change(md5('inv-org')::uuid,jsonb_build_array(jsonb_build_object(
  'variation_id',md5('sku-other')::uuid,'channel','central','price_minor',1500))) as preview \gset stale_
reset role;
update price_change_previews set expires_at=clock_timestamp()-interval '1 second'
  where token=(:'stale_preview'::jsonb->>'token')::uuid;
set local role authenticated;
select set_config('request.jwt.claim.sub',md5('inv-user')::text,true);
select throws_ok(format('select apply_price_change(%L,%L,%L)',md5('inv-org')::uuid,
  (:'stale_preview'::jsonb->>'token')::uuid,:'stale_preview'::jsonb->>'hash'),'22023',null,
  'expired price preview cannot apply');

select preview_listing_bulk_command(md5('inv-org')::uuid,jsonb_build_array(
  jsonb_build_object('channel','ML','account_id',md5('map-account')::uuid,'external_listing_id','EAN',
    'external_variation_id','1','kind','status','payload',jsonb_build_object('status','paused')),
  jsonb_build_object('channel','ML','account_id',md5('map-account')::uuid,'external_listing_id','RANK',
    'external_variation_id','1','kind','status','payload',jsonb_build_object('status','paused')))) as preview \gset listing_
select is((:'listing_preview'::jsonb->>'affected')::integer,2,'listing preview reports the affected count');
select lives_ok(format('select apply_listing_bulk_command(%L,%L,%L)',md5('inv-org')::uuid,
  (:'listing_preview'::jsonb->>'token')::uuid,:'listing_preview'::jsonb->>'hash'),
  'authorized listing preview applies');
select is((select count(*) from listing_commands where status='queued' and external_listing_id in('EAN','RANK')),2::bigint,
  'listing apply queues every confirmed affected record');
select throws_ok($$select preview_listing_bulk_command(md5('inv-org')::uuid,jsonb_build_array(
  jsonb_build_object('channel','ML','account_id',md5('map-account')::uuid,'external_listing_id','EAN',
    'external_variation_id','1','kind','price','payload',jsonb_build_object('price_minor',12.5))))$$,
  '22023',null,'price payload requires a nonnegative integer minor unit');
select throws_ok($$select preview_listing_bulk_command(md5('inv-org')::uuid,jsonb_build_array(
  jsonb_build_object('channel','ML','account_id',md5('map-account')::uuid,'external_listing_id','EAN',
    'external_variation_id','1','kind','status','payload',jsonb_build_object('status','deleted'))))$$,
  '22023',null,'status payload allows only active or paused');
select throws_ok($$select preview_listing_bulk_command(md5('inv-org')::uuid,jsonb_build_array(
  jsonb_build_object('channel','ML','account_id',md5('map-account')::uuid,'external_listing_id','EAN',
    'external_variation_id','1','kind','edit','payload',jsonb_build_object('description','missing title'))))$$,
  '22023',null,'edit payload requires its complete validated fields');

reset role;
update marketplace_accounts set capabilities='["listing.edit"]' where id=md5('map-account')::uuid;
set local role authenticated;
select set_config('request.jwt.claim.sub',md5('inv-user')::text,true);
select lives_ok($$select preview_listing_bulk_command(md5('inv-org')::uuid,jsonb_build_array(
  jsonb_build_object('channel','ML','account_id',md5('map-account')::uuid,'external_listing_id','EAN',
    'external_variation_id','1','kind','edit','idempotency_key','edit-without-price','payload',
    jsonb_build_object('title','Produto','description','Descrição','images','[]'::jsonb,'attributes','{}'::jsonb,
      'variations','[]'::jsonb,'status','active'))))$$,
  'listing.edit alone can preview an edit without price');
select throws_ok($$select preview_listing_bulk_command(md5('inv-org')::uuid,jsonb_build_array(
  jsonb_build_object('channel','ML','account_id',md5('map-account')::uuid,'external_listing_id','EAN',
    'external_variation_id','1','kind','edit','idempotency_key','edit-missing-price-capability','payload',
    jsonb_build_object('title','Produto','description','Descrição','images','[]'::jsonb,'attributes','{}'::jsonb,
      'variations','[]'::jsonb,'price_minor',1200,'status','active'))))$$,
  '42501',null,'edit containing price requires price.write during preview');
reset role;
update marketplace_accounts set capabilities='["listing.edit","price.write"]' where id=md5('map-account')::uuid;
set local role authenticated;
select set_config('request.jwt.claim.sub',md5('inv-user')::text,true);
select preview_listing_bulk_command(md5('inv-org')::uuid,jsonb_build_array(
  jsonb_build_object('channel','ML','account_id',md5('map-account')::uuid,'external_listing_id','EAN',
    'external_variation_id','1','kind','edit','idempotency_key','edit-contract-1','payload',
    jsonb_build_object('title','Produto','description','Descrição','images','[]'::jsonb,'attributes','{}'::jsonb,
      'variations','[]'::jsonb,'price_minor',1200,'status','active')))) as preview \gset edit_
select lives_ok(format('select apply_listing_bulk_command(%L,%L,%L)',md5('inv-org')::uuid,
  (:'edit_preview'::jsonb->>'token')::uuid,:'edit_preview'::jsonb->>'hash'),
  'edit with both capabilities applies');
select is((select idempotency_key from listing_commands where kind='edit' order by created_at desc limit 1),
  'edit-contract-1','apply preserves the editor idempotency key');
select preview_listing_bulk_command(md5('inv-org')::uuid,jsonb_build_array(
  jsonb_build_object('channel','ML','account_id',md5('map-account')::uuid,'external_listing_id','EAN',
    'external_variation_id','1','kind','edit','idempotency_key','edit-contract-2','payload',
    jsonb_build_object('title','Produto','description','Descrição','images','[]'::jsonb,'attributes','{}'::jsonb,
      'variations','[]'::jsonb,'price_minor',1300,'status','active')))) as preview \gset edit_revoked_
reset role;
update marketplace_accounts set capabilities='["listing.edit"]' where id=md5('map-account')::uuid;
set local role authenticated;
select set_config('request.jwt.claim.sub',md5('inv-user')::text,true);
select throws_ok(format('select apply_listing_bulk_command(%L,%L,%L)',md5('inv-org')::uuid,
  (:'edit_revoked_preview'::jsonb->>'token')::uuid,:'edit_revoked_preview'::jsonb->>'hash'),'42501',null,
  'edit containing price revalidates price.write during apply');
reset role;
delete from listing_commands where kind<>'edit';
set local role service_role;
select is((select count(*) from claim_listing_command(md5('edit-worker')::uuid,'ML')),0::bigint,
  'worker does not claim price-bearing edit without price.write');
reset role;
update marketplace_accounts set capabilities='["listing.edit","price.write"]' where id=md5('map-account')::uuid;
set local role authenticated;
select set_config('request.jwt.claim.sub',md5('inv-user')::text,true);

select preview_listing_bulk_command(md5('inv-org')::uuid,jsonb_build_array(
  jsonb_build_object('channel','ML','account_id',md5('map-account')::uuid,'external_listing_id','EAN',
    'external_variation_id','1','kind','status','payload',jsonb_build_object('status','active')))) as preview \gset revoked_
reset role;
update marketplace_accounts set capabilities='["price.write"]' where id=md5('map-account')::uuid;
set local role authenticated;
select set_config('request.jwt.claim.sub',md5('inv-user')::text,true);
select throws_ok(format('select apply_listing_bulk_command(%L,%L,%L)',md5('inv-org')::uuid,
  (:'revoked_preview'::jsonb->>'token')::uuid,:'revoked_preview'::jsonb->>'hash'),'42501',null,
  'apply revalidates a revoked listing capability');
select is((select count(*) from listing_commands where idempotency_key like (:'revoked_preview'::jsonb->>'token')||'%'),0::bigint,
  'revoked capability creates no command');

reset role;
update marketplace_accounts set capabilities='["listing.edit","price.write"]',listing_write_enabled=true where id=md5('map-account')::uuid;
set local role authenticated;
select set_config('request.jwt.claim.sub',md5('inv-user')::text,true);
select preview_listing_bulk_command(md5('inv-org')::uuid,jsonb_build_array(
  jsonb_build_object('channel','ML','account_id',md5('map-account')::uuid,'external_listing_id','EAN',
    'external_variation_id','1','kind','price','payload',jsonb_build_object('price_minor',1200)))) as preview \gset disabled_
reset role;
update marketplace_accounts set listing_write_enabled=false where id=md5('map-account')::uuid;
set local role authenticated;
select set_config('request.jwt.claim.sub',md5('inv-user')::text,true);
select throws_ok(format('select apply_listing_bulk_command(%L,%L,%L)',md5('inv-org')::uuid,
  (:'disabled_preview'::jsonb->>'token')::uuid,:'disabled_preview'::jsonb->>'hash'),'42501',null,
  'apply revalidates listing_write_enabled');
reset role;
set local role service_role;
select is((select count(*) from claim_listing_command(md5('review-worker')::uuid,'ML')),0::bigint,
  'worker does not claim commands after capability is disabled');
reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub',md5('inv-user')::text,true);

reset role;
update organization_members set business_role='operator' where user_id=md5('inv-user')::uuid;
set local role authenticated;
select set_config('request.jwt.claim.sub',md5('inv-user')::text,true);
select throws_ok($$select preview_listing_bulk_command(md5('inv-org')::uuid,jsonb_build_array(
  jsonb_build_object('channel','ML','account_id',md5('map-account')::uuid,'external_listing_id','EAN',
    'external_variation_id','1','kind','status','payload',jsonb_build_object('status','active')),
  jsonb_build_object('channel','ML','account_id',md5('map-account')::uuid,'external_listing_id','RANK',
    'external_variation_id','1','kind','status','payload',jsonb_build_object('status','active'))))$$,
  '42501',null,'operator cannot preview a bulk listing command');
select throws_ok($$update price_history set price_minor=1$$,'42501',null,'price history cannot be edited directly');

select * from finish();
rollback;
