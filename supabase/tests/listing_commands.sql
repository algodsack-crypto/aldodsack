begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
select plan(11);
\ir fixtures/inventory.psql
insert into marketplace_accounts(organization_id,channel,id,name)
values(md5('inv-org')::uuid,'ML',md5('cmd-account')::uuid,'Conta');
update marketplace_accounts set capabilities='["price.write","listing.edit"]' where id=md5('cmd-account')::uuid;
insert into listings values(md5('inv-org')::uuid,'ML',md5('cmd-account')::uuid,'MLB1','Caneca',10,'active');
insert into listing_variations values(md5('inv-org')::uuid,'ML',md5('cmd-account')::uuid,'MLB1','V1');
set local role authenticated;
select set_config('request.jwt.claim.sub',md5('inv-user')::text,true);

select lives_ok($$select request_listing_command(md5('inv-org')::uuid,'ML',md5('cmd-account')::uuid,
  'MLB1','V1','price','{"price":12.50}'::jsonb,'price-1')$$,'aceita alteração válida');
select is((select count(*) from listing_commands),1::bigint,'comando fica auditável');
select is((select status from listing_commands),'draft','conta desabilitada mantém rascunho');
select lives_ok($$select request_listing_command(md5('inv-org')::uuid,'ML',md5('cmd-account')::uuid,
  'MLB1','V1','price','{"price":12.50}'::jsonb,'price-1')$$,'repetição é idempotente');
select is((select count(*) from listing_commands),1::bigint,'idempotência não duplica');
select throws_ok($$select request_listing_command(md5('inv-org')::uuid,'ML',md5('cmd-account')::uuid,
  'MLB1','V1','price','{"price":99}'::jsonb,'price-1')$$,'22023',null,'chave repetida não aceita outro comando');
select throws_ok($$select request_listing_command(md5('inv-org')::uuid,'ML',md5('cmd-account')::uuid,
  'MLB1','V1','price','{"price":-1}'::jsonb,'bad-price')$$,'22023',null,'rejeita preço negativo');
select throws_ok($$select request_listing_command(md5('inv-org')::uuid,'ML',md5('cmd-account')::uuid,
  'MLB1','V1','price','{"price":10.999}'::jsonb,'bad-scale')$$,'22023',null,'rejeita mais de duas casas');
reset role;
update marketplace_accounts set status='connected',listing_write_enabled=true where id=md5('cmd-account')::uuid;
select is((select status from listing_commands),'queued','habilitar capacidade enfileira rascunho');
select is((select status from claim_listing_command(md5('worker-1')::uuid,'ML')),'processing','worker reivindica comando');
update listing_commands set lease_expires_at=now()-interval '1 second';
select is((select attempt from claim_listing_command(md5('worker-2')::uuid,'ML')),2,'lease expirado é recuperado');
select * from finish();
rollback;
