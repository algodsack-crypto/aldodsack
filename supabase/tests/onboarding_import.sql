begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
select plan(6);
insert into auth.users(id) values(md5('new-user')::uuid);
set local role authenticated;
select set_config('request.jwt.claim.sub',md5('new-user')::text,true);
select lives_ok($$select bootstrap_organization('Minha loja')$$,'cria primeira organização');
select is((select count(*) from organization_members where user_id=md5('new-user')::uuid and role='owner'),1::bigint,'usuário vira proprietário');
select lives_ok($$select import_catalog_rows((select organization_id from organization_members where user_id=md5('new-user')::uuid),
  '[{"produto":"Caneca","sku":"CAN-01"},{"produto":"Caneca","sku":"CAN-02"}]'::jsonb)$$,'importa catálogo');
select is((select count(*) from variations where organization_id=(select organization_id from organization_members where user_id=md5('new-user')::uuid)),2::bigint,'cria SKUs sem duplicar produto');
select is(jsonb_array_length(import_catalog_rows((select organization_id from organization_members where user_id=md5('new-user')::uuid),
  '[{"produto":"Caneca","sku":"CAN-01"}]'::jsonb)),1,'retorna resultado por linha duplicada');
select throws_ok($$select bootstrap_organization('Segunda loja')$$,'42501',null,'bootstrap só pode ser usado uma vez');
select * from finish();
rollback;
