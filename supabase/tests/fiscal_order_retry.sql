begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
\ir fixtures/inventory.psql

select plan(28);
select function_returns('ml_private','retry_pending_orders',array[]::name[],'integer','retry scheduler returns an integer count');
select ok(not has_function_privilege('anon','ml_private.retry_pending_orders()','execute'),'anonymous retries denied');
select ok(not has_function_privilege('authenticated','ml_private.retry_pending_orders()','execute'),'desktop retries denied');
select ok(not has_function_privilege('service_role','ml_private.retry_pending_orders()','execute'),'service role retries denied');

insert into marketplace_accounts(organization_id,channel,id,name,status)
values(md5('inv-org')::uuid,'ML',md5('retry')::uuid,'Fiscal','disconnected');
insert into ml_private.accounts(org,account,seller,actor,cipher,warehouse)
values(md5('inv-org')::uuid,md5('retry')::uuid,'71',md5('inv-user')::uuid,'fixture',md5('origem')::uuid);

insert into ml_private.snapshots(org,account,kind,id,updated,payload)
select md5('inv-org')::uuid,md5('retry')::uuid,'fiscal_order',id,now(),
  jsonb_build_object('status',case when id='104' then 'cancelled' else 'paid' end,
    'shipmentId',case id when 'bad-id' then '999' when '111' then 'invalid' else '9'||id end)
from unnest(array['101','102','103','104','105','106','107','108','109','110','111','112','bad-id']) id;
insert into ml_private.fiscal_snapshot_agenda(org,account,kind,external_order_id,shipment_id,logistic_type,
  dispatch_at,shipment_status,remote_order_status)
select org,account,kind,id,
  case when id<>'112' then payload->>'shipmentId' end,
  case id when '105' then 'fulfillment' when '110' then null else 'drop_off' end,
  case when id='106' then now()-interval '30 days' else now() end,
  case when id='107' then 'shipped' else 'ready_to_ship' end,
  case when id='108' then 'cancelled' else 'paid' end
from ml_private.snapshots where account=md5('retry')::uuid and id<>'109';
insert into orders(organization_id,channel,marketplace_account_id,external_order_id,status)
values(md5('inv-org')::uuid,'ML',md5('retry')::uuid,'103','paid');

-- An old webhook still in the queue blocks a retry independently of the cooldown.
insert into webhook_inbox(organization_id,channel,account_id,event_key,received_at)
values(md5('inv-org')::uuid,'ML',md5('retry')::uuid,'["orders_v2","/orders/102","delivery"]',now()-interval '7 days');
insert into sync_jobs(event_id,created_at,updated_at)
select id,received_at,received_at from webhook_inbox where account_id=md5('retry')::uuid;

select is(ml_private.retry_pending_orders(),0,'disconnected account skipped');
update marketplace_accounts set status='connected' where id=md5('retry')::uuid;
update ml_private.accounts set recovery=true where account=md5('retry')::uuid;
select is(ml_private.retry_pending_orders(),0,'account in recovery skipped');
update ml_private.accounts set recovery=false,warehouse=null where account=md5('retry')::uuid;
select is(ml_private.retry_pending_orders(),0,'account without warehouse skipped');
update ml_private.accounts set warehouse=md5('origem')::uuid where account=md5('retry')::uuid;
select is(ml_private.retry_pending_orders(),1,'only a paid pending sale with valid agenda, no ERP order and no active job qualifies');
select results_eq($$
  select i.event_key::jsonb->>0,i.event_key::jsonb->>1 from webhook_inbox i join sync_jobs j on j.event_id=i.id
  where i.account_id=md5('retry')::uuid and i.channel='ML' and j.status='queued' order by 2
$$,$$values ('orders_v2','/orders/101'),('orders_v2','/orders/102')$$,'worker receives the eligible order exactly once');
-- A separate delivery key keeps the inbox uniqueness constraint from masking a missing cooldown.
update webhook_inbox set received_at=now() where account_id=md5('retry')::uuid and event_key::jsonb->>1='/orders/102';
update sync_jobs set status='done',updated_at=now() where event_id in (
  select id from webhook_inbox where account_id=md5('retry')::uuid and event_key::jsonb->>1='/orders/102');
select is(ml_private.retry_pending_orders(),0,'recently completed webhook blocks a retry for the same order');

insert into listings(organization_id,channel,account_id,external_listing_id,title,price,status)
values(md5('inv-org')::uuid,'ML',md5('retry')::uuid,'MLB1','Produto',10,'active');
insert into listing_variations(organization_id,channel,account_id,external_listing_id,external_variation_id)
select md5('inv-org')::uuid,'ML',md5('retry')::uuid,'MLB1',v from unnest(array['11','12']) v;
insert into listing_mappings values(md5('inv-org')::uuid,'ML',md5('retry')::uuid,'MLB1','11',md5('inv-var')::uuid);
insert into stock_balances(organization_id,variation_id,warehouse_id,sellable_physical)
values(md5('inv-org')::uuid,md5('inv-var')::uuid,md5('origem')::uuid,1);

insert into ml_private.snapshots(org,account,kind,id,updated,payload)
select md5('inv-org')::uuid,md5('retry')::uuid,'order',id,now(),payload::jsonb from (values
  ('201','{"status":"paid","shipmentId":"9201","lines":[{"listingId":"MLB1","variationId":"11","quantity":2}]}'),
  ('202','{"status":"paid","shipmentId":"9202","lines":[{"listingId":"MLB1","variationId":"12","quantity":1}]}'),
  ('203','{"status":"paid"}'),
  ('204','{"status":"cancelled"}')
) s(id,payload);
insert into ml_private.fiscal_snapshot_agenda(org,account,external_order_id,shipment_id,logistic_type,dispatch_at,shipment_status)
select org,account,id,payload->>'shipmentId','xd_drop_off',now()+interval '1 day','ready_to_ship'
from ml_private.snapshots where account=md5('retry')::uuid and id in ('201','202');
select is((select ml_private.new_snapshot(org,account,kind,id,updated,payload) from ml_private.snapshots
  where account=md5('retry')::uuid and id='201'),false,'identical paid order without a review ignored');
insert into marketplace_reviews(organization_id,channel,account_id,kind,external_id,provider_status,occurred_at,payload,status)
select s.org,'ML',s.account,'order',s.id,r.reason,s.updated,s.payload,r.state
from ml_private.snapshots s join (values
  ('101','unmapped_line','open'),('201','insufficient_stock','open'),('202','unmapped_line','open'),
  ('203','insufficient_stock','resolved'),('203','invalid_refund','open'),('204','unmapped_line','open')
) r(id,reason,state) on r.id=s.id where s.account=md5('retry')::uuid;

select is((select ml_private.new_snapshot(org,account,kind,id,updated,payload) from ml_private.snapshots
  where account=md5('retry')::uuid and id='101'),false,'order review does not permit replay of identical fiscal discovery');
select is((select ml_private.new_snapshot(org,account,kind,id,updated-interval '1 hour',payload) from ml_private.snapshots
  where account=md5('retry')::uuid and id='201'),false,'open stock review never admits an older order');
select results_eq($$
  select id,ml_private.new_snapshot(org,account,kind,id,updated,payload) from ml_private.snapshots
  where account=md5('retry')::uuid and kind='order' order by id
$$,$$values ('201',true),('202',true),('203',false),('204',false)$$,
  'only identical paid orders with open stock or mapping reviews can replay');
select is(ml_private.retry_pending_orders(),0,'known lines still short of stock or missing a mapping are skipped');
update stock_balances set sellable_physical=5 where variation_id=md5('inv-var')::uuid and warehouse_id=md5('origem')::uuid;
select is(ml_private.retry_pending_orders(),1,'restocking releases only the mapped order');
select is((select count(*) from webhook_inbox where account_id=md5('retry')::uuid and event_key::jsonb->>1='/orders/201'),
  1::bigint,'the restocked order reaches the inbox before the unmapped order');
insert into listing_mappings values(md5('inv-org')::uuid,'ML',md5('retry')::uuid,'MLB1','12',md5('inv-var')::uuid);
select is(ml_private.retry_pending_orders(),1,'mapping the remaining line releases its order');

-- The worker creates the ERP order before advancing it to paid.
insert into marketplace_reviews(organization_id,channel,account_id,kind,external_id,provider_status,occurred_at,payload)
values(md5('inv-org')::uuid,'ML',md5('retry')::uuid,'order','201','invalid_refund',now(),'{}');
update ml_private.fiscal_snapshot_agenda set shipment_id='9999' where account=md5('retry')::uuid and external_order_id='202';
insert into orders(organization_id,channel,marketplace_account_id,external_order_id,status)
select org,'ML',account,id,'confirmed' from ml_private.snapshots where account=md5('retry')::uuid and id in ('201','202');
select is((select count(*) from marketplace_reviews where account_id=md5('retry')::uuid
  and external_id in ('201','202') and status='open'),3::bigint,'confirmation leaves reviews open');
select is((select count(*) from orders o join ml_private.fiscal_agenda a on a.order_id=o.id
  where o.marketplace_account_id=md5('retry')::uuid and o.external_order_id in ('201','202')),
  0::bigint,'confirmation does not copy the agenda before payment');
select is((select ml_private.new_snapshot(org,account,kind,id,updated,payload) from ml_private.snapshots
  where account=md5('retry')::uuid and id='202'),false,'existing ERP order blocks replay even with an open review');
update orders set status='paid' where marketplace_account_id=md5('retry')::uuid and external_order_id in ('201','202');
select is((select count(*) from marketplace_reviews where account_id=md5('retry')::uuid
  and external_id in ('201','202') and provider_status in ('insufficient_stock','unmapped_line') and status='resolved'),
  2::bigint,'payment resolves stock and mapping reviews');
select is((select status from marketplace_reviews where account_id=md5('retry')::uuid
  and external_id='201' and provider_status='invalid_refund'),'open','payment preserves unrelated reviews on the same order');
select is((select status from marketplace_reviews where account_id=md5('retry')::uuid and external_id='204'),
  'open','another order keeps its review');
select results_eq($$
  select o.external_order_id,a.shipment_id,a.logistic_type,a.dispatch_at,a.shipment_status
  from orders o join ml_private.fiscal_agenda a on (a.org,a.order_id)=(o.organization_id,o.id)
  where o.marketplace_account_id=md5('retry')::uuid and o.external_order_id in ('201','202')
$$,$$values ('201','9201','xd_drop_off',now()+interval '1 day','ready_to_ship')$$,
  'payment copies the cached deadline and logistics only for the matching shipment');

insert into ml_private.snapshots(org,account,kind,id,updated,payload)
select md5('inv-org')::uuid,md5('retry')::uuid,'fiscal_order',n::text,now(),
  jsonb_build_object('status','paid','shipmentId','9'||n) from generate_series(301,311) n;
insert into ml_private.fiscal_snapshot_agenda(org,account,kind,external_order_id,shipment_id,logistic_type,dispatch_at)
select org,account,kind,id,payload->>'shipmentId','drop_off',now() from ml_private.snapshots
where account=md5('retry')::uuid and id between '301' and '311';
select is(ml_private.retry_pending_orders(),10,'one invocation queues at most ten orders');
select is((select count(distinct i.event_key::jsonb->>1) from webhook_inbox i join sync_jobs j on j.event_id=i.id
  where i.account_id=md5('retry')::uuid and i.event_key::jsonb->>0='orders_v2' and j.status='queued'
    and i.event_key::jsonb->>1 between '/orders/301' and '/orders/311'),10::bigint,'ten distinct orders reach the worker');
select is(ml_private.retry_pending_orders(),1,'next invocation picks up the remaining order');

select * from finish();
rollback;
