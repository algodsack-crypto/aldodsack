begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
select plan(7);
\ir fixtures/inventory.psql

insert into marketplace_accounts(organization_id,channel,id,name)
select md5('inv-org')::uuid,'ML',md5(seller)::uuid,seller from unnest(array['71','72']) seller;
insert into ml_private.accounts(org,account,seller,actor,cipher)
select organization_id,id,name,md5('inv-user')::uuid,'fixture'
from marketplace_accounts where organization_id=md5('inv-org')::uuid;

set local time zone 'America/Sao_Paulo';
insert into orders(organization_id,channel,external_order_id,status,marketplace_account_id) values
 (md5('inv-org')::uuid,'ML','101','paid',md5('71')::uuid),
 (md5('inv-org')::uuid,'ML','102','paid',md5('71')::uuid),
 (md5('inv-org')::uuid,'ML','103','cancelled',md5('71')::uuid),
 (md5('inv-org')::uuid,'ML','104','shipped',md5('72')::uuid);
insert into ml_private.fiscal_agenda(org,order_id,shipment_id,dispatch_at,shipment_status,shipment_substatus)
select organization_id,id,case when external_order_id='104' then '501' else external_order_id end,
  current_date-1,'ready_to_ship','dropped_off'
from orders where organization_id=md5('inv-org')::uuid;

-- A stale snapshot deadline must not replace the ERP deadline for 101.
insert into ml_private.snapshots(org,account,kind,id,updated,payload)
select md5('inv-org')::uuid,md5('71')::uuid,'fiscal_order',n::text,now(),
  case when n=102 then '{"status":"cancelled"}'::jsonb
       when n=106 then '{"status":"shipped"}'::jsonb
       when n=109 then '{"status":"delivered"}'::jsonb
       when n in (101,105) then '{"status":"paid","shipmentId":"501"}'::jsonb
       when n in (120,121) then '{"status":"paid","pack":"122"}'::jsonb
       else '{"status":"paid"}'::jsonb end
from generate_series(101,122) n;
insert into ml_private.fiscal_snapshot_agenda(org,account,kind,external_order_id,shipment_id,
  dispatch_at,shipment_status,shipment_substatus,logistic_type,remote_order_status)
select md5('inv-org')::uuid,md5('71')::uuid,'fiscal_order',n::text,case when n<120 then n::text end,
  current_date+deadline,status,substatus,logistics,remote
from (values
  (101,interval '2 days','shipped',null,null,null),
  (103,interval '2 days','shipped',null,null,null),
  (105,interval '-1 day','shipped',null,null,null),
  (106,interval '0 days',null,'in_hub',null,null),
  (107,interval '0 days','pending','picked_up',null,null),
  (108,interval '0 days','shipped',null,null,null),
  (109,interval '0 days','delivered',null,null,null),
  (110,interval '0 days','returned',null,null,null),
  (111,interval '7 days -1 second','not_delivered',null,null,null),
  (112,interval '7 days','shipped',null,null,null),
  (113,interval '-1 day -1 second','shipped',null,null,null),
  (114,null,'shipped',null,null,null),
  (115,interval '2 days','shipped',null,'fulfillment',null),
  (116,interval '2 days','delivered','in_warehouse',null,null),
  (117,interval '2 days','shipped',null,null,'cancelled'),
  (118,interval '2 days','cancelled','dropped_off',null,null),
  (119,interval '2 days','ready_to_ship','printed',null,null),
  (120,interval '1 day','shipped',null,null,null),
  (121,interval '1 day','shipped',null,null,null),
  (122,interval '1 day','shipped',null,null,null)
) v(n,deadline,status,substatus,logistics,remote);

set local time zone 'UTC';
select ok(not has_function_privilege('anon','public.fiscal_dispatched_counts(uuid)','execute'),
  'anonymous access denied');
select ok(not has_function_privilege('service_role','public.fiscal_dispatched_counts(uuid)','execute'),
  'no service role grant');
set local role authenticated;
select set_config('request.jwt.claim.sub',md5('inv-user')::text,true);
select throws_ok($$select * from fiscal_dispatched_counts(md5('other-org')::uuid)$$,
  '42501','Sem permissão para consultar pedidos','other organization inaccessible');
select is((select dispatched from fiscal_dispatched_counts(md5('inv-org')::uuid)
  where dispatch_day=(now() at time zone 'America/Sao_Paulo')::date-1),2::bigint,
  'paid and shipped ERP orders count once per account across sources at yesterday’s BRT midnight');
select is((select dispatched from fiscal_dispatched_counts(md5('inv-org')::uuid)
  where dispatch_day=(now() at time zone 'America/Sao_Paulo')::date),5::bigint,
  'paid, shipped and delivered snapshots count confirmed dispatch even with missing or pending shipment status');
select is((select dispatched from fiscal_dispatched_counts(md5('inv-org')::uuid)
  where dispatch_day=(now() at time zone 'America/Sao_Paulo')::date+1),2::bigint,
  'without shipment IDs, count a shared pack once and a separate order with the same numeric ID');
select results_eq($$select * from fiscal_dispatched_counts(md5('inv-org')::uuid)$$,
  $$select (now() at time zone 'America/Sao_Paulo')::date+d,n::bigint
    from (values (-1,2),(0,5),(1,2),(6,1)) v(d,n) order by 1$$,
  'only daily totals through the last BRT second, excluding cancelled, Full, pending and missing deadlines');
select * from finish();
rollback;
