begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
\ir fixtures/inventory.psql

select plan(46);
select function_returns('public','automation_center',array['uuid']::name[],'jsonb','center returns JSONB');
select function_returns('public','automation_action',array['uuid','uuid','text','text']::name[],'jsonb','action returns JSONB');
select ok(not has_function_privilege('anon','public.automation_center(uuid)','execute')
  and not has_function_privilege('anon','public.automation_action(uuid,uuid,text,text)','execute'),
  'anonymous callers cannot use either RPC');
select ok(not has_function_privilege('service_role','public.automation_center(uuid)','execute')
  and not has_function_privilege('service_role','public.automation_action(uuid,uuid,text,text)','execute'),
  'service role has no desktop RPC grants');
select ok(not has_column_privilege('authenticated','ml_private.invoice_automation','cycle','select'),
  'authenticated callers cannot read the private cycle directly');
select ok(not has_table_privilege('authenticated','ml_private.automation_controls','select,insert,update,delete'),
  'authenticated callers cannot bypass the controls RPC');

select md5('inv-org')::uuid as org, md5('other-org')::uuid as other_org,
  md5('automation-ml')::uuid as account, gen_random_uuid() as cycle,
  md5('inv-user')::uuid as operator_id, gen_random_uuid() as viewer_id,
  gen_random_uuid() as manager_id, gen_random_uuid() as admin_id \gset
insert into auth.users(id) values (:'viewer_id'),(:'manager_id'),(:'admin_id');
insert into organization_members(organization_id,user_id,role,business_role) values
  (:'org',:'viewer_id','viewer','viewer'),
  (:'org',:'manager_id','owner','manager'),
  (:'org',:'admin_id','owner','administrator');

-- Account IDs are scoped to an organization and channel.
insert into organizations(id,name) values (:'other_org','Outra loja');
insert into marketplace_accounts(organization_id,channel,id,name,status,capabilities) values
  (:'org','ML',:'account','Fiscal','connected','["stock.read","stock.write","orders.read"]'),
  (:'other_org','ML',:'account','Outra conta','connected','[]');
insert into ml_private.accounts(org,account,seller,actor,cipher,warehouse,stock_enabled,expires_at) values
  (:'org',:'account','71',:'manager_id','fixture',md5('origem')::uuid,true,now()+interval '1 hour'),
  (:'other_org',:'account','72',:'operator_id','fixture',null,false,now()+interval '1 hour');
insert into ml_private.locations values (:'org',:'account','store','node',md5('origem')::uuid);
insert into ml_private.invoice_automation(org,account,enabled,cycle,queued_at,started_at) values
  (:'org',:'account',true,:'cycle',now(),now()),
  (:'other_org',:'account',true,gen_random_uuid(),now(),now());

set local role authenticated;
set local request.jwt.claim.sub=:'viewer_id';
select public.automation_center(:'org') as viewer \gset
select ok(jsonb_array_length(:'viewer'::jsonb->'accounts')=1
  and :'viewer'::jsonb #> '{accounts,0}' @> '{"canManage":false,"routines":[{"kind":"invoices","paused":false}]}'
  and jsonb_array_length(:'viewer'::jsonb #> '{accounts,0,routines}')=1,
  'viewer with orders.read sees only invoices and cannot manage');
select is(strpos(:'viewer',:'cycle'),0,'viewer cannot see the cycle ticket');
select throws_ok(format('select public.automation_action(%L,%L,''invoices'',''pause'')',:'org',:'account'),
  '42501',null,'viewer cannot pause invoices');
-- Only denied runs are safe in CI without pg_net.
select throws_ok(format('select public.automation_action(%L,%L,''invoices'',''run'')',:'org',:'account'),
  '42501',null,'viewer cannot run invoices');

set local request.jwt.claim.sub=:'operator_id';
select is(public.automation_center(:'org') #> '{accounts,0,canManage}','false'::jsonb,
  'orders.write and sync.retry alone do not grant management');
select throws_ok(format('select public.automation_action(%L,%L,''orders'',''pause'')',:'org',:'account'),
  '42501',null,'operator lacks settings.write');

set local request.jwt.claim.sub=:'manager_id';
select throws_ok(format('select public.automation_center(%L)',:'other_org'),
  '42501',null,'manager cannot read another organization');
select throws_ok(format('select public.automation_action(%L,%L,''invoices'',''pause'')',:'other_org',:'account'),
  '42501',null,'manager cannot change another organization');
select public.automation_center(org_id => :'org') as center \gset
select ok(jsonb_array_length(:'center'::jsonb->'accounts')=1
  and jsonb_array_length(:'center'::jsonb #> '{accounts,0,routines}')=4
  and :'center'::jsonb #> '{accounts,0}' @> jsonb_build_object(
    'id',:'account'::uuid,'name','Fiscal','connected',true,'canManage',true),
  'manager sees only the connected ML account in the requested organization');
select is(strpos(:'center',:'cycle'),0,'manager cannot see the cycle ticket');
select is((select array_agg(r->>'kind' order by r->>'kind')
  from jsonb_array_elements(:'center'::jsonb #> '{accounts,0,routines}') r where r->'paused'='false'::jsonb),
  array['invoices','orders','recovery','stock'],'all four routines start active');

select is(strpos(public.automation_action(org_id => :'org',account_id => :'account',
  routine => 'invoices',command => 'pause')::text,:'cycle'),0,'invoice pause keeps the cycle private');
select public.automation_center(:'org') #> '{accounts,0}' as invoice_pause \gset
select ok(:'invoice_pause'::jsonb->'routines' @> '[{"kind":"invoices","paused":true},{"kind":"orders","paused":false}]',
  'pausing invoices leaves orders active');
select ok(:'invoice_pause'::jsonb->'history' @> '[{"kind":"invoices","event":"pause"}]',
  'history records the invoice pause');
reset role;
select is((select enabled from ml_private.invoice_automation where org=:'org' and account=:'account'),
  false,'pausing invoices disables the invoice scheduler');
select is((select enabled from ml_private.invoice_automation where org=:'other_org' and account=:'account'),
  true,'the same account ID in another organization remains enabled');

set local role authenticated;
select is((select count(*) from unnest(array['orders','stock','recovery']) kind
  where strpos(public.automation_action(:'org',:'account',kind,'pause')::text,:'cycle')=0),
  3::bigint,'manager pauses the other routines without exposing the cycle');
select public.automation_center(:'org') #> '{accounts,0}' as paused \gset
select ok(:'paused'::jsonb->'routines' @> '[{"kind":"invoices","paused":true},{"kind":"orders","paused":true},
  {"kind":"stock","paused":true},{"kind":"recovery","paused":true}]','center reflects all pauses');
select ok(:'paused'::jsonb->'history' @> '[{"kind":"orders","event":"pause"},{"kind":"stock","event":"pause"},
  {"kind":"recovery","event":"pause"}]' and strpos(:'paused',:'cycle')=0,
  'history records each control pause without leaking the cycle');
set local request.jwt.claim.sub=:'viewer_id';
select is(public.automation_center(:'org') #> '{accounts,0,history}',:'invoice_pause'::jsonb->'history',
  'viewer history contains only the invoice pause');
reset role;
select is((select array_agg(kind::text order by kind::text) from ml_private.automation_controls
  where org=:'org' and account=:'account' and paused),array['orders','recovery','stock'],
  'only non-invoice routines use the pause controls');
select ok(not exists(select from ml_private.automation_controls where org=:'other_org' and paused),
  'controls stay within the requested organization');

set local role authenticated;
set local request.jwt.claim.sub=:'admin_id';
select is(public.automation_center(:'org') #> '{accounts,0,canManage}','true'::jsonb,
  'administrator can manage routines');
select is((select count(*) from unnest(array['invoices','orders','stock','recovery']) kind
  where strpos(public.automation_action(:'org',:'account',kind,'resume')::text,:'cycle')=0),
  4::bigint,'administrator resumes all routines without exposing the cycle');
select is((select array_agg(r->>'kind' order by r->>'kind')
  from jsonb_array_elements(public.automation_center(:'org') #> '{accounts,0,routines}') r
  where r->'paused'='false'::jsonb),array['invoices','orders','recovery','stock'],'center reflects all resumes');
reset role;
select is((select enabled from ml_private.invoice_automation where org=:'org' and account=:'account'),
  true,'resuming invoices enables the invoice scheduler');
select ok(not exists(select from ml_private.automation_controls where org=:'org' and account=:'account' and paused),
  'resuming clears all three pause controls');

-- Real queue entries in this rolled-back fixture, with no external requests.
set local role authenticated;
select is(public.automation_action(:'org',:'account','orders','run')->>'queued','1','manual scan is queued');
select throws_ok(format('select public.automation_action(%L,%L,''orders'',''run'')',:'org',:'account'),
  '22023',null,'a second request is rate limited');
select is(public.automation_action(:'org',:'account','orders','pause')->>'queued','0','pause after enqueue');
reset role;
select is((select count(*) from ml_private.claim_jobs('automation-test',10,'ML')),0::bigint,'paused scan stays in the queue');
set local role authenticated;
select is(public.automation_action(:'org',:'account','orders','resume')->>'queued','0','resume queued scan');
reset role;
select is((select count(*) from ml_private.claim_jobs('automation-test',10,'ML')),1::bigint,'worker claims scan after resume');
update ml_private.invoice_automation set finished_at=now(),used=50,summary='{"submitted":50,"errors":1}'
  where org=:'org' and account=:'account';
set local role authenticated;
select ok((public.automation_center(:'org') #> '{accounts,0,history}') @>
  '[{"kind":"invoices","event":"completed","total":50,"errors":1}]','invoice outcome is recorded');
select throws_ok(format('select public.automation_action(%L,%L,''invoices'',''run'')',:'org',:'account'),
  '22023','Limite de 50 pedidos atingido. Aguarde o próximo ciclo.','manual run cannot bypass quota');
reset role;

-- Remove one grant at a time to distinguish permission checks from role checks.
delete from role_permissions where role='manager' and module='orders' and action='write';
set local role authenticated;
set local request.jwt.claim.sub=:'manager_id';
select is(public.automation_center(:'org') #> '{accounts,0,canManage}','false'::jsonb,
  'manager without orders.write cannot manage');
select throws_ok(format('select public.automation_action(%L,%L,''invoices'',''pause'')',:'org',:'account'),
  '42501',null,'invoice pause requires orders.write');
reset role;
insert into role_permissions(role,module,action) values ('manager','orders','write');
delete from role_permissions where role='manager' and module='sync' and action='retry';
set local role authenticated;
select is(public.automation_center(:'org') #> '{accounts,0,canManage}','false'::jsonb,
  'manager without sync.retry cannot manage');
select throws_ok(format('select public.automation_action(%L,%L,''stock'',''pause'')',:'org',:'account'),
  '42501',null,'stock pause requires sync.retry');
reset role;
delete from role_permissions where role='viewer' and module='orders' and action='read';
set local role authenticated;
set local request.jwt.claim.sub=:'viewer_id';
select throws_ok(format('select public.automation_center(%L)',:'org'),
  '42501',null,'membership without orders.read cannot read the center');

select * from finish();
rollback;
