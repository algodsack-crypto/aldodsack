begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
\ir fixtures/inventory.psql

select plan(9);
select has_function('public','schedule_marketplace_catalog_scans',array['integer','integer'],
  'periodic catalog scan scheduler exists');

insert into marketplace_accounts(organization_id,channel,id,name,status,capabilities) values
  (md5('inv-org')::uuid,'ML',md5('catalog-connected')::uuid,'ML conectada','connected','["catalog.read"]'),
  (md5('inv-org')::uuid,'ML',md5('catalog-disconnected')::uuid,'ML desconectada','disconnected','["catalog.read"]'),
  (md5('inv-org')::uuid,'Shopee',md5('catalog-shopee')::uuid,'Shopee conectada','connected','["catalog.read"]');

set local role service_role;
select is(schedule_marketplace_catalog_scans(15,10),1::bigint,'first run queues one connected ML catalog');
select is((select count(*) from webhook_inbox
  where event_key::jsonb->>0='catalog' and event_key::jsonb->>1='scheduled'),1::bigint,
  'scheduled scan creates one catalog inbox event');
select is((select account_id from webhook_inbox
  where event_key::jsonb->>0='catalog' and event_key::jsonb->>1='scheduled'),
  md5('catalog-connected')::uuid,'only the connected ML account is queued');
select is((select count(*) from sync_jobs j join webhook_inbox i on i.id=j.event_id
  where i.event_key::jsonb->>0='catalog' and i.event_key::jsonb->>1='scheduled'
    and j.status='queued'),1::bigint,
  'scheduled scan creates a worker job');
select is(schedule_marketplace_catalog_scans(15,10),0::bigint,'same interval does not queue a duplicate');

reset role;
update sync_jobs set status='done' where event_id in (
  select id from webhook_inbox
  where event_key::jsonb->>0='catalog' and event_key::jsonb->>1='scheduled');
set local role service_role;
select is(schedule_marketplace_catalog_scans(15,10),0::bigint,'recent completed scan respects cooldown');
reset role;
update webhook_inbox set
  received_at=clock_timestamp()-interval '16 minutes',
  event_key=jsonb_build_array('catalog','scheduled',0)::text
  where event_key::jsonb->>0='catalog' and event_key::jsonb->>1='scheduled';
set local role service_role;
select is(schedule_marketplace_catalog_scans(15,10),1::bigint,'expired cooldown queues the next scan');

reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub',md5('inv-user')::text,true);
select throws_ok('select schedule_marketplace_catalog_scans(15,10)','42501',null,
  'desktop users cannot schedule provider scans');

select * from finish();
rollback;
