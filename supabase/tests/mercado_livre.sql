begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
select plan(15);
\ir fixtures/inventory.psql
insert into marketplace_accounts(organization_id,channel,id,name)
values(md5('inv-org')::uuid,'ML',md5('ml')::uuid,'Conta');
insert into ml_private.accounts(org,account,seller,actor,cipher)
values(md5('inv-org')::uuid,md5('ml')::uuid,'7',md5('inv-user')::uuid,'fixture');
select is((select stock_enabled from ml_private.accounts),false,'writes disabled by default');
select ok(not has_schema_privilege('authenticated','ml_private','usage'),'private credentials');
select is(ml_private.record_event('7','event'),true,'seller routed');
select is(ml_private.record_event('7','event'),false,'duplicate');
select throws_ok($$select ml_private.record_event('8','event')$$,'P0002',null,'unknown seller');
select is((select count(*) from sync_jobs),1::bigint,'one durable job');
select is((select channel from sync_jobs),'ML','inbox job keeps the marketplace channel for account status');
select is((select account_id from sync_jobs),md5('ml')::uuid,
  'inbox job keeps the marketplace account for the last synchronization timestamp');
select is(ml_private.new_snapshot(md5('inv-org')::uuid,md5('ml')::uuid,'order','1','2026-01-02','{}'),true,'first snapshot');
select is(ml_private.new_snapshot(md5('inv-org')::uuid,md5('ml')::uuid,'order','1','2026-01-02','{}'),false,'duplicate snapshot');
select is(ml_private.new_snapshot(md5('inv-org')::uuid,md5('ml')::uuid,'order','1','2026-01-02','{"financial":"v2"}'),true,
  'same provider timestamp accepts an enriched snapshot once');
select is(ml_private.new_snapshot(md5('inv-org')::uuid,md5('ml')::uuid,'order','1','2026-01-01','{}'),false,'older snapshot');
insert into marketplace_accounts(organization_id,channel,id,name)
values(md5('inv-org')::uuid,'Shopee',md5('shop')::uuid,'Shopee');
do $$begin perform record_integration_event(md5('inv-org')::uuid,'Shopee',md5('shop')::uuid,'foreign');end$$;
select is((select count(*) from ml_private.claim_jobs('ml',10,'ML')),1::bigint,'worker only claims its provider');
select set_config('test.sync_created_at',(select updated_at::text from sync_jobs where channel='ML'),true);
select is((select finish_sync_job(id,attempt,worker_id,'done') from sync_jobs where channel='ML'),true,
  'worker records the completed inbox synchronization');
select ok((select updated_at>current_setting('test.sync_created_at')::timestamptz from sync_jobs where channel='ML'),
  'completed synchronization advances the timestamp shown in integrations');
select * from finish();
rollback;
