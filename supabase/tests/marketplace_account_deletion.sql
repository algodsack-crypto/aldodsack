begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
\ir fixtures/inventory.psql
update organization_members set role='owner'
where organization_id=md5('inv-org')::uuid and user_id=md5('inv-user')::uuid;
select plan(5);
select has_function('public','delete_marketplace_account',array['uuid','text','uuid'],'account deletion RPC exists');
set local role authenticated;
select set_config('request.jwt.claim.sub',md5('inv-user')::text,true);
select lives_ok($$select create_marketplace_account(md5('inv-org')::uuid,'MP','Financeiro')$$,'Mercado Pago account can be created');
select is((select count(*) from marketplace_accounts where organization_id=md5('inv-org')::uuid and channel='MP'),1::bigint,'Mercado Pago account persists');
select is(delete_marketplace_account(md5('inv-org')::uuid,'MP',(select id from marketplace_accounts where organization_id=md5('inv-org')::uuid and channel='MP')),true,'disconnected account is deleted');
reset role;
insert into marketplace_accounts(organization_id,channel,id,name,status) values(md5('inv-org')::uuid,'ML',md5('connected-account')::uuid,'Conectada','connected');
set local role authenticated;
select throws_ok($$select delete_marketplace_account(md5('inv-org')::uuid,'ML',md5('connected-account')::uuid)$$,
  '55000','Desconecte a conta antes de excluir','connected account must be disconnected before deletion');
select * from finish();
rollback;
