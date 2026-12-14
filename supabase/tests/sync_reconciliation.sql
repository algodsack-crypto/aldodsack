begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
\ir fixtures/inventory.psql

select plan(32);
select has_table('public','sync_conflicts','sync conflicts exist');
select has_table('public','sync_job_attempts','sync attempt history exists');
select has_function('public','dispatch_inventory_outbox',array['text','integer'],'transactional outbox dispatcher exists');
select has_function('public','claim_sync_reconciliation_jobs',array['text','integer'],'atomic job claim exists');
select has_function('public','finish_sync_reconciliation_job',array['uuid','integer','text','text','text','text','integer','text','integer'],'lease-safe finish exists');
select has_function('public','retry_sync_job',array['uuid','uuid'],'manual retry RPC exists');
select has_function('public','resolve_sync_conflict',array['uuid','uuid','text','bigint'],'conflict resolution RPC exists');

update organization_members set business_role='manager';
insert into marketplace_accounts(organization_id,channel,id,name,status,capabilities) values
 (md5('inv-org')::uuid,'ML',md5('sync-ml')::uuid,'ML principal','connected','["stock.write","stock.read"]'),
 (md5('inv-org')::uuid,'Shopee',md5('sync-shopee')::uuid,'Shopee principal','connected','["stock.write","stock.read"]');
insert into listings values
 (md5('inv-org')::uuid,'ML',md5('sync-ml')::uuid,'MLB1','Produto ML',10,'active'),
 (md5('inv-org')::uuid,'Shopee',md5('sync-shopee')::uuid,'SHP1','Produto Shopee',10,'active');
insert into listing_variations values
 (md5('inv-org')::uuid,'ML',md5('sync-ml')::uuid,'MLB1','1',null,null,'{}'),
 (md5('inv-org')::uuid,'Shopee',md5('sync-shopee')::uuid,'SHP1','A',null,null,'{}');
insert into listing_mappings values
 (md5('inv-org')::uuid,'ML',md5('sync-ml')::uuid,'MLB1','1',md5('inv-var')::uuid),
 (md5('inv-org')::uuid,'Shopee',md5('sync-shopee')::uuid,'SHP1','A',md5('inv-var')::uuid);

set local role authenticated;
select set_config('request.jwt.claim.sub',md5('inv-user')::text,true);
select * from apply_inventory_command(md5('inv-org')::uuid,md5('inv-var')::uuid,md5('origem')::uuid,
 'adjust_in',3,'sync-change',md5('inv-user')::uuid,'Recebimento');
reset role;
set local role service_role;
select is((select count(*) from dispatch_inventory_outbox('dispatcher',10)),1::bigint,'one source event is dispatched');
select is((select count(*) from sync_jobs where source_outbox_version is not null),2::bigint,'one idempotent job fans out per mapped account');
select is((select count(*) from dispatch_inventory_outbox('dispatcher',10)),0::bigint,'duplicate dispatch creates no work');
select is((select count(distinct idempotency_key) from sync_jobs where source_outbox_version is not null),2::bigint,'fan-out keys are unique');

create temporary table claimed as select * from claim_sync_reconciliation_jobs('worker-a',1);
select is((select count(*) from claimed),1::bigint,'worker claims one job');
select is((select status from sync_jobs where id=(select id from claimed)),'leased','claim records lease state');
select is((select count(*) from claim_sync_reconciliation_jobs('worker-b',1)),1::bigint,'partial provider work remains independently claimable');
select is((select finish_sync_reconciliation_job(id,attempt,'worker-a','confirmed',null,null,null,'pv-1',desired_quantity) from claimed),true,'current lease confirms after readback');
select is((select finish_sync_reconciliation_job(id,attempt,'worker-a','confirmed',null,null,null,'pv-1',desired_quantity) from claimed),false,'duplicate completion is ignored');

reset role;
update sync_jobs set status='leased',worker_id='expired',lease_expires_at=clock_timestamp()-interval '1 second'
 where id=(select id from sync_jobs where status='leased' limit 1);
set local role service_role;
select is((select count(*) from reclaim_expired_sync_leases()),1::bigint,'watchdog reclaims expired lease');
select is((select status from sync_jobs where worker_id is null and last_error_code='lease_expired' limit 1),'pending','expired lease returns to pending');

create temporary table retry_job as select * from claim_sync_reconciliation_jobs('retry-worker',1);
select is((select finish_sync_reconciliation_job(id,attempt,'retry-worker','retry','rate_limited','Limite temporário',45,null,null) from retry_job),true,'429 schedules retry');
select ok((select available_at>=clock_timestamp()+interval '44 seconds' from sync_jobs where id=(select id from retry_job)),'provider retry hint is respected');
grant select on retry_job to authenticated;

reset role;
update organization_members set business_role='operator';
set local role authenticated;
select set_config('request.jwt.claim.sub',md5('inv-user')::text,true);
select lives_ok(format('select retry_sync_job(%L,%L)',md5('inv-org')::uuid,(select id from retry_job)),'operator can retry ordinary job');
select is((select attempt from sync_jobs where id=(select id from retry_job)),
  (select max(attempt) from sync_job_attempts where job_id=(select id from retry_job)),
  'manual retry preserves the durable attempt generation');
select throws_ok(format('select retry_sync_job(%L,%L)',md5('other-org')::uuid,(select id from retry_job)),'42501',null,'cross-tenant retry is denied');

reset role;
insert into sync_conflicts(id,organization_id,job_id,channel,account_id,external_listing_id,external_variation_id,
 variation_id,source_version,central_quantity,external_quantity,external_version,status)
select md5('sync-conflict')::uuid,organization_id,id,channel,account_id,external_listing_id,external_variation_id,
 variation_id,source_version,11,14,'newer-external','open' from sync_jobs where source_outbox_version is not null limit 1;
set local role authenticated;
select set_config('request.jwt.claim.sub',md5('inv-user')::text,true);
select throws_ok(format('select resolve_sync_conflict(%L,%L,%L,%s)',md5('inv-org')::uuid,md5('sync-conflict')::uuid,'central',
 (select source_version from sync_conflicts where id=md5('sync-conflict')::uuid)),'42501',null,'operator cannot resolve high-impact conflict');
reset role;
update organization_members set business_role='manager';
set local role authenticated;
select set_config('request.jwt.claim.sub',md5('inv-user')::text,true);
select throws_ok(format('select resolve_sync_conflict(%L,%L,%L,%s)',md5('inv-org')::uuid,md5('sync-conflict')::uuid,'central',999),
 '40001',null,'stale conflict version is rejected');
select lives_ok(format('select resolve_sync_conflict(%L,%L,%L,%s)',md5('inv-org')::uuid,md5('sync-conflict')::uuid,'central',
 (select source_version from sync_conflicts where id=md5('sync-conflict')::uuid)),'manager resolves current conflict');
select is((select status from sync_conflicts where id=md5('sync-conflict')::uuid),'resolved','resolution is persisted');
select is((select count(*) from organization_audit_log where action='sync.conflict.resolved'),1::bigint,'resolution is audited');
select results_eq('select distinct organization_id from sync_jobs','values (md5(''inv-org'')::uuid)','RLS exposes only current tenant jobs');
select throws_ok($$update sync_jobs set status='confirmed'$$,'42501',null,'desktop cannot mutate job state directly');
select ok((select count(*)>0 from sync_connection_health(md5('inv-org')::uuid)),'connection health is available');
select is((select count(*) from sync_jobs where status='dead_letter' and retention_until>=created_at+interval '364 days'),0::bigint,'no unexpected dead letters');

select * from finish();
rollback;
