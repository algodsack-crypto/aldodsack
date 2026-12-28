begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
select plan(18);
\ir fixtures/inventory.psql

set local time zone 'America/Sao_Paulo';
insert into marketplace_accounts(organization_id,channel,id,name)
select md5('inv-org')::uuid,'ML',md5(seller)::uuid,seller from unnest(array['71','72']) seller;
insert into ml_private.accounts(org,account,seller,actor,cipher)
select organization_id,id,name,md5('inv-user')::uuid,'fixture'
from marketplace_accounts where organization_id=md5('inv-org')::uuid;

insert into orders(organization_id,channel,external_order_id,status,marketplace_account_id,created_at) values
 (md5('inv-org')::uuid,'ML','401','paid',md5('71')::uuid,now()-interval '30 days'),
 (md5('inv-org')::uuid,'ML','402','shipped',md5('72')::uuid,now()),
 (md5('inv-org')::uuid,'ML','403','paid',md5('71')::uuid,now()),
 (md5('inv-org')::uuid,'ML','101','paid',md5('71')::uuid,now()),
 (md5('inv-org')::uuid,'ML','901','paid',md5('71')::uuid,now()-interval '30 days');
insert into ml_private.fiscal_agenda(org,order_id,dispatch_at,shipment_id,shipment_status)
select organization_id,id,current_date-1,'700',case when external_order_id='402' then 'shipped' end
from orders where organization_id=md5('inv-org')::uuid and external_order_id in ('401','402','403');

insert into ml_private.snapshots(org,account,kind,id,updated,payload)
select md5('inv-org')::uuid,md5('71')::uuid,'fiscal_order',n::text,
  case when n in (301,902) then now()-interval '30 days' else now() end,
  case when n=403 then '{"status":"cancelled"}'::jsonb
       when n in (501,502) then '{"status":"paid","shipmentId":"700"}'::jsonb
       when n in (503,504) then '{"status":"delivered","pack":"700"}'::jsonb
       else '{"status":"paid","currency":"BRL","totalMinor":123}'::jsonb end
from unnest(array[102,301,302,401,403,501,502,503,504,601,602,603,801,902]) n;
insert into ml_private.fiscal_snapshot_agenda(org,account,kind,external_order_id,dispatch_at,
  shipment_status,shipment_substatus,logistic_type,remote_order_status)
select md5('inv-org')::uuid,md5('71')::uuid,'fiscal_order',n::text,current_date+delta,
  shipment,substatus,logistics,remote
from (values
 (301,interval '-1 second','ready_to_ship',null,null,null),
 (302,interval '-1 day',null,null,null,null),
 (401,interval '0 days','shipped',null,null,null),
 (501,interval '-1 day','shipped',null,null,null),
 (502,interval '-1 day',null,'picked_up',null,null),
 (503,interval '-1 day','delivered',null,null,null),
 (504,interval '-1 day','delivered',null,null,null),
 (601,interval '-1 day',null,null,'fulfillment',null),
 (602,interval '-1 day','shipped','in_warehouse',null,null),
 (603,interval '-1 day','shipped',null,null,'cancelled'),
 (801,interval '0 days',null,null,null,null)
) v(n,delta,shipment,substatus,logistics,remote);
insert into marketplace_reviews(organization_id,channel,account_id,kind,external_id,provider_status,occurred_at,payload,created_at)
select md5('inv-org')::uuid,'ML',md5('71')::uuid,'order',external_id,reason,now(),'{}',now()-age
from (values ('301','unmapped_line',interval '1 hour'),('301','insufficient_stock',interval '0 hours'),
  ('302','unmapped_line',interval '0 hours'),('801','unmapped_line',interval '0 hours')) v(external_id,reason,age);

set local time zone 'UTC';
select ok(not has_function_privilege('anon','public.fiscal_day_queue(uuid,date,text,integer,integer)','execute')
  and not has_function_privilege('service_role','public.fiscal_day_queue(uuid,date,text,integer,integer)','execute'),
  'queue restricted to authenticated');
select ok(not has_function_privilege('anon','public.fiscal_day_summary(uuid,date)','execute')
  and not has_function_privilege('service_role','public.fiscal_day_summary(uuid,date)','execute'),
  'summary restricted to authenticated');
set local role authenticated;
select set_config('request.jwt.claim.sub',md5('inv-user')::text,true);
select throws_ok($$select * from fiscal_day_queue(md5('other-org')::uuid,current_date)$$,
  '42501','Sem permissão para consultar pedidos','queue checks organization');
select throws_ok($$select * from fiscal_day_summary(md5('other-org')::uuid,current_date)$$,
  '42501','Sem permissão para consultar pedidos','summary checks organization');
select throws_ok($$select * from fiscal_day_queue(md5('inv-org')::uuid,(now() at time zone 'America/Sao_Paulo')::date-2)$$,
  '22023','Dia de despacho inválido','before yesterday');
select throws_ok($$select * from fiscal_day_summary(md5('inv-org')::uuid,(now() at time zone 'America/Sao_Paulo')::date+7)$$,
  '22023','Dia de despacho inválido','after last allowed day');
select throws_ok($$select * from fiscal_day_queue(md5('inv-org')::uuid,null)$$,
  '22023','Dia de despacho inválido','queue requires day');
select throws_ok($$select * from fiscal_day_summary(md5('inv-org')::uuid,null)$$,
  '22023','Dia de despacho inválido','summary requires day');
select throws_ok($$select * from fiscal_day_queue(md5('inv-org')::uuid,current_date,'',501)$$,
  '22023','Paginação inválida','limit capped');
select throws_ok($$select * from fiscal_day_queue(md5('inv-org')::uuid,current_date,'',1,-1)$$,
  '22023','Paginação inválida','negative offset rejected');

select results_eq(
  $$select * from fiscal_day_queue(md5('inv-org')::uuid,(now() at time zone 'America/Sao_Paulo')::date-1)$$,
  $$select * from fiscal_queue(md5('inv-org')::uuid,0,500,'')
    where external_order_id in ('401','302','301','102','101') order by queue_cursor desc$$,
  'legacy shape and cursor, old sales by deadline, recent undated sales from both sources');
select is((select external_order_id from fiscal_day_queue(md5('inv-org')::uuid,
  (now() at time zone 'America/Sao_Paulo')::date-1,null,1)),'401','day and pending filters precede limit even with null cursor');
select is((select external_order_id from fiscal_day_queue(md5('inv-org')::uuid,
  (now() at time zone 'America/Sao_Paulo')::date-1,'401:'||md5('71')::uuid,1)),'302','exclusive cursor');
select is((select external_order_id from fiscal_day_queue(md5('inv-org')::uuid,
  (now() at time zone 'America/Sao_Paulo')::date-1,'',1,2)),'301','offset after day filter');
select results_eq(
  $$select external_order_id from fiscal_day_queue(md5('inv-org')::uuid,(now() at time zone 'America/Sao_Paulo')::date+6)$$,
  $$values ('102'::text),('101')$$,'only recent unclassified sales follow selection to final day');
select results_eq(
  $$select * from fiscal_day_summary(md5('inv-org')::uuid,(now() at time zone 'America/Sao_Paulo')::date-1)$$,
  $$values (2::bigint,1::bigint,1::bigint,3::bigint)$$,
  'latest open review, distinct shipments per account and shared pack, no undated sales');
select results_eq(
  $$select * from fiscal_day_summary(md5('inv-org')::uuid,(now() at time zone 'America/Sao_Paulo')::date)$$,
  $$values (1::bigint,0::bigint,1::bigint,0::bigint)$$,
  'BRT midnight starts next day and stale snapshot does not replace ERP agenda');
select results_eq(
  $$select * from fiscal_day_summary(md5('inv-org')::uuid,(now() at time zone 'America/Sao_Paulo')::date+6)$$,
  $$values (0::bigint,0::bigint,0::bigint,0::bigint)$$,'one zero row for a day without deadlines');
select * from finish();
rollback;
