begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
\ir fixtures/inventory.psql

select plan(16);
select has_function('sync_private','guard_sync_stock_write',array['uuid','integer','text','text','bigint'],'write guard exists');
select has_function('sync_private','install_sync_scheduler',array['text','text'],'Vault-backed cron installer exists');
select throws_ok($$select sync_private.install_sync_scheduler('project_url','sync_scheduler_key')$$,
  '55000',null,'local database reports missing scheduler dependencies');

update organization_members set business_role='manager';
insert into marketplace_accounts(organization_id,channel,id,name,status,capabilities)
values(md5('inv-org')::uuid,'ML',md5('page-account')::uuid,'Conta paginada','connected','["stock.write","stock.read"]');
insert into listings(organization_id,channel,account_id,external_listing_id,title,price,status)
select md5('inv-org')::uuid,'ML',md5('page-account')::uuid,'MLB'||n,'Produto '||n,10,'active'
from generate_series(1,105)n;
insert into listing_variations(organization_id,channel,account_id,external_listing_id,external_variation_id)
select md5('inv-org')::uuid,'ML',md5('page-account')::uuid,'MLB'||n,'' from generate_series(1,105)n;
insert into listing_mappings(organization_id,channel,account_id,external_listing_id,external_variation_id,variation_id)
select md5('inv-org')::uuid,'ML',md5('page-account')::uuid,'MLB'||n,'',md5('inv-var')::uuid from generate_series(1,105)n;
set local role authenticated;
select set_config('request.jwt.claim.sub',md5('inv-user')::text,true);
select * from apply_inventory_command(md5('inv-org')::uuid,md5('inv-var')::uuid,md5('origem')::uuid,
 'adjust_in',10,'hardening-stock',md5('inv-user')::uuid,'Carga');
reset role;
set local role service_role;
select is((select count(*) from dispatch_inventory_outbox('page-dispatch',10)),1::bigint,'source stock is dispatched');
reset role;
delete from sync_jobs where job_kind='stock_write';
set local role service_role;
select is(schedule_sync_reconciliation(100),100,'first reconciliation page contains 100 mappings');
reset role;
update sync_jobs set status='conflict' where job_kind='reconcile';
set local role service_role;
select is(schedule_sync_reconciliation(100),5,'cursor advances past 100 existing conflicts');
select is((select count(*) from sync_jobs where job_kind='reconcile'),105::bigint,'every mapping is eventually scheduled');
select is(schedule_sync_reconciliation(100),0,'completed cursor wraps without duplicating hourly jobs');

select * from claim_sync_reconciliation_jobs('stale-worker',1) \gset stale_
reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub',md5('inv-user')::text,true);
select * from apply_inventory_command(md5('inv-org')::uuid,md5('inv-var')::uuid,md5('origem')::uuid,
 'adjust_in',1,'newer-stock',md5('inv-user')::uuid,'Nova alteração');
reset role;
insert into sync_jobs(id,organization_id,job_kind,channel,account_id,external_listing_id,external_variation_id,
 variation_id,source_outbox_version,source_version,desired_quantity,payload,idempotency_key,status,attempt,worker_id,lease_expires_at)
select md5('stale-conflict-job')::uuid,organization_id,'reconcile',channel,account_id,external_listing_id,
 external_variation_id,variation_id,source_outbox_version,source_version,desired_quantity,payload,'stale-conflict-job',
 'processing',1,'conflict-worker',clock_timestamp()+interval '5 minutes'
from sync_jobs where id=:'stale_id'::uuid;
insert into sync_job_attempts(job_id,attempt,worker_id) values(md5('stale-conflict-job')::uuid,1,'conflict-worker');
set local role service_role;
select is(finish_sync_reconciliation_job(md5('stale-conflict-job')::uuid,1,'conflict-worker','conflict',
 'newer_external','Externo mais novo',null,'external-v2',99),true,
 'conflict completion is handled while a newer central version exists');
select is((select count(*) from sync_conflicts where job_id=md5('stale-conflict-job')::uuid),0::bigint,
 'conflict creation refuses an obsolete central source version');
select is(sync_private.guard_sync_stock_write(:'stale_id'::uuid,:'stale_attempt'::integer,:'stale_worker_id','after',:'stale_source_version'::bigint)->>'allowed','false',
  'post-write guard rejects a stale write even after lease ownership changes');
select is((select count(*) from sync_jobs
  where organization_id=(select organization_id from sync_jobs where id=:'stale_id'::uuid)
    and channel=(select channel from sync_jobs where id=:'stale_id'::uuid)
    and account_id=(select account_id from sync_jobs where id=:'stale_id'::uuid)
    and external_listing_id=(select external_listing_id from sync_jobs where id=:'stale_id'::uuid)
    and external_variation_id=(select external_variation_id from sync_jobs where id=:'stale_id'::uuid)
    and job_kind='stock_write'
    and source_version=(select max(version) from inventory_outbox where organization_id=md5('inv-org')::uuid)
    and status in('pending','leased','processing','confirmed')),1::bigint,
  'stale post-write retains exactly one latest active stock write');

select sync_private.enqueue_latest_stock_write(
  (select job from sync_jobs job where job.id=:'stale_id'::uuid),
  99,
  'duplicate'
) as reused_compensation_id \gset duplicate_
select is((select count(*) from sync_jobs
  where organization_id=(select organization_id from sync_jobs where id=:'stale_id'::uuid)
    and channel=(select channel from sync_jobs where id=:'stale_id'::uuid)
    and account_id=(select account_id from sync_jobs where id=:'stale_id'::uuid)
    and external_listing_id=(select external_listing_id from sync_jobs where id=:'stale_id'::uuid)
    and external_variation_id=(select external_variation_id from sync_jobs where id=:'stale_id'::uuid)
    and job_kind='stock_write'
    and source_version=(select max(version) from inventory_outbox where organization_id=md5('inv-org')::uuid)
    and status in ('pending','leased','processing','confirmed')),1::bigint,
  'latest stock enqueue reuses an equivalent active write');

reset role;
update listings set status='under_review'
where organization_id=(select organization_id from sync_jobs where id=:'stale_id'::uuid)
  and channel=(select channel from sync_jobs where id=:'stale_id'::uuid)
  and account_id=(select account_id from sync_jobs where id=:'stale_id'::uuid)
  and external_listing_id=(select external_listing_id from sync_jobs where id=:'stale_id'::uuid);
insert into sync_jobs(id,organization_id,job_kind,channel,account_id,external_listing_id,external_variation_id,
 variation_id,source_version,desired_quantity,payload,idempotency_key,status)
select md5('under-review-stock')::uuid,organization_id,'stock_write',channel,account_id,external_listing_id,
 external_variation_id,variation_id,source_version,desired_quantity,payload,'under-review-stock','pending'
from sync_jobs where id=:'stale_id'::uuid;
select is((select status from sync_jobs where id=md5('under-review-stock')::uuid),'superseded',
  'stock writes wait without failing while a listing is under review');
update listings set status='active'
where organization_id=(select organization_id from sync_jobs where id=:'stale_id'::uuid)
  and channel=(select channel from sync_jobs where id=:'stale_id'::uuid)
  and account_id=(select account_id from sync_jobs where id=:'stale_id'::uuid)
  and external_listing_id=(select external_listing_id from sync_jobs where id=:'stale_id'::uuid);

insert into sync_jobs(id,organization_id,job_kind,channel,account_id,external_listing_id,external_variation_id,
 variation_id,source_version,desired_quantity,payload,idempotency_key,status)
select md5('redundant-confirmed')::uuid,organization_id,'stock_write',channel,account_id,external_listing_id,
 external_variation_id,variation_id,source_version,desired_quantity,payload,'redundant-confirmed','pending'
from sync_jobs where id=:'stale_id'::uuid;
insert into sync_jobs(id,organization_id,job_kind,channel,account_id,external_listing_id,external_variation_id,
 variation_id,source_version,desired_quantity,payload,idempotency_key,status)
select md5('redundant-pending')::uuid,organization_id,'stock_write',channel,account_id,external_listing_id,
 external_variation_id,variation_id,source_version,desired_quantity,payload,'redundant-pending','pending'
from sync_jobs where id=:'stale_id'::uuid;
update sync_jobs set status='confirmed',observed_quantity=desired_quantity where id=md5('redundant-confirmed')::uuid;
select is((select status from sync_jobs where id=md5('redundant-pending')::uuid),'superseded',
  'a confirmed stock write supersedes an identical pending compensation');

insert into sync_conflicts(id,organization_id,job_id,channel,account_id,external_listing_id,external_variation_id,
 variation_id,source_version,central_quantity,external_quantity,status)
select md5('stale-accept')::uuid,organization_id,id,channel,account_id,external_listing_id,external_variation_id,
 variation_id,source_version,desired_quantity,desired_quantity+1,'open' from sync_jobs where job_kind='reconcile' limit 1;
reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub',md5('inv-user')::text,true);
select throws_ok(format('select resolve_sync_conflict(%L,%L,%L,%s)',md5('inv-org')::uuid,md5('stale-accept')::uuid,
 'external',(select source_version from sync_conflicts where id=md5('stale-accept')::uuid)),
 '22023',null,'external stock can never replace the central ERP stock');

select * from finish();
rollback;
