begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
select plan(33);
select has_schema('shopee_private');
select has_table('shopee_private','accounts','private Shopee accounts exist');
select has_table('shopee_private','oauth_states','one-time OAuth states exist');
select has_table('shopee_private','provider_cursors','resumable provider cursors exist');
select has_table('shopee_private','listing_idempotency','listing idempotency state exists');
select function_privs_are('shopee_private','consume_state',array['text'], 'service_role',array['EXECUTE']);
select function_privs_are('shopee_private','record_event',array['bigint','text'], 'service_role',array['EXECUTE']);
select function_privs_are('shopee_private','reserve_listing',array['uuid','uuid','text','text'], 'service_role',array['EXECUTE']);
select table_privs_are('shopee_private','accounts','authenticated',array[]::text[]);
select table_privs_are('shopee_private','oauth_states','anon',array[]::text[]);
select col_is_pk('shopee_private','listing_idempotency',array['org','account','idempotency_key']);
select col_is_pk('shopee_private','provider_cursors',array['org','account','kind']);
select ok(has_schema_privilege('service_role','shopee_private','usage'),'service role can operate the private adapter schema');
\ir fixtures/inventory.psql
update organization_members set business_role='manager' where organization_id=md5('inv-org')::uuid;
insert into marketplace_accounts(organization_id,channel,id,name,status,capabilities,listing_write_enabled) values
 (md5('inv-org')::uuid,'Shopee',md5('shop')::uuid,'Shopee','connected','["catalog.read","stock.read","stock.write","listing.create"]',true);
insert into shopee_private.accounts(org,account,shop_id,actor,cipher,expires_at,approved,warehouse) values
 (md5('inv-org')::uuid,md5('shop')::uuid,42,md5('inv-user')::uuid,'cipher',now()+interval '1 hour',true,md5('origem')::uuid);
insert into shopee_private.oauth_states(state_hash,org,account,actor,expires_at) values
 (repeat('a',64),md5('inv-org')::uuid,md5('shop')::uuid,md5('inv-user')::uuid,now()+interval '10 minutes');
set local role service_role;
select ok((shopee_private.consume_state(repeat('a',64))).consumed_at is not null,'oauth state is consumed once');
select is((shopee_private.consume_state(repeat('a',64))).state_hash,null::text,'oauth replay is rejected');
select is(shopee_private.record_event(42,'push:1'),true,'approved shop records push');
select is(shopee_private.record_event(42,'push:1'),false,'push replay is idempotent');
select is(shopee_private.reserve_listing(md5('inv-org')::uuid,md5('shop')::uuid,'create-1',repeat('b',64)),null,'listing reservation starts pending');
select is((select status from shopee_private.listing_idempotency where idempotency_key='create-1'),'pending','pending state persists before provider call');
select shopee_private.mark_listing_unknown(md5('inv-org')::uuid,md5('shop')::uuid,'create-1');
select is((select status from shopee_private.listing_idempotency where idempotency_key='create-1'),'unknown','timeout state persists');
select shopee_private.confirm_listing(md5('inv-org')::uuid,md5('shop')::uuid,'create-1','42');
select results_eq($$select status,external_id from shopee_private.listing_idempotency where idempotency_key='create-1'$$,
 $$select 'confirmed'::text,'42'::text$$,'authoritative recovery confirms reservation');
select is(shopee_private.claim_refresh(md5('inv-org')::uuid,md5('shop')::uuid,md5('lock-1')::uuid),true,'first token refresh owns lease');
select is(shopee_private.claim_refresh(md5('inv-org')::uuid,md5('shop')::uuid,md5('lock-2')::uuid),false,'concurrent token refresh is excluded');
select is(shopee_private.complete_refresh(md5('inv-org')::uuid,md5('shop')::uuid,md5('lock-2')::uuid,'stale',now()+interval '2 hours'),false,'stale worker cannot overwrite grant');
select is(shopee_private.complete_refresh(md5('inv-org')::uuid,md5('shop')::uuid,md5('lock-1')::uuid,'fresh',now()+interval '2 hours'),true,'refresh owner atomically stores grant');
reset role;
select set_config('request.jwt.claim.sub',md5('inv-user')::text,true);
select lives_ok($q$select preview_listing_bulk_command(md5('inv-org')::uuid,jsonb_build_array(jsonb_build_object(
 'channel','Shopee','account_id',md5('shop')::uuid,'external_listing_id','','external_variation_id','','kind','create',
 'payload',jsonb_build_object('item_name','Caneca','category_id',1),'idempotency_key','create-command')))$q$,
 'caller can preview a Shopee create command');
select is((select (preview_listing_bulk_command(md5('inv-org')::uuid,jsonb_build_array(jsonb_build_object(
 'channel','Shopee','account_id',md5('shop')::uuid,'external_listing_id','','external_variation_id','','kind','create',
 'payload',jsonb_build_object('item_name','Caneca','category_id',1),'idempotency_key','create-command-apply')))->>'affected')::int),1,
 'create preview validates one command');
with p as(select preview_listing_bulk_command(md5('inv-org')::uuid,jsonb_build_array(jsonb_build_object(
 'channel','Shopee','account_id',md5('shop')::uuid,'external_listing_id','','external_variation_id','','kind','create',
 'payload',jsonb_build_object('item_name','Caneca','category_id',1),'idempotency_key','create-command-db'))) value)
select lives_ok(format('select apply_listing_bulk_command(%L,%L,%L)',md5('inv-org')::uuid,(value->>'token')::uuid,value->>'hash'),
 'caller can apply the create preview') from p;
select is((select kind from listing_commands where idempotency_key='create-command-db'),'create','create command is durable');
select is((select status from listing_commands where idempotency_key='create-command-db'),'queued','approved create command is queued');
set local role service_role;
select is((select kind from claim_listing_command(md5('create-worker')::uuid,'Shopee')),'create','worker claims create with listing.create gate');
select lives_ok($q$select record_marketplace_review(jsonb_build_object('organization_id',md5('inv-org')::uuid,'channel','Shopee',
 'account_id',md5('shop')::uuid,'kind','order','external_id','UNKNOWN-1','provider_status','UNKNOWN','occurred_at',now()))$q$,
 'unknown provider state enters review inbox');
select is((select count(*) from marketplace_reviews where external_id='UNKNOWN-1'),1::bigint,'review record is durable');
select * from finish();rollback;
