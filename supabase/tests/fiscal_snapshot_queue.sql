begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
select plan(32);
\ir fixtures/inventory.psql
update organization_members set role='owner' where organization_id=md5('inv-org')::uuid;
insert into marketplace_accounts(organization_id,channel,id,name)
values(md5('inv-org')::uuid,'ML',md5('ml-fiscal')::uuid,'Fiscal');
insert into ml_private.accounts(org,account,seller,actor,cipher)
values(md5('inv-org')::uuid,md5('ml-fiscal')::uuid,'71',md5('inv-user')::uuid,'fixture');
insert into ml_private.snapshots(org,account,kind,id,updated,payload) values
 (md5('inv-org')::uuid,md5('ml-fiscal')::uuid,'order','1001',now(),'{"status":"paid","currency":"BRL","shipmentId":"2001","pack":71}'),
 (md5('inv-org')::uuid,md5('ml-fiscal')::uuid,'order','1002',now(),'{"status":"cancelled"}');
set local role authenticated;
select set_config('request.jwt.claim.sub',md5('inv-user')::text,true);
select is((select count(*) from fiscal_queue(md5('inv-org')::uuid)),1::bigint,'paid snapshot enters fiscal queue');
select is((select source from fiscal_queue(md5('inv-org')::uuid)),'snapshot','snapshot marked separately from ERP order');
select is((select pack_id from fiscal_queue(md5('inv-org')::uuid)),'71','snapshot preserves marketplace pack');
select is((select id from fiscal_queue(md5('inv-org')::uuid)),
 md5((md5('inv-org')::uuid)::text || ':' || (md5('ml-fiscal')::uuid)::text || ':1001')::uuid,'stable snapshot identity');
select throws_ok($$select * from fiscal_queue(md5('other-org')::uuid)$$,
  '42501','Sem permissão para consultar pedidos','other organization inaccessible');
reset role;
select lives_ok($$insert into ml_private.fiscal_snapshot_agenda(org,account,external_order_id,shipment_status,logistic_type,remote_order_status)
 values(md5('inv-org')::uuid,md5('ml-fiscal')::uuid,'1001','pending','fulfillment','cancelled')$$,
 'snapshot can cache shipment deadline without a canonical ERP order');
select is((select logistic_type from ml_private.fiscal_snapshot_agenda where external_order_id='1001'),
 'fulfillment','snapshot caches the official logistics type');
set local role authenticated;
select is((select logistic_type from fiscal_queue(md5('inv-org')::uuid)),'fulfillment',
 'snapshot agenda is available on the first fiscal queue load');
select is((select remote_order_status from fiscal_queue(md5('inv-org')::uuid)),'cancelled',
 'snapshot cancellation is available on the first fiscal queue load');
reset role;
insert into orders(organization_id,channel,external_order_id,status,marketplace_account_id)
values(md5('inv-org')::uuid,'ML','1001','paid',md5('ml-fiscal')::uuid);
insert into ml_private.fiscal_agenda(org,order_id,shipment_status,logistic_type,remote_order_status)
select organization_id,id,'ready_to_ship','drop_off','paid' from orders where external_order_id='1001';
set local role authenticated;
select is((select count(*) from fiscal_queue(md5('inv-org')::uuid)),1::bigint,'canonical order replaces snapshot without duplicate');
select is((select source from fiscal_queue(md5('inv-org')::uuid)),'order','canonical source takes precedence');
select is((select pack_id from fiscal_queue(md5('inv-org')::uuid)),'71','canonical order retains marketplace pack');
select is((select logistic_type from fiscal_queue(md5('inv-org')::uuid)),'drop_off',
 'canonical agenda replaces snapshot cache without mixing shipments');
select is((select remote_order_status from fiscal_queue(md5('inv-org')::uuid)),'paid',
 'canonical order status does not inherit stale snapshot cancellation');
reset role;
insert into ml_private.snapshots(org,account,kind,id,updated,payload)
values(md5('inv-org')::uuid,md5('ml-fiscal')::uuid,'order','1003',now(),'{"status":"paid"}');
insert into ml_private.snapshots(org,account,kind,id,updated,payload) values
 (md5('inv-org')::uuid,md5('ml-fiscal')::uuid,'order','1004',now(),'{"status":"paid"}'),
 (md5('inv-org')::uuid,md5('ml-fiscal')::uuid,'order','1005',now(),'{"status":"paid"}');
insert into ml_private.fiscal_snapshot_agenda(org,account,external_order_id,logistic_type) values
 (md5('inv-org')::uuid,md5('ml-fiscal')::uuid,'1003','xd_drop_off'),
 (md5('inv-org')::uuid,md5('ml-fiscal')::uuid,'1004','fulfillment'),
 (md5('inv-org')::uuid,md5('ml-fiscal')::uuid,'1005','xd_drop_off');
insert into marketplace_reviews(organization_id,channel,account_id,kind,external_id,provider_status,occurred_at,payload) values
 (md5('inv-org')::uuid,'ML',md5('ml-fiscal')::uuid,'order','1003','insufficient_stock',now(),'{}'),
 (md5('inv-org')::uuid,'ML',md5('ml-fiscal')::uuid,'order','1004','unmapped_line',now(),'{}'),
 (md5('inv-org')::uuid,'ML',md5('ml-fiscal')::uuid,'order','1005','unmapped_line',now(),'{}');
set local role authenticated;
select is((select missing_paid from fiscal_queue_coverage(md5('inv-org')::uuid)),2::bigint,
 'coverage excludes Full orders and already integrated orders');
select is((select insufficient_stock from fiscal_queue_coverage(md5('inv-org')::uuid)),1::bigint,
 'coverage shows seller orders blocked by ERP stock');
select is((select unmapped_line from fiscal_queue_coverage(md5('inv-org')::uuid)),1::bigint,
 'coverage shows seller orders without product mapping');
select throws_ok($$select * from fiscal_queue_coverage(md5('other-org')::uuid)$$,
  '42501','Sem permissão para consultar pedidos','coverage does not expose other organizations');
reset role;
update ml_private.fiscal_snapshot_agenda set remote_order_status='cancelled' where external_order_id='1003';
set local role authenticated;
select is((select missing_paid from fiscal_queue_coverage(md5('inv-org')::uuid)),1::bigint,
 'cancelled marketplace order leaves the ERP backlog');
reset role;
select is((select count(*) from (
  select o.id,o.status::text status from public.orders o where o.organization_id=md5('inv-org')::uuid
  union all
  select ml_private.fiscal_snapshot_id(s.org,s.account,s.id),s.payload->>'status'
  from ml_private.snapshots s where s.org=md5('inv-org')::uuid and s.id='1003'
) fiscal_orders),2::bigint,'invoice lookup combines canonical status enum and snapshot text');
insert into ml_private.snapshots(org,account,kind,id,updated,payload) values
 (md5('inv-org')::uuid,md5('ml-fiscal')::uuid,'fiscal_order','1006',now(),'{"status":"paid","shipmentId":"2006","pack":"76"}'),
 (md5('inv-org')::uuid,md5('ml-fiscal')::uuid,'fiscal_order','1004',now()-interval '2 hours','{"status":"paid","shipmentId":"2004"}');
insert into ml_private.fiscal_snapshot_agenda(org,account,kind,external_order_id,shipment_id)
 values(md5('inv-org')::uuid,md5('ml-fiscal')::uuid,'fiscal_order','1006','2006');
set local role authenticated;
select is((select count(*) from fiscal_queue(md5('inv-org')::uuid,0,500,'')),3::bigint,'cursor includes pending sales without cancelled, Full or duplicate sales');
select is((select count(*) from fiscal_queue(md5('inv-org')::uuid,0,500,'') where external_order_id='1002'),0::bigint,'cancelled sale removed from dispatch queue');
select is((select shipment_id from fiscal_queue(md5('inv-org')::uuid,0,500,'') where external_order_id='1006'),'2006','discovered sale searchable by shipment');
select is((select shipment_id from fiscal_queue(md5('inv-org')::uuid,0,500,'') where external_order_id='1001'),'2001','canonical order uses shipment from snapshot');
select is((select count(*) from fiscal_queue(md5('inv-org')::uuid,0,500,
 (select queue_cursor from fiscal_queue(md5('inv-org')::uuid,0,2,'') offset 1))),1::bigint,'cursor resumes after the previous page');
select throws_ok($$select * from fiscal_queue(md5('other-org')::uuid,0,500,'')$$,
 '42501','Sem permissão para consultar pedidos','cursor does not bypass organization checks');
reset role;
create temporary table window_bounds as select
  (now() at time zone 'America/Sao_Paulo')::date as today;
update ml_private.fiscal_snapshot_agenda set dispatch_at=(
  (select today-1 from window_bounds)::timestamp at time zone 'America/Sao_Paulo'
) where external_order_id='1005';
update ml_private.fiscal_agenda set dispatch_at=(
  (select today+7 from window_bounds)::timestamp at time zone 'America/Sao_Paulo'
)-interval '1 second';
update orders set created_at=now()-interval '35 days' where external_order_id='1001';
update ml_private.fiscal_snapshot_agenda set shipment_status='shipped' where external_order_id='1006';
set local role authenticated;
select is((select count(*) from fiscal_queue(md5('inv-org')::uuid,0,500,'')),2::bigint,'both ends of the window include paid orders, posted shipments excluded');
select is((select external_order_id from fiscal_queue(md5('inv-org')::uuid,0,1,'')),'1005','filter before limit, yesterday at midnight in Brazil');
select is((select external_order_id from fiscal_queue(md5('inv-org')::uuid,0,1,
 (select queue_cursor from fiscal_queue(md5('inv-org')::uuid,0,1,'')))),'1001','old order with deadline on final evening in Brazil');
reset role;
update ml_private.fiscal_snapshot_agenda set dispatch_at=dispatch_at-interval '1 second' where external_order_id='1005';
update ml_private.fiscal_agenda set dispatch_at=dispatch_at+interval '1 second';
update ml_private.snapshots set updated=now()-interval '35 days' where id='1006';
update ml_private.fiscal_snapshot_agenda set shipment_status=null where external_order_id='1006';
set local role authenticated;
select is((select count(*) from fiscal_queue(md5('inv-org')::uuid,0,500,'')),0::bigint,'both outside dates and historic sales without deadlines excluded');
select is((select missing_paid from fiscal_queue_coverage(md5('inv-org')::uuid)),0::bigint,'coverage uses same date and status filters');
select is((select count(*) from fiscal_queue(md5('inv-org')::uuid)),5::bigint,'historical offset-only query stays available');
select * from finish();
rollback;
