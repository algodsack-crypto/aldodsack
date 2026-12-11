begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
\ir fixtures/inventory.psql

select plan(1);

update organization_members set business_role='manager';
insert into marketplace_accounts(organization_id,channel,id,name,status,capabilities)
values(md5('inv-org')::uuid,'ML',md5('zero-account')::uuid,'Conta sem saldo','connected','["stock.read","stock.write"]');
insert into listings(organization_id,channel,account_id,external_listing_id,title,price,status)
values(md5('inv-org')::uuid,'ML',md5('zero-account')::uuid,'MLB999000001','Produto sem saldo',10,'active');
insert into listing_variations(organization_id,channel,account_id,external_listing_id,external_variation_id)
values(md5('inv-org')::uuid,'ML',md5('zero-account')::uuid,'MLB999000001','');
insert into listing_mappings(organization_id,channel,account_id,external_listing_id,external_variation_id,variation_id)
values(md5('inv-org')::uuid,'ML',md5('zero-account')::uuid,'MLB999000001','',md5('inv-var')::uuid);

set local role service_role;
select public.schedule_sync_reconciliation(1000);
select is((select count(*) from sync_jobs where external_listing_id='MLB999000001'
  and job_kind='reconcile' and desired_quantity=0),1::bigint,
  'a linked SKU without inventory movements is scheduled with zero stock');

select * from finish();
rollback;
