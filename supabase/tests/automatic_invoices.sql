begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
\ir fixtures/inventory.psql

select plan(19);
select ok(not has_function_privilege(r::name,
  'ml_private.reserve_invoice_attempts(uuid,uuid,text,jsonb,uuid,integer)','execute'),
  r || ' cannot reserve invoices')
from (values ('anon'),('authenticated')) roles(r);

select md5('inv-org')::uuid as org, md5('invoice-account')::uuid as account,
  gen_random_uuid() as cycle, gen_random_uuid() as next_cycle \gset
insert into marketplace_accounts(organization_id,channel,id,name,status)
values(:'org','ML',:'account','Fiscal','connected');
insert into ml_private.accounts(org,account,seller,actor,cipher,warehouse)
values(:'org',:'account','71',md5('inv-user')::uuid,'fixture',md5('origem')::uuid);

select ok(not exists(select from ml_private.reserve_invoice_attempts(:'org',:'account','order:11','["11"]',:'cycle')),
  'automation requires an active cycle');
select is((select generation from ml_private.reserve_invoice_attempts(:'org',:'account','order:11','["11"]')),
  1,'manual reservation works without a cycle');

insert into ml_private.invoice_automation(org,account,enabled,cycle,queued_at,started_at)
values(:'org',:'account',true,:'cycle',now(),now());
select ok(not exists(select from ml_private.reserve_invoice_attempts(:'org',:'account','pack:41','["10","11"]',:'cycle')),
  'a manual attempt blocks the entire overlapping pack');
select is((select generation from ml_private.reserve_invoice_attempts(:'org',:'account','pack:42','["12","13"]',:'cycle')),
  1,'one reservation covers both orders');
select ok(not exists(select from ml_private.reserve_invoice_attempts(:'org',:'account','pack:42','["12","13"]',:'cycle')),
  'the same group cannot be reserved twice');
select ok(not exists(select from ml_private.reserve_invoice_attempts(:'org',:'account','order:13','["13"]')),
  'manual issuance cannot overlap a started pack');
update ml_private.invoice_attempts set status='confirmed' where account=:'account' and group_key='order:11';
update ml_private.invoice_attempts set status='review' where account=:'account' and group_key='pack:42';
select ok(not exists(select from ml_private.reserve_invoice_attempts(:'org',:'account','pack:43','["11","14"]',:'cycle')),
  'confirmed orders block a new group key');
select ok(not exists(select from ml_private.reserve_invoice_attempts(:'org',:'account','order:12','["12"]',:'cycle')),
  'orders under review block a new group key');
select is((select used from ml_private.invoice_automation where account=:'account'),2,
  'only successfully reserved automatic orders count');

update ml_private.invoice_automation set used=49 where account=:'account';
select ok(not exists(select from ml_private.reserve_invoice_attempts(:'org',:'account','pack:44','["15","16"]',:'cycle')),
  'one remaining slot cannot split a two-order pack');
select is((select generation from ml_private.reserve_invoice_attempts(:'org',:'account','order:15','["15"]',:'cycle')),
  1,'the skipped pack leaves its first order and the last slot available');
select ok(not exists(select from ml_private.reserve_invoice_attempts(:'org',:'account','order:17','["17"]',:'cycle')),
  'the cycle refuses order 51');
select is((select used from ml_private.invoice_automation where account=:'account'),50,'usage stops at 50');

update ml_private.invoice_attempts set status='rejected',error_code='429',next_check=now()-interval '1 min'
where account=:'account' and group_key='order:15';
update ml_private.invoice_automation set cycle=:'next_cycle',queued_at=now(),started_at=now(),used=0
where account=:'account';
select ok(not exists(select from ml_private.reserve_invoice_attempts(:'org',:'account','order:17','["17"]',:'cycle')),
  'a stale cycle cannot use the new quota');
select is((select generation from ml_private.reserve_invoice_attempts(:'org',:'account','order:15','["15"]',:'next_cycle',1)),
  2,'a due 429 retry advances the generation in the new cycle');
select ok(not exists(select from ml_private.reserve_invoice_attempts(:'org',:'account','order:15','["15"]')),
  'manual issuance cannot overlap the retry');
select is((select used from ml_private.invoice_automation where account=:'account'),1,'the retry consumes one slot');

select * from finish();
rollback;
